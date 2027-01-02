import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { LiveSourceError } from '../../sources/live/contract.js';
import { createVesselSource } from '../../sources/live/standalone.js';
import { AISSTREAM_CACHE_MAX } from '../../../server/providers/vessels/ais-store.js';

// An AIS source's vessel: keyed by its MMSI, which it also reports.
const vessel = (id, latitude, longitude, extra = {}) => ({
  id,
  mmsi: id,
  reference: id,
  latitude,
  longitude,
  name: `SHIP ${id}`,
  imo: '',
  type: 'Cargo',
  destination: '',
  speedMps: 6.17,
  courseDeg: 181.2,
  headingDeg: 180,
  observedAtMs: Date.UTC(2026, 0, 1),
  altitudeDatum: 'sea-surface',
  ...extra,
});
const records = [
  vessel('366999712', 37.81, -122.41, {
    name: 'GOLDEN BEAR',
    imo: '9123456',
    type: 'Passenger',
  }),
  vessel('538001234', 37.75, -122.3, {
    name: 'PACIFIC TRADER',
    imo: 'IMO7654321',
    type: 'Tanker',
    destination: 'OAKLAND',
  }),
  vessel('235000001', 51.5, 1.5),
];
const vessels = (extra = {}) => ({
  async getSnapshot() {
    return {
      records,
      source: 'AISStream',
      coverage: 'received AIS positions',
      observedAtMs: Date.UTC(2026, 0, 1),
      freshness: 'current',
      ...extra,
    };
  },
  async getTrack(mmsi) {
    return {
      records: [
        {
          latitude: 37.8,
          longitude: -122.4,
          observedAtMs: Date.UTC(2026, 0, 1, 1),
        },
        {
          latitude: 37.7,
          longitude: -122.5,
          observedAtMs: Date.UTC(2026, 0, 1, 0),
        },
        { latitude: 37.6, longitude: -122.6, observedAtMs: null },
      ].filter(() => mmsi === '366999712'),
      complete: false,
    };
  },
});
const bay = { lat: 37.78, lon: -122.4, radius_km: 20 };

test('vessels in an area are nearest first and filterable by type', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const all = await catalog.call('vessels_in_area', { area: bay });
  assert.equal(all.summary, '2 vessels in 20 km around 37.780, -122.400.');
  assert.deepEqual(
    all.data.rows.map((row) => row.mmsi),
    ['366999712', '538001234'],
  );
  assert.deepEqual(all.data.rows[0], {
    id: '366999712',
    mmsi: '366999712',
    name: 'GOLDEN BEAR',
    imo: '9123456',
    type: 'Passenger',
    destination: null,
    lat: 37.81,
    lon: -122.41,
    speed_mps: 6.2,
    course_deg: 181,
    heading_deg: 180,
    observed_at: '2026-01-01T00:00:00.000Z',
    distance_km: 3.4,
  });
  assert.equal(all.data.source, 'AISStream');
  const tankers = await catalog.call('vessels_in_area', {
    area: bay,
    type: 'tanker',
  });
  assert.equal(
    tankers.summary,
    '1 tanker vessel in 20 km around 37.780, -122.400.',
  );
  const stale = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels({ freshness: 'stale' }) },
  });
  assert.match(
    (await stale.call('vessels_in_area', { area: bay })).summary,
    /\(data may be stale\)\.$/,
  );
});

test('a count for a place name says it is over a box around the place', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels(),
      places: {
        resolve: async () => ({
          name: 'Sweden',
          point: { lat: 37.78, lon: -122.4 },
          bounds: { west: -123, south: 37, east: -122, north: 38 },
          types: ['country', 'political'],
        }),
      },
    },
  });
  const all = await catalog.call('vessels_in_area', {
    area: { place: 'Sweden' },
  });
  assert.equal(
    all.summary,
    '2 vessels in a box around Sweden, not its outline.',
  );
  assert.deepEqual(all.data.counted_over, {
    kind: 'place_box',
    place: 'Sweden',
    bbox: [-123, 37, -122, 38],
  });
  const tankers = await catalog.call('vessels_in_area', {
    area: { place: 'Sweden' },
    type: 'tanker',
    group_by: 'destination',
  });
  assert.equal(
    tankers.summary,
    '1 tanker vessel in a box around Sweden, not its outline; most by destination: OAKLAND (1).',
  );
  const radius = await catalog.call('vessels_in_area', { area: bay });
  assert.deepEqual(radius.data.counted_over, {
    kind: 'radius',
    lat: 37.78,
    lon: -122.4,
    radius_km: 20,
  });
  const box = await catalog.call('vessels_in_area', {
    area: { bbox: [-123, 37, -122, 38] },
  });
  assert.equal(box.summary, '2 vessels in the requested box.');
  assert.deepEqual(box.data.counted_over, {
    kind: 'bbox',
    bbox: [-123, 37, -122, 38],
  });
  // The model reads the description before it calls the tool.
  assert.match(
    catalog.get('vessels_in_area').description,
    /A place name is counted over a box around it, not its outline; say so in the answer\./,
  );
});

test('vessels are found by exactly one identifier', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  assert.deepEqual(
    (await catalog.call('find_vessel', { mmsi: '366999712' })).data.rows.map(
      (row) => row.name,
    ),
    ['GOLDEN BEAR'],
  );
  assert.deepEqual(
    (await catalog.call('find_vessel', { imo: '7654321' })).data.rows.map(
      (row) => row.mmsi,
    ),
    ['538001234'],
  );
  const byName = await catalog.call('find_vessel', { name: 'trader' });
  assert.equal(byName.summary, 'Found 1 vessel with name trader.');
  assert.equal(
    (await catalog.call('find_vessel', { mmsi: '99999' })).summary,
    'No vessel with mmsi 99999 is currently reported.',
  );
  await assert.rejects(
    catalog.call('find_vessel', { mmsi: '366999712', name: 'xy' }),
    /exactly one/,
  );
  await assert.rejects(
    catalog.call('find_vessel', { mmsi: 'abc' }),
    /must match/,
  );
});

test('vessel tracks are ordered and drop untimed positions', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const track = await catalog.call('get_vessel_track', { mmsi: '366999712' });
  assert.equal(
    track.summary,
    '2 positions for 366999712 from 2026-01-01T00:00:00.000Z to 2026-01-01T01:00:00.000Z.',
  );
  assert.deepEqual(
    track.data.points.map((point) => point.lat),
    [37.7, 37.8],
  );
  assert.equal(
    (await catalog.call('get_vessel_track', { mmsi: '235000001' })).summary,
    'No recent track is available for 235000001.',
  );
});

test('vessels sharing an MMSI are found as two, each by its own id', async () => {
  const shared = [
    vessel('hull-a', 37.81, -122.41, { mmsi: '366999712', name: 'A' }),
    vessel('hull-b', 37.79, -122.42, {
      mmsi: '366999712',
      name: 'B',
      reference: 'track:hull-b',
    }),
    vessel('hull-c', 37.8, -122.4, { mmsi: undefined, name: 'C' }),
  ];
  const tracks = [];
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: {
        getSnapshot: async () => ({ records: shared, freshness: 'current' }),
        getTrack: async (reference) => {
          tracks.push(reference);
          return { records: [] };
        },
      },
    },
  });
  const found = await catalog.call('find_vessel', { mmsi: '366999712' });
  assert.deepEqual(
    found.data.rows.map((row) => [row.id, row.mmsi]),
    [
      ['hull-a', '366999712'],
      ['hull-b', '366999712'],
    ],
  );
  const area = await catalog.call('vessels_in_area', { area: bay });
  assert.deepEqual(
    area.data.rows.find((row) => row.id === 'hull-c').mmsi,
    null,
    'a vessel with no MMSI says so',
  );
  const track = await catalog.call('get_vessel_track', { id: 'hull-b' });
  assert.deepEqual(tracks, ['track:hull-b'], "asked by the vessel's reference");
  assert.equal(track.data.id, 'hull-b');
  assert.equal(track.summary, 'No recent track is available for hull-b.');
  await assert.rejects(
    catalog.call('get_vessel_track', { id: 'hull-b', mmsi: '366999712' }),
    /exactly one/,
  );
});

test('a missing AIS key surfaces as an unavailable feed', async () => {
  const keyless = {
    getSnapshot: async () => {
      throw new LiveSourceError('unavailable', 'AISSTREAM_API_KEY not set');
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: keyless },
  });
  await assert.rejects(
    catalog.call('vessels_in_area', { area: bay }),
    (error) =>
      error.code === 'unavailable' &&
      error.message === 'AISSTREAM_API_KEY not set',
  );
});

test('vessel searches ask for every vessel the server retains', async () => {
  const requested = [];
  const source = createVesselSource({
    origin: () => 'http://localhost',
    fetchImpl: async (url) => {
      requested.push(new URL(url).searchParams.get('maxRows'));
      return Response.json({ rows: [], source: 'AISStream', status: 'live' });
    },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: source },
  });
  await catalog.call('find_vessel', { mmsi: '366999712' });
  await catalog.call('vessels_in_area', { area: bay });
  assert.equal(requested.length, 2);
  for (const maxRows of requested)
    assert.ok(Number(maxRows) >= AISSTREAM_CACHE_MAX, maxRows);
});

test('an area search names its area to the server; a vessel lookup asks for every vessel', async () => {
  const requested = [];
  const source = createVesselSource({
    origin: () => 'http://localhost',
    fetchImpl: async (url) => {
      requested.push(new URL(url).searchParams);
      return Response.json({ rows: [], source: 'AISStream', status: 'live' });
    },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: source },
  });
  await catalog.call('vessels_in_area', { area: bay });
  await catalog.call('find_vessel', { mmsi: '366999712' });
  const [area, lookup] = requested;
  assert.equal(area.get('lat'), '37.78000');
  assert.equal(area.get('lon'), '-122.40000');
  assert.equal(area.get('radius_km'), '20.0');
  assert.equal(lookup.has('lat'), false);
  assert.equal(lookup.has('radius_km'), false);
});

test('AIS type 0 (not available) is counted as unknown, not as a type', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '0' }),
          vessel('366000002', 37.79, -122.41, { type: '0' }),
          vessel('366000003', 37.77, -122.39, { type: 'Cargo' }),
          vessel('366000004', 37.76, -122.38, { type: 'Tanker' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(result.data.breakdown, {
    field: 'type',
    groups: [
      { value: 'Cargo', count: 1 },
      { value: 'Tanker', count: 1 },
    ],
    other_count: 0,
    unknown_count: 2,
  });
  assert.match(
    result.summary,
    /most by type: Cargo \(1\), Tanker \(1\); 2 unknown\./,
  );
  assert.doesNotMatch(result.summary, /0 \(/);
  assert.equal(
    result.data.rows.find((row) => row.mmsi === '366000001').type,
    null,
  );
});

test('numeric AIS ship-type codes group and filter by their family', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '70' }),
          vessel('366000002', 37.79, -122.41, { type: '74' }),
          vessel('366000003', 37.77, -122.39, { type: '79' }),
          vessel('366000004', 37.76, -122.38, { type: '80' }),
          vessel('366000005', 37.75, -122.37, { type: '52' }),
        ],
      }),
    },
  });
  const grouped = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(grouped.data.breakdown.groups, [
    { value: 'CARGO', count: 3 },
    { value: 'TANKER', count: 1 },
    { value: 'TUG', count: 1 },
  ]);
  const tankers = await catalog.call('vessels_in_area', {
    area: bay,
    type: 'tanker',
  });
  assert.deepEqual(
    tankers.data.rows.map((row) => [row.mmsi, row.type]),
    [['366000004', 'TANKER']],
  );
});

test('reserved AIS ship-type codes 100 to 255 count as unknown', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '100' }),
          vessel('366000002', 37.79, -122.41, { type: '255' }),
          vessel('366000003', 37.77, -122.39, { type: '70' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(result.data.breakdown.groups, [
    { value: 'CARGO', count: 1 },
  ]);
  assert.equal(result.data.breakdown.unknown_count, 2);
  assert.doesNotMatch(result.summary, /\b(100|255) \(/);
});

test('find_vessel answers carry normalized types and destinations', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, {
            type: '71',
            destination: '---',
          }),
          vessel('366000002', 37.79, -122.41, {
            type: '0',
            destination: 'NLRTM',
          }),
        ],
      }),
    },
  });
  const cargo = await catalog.call('find_vessel', { mmsi: '366000001' });
  assert.deepEqual(
    cargo.data.rows.map((row) => [row.type, row.destination]),
    [['CARGO', null]],
  );
  const unknown = await catalog.call('find_vessel', { mmsi: '366000002' });
  assert.deepEqual(
    unknown.data.rows.map((row) => [row.type, row.destination]),
    [[null, 'NLRTM']],
  );
});

test('a vessel course or heading that rounds to 360 reads as 0', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000003', 37.78, -122.4, {
            courseDeg: 359.7,
            headingDeg: 359.6,
          }),
        ],
      }),
    },
  });
  const [row] = (await catalog.call('find_vessel', { mmsi: '366000003' })).data
    .rows;
  assert.deepEqual([row.course_deg, row.heading_deg], [0, 0]);
});

test('a destination with no letters counts as unknown', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { destination: '0' }),
          vessel('366000002', 37.79, -122.41, { destination: '---' }),
          vessel('366000003', 37.77, -122.39, { destination: 'NLRTM' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'destination',
  });
  assert.deepEqual(result.data.breakdown.groups, [
    { value: 'NLRTM', count: 1 },
  ]);
  assert.equal(result.data.breakdown.unknown_count, 2);
});

test('vessels in an area can be counted by destination with a speed summary', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'destination',
    stats: true,
  });
  assert.equal(
    result.summary,
    '2 vessels in 20 km around 37.780, -122.400; most by destination: OAKLAND (1); 1 unknown.',
  );
  assert.deepEqual(result.data.breakdown, {
    field: 'destination',
    groups: [{ value: 'OAKLAND', count: 1 }],
    other_count: 0,
    unknown_count: 1,
  });
  assert.deepEqual(result.data.stats, {
    speed_mps: { count: 2, min: 6.2, median: 6.2, mean: 6.2, max: 6.2 },
  });
});

test('vessels in an area leave out buoys and beacons', async () => {
  const withAids = {
    ...vessels(),
    async getSnapshot() {
      return {
        records: [
          ...records,
          vessel('993672001', 37.8, -122.42, {
            name: 'SF APPROACH N',
            type: 'Cardinal Mark N',
            speedMps: 0,
            headingDeg: 135,
          }),
          vessel('993672002', 37.79, -122.43, { type: '' }),
        ],
        source: 'AISStream',
        observedAtMs: Date.UTC(2026, 0, 1),
        freshness: 'current',
      };
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: withAids },
  });
  const all = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.equal(all.data.total, 2);
  assert.equal(all.summary.split(' in ')[0], '2 vessels');
  assert.deepEqual(all.data.rows.map((row) => row.mmsi).sort(), [
    '366999712',
    '538001234',
  ]);
  assert.equal(all.data.breakdown.unknown_count, 0);
  assert.ok(
    !all.data.breakdown.groups.some((group) => /mark/i.test(group.value)),
  );
});

test('vessels in an area leave out stations, SAR aircraft and distress beacons', async () => {
  const withStations = {
    ...vessels(),
    async getSnapshot() {
      return {
        records: [
          ...records,
          // Datalastic files a VTS station as a type of its own.
          vessel('366999713', 37.8, -122.42, {
            name: 'SF VTS',
            type: 'Manned VTS',
            typeBroad: 'Navigation Aid',
            speedMps: 0,
          }),
          // A coast station's MMSI as AISStream sends it: a number, so its
          // leading zeros are gone.
          vessel('3669990', 37.79, -122.43, { type: '' }),
          vessel('PLATFORM', 37.79, -122.41, {
            mmsi: '',
            type: '',
            destination: 'STEADY OBJECT',
          }),
          vessel('111366100', 37.8, -122.41, { type: '' }),
          vessel('970123456', 37.8, -122.4, { type: '' }),
          vessel('972123456', 37.8, -122.4, { type: '' }),
          vessel('974123456', 37.8, -122.4, { type: '' }),
        ],
        source: 'AISStream',
        observedAtMs: Date.UTC(2026, 0, 1),
        freshness: 'current',
      };
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: withStations },
  });
  const all = await catalog.call('vessels_in_area', { area: bay });
  assert.equal(all.data.total, 2);
  assert.deepEqual(all.data.rows.map((row) => row.mmsi).sort(), [
    '366999712',
    '538001234',
  ]);
});

test('a feed read by area says what it did not read', async () => {
  const call = (areaRead, tool, args) =>
    composeCatalog({
      tools: coreTools,
      services: { vessels: vessels({ areaRead }) },
    }).call(tool, args);
  const whole = { lat: 37.78, lon: -122.4, radiusKm: 20 };
  const all = await call(whole, 'vessels_in_area', { area: bay });
  assert.equal(all.summary, '2 vessels in 20 km around 37.780, -122.400.');
  const part = await call({ ...whole, radiusKm: 12 }, 'vessels_in_area', {
    area: bay,
  });
  assert.match(
    part.summary,
    /^2 vessels .*Only ships within 12 km of its center were read/,
  );
  const edge = await call({ ...whole, radiusKm: 5 }, 'vessels_in_area', {
    area: bay,
  });
  assert.match(edge.summary, /^1 vessel /, 'one held from another read');
  assert.equal(part.data.read_within.radius_km, 12);
  await assert.rejects(
    call(null, 'vessels_in_area', { area: bay }),
    /could not be read just now/,
  );
  // The radius comes back in tenths of a kilometre.
  const small = await call({ ...whole, radiusKm: 1 }, 'vessels_in_area', {
    area: { ...bay, radius_km: 1.04 },
  });
  assert.doesNotMatch(small.summary, /Only ships/);
  await assert.rejects(
    composeCatalog({
      tools: coreTools,
      services: {
        vessels: vessels({
          areaRead: null,
          transportStatus: 'config-error',
          feedError: 'Check OPENWATERS_API_TOKEN.',
        }),
      },
    }).call('vessels_in_area', { area: bay }),
    /Check OPENWATERS_API_TOKEN/,
  );
  const missing = await call(null, 'find_vessel', { name: 'EVER GIVEN' });
  assert.match(missing.summary, /among the ships loaded so far/);
});
