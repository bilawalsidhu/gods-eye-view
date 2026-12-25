// src/app/keepHost.test.mjs — what a host keeps across a reload: shapes,
// files, groups and ended runs, and how it hears of changes.
import { reachPolygons } from '../data/reachArea.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createPinia } from 'pinia';
import { createAnnotationEngine } from '../annotations/annotationEngine.js';
import { _resetRenderGovernorForTest } from '../renderGovernor.js';
import { initGeoFileImport } from '../ui/geoFileImport.js';
import { createImportedDrawing } from '../data/geoImportPins.js';
import { readGeoJsonFeatures } from '../data/geoImportFeatures.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';
import { composeCatalog, defineTool } from '../tools/catalog.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { useAreasStore } from '../ui/stores/areas.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { useRunsStore } from '../ui/stores/runs.js';
import { createAreaStore } from '../data/areaStore.js';
import { bindRenderer } from '../render/rendererOf.js';
import { horizonFrom } from '../geo/horizon.js';
import { installKeepHost } from './keepHost.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

const GEOJSON = {
  type: 'FeatureCollection',
  features: [0, 5].map((x) => ({
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, 0],
          [x + 1, 0],
          [x + 1, 1],
          [x, 0],
        ],
      ],
    },
  })),
};

const fakeLoad = async (f, opts) => {
  const v = {};
  bindFakeGroundRenderer(v);
  const drawing = createImportedDrawing(
    v,
    readGeoJsonFeatures(GEOJSON, opts.color).features,
  );
  return {
    drawing,
    name: f.name,
    format: 'geojson',
    entityCount: 2,
    fields: [[['KIND', 'port']]],
    removed: 0,
    revoke() {},
    mount: () => drawing.mount(),
  };
};

/**
 * A fresh page: engine, import tool, runs and stores, with a keep host.
 * `viewer` gives the engine a camera; `load` replaces the file loader.
 */
function page(t, { viewer = {}, load = fakeLoad } = {}) {
  // Two pages live at once in a round trip, so the frame stubs stay for the
  // file (the test process ends with it).
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  _resetRenderGovernorForTest();
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  const areas = useAreasStore(pinia);
  const runsStore = useRunsStore(pinia);
  const annotations = createAnnotationEngine({
    viewer,
    renderer: { add() {}, update() {}, remove() {}, sync() {}, destroy() {} },
  });
  const button = { addEventListener() {}, removeEventListener() {} };
  const geoImport = initGeoFileImport({
    viewer: { container: button, scene: { requestRender() {} } },
    document: {
      body: null,
      getElementById: (id) => (id === 'geo-import-button' ? button : null),
      addEventListener() {},
      removeEventListener() {},
    },
    load,
    flyToSource: () => {},
    publish: (view) => display.publishGeoImport(view),
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: { start: async () => ({}), stop: () => {}, panel: { name: 'P' } },
  });
  registry.register({
    workflowId: 'slow_tool',
    tool: 'slow',
    title: 'Slow tool',
    group: 'verify',
    appliesTo: { scopes: ['aoi'] },
    toArgs: () => ({}),
  });
  let n = 0;
  const runs = createRuns({
    registry,
    catalog: () =>
      composeCatalog({
        tools: [
          defineTool({
            name: 'slow',
            title: 'Slow',
            description: 'Never answers.',
            inputSchema: { type: 'object', properties: {} },
            run: () => new Promise(() => {}),
          }),
        ],
      }),
    newId: () => `run-${(n += 1)}`,
  });
  const host = installKeepHost({
    annotations,
    geoImport,
    runs,
    areas,
    display,
    runsStore,
  });
  t.after(() => {
    host.destroy();
    geoImport.destroy();
    annotations.destroy();
  });
  return {
    annotations,
    geoImport,
    runs,
    areas,
    runsStore,
    host,
    keep: host.api,
  };
}

const ring = (lon) => [
  [lon, 30.26],
  [lon + 0.02, 30.26],
  [lon + 0.02, 30.27],
  [lon, 30.26],
];
const area = (lon, label) => ({
  type: 'area',
  manual: true,
  ring: ring(lon),
  label,
  color: 'primary',
  drawnAs: 'rect',
});
const line = {
  type: 'route',
  manual: true,
  path: [
    [-97.7, 30.2],
    [-97.6, 30.3],
  ],
  label: 'Road',
  measure: false,
};
const AOI = {
  kind: 'aoi',
  geometry: 'polygon',
  positions: [
    { lat: 51.9, lon: 4.0 },
    { lat: 51.9, lon: 4.3 },
    { lat: 52.0, lon: 4.3 },
  ],
  name: 'Area',
};
const stored = (runId, createdAt, scope) => ({
  runId,
  workflowId: 'recent_imagery',
  title: 'Recent imagery',
  resolvedInput: { params: {}, scope, at: createdAt },
  status: 'succeeded',
  createdAt,
  endedAt: createdAt + 1,
  live: true,
  kept: true,
});

test('a snapshot round trip brings back shapes, files, groups and runs', async (t) => {
  const a = page(t);
  await a.annotations.annotate([area(-97.75, 'North'), area(-97.7, 'South')], {
    persist: true,
  });
  await a.annotations.annotate([line], { persist: true });
  const [north, south, road] = a.annotations.list();
  a.annotations.setHidden(south.id, true);
  const given = { name: 'sites.geojson', size: 10 };
  const [out] = await a.geoImport.importFiles([given]);
  const folder = a.areas.createFolder('Mine');
  a.areas.moveToFolder(`drawn:${north.id}`, folder);
  a.runs.restore([
    stored('r-1', 100, {
      ...AOI,
      markId: north.id,
      areaId: `drawn:${north.id}`,
    }),
    stored('r-2', 200, AOI),
  ]);
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  assert.equal(snap.version, 1);
  assert.deepEqual(
    snap.shapes.map((s) => [s.id, s.hidden]),
    [
      [north.id, false],
      [south.id, true],
      [road.id, false],
    ],
  );
  assert.equal(snap.shapes[0].spec.type, 'area');
  assert.equal(snap.shapes[0].spec.drawnAs, 'rect');
  assert.equal(snap.runs.length, 2);

  const b = page(t);
  const result = await b.keep.restore(snap, {
    fileBytes: (id) => (id === out.id ? given : null),
  });
  assert.deepEqual(result, { shapes: 3, files: 1, runs: 2, skipped: [] });
  assert.deepEqual(
    b.annotations.list().map((m) => [m.id, m.hidden]),
    [
      [north.id, false],
      [south.id, true],
      [road.id, false],
    ],
  );
  assert.deepEqual(
    b.geoImport.list().map((f) => f.id),
    [out.id],
  );
  assert.equal(b.areas.folders[0].name, 'Mine');
  assert.equal(b.areas.members[`drawn:${north.id}`], b.areas.folders[0].id);
  const tied = b.runs.get('r-1');
  assert.equal(tied.resolvedInput.scope.areaId, `drawn:${north.id}`);
  assert.ok(
    b.annotations
      .list()
      .some((m) => `drawn:${m.id}` === tied.resolvedInput.scope.areaId),
  );
  assert.equal(tied.artifactsShown, false, 'a restored run shows nothing');
});

test('restore ignores a snapshot of another version or shape', async (t) => {
  const p = page(t);
  const none = { shapes: 0, files: 0, runs: 0, skipped: [] };
  for (const bad of [
    { version: 2, shapes: [], files: [], runs: [] },
    null,
    { version: 1, shapes: 'x', files: [], runs: [] },
    { version: 1, shapes: [], files: [], runs: {} },
  ])
    assert.deepEqual(await p.keep.restore(bad), none);
  assert.equal(p.annotations.list().length, 0);
  assert.equal(p.runs.list().length, 0);
  assert.equal(p.geoImport.list().length, 0);
});

test('restore reserves ids used by kept runs whose area is gone', async (t) => {
  const p = page(t);
  await p.keep.restore({
    version: 1,
    savedAt: 1,
    shapes: [],
    files: [],
    groups: { folders: [], members: {} },
    runs: [
      stored('r-1', 100, { ...AOI, markId: 'anno-9', areaId: 'drawn:anno-9' }),
      stored('r-2', 200, { ...AOI, areaId: 'import:import-4:1' }),
    ],
  });
  await p.annotations.annotate([area(-97.75, 'New')], { persist: true });
  assert.notEqual(p.annotations.list()[0].id, 'anno-9');
  assert.ok(Number(p.annotations.list()[0].id.slice(5)) > 9);
  const [next] = await p.geoImport.importFiles([
    { name: 'b.geojson', size: 1 },
  ]);
  assert.equal(next.id, 'import-5');
});

test('a file without bytes is skipped and named', async (t) => {
  const a = page(t);
  const [out] = await a.geoImport.importFiles([{ name: 'a.geojson', size: 1 }]);
  const snap = a.keep.snapshot();
  const b = page(t);
  const result = await b.keep.restore(snap, { fileBytes: () => null });
  assert.equal(result.files, 0);
  assert.deepEqual(result.skipped, [`file:${out.id}`]);
  assert.equal(b.geoImport.list().length, 0);
});

test("onChange does not fire for a workflow's own marks", async (t) => {
  const p = page(t);
  let calls = 0;
  p.keep.onChange(() => (calls += 1));
  await p.annotations.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 2 }],
    { owner: 'workflow:r-1', persist: true },
  );
  await tick();
  assert.equal(calls, 0);
  await p.annotations.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 3 }],
    { persist: true },
  );
  await tick();
  assert.equal(calls, 1);
});

test('onChange fires once for a burst of changes', async (t) => {
  const p = page(t);
  await p.annotations.annotate([area(-97.75, 'A')], { persist: true });
  await tick();
  let calls = 0;
  p.keep.onChange(() => (calls += 1));
  const [mark] = p.annotations.list();
  p.annotations.restyle(mark.id, { name: 'B' });
  p.annotations.setHidden(mark.id, true);
  p.areas.createFolder('G');
  await tick();
  assert.equal(calls, 1);
});

test('onChange hears of files, ended runs and not of running ones', async (t) => {
  const p = page(t);
  let calls = 0;
  p.keep.onChange(() => (calls += 1));
  await p.geoImport.importFiles([{ name: 'a.geojson', size: 1 }]);
  await tick();
  assert.equal(calls, 1, 'a file added');
  p.runs.start({ workflowId: 'slow_tool', params: {}, scope: AOI });
  await tick();
  assert.equal(calls, 1, 'a run still going is not kept');
  p.runs.restore([stored('r-9', 5, AOI)]);
  await tick();
  assert.equal(calls, 2, 'an ended run');
});

test('setNote puts a host note on the runs store, and null clears it', (t) => {
  const p = page(t);
  const note = {
    text: 'Kept work is back',
    action: { label: 'Undo', run() {} },
  };
  p.keep.setNote(note);
  assert.equal(p.runsStore.hostNote, note);
  p.keep.setNote(null);
  assert.equal(p.runsStore.hostNote, null);
});

const roundTrip = async (t, specs, options = {}) => {
  const a = page(t);
  await a.annotations.annotate(specs, { persist: true, ...options });
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  const b = page(t);
  await b.keep.restore(snap, { fileBytes: () => null });
  return { a, b, snap };
};

test('a two-part area-handle mark round-trips with its polygons', async (t) => {
  const polygons = [[ring(-97.75)], [ring(-97.5)]];
  const { a, b, snap } = await roundTrip(t, [
    { ...area(-97.75, 'Islands'), origin: 'area', polygons },
  ]);
  assert.equal(snap.shapes.length, 1);
  assert.equal(snap.shapes[0].spec.origin, 'area');
  assert.equal(snap.shapes[0].spec.polygons.length, 2);
  const [mark] = b.annotations.list();
  assert.equal(mark.id, a.annotations.list()[0].id);
  assert.equal(mark.origin, 'area');
  assert.equal(mark.polygons.length, 2);
  assert.deepEqual(snap.unkept, []);
});

test('an area crossing 180 degrees round-trips', async (t) => {
  const crossing = [
    [179.9, 10],
    [-179.9, 10],
    [-179.9, 11],
    [179.9, 10],
  ];
  const { a, b } = await roundTrip(t, [
    { type: 'area', manual: true, ring: crossing, label: 'Edge' },
  ]);
  const [mark] = b.annotations.list();
  assert.equal(mark.id, a.annotations.list()[0].id);
  assert.deepEqual(
    mark.ring.map((p) => (Array.isArray(p) ? p : [p.lon, p.lat])),
    crossing,
  );
});

test('a search mark the person did not draw is not kept and not heard of', async (t) => {
  const p = page(t);
  let calls = 0;
  p.keep.onChange(() => (calls += 1));
  await p.annotations.annotate(
    [{ type: 'pin', latitude: 10, longitude: 20, label: 'Spot' }],
    { persist: true },
  );
  await tick();
  assert.equal(p.annotations.list().length, 1);
  assert.equal(calls, 0);
  const snap = p.keep.snapshot();
  assert.deepEqual(snap.shapes, []);
  assert.deepEqual(snap.unkept, []);
});

test('restore beside live marks and files keeps the live ones and remaps references', async (t) => {
  const a = page(t);
  await a.annotations.annotate([area(-97.75, 'Kept')], { persist: true });
  const [mark] = a.annotations.list();
  const given = { name: 'k.geojson', size: 1 };
  const [out] = await a.geoImport.importFiles([given]);
  const folder = a.areas.createFolder('G');
  a.areas.moveToFolder(`drawn:${mark.id}`, folder);
  a.areas.moveToFolder(`import:${out.id}:1`, folder);
  a.runs.restore([
    stored('r-1', 100, {
      ...AOI,
      markId: mark.id,
      areaId: `drawn:${mark.id}`,
      resolvedAreaId: `import:${out.id}:0`,
    }),
  ]);
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  snap.shapes[0].hidden = true;

  // A page where the same ids are already taken by other work.
  const b = page(t);
  await b.annotations.annotate([{ ...area(10, 'Live'), id: mark.id }], {
    restore: true,
    persist: true,
  });
  const [live] = b.annotations.list();
  const [liveFile] = await b.geoImport.importFiles([
    { name: 'live.geojson', size: 1 },
  ]);
  assert.equal(live.id, mark.id);
  assert.equal(liveFile.id, out.id);
  const result = await b.keep.restore(snap, { fileBytes: () => given });
  assert.equal(result.shapes, 1);
  assert.equal(result.files, 1);
  const marks = b.annotations.list();
  assert.equal(marks.length, 2);
  const liveNow = marks.find((m) => m.id === live.id);
  assert.equal(liveNow.name, 'Live');
  assert.equal(liveNow.hidden, false, 'the live mark is untouched');
  const kept = marks.find((m) => m.id !== live.id);
  assert.equal(kept.name, 'Kept');
  assert.equal(kept.hidden, true);
  const files = b.geoImport.list();
  assert.equal(files.length, 2);
  const keptFile = files.find((f) => f.id !== liveFile.id);
  assert.equal(keptFile.name, 'k.geojson');
  const scope = b.runs.get('r-1').resolvedInput.scope;
  assert.equal(scope.markId, kept.id);
  assert.equal(scope.areaId, `drawn:${kept.id}`);
  assert.equal(scope.resolvedAreaId, `import:${keptFile.id}:0`);
  assert.equal(b.areas.members[`drawn:${kept.id}`], b.areas.folders[0].id);
  assert.equal(
    b.areas.members[`import:${keptFile.id}:1`],
    b.areas.folders[0].id,
  );
  assert.equal(b.areas.members[`drawn:${live.id}`], undefined);
});

test('onChange is silent while restoring and fires once after', async (t) => {
  const a = page(t);
  await a.annotations.annotate([area(-97.75, 'A')], { persist: true });
  const given = { name: 'k.geojson', size: 1 };
  await a.geoImport.importFiles([given]);
  a.areas.createFolder('G');
  a.runs.restore([stored('r-1', 100, AOI)]);
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  const b = page(t);
  let calls = 0;
  b.keep.onChange(() => (calls += 1));
  let seen = null;
  const done = b.keep.restore(snap, {
    // Asked for between the shapes and the files: restore is half done.
    fileBytes: () => {
      seen = calls;
      return given;
    },
  });
  await tick();
  await done;
  assert.equal(seen, 0, 'nothing while restore is half done');
  await tick();
  assert.equal(calls, 1);
});

test('a shape annotate throws on is skipped and the rest restores', async (t) => {
  const a = page(t);
  const given = { name: 'k.geojson', size: 1 };
  await a.geoImport.importFiles([given]);
  await a.annotations.annotate([area(-97.75, 'A')], { persist: true });
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  snap.runs = [stored('r-1', 100, AOI)];
  const b = page(t);
  b.annotations.annotate = async () => {
    throw new Error('renderer failed');
  };
  const result = await b.keep.restore(snap, { fileBytes: () => given });
  assert.equal(result.shapes, 0);
  assert.equal(result.files, 1);
  assert.equal(result.runs, 1);
  assert.deepEqual(result.skipped, [`shape:${snap.shapes[0].id}`]);
});

/** An engine viewer looking straight down from above a place; flights are recorded. */
function viewerOver(lon, lat, height) {
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
  const direction = Cesium.Cartesian3.negate(
    Cesium.Cartesian3.normalize(position, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const right = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(
      direction,
      Cesium.Cartesian3.UNIT_Z,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3());
  const view = Cesium.Matrix4.computeView(
    position,
    direction,
    up,
    right,
    new Cesium.Matrix4(),
  );
  const frustum = new Cesium.PerspectiveFrustum({
    fov: Cesium.Math.toRadians(60),
    aspectRatio: 16 / 9,
    near: 1,
    far: 5e7,
  });
  const flights = [];
  const viewer = {};
  const horizon = horizonFrom(position);
  bindRenderer(viewer, {
    camera: {
      pose: () => ({ heading: 0 }),
      matrices: () => ({
        view: Float64Array.from(Cesium.Matrix4.toArray(view)),
        projection: Float64Array.from(
          Cesium.Matrix4.toArray(frustum.projectionMatrix),
        ),
      }),
      flyTo: (...args) => flights.push(['flyTo', ...args]),
      flyToBounds: (...args) => flights.push(['flyToBounds', ...args]),
    },
    query: { isOccluded: (p) => !horizon.isPointVisible(p) },
  });
  return { viewer, flights };
}

const snapOf = (over = {}) => ({
  version: 1,
  savedAt: 1,
  shapes: [],
  files: [],
  unkept: [],
  groups: { folders: [], members: {} },
  runs: [],
  ...over,
});

test('restoring shapes off-screen leaves the camera where it is, shown or hidden', async (t) => {
  for (const hidden of [false, true]) {
    // Over Austin, with the kept pin in Paris.
    const camera = viewerOver(-97.74, 30.27, 9000);
    const p = page(t, { viewer: camera.viewer });
    // What the board holds each time it changes: a hidden shape is hidden
    // from the first change on, never drawn and then taken off.
    const seen = [];
    p.annotations.onChange(() =>
      seen.push(p.annotations.list().map((mark) => mark.hidden)),
    );
    const result = await p.keep.restore(
      snapOf({
        shapes: [
          {
            id: 'anno-1',
            spec: {
              type: 'pin',
              latitude: 48.85,
              longitude: 2.35,
              manual: true,
            },
            hidden,
          },
        ],
      }),
    );
    assert.equal(result.shapes, 1);
    assert.deepEqual(seen[0], [hidden]);
    assert.equal(p.annotations.list()[0].hidden, hidden);
    assert.deepEqual(camera.flights, [], `hidden: ${hidden}`);
  }
});

test('a search outline the person has not kept is left out until they keep it', async (t) => {
  const a = page(t);
  await a.annotations.annotate(
    [
      {
        type: 'area',
        manual: true,
        origin: 'area',
        ring: ring(-97.75),
        polygons: [[ring(-97.75)]],
        label: 'Search result',
        transient: true,
      },
    ],
    { persist: true },
  );
  const [mark] = a.annotations.list();
  assert.equal(mark.transient, true);
  assert.deepEqual(a.keep.snapshot().shapes, []);
  let calls = 0;
  a.keep.onChange(() => (calls += 1));
  a.annotations.keep(mark.id);
  await tick();
  assert.equal(calls, 1);
  assert.deepEqual(
    a.keep.snapshot().shapes.map((shape) => shape.id),
    [mark.id],
  );
});

test("a restored outline's area handle never names a place found after the reload", async (t) => {
  const before = createAreaStore();
  const handle = before.put({
    geometry: [[ring(-97.75)]],
    name: 'A',
    source: 'approximate',
  }).areaId;
  const { b } = await roundTrip(t, [
    {
      type: 'area',
      manual: true,
      origin: 'area',
      areaId: handle,
      ring: ring(-97.75),
      polygons: [[ring(-97.75)]],
      label: 'A',
    },
  ]);
  const [back] = b.annotations.list();
  // The next page's store: its first place must not take the old handle,
  // so a count on the old outline is refused as expired, not answered for B.
  const after = createAreaStore();
  const other = after.put({
    geometry: [[ring(10)]],
    name: 'B',
    source: 'approximate',
  });
  assert.equal(back.areaId, handle);
  assert.notEqual(other.areaId, handle);
  assert.equal(after.get(back.areaId), null);
});

test('fileBytes may answer with a promise, an ArrayBuffer or a typed array', async (t) => {
  for (const [label, provider] of [
    ['a Blob', () => new Blob(['{}'])],
    ['a promised Blob', async () => new Blob(['{}'])],
    ['an ArrayBuffer', () => new ArrayBuffer(2)],
    ['a promised typed array', async () => new Uint8Array([123, 125])],
  ]) {
    let given = null;
    // The real loader's own check: a finite size and arrayBuffer().
    const p = page(t, {
      load: async (f, opts) => {
        if (!Number.isFinite(f?.size) || typeof f?.arrayBuffer !== 'function')
          throw new Error('Nothing to import.');
        given = f;
        return fakeLoad(f, opts);
      },
    });
    const result = await p.keep.restore(
      snapOf({ files: [{ id: 'import-1', name: 'a.geojson', visible: true }] }),
      { fileBytes: provider },
    );
    assert.equal(result.files, 1, label);
    assert.equal(given.name, 'a.geojson', label);
  }
});

test('an approximate area comes back dashed', async (t) => {
  const { a, b } = await roundTrip(t, [
    {
      type: 'area',
      manual: true,
      origin: 'area',
      ring: ring(-97.75),
      polygons: [[ring(-97.75)]],
      label: 'Around X',
      approximate: true,
    },
  ]);
  assert.equal(a.annotations.list()[0].synthesized, true);
  assert.equal(b.annotations.list()[0].synthesized, true);
});

/** A Map-backed localStorage for one test. */
function fakeStorage(t, seed = {}) {
  const data = new Map(Object.entries(seed));
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
  });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  });
  return data;
}

test("a host that listens keeps the groups, so the browser's copy stops", async (t) => {
  const saved = JSON.stringify({ folders: [{ id: 'g1', name: 'Ops' }] });
  const data = fakeStorage(t, { 'gev.areaGroups': saved });
  // Standalone (nobody listens): the browser keeps its own copy.
  const alone = page(t);
  alone.areas.createFolder('Local');
  assert.notEqual(data.get('gev.areaGroups'), saved);
  data.set('gev.areaGroups', saved);
  // A first visit with a host and no snapshot: it listens, never restores.
  const p = page(t);
  p.keep.onChange(() => {});
  const id = p.areas.createFolder('Mine');
  p.areas.renameFolder(id, 'Still mine');
  assert.equal(data.get('gev.areaGroups'), saved);
});

test("onChange hears of a live run's readout changing after it succeeded, not of a picture loading", async (t) => {
  // The layer's readout: days arrive after the run has succeeded, then the
  // person picks another day; a picture loading changes nothing it keeps.
  const layer = { days: [], shownDayId: null };
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => ({ summary: '' }),
      stop: () => {},
      keep: () => ({ days: [...layer.days], shownDayId: layer.shownDayId }),
      panel: { name: 'P' },
    },
  });
  const runs = createRuns({
    registry,
    catalog: () => composeCatalog({ tools: [] }),
  });
  const pinia = createPinia();
  const host = installKeepHost({
    annotations: null,
    runs,
    areas: useAreasStore(pinia),
    display: useDisplayStore(pinia),
    runsStore: useRunsStore(pinia),
  });
  t.after(() => host.destroy());
  let saved = null;
  let calls = 0;
  host.api.onChange(() => {
    calls += 1;
    saved = JSON.parse(JSON.stringify(host.api.snapshot()));
  });
  const run = runs.start({
    workflowId: 'recent_imagery',
    params: {},
    scope: AOI,
  });
  await runs.done(run.runId);
  await tick();
  assert.deepEqual(saved.runs[0].keptView.days, []);
  const before = calls;
  // The workflow tells runs whenever its layer changes (readoutChanged).
  runs.readoutChanged(run.runId);
  await tick();
  assert.equal(calls, before, 'a picture loading: nothing to save');
  layer.days = ['d1', 'd2'];
  layer.shownDayId = 'd2';
  runs.readoutChanged(run.runId);
  await tick();
  assert.equal(calls, before + 1);
  assert.deepEqual(saved.runs[0].keptView, {
    days: ['d1', 'd2'],
    shownDayId: 'd2',
  });
});

test('the lines chosen for a file are kept with it and heard of', async (t) => {
  const a = page(t);
  const given = { name: 'sites.geojson', size: 10 };
  const [out] = await a.geoImport.importFiles([given]);
  await tick();
  let calls = 0;
  a.keep.onChange(() => (calls += 1));
  a.geoImport.setLines(out.id, ['KIND']);
  await tick();
  assert.equal(calls, 1, 'choosing lines is a change to keep');
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  assert.deepEqual(snap.files[0].lines, ['KIND']);

  const b = page(t);
  await b.keep.restore(snap, { fileBytes: () => given });
  assert.deepEqual(b.geoImport.list()[0].lines, ['KIND']);
  assert.deepEqual(b.geoImport.features(out.id)[0].fields, [['KIND', 'port']]);
});

test('a file fitted to the limit is kept with its fit and comes back simplified', async (t) => {
  const fitted = async (f, opts) => ({
    ...(await fakeLoad(f, opts)),
    fit: opts.fit ?? { simplify: 263.4 },
    simplified: 270,
  });
  const loads = [];
  const a = page(t, { load: fitted });
  const given = { name: 'counties.zip', size: 10 };
  const [out] = await a.geoImport.importFiles([given]);
  const snap = JSON.parse(JSON.stringify(a.keep.snapshot()));
  assert.deepEqual(snap.files[0].fit, { simplify: 263.4 });

  const b = page(t, {
    load: (f, opts) => {
      loads.push(opts);
      return fitted(f, opts);
    },
  });
  const result = await b.keep.restore(snap, {
    fileBytes: (id) => (id === out.id ? given : null),
  });
  assert.equal(result.files, 1);
  assert.deepEqual(loads[0].fit, { simplify: 263.4 });
  assert.equal(b.geoImport.list()[0].fit.simplify, 263.4);
});

test('a flight-time area round-trips with its time and aircraft', async (t) => {
  const reach = {
    place: 'Nadi',
    lat: -17.8,
    lon: 177.4,
    minutes: 60,
    by: 'jetliner',
    roundTrip: true,
    assumed: true,
  };
  const { b } = await roundTrip(t, [
    {
      type: 'area',
      manual: true,
      origin: 'area',
      areaId: 'a1',
      reach,
      ring: reachPolygons(reach)[0][0],
      label: 'Nadi',
    },
  ]);
  const [mark] = b.annotations.list();
  assert.deepEqual(mark.reach, reach);
  assert.equal(mark.synthesized, true);
});

test('onChange hears the aircraft of a renamed flight-time area change', async (t) => {
  const p = page(t);
  const reach = {
    place: 'Nadi',
    lat: -17.8,
    lon: 177.4,
    minutes: 60,
    by: 'jetliner',
    roundTrip: true,
    assumed: true,
  };
  await p.annotations.annotate(
    [
      {
        type: 'area',
        manual: true,
        origin: 'area',
        areaId: 'a1',
        reach,
        ring: reachPolygons(reach)[0][0],
        label: 'My range',
      },
    ],
    { persist: true },
  );
  await tick();
  let calls = 0;
  p.keep.onChange(() => (calls += 1));
  const [mark] = p.annotations.list();
  assert.equal(p.annotations.restyle(mark.id, { reachBy: 'helicopter' }), true);
  await tick();
  assert.equal(calls, 1);
  assert.equal(p.keep.snapshot().shapes[0].spec.reach.by, 'helicopter');
});
