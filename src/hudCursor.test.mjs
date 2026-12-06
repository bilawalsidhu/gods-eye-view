import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCursorTracker, cursorReadout } from './hudCursor.js';

test('the cursor line reads lat, lon to five places and the MGRS square', () => {
  assert.deepEqual(
    cursorReadout({ lat: 30.262134, lon: -97.748006 }, '14R PU 2083 4847'),
    {
      line: 'CURSOR 30.26213, -97.74801 · 14R PU 2083 4847',
      copy: '30.26213, -97.74801',
    },
  );
});

test('the cursor line drops MGRS where there is none, and refuses a point off the globe', () => {
  assert.deepEqual(cursorReadout({ lat: 85.1, lon: 10 }, null), {
    line: 'CURSOR 85.10000, 10.00000',
    copy: '85.10000, 10.00000',
  });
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
  assert.deepEqual(h.picks.at(-1), { x: 3, y: 0 }, 'the trailing pick uses the last move');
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
  assert.deepEqual(h.points, [{ lat: 1, lon: 2 }, null], 'sky after a clear stays quiet');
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
