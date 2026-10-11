import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { parseTleText, tleCatalogNumber } from '../../sources/tle.js';

// Element sets published for 1 January 2024.
const TLE = `ISS (ZARYA)
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
CSS (TIANHE)
1 48274U 21035A   24001.50000000  .00020137  00000-0  24481-3 0  9993
2 48274  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
`;
const CLOCK = { now: () => Date.UTC(2024, 0, 1, 12) };
const satellites = (text = TLE, ok = true) => ({
  calls: [],
  async readGroup(group) {
    this.calls.push(group);
    return { ok, status: ok ? 200 : 503, text };
  },
});

test('TLE text parses into named entries with catalog numbers', () => {
  const entries = parseTleText(`${TLE}\nBROKEN\nnot a line\nnor this\n`);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['ISS (ZARYA)', 'CSS (TIANHE)'],
  );
  assert.equal(tleCatalogNumber(entries[0].line1), 25544);
  assert.equal(tleCatalogNumber('1 xx'), null);
});

test('the next pass defaults to the ISS and reports times, peak and direction', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(), clock: CLOCK },
  });
  const result = await catalog.call('next_satellite_pass', {
    location: { lat: 40.7, lon: -74 },
  });
  const { pass } = result.data;
  assert.equal(result.data.satellite, 'ISS (ZARYA)');
  assert.equal(result.data.norad, 25544);
  assert.ok(Date.parse(pass.rise) >= CLOCK.now());
  assert.ok(Date.parse(pass.rise) < Date.parse(pass.peak));
  assert.ok(Date.parse(pass.peak) < Date.parse(pass.set));
  assert.ok(pass.max_elevation_deg >= 10 && pass.max_elevation_deg <= 90);
  assert.match(pass.rise_direction, /^[NESW]{1,3}$/);
  assert.match(
    result.summary,
    new RegExp(
      `^ISS \\(ZARYA\\) next rises over 40.7000, -74.0000 at ${pass.rise} in the ${pass.rise_direction}, peaking at \\d+°`,
    ),
  );
});

test('satellites are matched by name or catalog number within the group', async () => {
  const source = satellites();
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: source, clock: CLOCK },
  });
  const byName = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: 'tianhe',
  });
  assert.equal(byName.data.norad, 48274);
  const byNumber = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: '48274',
    group: 'visual',
  });
  assert.equal(byNumber.data.satellite, 'CSS (TIANHE)');
  assert.deepEqual(source.calls, ['stations', 'visual']);
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      satellite: 'Hubble',
    }),
    /No satellite matching "Hubble" is in the stations group/,
  );
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      group: 'weather',
    }),
    /must be one of/,
  );
});

test('a pass that never comes is a normal answer, and catalog failures are unavailable', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(), clock: CLOCK },
  });
  // The ISS orbit is inclined 51.6°, so it never rises 10° above the pole.
  const none = await catalog.call('next_satellite_pass', {
    location: { lat: 89.9, lon: 0 },
    hours: 6,
  });
  assert.equal(none.data.pass, null);
  assert.equal(
    none.summary,
    'ISS (ZARYA) has no pass over 89.9000, 0.0000 in the next 6 hours.',
  );
  const down = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites('', false), clock: CLOCK },
  });
  await assert.rejects(
    down.call('next_satellite_pass', { location: { lat: 0, lon: 0 } }),
    (error) => error.code === 'unavailable' && /HTTP 503/.test(error.message),
  );
});

test('satellites overhead are those above the elevation, highest first', async () => {
  const source = satellites();
  const services = { satellites: source, clock: CLOCK };
  const catalog = composeCatalog({ tools: coreTools, services });
  const pass = (
    await catalog.call('next_satellite_pass', {
      location: { lat: 40.7, lon: -74 },
    })
  ).data.pass;
  const atPeak = {
    satellites: source,
    clock: { now: () => Date.parse(pass.peak) },
  };
  const overhead = await composeCatalog({
    tools: coreTools,
    services: atPeak,
  }).call('satellites_overhead', {
    location: { lat: 40.7, lon: -74 },
  });
  assert.equal(overhead.data.rows[0].name, 'ISS (ZARYA)');
  assert.ok(
    Math.abs(overhead.data.rows[0].elevation_deg - pass.max_elevation_deg) < 1,
  );
  assert.equal(overhead.data.at, pass.peak);
  const strict = await composeCatalog({
    tools: coreTools,
    services: atPeak,
  }).call('satellites_overhead', {
    location: { lat: 40.7, lon: -74 },
    min_elevation_deg: 90,
  });
  assert.equal(strict.data.total, 0);
  assert.match(
    strict.summary,
    /^0 satellites from the stations group are at least 90° above/,
  );
});

test('stale orbit and launch data are reported', async () => {
  const stale = {
    readGroup: async () => ({ ok: true, status: 200, text: TLE, stale: true }),
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      satellites: stale,
      clock: CLOCK,
      launches: {
        getLaunchSnapshot: async () => ({ payload: [], stale: true }),
      },
    },
  });
  const overhead = await catalog.call('satellites_overhead', {
    location: { lat: 0, lon: 0 },
  });
  assert.equal(overhead.data.stale, true);
  assert.match(overhead.summary, /\(orbit data may be stale\)\.$/);
  const launches = await catalog.call('get_recent_launches', {});
  assert.equal(launches.data.stale, true);
  assert.match(launches.summary, /\(data may be stale\)\.$/);
});

test('satellite and launch sources read the proxies stale markers', async () => {
  const { createSatelliteSource } =
    await import('../../layers/satellites/source.js');
  const { createLaunchSource } =
    await import('../../layers/launches/source.js');
  const satellites = createSatelliteSource({
    fetchImpl: async () =>
      new Response(TLE, { headers: { 'x-tle-cache': 'STALE-ERROR' } }),
  });
  assert.equal((await satellites.readGroup('stations')).stale, true);
  const launches = createLaunchSource({
    fetchImpl: async () =>
      Response.json([], { headers: { 'X-GEV-Cache': 'STALE-ERROR' } }),
  });
  assert.deepEqual(await launches.getLaunchSnapshot(), {
    payload: [],
    stale: true,
  });
  const { getLaunches } = launches;
  assert.deepEqual(await getLaunches(), []);
});

// Element sets published on 11 October 2026.
const IMAGER_TLE = `SENTINEL-2B
1 42063U 17013A   26284.29141795 -.00000047  00000+0 -13330-5 0  9994
2 42063  98.5698 357.3984 0001135  89.5761 270.5552 14.30819100501242
LANDSAT 9
1 49260U 21088A   26284.17989403  .00000319  00000+0  80781-4 0  9993
2 49260  98.2169 352.8812 0001339  87.4652 272.6700 14.57110633267892
ISS (ZARYA)
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
`;
const IMAGER_CLOCK = { now: () => Date.UTC(2026, 9, 11, 18) };
const AUSTIN = { lat: 30.27, lon: -97.74 };

test('a point is inside a swath only at a near-overhead peak elevation', async () => {
  const { OPEN_IMAGERS, swathEdgeElevationDeg } = await import('./space.js');
  const [sentinel, landsat] = OPEN_IMAGERS;
  assert.equal(Math.round(swathEdgeElevationDeg(sentinel) * 10) / 10, 78.3);
  assert.equal(Math.round(swathEdgeElevationDeg(landsat) * 10) / 10, 81.7);
  assert.ok(sentinel.match.test('SENTINEL-2C'));
  assert.ok(!sentinel.match.test('SENTINEL-1A'));
  assert.ok(landsat.match.test('LANDSAT 9'));
  assert.ok(!landsat.match.test('LANDSAT 7'));
});

test('imaging overpasses are daylight, in-swath passes of the open imagers only', async () => {
  const source = satellites(IMAGER_TLE);
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: source, clock: IMAGER_CLOCK },
  });
  const result = await catalog.call('next_imaging_overpass', {
    location: AUSTIN,
    days: 10,
  });
  assert.deepEqual(source.calls, ['resource']);
  const rows = result.data.rows;
  assert.deepEqual(
    rows.map((row) => [row.satellite, row.product, row.time.slice(0, 16)]),
    [
      ['SENTINEL-2B', 'HLS S30', '2026-10-12T17:15'],
      ['LANDSAT 9', 'HLS L30', '2026-10-14T17:03'],
      ['SENTINEL-2B', 'HLS S30', '2026-10-15T17:25'],
    ],
  );
  for (const row of rows) {
    assert.ok(row.sun_elevation_deg >= 10, 'imaged in daylight');
    assert.ok(row.peak_elevation_deg >= 78, 'inside the swath');
    assert.equal('peakMs' in row, false);
  }
  assert.match(
    result.summary,
    /^SENTINEL-2B next images .* Orbit prediction only\.$/,
  );
  assert.deepEqual(result.data.view.layers, ['recent-imagery']);

  // A window with no qualifying pass says so instead of inventing one.
  const dayAfter = composeCatalog({
    tools: coreTools,
    services: {
      satellites: satellites(IMAGER_TLE),
      clock: { now: () => Date.UTC(2026, 9, 12, 18) },
    },
  });
  const none = await dayAfter.call('next_imaging_overpass', {
    location: AUSTIN,
    days: 1,
  });
  assert.match(none.summary, /^No Sentinel-2 or Landsat daylight overpass/);
  assert.equal(none.data.rows.length, 0);
});

test('a stale or unavailable resource catalog is reported, not hidden', async () => {
  const stale = composeCatalog({
    tools: coreTools,
    services: {
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text: IMAGER_TLE, stale: true };
        },
      },
      clock: IMAGER_CLOCK,
    },
  });
  const result = await stale.call('next_imaging_overpass', {
    location: AUSTIN,
    days: 10,
  });
  assert.equal(result.data.stale, true);
  assert.match(result.summary, /orbit data may be stale/);
  const down = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites('', false), clock: IMAGER_CLOCK },
  });
  await assert.rejects(
    down.call('next_imaging_overpass', { location: AUSTIN }),
    /resource satellite catalog is unavailable/,
  );
});
