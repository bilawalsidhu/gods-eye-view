// Cameras that Smart Layers switched on arrived with the view: nobody chose
// one. The layer then opens no camera of its own, so there is no monitor
// plane, frustum, active icon or header on a camera the person did not pick
// (HAL-1665). A camera the person picks, or the layer taken over by a pin,
// behaves as it always has.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import cctvLayer, {
  CCTV_PROJECTION_OVERLAY_SOURCE_ID,
  _setCctvCoverageStateForTest,
  _setCctvOverlayHostForTest,
  reopenNearestCamera,
} from './cctv.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';

const BASE = {
  headingDeg: 41,
  pitchDeg: -5,
  fovDeg: 56,
  rangeM: 210,
  mountHeightM: 100,
  groundElevationM: 0,
  city: 'Austin',
};

function record(id, lat, lon) {
  return {
    camera: { ...BASE, id, name: `Camera ${id}`, lat, lon },
    coverageEntities: [],
    projection: null,
    activationDone: false,
    groundResolved: {},
    groundSamples: {},
    groundPrior: 0,
    frustumGeometry: null,
    frustumPositions: null,
    probeClampRangeM: null,
    position: Cesium.Cartesian3.fromDegrees(lon, lat, 100),
  };
}

function viewerAt(lat, lon, height) {
  const viewer = {
    isDestroyed: () => false,
    eye: { lat, lon, height },
    scene: {
      canvas: { clientWidth: 1200, clientHeight: 800 },
      cartesianToCanvasCoordinates: () => undefined,
      primitives: { add: (p) => p, remove: () => true },
      requestRender() {},
    },
  };
  viewer.draw = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ ...viewer.eye }),
      on: () => () => {},
      followed: null,
      flyToBounds() {},
    },
  }).draw;
  return viewer;
}

/** Run `fn` on an enabled layer whose opening camera enable() just seeded. */
function withOpenedLayer(fn) {
  const headers = { entries: [], visible: false };
  _setCctvOverlayHostForTest({
    setEntries(sourceId, entries) {
      if (sourceId === CCTV_PROJECTION_OVERLAY_SOURCE_ID)
        headers.entries = entries;
    },
    setVisible(sourceId, visible) {
      if (sourceId === CCTV_PROJECTION_OVERLAY_SOURCE_ID)
        headers.visible = visible;
    },
    clearSource(sourceId) {
      if (sourceId === CCTV_PROJECTION_OVERLAY_SOURCE_ID) headers.entries = [];
    },
  });
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  globalThis.Image = class {};
  // The projection loop is armed, never run.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    const congress = record('congress', 30.2672, -97.7431);
    const lamar = record('lamar', 30.2702, -97.7531);
    const viewer = viewerAt(30.2673, -97.7432, 22_000);
    _setCctvCoverageStateForTest({
      viewer,
      records: [congress, lamar],
      activeCameraId: 'congress',
      enabled: true,
      showProjection: true,
      openingCameraProvisional: true,
    });
    fn({ viewer, headers, congress, lamar });
  } finally {
    cctvLayer.setAutoManaged(false);
    _setCctvOverlayHostForTest();
    _setCctvCoverageStateForTest({ enabled: false });
    globalThis.document = originalDocument;
    globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  }
}

const ui = () => cctvLayer.getUIState();
const labels = () =>
  cctvLayer.getDetectableObjects().map((object) => object.id);

test('Cameras that Smart Layers has on open no camera of their own', () => {
  withOpenedLayer(({ viewer, headers }) => {
    assert.equal(ui().activeCameraId, 'congress');
    assert.equal(ui().openingCamera, true);

    cctvLayer.setAutoManaged(true);
    assert.equal(ui().activeCameraId, null, 'the opening camera is let go');
    assert.equal(ui().activeCamera, null);
    assert.deepEqual(headers.entries, [], 'no monitor plane header');
    assert.equal(headers.visible, false);
    // No CAM-* pill at any height Cameras are on or kept at.
    for (const height of [88_000, 58_000, 38_000, 21_000]) {
      viewer.eye = { ...viewer.eye, height };
      assert.deepEqual(labels(), [], `${height} m`);
    }
    // A settled move opens nothing either.
    viewer.eye = { lat: 30.2702, lon: -97.7531, height: 22_000 };
    assert.equal(reopenNearestCamera(), false);
    assert.equal(ui().activeCameraId, null);
  });
});

test('a camera the person picks while Smart Layers has Cameras on is opened as ever', () => {
  withOpenedLayer(({ viewer }) => {
    cctvLayer.setAutoManaged(true);
    cctvLayer.selectCamera('lamar');
    assert.equal(ui().activeCameraId, 'lamar');
    assert.equal(ui().openingCamera, false);
    // The choice holds through a settled move and through a pin.
    viewer.eye = { lat: 30.2672, lon: -97.7431, height: 22_000 };
    assert.equal(reopenNearestCamera(), false);
    cctvLayer.setAutoManaged(false, { promote: true });
    assert.equal(ui().activeCameraId, 'lamar');
    assert.equal(ui().openingCamera, false);
  });
});

test('a pin gives the layer the opening camera it would have had', () => {
  withOpenedLayer(({ viewer }) => {
    cctvLayer.setAutoManaged(true);
    assert.equal(ui().activeCameraId, null);
    viewer.eye = { lat: 30.2702, lon: -97.7531, height: 3_000 };

    cctvLayer.setAutoManaged(false, { promote: true });
    assert.equal(ui().activeCameraId, 'lamar', 'the one nearest the view now');
    assert.equal(ui().openingCamera, true);
    // And it follows the view again until someone chooses.
    viewer.eye = { lat: 30.2672, lon: -97.7431, height: 3_000 };
    assert.equal(reopenNearestCamera(), true);
    assert.equal(ui().activeCameraId, 'congress');

    // Handed back to Smart Layers, it is let go again.
    cctvLayer.setAutoManaged(true);
    assert.equal(ui().activeCameraId, null);
  });
});

test('ending auto-managed ownership without promote leaves no camera selected', () => {
  withOpenedLayer(({ viewer }) => {
    cctvLayer.setAutoManaged(true);
    assert.equal(ui().activeCameraId, null);

    cctvLayer.setAutoManaged(false);
    assert.equal(ui().activeCameraId, null);
    assert.equal(ui().openingCamera, false);
    viewer.eye = { lat: 30.2702, lon: -97.7531, height: 22_000 };
    assert.equal(reopenNearestCamera(), false);
    assert.equal(ui().activeCameraId, null);
  });
});

test('a camera the person deselected is not opened again by a pin', () => {
  withOpenedLayer(() => {
    cctvLayer.setAutoManaged(true);
    cctvLayer.selectCamera('lamar');
    cctvLayer.setParams({ selectedCameraId: null });
    const afterDeselect = ui().activeCameraId;
    cctvLayer.setAutoManaged(false, { promote: true });
    assert.equal(ui().activeCameraId, afterDeselect);
  });
});
