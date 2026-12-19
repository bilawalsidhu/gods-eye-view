// A turned-off CCTV layer holds no coverage lines, viewshed volumes, monitor
// plane or media runtime, builds none while off, and draws them again on the
// next enable.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import cctvLayer, {
  _setCctvCoverageStateForTest,
  _setCctvOverlayHostForTest,
  refreshCoverageStyles,
} from './cctv.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';

const BASE = {
  headingDeg: 41,
  pitchDeg: -5,
  fovDeg: 56,
  rangeM: 210,
  mountHeightM: 100,
  groundElevationM: 0,
  city: 'London',
};

function record(id, lat, lon) {
  return {
    camera: { ...BASE, id, name: `Camera ${id}`, lat, lon },
    coverageEntities: [],
    projection: null,
    activationDone: true,
    groundResolved: {},
    groundSamples: {},
    groundPrior: null,
    frustumGeometry: null,
    frustumPositions: null,
    probeClampRangeM: null,
    viewshedColors: {
      fill: [0, 1, 1, 0.1],
      fillActive: [0, 1, 1, 0.2],
      line: [0, 1, 1, 0.5],
      lineActive: [0, 1, 1, 1],
    },
    viewshedVolume: null,
    position: Cesium.Cartesian3.fromDegrees(lon, lat, 100),
  };
}

// Returns the restore, to run after the layer's own teardown.
function stubBrowser() {
  const stubs = {
    document: {
      createElement: () => ({ getContext: () => null }),
      addEventListener() {},
      removeEventListener() {},
    },
    Image: class {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const originals = Object.keys(stubs).map((name) => [name, globalThis[name]]);
  Object.assign(globalThis, stubs);
  return () => Object.assign(globalThis, Object.fromEntries(originals));
}

test('disable frees coverage, plane and media; nothing is built until the next enable', (t) => {
  const restoreBrowser = stubBrowser();
  _setCctvOverlayHostForTest({
    setEntries() {},
    setVisible() {},
    clearSource() {},
  });
  const viewer = {
    isDestroyed: () => false,
    scene: {
      canvas: { clientWidth: 1200, clientHeight: 800 },
      cartesianToCanvasCoordinates: () => undefined,
      primitives: { add: (p) => p, remove: () => true },
      requestRender() {},
    },
  };
  const { draw, unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ lat: 51.5081, lon: -0.1281, height: 300 }),
      on: () => () => {},
      followed: null,
      flyToBounds() {},
    },
  });
  const records = [
    record('cam-a', 51.508, -0.128),
    record('cam-b', 51.513, -0.129),
  ];
  t.after(() => {
    cctvLayer.disable();
    _setCctvOverlayHostForTest();
    _setCctvCoverageStateForTest({ enabled: false });
    unbind();
    restoreBrowser();
  });
  _setCctvCoverageStateForTest({
    viewer,
    records,
    activeCameraId: 'cam-a',
    enabled: false,
    coverageMode: 'viewshed',
    showProjection: true,
  });
  // Items in the layer's live coverage, viewshed and plane sets.
  const drawn = () =>
    ['coverage', 'viewshed', 'plane'].map((name) =>
      [...draw.sets.values()]
        .filter((set) => !set.disposed && set.spec.id.endsWith(`:${name}`))
        .reduce((total, set) => total + set.items.size, 0),
    );
  const held = () => ({
    lines: records.reduce((n, r) => n + r.coverageEntities.length, 0),
    volumes: records.filter((r) => r.viewshedVolume).length,
    runtimes: records.filter((r) => r.projection).length,
  });

  cctvLayer.enable();
  assert.ok(
    drawn().every((size) => size > 0),
    `drawn when on: ${drawn()}`,
  );
  assert.deepEqual(held(), { lines: 10, volumes: 2, runtimes: 1 });
  const first = records[0].projection;

  cctvLayer.disable();
  assert.deepEqual(drawn(), [0, 0, 0], 'nothing drawn is kept while off');
  assert.deepEqual(held(), { lines: 0, volumes: 0, runtimes: 0 });
  assert.equal(first.disposed, true);

  // A late ground answer restyles, and a setting picks another camera.
  refreshCoverageStyles();
  cctvLayer.setActiveCamera('cam-b');
  assert.deepEqual(drawn(), [0, 0, 0]);
  assert.deepEqual(held(), { lines: 0, volumes: 0, runtimes: 0 });

  cctvLayer.enable();
  assert.ok(
    drawn().every((size) => size > 0),
    `drawn again: ${drawn()}`,
  );
  assert.deepEqual(held(), { lines: 10, volumes: 2, runtimes: 1 });
  assert.equal(records[1].projection.cameraId, 'cam-b', 'the camera picked');
});
