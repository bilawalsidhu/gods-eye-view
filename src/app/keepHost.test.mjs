// src/app/keepHost.test.mjs — what a host keeps across a reload: shapes,
// files, groups and ended runs, and how it hears of changes.
import test from 'node:test';
import assert from 'node:assert/strict';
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

/** A fresh page: engine, import tool, runs and stores, with a keep host. */
function page(t) {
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
    viewer: {},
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
    load: async (f, opts) => {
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
        removed: 0,
        revoke() {},
        mount: () => drawing.mount(),
      };
    },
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

test('a person mark that is not hand drawn round-trips or is named unkept', async (t) => {
  const a = page(t);
  await a.annotations.annotate(
    [{ type: 'pin', latitude: 10, longitude: 20, label: 'Spot' }],
    { persist: true },
  );
  const [mark] = a.annotations.list();
  assert.equal(mark.manual, false);
  const snap = a.keep.snapshot();
  const kept = snap.shapes.some((s) => s.id === mark.id);
  assert.ok(kept || snap.unkept.includes(mark.id), 'never dropped silently');
  if (kept) {
    const b = page(t);
    await b.keep.restore(snap, {});
    assert.equal(b.annotations.list()[0].id, mark.id);
  }
});
