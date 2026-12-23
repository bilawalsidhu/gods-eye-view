/**
 * The Cesium port's follow over a widget-shaped host: Cesium's own
 * `trackedEntity` setter semantics (one change event per value, release to
 * the world frame) on a headless camera, with `preUpdate` stepped by hand.
 * The follow itself, frame after frame, is the browser conformance run's.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createCesiumCamera } from './camera.js';
import { holdFollowZoom, pickThroughFollowHelper } from './follow.js';

function trackingHost({ now } = {}) {
  const { scene, camera } = headlessCamera();
  for (const name of ['preUpdate', 'postUpdate', 'preRender', 'postRender'])
    scene[name] = new Cesium.Event();
  scene.requestRender = () => {};
  scene.screenSpaceCameraController = {
    inertiaZoom: 0.8,
    minimumZoomDistance: 1,
  };
  const entities = new Cesium.EntityCollection();
  const changed = new Cesium.Event();
  let tracked;
  const widget = {
    scene,
    camera,
    entities,
    clock: { currentTime: Cesium.JulianDate.fromDate(new Date(0)) },
    trackedEntityChanged: changed,
    get trackedEntity() {
      return tracked;
    },
    // Cesium's setter: a change event per new value, and a release to the
    // world frame without moving the eye.
    set trackedEntity(value) {
      if (tracked === value) return;
      tracked = value;
      if (!value) camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      changed.raiseEvent(value);
    },
  };
  // Removing the tracked entity ends the tracking, as Cesium's does.
  entities.collectionChanged.addEventListener((_c, _added, removed) => {
    if (removed.includes(tracked)) widget.trackedEntity = undefined;
  });
  const part = createCesiumCamera({
    scene,
    camera,
    widget,
    report: (error) => {
      throw error;
    },
    ...(now ? { now } : {}),
  });
  return { widget, scene, camera, port: part.port, dispose: part.dispose };
}

const AUSTIN = Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 1000);
const target = (key, extra = {}) => ({
  key,
  position: () => ({ x: AUSTIN.x, y: AUSTIN.y, z: AUSTIN.z }),
  frame: 'enu',
  viewFrom: { x: 0, y: -800, z: 400 },
  ...extra,
});

test('follow announces each change once and keeps one helper entity', () => {
  const h = trackingHost();
  const seen = [];
  h.port.on('followChanged', () => seen.push(h.port.followed?.key ?? null));
  const a = target('a');
  const b = target('b');
  h.port.follow(a);
  assert.equal(h.port.followed, a);
  h.port.follow(b);
  assert.equal(h.port.followed, b);
  assert.equal(h.widget.entities.values.length, 1, 'the old helper is gone');
  h.port.follow(null);
  assert.equal(h.port.followed, null);
  assert.equal(h.widget.entities.values.length, 0);
  assert.deepEqual(seen, ['a', 'b', null]);
  h.dispose();
});

test('tracking set elsewhere ends the follow', () => {
  const h = trackingHost();
  h.port.follow(target('a'));
  const other = h.widget.entities.add({ position: AUSTIN });
  h.widget.trackedEntity = other;
  assert.equal(h.port.followed, null);
  assert.deepEqual(
    h.widget.entities.values,
    [other],
    'the helper went with it',
  );
  h.dispose();
});

test('an ENU follow frames exactly at viewFrom, scaled up to its minimum range', () => {
  const h = trackingHost();
  h.port.follow(
    target('a', { viewFrom: { x: 0, y: -60, z: 80 }, minRange: 150 }),
  );
  assert.equal(h.port.followFramed, false);
  assert.equal(h.port.followOffset.get(), null);
  h.scene.preUpdate.raiseEvent(h.scene);
  assert.equal(h.port.followFramed, true);
  const offset = h.port.followOffset.get();
  assert.ok(Math.abs(Math.hypot(offset.x, offset.y, offset.z) - 150) < 1e-6);
  assert.ok(Math.abs(offset.y / offset.z - -60 / 80) < 1e-9, 'same bearing');
  const eye = h.camera.positionWC;
  assert.ok(Math.abs(Cesium.Cartesian3.distance(eye, AUSTIN) - 150) < 1e-6);
  h.dispose();
});

test('within minRange the eye is put back, and the offset can be set', () => {
  const h = trackingHost();
  h.port.follow(target('a', { minRange: 150 }));
  h.scene.preUpdate.raiseEvent(h.scene);
  // A programmatic zoom past the floor, as the controller's would not.
  h.camera.zoomIn(Cesium.Cartesian3.magnitude(h.camera.position) - 20);
  h.scene.preUpdate.raiseEvent(h.scene);
  const range = Cesium.Cartesian3.magnitude(h.camera.position);
  assert.ok(Math.abs(range - 150) < 1e-6, `range ${range}`);
  h.port.followOffset.set({ x: 0, y: -2000, z: 1000 });
  const offset = h.port.followOffset.get();
  assert.deepEqual(
    [offset.x, offset.y, offset.z].map(Math.round),
    [0, -2000, 1000],
  );
  h.dispose();
});

test('a follow with a minimum range holds the zoom floor and stops coasting', () => {
  const h = trackingHost();
  const controller = h.scene.screenSpaceCameraController;
  h.port.follow(target('a', { minRange: 150 }));
  assert.equal(controller.inertiaZoom, 0);
  assert.equal(controller.minimumZoomDistance, 150);
  h.port.follow(target('b'));
  assert.equal(controller.inertiaZoom, 0.8, 'restored for a follow without');
  assert.equal(controller.minimumZoomDistance, 1);
  h.dispose();
});

test('zoom floors from several owners take the highest, and restore last', () => {
  const controller = { inertiaZoom: 0.5, minimumZoomDistance: 10 };
  const a = {};
  const b = {};
  const releaseA = holdFollowZoom(controller, a, 150);
  const releaseB = holdFollowZoom(controller, b, 400);
  assert.equal(controller.minimumZoomDistance, 400);
  releaseB();
  assert.equal(controller.minimumZoomDistance, 150);
  assert.equal(controller.inertiaZoom, 0);
  releaseA();
  releaseA();
  assert.deepEqual(controller, { inertiaZoom: 0.5, minimumZoomDistance: 10 });
});

test('dispose ends a follow it still has', () => {
  const h = trackingHost();
  h.port.follow(target('a'));
  h.dispose();
  assert.equal(h.widget.trackedEntity, undefined);
  assert.equal(h.widget.entities.values.length, 0);
});

test('a camera without entity tracking cannot follow', () => {
  const { scene, camera } = headlessCamera();
  for (const name of ['postUpdate']) scene[name] = new Cesium.Event();
  const { port } = createCesiumCamera({ scene, camera, report: () => {} });
  assert.throws(() => port.follow(target('a')), /cannot follow/);
  assert.equal(port.followed, null);
  assert.equal(port.followOffset.get(), null);
});

test('Cesium frames from viewFrom put out to the minimum range too', () => {
  const h = trackingHost();
  h.port.follow(
    target('a', { viewFrom: { x: 0, y: -60, z: 80 }, boundingRadius: 500 }),
  );
  const [helper] = h.widget.entities.values;
  const v = helper.viewFrom.getValue(h.widget.clock.currentTime);
  assert.ok(Math.abs(Cesium.Cartesian3.magnitude(v) - 500) < 1e-6);
  h.dispose();
});

test('targets are asked for their position at sub-millisecond scene time', () => {
  const h = trackingHost();
  const asked = [];
  h.port.follow(
    target('a', {
      position: (t) => {
        asked.push(t);
        return { x: AUSTIN.x, y: AUSTIN.y, z: AUSTIN.z };
      },
    }),
  );
  const [helper] = h.widget.entities.values;
  const at = Cesium.JulianDate.fromDate(new Date(Date.UTC(2026, 10, 6)));
  helper.position.getValue(at);
  helper.position.getValue(Cesium.JulianDate.addSeconds(at, 0.0005, at));
  assert.equal(asked.at(-2), Date.UTC(2026, 10, 6));
  assert.ok(Math.abs(asked.at(-1) - asked.at(-2) - 0.5) < 1e-6);
  h.dispose();
});

test('a target without a position gives up framing after two seconds of drawn frames', () => {
  let at = 0;
  const h = trackingHost({ now: () => at });
  const controller = h.scene.screenSpaceCameraController;
  h.port.follow(target('a', { position: () => null, minRange: 150 }));
  // 240 frames a second: a second of them is 240 frames, past the 120 a
  // fixed frame count would wait, and not yet the wait.
  for (let i = 0; i < 240; i++) {
    h.scene.preUpdate.raiseEvent(h.scene);
    at += 1000 / 240;
  }
  assert.equal(controller.inertiaZoom, 0, 'still waiting');
  // A parked scene's gap counts at most one step, so it does not end it.
  at += 60_000;
  h.scene.preUpdate.raiseEvent(h.scene);
  assert.equal(controller.inertiaZoom, 0, 'still waiting after a gap');
  for (let i = 0; i < 200; i++) {
    at += 1000 / 240;
    h.scene.preUpdate.raiseEvent(h.scene);
  }
  assert.equal(controller.inertiaZoom, 0, 'still waiting');
  at += 100;
  h.scene.preUpdate.raiseEvent(h.scene);
  assert.equal(h.port.followFramed, false);
  assert.equal(controller.inertiaZoom, 0.8, 'the zoom hold let go');
  assert.equal(h.port.followed?.key, 'a', 'Cesium still tracks it');
  h.dispose();
});

test('followChanged fires only when what is followed changes', () => {
  const h = trackingHost();
  let count = 0;
  h.port.on('followChanged', () => (count += 1));
  h.port.follow(null);
  // A layer tracking an entity of its own, while the port follows nothing.
  const other = h.widget.entities.add({ position: AUSTIN });
  h.widget.trackedEntity = other;
  h.widget.trackedEntity = undefined;
  assert.equal(count, 0);
  h.port.follow(target('a'));
  assert.equal(count, 1);
  // The helper removed from outside ends the follow, announced once.
  h.widget.entities.removeAll();
  assert.equal(h.port.followed, null);
  assert.equal(count, 2);
  h.dispose();
});

test('an autodetected follow is framed once Cesium tracks its helper', () => {
  const h = trackingHost();
  h.port.follow(target('a', { frame: 'autodetect' }));
  h.scene.preUpdate.raiseEvent(h.scene);
  assert.equal(h.port.followFramed, false);
  const [helper] = h.widget.entities.values;
  // Cesium's EntityView, as CesiumWidget builds it once the sphere is ready.
  h.widget._entityView = { entity: helper };
  h.scene.preUpdate.raiseEvent(h.scene);
  assert.equal(h.port.followFramed, true);
  h.dispose();
});

test('a pick of the helper is a pick of the target’s drawn entity', () => {
  const h = trackingHost();
  const drawn = h.widget.entities.add({ position: AUSTIN });
  h.port.follow(target('a', { entity: drawn }));
  const helper = h.widget.entities.values.find((e) => e !== drawn);
  const primitive = {};
  assert.deepEqual(pickThroughFollowHelper({ id: helper, primitive }), {
    id: drawn,
    primitive,
  });
  h.port.follow(target('b'));
  const bare = h.widget.entities.values.find((e) => e !== drawn);
  assert.equal(pickThroughFollowHelper({ id: bare }), undefined);
  const other = { id: drawn };
  assert.equal(pickThroughFollowHelper(other), other);
  assert.equal(pickThroughFollowHelper(undefined), undefined);
  h.dispose();
});

/** A tracking host whose controller runs `input` on the camera each frame. */
function liftHost(options) {
  const h = trackingHost(options);
  let input = null;
  const controller = h.scene.screenSpaceCameraController;
  const ownUpdate = function () {
    input?.(h.camera);
    input = null;
  };
  controller.update = ownUpdate;
  return {
    ...h,
    controller,
    ownUpdate,
    /** One frame in Cesium's order: input, then the scene's updates. */
    frame(onInput = null) {
      input = onInput;
      controller.update();
      h.scene.preUpdate.raiseEvent(h.scene);
      h.scene.postUpdate.raiseEvent(h.scene);
    },
    /** How far above the middle the target is, in canvas heights. */
    shownLift() {
      const eye = h.camera;
      const to = Cesium.Cartesian3.subtract(
        AUSTIN,
        eye.positionWC,
        new Cesium.Cartesian3(),
      );
      return (
        Cesium.Cartesian3.dot(to, eye.upWC) /
        Cesium.Cartesian3.dot(to, eye.directionWC) /
        Math.tan(eye.frustum.fovy / 2) /
        2
      );
    },
  };
}
const nearly = (actual, expected, tolerance, what) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}: ${actual}, not ${expected}`,
  );
const nearlyVec = (a, b, tolerance, what) =>
  nearly(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), 0, tolerance, what);

test('a lift shows the target above the middle from the eye the user has', () => {
  const h = liftHost();
  h.port.follow(target('a'));
  h.frame();
  nearly(h.shownLift(), 0, 1e-9, 'in the middle');
  const eye = Cesium.Cartesian3.clone(h.camera.positionWC);
  const offset = h.port.followOffset.get();
  h.port.followLift = 0.3;
  for (let i = 0; i < 3; i++) {
    h.frame();
    nearly(h.shownLift(), 0.3, 1e-9, `lifted, frame ${i}`);
  }
  nearlyVec(h.camera.positionWC, eye, 1e-6, 'the eye');
  nearlyVec(h.port.followOffset.get(), offset, 1e-9, 'the offset');
  h.port.followLift = 0;
  h.frame();
  nearly(h.shownLift(), 0, 1e-9, 'back in the middle');
  for (const bad of [-0.1, 0.5, Number.NaN])
    assert.throws(() => (h.port.followLift = bad), RangeError);
  h.dispose();
});

test('the user zooms and orbits a lifted follow as one without a lift', () => {
  const plain = liftHost();
  const lifted = liftHost();
  for (const h of [plain, lifted]) {
    h.port.follow(target('a', { minRange: 150 }));
    h.frame();
  }
  lifted.port.followLift = 0.3;
  const gestures = [
    (camera) => camera.zoomIn(200),
    (camera) => camera.rotateRight(0.4),
    (camera) => camera.rotateUp(-0.3),
    (camera) => camera.zoomOut(500),
    // In to the close-range limit and past it, over several frames.
    ...Array(6).fill((camera) => camera.zoomIn(250)),
    null,
  ];
  for (const [i, gesture] of gestures.entries()) {
    plain.frame(gesture);
    lifted.frame(gesture);
    nearlyVec(
      lifted.port.followOffset.get(),
      plain.port.followOffset.get(),
      1e-6,
      `offset after gesture ${i}`,
    );
    nearly(lifted.shownLift(), 0.3, 1e-9, `lift after gesture ${i}`);
  }
  plain.dispose();
  lifted.dispose();
});

test('close up, code that only reads the camera between frames leaves the lift alone', () => {
  const h = liftHost();
  h.port.follow(target('a', { viewFrom: { x: 90, y: -310, z: 170 } }));
  h.port.followLift = 0.3;
  h.frame();
  const offset = h.port.followOffset.get();
  for (let i = 0; i < 60; i++) {
    // Cesium reads its heading and pitch by moving the camera into the eye's
    // own frame and back, which can change the last bits of where it is.
    assert.ok(Number.isFinite(h.camera.heading + h.camera.pitch));
    // An orbit frame's axes are not quite square: there the eye comes back
    // further off than rounding puts it.
    h.camera.position.x += 2e-3;
    h.camera.direction.x += 2e-9;
    h.frame();
    nearly(h.shownLift(), 0.3, 1e-6, `frame ${i}`);
  }
  nearlyVec(h.port.followOffset.get(), offset, 1e-4, 'the offset');
  h.dispose();
});

test('an offset set between frames holds, and a followed thing let go stays on screen', () => {
  const h = liftHost();
  h.port.follow(target('a'));
  h.port.followLift = 0.3;
  h.frame();
  h.port.followOffset.set({ x: 0, y: -2000, z: 1000 });
  h.frame();
  nearlyVec(
    h.port.followOffset.get(),
    { x: 0, y: -2000, z: 1000 },
    1e-6,
    'the offset',
  );
  nearly(h.shownLift(), 0.3, 1e-9, 'lifted from there');
  // Let go before the lift of a frame is drawn, and between frames.
  h.controller.update();
  h.port.follow(null);
  nearly(h.shownLift(), 0.3, 1e-9, 'let go during a frame');
  h.frame();
  nearly(h.shownLift(), 0.3, 1e-9, 'and the frame after');
  h.dispose();
  assert.equal(h.controller.update, h.ownUpdate, 'the controller as it was');
});

test('a transition brings the target to the lifted place without a jump', () => {
  let at = 0;
  const h = liftHost({ now: () => at });
  h.port.followLift = 0.3;
  h.port.follow(target('a', { transitionS: 1 }));
  let last = null;
  for (; at <= 1100; at += 50) {
    h.frame();
    const shown = h.shownLift();
    if (at >= 900 && last !== null)
      nearly(shown, last, 0.02, `the step at ${at} ms`);
    last = shown;
  }
  assert.equal(h.port.followFramed, true);
  nearly(last, 0.3, 1e-9, 'arrived');
  h.dispose();
});
