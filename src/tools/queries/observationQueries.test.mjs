import assert from 'node:assert/strict';
import test from 'node:test';
import { gnssCellKey } from '../../layers/gnss/records.js';
import { catalogForSurface, composeCatalog, coreTools } from '../index.js';
import { createToolServices } from '../services.js';

const aqStation = (
  id,
  lat,
  lon,
  { ageMs = 30 * 60_000, pm25 = 50, ...overrides } = {},
) => {
  const at = Date.now() - ageMs;
  return {
    id: `openaq:${id}:aqi`,
    provider: 'openaq',
    stationId: id,
    name: `Station ${id}`,
    lat,
    lon,
    network: 'AirNow',
    owner: 'Test agency',
    licenses: [{ name: 'Public domain', attribution: 'AirNow', url: null }],
    monitor: true,
    parameter: 'aqi',
    scale: 'US AQI',
    kind: 'observation',
    values: { pm25 },
    valueTimes: { pm25: at },
    valueAveraging: { pm25: null },
    valueMethods: { pm25: 'nowcast' },
    excluded: {},
    hourValues: {},
    dayValues: {},
    observedMs: at,
    ...overrides,
  };
};

const airQuality = (
  readings,
  { coverage = { stale: false, partial: false }, error } = {},
) => ({
  calls: [],
  definitions: [{ id: 'openaq', network: 'OpenAQ' }],
  getCoverage: () => coverage,
  async getSnapshot(request) {
    this.calls.push(request);
    if (error) throw error;
    return readings;
  },
});

const nearToronto = { lat: 43.65, lon: -79.38, radius_km: 70 };
const nearWarsaw = { lat: 52.23, lon: 21.01, radius_km: 50 };
const location = { lat: 51.5, lon: -0.1 };
const withServices = (services) =>
  composeCatalog({ tools: coreTools, services });
const queryAir = (source, area = nearToronto, limit = 25) =>
  withServices({ airQuality: source }).call('get_air_quality', { area, limit });
const queryGnss = (snapshot, limit = 25) =>
  withServices({ gnss: { getSnapshot: async () => snapshot } }).call(
    'get_gnss_integrity',
    { location, limit },
  );

test('get_air_quality refuses a flat place before requesting stations', async () => {
  const source = airQuality([]);
  const catalog = withServices({
    airQuality: source,
    places: {
      resolve: async () => ({
        name: 'Flat',
        bounds: { west: 20, south: 50, east: 21, north: 50 },
        point: { lat: 50, lon: 20.5 },
      }),
    },
  });
  await assert.rejects(
    catalog.call('get_air_quality', { area: { place: 'Flat' } }),
    { code: 'invalid_arguments' },
  );
  assert.equal(source.calls.length, 0);
});

test('observation tools are offered on MCP but not voice (prompt budget)', () => {
  const catalog = withServices({
    airQuality: airQuality([]),
    gnss: { getSnapshot: async () => ({ ageMs: 0, rows: [] }) },
  });
  for (const name of ['get_air_quality', 'get_gnss_integrity']) {
    assert.ok(catalogForSurface(catalog, 'mcp').get(name));
    assert.equal(catalogForSurface(catalog, 'voice').get(name), undefined);
  }
});

test('observation tools are excluded without their source services', () => {
  const empty = withServices({});
  assert.equal(empty.get('get_air_quality'), undefined);
  assert.equal(empty.get('get_gnss_integrity'), undefined);
});

test('air quality asks the US AQI view of the area and returns nearest stations', async () => {
  const source = airQuality([
    aqStation('far', 44.1, -79.3),
    aqStation('near', 43.66, -79.38),
    aqStation('warsaw', 52.23, 21.01),
  ]);
  const { data } = await queryAir(source);
  const [request] = source.calls;
  assert.equal(request.provider, 'openaq');
  assert.equal(request.mode, 'aqi');
  assert.equal(request.view.length, 6);
  assert.deepEqual(request.view.slice(4), [nearToronto.lon, nearToronto.lat]);
  assert.equal(data.total, 2);
  assert.deepEqual(
    data.rows.map((row) => row.id),
    ['openaq:near:aqi', 'openaq:far:aqi'],
  );
  const [nearest] = data.rows;
  assert.ok(nearest.us_aqi >= 101 && nearest.us_aqi <= 150);
  assert.equal(nearest.category, 'Unhealthy for Sensitive Groups');
  assert.equal(nearest.leading_pollutant, 'PM2.5');
  assert.equal(nearest.network, 'AirNow');
  assert.equal(nearest.licenses[0].name, 'Public domain');
  assert.equal(data.stale, false);
  assert.equal(data.scale, 'US AQI');
  assert.equal(data.terms_url, 'https://docs.openaq.org/about/terms');
  assert.ok(data.view.layers.includes('air-quality'));
});

test('air-quality empty area never implies clean air and is not stale', async () => {
  const { data, summary } = await queryAir(
    airQuality([aqStation('toronto', 43.65, -79.38)]),
    nearWarsaw,
  );
  assert.equal(data.total, 0);
  assert.match(summary, /does not establish clean air/);
  assert.equal(data.stale, false);
});

test('air-quality says when station discovery is still in progress', async () => {
  const { data, summary } = await queryAir(
    airQuality([], { coverage: { partial: true } }),
  );
  assert.equal(data.partial, true);
  assert.match(summary, /still in progress/);
});

test('air-quality marks old rows and an old area as stale', async () => {
  const old = aqStation('old', 43.65, -79.38, { ageMs: 4 * 60 * 60_000 });
  const { data, summary } = await queryAir(airQuality([old]));
  assert.equal(data.stale, true);
  assert.equal(data.rows[0].stale, true);
  assert.match(summary, /stale/);
  const recent = aqStation('recent', 43.7, -79.38, { ageMs: 60_000 });
  const mixed = await queryAir(airQuality([old, recent]), nearToronto, 1);
  assert.equal(mixed.data.stale, false);
  assert.equal(mixed.data.rows[0].stale, true);
});

test('air-quality sorts on exact distance', async () => {
  const source = airQuality([
    aqStation('a-far', nearToronto.lat + 0.009353, nearToronto.lon),
    aqStation('b-near', nearToronto.lat + 0.009083, nearToronto.lon),
  ]);
  const { data } = await queryAir(source, nearToronto, 1);
  assert.equal(data.rows[0].id, 'openaq:b-near:aqi');
});

test('air-quality rows are limited without hiding the total', async () => {
  const stations = Array.from({ length: 10 }, (_, i) =>
    aqStation(String(i), 43.65 + i / 1000, -79.38),
  );
  const { data } = await queryAir(airQuality(stations), nearToronto, 3);
  assert.equal(data.total, 10);
  assert.equal(data.returned, 3);
  assert.equal(data.truncated, true);
});

test('air-quality reports a missing provider key as unavailable', async () => {
  const missing = Object.assign(new Error('missing key'), { code: 'no_key' });
  await assert.rejects(queryAir(airQuality([], { error: missing })), {
    code: 'unavailable',
    message: /API key/,
  });
  const limited = Object.assign(new Error('rate limited'), {
    code: 'rate_limited',
    retryAt: Date.now() + 30_000,
  });
  await assert.rejects(
    queryAir(airQuality([], { error: limited })),
    (error) =>
      error.code === 'retry_later' &&
      error.retryAfterSeconds >= 1 &&
      error.retryAfterSeconds <= 30,
  );
});

const gnssRow = (hex, degraded, lat = 51.5, lon = -0.1) => ({
  hex,
  degraded,
  lat,
  lon,
});
const aircraft = [
  gnssRow('abc001', true),
  gnssRow('abc002', true),
  gnssRow('abc003', false),
];

test('GNSS reads the integrity route through the default tool services', async () => {
  const requested = [];
  const services = createToolServices({
    appUrl: 'http://app.test',
    fetchImpl: async (input) => {
      const url = new URL(String(input), 'http://app.test');
      requested.push(`${url.pathname}${url.search}`);
      return url.pathname === '/api/gnss-integrity'
        ? Response.json({
            rows: aircraft,
            ageMs: 5000,
            anchor: { lat: 52, lon: 0 },
            radiusNm: 250,
          })
        : new Response('{}', { status: 404 });
    },
  });
  const { data } = await withServices(services).call('get_gnss_integrity', {
    location,
  });
  assert.deepEqual(requested, ['/api/gnss-integrity?lat=52&lon=0']);
  assert.equal(data.total, 1);
  assert.equal(data.anomaly_cells, 1);
  assert.deepEqual(data.sample, {
    anchor: { lat: 52, lon: 0 },
    radius_km: 463,
  });
});

test('GNSS uses the layer classifier and does not claim interference', async () => {
  const anchor = { lat: 52, lon: 0 };
  let received;
  const { data, summary } = await withServices({
    gnss: {
      async getSnapshot(point) {
        received = point;
        return { ageMs: 5000, rows: aircraft, anchor, radiusNm: 250 };
      },
    },
  }).call('get_gnss_integrity', { location });
  assert.deepEqual(received, { latitude: 51.5, longitude: -0.1 });
  assert.equal(data.total, 1);
  const [row] = data.rows;
  assert.equal(row.level, 'high');
  assert.equal(row.aircraft, 3);
  assert.equal(row.degraded, 2);
  assert.equal(row.score_percent, 33.3);
  assert.equal(data.anomaly_cells, 1);
  assert.match(summary, /does not prove GNSS interference/);
  assert.equal(data.provenance.classifier.validated, false);
  assert.match(data.attribution, /ODbL 1\.0/);
  assert.deepEqual(data.sample, { anchor, radius_km: 463 });
  assert.ok(data.view.layers.includes('gnss-integrity'));
  assert.equal(data.view.camera.lat, anchor.lat);
  assert.equal(data.view.camera.lon, anchor.lon);
});

test('a GNSS answer describes one snapshot, not a 30-minute window', async () => {
  const snapshots = [
    aircraft,
    aircraft.map((row) => ({ ...row, degraded: false })),
  ];
  const catalog = withServices({
    gnss: {
      getSnapshot: async () => ({ ageMs: 1000, rows: snapshots.shift() }),
    },
  });
  const first = await catalog.call('get_gnss_integrity', { location });
  const second = await catalog.call('get_gnss_integrity', { location });
  assert.equal(first.data.anomaly_cells, 1);
  assert.equal(second.data.anomaly_cells, 0);
  assert.equal(second.data.provenance.window.scope, 'single-snapshot');
  assert.match(second.summary, /one aircraft snapshot/);
});

test('GNSS rows are nearest first within a level and keep the queried cell', async () => {
  const rows = [];
  const expectedCells = new Set();
  for (let i = -6; i <= 6; i++) {
    for (let j = -8; j <= 8; j++) {
      const lat = location.lat + i * 0.5;
      const lon = location.lon + j * 0.5;
      expectedCells.add(gnssCellKey(lat, lon));
      for (let k = 0; k < 3; k++) {
        const hex = (0x100000 + rows.length).toString(16);
        rows.push(gnssRow(hex, false, lat, lon));
      }
    }
  }
  const { data } = await queryGnss({ rows, ageMs: 1000 });
  const here = gnssCellKey(location.lat, location.lon);
  assert.equal(data.truncated, true);
  assert.equal(data.total, expectedCells.size);
  assert.equal(data.rows[0].id, here);
  assert.deepEqual(data.location_cell, data.rows[0]);
  const distances = data.rows.map((row) => row.distance_km);
  assert.deepEqual(
    distances,
    [...distances].sort((a, b) => a - b),
  );

  const mixed = aircraft.map((row) => ({ ...row, degraded: false }));
  for (let i = 0; i < 30; i++) {
    const lat = 50 + Math.floor(i / 5) * 0.5;
    const lon = 1 + (i % 5);
    for (let k = 0; k < 3; k++) {
      const hex = (0x200000 + mixed.length).toString(16);
      mixed.push(gnssRow(hex, k < 2, lat, lon));
    }
  }
  const capped = await queryGnss({ rows: mixed, ageMs: 1000 }, 25);
  assert.equal(capped.data.anomaly_cells, 30);
  assert.equal(capped.data.rows.length, 25);
  assert.ok(
    capped.data.rows.every((row) => row.level !== 'low' && row.id !== here),
  );
  assert.equal(capped.data.location_cell.id, here);
  assert.equal(capped.data.location_cell.level, 'low');
});

test('GNSS with no aircraft cannot establish normal operation', async () => {
  const { data, summary } = await queryGnss({ ageMs: 0, rows: [] });
  assert.equal(data.total, 0);
  assert.equal(data.location_cell, null);
  assert.deepEqual(data.sample, { anchor: null, radius_km: null });
  assert.match(summary, /does not establish normal GPS operation/);
});

test('GNSS flags cells with fewer than three aircraft', async () => {
  const { data } = await queryGnss({
    ageMs: 0,
    rows: [gnssRow('abc001', false), gnssRow('abc002', false)],
  });
  assert.equal(data.total, 1);
  assert.equal(data.rows[0].small_sample, true);
  assert.equal(data.rows[0].level, 'low');
  const flagged = await queryGnss({
    ageMs: 0,
    rows: [gnssRow('abc001', true), gnssRow('abc002', true)],
  });
  assert.equal(flagged.data.rows[0].small_sample, true);
  assert.equal(flagged.data.rows[0].level, 'high');
  assert.equal(flagged.data.anomaly_cells, 0);
});

test('GNSS classifies a recent stale snapshot and flags it', async () => {
  const { data } = await queryGnss({
    ageMs: 120_000,
    stale: true,
    rows: aircraft.map((row) => ({ ...row, degraded: true })),
  });
  assert.equal(data.stale, true);
  assert.equal(data.total, 1);
  assert.equal(data.anomaly_cells, 1);
  assert.ok(data.observed_at);
});

test('GNSS gives no assessment for a snapshot older than the window', async () => {
  const { data, summary } = await queryGnss({
    ageMs: 40 * 60_000,
    stale: true,
    rows: aircraft.map((row) => ({ ...row, degraded: true })),
  });
  assert.equal(data.stale, true);
  assert.equal(data.total, 0);
  assert.equal(data.anomaly_cells, null);
  assert.equal(data.observed_at, null);
  assert.match(summary, /no current assessment/);
});

test('observation tools validate arguments and need their services', async () => {
  const catalog = withServices({
    gnss: { getSnapshot: async () => ({ ageMs: 0, rows: [] }) },
  });
  await assert.rejects(
    catalog.call('get_gnss_integrity', { location, limit: 1000 }),
    (error) => error.code === 'invalid_arguments',
  );
  await assert.rejects(
    catalog.call('get_air_quality', { area: nearToronto }),
    (error) => error.code === 'unsupported',
  );
});
