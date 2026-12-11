import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  configuredZoomEventTypes,
  installAnchoredZoom,
  wheelZooms,
} from './anchoredZoom.js';
import { createCesiumControls } from './cameraControls.js';

/** The pole: the rig looks straight down at it. */
const R = Cesium.Ellipsoid.WGS84.radii.z;
const { WHEEL, RIGHT_DRAG, PINCH } = Cesium.CameraEventType;
const { CTRL, SHIFT } = Cesium.KeyboardEventModifier;
const CTRL_WHEEL = { eventType: WHEEL, modifier: CTRL };

/**
 * A widget looking straight down the -z axis from 20 km over the pole, a
 * 1000 × 800 canvas whose centre is the eye's line of sight, a pinhole
 * projection, and frames raised by hand (`frame`), 16 ms apart.
 */
function rig({
  anchor,
  tracked = false,
  groundM = null,
  tilesM = null,
  mode,
  viaControls = false,
} = {}) {
  const listeners = [];
  const canvas = {
    clientHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: (type, cb, options) =>
      listeners.push({ type, cb, capture: Boolean(options?.capture) }),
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
  const frames = new Set();
  const widget = {
    canvas,
    camera,
    scene: {
      mode: mode ?? Cesium.SceneMode.SCENE3D,
      requestRender: () => (renders += 1),
      ...(tilesM === null ? {} : { getHeight: () => tilesM }),
      preRender: {
        addEventListener: (cb) => {
          frames.add(cb);
          return () => frames.delete(cb);
        },
      },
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
  const bindings = [RIGHT_DRAG, WHEEL, PINCH, CTRL_WHEEL];
  const controller = {
    enableInputs: true,
    enableZoom: true,
    enableCollisionDetection: true,
    minimumZoomDistance: 1,
    zoomFactor: 5,
    maximumMovementRatio: 0.1,
    inertiaZoom: 0.8,
    zoomEventTypes: bindings,
    // What Cesium's controller keeps of earlier input: its coasts, and the
    // last wheel movement it saw for each modifier.
    _lastInertiaZoomMovement: { inertiaEnabled: true },
    _lastInertiaSpinMovement: { inertiaEnabled: true },
    _aggregator: {
      _lastMovement: {
        [WHEEL]: { valid: true },
        [`${WHEEL}+${CTRL}`]: { valid: true },
        [RIGHT_DRAG]: { valid: true },
      },
      _update: { [WHEEL]: true, [`${WHEEL}+${CTRL}`]: true },
    },
  };
  let controls = null;
  let off;
  if (viaControls) {
    // As the camera port installs it: `controls.zoomAnchor`.
    widget.scene.screenSpaceCameraController = controller;
    ({ controls, dispose: off } = createCesiumControls({
      scene: widget.scene,
      widget,
      anchoredZoom: (viewer, options) =>
        installAnchoredZoom(viewer, { ...options, now: () => clock, project }),
    }));
    controls.zoomAnchor = anchor ?? (() => null);
  } else {
    off = installAnchoredZoom(widget, {
      anchor: anchor ?? (() => null),
      controller,
      now: () => clock,
      project,
    });
  }
  // Every listener, capture first, as the canvas would call them; each one
  // after the capture listener records that it saw the event.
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
      prevented: false,
      reached: 0,
      stopped: false,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
    };
    const ordered = [
      ...listeners.filter((l) => l.capture),
      { type: 'wheel', cb: (e) => (e.reached += 1) },
    ];
    for (const l of ordered) {
      if (event.stopped) break;
      if (l.type === 'wheel') l.cb(event);
    }
    return event;
  };
  const frame = (gapMs = 16) => {
    clock += gapMs;
    for (const cb of [...frames]) cb();
  };
  /** Frames until the anchored zoom has let go (at most `limit`). */
  const settle = (limit = 600) => {
    for (let i = 0; i < limit && frames.size; i += 1) frame();
  };
  const height = () => camera.position.z - R;
  return {
    bindings,
    camera,
    controller,
    controls,
    frame,
    frames,
    height,
    listeners,
    off,
    project,
    renders: () => renders,
    settle,
    wheel,
  };
}

// A plane 12 km up (8 km below the eye), drawn at the canvas centre.
const plane = () => ({
  position: { x: 0, y: 0, z: R + 12_000 },
  key: 'flights:a',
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

test('an anchored wheel still reaches every listener; only Cesium\'s wheel zoom is held', () => {
  const r = rig({ anchor: plane });
  const first = r.wheel();
  assert.ok(first.prevented, 'no page scroll');
  assert.equal(first.reached, 1, 'the listeners after it see it');
  assert.deepEqual(r.controller.zoomEventTypes, [RIGHT_DRAG, PINCH]);
  // It moves on the frame after the event, as Cesium's zoom does.
  assert.equal(r.height(), 20_000);
  r.frame();
  assert.ok(r.height() < 20_000);
  // Once the wheel rests and the coast dies out, Cesium's bindings are back.
  r.settle();
  assert.equal(r.frames.size, 0);
  assert.equal(r.controller.zoomEventTypes, r.bindings);
  assert.ok(r.renders() > 0);
});

test('a wheel on the selected plane heads for it and stops at the stand-off', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  for (let i = 0; i < 300; i += 1) {
    r.wheel({ gapMs: 8 });
    r.frame(8);
  }
  r.settle();
  const range = r.height() - 12_000;
  assert.ok(range >= 2000 && range < 2001, `stopped ${range} m off`);
  // Straight down its ray: still on the same pixel.
  const at = r.project(null, plane().position, {});
  assert.deepEqual([Math.round(at.x), Math.round(at.y)], [500, 400]);
});

test('one notch goes as far as Cesium\'s own notch, coast included', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  r.settle();
  // Cesium (1.138, ScreenSpaceCameraController): the event's travel on the
  // next frame (16 ms after it), then on each frame after that half of it
  // decayed by exp(-5 t), t from the event, until under half a pixel; each
  // a share of the distance left (factor 5, height 800).
  const arc = 7.5 * ((100 * Math.PI) / 180);
  let left = 8000 - 2000;
  left *= 1 - (5 * arc) / 800;
  for (let t = 0.032; ; t += 0.016) {
    const coast = 0.5 * arc * Math.exp(-5 * t);
    if (coast < 0.5) break;
    left *= 1 - (5 * coast) / 800;
  }
  const moved = 8000 - (r.height() - 12_000);
  assert.ok(
    Math.abs(moved - (6000 - left)) < 1,
    `moved ${moved} m, Cesium ${6000 - left} m`,
  );
  // About twice the event's own step.
  assert.ok(moved > 2 * 6000 * ((5 * arc) / 800));
});

test('Cesium\'s coasts stop as an anchored gesture starts, and its wheel events are forgotten as it ends', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  const c = r.controller;
  assert.equal(c._lastInertiaZoomMovement.inertiaEnabled, false);
  assert.equal(c._lastInertiaSpinMovement.inertiaEnabled, false);
  // Nothing forgotten yet: Cesium has no wheel binding meanwhile.
  assert.equal(c._aggregator._lastMovement[WHEEL].valid, true);
  r.settle();
  // Back: whatever wheel events it saw, of any modifier, it never coasts on.
  const last = c._aggregator._lastMovement;
  assert.equal(last[WHEEL].valid, false);
  assert.equal(last[`${WHEEL}+${CTRL}`].valid, false);
  assert.equal(last[RIGHT_DRAG].valid, true);
  // The same when a new gesture ends the coast early.
  const s = rig({ anchor: plane });
  s.wheel({ ctrlKey: true });
  s.frame();
  s.controller._aggregator._lastMovement[`${WHEEL}+${CTRL}`].valid = true;
  s.wheel({ x: 800, y: 100, gapMs: 300 });
  assert.equal(
    s.controller._aggregator._lastMovement[`${WHEEL}+${CTRL}`].valid,
    false,
  );
});

test('while held, the bindings read without the wheel, and set ones are kept', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  assert.deepEqual(r.controller.zoomEventTypes, [RIGHT_DRAG, PINCH]);
  assert.equal(configuredZoomEventTypes(r.controller), r.bindings);
  // Bindings set meanwhile: Cesium still has no wheel until the gesture
  // ends, and gets the new ones then.
  const theirs = [WHEEL, PINCH];
  r.controller.zoomEventTypes = theirs;
  assert.deepEqual(r.controller.zoomEventTypes, [PINCH]);
  assert.equal(configuredZoomEventTypes(r.controller), theirs);
  r.settle();
  assert.equal(r.controller.zoomEventTypes, theirs);
  assert.equal(configuredZoomEventTypes(r.controller), theirs);
  // Bindings that drop the wheel mid-gesture: the rest moves nothing, its
  // coast included.
  const s = rig({ anchor: plane });
  s.wheel();
  s.frame();
  s.controller.zoomEventTypes = [RIGHT_DRAG];
  const height = s.height();
  const later = s.wheel({ gapMs: 16 });
  assert.ok(!later.prevented, 'no longer a zoom');
  s.settle();
  assert.equal(s.height(), height);
  assert.deepEqual(s.controller.zoomEventTypes, [RIGHT_DRAG]);
});

test('uninstalled between an event and the next frame: Cesium never takes that event', () => {
  const r = rig({ anchor: plane });
  // Cesium's own handler marks the wheel moving as the event comes.
  r.wheel();
  r.controller._aggregator._update[WHEEL] = false;
  r.off();
  assert.equal(r.controller._aggregator._update[WHEEL], true);
  assert.equal(r.controller._aggregator._lastMovement[WHEEL].valid, false);
  assert.equal(r.controller.zoomEventTypes, r.bindings);
});

test('an event without travel replaces the last one, as in Cesium', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  r.wheel({ deltaY: 0, gapMs: 0 });
  r.settle();
  assert.equal(r.height(), 20_000, 'the zoom-in never applied');
  const s = rig({ anchor: plane });
  s.wheel();
  s.frame();
  const height = s.height();
  s.wheel({ deltaY: 0, gapMs: 4 });
  s.settle();
  assert.equal(s.height(), height, 'nor its coast');
});

test('events between two frames move as one: the last of them, as Cesium\'s', () => {
  const one = rig({ anchor: plane });
  one.wheel();
  one.frame();
  const two = rig({ anchor: plane });
  two.wheel();
  two.wheel({ gapMs: 0 });
  two.frame();
  assert.equal(two.height(), one.height());
});

test('a gesture that starts away from the plane is Cesium\'s', () => {
  const r = rig({ anchor: plane });
  const event = r.wheel({ x: 700, y: 400 });
  assert.ok(!event.prevented);
  assert.equal(r.controller.zoomEventTypes, r.bindings);
  assert.equal(r.frames.size, 0);
  // The cursor sliding onto the plane mid-gesture does not take it over.
  assert.ok(!r.wheel({ gapMs: 16 }).prevented);
  assert.equal(r.height(), 20_000);
});

test('a near miss still counts', () => {
  const r = rig({ anchor: plane });
  assert.ok(r.wheel({ x: 540, y: 420 }).prevented);
});

test('no travel decides nothing; a gesture that starts zooming out is Cesium\'s', () => {
  const zero = rig({ anchor: plane });
  assert.ok(!zero.wheel({ deltaY: 0 }).prevented);
  assert.ok(zero.wheel({ gapMs: 16 }).prevented, 'its first zoom-in decides');
  const out = rig({ anchor: plane });
  assert.ok(!out.wheel({ deltaY: 100 }).prevented);
  assert.ok(!out.wheel({ gapMs: 16 }).prevented, 'and the whole gesture');
});

test('an anchored gesture stays anchored through zero and reversed events', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  r.frame();
  const inward = r.height();
  const still = r.wheel({ deltaY: 0, gapMs: 16 });
  assert.ok(still.prevented && still.reached === 1);
  // A pinch that turns back moves the eye back along the ray, and Cesium
  // still never zooms with it.
  assert.ok(r.wheel({ deltaY: 30, gapMs: 16 }).prevented);
  assert.ok(!r.controller.zoomEventTypes.includes(WHEEL));
  r.frame();
  assert.ok(r.height() > inward);
  const at = r.project(null, plane().position, {});
  assert.deepEqual([Math.round(at.x), Math.round(at.y)], [500, 400]);
});

test('a gesture never carries on toward a thing selected meanwhile', () => {
  let selected = plane();
  const r = rig({ anchor: () => selected });
  r.wheel();
  r.frame();
  const before = r.camera.position.clone();
  // Another plane is selected, far off to the side, mid-gesture.
  selected = {
    ...plane(),
    key: 'flights:b',
    position: { x: 50_000, y: 0, z: R + 12_000 },
  };
  r.wheel({ gapMs: 16 });
  r.settle();
  assert.equal(r.camera.position.x, before.x);
  assert.equal(r.camera.position.z, before.z);
  assert.equal(r.controller.zoomEventTypes, r.bindings, 'Cesium gets it back');
  // Deselected mid-gesture: the same.
  selected = plane();
  const s = rig({ anchor: () => selected });
  s.wheel();
  s.frame();
  const height = s.height();
  selected = null;
  s.wheel({ gapMs: 16 });
  s.settle();
  assert.equal(s.height(), height);
});

test('a selection let go for a moment stays let go for the rest of the gesture', () => {
  let selected = plane();
  const r = rig({ anchor: () => selected });
  r.wheel();
  r.frame();
  selected = null;
  r.frame();
  const height = r.height();
  selected = plane();
  r.wheel({ gapMs: 16 });
  r.settle();
  assert.equal(r.height(), height);
  // Also when it is let go while nothing moves: a notch too small to coast.
  selected = plane();
  const s = rig({ anchor: () => selected });
  s.wheel({ deltaY: -2 });
  s.frame();
  s.frame();
  selected = null;
  s.frame();
  selected = plane();
  const still = s.height();
  s.wheel({ gapMs: 16 });
  s.settle();
  assert.equal(s.height(), still);
});

test('zooming back out never moves in, though the thing has drawn away meanwhile', () => {
  let z = R + 12_000;
  const r = rig({ anchor: () => ({ ...plane(), position: { x: 0, y: 0, z } }) });
  r.wheel();
  r.frame();
  // It sinks 5 km: the eye is now farther from it than at the start.
  z -= 5_000;
  const before = r.height();
  r.wheel({ deltaY: 120, gapMs: 16 });
  r.settle();
  assert.equal(r.height(), before);
});

test('zooming back out goes no farther than where the gesture started', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  for (let i = 0; i < 100; i += 1) {
    r.wheel({ deltaY: 120, gapMs: 8 });
    r.frame(8);
  }
  r.settle();
  assert.ok(Math.abs(r.height() - 20_000) < 1e-6, `${r.height()} m up`);
});

test('a new gesture during the coast is decided afresh', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  r.frame();
  assert.ok(r.frames.size, 'coasting');
  // 300 ms later, away from the plane: Cesium's, and the coast ends.
  const away = r.wheel({ x: 800, y: 100, gapMs: 300 });
  assert.ok(!away.prevented);
  assert.equal(r.frames.size, 0);
  assert.equal(r.controller.zoomEventTypes, r.bindings);
});

test('bindings set while held are kept; uninstalling mid-gesture gives Cesium\'s back', () => {
  const r = rig({ anchor: plane });
  r.wheel();
  const theirs = [WHEEL];
  r.controller.zoomEventTypes = theirs;
  r.settle();
  assert.equal(r.controller.zoomEventTypes, theirs);
  const s = rig({ anchor: plane });
  s.wheel();
  s.off();
  assert.equal(s.controller.zoomEventTypes, s.bindings);
  assert.equal(s.frames.size, 0);
});

test('zoom out, nothing selected, Follow, inputs off, 2D: untouched', () => {
  assert.ok(!rig({ anchor: plane }).wheel({ deltaY: 100 }).prevented);
  assert.ok(!rig().wheel().prevented);
  assert.ok(!rig({ anchor: plane, tracked: true }).wheel().prevented);
  const off = rig({ anchor: plane });
  off.controller.enableInputs = false;
  assert.ok(!off.wheel().prevented);
  assert.ok(
    !rig({ anchor: plane, mode: Cesium.SceneMode.SCENE2D }).wheel().prevented,
  );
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
  assert.ok(!event.prevented, 'Cesium’s');
  far.settle();
  assert.equal(far.height(), 20_000, 'the eye stays put');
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
  for (let i = 0; i < 300; i += 1) {
    under.wheel({ gapMs: 8 });
    under.frame(8);
  }
  under.settle();
  const height = under.height();
  assert.ok(height >= 3_001 && height < 3_005, `stopped ${height} m up`);
  // With collision off the controller's own rule is kept: no floor.
  const free = rig({ anchor: low, groundM: 3_000 });
  free.controller.enableCollisionDetection = false;
  for (let i = 0; i < 300; i += 1) {
    free.wheel({ gapMs: 8 });
    free.frame(8);
  }
  assert.ok(free.height() < 3_000);
  // 3D tiles count as ground, as Cesium's collision finds them.
  const tiles = rig({ anchor: low, groundM: 0, tilesM: 3_000 });
  for (let i = 0; i < 300; i += 1) {
    tiles.wheel({ gapMs: 8 });
    tiles.frame(8);
  }
  assert.ok(tiles.height() >= 3_001, `${tiles.height()} m up`);
  // An eye already under the floor leaves the wheel to Cesium.
  const buried = rig({ anchor: low, groundM: 25_000 });
  assert.ok(!buried.wheel().prevented);
});

test('only the wheel bindings Cesium zooms with: Shift+wheel is not a zoom, Ctrl+wheel is', () => {
  const shift = rig({ anchor: plane });
  const event = shift.wheel({ shiftKey: true });
  assert.ok(!event.prevented);
  assert.equal(shift.height(), 20_000);
  const ctrl = rig({ anchor: plane });
  assert.ok(ctrl.wheel({ ctrlKey: true }).prevented, 'a trackpad pinch');
  const unbound = rig({ anchor: plane });
  unbound.controller.zoomEventTypes = [WHEEL];
  assert.ok(!unbound.wheel({ ctrlKey: true }).prevented, 'unbound Ctrl+wheel');
});

test('wheel bindings in every form Cesium reads them', () => {
  const plain = { shiftKey: false, ctrlKey: false, altKey: false };
  assert.ok(wheelZooms(WHEEL, plain));
  assert.ok(wheelZooms([{ eventType: WHEEL }], plain));
  assert.ok(wheelZooms({ eventType: WHEEL }, plain));
  assert.ok(!wheelZooms([CTRL_WHEEL], plain));
  assert.ok(wheelZooms([CTRL_WHEEL], { ...plain, ctrlKey: true }));
  assert.ok(!wheelZooms([WHEEL], { ...plain, shiftKey: true }));
  assert.ok(!wheelZooms([{ eventType: WHEEL, modifier: CTRL }], { ...plain, shiftKey: true }));
  assert.ok(wheelZooms([{ eventType: WHEEL, modifier: SHIFT }], { ...plain, shiftKey: true }));
  assert.ok(!wheelZooms(undefined, plain));
});

test('controls.zoomInputs reads and sets the bindings as set while an anchored zoom holds the wheel', () => {
  const r = rig({ anchor: plane, viaControls: true });
  const before = r.controls.zoomInputs;
  assert.ok(before.includes('wheel') && before.includes('ctrlWheel'));
  assert.ok(r.wheel().prevented, 'anchored through the camera port');
  assert.ok(!r.controller.zoomEventTypes.includes(WHEEL), 'Cesium\'s is held');
  assert.deepEqual(r.controls.zoomInputs, before);
  r.controls.zoomInputs = ['pinch'];
  assert.deepEqual(r.controls.zoomInputs, ['pinch']);
  r.settle();
  assert.deepEqual(r.controls.zoomInputs, ['pinch']);
  assert.ok(!r.controller.zoomEventTypes.includes(WHEEL));
  r.controls.zoomInputs = ['wheel', 'pinch'];
  assert.ok(r.controller.zoomEventTypes.includes(WHEEL));
  r.off();
});
