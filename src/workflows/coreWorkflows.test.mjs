import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../tools/index.js';
import { controlShown, createWorkflowRegistry } from './registry.js';
import { createRuns } from './runs.js';
import {
  formatRunTime,
  nextPassOf,
  runSettingsText,
  runText,
} from './runText.js';
import {
  CORE_WORKFLOWS,
  pathFrame,
  scopeBox,
  scopePoint,
} from './coreWorkflows.js';

const cameras = [
  {
    id: 'austin-1',
    name: 'Congress at 6th',
    city: 'Austin',
    provider: 'City of Austin',
    lat: 30.2685,
    lon: -97.7425,
  },
  {
    id: 'austin-2',
    name: 'Lamar at 5th',
    city: 'Austin',
    provider: 'City of Austin',
    lat: 30.2695,
    lon: -97.7535,
  },
  { id: 'far', name: 'Elsewhere', city: 'Oslo', lat: 59.9, lon: 10.7 },
];

// Element sets published for 1 January 2024.
const TLE = `ISS (ZARYA)
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
`;

// The Chinese space station's, for a name that matches two satellites.
const CSS = `CSS (TIANHE)
1 48274U 21035A   24001.50000000  .00020137  00000-0  24481-3 0  9993
2 48274  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
`;

function setup({ trimmedPacks = [], tle = TLE } = {}) {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      cctv: {
        async getCatalog() {
          return { sources: cameras, trimmedPacks };
        },
      },
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text: tle };
        },
      },
      clock: { now: () => Date.UTC(2024, 0, 1, 12) },
    },
  });
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  return createRuns({ registry, catalog });
}

const austin = { lat: 30.2672, lon: -97.7431 };

test('the point and box of each scope kind', () => {
  const polygon = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 10, lon: 20 },
      { lat: 12, lon: 20 },
      { lat: 12, lon: 24 },
    ],
  };
  assert.deepEqual(scopeBox(polygon), {
    west: 20,
    south: 10,
    east: 24,
    north: 12,
  });
  assert.deepEqual(scopePoint(polygon), { lat: 11, lon: 22 });
  const across = {
    kind: 'aoi',
    geometry: 'line',
    positions: [
      { lat: 0, lon: 179 },
      { lat: 1, lon: -179 },
    ],
  };
  assert.deepEqual(scopeBox(across), {
    west: 179,
    south: 0,
    east: -179,
    north: 1,
  });
  assert.equal(scopePoint(across).lon, 180);
  const scene = {
    kind: 'scene',
    bounds: { west: -98, south: 30, east: -97, north: 31 },
  };
  assert.deepEqual(scopePoint(scene), { lat: 30.5, lon: -97.5 });
  assert.equal(
    scopeBox({ kind: 'aoi', geometry: 'point', positions: [austin] }),
    null,
  );
  assert.deepEqual(
    scopePoint({ kind: 'entity', layer: 'cctv', id: 'x', position: austin }),
    austin,
  );
});

test('a path frames the place from far enough out to see the track’s nearest point', () => {
  const shape = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 50, lon: 30 },
      { lat: 50, lon: 31 },
      { lat: 51, lon: 31 },
      { lat: 51, lon: 30 },
    ],
  };
  // A track running north–south about 286 km east of the shape's centre,
  // across the antimeridian-free part of the map.
  const track = [
    { lat: 45, lon: 34.5 },
    { lat: 50.5, lon: 34.5 },
    { lat: 56, lon: 34.5 },
  ];
  const frame = pathFrame(shape, track);
  assert.equal(frame.lat, 50.5);
  assert.equal(frame.lon, 30.5);
  assert.ok(
    frame.rangeM > 600_000 && frame.rangeM < 800_000,
    `${frame.rangeM}`,
  );
  // A track straight overhead still leaves the shape room around it.
  assert.equal(
    pathFrame(shape, [
      { lat: 50, lon: 30.5 },
      { lat: 51, lon: 30.5 },
    ]).rangeM,
    400_000,
  );
  // Unwrapped longitudes past 180° count as the same place on Earth.
  const pacific = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 0, lon: 179.9 }],
  };
  assert.equal(
    pathFrame(pacific, [
      { lat: -1, lon: 180.1 },
      { lat: 1, lon: 180.1 },
    ]).rangeM,
    400_000,
  );
  assert.equal(pathFrame(shape, []), null);
  assert.equal(pathFrame(shape, null), null);
});

test('live cameras around an entity: nearest first, a marker each, Open on its camera', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'live_cameras',
    params: { radiusKm: 3 },
    scope: { kind: 'entity', layer: 'traffic', id: 'jam-1', position: austin },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(
    done.evidence.map((e) => [e.label, e.detail, e.open.id]),
    [
      ['Congress at 6th', 'Austin · City of Austin', 'austin-1'],
      ['Lamar at 5th', 'Austin · City of Austin', 'austin-2'],
    ],
  );
  assert.deepEqual(done.evidence[0].at, { lat: 30.2685, lon: -97.7425 });
  assert.equal(done.mapArtifacts.length, 2);
  assert.deepEqual(done.fallbacks, []);
});

test('live cameras in a drawn shape search its box, and an empty answer says the catalog covers selected regions', async () => {
  const runs = setup();
  const empty = runs.start({
    workflowId: 'live_cameras',
    scope: {
      kind: 'aoi',
      geometry: 'polygon',
      positions: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 1, lon: 1 },
      ],
    },
  });
  const done = await runs.done(empty.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.evidence.length, 0);
  assert.match(done.fallbacks[0].text, /covers selected regions/);
});

test('live cameras note a limit and a trimmed regional pack', async () => {
  const runs = setup({
    trimmedPacks: [
      {
        pack: 'texas',
        served: 10,
        available: 40,
        region: { west: -100, south: 29, east: -96, north: 32 },
      },
    ],
  });
  const run = runs.start({
    workflowId: 'live_cameras',
    params: { limit: 1 },
    scope: {
      kind: 'scene',
      bounds: { west: -98, south: 30, east: -97, north: 31 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.evidence.length, 1);
  assert.deepEqual(
    done.fallbacks.map((f) => [f.text, f.values]),
    [
      [
        'Showing the nearest {returned} of {total} cameras.',
        { returned: 1, total: 2 },
      ],
      [
        '{pack} serves {served} of its {available} cameras.',
        { pack: 'texas', served: 10, available: 40 },
      ],
    ],
  );
});

test('an entity with no position fails the run with a message to show', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'live_cameras',
    scope: { kind: 'entity', layer: 'news', id: 'story-1' },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.equal(done.error.code, 'invalid_arguments');
  assert.match(done.error.message, /no position/);
});

test('the next passes over a drawn point: one row per pass with its window, path and facts', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { satellite: ' ISS ', minElevationDeg: 10 },
    scope: {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 40.7, lon: -74 }],
      name: 'Spot',
      drawn: true,
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.equal(done.layout, 'passList');
  assert.ok(done.evidence.length >= 3);
  assert.equal(done.evidence.length, done.data.passes.length);
  for (const item of done.evidence) {
    assert.equal(item.section, 'upcoming');
    assert.equal(item.label, 'ISS (ZARYA)');
    assert.equal(item.window.from, item.time);
    assert.ok(Date.parse(item.window.from) < Date.parse(item.pass.peak));
    assert.ok(Date.parse(item.pass.peak) < Date.parse(item.window.to));
    assert.equal(item.pass.set, item.window.to);
    assert.ok(item.track.length > 1);
    assert.ok(
      Number.isFinite(item.track[0].lat) && Number.isFinite(item.track[0].lon),
    );
    assert.deepEqual(item.open, { layerId: 'satellites', id: '25544' });
    assert.deepEqual(item.at, { lat: 40.7, lon: -74 });
    assert.match(item.pass.riseDir, /^[NESW]{1,3}$/);
    assert.match(item.pass.setDir, /^[NESW]{1,3}$/);
    assert.ok(Number.isFinite(item.pass.maxDeg));
    assert.equal(typeof item.pass.visible, 'boolean');
    assert.equal(item.pass.before, false);
    assert.equal(item.pass.after, false);
  }
  assert.match(
    done.summary,
    /^ISS \(ZARYA\) · \d+ passes in the next 24 hours$/,
  );
  // The Runs list's line counts down to the first of them.
  assert.equal(nextPassOf(done, Date.UTC(2024, 0, 1, 12)), done.evidence[0]);
  assert.deepEqual(done.mapArtifacts, []);
});

test('a typed place gets a pin with its name, the view an unnamed one, a selected item none', async () => {
  const runs = setup();
  const pinsFor = async (scope) => {
    const run = runs.start({ workflowId: 'satellite_pass', scope });
    const done = await runs.done(run.runId);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    return done.mapArtifacts.map(({ kind, label }) => ({ kind, label }));
  };
  const kyiv = { lat: 50.45, lon: 30.52 };
  assert.deepEqual(
    await pinsFor({
      kind: 'aoi',
      geometry: 'point',
      positions: [kyiv],
      name: 'Kyiv',
    }),
    [{ kind: 'marker', label: 'Kyiv' }],
  );
  assert.deepEqual(
    await pinsFor({
      kind: 'scene',
      bounds: { west: 30, south: 50, east: 31, north: 51 },
    }),
    [{ kind: 'marker', label: undefined }],
  );
  assert.deepEqual(
    await pinsFor({
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: kyiv,
    }),
    [],
  );
});

test('Setup’s satellite box starts empty with an ISS hint: nothing typed with Any category is the ISS, as a run with no settings is', async () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const box = def.controls.find((control) => control.param === 'satellite');
  assert.equal(box.default, '');
  assert.equal(box.placeholder, 'ISS');
  const runs = setup();
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const bare = await runs.done(
    runs.start({ workflowId: 'satellite_pass', scope }).runId,
  );
  assert.equal(bare.status, 'succeeded', JSON.stringify(bare.error));
  assert.equal(bare.evidence[0].label, 'ISS (ZARYA)');
  const emptied = await runs.done(
    runs.start({
      workflowId: 'satellite_pass',
      params: { category: 'any', satellite: ' ' },
      scope,
    }).runId,
  );
  assert.equal(emptied.status, 'succeeded', JSON.stringify(emptied.error));
  assert.equal(emptied.evidence[0].label, 'ISS (ZARYA)');
  // A category picked with the box left empty is that category.
  const picked = def.toArgs({ category: 'nav', satellite: '' }, scope);
  assert.equal(picked.category, 'nav');
  assert.equal(picked.satellite, undefined);
});

test('Setup’s ISS left in the box with a category other than stations searches the category', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const named = (params) => def.toArgs(params, scope).satellite ?? null;
  assert.equal(named({ category: 'imaging', satellite: 'ISS' }), null);
  assert.equal(named({ category: 'starlink', satellite: ' iss ' }), null);
  assert.equal(
    def.toArgs({ category: 'imaging', satellite: 'ISS' }, scope).category,
    'imaging',
  );
  assert.equal(named({ category: 'stations', satellite: 'ISS' }), 'ISS');
  assert.equal(named({ category: 'any', satellite: 'ISS' }), 'ISS');
  assert.equal(
    named({ category: 'imaging', satellite: 'Sentinel-2' }),
    'Sentinel-2',
  );
});

test('no pass in the window is a note, not a failure', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { minElevationDeg: 80, hours: 1 },
    scope: {
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: { lat: 0, lon: 0 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.fallbacks.at(-1), {
    text: 'No pass above {deg}° in the next {hours} hours.',
    values: { deg: 80, hours: 1 },
  });
  assert.equal(done.evidence.length, 0);
  assert.equal(done.layout, 'passList');
});

test('with only visible passes asked for, none to see says so, not "no pass"', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { minElevationDeg: 80, hours: 1, visibleOnly: true },
    scope: {
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: { lat: 0, lon: 0 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.fallbacks.at(-1), {
    text: 'No visible pass above {deg}° in the next {hours} hours.',
    values: { deg: 80, hours: 1 },
  });
  assert.deepEqual(done.summary, {
    text: 'No visible pass in the next {hours} hours',
    values: { hours: 1 },
  });
});

test('Next satellite pass does not start from a moving item', () => {
  const runs = setup();
  assert.throws(
    () =>
      runs.start({
        workflowId: 'satellite_pass',
        scope: {
          kind: 'entity',
          layer: 'satellites',
          id: '25544',
          position: { lat: -40, lon: 150 },
          moving: true,
        },
      }),
    { code: 'invalid_scope' },
  );
});

test('satellite passes over a drawn point: coming up and recent rows, each with its path and Open', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_passes',
    params: { category: 'stations', hoursAhead: 24, hoursBack: 24 },
    scope: {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 40.7, lon: -74 }],
      name: 'Spot',
      drawn: true,
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const sections = done.evidence.map((item) => item.section);
  assert.deepEqual(sections, ['upcoming', 'recent'], 'the ISS once each side');
  const [next, last] = done.evidence;
  assert.equal(next.label, 'ISS (ZARYA)');
  assert.deepEqual(next.open, { layerId: 'satellites', id: '25544' });
  assert.ok(Date.parse(next.time) > Date.parse(last.time));
  assert.match(next.detail.text, /^Peak \{deg\}°/);
  assert.equal(Date.parse(next.window.from), Date.parse(next.time));
  assert.ok(Date.parse(next.window.to) > Date.parse(next.window.from));
  assert.ok(
    done.fallbacks.some((note) =>
      /listed by how high they rise/.test(note.text),
    ),
    'the ISS has no sensor data, and the run says so',
  );
  assert.match(next.detail.values.from.text, /^[NESW]{1,3}$/);
  assert.ok(next.detail.values.minutes >= 1);
  assert.ok(next.track.length > 10);
  assert.ok(
    next.track.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)),
  );
  assert.equal(done.summary.values.ahead, 1);
  assert.equal(done.summary.values.back, 1);
  assert.deepEqual(
    done.mapArtifacts,
    [],
    'the drawing already shows the place',
  );
});

test('satellite passes asks for a category it can list; Starlink and Any are left to Next satellite pass, Telecom has none low enough', async () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const options = def.controls
    .find((control) => control.param === 'category')
    .options.map((option) => option.value);
  assert.deepEqual(options, ['stations', 'imaging', 'probes', 'classified']);
  const scope = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 1, lon: 2 }],
  };
  assert.equal(def.toArgs({ category: 'starlink' }, scope).category, 'imaging');
  assert.equal(def.toArgs({ category: 'telecom' }, scope).category, 'imaging');
  assert.deepEqual(
    def.toArgs(
      {
        category: 'stations',
        satellite: ' Tiangong ',
        hoursAhead: 6,
        hoursBack: 0,
      },
      scope,
    ),
    {
      location: { lat: 1, lon: 2 },
      category: 'stations',
      satellite: 'Tiangong',
      hours_ahead: 6,
      hours_back: 0,
      min_elevation_deg: 10,
      radius_km: 0,
      show: 'imaging',
    },
  );
  const shape = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 50, lon: 30 },
      { lat: 50, lon: 31 },
      { lat: 51, lon: 31 },
      { lat: 51, lon: 30 },
    ],
  };
  const args = def.toArgs({ show: 'all' }, shape);
  assert.equal(args.show, 'all');
  assert.ok(args.radius_km > 60 && args.radius_km < 70, `${args.radius_km}`);
});

test('a passes row says what the pass can do for the place: in its swath, in reach, in the dark, or its peak', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const base = {
    norad: 1,
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:00:20.000Z',
    peak: '2024-01-01T10:00:20.000Z',
    set: '2024-01-01T10:00:40.000Z',
    duration_s: 40,
    max_elevation_deg: 70.4,
    rise_direction: 'N',
    set_direction: 'S',
    closest_km: 84.6,
    off_nadir_deg: 6.2,
    sun_elevation_deg: 31.4,
    track: [],
  };
  const rows = [
    { ...base, satellite: 'SENTINEL-2B', coverage: 'swath' },
    { ...base, satellite: 'ICEYE-X37', coverage: 'reach' },
    { ...base, satellite: 'LANDSAT 9', coverage: 'swath-dark' },
    { ...base, satellite: 'NONAME-1', coverage: 'overhead' },
  ];
  const { summary, evidence, fallbacks } = def.collect(
    {
      data: {
        show: 'imaging',
        without_sensor_data: 3,
        upcoming: { total: 4, coverage: { swath: 2, reach: 1 }, rows },
        recent: { total: 0, coverage: { swath: 0, reach: 0 }, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  assert.match(
    summary.text,
    /\{swath\} satellites have the place in their swath/,
  );
  assert.equal(summary.values.swath, 2);
  assert.equal(summary.values.reach, 1);
  assert.deepEqual(
    evidence.map((item) => item.detail.text),
    [
      'In its swath · {km} km from its track · sun {sun}°',
      'In reach · {deg}° off nadir · {km} km from its track',
      'In its swath, in the dark · sun {sun}°',
      'Peak {deg}° · {from} to {to} · {minutes} min',
    ],
  );
  assert.deepEqual(evidence[0].detail.values, { km: 85, deg: 6, sun: 31 });
  // An area's row gives the distance to its near edge, where the angle points.
  const [area] = def.collect(
    {
      data: {
        show: 'imaging',
        upcoming: {
          total: 1,
          coverage: { reach: 1 },
          rows: [{ ...rows[1], closest_km: 625, edge_km: 0, off_nadir_deg: 0 }],
        },
        recent: { total: 0, coverage: {}, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  ).evidence;
  assert.deepEqual(area.detail.values, { km: 0, deg: 0, sun: 31 });
  assert.equal(
    evidence[0].time,
    base.closest,
    'an imaging pass at its closest',
  );
  assert.equal(evidence[3].time, base.rise, 'one only overhead at its rise');
  assert.ok(fallbacks.some((note) => note.values?.n === 3));
});

test('a constellation’s passes sit together under its name, in the order its first one comes', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const row = (satellite, constellation, coverage = 'reach') => ({
    satellite,
    constellation,
    coverage,
    norad: 1,
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:00:20.000Z',
    peak: '2024-01-01T10:00:20.000Z',
    set: '2024-01-01T10:00:40.000Z',
    duration_s: 40,
    max_elevation_deg: 40,
    rise_direction: 'N',
    set_direction: 'S',
    closest_km: 600,
    off_nadir_deg: 47,
    sun_elevation_deg: 30,
    track: [],
  });
  // Soonest first, as the tool gives them.
  const rows = [
    row('CSG-3', 'COSMO-SkyMed'),
    row('ICEYE-X65', 'ICEYE'),
    row('COSMO-SKYMED 1', 'COSMO-SkyMed', 'edge'),
    row('NONAME-1', null),
    row('ICEYE-X40', 'ICEYE'),
  ];
  const { evidence, fallbacks } = def.collect(
    {
      data: {
        show: 'all',
        edge_only: 2,
        upcoming: { total: 5, rows },
        recent: { total: 0, rows: [] },
      },
    },
    { params: {}, scope: null },
  );
  assert.deepEqual(
    evidence.map((item) => [item.label, item.group ?? null]),
    [
      ['CSG-3', 'COSMO-SkyMed'],
      ['COSMO-SKYMED 1', 'COSMO-SkyMed'],
      ['ICEYE-X65', 'ICEYE'],
      ['ICEYE-X40', 'ICEYE'],
      ['NONAME-1', null],
    ],
  );
  assert.equal(
    evidence[1].detail.text,
    'Edge of reach · {deg}° off nadir · {km} km from its track',
  );
  // With every pass shown, the edge note has nothing left out to say.
  assert.equal(
    fallbacks.some((note) => /only at the edge/.test(note.text)),
    false,
  );
  const imaging = def.collect(
    {
      data: {
        show: 'imaging',
        edge_only: 2,
        upcoming: { total: 0, rows: [] },
        recent: { total: 0, rows: [] },
      },
    },
    { params: {}, scope: null },
  );
  assert.ok(
    imaging.fallbacks.some(
      (note) => /only at the edge/.test(note.text) && note.values.n === 2,
    ),
  );
});

test('a past pass in the swath of an open-archive satellite offers its picture of that day', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const row = (satellite, norad, coverage, closest, sun = 30) => ({
    satellite,
    norad,
    coverage,
    rise: closest,
    closest,
    peak: closest,
    set: closest,
    duration_s: 600,
    max_elevation_deg: 20,
    rise_direction: 'N',
    set_direction: 'S',
    closest_km: 40,
    off_nadir_deg: 3,
    sun_elevation_deg: sun,
    track: [],
  });
  const recent = [
    row('SENTINEL-2B', 42063, 'swath', '2026-12-06T23:59:50Z'),
    row('LANDSAT 9', 49260, 'swath-dark', '2026-12-06T03:00:00Z'),
    row('ICEYE-X37', 52762, 'reach', '2026-12-06T09:00:00Z'),
    row('NOAA 21 (JPSS-2)', 54234, 'swath', '2026-12-05T11:00:00Z'),
    // VIIRS images at night too, but Recent Imagery shows its day picture.
    row('NOAA 21 (JPSS-2)', 54234, 'swath', '2026-12-05T01:00:00Z', -30),
  ];
  const { evidence } = def.collect(
    {
      data: {
        show: 'all',
        upcoming: {
          total: 1,
          rows: [row('SENTINEL-2C', 60989, 'swath', '2026-12-07T10:00:00Z')],
        },
        recent: { total: recent.length, rows: recent },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  assert.deepEqual(
    evidence.map((item) => item.imagery ?? null),
    [
      null,
      // The UTC day of its closest approach.
      { satellite: 'S2B', day: '2026-12-06' },
      null,
      null,
      { satellite: 'N21', day: '2026-12-05' },
      null,
    ],
    'only past daylight passes in the swath, never one still to come',
  );
});

test('each core workflow frames its run as it is read: cameras a district, passes the orbit', () => {
  const frameOf = (id) =>
    CORE_WORKFLOWS.find((def) => def.workflowId === id).frame;
  assert.equal(frameOf('live_cameras'), 'district');
  assert.equal(frameOf('satellite_pass'), 'orbit');
  assert.equal(frameOf('satellite_passes'), 'orbit');
});

test('several satellites: passes of each, soonest first, and the first 24 when there are more', async () => {
  const runs = setup({ tle: TLE + CSS });
  const spot = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 40.7, lon: -74 }],
    name: 'Spot',
    drawn: true,
  };
  // "SS" is in both names: ISS (ZARYA) and CSS (TIANHE).
  const day = await runs.done(
    runs.start({
      workflowId: 'satellite_pass',
      params: { satellite: 'SS' },
      scope: spot,
    }).runId,
  );
  assert.equal(day.status, 'succeeded', JSON.stringify(day.error));
  assert.match(
    day.summary,
    /^\d+ passes of 2 satellites in the next 24 hours$/,
  );
  assert.deepEqual(day.fallbacks, [
    'Passes of 2 matching satellites, soonest first.',
  ]);
  assert.deepEqual(
    new Set(day.evidence.map((item) => item.label)),
    new Set(['ISS (ZARYA)', 'CSS (TIANHE)']),
  );
  const long = await runs.done(
    runs.start({
      workflowId: 'satellite_pass',
      params: { satellite: 'SS', hours: 72, minElevationDeg: 0 },
      scope: spot,
    }).runId,
  );
  assert.equal(long.evidence.length, 24);
  assert.match(long.summary, /^First 24 passes of 2 satellites, until /);
});

test('a capped pass list runs until its last listed rise, never before the window opens', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const from = '2026-12-09T09:00:00.000Z';
  const row = (rise) => ({
    satellite: 'GPS BIII-1 (PRN 04)',
    norad: 43873,
    rise,
    peak: rise,
    set: '2026-12-09T13:00:00.000Z',
    max_elevation_deg: 40,
    rise_direction: 'N',
    set_direction: 'S',
    visible: false,
    up_now: true,
    track: [],
  });
  const summaryOf = (rises) =>
    def.collect(
      {
        data: {
          searched: 92,
          capped: true,
          window: { from, to: '2026-12-10T09:00:00.000Z' },
          passes: rises.map(row),
        },
      },
      { params: { hours: 24 }, scope: null },
    ).summary;
  const later = '2026-12-09T09:40:00.000Z';
  assert.ok(
    summaryOf(['2026-12-09T08:55:00.000Z', later]).endsWith(
      `until ${formatRunTime(later)}`,
    ),
  );
  // Every pass already under way: the list is full when the window opens.
  const under = summaryOf([
    '2026-12-09T07:10:00.000Z',
    '2026-12-09T08:55:00.000Z',
  ]);
  assert.ok(under.endsWith(`until ${formatRunTime(from)}`), under);
});

const nextPass = () =>
  CORE_WORKFLOWS.find((item) => item.workflowId === 'satellite_pass');
const defaultsOf = (def) =>
  Object.fromEntries(
    def.controls.map((control) => [control.param, control.default]),
  );

test('Next satellite pass Setup: an imaging satellite gets Show and 72 hours, the rest the elevation fields', async () => {
  const def = nextPass();
  await def.prepare();
  const shown = (values) =>
    def.controls
      .filter((control) => controlShown(control, values))
      .map((control) => control.param);
  const base = defaultsOf(def);
  const elevation = [
    'category',
    'satellite',
    'minElevationDeg',
    'visibleOnly',
    'hours',
  ];
  const imaging = ['category', 'satellite', 'show', 'imagingHours'];
  assert.deepEqual(shown(base), elevation, 'the ISS');
  for (const satellite of [
    'Sentinel-2C',
    'sentinel 2',
    '40697',
    'Landsat',
    'WorldView-3',
    // Spelled as the search still finds them: no hyphen, a space for one.
    'Sentinel 2C',
    'sentinel2c',
    'Landsat-9',
    'landsat9',
    'SKYSAT C1',
  ])
    assert.deepEqual(shown({ ...base, satellite }), imaging, satellite);
  for (const satellite of ['ISS', 'GPS', 'Starlink', 'sen'])
    assert.deepEqual(shown({ ...base, satellite }), elevation, satellite);
  assert.deepEqual(shown({ ...base, category: 'imaging' }), imaging);
  assert.deepEqual(shown({ ...base, satellite: 'Sentinel-2C', show: 'all' }), [
    'category',
    'satellite',
    'show',
    'minElevationDeg',
    'visibleOnly',
    'hours',
  ]);
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const sentinel = def.toArgs({ ...base, satellite: 'Sentinel-2C' }, scope);
  assert.equal(sentinel.show, 'imaging');
  assert.equal(sentinel.hours, 72);
  assert.equal(sentinel.radius_km, 0);
  assert.equal(
    def.toArgs({ ...base, satellite: 'Sentinel-2C', show: 'all' }, scope).hours,
    24,
  );
  assert.equal(def.toArgs(base, scope).hours, 24, 'the ISS');
  // The run follows the fields Setup shows: where it shows the elevation
  // fields (a satellite it cannot tell has sensor data, such as a SkySat by
  // its NORAD number), the search is by elevation too.
  assert.equal(def.toArgs(base, scope).show, 'all', 'the ISS');
  assert.equal(
    def.toArgs({ ...base, satellite: '41601' }, scope).show,
    'all',
    'a number not in the sensor data',
  );
  assert.equal(
    def.toArgs({ ...base, satellite: 'Sentinel-2C', show: 'all' }, scope).show,
    'all',
  );
  // The run's settings line leaves out what Setup hides.
  const words = runSettingsText(def, { ...base, satellite: 'Sentinel-2C' });
  assert.doesNotMatch(words, /Lowest peak elevation/);
  assert.match(words, /Can image it/);
});

const imagingAnswerOf = (passes, more = {}) => ({
  data: {
    test: 'imaging',
    searched: 1,
    without_sensor_data: 0,
    radius_km: 0,
    location: { lat: 16.85, lon: 96.15 },
    window: {
      from: '2026-12-09T13:00:00.000Z',
      to: '2026-12-12T13:00:00.000Z',
    },
    capped: false,
    passes,
    ...more,
  },
});

test('an imaging pass list: each pass with what it can do for the place, its band, and a summary that says it can image it', () => {
  const def = nextPass();
  const closest = '2026-12-12T04:13:44.000Z';
  // A track running north, about 50 km east of the place.
  const track = Array.from({ length: 15 }, (_, i) => [96.62, 15.85 + i * 0.15]);
  const row = {
    satellite: 'SENTINEL-2C',
    norad: 60989,
    rise: '2026-12-12T04:13:20.000Z',
    peak: closest,
    set: '2026-12-12T04:14:07.000Z',
    closest,
    max_elevation_deg: 85.9,
    rise_direction: 'S',
    set_direction: 'N',
    coverage: 'swath',
    closest_km: 50,
    off_nadir_deg: 3.6,
    sun_elevation_deg: 46,
    side: 'left',
    sensor: 'Sentinel-2A/B/C',
    field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
    up_now: false,
    rises_before_window: false,
    sets_after_window: false,
    track,
  };
  const out = def.collect(imagingAnswerOf([row]), {
    params: { ...defaultsOf(def), satellite: 'Sentinel-2C' },
    scope: { kind: 'aoi', drawn: true },
  });
  assert.equal(
    out.summary,
    'SENTINEL-2C · 1 pass can image it in the next 72 hours',
  );
  const [item] = out.evidence;
  assert.equal(item.time, closest);
  assert.deepEqual(item.window, { from: row.rise, to: row.set });
  assert.deepEqual(item.pass.imaging, {
    coverage: 'swath',
    closest,
    km: 50,
    offNadir: 3.6,
    sun: 46,
    // Daylight by the search's own rule (sun 5° up), so the card needs no
    // copy of it.
    daylight: true,
    sensor: 'Sentinel-2A/B/C',
    field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
  });
  assert.equal(item.band.length, 1, 'one swath band');
  const [ring] = item.band;
  assert.ok(ring.length >= 4);
  assert.deepEqual(ring[0], ring.at(-1), 'closed');
});

test('no imaging pass: the summary says so, and how to list every pass; satellites without sensor data are counted', () => {
  const def = nextPass();
  const out = def.collect(
    imagingAnswerOf([], { searched: 2, without_sensor_data: 1 }),
    { params: defaultsOf(def), scope: { kind: 'aoi', drawn: true } },
  );
  assert.equal(
    runText(out.summary),
    'No pass can image it in the next 72 hours',
  );
  const notes = out.fallbacks.map(runText);
  assert.ok(
    notes.some((note) => /Every pass overhead/.test(note)),
    notes.join(' | '),
  );
  assert.ok(
    notes.some((note) => /without sensor data/.test(note)),
    notes.join(' | '),
  );
});
