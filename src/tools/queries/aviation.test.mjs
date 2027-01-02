import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { airlineDesignator } from './aviation.js';
import { LiveSourceError } from '../../sources/live/contract.js';
import { createMcpServer } from '../mcp/index.js';
import { createBundledOutlineService } from '../outlines.js';
import { createToolServices } from '../services.js';

const record = (id, latitude, longitude, extra = {}) => ({
  id,
  reference: id,
  latitude,
  longitude,
  callsign: null,
  originCountry: null,
  positionTimeMs: Date.UTC(2026, 0, 1),
  contactTimeMs: Date.UTC(2026, 0, 1, 0, 0, 5),
  baroAltitudeM: 10000,
  ellipsoidAltitudeM: null,
  onGround: false,
  speedMps: 230.04,
  courseDeg: 90.4,
  verticalRateMps: 0,
  category: null,
  typeCode: null,
  registration: null,
  operator: null,
  ...extra,
});
const snapshot = (records, extra = {}) => ({
  records,
  complete: true,
  source: 'Test feed',
  coverage: 'test coverage',
  observedAtMs: Date.UTC(2026, 0, 1),
  freshness: 'current',
  ...extra,
});
const feed = (records, { track = [], enrichment = {}, ...extra } = {}) => {
  const calls = [];
  return {
    calls,
    async getSnapshot(query) {
      calls.push(query);
      return snapshot(records, extra);
    },
    async getTrack(reference) {
      calls.push(reference);
      return { records: track, complete: false };
    },
    async getEnrichment({ kind, id }) {
      calls.push(`${kind}:${id}`);
      return enrichment[`${kind}:${id}`] ?? { found: false };
    },
  };
};
const civil = [
  record('aaa111', 37.7, -122.4, {
    callsign: 'UAL123',
    originCountry: 'United States',
  }),
  record('bbb222', 37.58, -122.28, { onGround: true, baroAltitudeM: 0 }),
  record('ccc333', 51.5, -0.1, { callsign: 'BAW1' }),
];
const military = [
  record('ae0001', 37.6, -122.3, {
    callsign: 'RCH123',
    registration: '07-7175',
    typeCode: 'C17',
  }),
];
const bay = { lat: 37.6, lon: -122.3, radius_km: 60 };

test('aircraft in an area are filtered, nearest first, with source details', async () => {
  const aircraft = feed(civil);
  const catalog = composeCatalog({ tools: coreTools, services: { aircraft } });
  const result = await catalog.call('aircraft_in_area', { area: bay });
  assert.equal(result.summary, '2 aircraft in 60 km around 37.600, -122.300.');
  assert.deepEqual(
    result.data.rows.map((row) => row.id),
    ['bbb222', 'aaa111'],
  );
  assert.deepEqual(aircraft.calls[0], { latitude: 37.6, longitude: -122.3 });
  assert.deepEqual(result.data.rows[1], {
    id: 'aaa111',
    callsign: 'UAL123',
    lat: 37.7,
    lon: -122.4,
    altitude_m: 10000,
    on_ground: false,
    speed_mps: 230,
    course_deg: 90,
    vertical_rate_mps: 0,
    type_code: null,
    registration: null,
    operator: null,
    origin_country: 'United States',
    last_contact: '2026-01-01T00:00:05.000Z',
    distance_km: 14.2,
  });
  assert.equal(result.data.source, 'Test feed');
  assert.equal(result.data.observed_at, '2026-01-01T00:00:00.000Z');

  const airborne = await catalog.call('aircraft_in_area', {
    area: bay,
    airborne_only: true,
  });
  assert.deepEqual(
    airborne.data.rows.map((row) => row.id),
    ['aaa111'],
  );
  const low = await catalog.call('aircraft_in_area', {
    area: bay,
    max_altitude_m: 100,
  });
  assert.deepEqual(
    low.data.rows.map((row) => row.id),
    ['bbb222'],
  );
});

test('the military feed is used on request and reported when missing', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed(civil),
      military: feed(military, { freshness: 'stale' }),
    },
  });
  const result = await catalog.call('aircraft_in_area', {
    area: bay,
    military: true,
  });
  assert.equal(
    result.summary,
    '1 military aircraft in 60 km around 37.600, -122.300 (data may be stale).',
  );
  assert.equal(result.data.rows[0].registration, '07-7175');
  const civilOnly = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(civil) },
  });
  await assert.rejects(
    civilOnly.call('aircraft_in_area', { area: bay, military: true }),
    (error) => error.code === 'unsupported',
  );
});

test('an aircraft course that rounds to 360 reads as 0', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed([
        record('ddd444', 37.6, -122.3, { callsign: 'N360', courseDeg: 359.6 }),
      ]),
    },
  });
  const result = await catalog.call('find_aircraft', { callsign: 'N360' });
  assert.equal(result.data.rows[0].course_deg, 0);
});

test('aircraft are found by exactly one identifier across feeds', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(civil), military: feed(military) },
  });
  const byCallsign = await catalog.call('find_aircraft', {
    callsign: 'ual123',
  });
  assert.equal(byCallsign.summary, 'Found 1 aircraft with callsign UAL123.');
  assert.deepEqual(
    byCallsign.data.rows.map((row) => row.id),
    ['aaa111'],
  );
  assert.equal(byCallsign.data.rows[0].distance_km, undefined);
  const byRegistration = await catalog.call('find_aircraft', {
    registration: '07-7175',
  });
  assert.deepEqual(
    byRegistration.data.rows.map((row) => row.id),
    ['ae0001'],
  );
  const none = await catalog.call('find_aircraft', { icao24: 'ABCDEF' });
  assert.equal(
    none.summary,
    'No aircraft with icao24 ABCDEF is currently reported.',
  );
  await assert.rejects(catalog.call('find_aircraft', {}), /exactly one/);
  await assert.rejects(
    catalog.call('find_aircraft', { callsign: 'UAL123', icao24: 'aaa111' }),
    /exactly one/,
  );
  await assert.rejects(
    catalog.call('find_aircraft', { icao24: 'xyz' }),
    /must match/,
  );
});

test('a US tail number finds the aircraft in the civil feed by its address', async () => {
  // The civil feed reports addresses, never registrations.
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed([
        ...civil,
        record('a835af', 34.1, -118.2, { callsign: 'N628TS' }),
      ]),
      military: feed(military),
    },
  });
  const found = await catalog.call('find_aircraft', { registration: 'n628ts' });
  assert.deepEqual(
    found.data.rows.map((row) => row.id),
    ['a835af'],
  );
  assert.equal(found.data.icao24, 'a835af');
  assert.equal(
    found.summary,
    'Found 1 aircraft with registration N628TS (ICAO address a835af).',
  );
  // One not flying says which address was looked for.
  const none = await catalog.call('find_aircraft', { registration: 'N89321' });
  assert.equal(none.data.rows.length, 0);
  assert.match(
    none.summary,
    /^No aircraft with registration N89321 \(ICAO address a[0-9a-f]{5}\) is currently reported\./,
  );
  // Given as a callsign, as a light aircraft flies with its tail number, it
  // is found by its address even when the feed reports no callsign for it.
  const quiet = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed([...civil, record('a835af', 34.1, -118.2)]),
      military: feed(military),
    },
  });
  const asCallsign = await quiet.call('find_aircraft', { callsign: 'N628TS' });
  assert.deepEqual(
    asCallsign.data.rows.map((row) => row.id),
    ['a835af'],
  );
  assert.equal(asCallsign.data.icao24, 'a835af');
  // A callsign that is no N-number is matched as a callsign only.
  const airline = await catalog.call('find_aircraft', { callsign: 'UAL123' });
  assert.equal(airline.data.icao24, undefined);
  // A registration from elsewhere is still looked for in the military feed only.
  const elsewhere = await catalog.call('find_aircraft', {
    registration: '07-7175',
  });
  assert.deepEqual(
    elsewhere.data.rows.map((row) => row.id),
    ['ae0001'],
  );
  assert.equal(elsewhere.data.icao24, undefined);
  assert.deepEqual(
    elsewhere.data.feeds.map((f) => f.feed),
    ['military'],
  );
});

test('tracks are ordered and thinned to 200 points', async () => {
  const start = Date.UTC(2026, 0, 1);
  const track = Array.from({ length: 450 }, (_, index) => ({
    latitude: 37 + index / 1000,
    longitude: -122,
    observedAtMs: start + (449 - index) * 1000,
    baroAltitudeM: 1000,
    onGround: false,
  }));
  const aircraft = feed(civil, { track });
  const catalog = composeCatalog({ tools: coreTools, services: { aircraft } });
  const result = await catalog.call('get_aircraft_track', { icao24: 'AAA111' });
  assert.equal(aircraft.calls[0], 'aaa111');
  assert.equal(
    result.summary,
    '450 positions for aaa111 from 2026-01-01T00:00:00.000Z to 2026-01-01T00:07:29.000Z.',
  );
  assert.deepEqual(
    {
      total: result.data.total,
      returned: result.data.returned,
      thinned: result.data.thinned,
    },
    { total: 450, returned: 200, thinned: true },
  );
  assert.equal(result.data.points[0].time, '2026-01-01T00:00:00.000Z');
  assert.equal(result.data.points.at(-1).time, '2026-01-01T00:07:29.000Z');
  const empty = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(civil) },
  });
  assert.equal(
    (await empty.call('get_aircraft_track', { icao24: 'aaa111' })).summary,
    'No recent track is available for aaa111.',
  );
  const failing = (status) => ({
    getSnapshot: async () => snapshot([]),
    getTrack: async () => {
      throw new LiveSourceError('unavailable', `OpenSky HTTP ${status}`, {
        status,
      });
    },
  });
  const unknown = composeCatalog({
    tools: coreTools,
    services: { aircraft: failing(404) },
  });
  assert.equal(
    (await unknown.call('get_aircraft_track', { icao24: 'abcdef' })).summary,
    'No recent track is available for abcdef.',
  );
  const down = composeCatalog({
    tools: coreTools,
    services: { aircraft: failing(502) },
  });
  await assert.rejects(
    down.call('get_aircraft_track', { icao24: 'abcdef' }),
    (error) => error.code === 'unavailable',
  );
});

test('military track history is unsupported by the default composition and kept for custom sources', async () => {
  const requests = [];
  const services = createToolServices({
    fetchImpl: async (url) => {
      requests.push(String(url));
      throw new Error('no request expected');
    },
    appUrl: 'http://localhost:5173',
  });
  const catalog = composeCatalog({ tools: coreTools, services });
  await assert.rejects(
    catalog.call('get_aircraft_track', { icao24: 'AE0001', military: true }),
    (error) =>
      error.name === 'ToolError' &&
      error.code === 'unsupported' &&
      /military/.test(error.message),
  );
  const server = createMcpServer({ catalog, name: 'test', version: '1.0.0' });
  const { result } = await server.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'get_aircraft_track',
      arguments: { icao24: 'ae0001', military: true },
    },
  });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.error, 'unsupported');
  assert.doesNotMatch(result.content[0].text, /try again|later/i);
  assert.deepEqual(requests, []);

  const track = [
    {
      latitude: 37.6,
      longitude: -122.3,
      observedAtMs: Date.UTC(2026, 0, 1),
      baroAltitudeM: 3000,
      onGround: false,
    },
  ];
  const custom = feed(military, { track });
  const withHistory = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(civil), military: custom },
  });
  const kept = await withHistory.call('get_aircraft_track', {
    icao24: 'AE0001',
    military: true,
  });
  assert.equal(custom.calls[0], 'ae0001');
  assert.equal(kept.data.total, 1);
  assert.equal(kept.data.view.follow.kind, 'military_aircraft');
});

test('aircraft info combines type and route lookups', async () => {
  const aircraft = feed(civil, {
    enrichment: {
      'type:aaa111': {
        found: true,
        typeCode: 'B738',
        typeName: 'Boeing 737-800',
        registration: 'N12345',
      },
      'route:UAL123': {
        found: true,
        airline: 'United Airlines',
        origin: { code: 'SFO', name: 'San Francisco', lat: 37.6, lon: -122.4 },
        destination: { code: 'EWR', name: 'Newark', lat: 40.7, lon: -74.2 },
      },
    },
  });
  const catalog = composeCatalog({ tools: coreTools, services: { aircraft } });
  const both = await catalog.call('get_aircraft_info', {
    icao24: 'AAA111',
    callsign: 'ual123',
  });
  assert.equal(
    both.summary,
    'Aircraft aaa111 is Boeing 737-800 (N12345); flight UAL123 flies SFO to EWR (United Airlines).',
  );
  assert.equal(both.data.route.destination.name, 'Newark');
  const unknown = await catalog.call('get_aircraft_info', { callsign: 'XYZ9' });
  assert.equal(unknown.summary, 'No route is known for XYZ9.');
  assert.deepEqual(unknown.data, { aircraft: null, route: null });
  await assert.rejects(
    catalog.call('get_aircraft_info', {}),
    /icao24, callsign or both/,
  );
});

test('live source failures become tool errors with retry guidance', async () => {
  const limited = {
    getSnapshot: async () => {
      throw new LiveSourceError('limited', 'OpenSky rate limited', {
        retryAfterMs: 45000,
      });
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: limited },
  });
  await assert.rejects(
    catalog.call('aircraft_in_area', { area: bay }),
    (error) =>
      error.name === 'ToolError' &&
      error.code === 'retry_later' &&
      error.retryAfterSeconds === 45 &&
      error.message === 'OpenSky rate limited',
  );
});

test('aircraft searches keep the feeds that answered and name the others', async () => {
  const down = {
    getSnapshot: async () => {
      throw new LiveSourceError('unavailable', 'OpenSky HTTP 503');
    },
  };
  const military = feed([
    record('ae1234', 38, -77, { callsign: 'RCH123', registration: '05-5140' }),
  ]);
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: down, military },
  });
  const byCallsign = await catalog.call('find_aircraft', {
    callsign: 'rch123',
  });
  assert.equal(
    byCallsign.summary,
    'Found 1 aircraft with callsign RCH123. The civil feed did not answer.',
  );
  assert.deepEqual(byCallsign.data.unavailable_feeds, ['civil']);
  const civil = feed([]);
  const byRegistration = await composeCatalog({
    tools: coreTools,
    services: { aircraft: civil, military },
  }).call('find_aircraft', { registration: '05-5140' });
  assert.equal(byRegistration.data.rows[0].id, 'ae1234');
  assert.deepEqual(byRegistration.data.unavailable_feeds, []);
  assert.equal(civil.calls.length, 0);
  await assert.rejects(
    composeCatalog({
      tools: coreTools,
      services: { aircraft: down, military: down },
    }).call('find_aircraft', { callsign: 'RCH123' }),
    (error) =>
      error.code === 'unavailable' && error.message === 'OpenSky HTTP 503',
  );
});

test('a regional fallback feed is named in the answer', async () => {
  const regional = feed([record('abc123', 37.6, -122.3)], {
    source: 'adsb.lol',
    coverage: '250nm regional fallback',
  });
  const result = await composeCatalog({
    tools: coreTools,
    services: { aircraft: regional },
  }).call('aircraft_in_area', {
    area: { lat: 37.6, lon: -122.3, radius_km: 20 },
  });
  assert.match(result.summary, /\(regional feed: 250nm regional fallback\)\.$/);
});

// Sweden's box takes in Copenhagen, which its outline does not.
const sweden = {
  resolve: async () => ({
    name: 'Sweden',
    bounds: { west: 10.6, south: 55.1, east: 24.2, north: 69.1 },
    point: { lat: 60.1, lon: 18.6 },
  }),
};
const overSwedenAndCopenhagen = [
  record('swe001', 59.65, 17.92),
  record('dnk001', 55.62, 12.65),
];

test('a count for a place name says it is over a box around the place', async () => {
  const result = await composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(overSwedenAndCopenhagen), places: sweden },
  }).call('aircraft_in_area', {
    area: { place: 'Sweden' },
    group_by: 'type_code',
  });
  assert.equal(
    result.summary,
    '2 aircraft in a box around Sweden, not its outline; no type reported.',
  );
  assert.deepEqual(result.data.counted_over, {
    kind: 'place_box',
    place: 'Sweden',
    bbox: [10.6, 55.1, 24.2, 69.1],
  });
});

test('a count for a country is kept by its outline, and says so', async () => {
  const result = await composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed(overSwedenAndCopenhagen),
      places: sweden,
      outlines: createBundledOutlineService(),
    },
  }).call('aircraft_in_area', {
    area: { place: 'Sweden' },
    group_by: 'type_code',
  });
  assert.equal(
    result.summary,
    '1 aircraft in the Natural Earth outline of Sweden; no type reported.',
  );
  assert.deepEqual(
    result.data.rows.map((row) => row.id),
    ['swe001'],
  );
  const { bbox, ...countedOver } = result.data.counted_over;
  assert.deepEqual(countedOver, {
    kind: 'place_outline',
    place: 'Sweden',
    source: 'Natural Earth',
    area_id: 'ne:country:sweden-sweden',
    level: 'country',
  });
  // The outline's own box, not the geocoder's.
  assert.equal(bbox.length, 4);
  assert.notDeepEqual(bbox, [10.6, 55.1, 24.2, 69.1]);
});

/** A place service that puts every name at one point with one box. */
const placedAt = (name, point, bounds, types) => ({
  resolve: async () => ({ name, bounds, point, ...(types ? { types } : {}) }),
});
const idsIn = async (place, places, records) => {
  const result = await composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed(records),
      places,
      outlines: createBundledOutlineService(),
    },
  }).call('aircraft_in_area', { area: { place } });
  return {
    ids: result.data.rows.map((row) => row.id).sort(),
    kind: result.data.counted_over.kind,
  };
};

test('an outline keeps exclaves and far parts the box leaves out, across the antimeridian', async () => {
  // The geocoder's box is the mainland; the outline has every part.
  const russia = placedAt(
    'Russia',
    { lat: 61.5, lon: 105.3 },
    { west: 27, south: 41, east: 170, north: 78 },
  );
  assert.deepEqual(
    await idsIn('Russia', russia, [
      record('moscow', 55.75, 37.62),
      // The Kaliningrad exclave, west of the box.
      record('kaliningrad', 54.71, 20.51),
      // Chukotka, east of 180°.
      record('chukotka', 65.58, -171.0),
      // Alaska, across the strait.
      record('nome', 64.5, -165.4),
      // Kazakhstan, inside the box.
      record('astana', 51.13, 71.43),
    ]),
    { ids: ['chukotka', 'kaliningrad', 'moscow'], kind: 'place_outline' },
  );
});

test('an outline leaves out a country it encloses', async () => {
  const southAfrica = placedAt(
    'South Africa',
    { lat: -30.6, lon: 22.9 },
    { west: 16.3, south: -34.9, east: 32.9, north: -22.1 },
  );
  assert.deepEqual(
    await idsIn('South Africa', southAfrica, [
      record('johannesburg', -26.2, 28.05),
      // Lesotho is a hole in South Africa's outline.
      record('maseru', -29.31, 27.48),
    ]),
    { ids: ['johannesburg'], kind: 'place_outline' },
  );
});

test('a place with no bundled outline, or one the geocoder put elsewhere, keeps the box', async () => {
  const outlines = createBundledOutlineService();
  const count = async (place, places) =>
    (
      await composeCatalog({
        tools: coreTools,
        services: { aircraft: feed(overSwedenAndCopenhagen), places, outlines },
      }).call('aircraft_in_area', { area: { place } })
    ).data.counted_over;
  // A city: the packs have countries, states and named natural regions.
  const copenhagen = placedAt(
    'Copenhagen',
    { lat: 55.68, lon: 12.57 },
    { west: 12.4, south: 55.5, east: 12.8, north: 55.8 },
  );
  assert.deepEqual(await count('Copenhagen', copenhagen), {
    kind: 'place_box',
    place: 'Copenhagen',
    bbox: [12.4, 55.5, 12.8, 55.8],
  });
  // The geocoder's "Sweden" is a place far from the country of that name.
  const elsewhere = placedAt(
    'Sweden, Maine',
    { lat: 44.13, lon: -70.82 },
    { west: -70.9, south: 44.05, east: -70.75, north: 44.2 },
  );
  assert.equal((await count('Sweden', elsewhere)).kind, 'place_box');
  // A name two countries or states share is the one the geocoder chose.
  const georgiaState = placedAt(
    'Georgia, USA',
    { lat: 32.17, lon: -82.9 },
    { west: -85.6, south: 30.36, east: -80.84, north: 35.0 },
  );
  const { bbox, ...chosen } = await count('Georgia', georgiaState);
  assert.deepEqual(chosen, {
    kind: 'place_outline',
    place: 'Georgia',
    country: 'United States of America',
    source: 'Natural Earth',
    area_id: 'ne:state:united-states-of-america-georgia-ga',
    level: 'admin1',
  });
  assert.equal(bbox.length, 4);
});

test('a state or province is named with its country', async () => {
  const texas = placedAt(
    'Texas, USA',
    { lat: 31.97, lon: -99.9 },
    { west: -106.65, south: 25.84, east: -93.51, north: 36.5 },
  );
  const result = await composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed([record('austin', 30.27, -97.74)]),
      places: texas,
      outlines: createBundledOutlineService(),
    },
  }).call('aircraft_in_area', { area: { place: 'Texas' } });
  assert.equal(
    result.summary,
    '1 aircraft in the Natural Earth outline of Texas, United States of America.',
  );
});

test('a city that shares a name with its state keeps the box, as the geocoder types it', async () => {
  const outlines = createBundledOutlineService();
  const point = { lat: 40.71, lon: -74.01 };
  const city = { west: -74.26, south: 40.48, east: -73.7, north: 40.92 };
  const state = { west: -79.76, south: 40.48, east: -71.78, north: 45.02 };
  const overNewYork = [
    record('manhattan', 40.78, -73.97),
    record('buffalo', 42.89, -78.88),
  ];
  const ask = async (places) => {
    const result = await composeCatalog({
      tools: coreTools,
      services: { aircraft: feed(overNewYork), places, outlines },
    }).call('aircraft_in_area', { area: { place: 'New York' } });
    return {
      summary: result.summary,
      ids: result.data.rows.map((row) => row.id).sort(),
    };
  };
  assert.deepEqual(
    await ask(
      placedAt('New York, NY, USA', point, city, ['locality', 'political']),
    ),
    {
      summary: '1 aircraft in a box around New York, NY, USA, not its outline.',
      ids: ['manhattan'],
    },
  );
  assert.deepEqual(
    await ask(
      placedAt('New York, USA', point, state, [
        'administrative_area_level_1',
        'political',
      ]),
    ),
    {
      summary:
        '2 aircraft in the Natural Earth outline of New York, United States of America.',
      ids: ['buffalo', 'manhattan'],
    },
  );
  // A geocoder that does not type its places: the name and the point decide.
  assert.deepEqual((await ask(placedAt('New York', point, state))).ids, [
    'buffalo',
    'manhattan',
  ]);
});

test('a town that shares a name with its island or peninsula keeps the box', async () => {
  const outlines = createBundledOutlineService();
  for (const [name, point, id] of [
    ['Ibiza', { lat: 38.91, lon: 1.43 }, 'ne:ibiza'],
    ['Coromandel', { lat: -36.8, lon: 175.5 }, 'ne:coromandel'],
  ]) {
    for (const type of [
      'locality',
      'postal_town',
      'sublocality',
      'neighborhood',
    ])
      assert.equal(
        await outlines.resolve(name, { point, types: [type, 'political'] }),
        null,
        `${name} as ${type}`,
      );
    const region = await outlines.resolve(name, {
      point,
      types: ['natural_feature'],
    });
    assert.equal(region?.id, id);
  }
});

test('a country the geocoder types as a state is counted inside its outline', async () => {
  const outlines = createBundledOutlineService();
  const types = ['administrative_area_level_1', 'political'];
  const box = { west: -6.4, south: 49.8, east: 1.8, north: 55.9 };
  const ask = async (point) => {
    const result = await composeCatalog({
      tools: coreTools,
      services: {
        aircraft: feed([
          record('london', 51.47, -0.45),
          record('cardiff', 51.48, -3.18),
        ]),
        places: placedAt('England, UK', point, box, types),
        outlines,
      },
    }).call('aircraft_in_area', { area: { place: 'England' } });
    return result.data;
  };
  const england = await ask({ lat: 52.53, lon: -1.26 });
  assert.equal(england.counted_over.kind, 'place_outline');
  assert.equal(
    england.counted_over.area_id,
    'ne:country:united-kingdom-england',
  );
  assert.deepEqual(
    england.rows.map((row) => row.id),
    ['london'],
  );
  // In Wales: inside the outline's box, but not inside the outline.
  const elsewhere = await ask({ lat: 52.3, lon: -3.7 });
  assert.equal(elsewhere.counted_over.kind, 'place_box');
});

test('a country is found by another name the pack gives it', async () => {
  const outlines = createBundledOutlineService();
  for (const [name, point, id] of [
    [
      'Serbia',
      { lat: 44.15, lon: 20.55 },
      'ne:country:republic-of-serbia-republic-of-serbia',
    ],
    [
      'Cape Verde',
      { lat: 15.1, lon: -23.6 },
      'ne:country:cabo-verde-cabo-verde',
    ],
    [
      'Timor-Leste',
      { lat: -8.5, lon: 126 },
      'ne:country:east-timor-east-timor',
    ],
  ]) {
    const outline = await outlines.resolve(name, {
      point,
      types: ['country', 'political'],
    });
    assert.equal(outline?.id, id, name);
  }
});

test('a place named in another language is counted inside the outline of the place the geocoder found', async () => {
  const outlines = createBundledOutlineService();
  const country = ['country', 'political'];
  const state = ['administrative_area_level_1', 'political'];
  const count = async (asked, places) =>
    (
      await composeCatalog({
        tools: coreTools,
        services: { aircraft: feed(overSwedenAndCopenhagen), places, outlines },
      }).call('aircraft_in_area', { area: { place: asked } })
    ).data;
  const box = { west: 10.6, south: 55.1, east: 24.2, north: 69.1 };
  const sverige = await count(
    'Sverige',
    placedAt('Sweden', { lat: 62, lon: 15 }, box, country),
  );
  assert.equal(sverige.counted_over.area_id, 'ne:country:sweden-sweden');
  assert.equal(sverige.counted_over.place, 'Sweden');
  assert.deepEqual(
    sverige.rows.map((row) => row.id),
    ['swe001'],
  );
  for (const [asked, name, lat, lon, types, id] of [
    [
      'Deutschland',
      'Germany',
      51.16,
      10.45,
      country,
      'country:germany-germany',
    ],
    ['España', 'Spain', 40.46, -3.75, country, 'country:spain-spain'],
    ['Suomi', 'Finland', 61.92, 25.75, country, 'country:finland-finland'],
    // A country and a state share the geocoder's name; its type decides.
    ['Georgien', 'Georgia', 42.32, 43.36, country, 'country:georgia-georgia'],
    [
      'Kalifornien',
      'California, USA',
      36.78,
      -119.42,
      state,
      'state:united-states-of-america-california-ca',
    ],
    [
      'Inglaterra',
      'England, UK',
      52.36,
      -1.17,
      state,
      'country:united-kingdom-england',
    ],
    ['Östersjön', 'Baltic Sea', 56, 18, null, 'baltic-sea'],
  ]) {
    const { counted_over } = await count(
      asked,
      placedAt(name, { lat, lon }, box, types),
    );
    assert.equal(counted_over.area_id, `ne:${id}`, asked);
  }
});

test('a country is found by its code when the geocoder answers in the language of the page', async () => {
  const outlines = createBundledOutlineService();
  const types = ['country', 'political'];
  const idOf = async (asked, countryCode, lat, lon) =>
    (
      await outlines.resolve(asked, {
        point: { lat, lon },
        types,
        found: asked,
        countryCode,
      })
    )?.id;
  assert.equal(await idOf('Sverige', 'SE', 62, 15), 'ne:country:sweden-sweden');
  assert.equal(
    await idOf('日本', 'JP', 36.57, 139.24),
    'ne:country:japan-japan',
  );
  // England has the code too, and holds this point.
  assert.equal(
    await idOf('Storbritannien', 'GB', 52.5, -1.5),
    'ne:country:united-kingdom-united-kingdom',
  );
  // Territories of Australia have its code; the point tells them apart.
  assert.equal(
    await idOf('Australien', 'AU', -25.3, 133.8),
    'ne:country:australia-australia',
  );
  // A code no unit has, and a point outside the country's box.
  assert.equal(await idOf('Guyane', 'GF', 3.93, -53.13), undefined);
  assert.equal(await idOf('Sverige', 'SE', 44.13, -70.82), undefined);
  // The country a town is in is not the place.
  assert.equal(
    await outlines.resolve('Göteborg', {
      point: { lat: 57.71, lon: 11.97 },
      types: ['locality', 'political'],
      found: 'Göteborg, Sverige',
      countryCode: 'SE',
    }),
    null,
  );
});

test('a state or a sea the geocoder names in another language is found by its English name', async () => {
  const outlines = createBundledOutlineService();
  const box = { west: 0, south: 0, east: 1, north: 1 };
  for (const [asked, place, id] of [
    [
      'Bayern',
      {
        name: 'Bayern, Deutschland',
        englishName: 'Bavaria, Germany',
        point: { lat: 48.95, lon: 11.4 },
        types: ['administrative_area_level_1', 'political'],
      },
      'ne:state:germany-bavaria-by',
    ],
    [
      'Östersjön',
      {
        name: 'Östersjön',
        englishName: 'Baltic Sea',
        point: { lat: 56, lon: 18 },
        types: ['natural_feature'],
      },
      'ne:baltic-sea',
    ],
  ]) {
    const { counted_over: over } = (
      await composeCatalog({
        tools: coreTools,
        services: {
          aircraft: feed([]),
          places: { resolve: async () => ({ bounds: box, ...place }) },
          outlines,
        },
      }).call('aircraft_in_area', { area: { place: asked } })
    ).data;
    assert.equal(over.area_id, id, asked);
  }
});

test('a country the geocoder marks as a partial match is counted inside its outline', async () => {
  // A geocoder that answers in English marks "Sverige" so: Sweden's name is
  // not the one asked. The box would be Sweden's too.
  const { counted_over: over } = (
    await composeCatalog({
      tools: coreTools,
      services: {
        aircraft: feed([]),
        places: {
          resolve: async () => ({
            name: 'Sweden',
            bounds: { west: 7.9, south: 52.4, east: 26.9, north: 71.8 },
            point: { lat: 59.67, lon: 14.52 },
            types: ['country', 'political'],
            partial_match: true,
          }),
        },
        outlines: createBundledOutlineService(),
      },
    }).call('aircraft_in_area', { area: { place: 'Sverige' } })
  ).data;
  assert.equal(over.kind, 'place_outline');
  assert.equal(over.area_id, 'ne:country:sweden-sweden');
});

test('a name the geocoder answers with a town, or with a place of no known kind, keeps the box', async () => {
  const box = { west: 0, south: 0, east: 1, north: 1 };
  const kindOf = async (asked, place) =>
    (
      await composeCatalog({
        tools: coreTools,
        services: {
          aircraft: feed([]),
          places: { resolve: async () => ({ bounds: box, ...place }) },
          outlines: createBundledOutlineService(),
        },
      }).call('aircraft_in_area', { area: { place: asked } })
    ).data.counted_over.kind;
  for (const [asked, place] of [
    // The town, not the island.
    [
      'Eivissa',
      {
        name: 'Ibiza',
        point: { lat: 38.91, lon: 1.43 },
        types: ['locality', 'political'],
      },
    ],
    // A town in Ontario.
    [
      'Suomi',
      {
        name: 'Suomi, Ontario, Canada',
        point: { lat: 48.24, lon: -89.98 },
        types: ['locality'],
      },
    ],
    // The city, not the state.
    [
      'Nueva York',
      {
        name: 'New York, NY, USA',
        point: { lat: 40.71, lon: -74.01 },
        types: ['locality', 'political'],
      },
    ],
    // Not said to be a country: a business can have the name.
    ['Sverige', { name: 'Sweden', point: { lat: 59.33, lon: 18.07 } }],
    // Far from the country of that name.
    [
      'Sverige',
      {
        name: 'Sweden',
        point: { lat: 44.13, lon: -70.82 },
        types: ['country', 'political'],
      },
    ],
  ])
    assert.equal(await kindOf(asked, place), 'place_box', asked);
});

test('a count for a box or a radius names that area as given', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(overSwedenAndCopenhagen) },
  });
  const box = await catalog.call('aircraft_in_area', {
    area: { bbox: [10.6, 55.1, 24.2, 69.1] },
  });
  assert.equal(box.summary, '2 aircraft in the requested box.');
  assert.deepEqual(box.data.counted_over, {
    kind: 'bbox',
    bbox: [10.6, 55.1, 24.2, 69.1],
  });
  const radius = await catalog.call('aircraft_in_area', {
    area: { lat: 59.65, lon: 17.92, radius_km: 50 },
  });
  assert.equal(radius.summary, '1 aircraft in 50 km around 59.650, 17.920.');
  assert.deepEqual(radius.data.counted_over, {
    kind: 'radius',
    lat: 59.65,
    lon: 17.92,
    radius_km: 50,
  });
});

test('the tool tells its caller when a place name is counted inside its outline and when over a box', () => {
  const { description } = coreTools.find(
    (tool) => tool.name === 'aircraft_in_area',
  );
  assert.match(
    description,
    /A country, a state or province, or a named sea or natural region is counted inside its outline; any other place name over a box around it, not its outline\. counted_over and the summary say which; say so in the answer\./,
  );
});

test('aircraft searches say when a feed that answered is stale', async () => {
  const stale = feed([], { freshness: 'stale' });
  const result = await composeCatalog({
    tools: coreTools,
    services: { aircraft: stale, military: feed([]) },
  }).call('find_aircraft', { callsign: 'UAL1' });
  assert.equal(
    result.summary,
    'No aircraft with callsign UAL1 is currently reported. The civil feed data may be stale.',
  );
  assert.deepEqual(result.data.stale_feeds, ['civil']);
  assert.deepEqual(
    result.data.feeds.map((entry) => [entry.feed, entry.freshness]),
    [
      ['civil', 'stale'],
      ['military', 'current'],
    ],
  );
});

test('the real OpenSky source marks an hour-old snapshot stale for searches', async () => {
  const { createFlightSource } =
    await import('../../sources/live/standalone.js');
  const now = Date.UTC(2026, 0, 1, 12);
  const opensky = createFlightSource({
    now: () => now,
    fetchImpl: async () =>
      Response.json({ time: now / 1000 - 3600, states: [] }),
  });
  const result = await composeCatalog({
    tools: coreTools,
    services: { aircraft: opensky },
  }).call('find_aircraft', { callsign: 'UAL1' });
  assert.deepEqual(result.data.stale_feeds, ['civil']);
  assert.match(result.summary, /may be stale\.$/);
});

test('aircraft in an area can be counted by operator over every match', async () => {
  const fleet = [
    record('a1', 37.6, -122.3, { operator: 'United' }),
    record('a2', 37.61, -122.3, { operator: 'Delta' }),
    record('a3', 37.62, -122.3, { operator: 'United', baroAltitudeM: 3000 }),
    record('a4', 37.63, -122.3, {
      onGround: true,
      baroAltitudeM: 0,
      speedMps: 0,
    }),
    record('a5', 51.5, -0.1, { operator: 'British Airways' }),
  ];
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(fleet) },
  });
  const result = await catalog.call('aircraft_in_area', {
    area: bay,
    group_by: 'operator',
    stats: true,
    limit: 1,
  });
  assert.equal(
    result.summary,
    '4 aircraft in 60 km around 37.600, -122.300; most by operator: United (2), Delta (1); 1 unknown.',
  );
  assert.equal(result.data.returned, 1);
  assert.deepEqual(result.data.breakdown, {
    field: 'operator',
    groups: [
      { value: 'United', count: 2 },
      { value: 'Delta', count: 1 },
    ],
    other_count: 0,
    unknown_count: 1,
  });
  // Both figures cover airborne aircraft only: the parked a4 stands at 0 m
  // and 0 m/s and would pull each mean down.
  assert.deepEqual(result.data.stats, {
    altitude_m: {
      count: 3,
      min: 3000,
      median: 10000,
      mean: 7666.7,
      max: 10000,
    },
    speed_mps: { count: 3, min: 230, median: 230, mean: 230, max: 230 },
  });
});

test('aircraft stats are empty when every match is on the ground', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: feed([
        record('g1', 37.6, -122.3, {
          onGround: true,
          baroAltitudeM: 0,
          speedMps: 0,
        }),
        record('g2', 37.61, -122.3, {
          onGround: true,
          baroAltitudeM: 0,
          speedMps: 4,
        }),
      ]),
    },
  });
  const result = await catalog.call('aircraft_in_area', {
    area: bay,
    stats: true,
  });
  assert.match(result.summary, /^2 aircraft in /);
  assert.deepEqual(result.data.stats, { altitude_m: null, speed_mps: null });
});

test('aircraft answers carry no breakdown or stats unless asked', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(civil) },
  });
  const result = await catalog.call('aircraft_in_area', { area: bay });
  assert.equal('breakdown' in result.data, false);
  assert.equal('stats' in result.data, false);
  await assert.rejects(
    catalog.call('aircraft_in_area', { area: bay, group_by: 'callsign' }),
    /must be one of/,
  );
});

test('altitude bands require a reported altitude from normalized OpenSky records', async () => {
  const { normalizeOpenSkyAircraft } =
    await import('../../sources/live/aircraft.js');
  const state = (id, baro, geometric) =>
    normalizeOpenSkyAircraft([
      id,
      'TEST',
      'Test',
      1767225600,
      1767225600,
      0,
      0,
      baro,
      false,
      10,
      90,
      0,
      [],
      geometric,
    ]);
  const records = [
    state('abc001', null, null),
    state('abc002', 0, null),
    state('abc003', null, 50),
    state('abc004', 500, null),
  ];
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: { getSnapshot: async () => ({ records }) },
    },
  });
  const area = { bbox: [-1, -1, 1, 1] };
  assert.equal(
    (await catalog.call('aircraft_in_area', { area })).data.total,
    4,
    'unfiltered answers retain unknown altitude',
  );
  for (const band of [
    { max_altitude_m: 100 },
    { min_altitude_m: -500, max_altitude_m: 100 },
  ]) {
    const result = await catalog.call('aircraft_in_area', { area, ...band });
    assert.deepEqual(
      result.data.rows.map((row) => row.id),
      ['abc002', 'abc003'],
    );
    assert.deepEqual(
      result.data.rows.map((row) => row.altitude_m),
      [0, 50],
    );
  }
  const minimum = await catalog.call('aircraft_in_area', {
    area,
    min_altitude_m: -500,
  });
  assert.equal(minimum.data.total, 3);
});

test('an airline designator is read from an ICAO flight callsign only', () => {
  for (const [callsign, designator] of [
    ['SWA1234', 'SWA'],
    ['ual12a', 'UAL'],
    [' BAW1 ', 'BAW'],
    ['RCH123', 'RCH'],
    ['N123AB', null],
    ['GABCD', null],
    ['SWA', null],
    ['SWAX123', null],
    ['SWA12345', null],
    ['RPC1234', null],
    ['CUT1240', null],
    ['CUB123', 'CUB'],
    ['', null],
    [null, null],
  ])
    assert.equal(airlineDesignator(callsign), designator, String(callsign));
});

test('aircraft in an area can be counted by airline from their callsigns', async () => {
  const fleet = [
    record('a1', 37.6, -122.3, { callsign: 'SWA100' }),
    record('a2', 37.61, -122.3, { callsign: 'SWA2' }),
    record('a3', 37.62, -122.3, { callsign: 'UAL9' }),
    record('a4', 37.63, -122.3, { callsign: 'N123AB' }),
  ];
  const catalog = composeCatalog({
    tools: coreTools,
    services: { aircraft: feed(fleet) },
  });
  const result = await catalog.call('aircraft_in_area', {
    area: bay,
    group_by: 'airline',
  });
  assert.equal(
    result.summary,
    '4 aircraft in 60 km around 37.600, -122.300; most by airline: SWA (2), UAL (1); 1 unknown.',
  );
  assert.equal(result.data.breakdown.field, 'airline');
  // Rows are unchanged: the designator is derived, not added to each row.
  assert.equal('airline' in result.data.rows[0], false);
});
