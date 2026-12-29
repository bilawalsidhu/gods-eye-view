// A run's map pins on the real annotation board: they belong to the run,
// not to the person, so they share nothing with the person's own marks.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { createAnnotationEngine } from '../annotations/annotationEngine.js';
import { horizonFrom } from '../geo/horizon.js';
import { bindRenderer } from '../render/rendererOf.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { annotationOverlay, drawnScope } from './workflows.js';

/** A renderer that keeps what is drawn, owned marks included. */
function liveRenderer() {
  const live = new Map();
  return {
    live,
    add(anno) {
      live.set(anno.id, anno);
    },
    update(anno) {
      live.set(anno.id, anno);
    },
    remove(anno) {
      live.delete(anno.id);
    },
    sync() {},
    destroy() {
      live.clear();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
};
const catalogOf = (answer) => ({
  get: (name) =>
    name === 'find_cctv_cameras' || name === 'next_satellite_pass' ? {} : null,
  call: async (name, args) => answer(name, args),
});
function runsOn(board, catalog) {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  return createRuns({
    registry,
    catalog,
    artifacts: createRunArtifacts({ apply: annotationOverlay(board) }),
  });
}
const cams = (count) => ({
  summary: `${count} cameras`,
  data: {
    total: count,
    rows: Array.from({ length: count }, (_, i) => ({
      id: `c${i}`,
      name: `Cam ${i}`,
      lat: 30 + i * 0.01,
      lon: -97 + i * 0.01,
    })),
  },
});
const scene = {
  kind: 'scene',
  bounds: { west: -98, south: 29, east: -95, north: 34 },
  name: 'view',
};
const runPins = (renderer) =>
  [...renderer.live.values()].filter((anno) => anno.owner);

function boardWith(t, viewer = {}) {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const renderer = liveRenderer();
  const board = createAnnotationEngine({ viewer, renderer });
  t.after(() => {
    board.destroy();
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = caf;
  });
  return { board, renderer };
}

test('Run again: removing the first run keeps the second run’s pins on the map', async (t) => {
  const { board, renderer } = boardWith(t);
  const runs = runsOn(
    board,
    catalogOf(() => cams(3)),
  );
  const a = runs.start({ workflowId: 'live_cameras', scope: scene });
  await runs.done(a.runId);
  await settle();
  const b = runs.start({ workflowId: 'live_cameras', scope: scene });
  await runs.done(b.runId);
  await settle();
  runs.clear(a.runId);
  await settle();
  assert.equal(runs.get(b.runId).artifactsShown, true);
  assert.equal(
    runPins(renderer).length,
    3,
    'B still says shown: its pins stay',
  );
  runs.clear(b.runId);
  await settle();
  assert.equal(renderer.live.size, 0, 'no pin outlives both runs');
});

test('a run leaves a matching voice pin as it was, and removing the run keeps it', async (t) => {
  const { board } = boardWith(t);
  await board.annotate(
    [
      {
        type: 'pin',
        latitude: 30,
        longitude: -97,
        label: 'Cam 0',
        color: 'red',
      },
    ],
    { persist: false, flyTo: false },
  );
  const [voicePin] = board.list();
  const runs = runsOn(
    board,
    catalogOf(() => cams(1)),
  );
  const a = runs.start({ workflowId: 'live_cameras', scope: scene });
  await runs.done(a.runId);
  await settle();
  runs.clear(a.runId);
  await settle();
  const left = board.list();
  assert.equal(left.length, 1);
  assert.equal(left[0].id, voicePin.id);
  assert.equal(left[0].color, 'red');
  assert.equal(left[0].ttlMs, voicePin.ttlMs, 'its lifetime is unchanged');
});

test('run pins are not the person’s marks: Draw, the drawn scope and the mark count skip them', async (t) => {
  const { board, renderer } = boardWith(t);
  await board.annotate(
    [
      {
        type: 'area',
        manual: true,
        ring: [
          [0, 0],
          [0, 1],
          [1, 1],
        ],
      },
    ],
    { persist: true, flyTo: false },
  );
  annotationOverlay(board)({
    kind: 'outline',
    positions: [
      { lat: 10, lon: 10 },
      { lat: 11, lon: 10 },
      { lat: 11, lon: 11 },
    ],
    label: 'Run B',
  });
  await settle();
  assert.equal(renderer.live.size, 2, 'the outline is drawn');
  assert.equal(board.list().length, 1, 'Draw lists only the person’s shape');
  assert.equal(board.count(), 1);
  assert.equal(drawnScope(board.list()).positions[0].lat, 0);
});

test('a large camera run does not use up the person’s mark limit', async (t) => {
  const { board } = boardWith(t);
  const runs = runsOn(
    board,
    catalogOf(() => cams(130)),
  );
  const a = runs.start({
    workflowId: 'live_cameras',
    scope: scene,
    params: { limit: 130 },
  });
  await runs.done(a.runId);
  await settle();
  const pin = await board.annotate(
    [{ type: 'pin', manual: true, latitude: 10, longitude: 10 }],
    { persist: true, flyTo: false },
  );
  assert.equal(pin.ok, true, 'a hand-drawn pin is still accepted');
});

test('a run that lands after Clear does not cancel Undo of the drawings', async (t) => {
  const { board } = boardWith(t);
  await board.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true, flyTo: false },
  );
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const runs = runsOn(
    board,
    catalogOf(async () => {
      await gate;
      return cams(1);
    }),
  );
  const a = runs.start({ workflowId: 'live_cameras', scope: scene });
  await settle();
  board.clear();
  release();
  await runs.done(a.runId);
  await settle();
  assert.equal(board.undoCount(), 1);
  assert.equal(board.undoClear(), true, 'Undo still restores the drawing');
  assert.equal(board.list().length, 1);
});

test('Clear leaves a shown run’s pins, and Undo brings back only the person’s marks', async (t) => {
  const { board, renderer } = boardWith(t);
  await board.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true, flyTo: false },
  );
  const runs = runsOn(
    board,
    catalogOf(() => cams(2)),
  );
  const a = runs.start({ workflowId: 'live_cameras', scope: scene });
  await runs.done(a.runId);
  await settle();
  board.clear();
  assert.equal(runPins(renderer).length, 2, 'the run still shows its pins');
  runs.clear(a.runId);
  await settle();
  assert.equal(board.undoClear(), true);
  assert.equal(runPins(renderer).length, 0, 'no pin of the removed run');
  assert.equal(board.list().length, 1, 'the hand-drawn pin is back');
});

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

test('an off-screen run pin, drawn or shown again, never moves the camera', async (t) => {
  const { viewer, flights } = viewerOver(-97.74, 30.27, 9000); // over Austin
  const { board, renderer } = boardWith(t, viewer);
  const runs = runsOn(
    board,
    catalogOf(() => ({
      summary: 'ISS has no pass',
      data: {
        location: { lat: 50.45, lon: 30.52, label: 'Kyiv' },
        satellite: 'ISS',
        norad: 25544,
        pass: null,
      },
    })),
  );
  const a = runs.start({
    workflowId: 'satellite_pass',
    scope: {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 50.45, lon: 30.52 }],
      name: 'Kyiv',
    },
    origin: 'voice',
  });
  await runs.done(a.runId);
  await settle();
  assert.equal(runPins(renderer).length, 1, 'the observer pin is drawn');
  assert.deepEqual(flights, [], 'the camera stays on Austin');
  runs.hideArtifacts(a.runId);
  await settle();
  runs.showArtifacts(a.runId);
  await settle();
  assert.deepEqual(flights, [], 'Show does not fly either');
  // The person's own off-screen mark still gets the camera's help.
  await board.annotate(
    [{ type: 'pin', manual: true, latitude: 50.45, longitude: 30.52 }],
    { persist: true, flyTo: false },
  );
  assert.equal(flights.length, 1);
});
