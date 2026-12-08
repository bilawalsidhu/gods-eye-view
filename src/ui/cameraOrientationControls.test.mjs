import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  OBLIQUE_PITCH,
  STRAIGHT_DOWN_PITCH,
  bindCameraOrientationControls,
  createCameraOrientationAnimator,
  hasExplicitNonZeroHeading,
  pickViewTarget,
  readCameraTargetFrame,
} from './cameraOrientationControls.js';
import { NavigationController } from './navigationController.js';
import { bindRenderer, findCamera } from '../render/rendererOf.js';
import {
  createCesiumQuery,
  queryCapabilities,
} from '../render/cesium/query.js';
import {
  bindFakeCesiumCamera,
  followEntity,
  followedEntity,
} from '../testSupport/fakeCameraPort.mjs';
import { entityFollowTarget } from '../data/followed.js';
import { fakeSceneFrame } from '../testSupport/fakeCesiumScene.mjs';
import { entityRecord } from '../data/entityRecords.js';

/**
 * Bind the camera, query and frame ports over a viewer double, as the
 * renderer does: the Cesium query port over its scene, and the frame
 * phases from the scene's own events.
 */
function withPorts(viewer, { frames = true } = {}) {
  return bindFakeCesiumCamera(viewer, {
    query: createCesiumQuery({
      scene: viewer.scene,
      camera: viewer.camera,
      draw: { sets: new Map(), version: () => 0 },
      capabilities: new Set(queryCapabilities(viewer.scene)),
    }),
    ...(frames ? { frame: fakeSceneFrame(viewer) } : {}),
  });
}

/** Coordinates only, as the query port answers. */
const plain = (p) => ({ x: p.x, y: p.y, z: p.z });

function createViewer({ cameraPosition, target, pickPosition = null } = {}) {
  const calls = [];
  const changed = new Cesium.Event();
  const surface = target || Cesium.Cartesian3.fromDegrees(0, 0, 0);
  const position = cameraPosition || Cesium.Cartesian3.fromDegrees(0, 0, 1_000);
  const camera = {
    positionWC: position,
    directionWC: new Cesium.Cartesian3(-1, 0, 0),
    upWC: new Cesium.Cartesian3(0, 0, 1),
    heading: Cesium.Math.toRadians(90),
    changed,
    pickEllipsoid: () => surface,
    getPickRay: () => new Cesium.Ray(),
    lookAt(targetValue, offset) {
      calls.push({ type: 'lookAt', target: targetValue, offset });
    },
    lookAtTransform(transform) {
      calls.push({ type: 'lookAtTransform', transform });
    },
    setView(view) {
      calls.push({ type: 'setView', view });
    },
  };
  const viewer = {
    camera,
    scene: {
      canvas: { clientWidth: 1_200, clientHeight: 800 },
      pickPositionSupported: Boolean(pickPosition),
      pickPosition: pickPosition || (() => null),
      globe: { pick: () => surface },
      requestRender: () => calls.push({ type: 'requestRender' }),
    },
  };
  return { viewer: withPorts(viewer), calls, target: surface };
}

/** Turn the camera about its view target at once (no easing). */
function orient(viewer, destination) {
  const frame = readCameraTargetFrame(viewer);
  return (
    Boolean(frame) &&
    createCameraOrientationAnimator(viewer, { duration: 0 }).animate(frame, {
      heading: frame.heading,
      pitch: frame.pitch,
      ...destination,
    })
  );
}

/**
 * Record what the controls publish as the globe actions store keeps it:
 * `state` is the latest, and `publishes` counts the changes.
 */
function recorder() {
  const bar = {
    state: null,
    publishes: 0,
    publish(state) {
      if (
        bar.state?.tilted === state.tilted &&
        bar.state?.heading === state.heading &&
        bar.state?.northLocked === state.northLocked &&
        bar.state?.blockedPulse === state.blockedPulse
      )
        return;
      bar.state = state;
      bar.publishes += 1;
    },
  };
  return bar;
}

/**
 * A real Cesium camera attached to a minimal offscreen scene.
 *
 * The fake above records what lookAt was asked for but never moves, so it
 * cannot show whether a frame written into the camera reads back as the same
 * frame. These cases need the production math on both sides.
 */
function createRealCamera() {
  const scene = {
    canvas: { clientWidth: 1200, clientHeight: 800, width: 1200, height: 800 },
    drawingBufferWidth: 1200,
    drawingBufferHeight: 800,
    mapProjection: new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84),
    globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
    mapMode2D: Cesium.MapMode2D.INFINITE_SCROLL,
    // setView converts a world-space direction/up pair into the local frame
    // only in 3D, and the camera derives heading/pitch the same way, so the
    // scene mode is load-bearing here rather than decoration.
    mode: Cesium.SceneMode.SCENE3D,
    pixelRatio: 1,
  };
  const camera = new Cesium.Camera(scene);
  scene.camera = camera;
  return { camera, scene };
}

/**
 * A viewer whose center pick is a fixed ground point and whose camera is
 * real. Without `frames` it has no frame loop, so orientation changes land
 * at once rather than easing.
 */
function createRealViewer(target, { frames = true } = {}) {
  const { camera, scene } = createRealCamera();
  scene.pickPositionSupported = false;
  scene.pickPosition = () => null;
  scene.globe.pick = () => target;
  scene.requestRender = () => {};
  // The binding drives the needle from the scene's per-frame signal, not from
  // `camera.changed`, so the fixture has to carry one.
  scene.preRender = new Cesium.Event();
  camera.getPickRay = () => new Cesium.Ray();
  // Cesium's entity tracking, without entities of its own: the camera port
  // follows on a tracking widget of the fake's.
  const viewer = {
    camera,
    scene,
    trackedEntityChanged: new Cesium.Event(),
    entities: {},
  };
  return { viewer: withPorts(viewer, { frames }), target };
}

/** Place a real camera in an orbit around `target` and release the frame. */
function orbit(viewer, target, headingDeg, pitchRad, range) {
  viewer.camera.lookAt(
    target,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(headingDeg),
      pitchRad,
      range,
    ),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
}

const AUSTIN_GROUND = Cesium.Cartesian3.fromDegrees(-97.7431, 30.2672, 0);

test('a heading written into a real camera reads back as the same heading', () => {
  // One oblique heading per quadrant, plus the cardinals, at pitches a user
  // reaches with the tilt control.
  for (const headingDeg of [0, 30, 90, 135, 180, 225, 270, 315, 350]) {
    for (const pitchDeg of [-25, -40, -65]) {
      const { viewer } = createRealViewer(AUSTIN_GROUND);
      viewer.camera.lookAt(
        AUSTIN_GROUND,
        new Cesium.HeadingPitchRange(
          Cesium.Math.toRadians(headingDeg),
          Cesium.Math.toRadians(pitchDeg),
          4000,
        ),
      );
      viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

      const frame = readCameraTargetFrame(viewer);
      assert.ok(frame, `no frame at ${headingDeg}/${pitchDeg}`);
      const readDeg = Cesium.Math.toDegrees(frame.heading);
      assert.ok(
        Math.abs(((readDeg - headingDeg + 540) % 360) - 180) < 0.01,
        `heading ${headingDeg} deg at pitch ${pitchDeg} read back as ${readDeg.toFixed(2)} deg`,
      );
      assert.ok(
        Math.abs(Cesium.Math.toDegrees(frame.pitch) - pitchDeg) < 0.01,
        `pitch ${pitchDeg} read back as ${Cesium.Math.toDegrees(frame.pitch).toFixed(2)}`,
      );
      assert.ok(Math.abs(frame.range - 4000) < 1, `range ${frame.range}`);
    }
  }
});

test('north-up really points a real camera north from every quadrant', () => {
  for (const headingDeg of [30, 135, 225, 315]) {
    const { viewer } = createRealViewer(AUSTIN_GROUND);
    viewer.camera.lookAt(
      AUSTIN_GROUND,
      new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(headingDeg),
        Cesium.Math.toRadians(-40),
        4000,
      ),
    );
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    assert.equal(
      orient(viewer, { heading: 0 }),
      true,
      `reset failed at ${headingDeg}`,
    );
    const after = readCameraTargetFrame(viewer);
    assert.ok(after, `no frame after reset at ${headingDeg}`);
    const readDeg = Cesium.Math.toDegrees(after.heading);
    assert.ok(
      Math.min(readDeg, 360 - readDeg) < 0.01,
      `north-up from ${headingDeg} deg left the camera at ${readDeg.toFixed(2)} deg`,
    );
    assert.ok(
      Math.abs(Cesium.Math.toDegrees(after.pitch) + 40) < 0.01,
      'north-up must not change the pitch',
    );
    assert.ok(
      Math.abs(after.range - 4000) < 1,
      'north-up must not change the range',
    );
  }
});

test('tilt moves a real camera between the two pitches and keeps target and range', () => {
  const { viewer } = createRealViewer(AUSTIN_GROUND);
  viewer.camera.lookAt(
    AUSTIN_GROUND,
    new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(215),
      STRAIGHT_DOWN_PITCH,
      3000,
    ),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

  assert.equal(orient(viewer, { pitch: OBLIQUE_PITCH }), true);
  const tilted = readCameraTargetFrame(viewer);
  assert.ok(Math.abs(tilted.pitch - OBLIQUE_PITCH) < 1e-6);
  assert.ok(Math.abs(tilted.range - 3000) < 1, `range ${tilted.range}`);
  assert.ok(
    Math.abs(Cesium.Math.toDegrees(tilted.heading) - 215) < 0.01,
    'tilt must not rotate the map',
  );

  // Releasing the orbit frame must leave the camera pointing at the same
  // ground, not merely standing in the right place.
  const toTarget = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.subtract(
      AUSTIN_GROUND,
      viewer.camera.positionWC,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  const offBy = Cesium.Math.toDegrees(
    Math.acos(
      Cesium.Math.clamp(
        Cesium.Cartesian3.dot(viewer.camera.directionWC, toTarget),
        -1,
        1,
      ),
    ),
  );
  assert.ok(
    offBy < 0.05,
    `camera points ${offBy.toFixed(2)} deg away from its target`,
  );

  assert.equal(orient(viewer, { pitch: STRAIGHT_DOWN_PITCH }), true);
  const down = readCameraTargetFrame(viewer);
  assert.ok(Math.abs(down.pitch - STRAIGHT_DOWN_PITCH) < 1e-6);
  assert.ok(Math.abs(down.range - 3000) < 1);
});

test('tilt alternates at globe range, not only at map range', () => {
  // The canonical full-globe view. The camera's own pitch here is tens of
  // degrees away from the orbit pitch, so a control reading the camera would
  // command oblique twice in a row and the map would never come back level.
  for (const range of [3_000, 250_000, 18_000_000]) {
    const { viewer } = createRealViewer(AUSTIN_GROUND, { frames: false });
    orbit(viewer, AUSTIN_GROUND, 0, STRAIGHT_DOWN_PITCH, range);
    const bar = recorder();
    const controls = bindCameraOrientationControls({
      viewer,
      publish: bar.publish,
      runNavigation: (_noun, navigate) => navigate(),
    });
    const pitch = () => readCameraTargetFrame(viewer).pitch;

    controls.tilt();
    assert.equal(bar.state.tilted, true, `first click at ${range} m must tilt`);
    assert.ok(Math.abs(pitch() - OBLIQUE_PITCH) < 1e-6);
    controls.tilt();
    assert.equal(
      bar.state.tilted,
      false,
      `second click at ${range} m must level (camera pitch reads ${Cesium.Math.toDegrees(viewer.camera.pitch).toFixed(1)} deg)`,
    );
    assert.ok(Math.abs(pitch() - STRAIGHT_DOWN_PITCH) < 1e-6);
    controls.tilt();
    assert.equal(
      bar.state.tilted,
      true,
      `third click at ${range} m must tilt again`,
    );
    assert.ok(Math.abs(pitch() - OBLIQUE_PITCH) < 1e-6);
    controls.destroy();
  }
});

test('the button shows the state the next click will produce, at every range', () => {
  for (const range of [3_000, 18_000_000]) {
    const { viewer } = createRealViewer(AUSTIN_GROUND, { frames: false });
    orbit(viewer, AUSTIN_GROUND, 0, STRAIGHT_DOWN_PITCH, range);
    const bar = recorder();
    const controls = bindCameraOrientationControls({
      viewer,
      publish: bar.publish,
      runNavigation: (_noun, navigate) => navigate(),
    });

    assert.equal(
      bar.state.tilted,
      false,
      `straight down at ${range} m must not read as tilted`,
    );
    controls.tilt();
    assert.equal(
      bar.state.tilted,
      true,
      `after one click at ${range} m the button must read tilted`,
    );
    // And the exact refresh that runs when the camera settles must agree.
    controls.refreshTilt();
    assert.equal(
      bar.state.tilted,
      true,
      `the settled state at ${range} m must agree with the commanded one`,
    );
    controls.destroy();
  }
});

test('the needle follows a rotation too small for the camera-changed threshold', () => {
  const { viewer } = createRealViewer(AUSTIN_GROUND);
  orbit(viewer, AUSTIN_GROUND, 0, Cesium.Math.toRadians(-80), 5_000);
  const bar = recorder();
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  assert.equal(bar.state.heading, 0);

  // Ten degrees is far below Cesium's default percentageChanged, so
  // `camera.changed` may never fire for it; the per-frame signal must.
  let changedFired = 0;
  viewer.camera.changed.addEventListener(() => {
    changedFired += 1;
  });
  orbit(viewer, AUSTIN_GROUND, 10, Cesium.Math.toRadians(-80), 5_000);
  viewer.scene.preRender.raiseEvent();
  assert.equal(
    bar.state.heading,
    10,
    `needle must follow a 10 degree rotation (camera.changed fired ${changedFired} time(s))`,
  );

  orbit(viewer, AUSTIN_GROUND, 13, Cesium.Math.toRadians(-80), 5_000);
  viewer.scene.preRender.raiseEvent();
  assert.equal(bar.state.heading, 13);
  controls.destroy();
});

test('north-up indicator follows real heading including the 360-degree seam', () => {
  const { viewer } = createRealViewer(AUSTIN_GROUND);
  const bar = recorder();
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  for (const [heading, active] of [
    [0, true],
    [15, false],
    [359.8, true],
    [359, false],
    [360, true],
    [90, false],
  ]) {
    orbit(viewer, AUSTIN_GROUND, heading, Cesium.Math.toRadians(-80), 5_000);
    viewer.scene.preRender.raiseEvent();
    assert.equal(bar.state.heading === 0, active, `heading ${heading}`);
  }
  controls.destroy();
});

test('a settled camera publishes no change, and teardown releases every signal', () => {
  const { viewer } = createRealViewer(AUSTIN_GROUND);
  orbit(viewer, AUSTIN_GROUND, 0, Cesium.Math.toRadians(-80), 5_000);
  const bar = recorder();
  const preRenderBefore = viewer.scene.preRender.numberOfListeners;
  const moveEndBefore = viewer.camera.moveEnd.numberOfListeners;
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  assert.equal(viewer.scene.preRender.numberOfListeners, preRenderBefore + 1);
  assert.equal(viewer.camera.moveEnd.numberOfListeners, moveEndBefore + 1);

  bar.publishes = 0;
  for (let i = 0; i < 60; i += 1) viewer.scene.preRender.raiseEvent();
  assert.equal(
    bar.publishes,
    0,
    '60 frames of a settled camera publish no change',
  );

  orbit(viewer, AUSTIN_GROUND, 47, Cesium.Math.toRadians(-80), 5_000);
  viewer.scene.preRender.raiseEvent();
  assert.ok(bar.publishes > 0, 'a rotated camera updates the needle');
  bar.publishes = 0;
  for (let i = 0; i < 20; i += 1) viewer.scene.preRender.raiseEvent();
  assert.equal(bar.publishes, 0, 'and then goes quiet again');

  controls.destroy();
  assert.equal(viewer.scene.preRender.numberOfListeners, preRenderBefore);
  assert.equal(viewer.camera.moveEnd.numberOfListeners, moveEndBefore);
  bar.publishes = 0;
  orbit(viewer, AUSTIN_GROUND, 120, Cesium.Math.toRadians(-80), 5_000);
  viewer.scene.preRender.raiseEvent();
  viewer.camera.moveEnd.raiseEvent();
  controls.tilt();
  assert.equal(bar.publishes, 0, 'a destroyed binding publishes nothing');
});

test('a sky-facing camera yields no frame and both actions decline', () => {
  const { camera, scene } = createRealCamera();
  scene.pickPositionSupported = false;
  scene.pickPosition = () => null;
  scene.globe.pick = () => undefined;
  scene.requestRender = () => {};
  // 1000 km up, looking above the horizon: no ray from the centre meets
  // the ellipsoid.
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 1_000_000),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(30), roll: 0 },
  });
  const viewer = withPorts({ camera, scene });

  assert.equal(readCameraTargetFrame(viewer), null);
  const toasts = [];
  const controls = bindCameraOrientationControls({
    viewer,
    publish() {},
    runNavigation: (_noun, navigate) => navigate(),
    showToast: (text) => toasts.push(text),
  });
  controls.tilt();
  controls.northUp();
  assert.deepEqual(toasts, []);
  controls.destroy();
});

test('center picking prefers terrain over the ellipsoid and falls through an invalid depth hit', () => {
  const invalid = new Cesium.Cartesian3(Number.NaN, 0, 0);
  const terrain = Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 400);
  const sea = Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 0);
  const { viewer } = createViewer({ pickPosition: () => invalid });
  viewer.scene.globe.pick = () => terrain;
  viewer.camera.pickEllipsoid = () => sea;
  assert.deepEqual(
    pickViewTarget(viewer),
    plain(terrain),
    'the rendered ground wins over sea level',
  );

  viewer.scene.globe.pick = () => null;
  assert.deepEqual(
    pickViewTarget(viewer),
    plain(sea),
    'the ellipsoid still answers when nothing is under the cursor',
  );
});

test('target frame identifies a straight-down camera in local ENU space', () => {
  const { viewer } = createViewer();
  const frame = readCameraTargetFrame(viewer);
  assert.ok(frame);
  assert.ok(Math.abs(frame.pitch - Cesium.Math.toRadians(-90)) < 0.001);
  assert.ok(frame.range > 999 && frame.range < 1_001);
  assert.equal(frame.heading, Cesium.Math.toRadians(90));
});

test('tilt preserves the picked target and range while choosing oblique pitch', () => {
  const { viewer, calls, target } = createViewer();
  const before = readCameraTargetFrame(viewer);
  assert.equal(orient(viewer, { pitch: OBLIQUE_PITCH }), true);
  const lookAt = calls.find((call) => call.type === 'lookAt');
  assert.ok(Cesium.Cartesian3.equals(lookAt.target, target));
  assert.equal(lookAt.offset.range, before.range);
  assert.equal(lookAt.offset.pitch, OBLIQUE_PITCH);
  assert.ok(calls.some((call) => call.type === 'lookAtTransform'));
  assert.ok(calls.some((call) => call.type === 'setView'));
});

test('north-up preserves target pitch and range', () => {
  const { viewer, calls } = createViewer();
  const before = readCameraTargetFrame(viewer);
  assert.equal(orient(viewer, { heading: 0 }), true);
  const lookAt = calls.find((call) => call.type === 'lookAt');
  assert.equal(lookAt.offset.heading, 0);
  assert.equal(lookAt.offset.pitch, before.pitch);
  assert.equal(lookAt.offset.range, before.range);
});

test('bindings route both controls and release every listener on destroy', () => {
  const { viewer } = createViewer();
  const bar = recorder();
  const navigations = [];
  const toasts = [];
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation(noun, navigate) {
      navigations.push(noun);
      return navigate();
    },
    showToast: (message) => toasts.push(message),
  });

  controls.tilt();
  controls.northUp();
  assert.deepEqual(navigations, ['camera', 'camera']);
  assert.deepEqual(toasts, ['Tilted view', 'North up']);
  // The button shows the state the click just commanded, not a re-measurement.
  assert.equal(bar.state.tilted, true);
  assert.equal(bar.state.heading, 90);

  viewer.camera.heading = -1e-12;
  controls.sync();
  assert.equal(bar.state.heading, 0);

  controls.destroy();
  controls.tilt();
  assert.deepEqual(navigations, ['camera', 'camera']);
  assert.equal(STRAIGHT_DOWN_PITCH, Cesium.Math.toRadians(-89));
});

for (const [label, altitude, range] of [
  ['aircraft', 10000, 1500],
  ['satellite', 400000, 1500000],
  ['high satellite', 35786000, 3000000],
]) {
  test(`${label}: animated tilt and north retain a moving EntityView`, (t) => {
    // Use Cesium's built-in TEME fallback without fetching Earth-orientation data.
    t.mock.method(
      Cesium.Transforms,
      'computeFixedToIcrfMatrix',
      () => undefined,
    );
    let target = Cesium.Cartesian3.fromDegrees(-97, 30, altitude);
    const { viewer } = createRealViewer(target);
    viewer.scene.preUpdate = new Cesium.Event();
    viewer.clock = { currentTime: Cesium.JulianDate.now() };
    const entity = new Cesium.Entity({
      position: new Cesium.CallbackPositionProperty(() => target, false),
      trackingReferenceFrame: Cesium.TrackingReferenceFrame.ENU,
    });
    entityRecord(entity).displayPosition = () => target;
    followEntity(viewer, entity);
    const follow = new Cesium.EntityView(entity, viewer.scene);
    follow.update(viewer.clock.currentTime);
    viewer.camera.lookAt(
      target,
      new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(350),
        OBLIQUE_PITCH,
        range,
      ),
    );
    let time = 0;
    const animator = createCameraOrientationAnimator(viewer, {
      now: () => time,
      duration: 1000,
    });
    for (const pitch of [STRAIGHT_DOWN_PITCH, OBLIQUE_PITCH]) {
      const frame = readCameraTargetFrame(viewer);
      animator.animate(frame, { heading: 0, pitch });
      for (const step of [0, 100, 500, 900, 1000]) {
        time = (pitch === STRAIGHT_DOWN_PITCH ? 0 : 1000) + step;
        target = Cesium.Cartesian3.fromDegrees(
          -97 + time / 100000,
          30,
          altitude,
        );
        follow.update(viewer.clock.currentTime);
        const transform = Cesium.Matrix4.clone(viewer.camera.transform);
        viewer.scene.preUpdate.raiseEvent();
        assert.equal(followedEntity(viewer), entity);
        assert.ok(
          Cesium.Matrix4.equalsEpsilon(
            viewer.camera.transform,
            transform,
            1e-8,
          ),
        );
        const actual = readCameraTargetFrame(viewer);
        const eased = Cesium.EasingFunction.CUBIC_IN_OUT(step / 1000);
        assert.ok(
          Math.abs(actual.pitch - Cesium.Math.lerp(frame.pitch, pitch, eased)) <
            1e-6,
        );
        assert.ok(Math.abs(actual.range - range) < 1e-5);
      }
      assert.equal(viewer.scene.preUpdate.numberOfListeners, 0);
    }
    target = Cesium.Cartesian3.fromDegrees(-96, 31, altitude);
    follow.update(viewer.clock.currentTime);
    assert.equal(followedEntity(viewer), entity);
    assert.ok(Math.abs(readCameraTargetFrame(viewer).range - range) < 1e-5);
  });
}

test('orientation animation cancels on replacement and explicit cancellation', () => {
  const { viewer } = createRealViewer(Cesium.Cartesian3.fromDegrees(0, 0));
  orbit(viewer, Cesium.Cartesian3.fromDegrees(0, 0), 90, OBLIQUE_PITCH, 1000);
  viewer.scene.preUpdate = new Cesium.Event();
  const animator = createCameraOrientationAnimator(viewer);
  const frame = readCameraTargetFrame(viewer);
  animator.animate(frame, { heading: 0, pitch: STRAIGHT_DOWN_PITCH });
  animator.animate(frame, { heading: 0, pitch: OBLIQUE_PITCH });
  assert.equal(viewer.scene.preUpdate.numberOfListeners, 1);
  followEntity(viewer, {});
  viewer.scene.preUpdate.raiseEvent();
  assert.equal(viewer.scene.preUpdate.numberOfListeners, 0);
  followEntity(viewer, null);
  animator.animate(frame, { heading: 0, pitch: STRAIGHT_DOWN_PITCH });
  animator.cancel();
  assert.equal(viewer.scene.preUpdate.numberOfListeners, 0);
});

test('orientation navigation preserves follow and selection; new navigation cancels animation', () => {
  const calls = [];
  const entity = {};
  const viewer = {};
  bindRenderer(viewer, {
    camera: {
      cancelFlight: () => calls.push('cancel-flight'),
      // The camera follows `entity`.
      followed: entityFollowTarget(entity, {}),
      follow(target) {
        this.followed = target;
      },
      on: () => () => {},
    },
  });
  let cockpit = false;
  const navigation = new NavigationController({
    viewer,
    tracking: {},
    isCockpitActive: () => cockpit,
    cancelOrientation: () => calls.push('cancel-orientation'),
    cancelShareSelection: () => calls.push('clear-selection'),
    interruptCameraMotion: () => calls.push('interrupt-motion'),
    stopOrbit: () => calls.push('stop-orbit'),
    showToast: () => calls.push('toast'),
  });
  assert.equal(
    navigation.runOrientation('camera', () => 'animated'),
    'animated',
  );
  assert.equal(followedEntity(viewer), entity);
  assert.deepEqual(calls, [
    'cancel-orientation',
    'interrupt-motion',
    'stop-orbit',
    'cancel-flight',
  ]);
  calls.length = 0;
  navigation._stampNavigation({ cancelPendingSelection: false });
  assert.deepEqual(calls, ['cancel-orientation']);
  calls.length = 0;
  cockpit = true;
  assert.equal(
    navigation.runOrientation('camera', () =>
      assert.fail('cockpit should refuse'),
    ),
    false,
  );
  assert.deepEqual(calls, ['toast']);
});

test('rapid tilt presses reverse direction and north-up keeps the requested tilt', (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const target = Cesium.Cartesian3.fromDegrees(0, 0);
  const { viewer } = createRealViewer(target);
  orbit(viewer, target, 90, OBLIQUE_PITCH, 1000);
  viewer.scene.preUpdate = new Cesium.Event();
  const bar = recorder();
  let controls;
  controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => {
      controls.cancel();
      return navigate();
    },
  });
  controls.tilt();
  controls.tilt();
  assert.equal(bar.state.tilted, true);
  controls.tilt();
  controls.northUp();
  assert.equal(viewer.scene.preUpdate.numberOfListeners, 1);
  time = 650;
  viewer.scene.preUpdate.raiseEvent();
  const frame = readCameraTargetFrame(viewer);
  assert.ok(Math.abs(frame.pitch - STRAIGHT_DOWN_PITCH) < 1e-6);
  assert.ok(Math.abs(frame.heading) < 1e-6);
  controls.destroy();
  assert.equal(viewer.scene.preUpdate.numberOfListeners, 0);
});

/** Attach a writable `controls.northLocked` flag to a test viewer's camera port. */
function enableNorthLockOnViewer(viewer) {
  const camera = findCamera(viewer);
  if (!camera?.controls) throw new Error('camera port not bound');
  camera.controls.northLocked = false;
  return camera.controls;
}

test('compass starts unlocked by default, runs 3-state single-click machine with 350ms snap double-click guard, Shift+N direct toggle, one-shot northUp, persistence, and 600ms blocked pulse', (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const storeMap = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  });

  const target = Cesium.Cartesian3.fromDegrees(0, 0);
  const { viewer } = createRealViewer(target);
  const cameraControls = enableNorthLockOnViewer(viewer);
  orbit(viewer, target, 90, OBLIQUE_PITCH, 1000);
  viewer.scene.preUpdate = new Cesium.Event();
  const bar = recorder();
  const toasts = [];
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
    showToast: (msg) => toasts.push(msg),
  });

  // Starts UNLOCKED by default on Explore launch.
  assert.equal(cameraControls.northLocked, false);
  assert.equal(controls.northLocked, false);
  assert.equal(bar.state.northLocked, false);
  assert.equal(bar.state.heading, 90);

  // State A (rotated & unlocked): single click eases smoothly to North (350ms) and STAYS UNLOCKED.
  controls.toggleNorthLock();
  assert.deepEqual(toasts, ['North up']);
  assert.equal(cameraControls.northLocked, false);
  // Rapid second click mid-snap (at 150ms) MUST be ignored so fast double-click cannot lock.
  time = 150;
  viewer.scene.preUpdate.raiseEvent();
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, false);
  assert.deepEqual(toasts, ['North up']);
  // Complete the 350ms snap: camera reaches North, STILL UNLOCKED!
  time = 360;
  viewer.scene.preUpdate.raiseEvent();
  assert.ok(Math.abs(readCameraTargetFrame(viewer).heading) < 1e-6);
  assert.equal(cameraControls.northLocked, false);
  assert.equal(bar.state.northLocked, false);

  // State B (already North-up at click time & unlocked): click LOCKS North and persists preference!
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, true);
  assert.equal(controls.northLocked, true);
  assert.equal(bar.state.northLocked, true);
  assert.equal(storeMap.get('gev:north-locked'), '1');
  assert.deepEqual(toasts, ['North up', 'North locked']);

  // State C (locked): click UNLOCKS without moving camera and clears persisted preference.
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, false);
  assert.equal(controls.northLocked, false);
  assert.equal(bar.state.northLocked, false);
  assert.equal(storeMap.has('gev:north-locked'), false);
  assert.deepEqual(toasts, ['North up', 'North locked', 'Rotation unlocked']);

  // Voice/omnibar/N one-shot northUp() NEVER auto-latches lock when unlocked.
  orbit(viewer, target, 60, OBLIQUE_PITCH, 1000);
  controls.northUp();
  time = 1200;
  viewer.scene.preUpdate.raiseEvent();
  assert.ok(Math.abs(readCameraTargetFrame(viewer).heading) < 1e-6);
  assert.equal(cameraControls.northLocked, false, 'northUp stays unlocked');

  // Shift+N direct toggle (toggleNorthLockDirect) snaps rotated camera & locks on completion,
  // never locking or toasting 'North locked' if cancelled mid-snap.
  orbit(viewer, target, 80, OBLIQUE_PITCH, 1000);
  controls.toggleNorthLockDirect();
  time = 1350;
  viewer.scene.preUpdate.raiseEvent();
  controls.cancel();
  assert.equal(cameraControls.northLocked, false);
  assert.equal(
    toasts.filter((m) => m === 'North locked').length,
    1,
    'cancelled Shift+N snap never toasted North locked',
  );
  controls.toggleNorthLockDirect();
  time = 1800;
  viewer.scene.preUpdate.raiseEvent();
  assert.ok(Math.abs(readCameraTargetFrame(viewer).heading) < 1e-6);
  assert.equal(cameraControls.northLocked, true);
  assert.equal(storeMap.get('gev:north-locked'), '1');
  assert.equal(toasts.filter((m) => m === 'North locked').length, 2);

  // Persisted preference restores locked state on a fresh bind.
  controls.destroy();
  const controls2 = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  assert.equal(cameraControls.northLocked, true, 'restored persisted lock');
  controls2.destroy();
  assert.equal(cameraControls.northLocked, false);
});

test('north-lock yields to Follow, Cockpit, Scene playback, counted external holds, polar unlock, and non-zero share headings', () => {
  const target = Cesium.Cartesian3.fromDegrees(0, 0);
  const { viewer } = createRealViewer(target, { frames: false });
  const cameraControls = enableNorthLockOnViewer(viewer);
  orbit(viewer, target, 0, OBLIQUE_PITCH, 1000);
  const bar = recorder();
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  assert.equal(cameraControls.northLocked, false, 'starts unlocked');
  // Lock via State B click (already north-up).
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, true);

  // Overlapping counted holds (e.g., Auto-Tour + Story) stay yielded until all release.
  const releaseTour = controls.suspendNorthLock('hosted-tour');
  assert.equal(cameraControls.northLocked, false);
  assert.equal(bar.state.northLocked, false);
  const releaseStory = controls.suspendNorthLock('story');
  releaseTour();
  assert.equal(cameraControls.northLocked, false, 'second hold still active');
  releaseStory();
  assert.equal(cameraControls.northLocked, true, 'restored after last hold');
  assert.equal(bar.state.northLocked, true);

  // Follow automatically yields, and ending follow restores Explore lock (easing back if rotated).
  const entity = new Cesium.Entity({
    id: 'tracked-1',
    position: target,
  });
  followEntity(viewer, entity);
  assert.equal(cameraControls.northLocked, false);
  assert.equal(bar.state.northLocked, false);
  followEntity(viewer, null);
  assert.equal(cameraControls.northLocked, true);
  assert.equal(bar.state.northLocked, true);

  // Controller-initiated polar unlock syncs back into UI state.
  cameraControls.northLocked = false;
  controls.sync();
  assert.equal(controls.northLocked, false);
  assert.equal(bar.state.northLocked, false);

  // Relock (State B at 0°), then test explicit non-zero share heading detection & unlock.
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, true);
  assert.equal(hasExplicitNonZeroHeading(0), false);
  assert.equal(hasExplicitNonZeroHeading(360), false);
  assert.equal(hasExplicitNonZeroHeading(0.25), true);
  assert.equal(hasExplicitNonZeroHeading(47), true);
  assert.equal(hasExplicitNonZeroHeading(undefined), false);
  controls.unlockNorthLock();
  assert.equal(cameraControls.northLocked, false);
  assert.equal(bar.state.northLocked, false);

  controls.destroy();
});

test('toggleNorthLock falls back to in-place yaw when center ray misses Earth (State A resets unlocked, State B locks)', () => {
  const { camera, scene } = createRealCamera();
  scene.pickPositionSupported = false;
  scene.pickPosition = () => null;
  scene.globe.pick = () => undefined;
  scene.requestRender = () => {};
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 1_000_000),
    orientation: {
      heading: Cesium.Math.toRadians(65),
      pitch: Cesium.Math.toRadians(20),
      roll: 0,
    },
  });
  const viewer = withPorts({ camera, scene }, { frames: false });
  const cameraControls = enableNorthLockOnViewer(viewer);
  const bar = recorder();
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });
  assert.equal(cameraControls.northLocked, false);
  // First click (State A, rotated 65°): rotates in place to north and stays unlocked.
  controls.toggleNorthLock();
  assert.ok(
    Math.abs(Cesium.Math.negativePiToPi(camera.heading)) < 1e-4,
    'in-place fallback rotated heading to north',
  );
  assert.equal(cameraControls.northLocked, false);
  // Second click (State B, already north-up): locks north.
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, true);
  controls.destroy();
});

test('hold release respects degrees for polar check, never stamps navigation on Follow exit, survives Cockpit handoff, and blocks toggleNorthLock during Story/Tour holds', async () => {
  // Non-equatorial mid-latitude (30°N) must NOT be treated as polar (degrees vs radians regression).
  const midLat = Cesium.Cartesian3.fromDegrees(-97.74, 30.27);
  const { viewer } = createRealViewer(midLat, { frames: false });
  const cameraControls = enableNorthLockOnViewer(viewer);
  orbit(viewer, midLat, 0, OBLIQUE_PITCH, 5000);
  const bar = recorder();
  let navCalls = 0;
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => {
      navCalls += 1;
      return navigate();
    },
  });
  // Engage lock first (State B at 0°).
  controls.toggleNorthLock();
  assert.equal(cameraControls.northLocked, true);
  navCalls = 0;

  // 1. Releasing a hold at 30°N restores lock cleanly.
  const releaseStory = controls.suspendNorthLock('story');
  assert.equal(cameraControls.northLocked, false);
  // 2. Clicking compass toggle while a Story/Tour hold is active is a no-op,
  // even when that tour also enters Follow.
  orbit(viewer, midLat, 55, OBLIQUE_PITCH, 5000);
  controls.toggleNorthLock();
  assert.equal(navCalls, 0, 'toggleNorthLock refused while Story hold active');
  const tourEntity = new Cesium.Entity({ id: 'tour-sat', position: midLat });
  followEntity(viewer, tourEntity);
  controls.toggleNorthLock();
  assert.equal(
    navCalls,
    0,
    'toggleNorthLock refused while Tour + Follow holds are both active',
  );
  followEntity(viewer, null);
  assert.equal(cameraControls.northLocked, false);
  orbit(viewer, midLat, 0, OBLIQUE_PITCH, 5000);
  releaseStory();
  assert.equal(
    cameraControls.northLocked,
    true,
    '30°N hold release restored lock',
  );

  // 2b. Releasing a rotated hold and calling setView(heading: 0) in the same turn
  // cancels the pending restore without leaving Explore unlocked.
  const releaseRotated = controls.suspendNorthLock('hosted-tour');
  orbit(viewer, midLat, 50, OBLIQUE_PITCH, 5000);
  releaseRotated();
  findCamera(viewer).setView({
    destination: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 5000),
    orientation: { heading: 0, pitch: OBLIQUE_PITCH, roll: 0 },
  });
  await Promise.resolve();
  assert.equal(
    cameraControls.northLocked,
    true,
    'same-turn setView(heading: 0) re-arms Explore north-lock',
  );

  // 3. Releasing a rotated Follow must NOT synchronously stamp runNavigation (share handoff safety).
  const entity = new Cesium.Entity({ id: 'plane-1', position: midLat });
  followEntity(viewer, entity);
  orbit(viewer, midLat, 60, OBLIQUE_PITCH, 5000);
  const navBefore = navCalls;
  followEntity(viewer, null);
  assert.equal(
    navCalls,
    navBefore,
    'Follow release must not synchronously invoke runNavigation',
  );
  // Waiting a microtask eases heading back to north and re-locks without stamping runNavigation.
  await Promise.resolve();
  assert.equal(
    navCalls,
    navBefore,
    'deferred yield restore does not stamp runNavigation',
  );
  assert.ok(
    Math.abs(
      Cesium.Math.negativePiToPi(readCameraTargetFrame(viewer).heading),
    ) < 1e-4,
  );
  assert.equal(cameraControls.northLocked, true);

  // 4. Cockpit entry from rotated Follow: stopping Follow before Cockpit hold arrives preserves preferredLocked.
  followEntity(viewer, entity);
  orbit(viewer, midLat, 45, OBLIQUE_PITCH, 5000);
  followEntity(viewer, null);
  const releaseCockpit = controls.suspendNorthLock('cockpit');
  await Promise.resolve();
  assert.equal(
    cameraControls.northLocked,
    false,
    'still yielded during Cockpit',
  );
  // When Cockpit later exits, preferredLocked is still intact and restores cleanly.
  releaseCockpit();
  await Promise.resolve();
  assert.equal(
    cameraControls.northLocked,
    true,
    'Cockpit exit restored saved lock',
  );

  // 5. Releasing a hold in the true polar zone (>= 86°) unlocks rather than snapping.
  const polar = Cesium.Cartesian3.fromDegrees(0, 87.5);
  const releasePolar = controls.suspendNorthLock('story');
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(0, 87.5, 500_000),
    orientation: {
      heading: Cesium.Math.toRadians(40),
      pitch: -Math.PI / 2,
      roll: 0,
    },
  });
  releasePolar();
  await Promise.resolve();
  assert.equal(
    cameraControls.northLocked,
    false,
    '87.5°N polar release unlocked',
  );
  void polar;

  controls.destroy();
});

test('gev:north-lock-blocked triggers a 600ms blockedPulse only while locked', (t) => {
  const prevWin = globalThis.window;
  const win = new EventTarget();
  globalThis.window = win;
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    const entry = { fn, ms, cleared: false };
    timers.push(entry);
    return entry;
  });
  t.mock.method(globalThis, 'clearTimeout', (entry) => {
    if (entry) entry.cleared = true;
  });
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  const target = Cesium.Cartesian3.fromDegrees(0, 0);
  const { viewer } = createRealViewer(target, { frames: false });
  enableNorthLockOnViewer(viewer);
  orbit(viewer, target, 0, OBLIQUE_PITCH, 1000);
  const bar = recorder();
  const controls = bindCameraOrientationControls({
    viewer,
    publish: bar.publish,
    runNavigation: (_noun, navigate) => navigate(),
  });

  // Ignored while unlocked.
  win.dispatchEvent(new CustomEvent('gev:north-lock-blocked'));
  assert.equal(bar.state.blockedPulse, false);
  assert.equal(timers.length, 0);

  // Lock (State B), then dispatch blocked event -> pulses for 600ms.
  controls.toggleNorthLock();
  assert.equal(bar.state.northLocked, true);
  win.dispatchEvent(new CustomEvent('gev:north-lock-blocked'));
  assert.equal(bar.state.blockedPulse, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 600);

  // After 600ms timer fires -> clears pulse.
  timers[0].fn();
  assert.equal(bar.state.blockedPulse, false);

  controls.destroy();
});
