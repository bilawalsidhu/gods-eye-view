// A hand zooming out stops while the globe is still a fair share of the
// screen, on any screen's shape, rather than leaving it a speck.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  createApplicationViewer,
  guardDegenerateRotation,
  limitZoomOut,
  resetViewportBeforeRender,
  zoomOutLimit,
} from './applicationViewer.js';
import { headlessCamera } from './cameraGoldens.js';

// Cesium's own, before any viewer here is made.
const CESIUM_GET_BUFFER_DATA = Cesium.Buffer.prototype.getBufferData;

// The share of the screen's height the globe spans from `altitude`.
function globeShare(altitude, fovy) {
  const radius = Cesium.Ellipsoid.WGS84.maximumRadius;
  const angular = Math.asin(radius / (radius + altitude));
  return Math.tan(angular) / Math.tan(fovy / 2);
}

test("zooming out stops with the globe 30% of the screen's height across", () => {
  for (const fovy of [Math.PI / 3, 0.4, 0.2]) {
    const limit = zoomOutLimit(fovy);
    assert.ok(Math.abs(globeShare(limit, fovy) - 0.3) < 1e-9, `fovy ${fovy}`);
  }
});

test('a wide screen, whose view is narrower, may zoom out farther', () => {
  assert.ok(zoomOutLimit(0.4) > zoomOutLimit(Math.PI / 3));
  assert.ok(
    zoomOutLimit(Math.PI / 3) > 20_000_000,
    'past the views a link opens',
  );
});

function fakeViewer({ fovy = Math.PI / 3, height = 10_000_000 } = {}) {
  const scene = {
    mode: Cesium.SceneMode.SCENE3D,
    preRender: new Cesium.Event(),
    screenSpaceCameraController: { maximumZoomDistance: Infinity },
  };
  const camera = {
    frustum: { fovy },
    positionCartographic: { height },
  };
  return { scene, camera };
}

test('the limit follows the screen, and holds a camera already past it', () => {
  const viewer = fakeViewer();
  const controller = viewer.scene.screenSpaceCameraController;
  const stop = limitZoomOut(viewer);
  viewer.scene.preRender.raiseEvent();
  assert.equal(controller.maximumZoomDistance, zoomOutLimit(Math.PI / 3));

  // A wider screen narrows the view, and the globe may go farther.
  viewer.camera.frustum.fovy = 0.4;
  viewer.scene.preRender.raiseEvent();
  assert.equal(controller.maximumZoomDistance, zoomOutLimit(0.4));

  // Flown past it, the next zoom out stops there instead of jumping in.
  viewer.camera.positionCartographic.height = zoomOutLimit(0.4) * 2;
  viewer.scene.preRender.raiseEvent();
  assert.equal(controller.maximumZoomDistance, zoomOutLimit(0.4) * 2);

  stop();
  viewer.camera.positionCartographic.height = 0;
  viewer.scene.preRender.raiseEvent();
  assert.equal(controller.maximumZoomDistance, zoomOutLimit(0.4) * 2);
});

test('flat maps keep zooming out unlimited', () => {
  const viewer = fakeViewer();
  const controller = viewer.scene.screenSpaceCameraController;
  limitZoomOut(viewer);
  viewer.scene.preRender.raiseEvent();
  assert.ok(Number.isFinite(controller.maximumZoomDistance));
  viewer.scene.mode = Cesium.SceneMode.SCENE2D;
  viewer.camera.frustum = {};
  viewer.scene.preRender.raiseEvent();
  assert.equal(controller.maximumZoomDistance, Infinity);
});

test('the viewer options take multisampling, by default 4, enable scene3DOnly, keep no drawing buffer, and disable default canvas antialias', async () => {
  const { applicationViewerOptions } = await import('./applicationViewer.js');
  const credits = {};
  const plain = applicationViewerOptions(credits);
  assert.equal(plain.msaaSamples, 4);
  assert.equal(plain.scene3DOnly, true);
  assert.equal(plain.contextOptions.webgl.preserveDrawingBuffer, false);
  assert.equal(plain.contextOptions.webgl.antialias, false);
  const given = applicationViewerOptions(credits, { msaa: 0 });
  assert.equal(given.msaaSamples, 1, 'Cesium’s 1 is off');
  assert.equal(given.scene3DOnly, true);
  assert.equal(given.contextOptions.webgl.preserveDrawingBuffer, false);
  assert.equal(given.contextOptions.webgl.antialias, false);
  assert.equal(applicationViewerOptions(credits, { msaa: 8 }).msaaSamples, 8);
});

const cameraFixture = () => headlessCamera().camera;

const pose = (camera) =>
  [camera.position, camera.direction, camera.up, camera.right].map((v) =>
    Cesium.Cartesian3.clone(v),
  );

test('a turn about a zero axis is skipped instead of thrown', () => {
  const unguarded = cameraFixture();
  assert.throws(
    () => unguarded.rotate(Cesium.Cartesian3.ZERO, 0.01),
    /not a number/,
  );
  const camera = cameraFixture();
  const before = pose(camera);
  guardDegenerateRotation(camera);
  assert.doesNotThrow(() => camera.rotate(Cesium.Cartesian3.ZERO, 0.01));
  assert.deepEqual(pose(camera), before);
});

test('an ordinary rotation is exactly what Cesium does unguarded', () => {
  const axis = new Cesium.Cartesian3(0.2, -0.5, 0.84);
  const plain = cameraFixture();
  const camera = cameraFixture();
  guardDegenerateRotation(camera);
  for (const turn of [
    (c) => c.rotate(axis, 0.37),
    // No angle: Cesium's default amount applies.
    (c) => c.rotate(Cesium.Cartesian3.UNIT_Z),
  ]) {
    turn(plain);
    turn(camera);
    assert.deepEqual(pose(camera), pose(plain));
  }
});

// A height probe draws into a 1×1 viewport; the next frame must not work
// out its uniforms from it (CesiumGS/cesium#12017).
test('every frame starts with the canvas’s viewport, even after a probe in a preRender listener', () => {
  const uniformState = new Cesium.UniformState();
  const scene = {
    preRender: new Cesium.Event(),
    context: {
      uniformState,
      drawingBufferWidth: 1280,
      drawingBufferHeight: 720,
    },
  };
  const probe = () => {
    uniformState.viewport = new Cesium.BoundingRectangle(0, 0, 1, 1);
  };
  const stop = resetViewportBeforeRender(scene);
  const seen = [];
  scene.preRender.addEventListener((s, time) => seen.push([s, time]));
  // A listener added later, that probes, still runs before the reset.
  scene.preRender.addEventListener(probe);
  probe();
  scene.preRender.raiseEvent(scene, 'now');
  assert.deepEqual(
    seen,
    [[scene, 'now']],
    'listeners get what they always got',
  );
  const { x, y, width, height } = uniformState.viewport;
  assert.deepEqual([x, y, width, height], [0, 0, 1280, 720]);
  scene.context.drawingBufferWidth = 640;
  scene.preRender.raiseEvent(scene, 'later');
  assert.equal(
    uniformState.viewport.width,
    640,
    'a resized canvas is followed',
  );
  stop();
  scene.preRender.raiseEvent(scene, 'after');
  assert.equal(uniformState.viewport.width, 1, 'stopped, Cesium’s own again');
});

test('the first viewer on a phone caps primitive geometry workers for the page; a desktop keeps Cesium’s', () => {
  const cesiums = Cesium.TaskProcessor.prototype.scheduleTask;
  const hadMedia = globalThis.matchMedia;
  // Node has no DOM: the viewer fails to build, after the cap is set.
  const build = () => {
    try {
      createApplicationViewer({ container: {}, creditContainer: {} });
    } catch {
      // Expected without a document.
    }
  };
  try {
    globalThis.matchMedia = (query) => ({
      matches: query === '(any-pointer: fine)',
    });
    build();
    assert.equal(
      Cesium.TaskProcessor.prototype.scheduleTask,
      cesiums,
      'a desktop',
    );
    globalThis.matchMedia = (query) => ({
      matches: query === '(pointer: coarse)',
    });
    build();
    const capped = Cesium.TaskProcessor.prototype.scheduleTask;
    assert.notEqual(capped, cesiums, 'a phone');
    build();
    assert.equal(
      Cesium.TaskProcessor.prototype.scheduleTask,
      capped,
      'once a page',
    );
  } finally {
    Cesium.TaskProcessor.prototype.scheduleTask = cesiums;
    globalThis.matchMedia = hadMedia;
  }
});

test('the first viewer has Cesium keep the buffers it reads back, once for the page', () => {
  const build = () => {
    try {
      createApplicationViewer({ container: {}, creditContainer: {} });
    } catch {
      // Expected without a document.
    }
  };
  build();
  const kept = Cesium.Buffer.prototype.getBufferData;
  assert.notEqual(kept, CESIUM_GET_BUFFER_DATA);
  build();
  assert.equal(Cesium.Buffer.prototype.getBufferData, kept, 'once a page');
});
