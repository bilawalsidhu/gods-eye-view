import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CURSOR_LINE_BLANK,
  createCursorTracker,
  cursorReadout,
  trackHudCursor,
} from './hudCursor.js';
import { bindRenderer } from './render/rendererOf.js';
import { inputFor } from './input/dispatcher.js';
import { sensorPickMasked } from './input/sensorPick.js';
import { registerStyleStages } from './styles/styleStages.js';
import { fromDegreesInto } from './geo/ellipsoid.js';

test('the cursor line reads lat, lon to five places, at one width for every point', () => {
  assert.deepEqual(cursorReadout({ lat: 30.262134, lon: -97.748006 }), {
    line: 'CURSOR 30.26213, -97.74801\u00a0\u00a0',
    copy: '30.26213, -97.74801',
  });
  for (const point of [
    { lat: -90, lon: -180 },
    { lat: 1, lon: 2 },
    { lat: -33.86882, lon: 151.20929 },
  ])
    assert.equal(cursorReadout(point).line.length, CURSOR_LINE_BLANK.length);
});

test('the cursor line refuses a point off the globe, and never reads minus zero', () => {
  // -0.000001 rounds to "-0.00000"; a coordinate never reads minus zero.
  assert.equal(
    cursorReadout({ lat: -0.000001, lon: 0.000001 }).copy,
    '0.00000, 0.00000',
  );
  assert.equal(cursorReadout(null), null);
  assert.equal(cursorReadout({ lat: Number.NaN, lon: 1 }), null);
  assert.equal(cursorReadout({ lat: 91, lon: 1 }), null);
  assert.equal(cursorReadout({ lat: 1, lon: 181 }), null);
});

function harness({ active = true } = {}) {
  let clock = 0;
  const timers = new Map();
  let nextTimer = 1;
  const handlers = {};
  const points = [];
  const picks = [];
  const state = { active, pickResult: { lat: 1, lon: 2 } };
  const tracker = createCursorTracker({
    subscribeMove: (fn) => {
      handlers.move = fn;
      return () => delete handlers.move;
    },
    subscribeLeave: (fn) => {
      handlers.leave = fn;
      return () => delete handlers.leave;
    },
    subscribeMoveStart: (fn) => {
      handlers.moveStart = fn;
      return () => delete handlers.moveStart;
    },
    subscribeSettle: (fn) => {
      handlers.settle = fn;
      return () => delete handlers.settle;
    },
    pick: (event) => {
      picks.push(event.endPosition);
      if (state.pickResult === 'throw') throw new Error('no depth');
      return state.pickResult;
    },
    onPoint: (point) => points.push(point),
    isActive: () => state.active,
    intervalMs: 100,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { fn, at: clock + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  return {
    tracker,
    handlers,
    points,
    picks,
    state,
    timers,
    move: (x) => handlers.move({ endPosition: { x, y: 0 } }),
    advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > clock) continue;
        timers.delete(id);
        timer.fn();
      }
    },
  };
}

test('the tracker picks at most once per interval and always ends on the latest position', () => {
  const h = harness();
  h.move(1);
  h.move(2);
  h.move(3);
  assert.deepEqual(h.picks, [{ x: 1, y: 0 }], 'the first move picks at once');
  h.advance(99);
  assert.equal(h.picks.length, 1);
  h.advance(1);
  assert.deepEqual(
    h.picks.at(-1),
    { x: 3, y: 0 },
    'the trailing pick uses the last move',
  );
  assert.equal(h.picks.length, 2);
  h.advance(500);
  assert.equal(h.picks.length, 2, 'no moves, no picks');
  assert.deepEqual(h.points, [
    { lat: 1, lon: 2 },
    { lat: 1, lon: 2 },
  ]);
});

test('leaving the scene or pointing at sky clears the point; nothing repeats a clear', () => {
  const h = harness();
  h.move(1);
  h.handlers.leave();
  h.handlers.leave();
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }, null]);
  h.state.pickResult = null;
  h.advance(200);
  h.move(4);
  assert.deepEqual(
    h.points,
    [{ lat: 1, lon: 2 }, null],
    'sky after a clear stays quiet',
  );
});

test('a leave cancels the trailing pick, so the point does not come back', () => {
  const h = harness();
  h.move(1);
  h.move(2);
  h.handlers.leave();
  h.advance(200);
  assert.equal(h.picks.length, 1);
  assert.equal(h.points.at(-1), null);
});

test('while the HUD is off nothing is picked, and a shown point is cleared', () => {
  const h = harness();
  h.move(1);
  h.state.active = false;
  h.advance(200);
  h.move(2);
  assert.equal(h.picks.length, 1);
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }, null]);
});

test('a camera that settles re-reads the point under a still pointer', () => {
  const h = harness();
  h.move(7);
  h.advance(200);
  h.state.pickResult = { lat: 5, lon: 6 };
  h.handlers.settle();
  assert.deepEqual(h.picks.at(-1), { x: 7, y: 0 });
  assert.deepEqual(h.points.at(-1), { lat: 5, lon: 6 });
  // After a leave there is no pointer over the scene to re-read.
  h.handlers.leave();
  h.advance(200);
  h.handlers.settle();
  assert.equal(h.picks.length, 2);
});

test('a pick that throws reads as no point', () => {
  const h = harness();
  h.move(1);
  h.state.pickResult = 'throw';
  h.advance(200);
  h.move(2);
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }, null]);
});

test('destroy unsubscribes and drops a pending pick', () => {
  const h = harness();
  h.move(1);
  h.move(2);
  h.tracker.destroy();
  h.advance(200);
  assert.equal(h.picks.length, 1);
  assert.deepEqual(Object.keys(h.handlers), []);
  assert.equal(h.timers.size, 0);
});

test('while the camera moves, picking and visibility checks pause and sample once on settle', () => {
  let activeChecks = 0;
  const h = harness();
  const wrapped = createCursorTracker({
    subscribeMove: (fn) => {
      h.handlers.move = fn;
      return () => delete h.handlers.move;
    },
    subscribeLeave: (fn) => {
      h.handlers.leave = fn;
      return () => delete h.handlers.leave;
    },
    subscribeMoveStart: (fn) => {
      h.handlers.moveStart = fn;
      return () => delete h.handlers.moveStart;
    },
    subscribeSettle: (fn) => {
      h.handlers.settle = fn;
      return () => delete h.handlers.settle;
    },
    pick: (event) => {
      h.picks.push(event.endPosition);
      return h.state.pickResult;
    },
    onPoint: (point) => h.points.push(point),
    isActive: () => {
      activeChecks += 1;
      return h.state.active;
    },
    intervalMs: 100,
    now: () => 0,
    setTimer: (fn) => {
      fn();
      return 1;
    },
    clearTimer: () => {},
  });
  h.move(7);
  assert.equal(h.picks.length, 1);
  assert.equal(activeChecks, 1);
  // Identical stationary pointer coords do not re-pick or re-check visibility.
  h.move(7);
  assert.equal(h.picks.length, 1);
  assert.equal(activeChecks, 1);
  // Active camera motion pauses picks and visibility checks even on pointer moves.
  h.handlers.moveStart();
  h.state.pickResult = { lat: 3, lon: 4 };
  h.move(8);
  h.move(9);
  assert.equal(h.picks.length, 1, 'no picks during camera motion');
  assert.equal(activeChecks, 1, 'no isActive checks during camera motion');
  // Camera settle samples once at the latest pointer position.
  h.handlers.settle();
  assert.equal(h.picks.length, 2, 'samples once on settle');
  assert.deepEqual(h.picks.at(-1), { x: 9, y: 0 });
  assert.deepEqual(h.points.at(-1), { lat: 3, lon: 4 });
  assert.equal(activeChecks, 2);
  wrapped.destroy();
});

test('a moving camera makes no picks while the HUD is off', () => {
  const h = harness({ active: false });
  h.move(1);
  h.handlers.moveStart();
  h.advance(1000);
  assert.equal(h.picks.length, 0);
});

test('pointNow picks at once, also while the line is off; the line then shows that point', () => {
  const h = harness({ active: false });
  assert.equal(h.tracker.pointNow(), null, 'no pointer over the scene');
  h.move(5);
  h.state.pickResult = { lat: 8, lon: 9 };
  assert.deepEqual(h.tracker.pointNow(), { lat: 8, lon: 9 });
  assert.deepEqual(h.picks, [{ x: 5, y: 0 }]);
  assert.deepEqual(h.points, [], 'nothing shown while the line is off');
  h.state.active = true;
  h.state.pickResult = { lat: 1, lon: 1 };
  assert.deepEqual(h.tracker.pointNow(), { lat: 1, lon: 1 });
  assert.deepEqual(h.points, [{ lat: 1, lon: 1 }]);
});

test('refresh reads a still pointer as soon as the HUD shows again, and clears it when hidden', () => {
  const h = harness({ active: false });
  h.move(2);
  assert.equal(h.picks.length, 0);
  h.state.active = true;
  h.tracker.refresh();
  assert.equal(h.picks.length, 1);
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }]);
  h.state.active = false;
  h.advance(200);
  h.tracker.refresh();
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }, null]);
});

/** A viewer double with a renderer bound: its input, query, camera, canvas. */
function boundViewer(t) {
  const listeners = new Map();
  const cameraListeners = new Map();
  const canvas = {
    width: 1600,
    height: 900,
    clientWidth: 1600,
    clientHeight: 900,
    addEventListener() {},
    removeEventListener() {},
  };
  const asked = [];
  const ground = fromDegreesInto(-97.75, 30.26, 0, { x: 0, y: 0, z: 0 });
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    canvas,
    input: {
      on(type, cb) {
        listeners.set(type, cb);
        return () => listeners.delete(type);
      },
      suspendCameraControls: () => () => {},
      behaviours: {
        select: { enabled: true, suppress: () => () => {} },
        dblclickFollow: { enabled: true, suppress: () => () => {} },
      },
    },
    query: {
      pick: () => null,
      drillPick: () => [],
      pickPosition: (x, y) => (asked.push([x, y]), ground),
      pickEllipsoid: () => null,
    },
    camera: {
      on(type, fn) {
        cameraListeners.set(type, fn);
        return () => cameraListeners.delete(type);
      },
    },
  });
  t.after(() => {
    inputFor(viewer).destroy();
    unbind();
  });
  const move = (x, y, shift = false) =>
    listeners.get('move')({
      type: 'move',
      position: { x, y },
      endPosition: { x, y },
      button: 0,
      modifiers: { shift, ctrl: false, alt: false, meta: false },
    });
  return { viewer, canvas, asked, move };
}

test('P copies where the pointer is after a move made with Shift held', (t) => {
  const { viewer, asked, move } = boundViewer(t);
  const cursor = trackHudCursor(viewer, { onPoint: () => {} });
  t.after(() => cursor.destroy());
  move(100, 100);
  move(400, 300, true);
  assert.equal(cursor.copyText(), '30.26000, -97.75000');
  assert.deepEqual(asked.at(-1), [400, 300]);
});

test("the cursor reads no ground on a sensor style's black mask, as a click there finds none", (t) => {
  const { viewer, canvas, asked, move } = boundViewer(t);
  const forget = registerStyleStages(viewer, {
    thermal: { enabled: true, uniforms: { intensity: 1, pixelation: 1 } },
  });
  t.after(forget);
  assert.equal(sensorPickMasked(viewer, { x: 5, y: 5 }, canvas), true);
  const points = [];
  const cursor = trackHudCursor(viewer, { onPoint: (p) => points.push(p) });
  t.after(() => cursor.destroy());
  move(5, 5);
  assert.deepEqual(points, []);
  assert.equal(cursor.copyText(), null);
  assert.equal(asked.length, 0, 'nothing is picked through the mask');
  move(800, 450);
  assert.equal(cursor.copyText(), '30.26000, -97.75000');
});
