import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { acquireCameraInput } from './cameraInput.js';
import {
  coastToInertia,
  controllerDefaults,
  createCesiumControls,
  inertiaToCoast,
} from './cameraControls.js';
import { holdFollowZoom } from './follow.js';

const { WHEEL, PINCH, RIGHT_DRAG, LEFT_DRAG } = Cesium.CameraEventType;
const { CTRL, SHIFT } = Cesium.KeyboardEventModifier;

/** A controller with Cesium's defaults. */
const sceneWithController = () => ({
  screenSpaceCameraController: { ...controllerDefaults(), enableInputs: true },
});

test('settings read and write the controller', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls, dispose } = createCesiumControls({ scene });
  assert.equal(controls.enableTilt, true);
  controls.enableTilt = false;
  controls.enableRotate = false;
  controls.enableZoom = false;
  assert.deepEqual(
    [c.enableTilt, c.enableRotate, c.enableZoom],
    [false, false, false],
  );
  assert.equal(controls.minDistance, 1);
  assert.equal(controls.maxDistance, Infinity);
  controls.minDistance = 20;
  controls.maxDistance = 4e7;
  assert.deepEqual([c.minimumZoomDistance, c.maximumZoomDistance], [20, 4e7]);
  assert.equal(controls.zoomFactor, 5);
  controls.zoomFactor = 15;
  assert.equal(c.zoomFactor, 15);
  dispose();
});

test('coast is Cesium inertia as decay seconds', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  assert.ok(Math.abs(controls.coast.drag - 0.4) < 1e-9, 'spin 0.9 is 0.4 s');
  assert.ok(Math.abs(controls.coast.zoom - 0.2) < 1e-9, 'zoom 0.8 is 0.2 s');
  assert.ok(Object.isFrozen(controls.coast));
  controls.coast = { drag: 0.25, zoom: 0 };
  assert.ok(Math.abs(c.inertiaSpin - 0.84) < 1e-12);
  assert.equal(c.inertiaTranslate, c.inertiaSpin);
  assert.equal(c.inertiaZoom, 1, 'a coast of 0 is no inertia');
  assert.equal(controls.coast.zoom, 0);
  assert.throws(() => (controls.coast = { drag: -1, zoom: 0 }), TypeError);
  assert.throws(() => (controls.coast = { drag: 1 }), TypeError);
  for (const s of [0.01, 0.2, 0.4, 3])
    assert.ok(Math.abs(inertiaToCoast(coastToInertia(s)) - s) < 1e-12);
});

test('a follow’s zoom hold composes with the zoom settings', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  const owner = {};
  const release = holdFollowZoom(c, owner, 150);
  assert.equal(c.minimumZoomDistance, 150);
  assert.equal(controls.minDistance, 1, 'reads the controller’s own floor');
  assert.ok(Math.abs(controls.coast.zoom - 0.2) < 1e-9);
  controls.minDistance = 500;
  assert.equal(c.minimumZoomDistance, 500, 'a higher floor applies at once');
  controls.minDistance = 30;
  assert.equal(c.minimumZoomDistance, 150, 'the follow’s floor still holds');
  controls.coast = { drag: 0.4, zoom: 0.5 };
  assert.equal(c.inertiaZoom, 0, 'zoom coasting stays off while following');
  controls.coast = { drag: 0.4, zoom: 0 };
  assert.equal(c.inertiaZoom, 1, 'a coast of 0 is not lengthened by a follow');
  controls.coast = { drag: 0.4, zoom: 0.5 };
  release();
  assert.equal(c.minimumZoomDistance, 30, 'the follow gives back the new one');
  assert.ok(Math.abs(controls.coast.zoom - 0.5) < 1e-9);
});

test('collision is the controller’s collision switch', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  assert.equal(controls.collision, 'both');
  controls.collision = 'none';
  assert.equal(c.enableCollisionDetection, false);
  assert.equal(controls.collision, 'none');
  controls.collision = 'terrain';
  assert.equal(c.enableCollisionDetection, true);
  assert.equal(controls.collision, 'terrain');
  c.enableCollisionDetection = false;
  assert.equal(controls.collision, 'none', 'follows a direct write');
  assert.throws(() => (controls.collision = 'water'), TypeError);
});

test('pitchRange keeps its upper end as the tilt limit', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  assert.deepEqual(controls.pitchRange, [-Math.PI / 2, Math.PI / 2]);
  controls.pitchRange = [-1.2, -0.1];
  assert.deepEqual(controls.pitchRange, [-1.2, -0.1]);
  assert.ok(Math.abs(c.maximumTiltAngle - (Math.PI / 2 - 0.1)) < 1e-12);
  controls.pitchRange = [-Math.PI / 2, Math.PI / 2];
  assert.equal(c.maximumTiltAngle, undefined, 'unrestricted again');
  c.maximumTiltAngle = Math.PI / 2;
  assert.deepEqual(controls.pitchRange, [-Math.PI / 2, 0], 'a direct write');
  assert.throws(() => (controls.pitchRange = [0.5, 0.1]), RangeError);
  assert.throws(() => (controls.pitchRange = [NaN, 0]), RangeError);
});

test('zoomInputs name the zoom bindings and keep unnamed ones', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  assert.deepEqual(controls.zoomInputs, ['rightDrag', 'wheel', 'pinch']);
  const odd = { eventType: LEFT_DRAG, modifier: SHIFT };
  c.zoomEventTypes = [...c.zoomEventTypes, odd];
  controls.zoomInputs = ['wheel', 'ctrlWheel', 'wheel'];
  assert.deepEqual(c.zoomEventTypes, [
    odd,
    WHEEL,
    { eventType: WHEEL, modifier: CTRL },
  ]);
  assert.deepEqual(controls.zoomInputs, ['wheel', 'ctrlWheel']);
  c.zoomEventTypes = PINCH;
  assert.deepEqual(controls.zoomInputs, ['pinch'], 'a single binding');
  c.zoomEventTypes = undefined;
  assert.deepEqual(controls.zoomInputs, []);
  assert.throws(() => (controls.zoomInputs = ['scroll']), TypeError);
});

test('ctrlWheel relays trackpad pinches while it is bound, and not after', () => {
  const scene = sceneWithController();
  const relays = [];
  const { controls, dispose } = createCesiumControls({
    scene,
    widget: { container: {} },
    pinchRelay: () => {
      relays.push('on');
      return () => relays.push('off');
    },
  });
  controls.zoomInputs = ['wheel', 'ctrlWheel'];
  controls.zoomInputs = ['ctrlWheel', 'pinch'];
  assert.deepEqual(relays, ['on'], 'installed once');
  controls.zoomInputs = ['wheel'];
  assert.deepEqual(relays, ['on', 'off']);
  controls.zoomInputs = ['ctrlWheel'];
  dispose();
  controls.zoomInputs = ['ctrlWheel'];
  assert.deepEqual(relays, ['on', 'off', 'on', 'off'], 'none after dispose');
});

test('a controller that already binds Ctrl+wheel relays pinches from the start', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  c.zoomEventTypes = [WHEEL, { eventType: WHEEL, modifier: CTRL }];
  const relays = [];
  const { dispose } = createCesiumControls({
    scene,
    widget: { container: {} },
    pinchRelay: () => {
      relays.push('on');
      return () => relays.push('off');
    },
  });
  assert.deepEqual(relays, ['on']);
  dispose();
  assert.deepEqual(relays, ['on', 'off']);
});

test('suspend shares the scene’s holds with other users', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls, dispose } = createCesiumControls({ scene });
  const other = acquireCameraInput(scene);
  assert.equal(controls.enabled, true);
  const drag = other.suspend('drag');
  assert.equal(controls.enabled, false, 'another user’s hold counts');
  const mine = controls.suspend('cockpit');
  drag();
  assert.equal(controls.enabled, false);
  assert.equal(c.enableInputs, false);
  mine();
  mine();
  assert.equal(controls.enabled, true);
  // Cesium's own flights write enableInputs off and on.
  c.enableInputs = false;
  assert.equal(controls.enabled, false, 'off while Cesium has input off');
  c.enableInputs = true;
  controls.suspend('left out');
  dispose();
  assert.equal(other.enabled, true, 'dispose gives back this port’s holds');
  other.release();
  assert.equal(c.enableInputs, true);
});

test('reading enabled leaves the controller’s enableInputs alone', () => {
  const scene = sceneWithController();
  const c = scene.screenSpaceCameraController;
  const { controls } = createCesiumControls({ scene });
  assert.equal(controls.enabled, true);
  assert.equal(
    Object.getOwnPropertyDescriptor(c, 'enableInputs').value,
    true,
    'still a plain property',
  );
  c.enableInputs = false;
  assert.equal(controls.enabled, false);
});

test('a scene without a controller still has settings', () => {
  const { controls } = createCesiumControls({ scene: {} });
  assert.equal(controls.enabled, true);
  const release = controls.suspend('x');
  assert.equal(controls.enabled, false);
  release();
  controls.zoomFactor = 9;
  assert.equal(controls.zoomFactor, 9);
  assert.deepEqual(controls.zoomInputs, ['rightDrag', 'wheel', 'pinch']);
});

test('keepEarthFramed installs the zoom-out guard, which placing commands cancel', () => {
  const scene = { ...sceneWithController(), preRender: {}, requestRender() {} };
  const widget = { scene, camera: {}, canvas: {} };
  const commands = new Set();
  const installed = [];
  const { controls, dispose } = createCesiumControls({
    scene,
    widget,
    onCommand: (cb) => (commands.add(cb), () => commands.delete(cb)),
    zoomOutGuard(viewer, { subscribeCameraHandoff }) {
      const guard = { viewer, cancels: 0, released: false };
      const off = subscribeCameraHandoff(() => (guard.cancels += 1));
      installed.push(guard);
      return () => {
        guard.released = true;
        off();
      };
    },
  });
  assert.equal(controls.keepEarthFramed, false);
  controls.keepEarthFramed = true;
  controls.keepEarthFramed = true;
  assert.equal(installed.length, 1, 'installed once');
  assert.equal(installed[0].viewer, widget);
  // A held key's step views do not cancel it; a flight does.
  for (const cb of commands) cb({ kind: 'setView' });
  assert.equal(installed[0].cancels, 0);
  for (const cb of commands) cb({ kind: 'flyTo' });
  assert.equal(installed[0].cancels, 1);
  controls.keepEarthFramed = false;
  assert.equal(installed[0].released, true);
  assert.equal(commands.size, 0);
  controls.keepEarthFramed = true;
  dispose();
  assert.equal(installed[1].released, true, 'released on dispose');
});

test('keepEarthFramed only reads back without a controller to guard', () => {
  const { controls } = createCesiumControls({ scene: {} });
  controls.keepEarthFramed = true;
  assert.equal(controls.keepEarthFramed, true);
});

test('northLocked installs the north-lock guard, handles setView handoff & polar unlock, and requires postUpdate', () => {
  // Without postUpdate, northLocked only reads back and does not install.
  const withoutPost = {
    ...sceneWithController(),
    preRender: {},
    requestRender() {},
  };
  let installedWithoutPost = 0;
  const noPost = createCesiumControls({
    scene: withoutPost,
    widget: { scene: withoutPost, camera: {}, canvas: {} },
    northLockGuard() {
      installedWithoutPost += 1;
      return () => {};
    },
  });
  noPost.controls.northLocked = true;
  assert.equal(noPost.controls.northLocked, true);
  assert.equal(installedWithoutPost, 0);
  noPost.dispose();

  const scene = {
    ...sceneWithController(),
    preRender: {},
    postUpdate: {},
    requestRender() {},
  };
  const widget = { scene, camera: {}, canvas: {} };
  const commands = new Set();
  const installed = [];
  const { controls, dispose } = createCesiumControls({
    scene,
    widget,
    onCommand: (cb) => (commands.add(cb), () => commands.delete(cb)),
    northLockGuard(viewer, { subscribeCameraHandoff, onPolarUnlock }) {
      const guard = {
        viewer,
        cancels: 0,
        released: false,
        onPolarUnlock,
      };
      const off = subscribeCameraHandoff(() => (guard.cancels += 1));
      installed.push(guard);
      return () => {
        guard.released = true;
        off();
      };
    },
  });
  assert.equal(controls.northLocked, false);
  controls.northLocked = true;
  controls.northLocked = true;
  assert.equal(installed.length, 1, 'installed once');
  assert.equal(installed[0].viewer, widget);
  // Both setView and flyTo hand off cleanly so stale inertia never overwrites setView.
  for (const cb of commands) cb({ kind: 'setView' });
  assert.equal(installed[0].cancels, 1);
  for (const cb of commands) cb({ kind: 'flyTo' });
  assert.equal(installed[0].cancels, 2);
  // Polar unlock callback turns northLocked off and tears down guard.
  installed[0].onPolarUnlock();
  assert.equal(controls.northLocked, false);
  assert.equal(installed[0].released, true);
  // Re-enable and dispose cleans up.
  controls.northLocked = true;
  assert.equal(installed.length, 2);
  dispose();
  assert.equal(installed[1].released, true, 'released on dispose');
});

test('installNorthLockGuard holds heading on 70N 3000km diagonal tilt, preserves pinch zoom, handles setView, and unlocks at pole', async () => {
  const { installNorthLockGuard } = await import('./northLockGuard.js');
  const preRender = new Cesium.Event();
  const postUpdate = new Cesium.Event();
  const canvas = { clientWidth: 1280, clientHeight: 720 };
  const controller = {
    enableInputs: true,
    tiltEventTypes: [
      Cesium.CameraEventType.MIDDLE_DRAG,
      Cesium.CameraEventType.PINCH,
    ],
    lookEventTypes: [
      {
        eventType: Cesium.CameraEventType.LEFT_DRAG,
        modifier: Cesium.KeyboardEventModifier.SHIFT,
      },
    ],
  };
  const scene = {
    mode: Cesium.SceneMode.SCENE3D,
    mapProjection: new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84),
    canvas,
    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,
    screenSpaceCameraController: controller,
    preRender,
    postUpdate,
    requestRender() {},
  };
  const camera = new Cesium.Camera(scene);
  const pivot = Cesium.Cartesian3.fromDegrees(10, 70, 0);
  camera.lookAt(
    pivot,
    new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), 3_000_000),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  assert.ok(
    camera.pickEllipsoid(
      new Cesium.Cartesian2(640, 360),
      Cesium.Ellipsoid.WGS84,
    ),
    'fixture exercises real ellipsoid pivot pick',
  );
  const startHeading = camera.heading;

  // Fake aggregator so we can drive exact gestures into the real Cesium camera.
  let activeEvent = null;
  const aggregator = {
    isMoving: (type, modifier) =>
      Boolean(
        activeEvent &&
        activeEvent.type === type &&
        activeEvent.modifier === modifier,
      ),
    getMovement: () => activeEvent?.movement,
    reset() {
      activeEvent = null;
    },
    destroy() {},
  };
  let handoffCb = null;
  let polarUnlocks = 0;
  const dispose = installNorthLockGuard(
    { scene, camera, canvas },
    {
      createAggregator: () => aggregator,
      subscribeCameraHandoff: (cb) => {
        handoffCb = cb;
        return () => {
          handoffCb = null;
        };
      },
      onPolarUnlock: () => {
        polarUnlocks += 1;
      },
    },
  );

  // 1. Diagonal tilt at 70N, 3000 km: heading residual must stay < 0.05 deg.
  activeEvent = {
    type: Cesium.CameraEventType.MIDDLE_DRAG,
    modifier: undefined,
    movement: {
      startPosition: { x: 640, y: 360 },
      endPosition: { x: 740, y: 300 },
    },
  };
  camera.lookAt(
    pivot,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(28),
      Cesium.Math.toRadians(-35),
      3_000_000,
    ),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  preRender.raiseEvent();
  const residualDeg = Math.abs(
    Cesium.Math.toDegrees(
      Cesium.Math.negativePiToPi(camera.heading - startHeading),
    ),
  );
  assert.ok(
    residualDeg < 0.05,
    `70N 3000km diagonal tilt heading residual ${residualDeg.toFixed(4)} deg`,
  );

  // 2. Pure horizontal tilt leaves position and orientation untouched.
  const beforeHoriz = Cesium.Cartesian3.clone(camera.positionWC);
  activeEvent = {
    type: Cesium.CameraEventType.MIDDLE_DRAG,
    modifier: undefined,
    movement: {
      startPosition: { x: 640, y: 360 },
      endPosition: { x: 760, y: 360 },
    },
  };
  camera.lookAt(
    pivot,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(20),
      Cesium.Math.toRadians(-35),
      3_000_000,
    ),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  preRender.raiseEvent();
  assert.ok(
    Cesium.Cartesian3.distance(camera.positionWC, beforeHoriz) < 1,
    'pure horizontal tilt restored position',
  );

  // 3. Simultaneous pinch zoom + twist (dy === 0, distance changed) preserves zoom & blocks yaw.
  const rangeBeforePinch = Cesium.Cartesian3.distance(camera.positionWC, pivot);
  activeEvent = {
    type: Cesium.CameraEventType.PINCH,
    modifier: undefined,
    movement: {
      distance: {
        startPosition: { x: 0, y: 100 },
        endPosition: { x: 0, y: 180 },
      },
      angleAndHeight: {
        startPosition: { x: 640, y: 360 },
        endPosition: { x: 700, y: 360 },
      },
    },
  };
  camera.lookAt(
    pivot,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(18),
      Cesium.Math.toRadians(-35),
      2_200_000,
    ),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  preRender.raiseEvent();
  const rangeAfterPinch = Cesium.Cartesian3.distance(camera.positionWC, pivot);
  assert.ok(
    rangeAfterPinch < rangeBeforePinch - 500_000,
    `pinch zoom preserved (${rangeBeforePinch} -> ${rangeAfterPinch})`,
  );
  assert.ok(
    Math.abs(Cesium.Math.negativePiToPi(camera.heading - startHeading)) < 1e-3,
    'pinch twist blocked while zooming',
  );

  // 4. Programmatic setView handoff fires BEFORE setView applies: even with
  // horizontal input before the next render, the new 10° lon placement stands.
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(0, 40, 2_000_000),
    orientation: {
      heading: 0,
      pitch: Cesium.Math.toRadians(-45),
      roll: 0,
    },
  });
  preRender.raiseEvent();
  handoffCb?.();
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(10, 40, 2_000_000),
    orientation: {
      heading: Cesium.Math.toRadians(45),
      pitch: Cesium.Math.toRadians(-45),
      roll: 0,
    },
  });
  activeEvent = {
    type: Cesium.CameraEventType.MIDDLE_DRAG,
    modifier: undefined,
    movement: {
      startPosition: { x: 640, y: 360 },
      endPosition: { x: 700, y: 360 },
    },
  };
  preRender.raiseEvent();
  assert.ok(
    Math.abs(
      Cesium.Math.toDegrees(camera.positionCartographic.longitude) - 10,
    ) < 0.5,
    'pre-setView handoff did not roll back longitude to 0°',
  );
  assert.ok(
    Math.abs(Cesium.Math.toDegrees(camera.heading) - 45) < 0.1,
    'handoff preserved programmatic setView heading',
  );

  // 4b. Across-pole pivot (82°S, 3000 km) with negative secant gain converges < 0.05°.
  const southPivot = Cesium.Cartesian3.fromDegrees(10, -82, 0);
  handoffCb?.();
  camera.lookAt(
    southPivot,
    new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), 3_000_000),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  preRender.raiseEvent();
  const southStart = camera.heading;
  activeEvent = {
    type: Cesium.CameraEventType.MIDDLE_DRAG,
    modifier: undefined,
    movement: {
      startPosition: { x: 640, y: 360 },
      endPosition: { x: 680, y: 310 },
    },
  };
  camera.lookAt(
    southPivot,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(3),
      Cesium.Math.toRadians(-35),
      3_000_000,
    ),
  );
  camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  preRender.raiseEvent();
  const southErrDeg = Math.abs(
    Cesium.Math.toDegrees(
      Cesium.Math.negativePiToPi(camera.heading - southStart),
    ),
  );
  assert.ok(
    southErrDeg < 0.05,
    `82S 3000km diagonal tilt heading residual ${southErrDeg.toFixed(4)} deg`,
  );

  // 5. Crossing >= 86N triggers polar unlock callback.
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(0, 87, 1_000_000),
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
  });
  activeEvent = {
    type: Cesium.CameraEventType.LEFT_DRAG,
    modifier: undefined,
    movement: {
      startPosition: { x: 640, y: 360 },
      endPosition: { x: 640, y: 320 },
    },
  };
  preRender.raiseEvent();
  assert.equal(polarUnlocks, 1, 'polar unlock fired past 86N');

  dispose();
});

test('zoomAnchor installs the anchored wheel zoom while it is set', () => {
  const scene = { ...sceneWithController(), preRender: {}, requestRender() {} };
  const widget = { scene, camera: {}, canvas: {} };
  const installed = [];
  const { controls, dispose } = createCesiumControls({
    scene,
    widget,
    anchoredZoom(viewer, { anchor, controller }) {
      const zoom = { viewer, anchor, controller, released: false };
      installed.push(zoom);
      return () => {
        zoom.released = true;
      };
    },
  });
  assert.equal(controls.zoomAnchor, null);
  const target = { position: { x: 1, y: 2, z: 3 } };
  const provider = () => target;
  controls.zoomAnchor = provider;
  controls.zoomAnchor = provider;
  assert.equal(installed.length, 1, 'installed once');
  assert.equal(installed[0].viewer, widget);
  assert.equal(installed[0].controller, scene.screenSpaceCameraController);
  assert.equal(installed[0].anchor(), target);
  assert.throws(() => (controls.zoomAnchor = 'plane'), TypeError);
  controls.zoomAnchor = null;
  assert.equal(installed[0].released, true);
  controls.zoomAnchor = provider;
  assert.equal(installed.length, 2);
  dispose();
  assert.equal(installed[1].released, true);
});
