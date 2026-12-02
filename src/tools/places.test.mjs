import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeocodePlaceService } from './places.js';

const answer = {
  results: [
    {
      formatted_address: 'Tokyo, Japan',
      geometry: { location: { lat: 35.68, lng: 139.76 } },
    },
  ],
};

test('place lookups are cached by name for a while, and failures are not', async () => {
  let clock = 0;
  const requests = [];
  let fail = true;
  const places = createGeocodePlaceService({
    now: () => clock,
    cacheMs: 1000,
    fetchImpl: async (url) => {
      requests.push(url);
      if (fail) return new Response(null, { status: 503 });
      return Response.json(answer);
    },
  });
  await assert.rejects(places.resolve('Tokyo'), /Geocode HTTP 503/);
  fail = false;
  const first = await places.resolve('Tokyo');
  assert.deepEqual(first.point, { lat: 35.68, lon: 139.76 });
  assert.equal(await places.resolve(' tokyo '), first);
  assert.equal(requests.length, 2);
  clock = 2000;
  await places.resolve('Tokyo');
  assert.equal(requests.length, 3);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(places.resolve('Tokyo', { signal: aborted.signal }));
});

test('a lookup every caller abandoned is cancelled and not reused', async () => {
  const signals = [];
  const places = createGeocodePlaceService({
    fetchImpl: (url, { signal }) => {
      signals.push(signal);
      if (signals.length === 1)
        return new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      return Promise.resolve(Response.json(answer));
    },
  });
  const caller = new AbortController();
  const first = places.resolve('Tokyo', { signal: caller.signal });
  caller.abort();
  await assert.rejects(first);
  assert.equal(signals[0].aborted, true);
  const again = await places.resolve('Tokyo');
  assert.deepEqual(again.point, { lat: 35.68, lon: 139.76 });
  assert.equal(signals.length, 2);
});

test('a shared lookup outlives one cancelled caller, and times out on its own', async () => {
  let release;
  const signals = [];
  const places = createGeocodePlaceService({
    timeoutMs: 50,
    fetchImpl: (url, { signal }) => {
      signals.push(signal);
      if (url.includes('Slow'))
        return new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      return new Promise((resolve) => {
        release = () => resolve(Response.json(answer));
      });
    },
  });
  const leaving = new AbortController();
  const gone = places.resolve('Tokyo', { signal: leaving.signal });
  const staying = places.resolve('Tokyo', {
    signal: new AbortController().signal,
  });
  leaving.abort();
  await assert.rejects(gone);
  assert.equal(signals[0].aborted, false);
  release();
  assert.deepEqual((await staying).point, { lat: 35.68, lon: 139.76 });
  await assert.rejects(
    places.resolve('Slow'),
    (error) => error.name === 'TimeoutError',
  );
  await places.resolve('Slow').catch(() => {});
  assert.equal(signals.length, 3, 'a timed-out lookup is not cached');
});

test('a place name is looked up near the current view, and plan_route uses it', async () => {
  // Over Austin, "Zilker Park" is the park: the lookup sends the view box,
  // which the geocoder prefers, and a lookup from another view is its own.
  let view = '30.2000,-97.8500|30.3200,-97.7000';
  const requests = [];
  const places = createGeocodePlaceService({
    bounds: () => view,
    fetchImpl: async (url) => {
      requests.push(new URL(url, 'http://app.test'));
      return Response.json({
        results: [
          {
            formatted_address: 'Zilker Park, Austin',
            geometry: { location: { lat: 30.267, lng: -97.773 } },
          },
        ],
      });
    },
  });
  const { composeCatalog, coreTools } = await import('./index.js');
  const routed = [];
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      places,
      routing: {
        async route(points, profile) {
          routed.push([points, profile]);
          return {
            ok: true,
            distanceM: 2400,
            durationS: 1800,
            geometry: points.map(({ lon, lat }) => [lon, lat]),
          };
        },
      },
    },
  });
  const result = await catalog.call('plan_route', {
    from: { place: 'Texas State Capitol' },
    to: { place: 'Zilker Park' },
    mode: 'walk',
  });
  assert.match(result.summary, /Walk from/);
  assert.deepEqual(
    requests.map((url) => url.searchParams.get('bounds')),
    [view, view],
  );
  assert.equal(routed[0][1], 'foot');
  view = '40.7000,-74.0200|40.8000,-73.9000';
  await places.resolve('Zilker Park');
  assert.equal(requests.length, 3, 'another view looks the name up again');
  assert.equal(requests[2].searchParams.get('bounds'), view);
});

test('without a view a place name is looked up with no box', async () => {
  const requests = [];
  const places = createGeocodePlaceService({
    fetchImpl: async (url) => {
      requests.push(new URL(url, 'http://app.test'));
      return Response.json(answer);
    },
  });
  await places.resolve('Tokyo');
  assert.equal(requests[0].searchParams.has('bounds'), false);
});
