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
  commandOnWheel = false,
} = {}) {
  // Ground lookups asked of the scene, and the camera port's commands.
  let lookups = 0;
  const handoffs = new Set();
  const command = () => {
    for (const cb of [...handoffs]) cb({ kind: 'setView' });
  };
  const subscribeCameraHandoff = (cb) => {
    handoffs.add(cb);
    return () => handoffs.delete(cb);
  };
  const listeners = [];
  // The window's wheel listeners, capture phase first on each event's way.
  const viewListeners = [];
  const view = {
    addEventListener: (type, cb, options) =>
      viewListeners.push({ type, cb, capture: Boolean(options?.capture) }),
    removeEventListener: (type, cb) => {
      const i = viewListeners.findIndex((l) => l.type === type && l.cb === cb);
      if (i >= 0) viewListeners.splice(i, 1);
    },
  };
  const canvas = {
    nodeType: 1,
    ownerDocument: { defaultView: view },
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
    // The viewer holds the canvas, not the page's panels.
    container: {
      contains: (node) => {
        if (typeof node?.nodeType !== 'number' && typeof node !== 'string')
          throw new TypeError('not a node');
        return node === canvas;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    camera,
    scene: {
      mode: mode ?? Cesium.SceneMode.SCENE3D,
      requestRender: () => (renders += 1),
      ...(tilesM === null
        ? {}
        : {
            getHeight: () => {
              lookups += 1;
              return tilesM;
            },
          }),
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
              getHeight: () => {
                lookups += 1;
                return groundM;
              },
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
      onCommand: subscribeCameraHandoff,
      anchoredZoom: (viewer, options) =>
        installAnchoredZoom(viewer, {
          ...options,
          now: () => clock,
          project,
        }),
    }));
    controls.zoomAnchor = anchor ?? (() => null);
  } else {
    off = installAnchoredZoom(widget, {
      anchor: anchor ?? (() => null),
      controller,
      subscribeCameraHandoff,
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
    stopAt = null,
    relay = null,
    target = canvas,
    onPanel = null,
  } = {}) => {
    clock += gapMs;
    const event = {
      target,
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
      stoppedNow: false,
      // Capturing, then at the target, while its listeners run; none once
      // its dispatch is over.
      eventPhase: 1,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
        this.stoppedNow = true;
      },
    };
    for (const l of [...viewListeners]) {
      if (event.stoppedNow) break;
      if (l.capture) l.cb(event);
    }
    if (event.stopped) {
      event.eventPhase = 0;
      return event;
    }
    // A wheel on a panel goes no farther in this rig; its own listener may
    // send a command.
    if (target !== canvas) {
      event.eventPhase = 2;
      onPanel?.();
      event.eventPhase = 0;
      return event;
    }
    // A pinch relay on the way stops this one and sends its own wheel to
    // the canvas from inside it.
    if (relay && !event.stopped) {
      event.stopPropagation();
      relay(event);
    }
    if (event.stopped) {
      event.eventPhase = 0;
      return event;
    }
    event.eventPhase = 2;
    const ordered = [
      ...listeners.filter((l) => l.capture),
      ...(stopAt === 'canvas'
        ? [{ type: 'wheel', cb: (e) => e.stopPropagation() }]
        : []),
      {
        type: 'wheel',
        cb: (e) => {
          e.reached += 1;
          // The app ends its own camera motions on any wheel.
          if (commandOnWheel) command();
        },
      },
    ];
    // On the canvas itself: a stopped event still reaches the canvas's other
    // listeners, not the window's bubble ones.
    for (const l of ordered) {
      if (event.stoppedNow) break;
      if (l.type === 'wheel') l.cb(event);
    }
    event.eventPhase = 0;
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
    scene: widget.scene,
    bindings,
    command,
    handoffs,
    lookups: () => lookups,
    camera,
    controller,
    controls,
    frame,
    frames,
    height,
    listeners,
    viewListeners,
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
  assert.deepEqual(
    r.viewListeners.map((l) => [l.type, l.capture]),
    [['wheel', true]],
  );
  r.off();
  assert.equal(r.listeners.length, 0);
  assert.equal(r.viewListeners.length, 0);
});

test('an anchored wheel is stopped on its way by nothing; only Cesium\'s wheel zoom is held', () => {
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

test('one notch goes as far as Cesium\'s step and zoom inertia would take it', () => {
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
  // Taken out and given back between two frames: the same.
  const u = rig({ anchor: plane });
  u.wheel();
  u.frame();
  const at = u.height();
  u.controller.zoomEventTypes = [RIGHT_DRAG];
  u.controller.zoomEventTypes = u.bindings;
  u.wheel({ gapMs: 16 });
  u.settle();
  assert.equal(u.height(), at);
  // Taken out of the bindings in place, once nothing is left to coast on:
  // the frame sees it, and the rest still moves nothing.
  const v = rig({ anchor: plane });
  v.wheel();
  v.frame();
  v.wheel({ deltaY: 0, gapMs: 16 });
  v.frame();
  v.frame();
  const kept = v.height();
  const list = configuredZoomEventTypes(v.controller);
  const wheelAt = list.indexOf(WHEEL);
  assert.ok(wheelAt >= 0);
  list.splice(wheelAt, 1);
  v.frame();
  list.splice(wheelAt, 0, WHEEL);
  v.wheel({ gapMs: 16 });
  v.settle();
  assert.equal(v.height(), kept);
  // Given back within the gesture, the rest still moves nothing.
  const t = rig({ anchor: plane });
  t.wheel();
  t.frame();
  t.controller.zoomEventTypes = [RIGHT_DRAG];
  t.frame();
  const stopped = t.height();
  t.controller.zoomEventTypes = t.bindings;
  t.wheel({ gapMs: 16 });
  t.settle();
  assert.equal(t.height(), stopped);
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

test('a plane behind the eye is not anchored', () => {
  const behind = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: R + 25_000 } }),
  });
  assert.ok(!behind.wheel().prevented);
});

test('already within the stand-off, a wheel on the plane holds: no dive, no move', () => {
  const close = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: R + 19_000 } }),
  });
  const event = close.wheel();
  assert.ok(event.prevented, 'the anchor\'s');
  assert.ok(!close.controller.zoomEventTypes.includes(WHEEL), 'Cesium\'s held');
  close.settle();
  assert.equal(close.height(), 20_000);
  // Zooming out from there is Cesium's as ever.
  assert.ok(!close.wheel({ deltaY: 100 }).prevented);
  // Within the held gesture, a pinch that turns back backs out to the stop.
  const back = rig({
    anchor: () => ({ ...plane(), position: { x: 0, y: 0, z: R + 19_000 } }),
  });
  back.wheel();
  back.frame();
  for (let i = 0; i < 50; i += 1) {
    back.wheel({ deltaY: 120, gapMs: 8 });
    back.frame(8);
  }
  back.settle();
  assert.ok(Math.abs(back.height() - 21_000) < 1e-6, `${back.height()} m`);
});

test('a wheel while the camera is not free decides nothing: the first one after does', () => {
  // A flight to a clicked plane holds Cesium's input for its second.
  const r = rig({ anchor: plane });
  r.controller.enableInputs = false;
  assert.ok(!r.wheel().prevented);
  r.controller.enableInputs = true;
  assert.ok(r.wheel({ gapMs: 16 }).prevented, 'anchored once it lands');
});

test('a camera command takes the camera from an anchored gesture', () => {
  // Once a frame has run.
  const r = rig({ anchor: plane });
  r.wheel();
  r.frame();
  const height = r.height();
  r.command();
  r.settle();
  assert.equal(r.height(), height, 'the coast stops');
  assert.equal(r.controller.zoomEventTypes, r.bindings);
  // Between the wheel event and the next frame (a view set from a tick or
  // a timer): the queued step never runs.
  const s = rig({ anchor: plane });
  s.wheel();
  s.command();
  s.settle();
  assert.equal(s.height(), 20_000);
  // Through the controls' `onCommand` subscription.
  const c = rig({ anchor: plane, viaControls: true });
  assert.equal(c.handoffs.size, 1);
  c.wheel();
  c.command();
  c.settle();
  assert.equal(c.height(), 20_000);
  c.off();
  assert.equal(c.handoffs.size, 0, 'unsubscribed with the controls');
});

test('commands the wheel\'s own listeners send as it goes through do not', () => {
  const r = rig({ anchor: plane, commandOnWheel: true });
  r.wheel();
  r.frame();
  r.wheel({ gapMs: 16 });
  r.frame();
  assert.ok(r.height() < 20_000);
  const moving = r.height();
  r.frame();
  assert.ok(r.height() < moving, 'still coasting');
  // One a later listener stops is through once its dispatch is over: a
  // command then, before any frame, takes the camera.
  const s = rig({ anchor: plane });
  assert.ok(s.wheel({ stopAt: 'canvas' }).prevented);
  s.command();
  s.wheel({ stopAt: 'canvas', gapMs: 16 });
  s.settle();
  assert.equal(s.height(), 20_000, 'it stays lost');
  assert.equal(s.controller.zoomEventTypes, s.bindings);
  // The pinch relay's own wheel goes through inside the stopped original: a
  // command from a listener after the relay, on the original's way, is the
  // wheel's; one once the original is through takes the camera.
  const n = rig({ anchor: plane });
  n.wheel({
    relay: () => {
      assert.ok(n.wheel({ gapMs: 0 }).prevented, 'the relayed wheel anchors');
      n.command();
    },
  });
  n.frame();
  assert.ok(n.height() < 20_000, 'it moved');
  const moved = n.height();
  n.command();
  n.settle();
  assert.equal(n.height(), moved);
  // A wheel on the globe that a window listener takes before the canvas (a
  // rail stepping its panel) does not excuse the command it sends.
  const w = rig({ anchor: plane });
  w.wheel();
  w.frame();
  const before = w.height();
  w.viewListeners.push({
    type: 'wheel',
    capture: true,
    cb: (e) => {
      e.stopPropagation();
      w.command();
    },
  });
  w.wheel({ gapMs: 16 });
  w.settle();
  assert.equal(w.height(), before);
  // A wheel on a panel outside the viewer does not excuse a command sent
  // from its listeners.
  const p = rig({ anchor: plane });
  p.wheel();
  p.frame();
  const was = p.height();
  p.wheel({ target: 'panel', gapMs: 0, onPanel: () => p.command() });
  // Nor one whose target is no node (a wheel sent on the window).
  const q = rig({ anchor: plane });
  q.wheel();
  q.frame();
  const was2 = q.height();
  q.wheel({ target: {}, gapMs: 0, onPanel: () => q.command() });
  q.settle();
  assert.equal(q.height(), was2);
  p.settle();
  assert.equal(p.height(), was);
  n.off();
  assert.equal(n.listeners.length, 0);
  assert.equal(n.viewListeners.length, 0);
});

test('a thing that slips behind the eye mid-gesture ends its moves', () => {
  let z = R + 12_000;
  const r = rig({ anchor: () => ({ ...plane(), position: { x: 0, y: 0, z } }) });
  r.wheel();
  r.frame();
  z = R + 30_000;
  const height = r.height();
  r.settle();
  assert.equal(r.height(), height);
});

test('one ground lookup a step clear of the ground; a few for one that comes down', () => {
  const clear = rig({ anchor: plane, groundM: 0 });
  clear.wheel();
  clear.frame();
  // The start's own check, then the step's.
  assert.equal(clear.lookups(), 2);
  const low = () => ({
    position: { x: 0, y: 0, z: R + 2_000 },
    minRangeM: 150,
    speedMps: 0,
  });
  const r = rig({ anchor: low, groundM: 3_000 });
  for (let i = 0; i < 100; i += 1) {
    const before = r.lookups();
    r.wheel({ gapMs: 8 });
    r.frame(8);
    assert.ok(r.lookups() - before <= 4, `${r.lookups() - before} lookups`);
  }
  assert.ok(r.height() >= 3_001);
});

test('a stop over higher ground than the step\'s end tries again there, or stays put', () => {
  // The eye 20 km over the pole; the plane 500 m up, 30 km off to the side,
  // under ground that falls toward it (higher nearer the eye).
  const target = { x: 30_000, y: 0, z: R + 500 };
  const run = (groundAtFraction) => {
    const r = rig({
      anchor: () => ({ position: target, minRangeM: 150, speedMps: 0 }),
      groundM: 0,
    });
    const groundAt = (carto) => {
      const p = Cesium.Cartesian3.fromRadians(
        carto.longitude,
        carto.latitude,
        0,
      );
      return groundAtFraction(Math.min(1, Math.hypot(p.x, p.y) / 30_000));
    };
    let lookups = 0;
    r.scene.globe.getHeight = (carto) => {
      lookups += 1;
      return groundAt(carto);
    };
    r.camera.directionWC = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(
        new Cesium.Cartesian3(target.x, target.y, target.z),
        r.camera.position,
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    // Each frame's step: its ground lookups, and whether it moved.
    const steps = [];
    const over = (label) => {
      const now = Cesium.Cartographic.fromCartesian(r.camera.position);
      assert.ok(now.height >= groundAt(now) + 1, `${label} under the ground`);
    };
    const stepFrame = () => {
      const before = Cesium.Cartesian3.clone(r.camera.position);
      const at = lookups;
      r.frame(8);
      steps.push({
        lookups: lookups - at,
        moved: !Cesium.Cartesian3.equals(before, r.camera.position),
      });
    };
    for (let i = 0; i < 300; i += 1) {
      const at = r.project(null, target, {});
      r.wheel({ x: at.x, y: at.y, gapMs: 8 });
      stepFrame();
      over(`step ${i}`);
    }
    // The coast, each frame checked too.
    for (let i = 0; i < 600 && r.frames.size; i += 1) {
      stepFrame();
      over(`coast ${i}`);
    }
    const eye = Cesium.Cartographic.fromCartesian(r.camera.position);
    return { eye, steps };
  };
  // A gentle fall: a step that comes down stops short, over ground higher
  // than at its end, on its second or third try.
  const gentle = run((u) => 3_000 + 600 * (1 - u));
  assert.ok(gentle.eye.height < 19_000, 'it came down');
  assert.ok(gentle.steps.every((st) => st.lookups <= 4));
  assert.ok(
    gentle.steps.some((st) => st.lookups >= 3 && st.moved),
    'a step tried again and stopped there',
  );
  // A steep one: a step whose every try lands under moves nothing.
  const steep = run((u) => 3_000 + 6_000 * (1 - u));
  assert.ok(steep.steps.every((st) => st.lookups <= 4));
  assert.ok(
    steep.steps.some((st) => st.lookups === 4 && !st.moved),
    'a step used every try and stayed put',
  );
});

test('an oblique step over rising ground stops over the ground where it stops', () => {
  // The eye 20 km over the pole; the plane 2 km up, 30 km off to the side;
  // the ground rises from 0 under the eye to 4 km under the plane.
  const target = { x: 30_000, y: 0, z: R + 2_000 };
  const r = rig({
    anchor: () => ({ position: target, minRangeM: 150, speedMps: 0 }),
    groundM: 0,
  });
  const groundAt = (carto) => {
    const p = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0);
    return Math.min(4_000, Math.max(0, (4_000 * Math.hypot(p.x, p.y)) / 30_000));
  };
  r.camera.directionWC = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.subtract(
      new Cesium.Cartesian3(target.x, target.y, target.z),
      r.camera.position,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  r.scene.globe.getHeight = groundAt;
  const at = r.project(null, target, {});
  assert.ok(r.wheel({ x: at.x, y: at.y }).prevented, 'anchored');
  for (let i = 0; i < 300; i += 1) {
    const now = r.project(null, target, {});
    r.wheel({ x: now.x, y: now.y, gapMs: 8 });
    r.frame(8);
  }
  r.settle();
  const eye = Cesium.Cartographic.fromCartesian(r.camera.position);
  assert.ok(eye.height < 19_000, 'it moved');
  assert.ok(
    eye.height >= groundAt(eye) + 1,
    `${eye.height} m over ground at ${groundAt(eye)} m`,
  );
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
  // An eye already under the floor leaves the wheel to Cesium: 5 km up
  // over 6 km terrain.
  const buried = rig({ anchor: low, groundM: 6_000 });
  buried.camera.position = new Cesium.Cartesian3(0, 0, R + 5_000);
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
