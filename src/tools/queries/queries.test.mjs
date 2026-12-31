import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { createUsgsEarthquakeSource } from '../../layers/earthquakes/source.js';

const earthquakes = {
  getSnapshot: async () => [
    {
      stableId: 'a',
      usgsId: 'us1',
      lon: 121.5,
      lat: 24,
      depthKm: 10,
      mag: 5.1,
      place: 'near Hualien',
      time: Date.UTC(2026, 0, 1, 1),
    },
    {
      stableId: 'b',
      usgsId: 'us2',
      lon: -120,
      lat: 36,
      depthKm: 5,
      mag: 3.2,
      place: 'Central California',
      time: Date.UTC(2026, 0, 1, 2),
    },
    {
      stableId: 'c',
      usgsId: null,
      lon: 122,
      lat: 23.5,
      depthKm: null,
      mag: 2.6,
      place: null,
      time: null,
    },
  ],
};
const fires = (snapshot) => ({ getSnapshot: async () => snapshot });
const launches = (payload) => ({ getLaunches: async () => payload });
const taiwan = {
  resolve: async () => ({
    name: 'Taiwan',
    bounds: { west: 119, south: 21, east: 123, north: 26 },
  }),
};

test('earthquakes are filtered, ordered strongest first and capped', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { earthquakes, places: taiwan },
  });
  const all = await catalog.call('get_earthquakes', {});
  assert.equal(
    all.summary,
    '3 earthquakes of M2.5+ in the last 24 hours worldwide; strongest M5.1 near Hualien.',
  );
  assert.deepEqual(
    all.data.rows.map((row) => row.id),
    ['us1', 'us2', 'c'],
  );
  assert.deepEqual(all.data.rows[0], {
    id: 'us1',
    magnitude: 5.1,
    place: 'near Hualien',
    time: '2026-01-01T01:00:00.000Z',
    lat: 24,
    lon: 121.5,
    depth_km: 10,
  });

  const local = await catalog.call('get_earthquakes', {
    area: { place: 'Taiwan' },
    min_magnitude: 3,
    limit: 1,
  });
  assert.equal(
    local.summary,
    '1 earthquake of M3+ in the last 24 hours in Taiwan; strongest M5.1 near Hualien.',
  );
  assert.deepEqual(
    {
      total: local.data.total,
      returned: local.data.returned,
      truncated: local.data.truncated,
    },
    { total: 1, returned: 1, truncated: false },
  );

  const capped = await catalog.call('get_earthquakes', { limit: 2 });
  assert.equal(capped.data.truncated, true);
  assert.equal(capped.data.total, 3);
});

test('get_earthquakes excludes a USGS explosion from counts and strongest-event selection', async () => {
  // Real USGS event uw62216847 (M2.8 explosion).
  const explosion = {
    id: 'uw62216847',
    geometry: { type: 'Point', coordinates: [-119.422, 46.235, -0.2] },
    properties: {
      type: 'explosion',
      mag: 2.8,
      place: '5 km ESE of Benton City, Washington',
    },
  };
  const quake = {
    ...explosion,
    id: 'quake',
    properties: { type: 'earthquake', mag: 2.6, place: 'near the test site' },
  };
  const features = [explosion, quake];
  const source = createUsgsEarthquakeSource({
    fetchImpl: async () => Response.json({ features }),
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { earthquakes: source },
  });
  const result = await catalog.call('get_earthquakes', { limit: 1 });
  assert.equal(result.data.total, 1);
  assert.equal(result.data.truncated, false);
  assert.equal(result.data.rows[0].id, quake.id);
  assert.match(result.summary, /strongest M2\.6 near the test site/);
});

test('get_earthquakes reads the USGS feed that covers the days asked', async () => {
  const now = Date.UTC(2026, 0, 31);
  const quake = (id, mag, daysAgo) => ({
    id,
    geometry: { type: 'Point', coordinates: [10, 20, 5] },
    properties: {
      type: 'earthquake',
      mag,
      place: id,
      time: now - daysAgo * 86_400_000,
    },
  });
  const asked = [];
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      earthquakes: createUsgsEarthquakeSource({
        now: () => now,
        fetchImpl: async (url) => {
          asked.push(url.split('/').at(-1));
          return Response.json({
            features: [quake('near', 5.4, 0.5), quake('older', 6.1, 5)],
          });
        },
      }),
    },
  });
  const week = await catalog.call('get_earthquakes', {
    days: 7,
    min_magnitude: 5,
  });
  assert.equal(
    week.summary,
    '2 earthquakes of M5+ in the last 7 days worldwide; strongest M6.1 older.',
  );
  // A week's feed read for fewer days keeps only those days.
  const three = await catalog.call('get_earthquakes', { days: 3 });
  assert.deepEqual(
    three.data.rows.map((row) => row.id),
    ['near'],
  );
  await catalog.call('get_earthquakes', { days: 30 });
  await catalog.call('get_earthquakes', {});
  assert.deepEqual(asked, [
    '2.5_week.geojson',
    '2.5_week.geojson',
    '2.5_month.geojson',
    'all_day.geojson',
  ]);
  await assert.rejects(catalog.call('get_earthquakes', { days: 31 }));
});

test('fires need an area and report a missing key as unavailable', async () => {
  const snapshot = {
    fires: [
      {
        lat: 24,
        lon: 121,
        frp: 12,
        confidence: 'h',
        acqDate: '2026-01-01',
        acqTime: '0130',
        satellite: 'N',
        daynight: 'N',
      },
      { lat: 25, lon: 122, frp: 40 },
      { lat: -33, lon: 151, frp: 99 },
    ],
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { fires: fires(snapshot), places: taiwan },
  });
  await assert.rejects(catalog.call('get_active_fires', {}), /missing area/);
  const result = await catalog.call('get_active_fires', {
    area: { place: 'Taiwan' },
  });
  assert.equal(
    result.summary,
    '2 fire detections in Taiwan in the last 24 hours.',
  );
  assert.deepEqual(
    result.data.rows.map((row) => row.frp_mw),
    [40, 12],
  );
  assert.equal(result.data.rows[1].acquired, '2026-01-01T01:30:00.000Z');

  const keyless = composeCatalog({
    tools: coreTools,
    services: { fires: fires({ keyRequired: true }) },
  });
  await assert.rejects(
    keyless.call('get_active_fires', { area: { bbox: [0, 0, 1, 1] } }),
    (error) =>
      error.code === 'unavailable' && /NASA FIRMS key/.test(error.message),
  );
});

test('recent launches are newest first with missing fields as null', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      launches: launches({
        results: [
          {
            id: 'old',
            name: 'Falcon 9 | Starlink',
            net: '2026-01-01T00:00:00Z',
            status: { name: 'Launch Successful' },
          },
          {
            id: 'new',
            name: 'Electron | Mission',
            net: '2026-01-05T00:00:00Z',
            launch_service_provider: { name: 'Rocket Lab' },
            rocket: { configuration: { full_name: 'Electron' } },
            pad: { name: 'LC-1A', location: { name: 'Mahia' } },
            mission: { name: 'Mission', orbit: { name: 'Low Earth Orbit' } },
          },
          { id: 'unnamed' },
        ],
      }),
    },
  });
  const result = await catalog.call('get_recent_launches', {});
  assert.equal(
    result.summary,
    '2 launches in the last 30 days; latest Electron | Mission.',
  );
  assert.deepEqual(result.data.rows[0], {
    id: 'new',
    name: 'Electron | Mission',
    time: '2026-01-05T00:00:00Z',
    status: null,
    provider: 'Rocket Lab',
    rocket: 'Electron',
    pad: 'LC-1A',
    location: 'Mahia',
    mission: 'Mission',
    orbit: 'Low Earth Orbit',
  });
  const broken = composeCatalog({
    tools: coreTools,
    services: { launches: launches({}) },
  });
  await assert.rejects(
    broken.call('get_recent_launches', {}),
    (error) => error.code === 'malformed',
  );
});

test('upcoming launches are soonest first, within the days asked for', async () => {
  const day = 86_400_000;
  const at = (days) => new Date(Date.now() + days * day).toISOString();
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      launches: {
        getUpcomingSnapshot: async () => ({
          payload: {
            results: [
              { id: 'flown', name: 'Just flown', net: at(-0.01) },
              { id: 'second', name: 'Electron | Two', net: at(5) },
              { id: 'first', name: 'Falcon 9 | One', net: at(1) },
              { id: 'far', name: 'Too far', net: at(9) },
            ],
          },
          stale: false,
        }),
      },
    },
  });
  const result = await catalog.call('get_recent_launches', { days_ahead: 7 });
  assert.deepEqual(
    result.data.rows.map(({ id }) => id),
    ['first', 'second'],
  );
  assert.match(
    result.summary,
    /^2 launches planned in the next 7 days; next Falcon 9 \| One at /,
  );
  // The layer draws past launches only.
  assert.equal(result.data.view, undefined);
  const without = composeCatalog({
    tools: coreTools,
    services: { launches: launches({ results: [] }) },
  });
  await assert.rejects(
    without.call('get_recent_launches', { days_ahead: 7 }),
    (error) => error.code === 'unsupported',
  );
});

test('an upcoming launch with only a month or quarter is counted apart, never given a time', async () => {
  const now = new Date();
  const ends = (months) =>
    new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months + 1, 0),
    ).toISOString();
  const soon = new Date(now.getTime() + 3_600_000).toISOString();
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      launches: {
        getUpcomingSnapshot: async () => ({
          payload: {
            results: [
              {
                id: 'month',
                name: 'Some day this month',
                net: ends(0),
                net_precision: { name: 'Month' },
              },
              {
                id: 'quarter',
                name: 'Next year',
                net: ends(12),
                net_precision: { name: 'Quarter 1' },
              },
              {
                id: 'dated',
                name: 'Dated',
                net: soon,
                net_precision: { name: 'Minute' },
              },
            ],
          },
          stale: false,
        }),
      },
    },
  });
  const { data, summary } = await catalog.call('get_recent_launches', {
    days_ahead: 30,
  });
  assert.deepEqual(
    data.rows.map(({ id, time }) => [id, time]),
    [
      ['dated', soon],
      ['month', ends(0).slice(0, 7)],
    ],
  );
  assert.match(
    summary,
    /^1 launch planned in the next 30 days; .*1 more may fall in them, with only a month or quarter given\.$/,
  );
});

test('every core tool is a read-only query with a unique name', () => {
  const names = coreTools.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length);
  for (const tool of coreTools) {
    assert.equal(tool.kind, 'query', tool.name);
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.ok(tool.requires.length > 0, tool.name);
  }
});

test('CONAE fire queries retain UTC acquisition, provider and absent confidence without a NASA key', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      fires: fires({
        fires: [
          {
            lat: -30,
            lon: -60,
            frp: 12,
            confidence: null,
            provider: 'conae-goes',
            acqMs: Date.parse('2026-10-15T00:20:00Z'),
            satellite: 'GOES-19',
            daynight: '',
          },
        ],
      }),
    },
  });
  const result = await catalog.call('get_active_fires', {
    area: { bbox: [-61, -31, -59, -29] },
  });
  assert.equal(result.data.rows[0].acquired, '2026-10-15T00:20:00.000Z');
  assert.equal(result.data.rows[0].source, 'CONAE GOES');
  assert.equal(result.data.rows[0].confidence, null);
  assert.equal(result.data.rows[0].day_night, null);
});
