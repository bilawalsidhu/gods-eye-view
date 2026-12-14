import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createState } from './state.js';
import { createModel } from './model.js';
import { createFlow } from './flow.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { surfaceViewer } from '../../testSupport/fakeSceneSurface.mjs';
import '../../render/cesium/camera.js';
import { until } from '../../testSupport/until.mjs';

const records = () => [
  { type: 'primary', oneway: 1, coordinates: [[-105.0, 39.74], [-104.998, 39.741]] },
];

async function run(reuse) {
  const scene = {
    globe: { show: true, tilesLoaded: true, getHeight: () => 1500 },
    canvas: { clientWidth: 800, clientHeight: 600 },
  };
  const viewer = surfaceViewer(scene);
  const state = createState({ services: {} });
  Object.assign(state, {
    _enabled: true, _liveMode: false, _loadGeneration: 1, _roadSource: 'OpenStreetMap',
    _viewer: viewer, _viewHeightEstimate: 0,
    _activeFetchAbort: new AbortController(), _flowStatusPromise: Promise.resolve(),
    _warmFlowGeneration: 1, _warmFlow: Promise.resolve([]),
  });
  const selected = [];
  const parts = { rendering: { visibleRoadsForAltitude: (r) => r, renderRoadsForAltitude() {}, removeHeatLines() {}, rebuildHeatLines() {} } };
  let warm = false;
  const ground = { cachedGroundFloor: () => (warm ? 1500 : null) };
  const ctx = { state, services: { credits: { registerDynamicCredit() {} }, ground, render: { holdContinuousRender() {}, releaseContinuousRender() {} } }, parts, source: {} };
  parts.model = createModel(ctx);
  const allocate = parts.model.allocateRoadDotBudgets;
  parts.model.allocateRoadDotBudgets = (roads, ...rest) => { selected.push(...roads.map((r) => ({ r, h: toLonLatH(r.waypoints[0]).height }))); return allocate(roads, ...rest); };
  const data = { roads: records() };
  const map = reuse ? new WeakMap() : undefined;
  parts.model.parseRoads(data, null, map); // tile, cold DEM, retained preview: no paint
  warm = true; // the cell warms before the final snapshot
  const final = parts.model.parseRoads({ roads: data.roads, replace: true }, null, map);
  const parseHeight = toLonLatH(final[0].waypoints[0]).height;
  const orig = Cesium.SceneTransforms.worldToWindowCoordinates;
  Cesium.SceneTransforms.worldToWindowCoordinates = (s, pos) => {
    const h = Cesium.Cartographic.fromCartesian(pos).height;
    return h > 1000 ? { x: 400, y: 300 } : { x: 400, y: 5000 };
  };
  try {
    const flow = createFlow(ctx);
    const p = flow.applyFlowThenRender(final, {}, 1, 3000, 'Loaded full');
    let settled = false;
    const done = () => (settled = true);
    p.then(done, done);
    // A newer load supersedes this one once its first paint is budgeted.
    await until(() => selected.some((s) => s.r === final[0]) || settled);
    state._loadGeneration++;
    await p;
  } finally {
    Cesium.SceneTransforms.worldToWindowCoordinates = orig;
  }
  return { parseHeight, reached: selected.some((s) => s.r === final[0]), selected: selected.map((s) => s.h) };
}

for (const reuse of [false, true]) {
  test(`warm DEM at replacement (reuse ${reuse})`, async () => {
    const r = await run(reuse);

    assert.ok(r.reached, 'the replacing road reaches budgeting');
  });
}
