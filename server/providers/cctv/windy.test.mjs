import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  _resetWindyStateForTest,
  loadWindySourcesFromApi,
  normalizeWindyWebcam,
  resolveWindyFrameUrl,
  windyListUrl,
  windyProvenance,
} from './windy.js';

const HEADER = 'x-windy-' + 'api-key';
const row = (id, extra = {}) => ({
  webcamId: id,
  title: `Cam ${id}`,
  status: 'active',
  lastUpdatedOn: '2026-12-12T10:00:00.000Z',
  location: {
    latitude: 30.27,
    longitude: -97.74,
    city: 'Austin',
    country: 'United States',
  },
  images: {
    current: { preview: `https://imgproxy.windy.com/_/preview/${id}.jpg` },
  },
  player: {
    day: `https://webcams.windy.com/webcams/public/embed/player/${id}/day`,
  },
  urls: { detail: `https://www.windy.com/webcams/${id}` },
  ...extra,
});

beforeEach(() => _resetWindyStateForTest());

test('no key: zero requests, one warning, empty list', async (t) => {
  const fetchImpl = t.mock.fn();
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(await loadWindySourcesFromApi({}, {}, { fetchImpl }), []);
  assert.deepEqual(await loadWindySourcesFromApi({}, {}, { fetchImpl }), []);
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 1);
});

test('request shape: scoped v3 URL, key only in header', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ total: 1, webcams: [row(1)] });
  };
  const env = {
    WINDY_WEBCAMS_KEY: 'k-test',
    WINDY_WEBCAMS_NEARBY: '30.27,-97.74,20',
  };
  const out = await loadWindySourcesFromApi({}, env, { fetchImpl });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.ok(url.startsWith('https://api.windy.com/webcams/api/v3/webcams?'));
  assert.match(url, /nearby=/);
  assert.match(url, /include=/);
  assert.ok(!url.includes('k-test'));
  assert.equal(init.headers[HEADER], 'k-test');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal);
  assert.equal(out.length, 1);
  assert.equal(out[0].provider, 'Windy.com');
  assert.equal(out[0].provenance.source, 'windy');
});

test('unscoped and past-offset requests are refused', () => {
  assert.equal(windyListUrl({}), '');
  assert.equal(
    windyListUrl({ nearby: { lat: 1, lon: 1, radiusKm: 10 }, offset: 1050 }),
    '',
  );
});

test('offset never exceeds 1000', async () => {
  const offsets = [];
  const fetchImpl = async (url) => {
    offsets.push(Number(new URL(url).searchParams.get('offset') || 0));
    const base = offsets.length * 100;
    return Response.json({
      total: 5000,
      webcams: Array.from({ length: 50 }, (_, i) => row(base + i)),
    });
  };
  const env = {
    WINDY_WEBCAMS_KEY: 'k',
    WINDY_WEBCAMS_NEARBY: '30,-97,50',
    CCTV_WINDY_MAX_SOURCES: '1000',
  };
  await loadWindySourcesFromApi({}, env, { fetchImpl });
  assert.ok(offsets.length > 1);
  assert.ok(Math.max(...offsets) <= 1000);
});

test('normalization drops inactive and off-host images', () => {
  assert.equal(normalizeWindyWebcam(row(2, { status: 'inactive' })), null);
  assert.equal(
    normalizeWindyWebcam(
      row(3, {
        images: { current: { preview: 'https://evil.example/x.jpg' } },
      }),
    ),
    null,
  );
  const cam = normalizeWindyWebcam(row(4), {
    now: Date.parse('2026-12-12T10:05:00Z'),
  });
  assert.equal(cam.id, 'windy-4');
  assert.equal(cam.city, 'Austin');
  assert.equal(cam.sourceUrl, 'https://www.windy.com/webcams/4');
  assert.ok(
    cam.playerUrl.startsWith('https://webcams.windy.com/webcams/public/'),
  );
});

test('expiry: fresh URL reused, stale refreshed via header, failure is expired', async (t) => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const cam = normalizeWindyWebcam(row(5), { now });
  const env = { WINDY_WEBCAMS_KEY: 'k' };
  const none = t.mock.fn();
  const fresh = await resolveWindyFrameUrl(cam, {
    env,
    now: now + 60_000,
    fetchImpl: none,
  });
  assert.equal(fresh.ok, true);
  assert.equal(none.mock.callCount(), 0);

  const ok = async (url, init) => {
    assert.match(url, /webcamIds=5/);
    assert.equal(init.headers[HEADER], 'k');
    return Response.json({
      webcams: [
        row(5, {
          images: {
            current: { preview: 'https://imgproxy.windy.com/_/new/5.jpg' },
          },
        }),
      ],
    });
  };
  const refreshed = await resolveWindyFrameUrl(cam, {
    env,
    now: now + 20 * 60_000,
    fetchImpl: ok,
  });
  assert.equal(refreshed.ok, true);
  assert.match(refreshed.url, /new\/5/);

  _resetWindyStateForTest();
  const bad = async () => new Response('nope', { status: 500 });
  const failed = await resolveWindyFrameUrl(cam, {
    env,
    now: now + 20 * 60_000,
    fetchImpl: bad,
  });
  assert.equal(failed.ok, false);
  assert.ok(['expired', 'unavailable'].includes(failed.health));

  const noKey = await resolveWindyFrameUrl(cam, {
    env: {},
    now: now + 20 * 60_000,
    force: true,
  });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.health, 'expired');
});

test('provenance envelope', () => {
  const p = windyProvenance({
    webcamId: 9,
    title: 'Cam 9',
    webcamUrl: 'https://www.windy.com/webcams/9',
    playerUrl: 'https://webcams.windy.com/webcams/public/embed/player/9/day',
    capturedAt: '2026-12-12T10:00:00.000Z',
    now: Date.parse('2026-12-12T10:01:00Z'),
  });
  assert.equal(p.source, 'windy');
  assert.equal(p.health, 'ok');
  assert.equal(p.webcamUrl, 'https://www.windy.com/webcams/9');
  const expired = windyProvenance({
    webcamId: 9,
    health: 'expired',
    now: Date.now(),
  });
  assert.equal(expired.health, 'expired');
});
