import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createState } from './state.js';
import { createModel } from './model.js';
import { createTiming } from './timing.js';
import { createFlow } from './flow.js';
import { createGroundFloor } from '../../services/groundFloor.js';
import { surfaceViewer } from '../../testSupport/fakeSceneSurface.mjs';
import '../../render/cesium/camera.js';
import { until } from '../../testSupport/until.mjs';

const A = [-105.0, 39.74],
  B = [-104.9996, 39.7402]; // one floor cell
function meshGround() {
  const terrain = {
    cachedRealEllipsoidalGround: () => 1500,
    resolveEllipsoidalGround: async () => {},
  };
  const ground = createGroundFloor({ terrain });
  ground.setMeshFloorPreferred(true);
  return ground;
}

for (const timed of [false, true]) {
  test(`mesh floor at replacement: geometry (timed ${timed})`, () => {
    const ground = meshGround();
    const state = { _viewHeightEstimate: 0, _trafficTimingSequence: 0 };
    const ctx = { state, services: { ground }, parts: {}, source: {} };
    const parse = timed
      ? createTiming(ctx).parseRoadsTimed
      : createModel(ctx).parseRoads;
    const rec = { type: 'primary', oneway: 1, coordinates: [A, B] };
    const map = new WeakMap();
    const tile = parse({ roads: [rec] }, null, map);
    assert.ok(ground.reportValidatedMeshFloorCell(A[1], A[0], 1560));
    assert.ok(ground.reportValidatedMeshFloorCell(B[1], B[0], 1560));
    assert.equal(ground.cachedGroundFloor(A[1], A[0]), 1560);
    const replaced = parse({ roads: [rec], replace: true }, null, map);
    const fresh = parse({ roads: [rec] });
    assert.deepStrictEqual(replaced[0].waypoints, fresh[0].waypoints);
  });
}

async function run(reuse) {
  const scene = {
    globe: { show: true, tilesLoaded: true, getHeight: () => 1500 },
    canvas: { clientWidth: 800, clientHeight: 600 },
  };
  const viewer = surfaceViewer(scene);
  const state = createState({ services: {} });
  Object.assign(state, {
    _enabled: true,
    _liveMode: false,
    _loadGeneration: 1,
    _roadSource: 'OpenStreetMap',
    _viewer: viewer,
    _viewHeightEstimate: 0,
    _activeFetchAbort: new AbortController(),
    _flowStatusPromise: Promise.resolve(),
    _warmFlowGeneration: 1,
    _warmFlow: Promise.resolve([]),
  });
  const selected = [];
  const parts = {
    rendering: {
      visibleRoadsForAltitude: (r) => r,
      renderRoadsForAltitude() {},
      removeHeatLines() {},
      rebuildHeatLines() {},
    },
  };
  const ground = meshGround();
  const ctx = {
    state,
    services: {
      credits: { registerDynamicCredit() {} },
      ground,
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
  };
  parts.model = createModel(ctx);
  const allocate = parts.model.allocateRoadDotBudgets;
  parts.model.allocateRoadDotBudgets = (roads, ...rest) => {
    selected.push(...roads);
    return allocate(roads, ...rest);
  };
  const data = { roads: [{ type: 'primary', oneway: 1, coordinates: [A, B] }] };
  const map = reuse ? new WeakMap() : undefined;
  parts.model.parseRoads(data, null, map);
  ground.reportValidatedMeshFloorCell(A[1], A[0], 1560);
  ground.reportValidatedMeshFloorCell(B[1], B[0], 1560);
  const final = parts.model.parseRoads(
    { roads: data.roads, replace: true },
    null,
    map,
  );
  const orig = Cesium.SceneTransforms.worldToWindowCoordinates;
  Cesium.SceneTransforms.worldToWindowCoordinates = (s, pos) => {
    const h = Cesium.Cartographic.fromCartesian(pos).height;
    return h > 1530 ? { x: 400, y: 300 } : { x: 400, y: 5000 };
  };
  try {
    const flow = createFlow(ctx);
    const p = flow.applyFlowThenRender(final, {}, 1, 3000, 'Loaded full');
    let settled = false;
    const done = () => (settled = true);
    p.then(done, done);
    // A newer load supersedes this one once its first paint is budgeted.
    await until(() => selected.includes(final[0]) || settled);
    state._loadGeneration++;
    await p;
  } finally {
    Cesium.SceneTransforms.worldToWindowCoordinates = orig;
  }
  return selected.includes(final[0]);
}
for (const reuse of [false, true]) {
  test(`mesh floor at replacement: first paint (reuse ${reuse})`, async () => {
    assert.ok(await run(reuse), 'the replacing road reaches budgeting');
  });
}
