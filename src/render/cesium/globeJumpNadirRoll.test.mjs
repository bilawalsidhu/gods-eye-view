import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createCesiumPorts } from './ports.js';
import { bindRenderer } from '../rendererOf.js';
import { createStubRenderer } from '../stub/index.js';
import { installGlobeInViewRecovery } from '../../app/globeInViewRecovery.js';
import { globeOutOfFrame } from '../../globeInView.js';
import {
  globeJumpActive,
  startGlobeJump,
  stopGlobeJump,
} from '../../globeJump.js';

function port(now) {
  const { scene } = headlessCamera();
  for (const name of ['preUpdate', 'postUpdate', 'preRender', 'postRender'])
    scene[name] = new Cesium.Event();
  scene.primitives = { add() {}, remove() {} };
  scene.requestRender = () => {};
  const ports = createCesiumPorts(
    { scene, clock: { currentTime: Cesium.JulianDate.now() } },
    { capabilities: new Set(), now },
  );
  return { ports, scene };
}
const angle = (a, b) => {
  const d = a.x * b.x + a.y * b.y + a.z * b.z;
  const n = Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z);
  return (Math.acos(Math.min(1, Math.max(-1, d / n))) * 180) / Math.PI;
};

test('a far jump leaves a rolled near-nadir view where it was at time zero', () => {
  const { ports } = port();
  const stub = createStubRenderer();
  const viewer = {};
  // The stub supplies frames and canvas; the camera is Cesium's port.
  bindRenderer(viewer, { ...stub, camera: ports.camera });
  const camera = ports.camera;
  camera.setView({
    destination: { lon: 2.35, lat: 48.85, height: 600 },
    orientation: {
      heading: 0,
      pitch: Cesium.Math.toRadians(-88),
      roll: Cesium.Math.toRadians(90),
    },
  });
  const before = camera.pose();
  const win = {
    performance: { now: () => 0 },
    matchMedia: () => ({ matches: false }),
  };
  const jump = startGlobeJump(
    viewer,
    { lon: 37.62, lat: 55.75, height: 800 },
    { win },
  );
  assert.ok(jump);
  const after = camera.pose();
  try {
    assert.ok(
      angle(before.direction, after.direction) < 1e-3,
      `direction moved ${angle(before.direction, after.direction)} deg`,
    );
    assert.ok(
      angle(before.up, after.up) < 1e-3,
      `up moved ${angle(before.up, after.up)} deg`,
    );
  } finally {
    camera.cancelFlight();
  }
});

test('the globe-in-view recovery leaves a jump between far places alone', () => {
  let now = 0;
  const { ports, scene } = port(() => now);
  scene.postUpdate.raiseEvent();
  const viewer = {};
  bindRenderer(viewer, { ...createStubRenderer(), camera: ports.camera });
  ports.camera.setView({
    destination: { lon: 2.35, lat: 48.85, height: 20_000_000 },
    orientation: { heading: 0, pitch: 0, roll: 0 },
  });
  assert.ok(globeOutOfFrame(ports.camera.pose()));
  const dispose = installGlobeInViewRecovery(viewer, {
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const calls = [];
  try {
    const jump = startGlobeJump(
      viewer,
      { lon: 37.62, lat: 55.75, height: 800 },
      {
        onCancel: () => calls.push('cancel'),
      },
    );
    assert.ok(jump);
    // The port measures moveEnd after 500 ms with a stationary eye.
    const events = [];
    ports.camera.on('moveEnd', () => events.push('moveEnd'));
    scene.postUpdate.raiseEvent();
    now += 501;
    scene.postUpdate.raiseEvent();
    assert.deepEqual(events, ['moveEnd']);
    assert.equal(globeJumpActive(), true);
    assert.deepEqual(calls, []);
  } finally {
    stopGlobeJump();
    dispose();
  }
});
