import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { installAnchoredZoom } from './anchoredZoom.js';

/** The pole: the rig looks straight down at it. */
const R = Cesium.Ellipsoid.WGS84.radii.z;

/**
 * A widget looking straight down the -z axis from 20 km over the pole, a 1000 × 800
 * canvas whose centre is the eye's line of sight, and a pinhole projection.
 */
function rig({ anchor, tracked = false, groundM = null } = {}) {
  const listeners = [];
  const canvas = {
    clientHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: (type, cb, options) =>
      listeners.push({ type, cb, capture: options?.capture }),
    removeEventListener: (type, cb) => {
      const i = listeners.findIndex((l) => l.type === type && l.cb === cb);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const camera = {
    position: new Cesium.Cartesian3(0, 0, R + 20_000),
    get positionWC() {
      return this.position;
    },
    directionWC: new Cesium.Cartesian3(0, 0, -1),
    transform: Cesium.Matrix4.IDENTITY,
  };
  let renders = 0;
  const widget = {
    canvas,
    camera,
    scene: {
      requestRender: () => (renders += 1),
      ...(groundM === null
        ? {}
        : {
            globe: {
              ellipsoid: Cesium.Ellipsoid.WGS84,
              getHeight: () => groundM,
            },
          }),
    },
    trackedEntity: tracked ? {} : undefined,
  };
  const project = (scene, p, out) => {
    const depth = camera.position.z - p.z;
    out.x = 500 + (400 * (p.x - camera.position.x)) / depth;
    out.y = 400 - (400 * (p.y - camera.position.y)) / depth;
    return out;
  };
  let clock = 0;
  const { WHEEL, RIGHT_DRAG, PINCH } = Cesium.CameraEventType;
  const controller = {
    enableInputs: true,
    enableZoom: true,
    enableCollisionDetection: true,
    minimumZoomDistance: 1,
    zoomFactor: 5,
    zoomEventTypes: [
      RIGHT_DRAG,
      WHEEL,
      PINCH,
      { eventType: WHEEL, modifier: Cesium.KeyboardEventModifier.CTRL },
    ],
  };
  const off = installAnchoredZoom(widget, {
    anchor: anchor ?? (() => null),
    controller,
    now: () => clock,
    project,
  });
  const wheel = ({
    x = 500,
    y = 400,
    deltaY = -100,
    gapMs = 1000,
    shiftKey = false,
    ctrlKey = false,
  } = {}) => {
    clock += gapMs;
    const event = {
      deltaY,
      shiftKey,
      ctrlKey,
      altKey: false,
      deltaMode: 0,
      clientX: x,
      clientY: y,
      stopped: false,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
    };
    for (const l of [...listeners]) if (l.type === 'wheel') l.cb(event);
    return event;
  };
  return { camera, controller, listeners, off, project, wheel, renders: () => renders };
}

// A plane 12 km up (8 km below the eye), drawn at the canvas centre.
const plane = () => ({
  position: { x: 0, y: 0, z: R + 12_000 },
  minRangeM: 150,
  speedMps: 200,
});

test('listens on the canvas in the capture phase, and uninstalls', () => {
  const r = rig();
  assert.deepEqual(
    r.listeners.map((l) => [l.type, l.capture]),
    [['wheel', true]],
  );
  r.off();
  assert.equal(r.listeners.length, 0);
});

test('a wheel on the selected plane heads for it and stops at the stand-off', () => {
  const r = rig({ anchor: plane });
  const first = r.wheel();
  assert.ok(first.prevented && first.stopped, 'Cesium never sees it');
  assert.ok(r.camera.position.z < R + 20_000);
  for (let i = 0; i < 300; i += 1) r.wheel({ gapMs: 16 });
  const range = r.camera.position.z - (R + 12_000);
  assert.ok(range >= 2000 && range < 2001, `stopped ${range} m off`);
  // Straight down its ray: still on the same pixel.
  const at = r.project(null, plane().position, {});
  assert.deepEqual([Math.round(at.x), Math.round(at.y)], [500, 400]);
  assert.ok(r.renders() > 0);
});

test('a gesture that starts away from the plane is Cesium\'s', () => {
  const r = rig({ anchor: plane });
  const event = r.wheel({ x: 700, y: 400 });
  assert.ok(!event.prevented && !event.stopped);
  assert.equal(r.camera.position.z, R + 20_000);
  // The cursor sliding onto the plane mid-gesture does not take it over.
  const later = r.wheel({ gapMs: 16 });
  assert.ok(!later.prevented);
});

test('a near miss still counts', () => {
  const r = rig({ anchor: plane });
  assert.ok(r.wheel({ x: 540, y: 420 }).prevented);
});

test('zoom out, nothing selected, Follow, inputs off: untouched', () => {
  assert.ok(!rig({ anchor: plane }).wheel({ deltaY: 100 }).prevented);
  assert.ok(!rig().wheel().prevented);
  assert.ok(!rig({ anchor: plane, tracked: true }).wheel().prevented);
  const off = rig({ anchor: plane });
  off.controller.enableInputs = false;
  assert.ok(!off.wheel().prevented);
  const thrower = rig({
    anchor: () => {
      throw new Error('gone');
    },
  });
  assert.ok(!thrower.wheel().prevented);
});

test('a plane behind the eye or already within the stand-off is not anchored', () => {
  const behind = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: R + 25_000 } }),
  });
  assert.ok(!behind.wheel().prevented);
  const close = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: R + 19_000 } }),
  });
  assert.ok(!close.wheel().prevented);
});

test('a selection behind the Earth is never zoomed on, though it projects under the cursor', () => {
  // On the far side of the globe, straight through the planet.
  const far = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: -(R + 12_000) } }),
  });
  const event = far.wheel();
  assert.ok(!event.prevented && !event.stopped, 'Cesium’s');
  assert.equal(far.camera.position.z, R + 20_000, 'the eye stays put');
});

test('an anchored zoom never takes the eye under the surface', () => {
  // A plane drawn 2 km up over 3 km terrain (a bad height): the eye stops
  // above the ground, as Cesium's collision would keep it.
  const low = () => ({
    position: { x: 0, y: 0, z: R + 2_000 },
    minRangeM: 150,
    speedMps: 0,
  });
  const under = rig({ anchor: low, groundM: 3_000 });
  for (let i = 0; i < 300; i += 1) under.wheel({ gapMs: 16 });
  const height = under.camera.position.z - R;
  assert.ok(height >= 3_001 && height < 3_005, `stopped ${height} m up`);
  // With collision off the controller's own rule is kept: no floor.
  const free = rig({ anchor: low, groundM: 3_000 });
  free.controller.enableCollisionDetection = false;
  for (let i = 0; i < 300; i += 1) free.wheel({ gapMs: 16 });
  assert.ok(free.camera.position.z - R < 3_000);
});

test('only the wheel bindings Cesium zooms with: Shift+wheel is not a zoom, Ctrl+wheel is', () => {
  const shift = rig({ anchor: plane });
  const event = shift.wheel({ shiftKey: true });
  assert.ok(!event.prevented && !event.stopped);
  assert.equal(shift.camera.position.z, R + 20_000);
  const ctrl = rig({ anchor: plane });
  assert.ok(ctrl.wheel({ ctrlKey: true }).prevented, 'a trackpad pinch');
  ctrl.controller.zoomEventTypes = [Cesium.CameraEventType.WHEEL];
  assert.ok(!ctrl.wheel({ ctrlKey: true }).prevented, 'unbound Ctrl+wheel');
});
