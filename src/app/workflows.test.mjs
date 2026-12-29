import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useRunsStore } from '../ui/stores/runs.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { composeCatalog, defineTool } from '../tools/catalog.js';
import {
  annotationOverlay,
  drawnScope,
  drawnScopeOf,
  imageryPlace,
  installWorkflows,
  runFrame,
  runScopes,
  viewOf,
} from './workflows.js';

function fakeBoard({ duplicateOf = null } = {}) {
  const marks = new Map();
  const removed = [];
  let next = 0;
  return {
    marks,
    removed,
    calls: [],
    async annotate(specs, options) {
      this.calls.push({ specs, options });
      return {
        ok: true,
        results: specs.map((spec) => {
          if (duplicateOf)
            return { ok: true, id: duplicateOf, duplicate: true };
          const id = `m${(next += 1)}`;
          marks.set(id, spec);
          return { ok: true, id };
        }),
      };
    },
    remove(id) {
      removed.push(id);
      return marks.delete(id);
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a marker becomes a lasting workflow-owned pin that does not fly the camera, and removing it removes that pin', async () => {
  const board = fakeBoard();
  const remove = annotationOverlay(board)({
    kind: 'marker',
    position: { lat: 30.27, lon: -97.74 },
    label: 'Cam 4',
  });
  await settle();
  assert.deepEqual(board.calls[0].specs[0], {
    type: 'pin',
    manual: true,
    latitude: 30.27,
    longitude: -97.74,
    label: 'Cam 4',
    color: 'cyan',
  });
  assert.equal(board.calls[0].options.persist, true);
  assert.equal(board.calls[0].options.flyTo, false);
  assert.equal(board.calls[0].options.owner, 'workflow');
  remove();
  await settle();
  assert.deepEqual(board.removed, ['m1']);
});

test('an outline becomes a drawn-style area ring in lon, lat order', async () => {
  const board = fakeBoard();
  annotationOverlay(board)({
    kind: 'outline',
    positions: [
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
      { lat: 5, lon: 6 },
    ],
  });
  await settle();
  assert.deepEqual(board.calls[0].specs[0].ring, [
    [2, 1],
    [4, 3],
    [6, 5],
  ]);
});

test('a pass path across the antimeridian is drawn whole, its longitudes wrapped', async () => {
  const board = fakeBoard();
  annotationOverlay(board)({
    kind: 'track',
    // satellitePasses keeps a track's longitudes continuous: past 180.
    positions: [
      { lat: -20, lon: 178.6 },
      { lat: -18, lon: 180.2 },
      { lat: -16, lon: 181.0 },
      { lat: -14, lon: 190.5 },
    ],
  });
  await settle();
  const tenths = (x) => Math.round(x * 10) / 10;
  assert.deepEqual(
    board.calls[0].specs[0].path.map((p) => p.map(tenths)),
    [
      [178.6, -20],
      [-179.8, -18],
      [-179, -16],
      [-169.5, -14],
    ],
  );
});

test('a host’s marks for a path are drawn over it and go with it', async () => {
  const board = fakeBoard();
  const seen = [];
  const remove = annotationOverlay(board, {
    pathMarks: (artifact) => {
      seen.push(artifact.label);
      return [
        {
          type: 'route',
          manual: true,
          path: [
            [0, 0],
            [0, 1],
          ],
          label: '',
          color: 'cyan',
          dashed: true,
        },
      ];
    },
  })({
    kind: 'track',
    label: 'METOP-B',
    positions: [
      { lat: -1, lon: 0 },
      { lat: 2, lon: 0 },
    ],
  });
  await settle();
  assert.deepEqual(seen, ['METOP-B']);
  const { specs } = board.calls[0];
  assert.deepEqual(
    specs.map((spec) => [spec.type, spec.color, spec.dashed === true]),
    [
      ['route', 'amber', false],
      ['route', 'cyan', true],
    ],
  );
  remove();
  await settle();
  assert.equal(board.marks.size, 0, 'path and marks removed together');
  // Marks are for paths only, and a failing host leaves the path drawn.
  annotationOverlay(board, { pathMarks: () => [{ type: 'pin' }] })({
    kind: 'marker',
    position: { lat: 1, lon: 1 },
  });
  annotationOverlay(board, {
    pathMarks: () => {
      throw new Error('host');
    },
  })({
    kind: 'track',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 1 },
    ],
  });
  await settle();
  assert.deepEqual(
    board.calls.slice(1).map((call) => call.specs.map((spec) => spec.type)),
    [['pin'], ['route']],
  );
});

test('a pass’s band is drawn as amber areas under its path, and goes with it', async () => {
  const board = fakeBoard();
  const ring = [
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
    { lat: 1, lon: 2 },
    { lat: 0, lon: 2 },
    { lat: 0, lon: 1 },
  ];
  const remove = annotationOverlay(board)({
    kind: 'track',
    label: 'ICEYE-X2',
    positions: [
      { lat: -1, lon: 0 },
      { lat: 2, lon: 0 },
    ],
    band: [ring, ring.slice(0, 2)],
  });
  await settle();
  const { specs } = board.calls[0];
  assert.deepEqual(
    specs.map((spec) => [spec.type, spec.color]),
    [
      ['area', 'amber'],
      ['route', 'amber'],
    ],
    'one band (a two-point ring is no area), then the path over it',
  );
  assert.deepEqual(specs[0].ring[1], [1, 1], 'lon, lat');
  assert.equal(specs[0].label, '');
  assert.equal(specs[0].measure, false, 'no size on a band');
  remove();
  await settle();
  assert.equal(board.marks.size, 0, 'band and path removed together');
});

test("a pin the board matched to someone else's mark is not removed with the run", async () => {
  const board = fakeBoard({ duplicateOf: 'users-pin' });
  const remove = annotationOverlay(board)({
    kind: 'marker',
    position: { lat: 0, lon: 0 },
    label: 'Here',
  });
  await settle();
  remove();
  await settle();
  assert.deepEqual(board.removed, []);
});

test('removing before the board answers aborts the drawing; an unknown kind draws nothing', async () => {
  const board = fakeBoard();
  const apply = annotationOverlay(board);
  assert.equal(apply({ kind: 'heatmap' }), null);
  const remove = apply({ kind: 'marker', position: { lat: 0, lon: 0 } });
  remove();
  assert.equal(board.calls[0].options.signal.aborted, true);
});

const area = (extra = {}) => ({
  id: 'a1',
  type: 'area',
  manual: true,
  ring: [
    [20, 10],
    [20, 12],
    [24, 12],
  ],
  ...extra,
});

test('the newest shown hand-drawn shape is the drawn scope, by its name or its kind', () => {
  const line = {
    id: 'l1',
    type: 'route',
    manual: true,
    path: [
      [0, 0],
      [1, 1],
    ],
    name: 'Fence',
  };
  assert.deepEqual(drawnScope([area(), line]), {
    kind: 'aoi',
    geometry: 'line',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 1 },
    ],
    outline: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    name: 'Fence',
    drawn: true,
    markId: 'l1',
    areaId: 'drawn:l1',
  });
  const scope = drawnScope([
    area({ name: 'Depot' }),
    { ...line, hidden: true },
  ]);
  assert.equal(scope.geometry, 'polygon');
  assert.equal(scope.name, 'Depot');
  assert.equal(scope.drawn, true, 'so a run draws no second pin on it');
  assert.deepEqual(scope.positions, [
    { lat: 10, lon: 20 },
    { lat: 12, lon: 20 },
    { lat: 12, lon: 24 },
  ]);
  assert.equal(
    drawnScope([area({ manual: false })]),
    null,
    'voice marks are not drawn shapes',
  );
  assert.equal(drawnScope([]), null);
});

test('scopes: the selected item with a position, then the drawn shape, then the view', () => {
  const scopes = runScopes({
    card: {
      title: 'Congress at 6th',
      identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
    },
    view: { rect: { west: -98, south: 30, east: -97, north: 31 } },
    marks: [area({ name: 'Depot' })],
  });
  assert.deepEqual(
    scopes.map((s) => [s.key, s.label]),
    [
      ['selected', 'Selected: Congress at 6th'],
      ['drawn', 'Drawn: Depot'],
      ['view', 'This view'],
    ],
  );
  assert.deepEqual(scopes[0].scope, {
    kind: 'entity',
    layer: 'cctv',
    id: 'austin-1',
    position: { lat: 30.27, lon: -97.74 },
    name: 'Congress at 6th',
  });
  assert.equal(scopes[2].scope.kind, 'scene');
  assert.deepEqual(
    runScopes({
      card: { title: 'A story', identity: { layerId: 'news', id: 'n1' } },
    }),
    [],
    'an item with no position, no shape and no view: nowhere to run',
  );
});

test('every shown drawn shape is a place to run on, newest first, with its size', () => {
  const view = { rect: { west: 0, south: 0, east: 2, north: 2 } };
  const older = area({
    id: 'a1',
    name: 'Yard',
    areaM2: 268000,
    perimeterM: 2100,
  });
  const newer = area({
    id: 'a2',
    name: 'Depot',
    areaM2: 5000,
    perimeterM: 290,
  });
  const hidden = area({ id: 'a3', name: 'Gone', hidden: true });
  const drawn = runScopes({ marks: [older, newer, hidden], view }).filter(
    (option) => option.markId,
  );
  assert.deepEqual(
    drawn.map(({ key, label, markId }) => ({ key, label, markId })),
    [
      { key: 'drawn', label: 'Drawn: Depot', markId: 'a2' },
      { key: 'drawn:a1', label: 'Drawn: Yard', markId: 'a1' },
    ],
    'the newest keeps the plain key; a hidden shape is no place',
  );
  assert.match(drawn[0].detail, /^5.?000.m² · perimeter 290.m$/u);
  assert.match(drawn[1].detail, /^26.8.ha · perimeter 2.1.km$/u);
});

test('a drawn shape whose card is open is first, as the shape, not its centre point', () => {
  const view = { rect: { west: 0, south: 0, east: 2, north: 2 } };
  const older = area({ id: 'a1', name: 'Yard' });
  const newer = area({ id: 'a2', name: 'Depot' });
  const scopes = runScopes({
    // Its card on Inspect (src/ui/placeCard.js drawnPlaceIdentity).
    card: {
      title: 'Yard',
      identity: { layerId: 'place', id: 'drawn:a1', lat: 11, lon: 22 },
    },
    marks: [older, newer],
    view,
  });
  assert.deepEqual(
    scopes.map(({ key, selected = false }) => [key, selected]),
    [
      ['drawn:a1', true],
      ['drawn', false],
      ['view', false],
    ],
    'no "Selected" point; the newest keeps its key',
  );
  assert.equal(scopes[0].scope.geometry, 'polygon');
  assert.equal(scopes[0].label, 'Drawn: Yard');
});

test('a dropped pin is the drawn place, as a point, and the newest drawing wins', () => {
  const pin = {
    id: 'p',
    type: 'pin',
    manual: true,
    anchor: { lat: 50, lon: 30, height: 0 },
    name: 'Spot',
  };
  const view = { rect: { west: 0, south: 0, east: 2, north: 2 } };
  const alone = runScopes({ marks: [pin], view });
  assert.deepEqual(alone[0], {
    key: 'drawn',
    label: 'Drawn: Spot',
    // Where it is, as an area's detail says how big it is.
    detail: '50.0000° N, 30.0000° E',
    markId: 'p',
    scope: {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 50, lon: 30 }],
      outline: { type: 'Point', coordinates: [30, 50] },
      name: 'Spot',
      drawn: true,
      markId: 'p',
      areaId: 'drawn:p',
    },
  });
  assert.equal(drawnScope([area(), pin]).geometry, 'point');
  assert.equal(
    drawnScope([pin, area()]).geometry,
    'polygon',
    'an area drawn after the pin wins',
  );
  assert.equal(
    drawnScope([area(), { ...pin, hidden: true }]).geometry,
    'polygon',
  );
});

test('a moving item is marked moving; a view with no ground in it is no place', () => {
  const [iss] = runScopes({
    card: {
      title: 'ISS (ZARYA)',
      identity: { layerId: 'satellites', id: '25544', lat: -40.1, lon: 150.2 },
    },
  });
  assert.equal(iss.scope.moving, true);
  const [camera] = runScopes({
    card: {
      title: 'Congress at 6th',
      identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
    },
  });
  assert.equal('moving' in camera.scope, false);
  assert.deepEqual(
    runScopes({
      view: {
        rect: { west: -180, south: -90, east: 180, north: 90 },
        groundFootprint: false,
      },
    }),
    [],
  );
});

test('viewOf reads the camera box "south,west|north,east" as a view', () => {
  assert.deepEqual(viewOf('30.1000,-97.9000|30.5000,-97.5000'), {
    rect: { west: -97.9, south: 30.1, east: -97.5, north: 30.5 },
  });
  assert.equal(viewOf(null), null);
  assert.equal(viewOf(''), null);
  assert.equal(viewOf('30,x|31,-97'), null);
});

function installed(t, { currentView = null, annotations = null } = {}) {
  const pinia = createPinia();
  const workflows = installWorkflows({
    pinia,
    annotations,
    catalog: { get: () => null, call: async () => ({}) },
    run: async () => ({}),
    currentView,
  });
  t.after(() => workflows.destroy());
  return {
    workflows,
    cards: useEntityCardStore(pinia),
    store: useRunsStore(pinia),
  };
}

test('"This view" is the camera’s view when the run starts, not an older copy', (t) => {
  let bounds = '30.0000,-98.0000|31.0000,-97.0000';
  const { workflows } = installed(t, { currentView: () => viewOf(bounds) });
  const viewScope = () =>
    workflows.scopes().find((option) => option.key === 'view').scope.bounds;
  assert.deepEqual(viewScope(), { west: -98, south: 30, east: -97, north: 31 });
  bounds = '50.0000,30.0000|51.0000,31.0000';
  assert.deepEqual(viewScope(), { west: 30, south: 50, east: 31, north: 51 });
});

test('a card whose position Context withholds or blurs is no place to run from', (t) => {
  const { workflows, cards } = installed(t);
  const camera = {
    layerId: 'cctv',
    title: 'Congress at 6th',
    lat: 30.27,
    lon: -97.74,
    identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
  };
  const selected = () =>
    workflows.scopes().some((option) => option.key === 'selected');
  cards.card = camera;
  assert.equal(selected(), true);
  cards.card = { ...camera, positionUnconfirmed: true };
  assert.equal(selected(), false, 'withheld');
  cards.card = { ...camera, layerId: 'wildlife-sightings', obscured: true };
  assert.equal(selected(), false, 'blurred to a cell');
  const receiver = {
    layerId: 'local-adsb',
    title: 'N123AB',
    lat: 30.27,
    lon: -97.74,
    identity: { layerId: 'local-adsb', id: 'a1b2c3', lat: 30.27, lon: -97.74 },
  };
  cards.card = receiver;
  assert.equal(cards.locationWithheld, true, 'its source is off');
  assert.equal(selected(), false, 'a private receiver while its source is off');
});

test('the listed places follow the selection and the board', async (t) => {
  const listeners = new Set();
  let marks = [];
  const annotations = {
    list: () => marks,
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const { cards, store } = installed(t, { annotations });
  const keys = () => store.scopeOptions.map((option) => option.key);
  assert.deepEqual(keys(), []);
  cards.card = {
    layerId: 'cctv',
    title: 'Congress at 6th',
    lat: 30.27,
    lon: -97.74,
    identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
  };
  await nextTick();
  assert.deepEqual(keys(), ['selected']);
  marks = [area({ name: 'Depot' })];
  for (const fn of listeners) fn();
  assert.deepEqual(keys(), ['selected', 'drawn']);
});

test('Recent Imagery looks at a drawn shape’s box, the view, or the point a run is on', () => {
  const ring = [
    { lat: 50.44, lon: 30.5 },
    { lat: 50.46, lon: 30.5 },
    { lat: 50.46, lon: 30.53 },
  ];
  assert.deepEqual(
    imageryPlace({ kind: 'aoi', geometry: 'polygon', positions: ring }),
    { bounds: { west: 30.5, south: 50.44, east: 30.53, north: 50.46 } },
  );
  assert.deepEqual(
    imageryPlace({
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 1, lon: 2 }],
    }),
    { lat: 1, lon: 2 },
  );
  assert.deepEqual(
    imageryPlace({ kind: 'entity', position: { lat: 3, lon: 4 } }),
    { lat: 3, lon: 4 },
  );
  assert.deepEqual(
    imageryPlace({
      kind: 'scene',
      bounds: { west: -98, south: 30, east: -97, north: 31 },
    }).bounds,
    { west: -98, south: 30, east: -97, north: 31 },
  );
  assert.equal(imageryPlace({ kind: 'entity' }), null);
  assert.equal(imageryPlace(null), null);
});

test('Recent Imagery looks at a selected site’s whole outline, not a box at its centre', () => {
  const bounds = { west: -120.6, south: 39.7, east: -120.1, north: 40.1 };
  assert.deepEqual(
    imageryPlace({
      kind: 'entity',
      layer: 'wildfires',
      id: 'park',
      position: { lat: 39.9, lon: -120.35 },
      bounds,
    }),
    { bounds },
  );
  // An outline with a missing edge is no box: the point stays.
  assert.deepEqual(
    imageryPlace({
      kind: 'entity',
      position: { lat: 3, lon: 4 },
      bounds: { west: 1, south: 2, east: 5 },
    }),
    { lat: 3, lon: 4 },
  );
});

test('Image on a past pass shows that satellite’s day over the run’s own place', async (t) => {
  const pinia = createPinia();
  const shown = [];
  const passes = defineTool({
    name: 'satellite_passes',
    title: 'Imaging passes',
    description: 'Passes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: async () => ({
      summary: 'Passes.',
      data: {
        show: 'imaging',
        upcoming: { total: 0, rows: [] },
        recent: {
          total: 1,
          rows: [
            {
              satellite: 'SENTINEL-2B',
              norad: 42063,
              coverage: 'swath',
              rise: '2026-12-06T09:00:00Z',
              closest: '2026-12-06T09:04:00Z',
              peak: '2026-12-06T09:04:00Z',
              set: '2026-12-06T09:08:00Z',
              duration_s: 480,
              max_elevation_deg: 80,
              rise_direction: 'N',
              set_direction: 'S',
              closest_km: 10,
              off_nadir_deg: 1,
              sun_elevation_deg: 20,
              track: [],
            },
          ],
        },
      },
    }),
  });
  const workflows = installWorkflows({
    pinia,
    annotations: null,
    catalog: composeCatalog({ tools: [passes] }),
    run: async () => ({}),
    showImagery: async (place, pick) => shown.push({ place, pick }) > 0,
  });
  t.after(() => workflows.destroy());
  const store = useRunsStore(pinia);
  const scope = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 50.44, lon: 30.5 },
      { lat: 50.46, lon: 30.5 },
      { lat: 50.46, lon: 30.53 },
    ],
    drawn: true,
  };
  const { run } = store.start({ workflowId: 'satellite_passes', scope });
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(workflows.runs.get(run.runId).status, 'succeeded');
  assert.equal(await store.showImagery(run.runId, 0), true);
  assert.deepEqual(shown, [
    {
      place: {
        bounds: { west: 30.5, south: 50.44, east: 30.53, north: 50.46 },
      },
      pick: { satellite: 'S2B', day: '2026-12-06' },
    },
  ]);
  assert.equal(
    await store.showImagery(run.runId, 7),
    false,
    'an item without a picture asks nothing',
  );
  assert.equal(shown.length, 1);
});

test('a buffered run frames and images its buffered area', async (t) => {
  const pinia = createPinia();
  const shown = [];
  const passes = defineTool({
    name: 'satellite_passes',
    title: 'Imaging passes',
    description: 'Passes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: async () => ({
      summary: 'Passes.',
      data: {
        show: 'imaging',
        upcoming: { total: 0, rows: [] },
        recent: {
          total: 1,
          rows: [
            {
              satellite: 'SENTINEL-2B',
              norad: 42063,
              coverage: 'swath',
              rise: '2026-12-06T09:00:00Z',
              closest: '2026-12-06T09:04:00Z',
              peak: '2026-12-06T09:04:00Z',
              set: '2026-12-06T09:08:00Z',
              duration_s: 480,
              max_elevation_deg: 80,
              rise_direction: 'N',
              set_direction: 'S',
              closest_km: 10,
              off_nadir_deg: 1,
              sun_elevation_deg: 20,
              track: [],
            },
          ],
        },
      },
    }),
  });
  const workflows = installWorkflows({
    pinia,
    annotations: null,
    catalog: composeCatalog({ tools: [passes] }),
    run: async () => ({}),
    showImagery: async (place, pick, scope, params) =>
      shown.push({ place, pick, scope, params }) > 0,
  });
  t.after(() => workflows.destroy());
  const store = useRunsStore(pinia);
  const scope = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 50.44, lon: 30.5 },
      { lat: 50.46, lon: 30.5 },
      { lat: 50.46, lon: 30.53 },
    ],
    drawn: true,
  };
  const { run } = store.start({
    workflowId: 'satellite_passes',
    scope,
    params: { buffer_km: 5 },
  });
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(workflows.runs.get(run.runId).status, 'succeeded');
  assert.equal(await store.showImagery(run.runId, 0), true);
  const { bounds } = shown[0].place;
  // 5 km round a box 30.5–30.53° E, 50.44–50.46° N.
  assert.ok(
    bounds.west < 30.5 - 0.06 && bounds.east > 30.53 + 0.06,
    JSON.stringify(bounds),
  );
  assert.ok(
    bounds.south < 50.44 - 0.04 && bounds.north > 50.46 + 0.04,
    JSON.stringify(bounds),
  );
  assert.deepEqual(
    shown[0].scope,
    scope,
    'a Recent Imagery run takes the place as given',
  );
  assert.deepEqual(shown[0].params, { buffer_km: 5 }, 'with its buffer');
  const record = workflows.runs.get(run.runId);
  const framed = runFrame('place', record);
  const plain = runFrame('place', { resolvedInput: { scope, params: {} } });
  assert.ok(
    framed.rangeM > plain.rangeM * 3,
    `${framed.rangeM} vs ${plain.rangeM}`,
  );
});

test('a run opened from the list frames its place by its workflow: the area, the district, the orbit', () => {
  const box = {
    kind: 'scene',
    bounds: { west: 4, south: 51, east: 5, north: 52 },
  };
  const record = (scope, params = {}) => ({ resolvedInput: { scope, params } });
  const place = runFrame('place', record(box));
  assert.equal(place.lat, 51.5);
  assert.equal(place.lon, 4.5);
  // About 111 km tall: the camera stands back enough to see all of it.
  assert.ok(
    place.rangeM > 150_000 && place.rangeM < 400_000,
    String(place.rangeM),
  );
  const point = {
    kind: 'entity',
    layer: 'cctv',
    id: 'c1',
    position: { lat: 30.27, lon: -97.74 },
  };
  const district = runFrame('district', record(point, { radiusKm: 2 }));
  assert.deepEqual([district.lat, district.lon], [30.27, -97.74]);
  assert.equal(district.rangeM, 6000);
  const orbit = runFrame('orbit', record(box));
  assert.ok(orbit.rangeM >= 3_000_000, String(orbit.rangeM));
  assert.equal(runFrame('none', record(box)), null);
  assert.equal(runFrame(undefined, record(box)), null);
  // Over ±180°: the centre is in the middle of the narrow box.
  const across = runFrame(
    'place',
    record({
      kind: 'scene',
      bounds: { west: 179, south: 0, east: -179, north: 1 },
    }),
  );
  assert.equal(Math.abs(across.lon), 180);
});

test('a drawn shape renamed on the board renames its runs’ place', async (t) => {
  const listeners = new Set();
  let marks = [area({ name: 'Depot' })];
  const annotations = {
    list: () => marks,
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const { workflows } = installed(t, { annotations });
  const scope = workflows
    .scopes()
    .find((option) => option.key === 'drawn').scope;
  const run = workflows.runs.start({
    workflowId: 'live_cameras',
    params: {},
    scope,
  });
  assert.equal(workflows.runs.get(run.runId).placeName, 'Depot');
  marks = [area({ name: 'Harbour' })];
  for (const fn of listeners) fn();
  assert.equal(workflows.runs.get(run.runId).placeName, 'Harbour');
});

test('a dashed outline becomes an approximate area with no size', async () => {
  const board = fakeBoard();
  const remove = annotationOverlay(board)({
    kind: 'outline',
    dashed: true,
    positions: [
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
      { lat: 5, lon: 6 },
    ],
  });
  await settle();
  const [spec] = board.calls[0].specs;
  assert.equal(spec.type, 'area');
  assert.equal(spec.approximate, true, 'the board draws it dashed');
  assert.equal(spec.measure, false, 'no size on a buffer');
  assert.equal(board.calls[0].options.owner, 'workflow');
  remove();
  await settle();
  assert.deepEqual(board.removed, ['m1']);
});

test('an outline resolve_area drew is listed after the view, never as the drawn shape or here', () => {
  const view = { rect: { west: -98, south: 30, east: -97, north: 31 } };
  const mine = area({ id: 'a1', name: 'Depot' });
  const paris = area({
    id: 'a2',
    name: 'Paris',
    origin: 'area',
    areaId: 'osm:r7444',
  });
  const scopes = runScopes({ view, marks: [mine, paris] });
  assert.deepEqual(
    scopes.map((s) => s.key),
    ['drawn', 'view', 'area:a2'],
    'the hand-drawn shape stays `drawn`; the resolved outline comes last',
  );
  assert.equal(scopes[0].scope.name, 'Depot');
  assert.equal(scopes[2].scope.resolvedAreaId, 'osm:r7444');
  assert.deepEqual(
    runScopes({ view, marks: [paris] }).map((s) => s.key),
    ['view', 'area:a2'],
    'alone, it still does not come before the view',
  );
});

test('a resolved area’s scope keeps its board id', () => {
  const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ];
  const mark = {
    id: 'm9',
    type: 'area',
    manual: true,
    name: 'Lake Tahoe',
    polygons: [[square]],
  };
  const found = drawnScopeOf({ ...mark, areaId: 'osm:r42' });
  assert.equal(found.resolvedAreaId, 'osm:r42');
  assert.equal(
    found.areaId,
    'drawn:m9',
    'Areas still finds the run by its mark',
  );
  assert.equal(
    'resolvedAreaId' in drawnScopeOf(mark),
    false,
    'a shape drawn by hand has none',
  );
});

test('a host adds marks to every path while its hook is on', async (t) => {
  const board = fakeBoard();
  const pinia = createPinia();
  const answer = {
    summary: 'One pass.',
    data: {
      evidence: [
        {
          label: 'METOP-B',
          track: [
            { lat: 0, lon: 0 },
            { lat: 1, lon: 1 },
            { lat: 2, lon: 2 },
          ],
          trackView: [0, 1],
          window: { from: '2026-12-12T21:30:00Z', to: '2026-12-12T21:41:00Z' },
        },
      ],
    },
  };
  const workflows = installWorkflows({
    pinia,
    annotations: board,
    catalog: { get: () => ({ name: 'pass_tool' }), call: async () => answer },
    run: async () => ({}),
  });
  t.after(() => workflows.destroy());
  workflows.registry.register({
    workflowId: 'host_pass',
    tool: 'pass_tool',
    title: 'Host pass',
    group: 'monitor',
    appliesTo: { scopes: ['scene'] },
  });
  const seen = [];
  const off = workflows.addPathMarks((artifact) => {
    seen.push(artifact.inView);
    return [
      {
        type: 'route',
        manual: true,
        path: [
          [0, 0],
          [1, 1],
        ],
        dashed: true,
      },
    ];
  });
  const run = workflows.runs.start({
    workflowId: 'host_pass',
    scope: {
      kind: 'scene',
      name: 'View',
      bounds: { west: 0, south: 0, east: 1, north: 1 },
    },
  });
  await workflows.runs.done(run.runId);
  workflows.runs.showPath(run.runId, 0);
  await settle();
  assert.equal(seen.length, 1);
  assert.deepEqual(
    seen[0].positions,
    answer.data.evidence[0].track.slice(0, 2),
  );
  const dashed = () => [...board.marks.values()].filter((spec) => spec.dashed);
  assert.equal(dashed().length, 1, 'the host’s mark is on the map');
  off();
  workflows.runs.showPath(run.runId, 0);
  workflows.runs.showPath(run.runId, 0);
  await settle();
  assert.equal(dashed().length, 0, 'with the hook off the path is plain');
});

test('an application lists the workflows for the selected item and opens Setup on it', (t) => {
  const { workflows, cards, store } = installed(t);
  assert.deepEqual(workflows.forSelected(), [], 'nothing selected');
  cards.card = {
    layerId: 'cctv',
    title: 'Congress at 6th',
    lat: 30.27,
    lon: -97.74,
    identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
  };
  const ids = workflows.forSelected().map((def) => def.workflowId);
  assert.ok(ids.includes('live_cameras'));
  assert.equal(workflows.openSetup('live_cameras'), true);
  assert.equal(store.setupWorkflowId, 'live_cameras');
  assert.equal(store.setupScopeKey, 'selected', 'on the item');
  assert.equal(workflows.openSetup('no_such_workflow'), false);
});

test('an application opens Setup only on a listed selected item, never on This view instead', (t) => {
  const { workflows, store } = installed(t, {
    currentView: () => viewOf('30.0000,-98.0000|31.0000,-97.0000'),
  });
  assert.deepEqual(workflows.forSelected(), []);
  assert.equal(workflows.openSetup('live_cameras'), false);
  assert.equal(store.setupWorkflowId, null, 'Setup stays closed');
});

test('an application opening Setup on the selected item ends a New area still being drawn', async (t) => {
  const { workflows, store, cards } = installed(t, {
    currentView: () => viewOf('30.0000,-98.0000|31.0000,-97.0000'),
  });
  const display = useDisplayStore(store.$pinia);
  let finish;
  display.connect({
    drawOnce: () => new Promise((resolve) => (finish = resolve)),
    toggleDraw() {},
  });
  display.publishDraw({ active: false });
  cards.card = {
    layerId: 'cctv',
    title: 'Congress at 6th',
    lat: 30.27,
    lon: -97.74,
    identity: { layerId: 'cctv', id: 'austin-1', lat: 30.27, lon: -97.74 },
  };
  store.openSetup('live_cameras', { scopeKey: 'view' });
  const drawing = store.drawNewArea('pin');
  assert.equal(workflows.openSetup('live_cameras'), true);
  assert.equal(store.drawing, null, 'the drawing ends');
  finish(null);
  await drawing;
  assert.equal(store.setupScopeKey, 'selected', 'still on the item');
});

test('a shape picked on the map or in Areas is the selected one, before an open card', () => {
  const view = { rect: { west: 0, south: 0, east: 2, north: 2 } };
  const yard = area({ id: 'a1', name: 'Yard' });
  const depot = area({ id: 'a2', name: 'Depot' });
  const listed = (now) =>
    runScopes({ marks: [yard, depot], view, ...now })
      .filter((option) => option.markId)
      .map(({ markId, selected }) => [markId, Boolean(selected)]);
  assert.deepEqual(listed({ selectedMarkId: 'a1' }), [
    ['a1', true],
    ['a2', false],
  ]);
  const depotCard = { title: 'Depot', identity: { id: 'drawn:a2' } };
  assert.deepEqual(listed({ card: depotCard }), [
    ['a2', true],
    ['a1', false],
  ]);
  assert.deepEqual(listed({ card: depotCard, selectedMarkId: 'a1' }), [
    ['a1', true],
    ['a2', false],
  ]);
});
