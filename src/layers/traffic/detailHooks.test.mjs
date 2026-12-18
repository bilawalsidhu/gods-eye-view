import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrafficLayer } from './index.js';
import { createStubRenderer } from '../../render/stub/index.js';
import { bindRenderer } from '../../render/rendererOf.js';

function makeTrafficSource() {
  return {
    roadModes: ['tomtom'],
    getStatus: async () => ({ hasKey: true }),
    requestRoads: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        roads: [
          {
            type: 'motorway',
            coords: [
              [-122.42, 37.77],
              [-122.41, 37.77],
              [-122.4, 37.77],
            ],
            flow: { level: 0.45, closure: false },
          },
        ],
        roadSource: 'TomTom',
        roadMode: 'tomtom',
        replace: true,
      }),
    }),
    fetchFlowForBounds: async () => [],
    fetchFlowDetail: async () => ({
      segments: [],
      partial: false,
      stale: false,
      oldestTileAt: null,
    }),
    getFlowSessionStats: () => ({}),
    resetFlowTileCache: () => {},
  };
}

function makeViewer(heightM) {
  const viewer = {
    canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
  };
  const renderer = createStubRenderer({
    camera: {
      lon: -122.41,
      lat: 37.77,
      height: heightM,
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
    },
    size: { width: 800, height: 600 },
  });
  bindRenderer(viewer, renderer);
  return { viewer, renderer };
}

test('createTrafficLayer exposes detail opacity, readiness, and hold hooks without changing Core defaults', (t) => {
  let held = true;
  let changeCalls = 0;
  const { viewer, renderer } = makeViewer(3000);
  const layer = createTrafficLayer({
    source: makeTrafficSource(),
    services: {
      credits: { markActive() {}, clearActive() {} },
      render: { governorRequestRender() {} },
      ground: { groundFloorAt: () => 0 },
    },
    detailHooks: {
      activationAltitude: 8960,
      shouldHoldDetail: (alt) => held && alt <= 18_000,
      onDetailChange: () => {
        changeCalls += 1;
      },
    },
  });

  t.after(() => {
    held = false;
    layer.destroy(viewer);
  });

  let dotSet = null;
  const origIcons = renderer.draw.icons;
  renderer.draw.icons = (spec) => {
    const handle = origIcons(spec);
    if (String(spec?.id).endsWith(':dots')) dotSet = handle;
    return handle;
  };
  const origPoints = renderer.draw.points;
  renderer.draw.points = (spec) => {
    const handle = origPoints(spec);
    if (String(spec?.id).endsWith(':dots')) dotSet = handle;
    return handle;
  };

  layer.init(viewer);
  layer.enable(viewer);

  assert.equal(typeof layer.setDetailOpacity, 'function');
  assert.equal(typeof layer.hasDetailContent, 'function');
  assert.equal(typeof layer.getDetailState, 'function');
  assert.equal(typeof layer.clearDetail, 'function');

  assert.ok(dotSet);

  assert.equal(layer.setDetailOpacity(0), true);
  assert.equal(dotSet.show, false);

  assert.equal(layer.setDetailOpacity(0.65), true);
  assert.equal(dotSet.show, true);

  const state = layer.getDetailState();
  assert.equal(state.hasDetail, false);
  assert.equal(state.dotCount, 0);

  layer.clearDetail();
  assert.ok(changeCalls >= 1);
});
