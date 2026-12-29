import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../tools/index.js';
import {
  createWorkflowRegistry,
  defaultParams,
  findWorkflow,
} from './registry.js';
import { createRuns } from './runs.js';
import { setLocale } from '../i18n/index.js';
import { formatRunTime, nextPassOf, runText } from './runText.js';
import {
  CORE_WORKFLOWS,
  pathFrame,
  scopeBox,
  satellitePassWorkflow,
  scopePoint,
} from './coreWorkflows.js';

test('the sky-watching workflow is Satellite overhead pass; its old name still finds it', () => {
  assert.equal(satellitePassWorkflow.title, 'Satellite overhead pass');
  assert.equal(satellitePassWorkflow.icon, 'satellite_alt');
  for (const said of ['next pass of a satellite', 'satellite overhead pass'])
    assert.equal(
      findWorkflow(CORE_WORKFLOWS, said)?.workflowId,
      'satellite_pass',
      said,
    );
});

test('Imaging passes calls its name box Satellite (optional)', () => {
  const passes = CORE_WORKFLOWS.find(
    (def) => def.workflowId === 'satellite_passes',
  );
  assert.equal(
    passes.controls.find((control) => control.param === 'satellite').label,
    'Satellite (optional)',
  );
});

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

const byId = (id) => CORE_WORKFLOWS.find((def) => def.workflowId === id);

/** A NOAA 21 pass that rises, peaks and sets at `rise`. */
const noaa21Pass = (rise) => ({
  satellite: 'NOAA 21 (JPSS-2)',
  norad: 54234,
  rise,
  peak: rise,
  set: rise,
  max_elevation_deg: 40,
  rise_direction: 'N',
  set_direction: 'S',
  visible: false,
  up_now: false,
  track: [],
});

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
  // A run placed by its fields (Directions) is boxed round its places.
  assert.deepEqual(
    scopeBox({
      kind: 'global',
      name: 'A → B',
      positions: [
        { lat: 39.5, lon: -119.8 },
        { lat: 38.9, lon: -120 },
      ],
    }),
    { west: -120, south: 38.9, east: -119.8, north: 39.5 },
  );
  assert.equal(scopeBox({ kind: 'global', name: 'Earth' }), null);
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

test('live cameras in a drawn shape are the ones inside it, not in the box round it', async () => {
  // Austin's two test cameras: 30.2685, -97.7425 and 30.2695, -97.7535.
  const triangle = [
    [-97.76, 30.26],
    [-97.74, 30.26],
    [-97.74, 30.28],
    [-97.76, 30.26],
  ];
  const shape = (outline) => ({
    kind: 'aoi',
    geometry: 'polygon',
    drawn: true,
    positions: triangle.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    outline,
  });
  const runs = setup();
  const run = async (outline) => {
    const { runId } = runs.start({
      workflowId: 'live_cameras',
      scope: shape(outline),
    });
    return runs.done(runId);
  };
  const boxed = await run(null);
  assert.equal(boxed.evidence.length, 2, 'both are in the box');
  const drawn = await run({ type: 'Polygon', coordinates: [triangle] });
  assert.equal(drawn.status, 'succeeded', JSON.stringify(drawn.error));
  assert.deepEqual(
    drawn.evidence.map((e) => e.open.id),
    ['austin-1'],
  );
  assert.match(drawn.toolSummary, /^1 public camera /);
  // A hole round the camera takes it out.
  const hole = [
    [-97.743, 30.268],
    [-97.742, 30.268],
    [-97.742, 30.269],
    [-97.743, 30.269],
    [-97.743, 30.268],
  ];
  const holed = await run({ type: 'Polygon', coordinates: [triangle, hole] });
  assert.deepEqual(holed.evidence, []);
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
  assert.deepEqual(done.fallbacks.map(runText), [
    'Showing the nearest 1 of 2 cameras.',
    'texas serves 10 of its 40 cameras.',
  ]);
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
    // The track's points from rise to set, for a host to mark.
    assert.ok(
      item.trackView[0] > 0 && item.trackView[1] < item.track.length - 1,
    );
    assert.deepEqual(item.open, { layerId: 'satellites', id: '25544' });
    assert.deepEqual(item.at, { lat: 40.7, lon: -74 });
    assert.match(item.pass.riseDir, /^[NESW]{1,3}$/);
    assert.match(item.pass.setDir, /^[NESW]{1,3}$/);
    assert.ok(Number.isFinite(item.pass.maxDeg));
    assert.equal(typeof item.pass.visible, 'boolean');
    assert.equal(typeof item.pass.everDark, 'boolean');
    for (const key of [
      'visibleFrom',
      'visibleTo',
      'visibleFromDir',
      'visibleToDir',
      'visibleMaxDeg',
    ])
      assert.ok(key in item.pass, key);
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

test('Setup’s satellite box starts empty with no hint: nothing typed searches the ticked categories, the ISS when named', async () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const box = def.controls.find((control) => control.param === 'satellite');
  assert.equal(box.default, '');
  assert.equal(box.placeholder, undefined);
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const bare = def.toArgs({ category: ['imaging'], satellite: '' }, scope);
  assert.equal(bare.category, 'imaging');
  assert.equal(bare.satellite, undefined);
  const runs = setup();
  const named = await runs.done(
    runs.start({
      workflowId: 'satellite_pass',
      params: { category: [], satellite: 'ISS' },
      scope,
    }).runId,
  );
  assert.equal(named.status, 'succeeded', JSON.stringify(named.error));
  assert.equal(named.evidence[0].label, 'ISS (ZARYA)');
  // A category picked with the box left empty is that category.
  const picked = def.toArgs({ category: 'nav', satellite: '' }, scope);
  assert.equal(picked.category, 'nav');
  assert.equal(picked.satellite, undefined);
});

test('a satellite name past what the search takes is refused in plain words', async () => {
  const runs = setup();
  for (const workflowId of ['satellite_pass', 'satellite_passes']) {
    const done = await runs.done(
      runs.start({
        workflowId,
        params: { category: [], satellite: 'x'.repeat(81) },
        scope: { kind: 'aoi', geometry: 'point', positions: [austin] },
      }).runId,
    );
    assert.equal(done.status, 'failed');
    assert.equal(
      done.error.message,
      'That satellite name is too long: use 80 characters or fewer.',
    );
  }
});

test('one satellite is worded as one', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const side = { total: 1, rows: [], coverage: { swath: 1 } };
  const words = (data) =>
    runText(def.collect({ data }, { params: {}, scope: null }).summary);
  assert.match(words({ upcoming: side }), /1 satellite has the place/);
  assert.match(words({ upcoming: side, show: 'all' }), /^1 satellite passes/);
});

test('a typed ISS is the ISS whatever is ticked; another name with the starting or every tick searches every satellite', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const args = (category, satellite) =>
    def.toArgs({ category, satellite }, scope);
  // The ISS typed searches the ISS among the stations, never another category.
  for (const category of [
    ['imaging'],
    ['starlink'],
    ['imaging', 'probes'],
    'imaging',
    [],
  ]) {
    const sent = args(category, ' iss ');
    assert.equal(sent.satellite, 'ISS', JSON.stringify(category));
    assert.equal(sent.category, 'stations', JSON.stringify(category));
    assert.equal(sent.categories, undefined, JSON.stringify(category));
  }
  const every = def.controls
    .find((each) => each.param === 'category')
    .options.map((option) => option.value);
  // Setup's starting tick (Imaging), nothing or everything: the name alone.
  for (const category of [['imaging'], 'imaging', [], every]) {
    const sent = args(category, 'Tianhe');
    assert.equal(sent.satellite, 'Tianhe', JSON.stringify(category));
    assert.equal(sent.category, undefined, JSON.stringify(category));
    assert.equal(sent.categories, undefined, JSON.stringify(category));
  }
  // Other ticks narrow the name.
  assert.equal(args(['nav'], 'GPS').category, 'nav');
  assert.deepEqual(args(['nav', 'probes'], 'GPS').categories, [
    'nav',
    'probes',
  ]);
  // Nothing typed still searches the ticks.
  assert.equal(args(['imaging'], '').category, 'imaging');
  // Starlink ticked with the ISS typed is no slow run: the ISS is searched.
  assert.equal(def.warning({ category: ['starlink'], satellite: 'ISS' }), null);
});

test('the ISS phrases start a search for the ISS, typed or spoken', () => {
  const def = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_pass',
  );
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  for (const phrase of ['iss pass', 'next iss pass', ' Next  ISS pass ']) {
    const sent = def.toArgs(defaultParams(def, phrase), scope);
    assert.equal(sent.satellite, 'ISS', phrase);
    assert.equal(sent.category, 'stations', phrase);
  }
  // Another phrase keeps Setup's start.
  assert.equal(
    def.toArgs(defaultParams(def, 'satellite pass'), scope).category,
    'imaging',
  );
  assert.equal(def.toArgs(defaultParams(def), scope).category, 'imaging');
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
  const note = done.fallbacks.at(-1);
  assert.equal(note.tone, 'warning');
  assert.equal(runText(note), 'No pass above 80° in the next 1 hour.');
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
  const note = done.fallbacks.at(-1);
  assert.equal(note.tone, 'warning');
  assert.equal(runText(note), 'No visible pass above 80° in the next 1 hour.');
  assert.equal(runText(done.summary), 'No visible pass in the next 1 hour');
});

test('Satellite overhead pass does not start from a moving item', () => {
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
  assert.ok(next.trackView[0] > 0 && next.trackView[1] < next.track.length - 1);
  assert.equal(
    runText(done.summary),
    '1 satellite passes over in the next 24 h; 1 passed in the last 24 h',
  );
  assert.deepEqual(
    done.mapArtifacts,
    [],
    'the drawing already shows the place',
  );
});

test('satellite passes asks for a category it can list; Starlink and Any are left to Satellite overhead pass, Telecom has none low enough', async () => {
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
      // Every satellite: the list shows them 20 at a time.
      limit: 1000,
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
  assert.equal(
    runText(summary),
    'In the next 24 h 2 satellites have the place in their swath and 1 can point or look at it; 0 could in the last 24 h',
  );
  const of = (name) => evidence.find((item) => item.label === name);
  assert.deepEqual(
    ['SENTINEL-2B', 'ICEYE-X37', 'LANDSAT 9', 'NONAME-1'].map(
      (name) => of(name).detail.text,
    ),
    [
      'In its swath · {km} km from its track · sun {sun}°',
      'In reach · {deg}° off nadir · {km} km from its track',
      'In its swath, in the dark · sun {sun}°',
      'Peak {deg}° · {from} to {to} · {minutes} min',
    ],
  );
  assert.deepEqual(of('SENTINEL-2B').detail.values, {
    km: 85,
    deg: 6,
    sun: 31,
  });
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
    of('SENTINEL-2B').time,
    base.closest,
    'an imaging pass at its closest',
  );
  assert.equal(of('NONAME-1').time, base.rise, 'one only overhead at its rise');
  assert.ok(
    fallbacks
      .map(runText)
      .includes(
        '3 satellites have no sensor data and are left out; Show all lists them.',
      ),
  );
});

test('satellite passes orders its rows by the time each shows: coming soonest first, recent newest first', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const at = (hhmm) => `2024-01-01T${hhmm}:00.000Z`;
  const row = (satellite, rise, closest, set, coverage = 'reach') => ({
    satellite,
    coverage,
    norad: 1,
    rise: at(rise),
    closest: at(closest),
    peak: at(closest),
    set: at(set),
    duration_s: 600,
    max_elevation_deg: 40,
    rise_direction: 'N',
    set_direction: 'S',
    closest_km: 300,
    off_nadir_deg: 20,
    sun_elevation_deg: 30,
    track: [],
  });
  // As the tool gives them: coming by rise, recent by set.
  const { evidence } = def.collect(
    {
      data: {
        show: 'all',
        upcoming: {
          total: 3,
          rows: [
            row('A', '10:00', '10:06', '10:12'),
            row('B', '10:01', '10:03', '10:05'),
            row('C', '10:02', '10:07', '10:12', 'overhead'),
          ],
        },
        recent: {
          total: 2,
          rows: [
            row('D', '08:50', '09:02', '09:10'),
            row('E', '09:00', '09:05', '09:08'),
          ],
        },
      },
    },
    { params: {}, scope: null },
  );
  assert.deepEqual(
    evidence.map((item) => [item.label, item.time.slice(11, 16)]),
    [
      // One only overhead at its rise.
      ['C', '10:02'],
      ['B', '10:03'],
      ['A', '10:06'],
      ['E', '09:05'],
      ['D', '09:02'],
    ],
  );
});

test('satellite passes keeps the tool’s order for rows at the same time, with no constellation groups', () => {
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
  ];
  const { evidence, fallbacks } = def.collect(
    {
      data: {
        show: 'all',
        edge_only: 2,
        upcoming: { total: 4, rows },
        recent: { total: 1, rows: [row('ICEYE-X40', 'ICEYE')] },
      },
    },
    { params: {}, scope: null },
  );
  assert.deepEqual(
    evidence.map((item) => [item.section, item.label, item.group ?? null]),
    [
      ['upcoming', 'CSG-3', null],
      ['upcoming', 'ICEYE-X65', null],
      ['upcoming', 'COSMO-SKYMED 1', null],
      ['upcoming', 'NONAME-1', null],
      ['recent', 'ICEYE-X40', null],
    ],
  );
  assert.equal(
    evidence[2].detail.text,
    'Edge of reach · {deg}° off nadir · {km} km from its track',
  );
  // With every pass shown, the edge note has nothing left out to say.
  assert.equal(
    fallbacks.some((note) => /only at the edge/.test(runText(note))),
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
    imaging.fallbacks.some((note) =>
      /^2 satellites reach .* only at the edge/.test(runText(note)),
    ),
  );
});

test('satellite passes lays its run out as a pass list: one row per satellite, with the card’s facts', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const base = {
    norad: 42063,
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:04:00.000Z',
    peak: '2024-01-01T10:04:10.000Z',
    set: '2024-01-01T10:09:00.000Z',
    duration_s: 540,
    max_elevation_deg: 71.6,
    rise_direction: 'NNE',
    set_direction: 'S',
    closest_km: 84.6,
    edge_km: 80,
    off_nadir_deg: 6.2,
    sun_elevation_deg: 31.4,
    track: [
      [29, 49],
      [30.5, 50.5],
      [32, 52],
    ],
  };
  const swath = {
    ...base,
    satellite: 'SENTINEL-2B',
    coverage: 'swath',
    sensor: 'Sentinel-2A/B/C',
    passes: 3,
    field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
  };
  const overhead = {
    ...base,
    satellite: 'NONAME-1',
    norad: 99001,
    coverage: 'overhead',
    sensor: null,
    passes: 1,
    field: null,
  };
  const { layout, evidence, fallbacks } = def.collect(
    {
      data: {
        show: 'all',
        location: { lat: 50.45, lon: 30.52 },
        radius_km: 0,
        upcoming: { total: 2, rows: [swath, overhead] },
        recent: { total: 0, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  assert.equal(layout, 'passList');
  const imaging = evidence.find((item) => item.label === 'SENTINEL-2B');
  const plain = evidence.find((item) => item.label === 'NONAME-1');
  assert.deepEqual(imaging.window, { from: base.rise, to: base.set });
  assert.deepEqual(imaging.pass, {
    peak: base.peak,
    set: base.set,
    maxDeg: 71.6,
    riseDir: 'NNE',
    setDir: 'S',
    passes: 3,
    imaging: {
      coverage: 'swath',
      closest: base.closest,
      // The place's near edge, as its row says.
      km: 80,
      offNadir: 6.2,
      sun: 31.4,
      daylight: true,
      sensor: 'Sentinel-2A/B/C',
      field: swath.field,
    },
  });
  assert.deepEqual(imaging.at, { lat: 50.45, lon: 30.52 });
  // Without sensor data, only how high it rises.
  assert.equal(plain.pass.imaging, undefined);
  assert.equal(plain.pass.passes, 1);
  assert.equal(
    fallbacks.some((note) => /the first \{shown\}/.test(note.text)),
    false,
  );
});

test('an imaging pass carries its constellation, operator and sensor type for Group by; one without sensor data carries none', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const base = {
    norad: 42063,
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:04:00.000Z',
    peak: '2024-01-01T10:04:10.000Z',
    set: '2024-01-01T10:09:00.000Z',
    duration_s: 540,
    max_elevation_deg: 71.6,
    rise_direction: 'NNE',
    set_direction: 'S',
    closest_km: 84.6,
    sun_elevation_deg: 31.4,
    track: [],
    passes: 1,
  };
  const { evidence } = def.collect(
    {
      data: {
        show: 'all',
        location: { lat: 50.45, lon: 30.52 },
        radius_km: 0,
        upcoming: {
          total: 2,
          rows: [
            {
              ...base,
              satellite: 'SENTINEL-2B',
              coverage: 'swath',
              sensor: 'Sentinel-2A/B/C',
              constellation: 'Sentinel-2',
              operator: 'ESA / EU Copernicus',
              sensor_type: 'multispectral',
              field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
            },
            {
              ...base,
              satellite: 'NONAME-1',
              norad: 99001,
              coverage: 'overhead',
              sensor: null,
              constellation: null,
              field: null,
            },
          ],
        },
        recent: { total: 0, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  assert.deepEqual(
    evidence.find((item) => item.label === 'SENTINEL-2B').groups,
    {
      constellation: 'Sentinel-2',
      operator: 'ESA / EU Copernicus',
      type: 'multispectral',
    },
  );
  assert.deepEqual(evidence.find((item) => item.label === 'NONAME-1').groups, {
    constellation: null,
    operator: null,
    type: null,
  });
});

test('a drawn area’s card says how far the track passes its near edge, as its row does', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const row = {
    satellite: 'SENTINEL-2B',
    norad: 42063,
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:04:00.000Z',
    peak: '2024-01-01T10:04:10.000Z',
    set: '2024-01-01T10:09:00.000Z',
    duration_s: 540,
    max_elevation_deg: 71.6,
    rise_direction: 'NNE',
    set_direction: 'S',
    // 200 km from the area's centre, 100 km from its edge: in the swath.
    closest_km: 200,
    edge_km: 100,
    off_nadir_deg: 12,
    sun_elevation_deg: 31,
    coverage: 'swath',
    sensor: 'Sentinel-2A/B/C',
    passes: 1,
    field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
    track: [
      [29, 49],
      [32, 52],
    ],
  };
  const { evidence } = def.collect(
    {
      data: {
        show: 'imaging',
        location: { lat: 50.45, lon: 30.52 },
        radius_km: 100,
        upcoming: { total: 1, rows: [row] },
        recent: { total: 0, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  const [item] = evidence;
  assert.equal(item.detail.values.km, 100);
  assert.equal(item.pass.imaging.km, 100);
});

test('satellites without sensor data, listed by how high they rise instead: the note says so above the results', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const { fallbacks } = def.collect(
    {
      data: {
        show: 'all',
        no_sensor_data: true,
        location: { lat: 50.45, lon: 30.52 },
        radius_km: 0,
        upcoming: { total: 0, rows: [] },
        recent: { total: 0, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  const note = fallbacks.find((item) =>
    /None of these satellites has sensor data/.test(item.text ?? item),
  );
  assert.ok(note, 'the note is there');
  // It changes the answer, so the run shows it on top, not in its Steps row.
  assert.equal(note.tone, 'warning');
});

test('satellite passes no longer notes a cut list: Show more says how many there are', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const { fallbacks } = def.collect(
    {
      data: {
        show: 'imaging',
        upcoming: { total: 92, rows: [] },
        recent: { total: 97, rows: [] },
      },
    },
    { params: {}, scope: null },
  );
  assert.equal(
    fallbacks.some((note) => /\{shown\} of \{total\}/.test(note.text)),
    false,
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

test('a note that changes the answer is a warning; one that explains it is not', () => {
  const tones = (notes) =>
    notes.map((note) => [runText(note), note.tone ?? null]);
  const cams = byId('live_cameras').collect({ data: { rows: [] } });
  assert.deepEqual(tones(cams.fallbacks), [
    [
      'The camera catalog has no cameras here. It covers selected regions only.',
      'warning',
    ],
  ]);
  const scope = {
    kind: 'scene',
    bounds: { west: 4, south: 51, east: 5, north: 52 },
  };
  const pass = byId('satellite_pass').collect(
    { data: { stale: true, searched: 1, pass: null } },
    { params: { minElevationDeg: 10, hours: 24 }, scope },
  );
  assert.deepEqual(tones(pass.fallbacks), [
    ['Orbits come from an older copy of the satellite catalog.', 'warning'],
    ['No pass above 10° in the next 24 hours.', 'warning'],
  ]);
  const passes = byId('satellite_passes').collect(
    {
      data: {
        stale: true,
        upcoming: { total: 0, rows: [] },
        recent: { total: 0, rows: [] },
        without_sensor_data: 3,
      },
    },
    { params: {}, scope },
  );
  assert.deepEqual(tones(passes.fallbacks), [
    ['Orbits come from an older copy of the satellite catalog.', 'warning'],
    [
      '3 satellites have no sensor data and are left out; Show all lists them.',
      null,
    ],
  ]);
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

test('one satellite with a capped list says its first passes and until when, not the whole window', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_pass',
  );
  const last = '2026-12-10T20:00:00.000Z';
  const { summary } = def.collect(
    {
      data: {
        searched: 1,
        capped: true,
        window: {
          from: '2026-12-09T09:00:00.000Z',
          to: '2026-12-12T09:00:00.000Z',
        },
        passes: [noaa21Pass('2026-12-09T10:00:00.000Z'), noaa21Pass(last)],
      },
    },
    { params: { hours: 72 }, scope: null },
  );
  assert.equal(
    summary,
    `NOAA 21 (JPSS-2) · first 2 passes, until ${formatRunTime(last)}`,
  );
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

test('satellite passes judge a drawn line or area by its outline, a pin or a plain item by its point', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const line = {
    kind: 'aoi',
    geometry: 'line',
    drawn: true,
    positions: [
      { lat: 40, lon: -75 },
      { lat: 40.5, lon: -74 },
      { lat: 41, lon: -73 },
    ],
  };
  const args = def.toArgs({}, line);
  assert.equal(args.area.length, 2, 'a straight line folds to its ends');
  assert.deepEqual(
    [...args.area].sort((a, b) => a[0] - b[0]),
    [
      [-75, 40],
      [-73, 41],
    ],
  );
  assert.ok(args.radius_km > 100, 'the search still reaches its ends');
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 40.7, lon: -74 }],
  };
  assert.equal('area' in def.toArgs({}, pin), false);
  const item = {
    kind: 'entity',
    layer: 'ships',
    id: '9',
    position: { lat: 40.7, lon: -74 },
  };
  assert.equal('area' in def.toArgs({}, item), false);
});

test('a radar row gives the incidence where it would look and the side of its track', () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  // Northbound along 30° E past a place 1.35° east of the track.
  const track = Array.from({ length: 21 }, (_, index) => [30, 40 + index]);
  const radar = {
    satellite: 'SENTINEL-1A',
    norad: 39634,
    coverage: 'swath',
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:00:20.000Z',
    peak: '2024-01-01T10:00:20.000Z',
    set: '2024-01-01T10:00:40.000Z',
    closest_km: 115,
    edge_km: 341,
    off_nadir_deg: 25.9,
    incidence_deg: 29.1,
    aim_side: 'right',
    field: { inner_km: 341, outer_km: 617, side: 'right' },
    sun_elevation_deg: -20,
    track,
  };
  const reach = {
    ...radar,
    satellite: 'ICEYE-X2',
    norad: 43800,
    coverage: 'reach',
    aim_side: 'left',
    field: { inner_km: 120, outer_km: 450, side: 'left' },
  };
  const evidence = def.collect(
    {
      data: {
        show: 'imaging',
        location: { lat: 50, lon: 31.35 },
        radius_km: 0,
        upcoming: {
          total: 2,
          coverage: { swath: 1, reach: 1 },
          rows: [radar, reach],
        },
        recent: { total: 0, coverage: {}, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  ).evidence;
  assert.deepEqual(
    evidence.map((item) => item.detail.text),
    [
      'In its swath · {inc}° incidence · {km} km right of its track',
      'In reach · {inc}° incidence, {deg}° off nadir · {km} km left of its track',
    ],
  );
  assert.deepEqual(evidence[0].detail.values, {
    km: 341,
    deg: 26,
    sun: -20,
    inc: 29,
  });
});

test("an imaging pass's card gives how far its track passes the place, not where a radar looks", () => {
  const [def] = CORE_WORKFLOWS.filter(
    (item) => item.workflowId === 'satellite_passes',
  );
  const row = {
    satellite: 'CSG-1',
    norad: 44873,
    coverage: 'reach',
    rise: '2024-01-01T10:00:00.000Z',
    closest: '2024-01-01T10:00:20.000Z',
    peak: '2024-01-01T10:00:20.000Z',
    set: '2024-01-01T10:00:40.000Z',
    closest_km: 12,
    track_km: 0,
    edge_km: 204,
    off_nadir_deg: 22,
    incidence_deg: 25,
    aim_side: 'left',
    field: { kind: 'reach', inner_km: 204, outer_km: 636, side: 'left' },
    sun_elevation_deg: 20,
    track: [],
  };
  const [item] = def.collect(
    {
      data: {
        show: 'imaging',
        location: { lat: 50, lon: 30 },
        upcoming: { total: 1, coverage: { reach: 1 }, rows: [row] },
        recent: { total: 0, coverage: {}, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  ).evidence;
  assert.equal(item.pass.imaging.km, 0, 'the track crosses the place');
  // The row's own text is about where it looks.
  assert.equal(item.detail.values.km, 204);
});

test('live cameras round a buffered pin search the disc, not its box', async () => {
  const { bufferedScope } = await import('./buffer.js');
  const def = CORE_WORKFLOWS.find((item) => item.workflowId === 'live_cameras');
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 30.2685, lon: -97.7425 }],
    outline: { type: 'Point', coordinates: [-97.7425, 30.2685] },
  };
  const scope = await bufferedScope(pin, 1.5);
  assert.deepEqual(
    def.toArgs({ radiusKm: 10, limit: 25, buffer_km: 1.5 }, scope),
    {
      area: { lat: 30.2685, lon: -97.7425, radius_km: 1.5 },
      limit: 25,
    },
  );
});

test('Satellite overhead pass says it lists every pass in the window, not only the next', () => {
  assert.match(satellitePassWorkflow.summary, /every pass/i);
  assert.doesNotMatch(satellitePassWorkflow.summary, /next rises/);
});

test('Category ticks any number of categories, Imaging at first; nothing or everything ticked searches every category', () => {
  const scope = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 1, lon: 2 }],
  };
  const pass = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_pass',
  );
  const list = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_passes',
  );
  for (const def of [pass, list]) {
    const control = def.controls.find((each) => each.param === 'category');
    assert.equal(control.kind, 'picks', def.workflowId);
    assert.deepEqual(control.default, ['imaging'], def.workflowId);
    assert.equal(
      control.options.some((option) => option.value === 'any'),
      false,
    );
  }
  // Satellite overhead pass: one goes as category, several as categories,
  // nothing or everything ticked as any category (Setup's grey ISS).
  const passArgs = (category, satellite = '') =>
    pass.toArgs({ category, satellite }, scope);
  assert.equal(passArgs(['imaging']).category, 'imaging');
  assert.deepEqual(passArgs(['probes', 'imaging']).categories, [
    'imaging',
    'probes',
  ]);
  assert.equal(passArgs(['probes', 'imaging']).category, undefined);
  const every = pass.controls
    .find((each) => each.param === 'category')
    .options.map((option) => option.value);
  for (const any of [[], every]) {
    const args = passArgs(any);
    assert.deepEqual(args.categories, every, JSON.stringify(any));
    assert.equal(args.satellite, undefined);
  }
  // The ISS typed is the ISS, searched among the stations.
  assert.equal(passArgs(['imaging', 'probes'], 'ISS').category, 'stations');
  assert.equal(passArgs(['stations', 'probes'], 'ISS').satellite, 'ISS');
  // A run saved before, or a host's own start, still gives one category.
  assert.equal(passArgs('nav').category, 'nav');
  assert.deepEqual(passArgs('any').categories, every);
  // Imaging passes: nothing ticked searches all four of its categories.
  const listArgs = (category) => list.toArgs({ category }, scope);
  assert.equal(listArgs(['probes']).category, 'probes');
  assert.deepEqual(listArgs(['classified', 'imaging']).categories, [
    'imaging',
    'classified',
  ]);
  assert.deepEqual(listArgs([]).categories, [
    'stations',
    'imaging',
    'probes',
    'classified',
  ]);
  assert.equal(
    listArgs('starlink').category,
    'imaging',
    'one it cannot list is imaging, as before',
  );
});

test('Satellite overhead pass warns before a run with Starlink or every category, and only with no name typed', () => {
  const pass = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_pass',
  );
  const warn = (category, satellite = '') =>
    pass.warning({ category, satellite });
  assert.equal(warn(['imaging']), null);
  assert.equal(warn(['imaging', 'classified']), null);
  assert.match(warn(['starlink']).title, /thousands of satellites/);
  assert.match(warn(['starlink']).detail, /Starlink/);
  assert.match(
    warn([]).title,
    /thousands of satellites/,
    'nothing ticked is every category',
  );
  assert.match(warn([]).detail, /every tracked satellite/);
  const every = pass.controls
    .find((each) => each.param === 'category')
    .options.map((option) => option.value);
  assert.match(warn(every).title, /thousands of satellites/);
  // Telecom's satellites are all too high to rise and set, so they add none.
  assert.equal(warn(['imaging', 'telecom']), null);
  assert.equal(warn(['imaging', 'telecom', 'classified', 'nav']), null);
  assert.equal(
    warn(['starlink'], 'STARLINK-1007'),
    null,
    'a name searches only what it means',
  );
  for (const detail of [warn([]).detail, warn(['starlink']).detail])
    assert.match(detail, /this run can take a minute or more/);
  const list = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_passes',
  );
  assert.equal(
    list.warning,
    undefined,
    'its four categories stay under a thousand',
  );
});

test('Satellite overhead pass with every category or none ticked searches all of them, the ISS only when named', () => {
  const pass = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_pass',
  );
  const scope = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 1, lon: 2 }],
  };
  const every = pass.controls
    .find((each) => each.param === 'category')
    .options.map((option) => option.value);
  for (const any of [[], every, 'any']) {
    const args = pass.toArgs({ category: any, satellite: '' }, scope);
    assert.deepEqual(args.categories, every, JSON.stringify(any));
    assert.equal(args.satellite, undefined);
  }
  assert.equal(
    pass.toArgs({ category: [], satellite: 'ISS' }, scope).satellite,
    'ISS',
  );
  const name = pass.controls.find((each) => each.param === 'satellite');
  assert.equal(
    name.placeholder,
    undefined,
    'no grey ISS: an empty name is the ticked categories',
  );
});

test('Imaging passes: Show all is one tick, off at first, and a run saved with Every pass overhead keeps it', () => {
  const list = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_passes',
  );
  const tick = list.controls.find((control) => control.param === 'showAll');
  assert.equal(tick?.kind, 'toggle');
  assert.equal(tick.label, 'Show all');
  assert.equal(tick.default, false);
  assert.equal(
    list.controls.some((control) => control.param === 'show'),
    false,
    'no Show dropdown',
  );
  assert.deepEqual(
    list.controls.find((control) => control.param === 'minElevationDeg').when,
    { param: 'showAll', value: true },
  );
  const scope = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 50, lon: 30 },
      { lat: 50, lon: 31 },
      { lat: 51, lon: 31 },
    ],
  };
  const show = (params) => list.toArgs(params, scope).show;
  assert.equal(show({}), 'imaging');
  assert.equal(show({ showAll: false }), 'imaging');
  assert.equal(show({ showAll: true }), 'all');
  assert.equal(show({ show: 'all' }), 'all', 'a run saved before the tick');
  assert.equal(
    show({ show: 'all', showAll: false }),
    'imaging',
    'the tick, once set, wins',
  );
  for (const note of [
    '3 satellites have no sensor data and are left out; Show all lists them.',
    '2 satellites reach the place only at the edge, past the angles their operators usually use; Show all lists them.',
  ])
    assert.ok(
      list
        .collect(
          {
            data: {
              show: 'imaging',
              without_sensor_data: 3,
              edge_only: 2,
              upcoming: { total: 0, rows: [] },
              recent: { total: 0, rows: [] },
            },
          },
          { params: {}, scope },
        )
        .fallbacks.map(runText)
        .includes(note),
      note,
    );
});

// Starlink element sets: the ISS's, renamed and renumbered, so they rise and set.
function starlinkSet(count) {
  const [, line1, line2] = `ISS (ZARYA)
1 25544U 98067A   26346.50000000  .00016717  00000-0  10270-3 0  9005
2 25544  51.6400 208.9163 0006317  69.9862  25.2906 15.49815361 12345`.split(
    '\n',
  );
  let text = '';
  for (let i = 0; i < count; i++) {
    const id = String(44000 + i).padStart(5, '0');
    text += `STARLINK-${1000 + i}\n1 ${id}${line1.slice(7)}\n2 ${id}${line2.slice(7)}\n`;
  }
  return text;
}

test('Satellite overhead pass: the slow-run card counts the satellites the run will check', async () => {
  const pass = CORE_WORKFLOWS.find(
    (item) => item.workflowId === 'satellite_pass',
  );
  const satellites = {
    groups: [],
    async readGroup(group) {
      this.groups.push(group);
      return {
        ok: true,
        status: 200,
        text: group === 'starlink' ? starlinkSet(1234) : '',
      };
    },
  };
  const warning = pass.warning({ category: ['starlink'], satellite: '' });
  assert.match(
    warning.title,
    /thousands of satellites/,
    'at once, before the count',
  );
  assert.equal(typeof warning.exact, 'function');
  const exact = await warning.exact(undefined, { satellites });
  assert.equal(exact.title, 'This run checks 1,234 satellites');
  assert.deepEqual(satellites.groups, ['starlink']);
  // An unreadable catalog keeps the card as it was.
  const failing = {
    async readGroup() {
      return { ok: false, status: 502, text: '' };
    },
  };
  assert.equal(await warning.exact(undefined, { satellites: failing }), null);
  // Starlink unreadable while another category answers: the run would skip
  // Starlink, so a count would sit under "Starlink alone holds thousands".
  const partly = {
    async readGroup(group) {
      return group === 'starlink'
        ? { ok: false, status: 502, text: '' }
        : {
            ok: true,
            status: 200,
            text: starlinkSet(3)
              .replaceAll('STARLINK', 'SENTINEL-2')
              .replace(/^([12]) 44/gm, '$1 55'),
          };
    },
  };
  const both = pass.warning({
    category: ['starlink', 'imaging'],
    satellite: '',
  });
  const whole = {
    async readGroup(group) {
      return group === 'starlink'
        ? { ok: true, status: 200, text: starlinkSet(1234) }
        : partly.readGroup(group);
    },
  };
  assert.equal(
    (await both.exact(undefined, { satellites: whole })).title,
    'This run checks 1,237 satellites',
    'the imaging stub counts when Starlink reads too',
  );
  assert.equal(await both.exact(undefined, { satellites: partly }), null);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(
    await warning.exact(aborted.signal, { satellites }),
    null,
    'a closed card counts nothing',
  );
});

test('pass summaries and notes word each count with its own plural, in the language shown', async (t) => {
  t.after(() => setLocale('en'));
  const next = (searched, hours) =>
    runText(
      byId('satellite_pass').collect(
        {
          data: { searched, passes: [noaa21Pass('2026-12-10T08:00:00.000Z')] },
        },
        { params: { hours }, scope: null },
      ).summary,
    );
  assert.equal(next(1, 1), 'NOAA 21 (JPSS-2) · 1 pass in the next 1 hour');
  assert.equal(next(2, 1), '1 pass of 2 satellites in the next 1 hour');
  // Collected once, in English; shown in each language.
  const passes = (show) =>
    byId('satellite_passes').collect(
      {
        data: {
          show,
          without_sensor_data: 21,
          edge_only: 3,
          upcoming: { total: 21, coverage: { swath: 2, reach: 1 }, rows: [] },
          recent: { total: 5, rows: [] },
        },
      },
      { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
    );
  const imaging = passes('imaging');
  const all = passes('all');
  const shown = () => [
    runText(imaging.summary),
    ...imaging.fallbacks.map(runText),
    runText(all.summary),
  ];
  assert.deepEqual(shown(), [
    'In the next 24 h 2 satellites have the place in their swath and 1 can point or look at it; 5 could in the last 24 h',
    '21 satellites have no sensor data and are left out; Show all lists them.',
    '3 satellites reach the place only at the edge, past the angles their operators usually use; Show all lists them.',
    '21 satellites pass over in the next 24 h; 5 passed in the last 24 h',
  ]);
  await setLocale('ru');
  assert.deepEqual(shown(), [
    'В ближайшие 24 ч место попадёт в полосу съёмки 2 спутников и 1 сможет навестись на него; 5 могли за последние 24 ч',
    '21 спутник без данных о датчике исключён; включите «Показать все» для полного списка.',
    '3 спутника достают до места только на краю, за пределами углов, обычных для их операторов; включите «Показать все», чтобы увидеть их.',
    '21 спутник пролетит над местом в ближайшие 24 ч; 5 пролетели за последние 24 ч',
  ]);
  await setLocale('uk');
  assert.deepEqual(shown(), [
    'У найближчі 24 год місце буде в смузі знімання 2 супутників, і 1 зможе навестися на нього або оглянути його; за останні 24 год це могли 5',
    'Пропущено 21 супутник без даних про датчик; повний список покаже «Показати всі».',
    '3 супутники дістають до місця лише на краю, поза кутами, які зазвичай використовують їхні оператори; їх покаже «Показати всі».',
    '21 супутник пролетить над місцем у найближчі 24 год; 5 пролетіли за останні 24 год',
  ]);
  await setLocale('ar');
  const [arabic] = shown();
  assert.match(arabic, /قمرين/); // two
  assert.match(arabic, /قمر واحد/); // one
  assert.match(arabic, /أقمار/); // few
});
