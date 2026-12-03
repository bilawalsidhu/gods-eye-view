import assert from 'node:assert/strict';
import test from 'node:test';
import { createMapillarySource, MapillarySourceError } from './source.js';

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { calls, fetchImpl };
}

const jsonResponse = (payload, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });

test('tiles go through the local proxy and never carry the token', async () => {
  const { calls, fetchImpl } = fakeFetch(
    () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
  );
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  const bytes = await source.getTile('coverage', 14, 2662, 6285);
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal(calls[0].url, '/api/mapillary/tiles/coverage/14/2662/6285');
  assert.doesNotMatch(calls[0].url, /MLY/);
});

test('an empty tile (204) is an empty byte array, not an error', async () => {
  const { fetchImpl } = fakeFetch(() => new Response(null, { status: 204 }));
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  assert.equal((await source.getTile('coverage', 14, 1, 1)).length, 0);
});

test('a missing key on the proxy surfaces as keyRequired', async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({ error: 'no_key', keyRequired: true }, 503),
  );
  const source = createMapillarySource({ token: '', fetchImpl });
  assert.equal(source.hasToken(), false);
  await assert.rejects(
    () => source.getTile('coverage', 14, 1, 1),
    (error) =>
      error instanceof MapillarySourceError &&
      error.status === 503 &&
      error.keyRequired === true,
  );
});

test('graph lookups call graph.mapillary.com with the client token and requested fields', async () => {
  const { calls, fetchImpl } = fakeFetch(() =>
    jsonResponse({ data: [{ id: '1', geometry: { coordinates: [1, 2] } }] }),
  );
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  const images = await source.getSequenceImages('seq-1');
  assert.equal(images.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.host, 'graph.mapillary.com');
  assert.equal(url.pathname, '/images');
  assert.equal(url.searchParams.get('access_token'), 'MLY|1|abc');
  assert.equal(url.searchParams.get('sequence_ids'), 'seq-1');
  assert.match(url.searchParams.get('fields'), /geometry/);
});

test('graph calls without a token fail fast as keyRequired without a request', async () => {
  const { calls, fetchImpl } = fakeFetch(() => jsonResponse({}));
  const source = createMapillarySource({ token: '', fetchImpl });
  await assert.rejects(
    () => source.getSequenceImages('123'),
    (error) =>
      error instanceof MapillarySourceError && error.keyRequired === true,
  );
  assert.equal(calls.length, 0);
});

test('graph API errors carry the upstream message and status', async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({ error: { message: 'Invalid OAuth 2.0 Access Token' } }, 400),
  );
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  await assert.rejects(
    () => source.getSequenceImages('999'),
    (error) =>
      error instanceof MapillarySourceError &&
      error.status === 400 &&
      /Invalid OAuth/.test(error.message),
  );
});

test('a rejected key and a rate limit are told apart from other tile errors', async () => {
  const rejectedSource = createMapillarySource({
    token: 'MLY|1|abc',
    fetchImpl: fakeFetch(() =>
      jsonResponse(
        { error: 'Mapillary rejected the access token', keyRejected: true },
        403,
      ),
    ).fetchImpl,
  });
  await assert.rejects(
    () => rejectedSource.getTile('coverage', 14, 1, 1),
    (error) =>
      error.keyRejected === true &&
      error.keyRequired === false &&
      error.retryAfterSec === null,
  );
  const limitedSource = createMapillarySource({
    token: 'MLY|1|abc',
    fetchImpl: fakeFetch(
      () =>
        new Response(
          JSON.stringify({ error: 'rate limited', retryAfter: 45 }),
          {
            status: 429,
            headers: { 'retry-after': '30' },
          },
        ),
    ).fetchImpl,
  });
  await assert.rejects(
    () => limitedSource.getTile('coverage', 14, 1, 1),
    (error) => error.retryAfterSec === 30 && error.keyRejected === false,
    'the Retry-After header wins over the body',
  );
});

test('nearestImages asks the graph API around a point, within 50 m, for at most 100 images', async () => {
  const { calls, fetchImpl } = fakeFetch(() =>
    jsonResponse({ data: [{ id: '1', geometry: { coordinates: [1, 2] } }] }),
  );
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  const images = await source.nearestImages({ lat: 38.5, lon: -121.5 });
  assert.equal(images.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/images');
  assert.equal(url.searchParams.get('lat'), '38.5');
  assert.equal(url.searchParams.get('lng'), '-121.5');
  assert.equal(url.searchParams.get('radius'), '50');
  // The API cuts at the limit before any order: a small one would sort and
  // filter a handful of arbitrary photos (a 360° filter could find none).
  assert.equal(url.searchParams.get('limit'), '100', "the API's most");
  assert.match(url.searchParams.get('fields'), /computed_geometry/);
  assert.match(url.searchParams.get('fields'), /is_pano/);
});

test('with a Graph endpoint, sequence lookups go there without a token', async () => {
  const { calls, fetchImpl } = fakeFetch(() =>
    jsonResponse({ data: [{ id: '1', geometry: { coordinates: [1, 2] } }] }),
  );
  const source = createMapillarySource({
    graphEndpoint: '/api/mapillary/graph',
    fetchImpl,
  });
  assert.equal(source.graphEndpoint, '/api/mapillary/graph/');
  assert.equal(source.hasToken(), false);
  const images = await source.getSequenceImages('seq-1');
  assert.equal(images.length, 1);
  const url = new URL(calls[0].url, 'http://localhost');
  assert.equal(url.pathname, '/api/mapillary/graph/images');
  assert.equal(url.searchParams.get('sequence_ids'), 'seq-1');
  assert.equal(url.searchParams.has('access_token'), false);
});

test('Graph endpoint errors keep their status', async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({ error: 'no_key', keyRequired: true }, 503),
  );
  const source = createMapillarySource({
    graphEndpoint: '/api/mapillary/graph/',
    fetchImpl,
  });
  await assert.rejects(
    () => source.getSequenceImages('1'),
    (error) => error.status === 503 && error.keyRequired === true,
  );
});

test('a nearest-image search that never answers is given up, body included', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { NEAREST_TIMEOUT_MS } = await import('./policy.js');
  // Headers arrive; the body never ends, and the fetch ignores its signal.
  const { fetchImpl } = fakeFetch(() => ({
    ok: true,
    status: 200,
    json: () => new Promise(() => {}),
  }));
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  const pending = source.nearestImages({ lat: 1, lon: 2 });
  const outcome = pending.then(
    () => 'answered',
    (error) => error,
  );
  await Promise.resolve();
  t.mock.timers.tick(NEAREST_TIMEOUT_MS);
  const error = await outcome;
  assert.ok(error instanceof MapillarySourceError, String(error));
  assert.equal(error.status, 504);
  assert.equal(error.keyRequired, false, 'not a key problem');
  // English data, shown in the interface language like the other sources'.
  const { setLocale } = await import('../../../../i18n/index.js');
  const { translateStreetLevelError } =
    await import('../../../../ui/streetLevelPresentation.js');
  assert.equal(
    translateStreetLevelError(error.message),
    'Mapillary did not answer in time — try again',
  );
  for (const [locale, expected] of [
    ['de', /nicht rechtzeitig/],
    ['ja', /時間内に応答/],
  ]) {
    setLocale(locale);
    try {
      assert.match(translateStreetLevelError(error.message), expected, locale);
    } finally {
      setLocale('en');
    }
  }
});

test('the caller’s abort still ends a nearest-image search before its deadline', async () => {
  const { fetchImpl } = fakeFetch(
    (_url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason)),
      ),
  );
  const source = createMapillarySource({ token: 'MLY|1|abc', fetchImpl });
  const controller = new AbortController();
  const pending = source.nearestImages(
    { lat: 1, lon: 2 },
    { signal: controller.signal },
  );
  const reason = new Error('the turn moved on');
  controller.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
});

test('an overview refusal keeps its status and wait', async () => {
  const source = createMapillarySource({
    fetchImpl: async () =>
      Response.json(
        { error: 'rate limited', retryAfter: 600 },
        { status: 429 },
      ),
  });
  await assert.rejects(source.getOverview(), {
    name: 'MapillarySourceError',
    status: 429,
    retryAfterSec: 600,
  });
});

test('an oversized overview error body keeps the status without reading the whole stream', async () => {
  let pulled = 0;
  const chunk = new Uint8Array(64 * 1024);
  const source = createMapillarySource({
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(chunk);
            pulled += chunk.length;
            if (pulled >= 1024 * 1024) controller.close();
          },
        }),
        { status: 500 },
      ),
  });
  await assert.rejects(source.getOverview(), {
    name: 'MapillarySourceError',
    status: 500,
    payload: null,
  });
  assert.ok(pulled < 1024 * 1024);
});

test('truncating overview cells marks the result partial', async () => {
  const cells = Array(20_001).fill([0, 0, 1]);
  const source = createMapillarySource({
    fetchImpl: async () =>
      Response.json({ configured: true, cells, partial: false }),
  });
  const overview = await source.getOverview();
  assert.equal(overview.cells.length, 20_000);
  assert.equal(overview.partial, true);
});
