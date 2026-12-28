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

test('a shared lookup outlives one cancelled caller', async () => {
  let release;
  const signals = [];
  const places = createGeocodePlaceService({
    fetchImpl: (url, { signal }) => {
      signals.push(signal);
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
});

test('without a server geocoder, names resolve through the keyless geocoder', async () => {
  const asked = [];
  const places = createGeocodePlaceService({
    fetchImpl: async () =>
      Response.json(
        {
          error: 'Place search is not configured',
          code: 'NOMINATIM_DISABLED',
          retryable: false,
        },
        { status: 503 },
      ),
    keylessGeocoder: {
      geocode: async (name) => {
        asked.push(name);
        return name === 'Paris'
          ? {
              place: {
                lat: 48.8566,
                lng: 2.3522,
                name: 'Paris',
                label: 'Paris, France',
                viewport: {
                  southwest: { lat: 48.81, lng: 2.22 },
                  northeast: { lat: 48.9, lng: 2.47 },
                },
              },
              answered: true,
            }
          : { place: null, answered: true };
      },
    },
  });
  const paris = await places.resolve('Paris');
  assert.equal(paris.name, 'Paris, France');
  assert.deepEqual(paris.point, { lat: 48.8566, lon: 2.3522 });
  assert.deepEqual(paris.bounds, {
    west: 2.22,
    south: 48.81,
    east: 2.47,
    north: 48.9,
  });
  assert.equal(await places.resolve('Nowhere-at-all'), null);
  assert.deepEqual(asked, ['Paris', 'Nowhere-at-all']);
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

const searchOff = async () =>
  Response.json({ code: 'NOMINATIM_DISABLED' }, { status: 503 });

test('a keyless geocoder that did not answer is a failure, not a missing place', async () => {
  let up = false;
  const places = createGeocodePlaceService({
    fetchImpl: searchOff,
    keylessGeocoder: {
      geocode: async () =>
        up
          ? {
              place: { lat: 48.8566, lng: 2.3522, name: 'Paris' },
              answered: true,
            }
          : { place: null, answered: false },
    },
  });
  await assert.rejects(places.resolve('Paris'), /did not answer/);
  up = true;
  assert.equal(
    (await places.resolve('Paris')).name,
    'Paris',
    'the failure was not cached',
  );
});

test('a provisional keyless place is answered with but not cached', async () => {
  const answers = [
    { place: { name: 'Kolno', lat: 53.41, lng: 21.93 }, provisional: true },
    { place: { name: 'Cologne', lat: 50.94, lng: 6.96 } },
  ];
  let asked = 0;
  const places = createGeocodePlaceService({
    fetchImpl: searchOff,
    keylessGeocoder: {
      geocode: async () => ({ ...answers[asked++], answered: true }),
    },
  });
  assert.equal((await places.resolve('Köln')).name, 'Kolno');
  assert.equal((await places.resolve('Köln')).name, 'Cologne');
  assert.equal((await places.resolve('Köln')).name, 'Cologne');
  assert.equal(asked, 2, 'the final place is cached');
});

test('the keyless geocoder prefers the current view too', async () => {
  const view = '30.2000,-97.8500|30.3200,-97.7000';
  const asked = [];
  const places = createGeocodePlaceService({
    bounds: () => view,
    fetchImpl: searchOff,
    keylessGeocoder: {
      geocode: async (name, { bias }) => {
        asked.push([name, bias]);
        return { place: null, answered: true };
      },
    },
  });
  await places.resolve('Zilker Park');
  assert.deepEqual(asked, [['Zilker Park', view]]);
});

test('with no keyless geocoder, only the app route is asked', async () => {
  const places = createGeocodePlaceService({ fetchImpl: searchOff });
  await assert.rejects(places.resolve('Paris'), /Geocode HTTP 503/);
});

test('a server geocoder that failed is not replaced by the keyless one', async () => {
  const places = createGeocodePlaceService({
    fetchImpl: async () => new Response('busy', { status: 502 }),
    keylessGeocoder: { geocode: () => assert.fail('the keyless was asked') },
  });
  await assert.rejects(places.resolve('Paris'), /Geocode HTTP 502/);
});

test('a lookup names the page language and is cached apart per language', async () => {
  const requests = [];
  let language = 'sv';
  const places = createGeocodePlaceService({
    language: () => language,
    fetchImpl: async (url) => {
      requests.push(new URL(url, 'http://localhost').searchParams.get('lang'));
      return Response.json(answer);
    },
  });
  await places.resolve('Tokyo');
  await places.resolve('Tokyo');
  language = 'en';
  await places.resolve('Tokyo');
  // English asks without `lang`.
  assert.deepEqual(requests, ['sv', null]);
});

test('a failed lookup says why, from the reason the route gave', async () => {
  const places = createGeocodePlaceService({
    fetchImpl: async () =>
      Response.json(
        { error: 'Place search is busy', code: 'BUSY' },
        { status: 429 },
      ),
  });
  const failure = await places.resolve('Paris').catch((error) => error);
  assert.match(failure.message, /^Geocode HTTP 429: BUSY$/);
  assert.equal(failure.status, 429);
  assert.equal(failure.reason, 'BUSY');
  const bare = createGeocodePlaceService({
    fetchImpl: async () => new Response('down', { status: 502 }),
  });
  const plain = await bare.resolve('Paris').catch((error) => error);
  assert.equal(plain.message, 'Geocode HTTP 502');
  assert.equal(plain.reason, null);
});

test('a place answered in another language keeps its English name', async () => {
  const resolve = (extra) =>
    createGeocodePlaceService({
      fetchImpl: async () =>
        Response.json({ results: [{ ...answer.results[0], ...extra }] }),
    }).resolve('Bayern');
  const place = await resolve({ english_name: 'Bavaria, Germany' });
  assert.equal(place.englishName, 'Bavaria, Germany');
  assert.equal('englishName' in (await resolve({})), false);
});

test('a partial match keeps its mark through the place lookup', async () => {
  const places = createGeocodePlaceService({
    fetchImpl: async () =>
      Response.json({
        results: [{ ...answer.results[0], partial_match: true }],
      }),
  });
  assert.equal((await places.resolve('Tokio')).partial_match, true);
});
