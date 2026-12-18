import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  coalescedIdleDelayMs,
  createRenderPace,
  createScreenSpeed,
  IDLE_COALESCE_MIN_MS,
  heldRateFor,
  paceCeilingHz,
  paceHzForSpeed,
  PACE_MIN_HZ,
  scheduleCoalescedIdle,
} from './renderPace.js';

/** A pace with fake timers, clock and render calls. */
function makePace({ cap = 60 } = {}) {
  const calls = [];
  const timers = new Map();
  let nextId = 1;
  let nowMs = 0;
  const frame = { update: true, cap };
  const pace = createRenderPace({
    owner: 'dots',
    render: {
      isUpdateFrame: () => frame.update,
      frameRateCap: () => frame.cap,
      holdContinuousRender: (owner, options) =>
        calls.push(['hold', owner, options.updateFps]),
      releaseContinuousRender: (owner) => calls.push(['release', owner]),
      governorRequestRender: (owner) => calls.push(['request', owner]),
    },
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    now: () => nowMs,
  });
  return {
    pace,
    calls,
    timers,
    frame,
    advance(ms) {
      nowMs += ms;
    },
    fire() {
      const [id, timer] = [...timers][0];
      timers.delete(id);
      timer.fn();
      return timer.ms;
    },
  };
}

test('a mark may move half a pixel between draws', () => {
  assert.equal(paceHzForSpeed(1), 2);
  assert.equal(paceHzForSpeed(10), 20);
});

test('slow marks are drawn three times a second, one frame at a time', () => {
  const { pace, calls, timers, fire } = makePace();
  pace.start();
  pace.set(0.2);
  pace.set(0.2);
  // From the starting rate it eases down, never below the floor.
  for (let i = 0; i < 40; i++) pace.set(0.2);
  assert.equal(pace.state().hz, PACE_MIN_HZ);
  assert.equal(pace.state().held, false);
  assert.ok(timers.size === 1, 'one wait out');
  // The wait out from the start runs out, then the next is at the floor.
  fire();
  assert.equal(fire(), 1000 / PACE_MIN_HZ);
  assert.deepEqual(calls.at(-1), ['request', 'dots']);
  assert.ok(!calls.some(([kind]) => kind === 'hold'));
});

test('fast marks hold the loop at a rate the display divides, up to every frame at the Frame rate', () => {
  const { pace, calls, timers, frame } = makePace();
  pace.start();
  pace.set(13);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 15]);
  assert.equal(timers.size, 0, 'held: no waits');
  pace.set(18);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 20]);
  pace.set(25);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 30]);
  // Faster than 30 under a Frame rate of 60: every frame, no rate.
  pace.set(500);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 0]);
  assert.ok(
    Math.abs(pace.state().hz - 33) < 1e-9,
    'kept just above 30: every frame past it',
  );
  pace.set(Infinity);
  assert.equal(pace.state().heldFps, 0);
  // The same rate again asks the governor for nothing.
  const before = calls.length;
  pace.set(40);
  assert.equal(calls.length, before);
  // At 144, 40 a second is 60 a frame in two; more is every frame.
  frame.cap = 144;
  pace.set(40);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 60]);
  pace.set(500);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 0]);
  assert.ok(Math.abs(pace.state().hz - 66) < 1e-9, 'kept just above 60');
});

test('unlimited, a pace rises to every frame and still falls back as marks slow', () => {
  const { pace, calls } = makePace({ cap: 0 });
  pace.start();
  pace.set(Infinity);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 0]);
  assert.ok(
    Math.abs(pace.state().hz - 66) < 1e-9,
    'kept just above 60, not 240',
  );
  // Down from there as soon as from an old peak of 30: ten readings.
  for (let i = 0; i < 10; i++) pace.set(25);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 30], 'down to its need');
});

test('the held rate is the slowest that meets the need below the Frame rate, else every frame', () => {
  assert.equal(heldRateFor(10, 60), 15);
  assert.equal(heldRateFor(30, 60), 30);
  assert.equal(heldRateFor(31, 60), 0);
  assert.equal(heldRateFor(31, 120), 60);
  assert.equal(heldRateFor(61, 120), 0);
  assert.equal(heldRateFor(25, 30), 0, 'at a cap of 30, 30 is every frame');
  assert.equal(heldRateFor(25, paceCeilingHz(0)), 30);
});

test('the hold is let go below the release rate, not at the hold rate', () => {
  const { pace, calls } = makePace();
  pace.start();
  pace.set(14);
  assert.equal(pace.state().held, true);
  // Down gently: a tenth a frame at most.
  for (let i = 0; i < 2; i++) pace.set(10);
  assert.equal(pace.state().held, true, 'still above the release rate');
  for (let i = 0; i < 20; i++) pace.set(1);
  assert.equal(pace.state().held, false);
  assert.ok(calls.some(([kind]) => kind === 'release'));
});

test('marks a layer moves itself move at the pace, and on every frame while held', () => {
  const { pace, advance, fire } = makePace();
  pace.start();
  assert.equal(pace.take(), true, 'first frame moves');
  assert.equal(pace.take(), false, 'same instant: no move');
  for (let i = 0; i < 40; i++) pace.set(0);
  advance(100);
  assert.equal(pace.take(), false, 'too soon at three a second');
  fire();
  assert.equal(pace.take(), true, 'the wait ended');
  advance(1000 / PACE_MIN_HZ);
  assert.equal(pace.take(), true, 'a third of a second on');
  pace.set(30);
  assert.equal(pace.take(), true);
  assert.equal(pace.take(), true, 'held: every drawn frame');
});

test('held, marks move on the update frames only, and the hold asks no frame rate', () => {
  const { pace, calls, frame, advance, fire } = makePace();
  pace.start();
  pace.set(30);
  assert.deepEqual(calls.at(-1), ['hold', 'dots', 30], 'updates 30 a second');
  frame.update = false;
  assert.equal(pace.take(), false, 'the map draws; the marks hold still');
  frame.update = true;
  assert.equal(pace.take(), true, 'an update frame');
  // Not held: a wait that ends moves the marks on the next update frame.
  for (let i = 0; i < 40; i++) pace.set(0);
  advance(1000);
  fire();
  frame.update = false;
  assert.equal(pace.take(), false);
  frame.update = true;
  assert.equal(pace.take(), true);
});

test('stopping lets the hold go and ends the waits; a stopped pace moves every frame', () => {
  const { pace, calls, timers } = makePace();
  pace.start();
  pace.set(25);
  pace.stop();
  assert.deepEqual(calls.at(-1), ['release', 'dots']);
  assert.equal(timers.size, 0);
  pace.set(25);
  assert.equal(pace.state().held, false, 'set does nothing once stopped');
  assert.equal(pace.take(), true);
  assert.equal(pace.take(), true);
});

/** A camera at `z` metres up the z axis looking down it, 60° field. */
function poseAt(z) {
  return {
    position: { x: 0, y: 0, z },
    direction: { x: 0, y: 0, z: -1 },
    fovy: Math.PI / 3,
  };
}

test('screen speed: a move across the view axis, from its angle at the eye', () => {
  const speed = createScreenSpeed();
  assert.equal(speed.begin(poseAt(1000), 1000), true);
  // 10 m sideways at 1 km ahead, over one second.
  speed.add({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 });
  const focal = 500 / Math.tan(Math.PI / 6);
  // Measured at the move's end: 10 m off-axis, a hair off-centre.
  const px = speed.pxPerSec(1);
  assert.ok(Math.abs(px - (10 / 1000) * focal) / px < 0.001, `${px}`);
  assert.ok(Math.abs(speed.pxPerSec(2) - px / 2) < 1e-9);
});

test('screen speed: the fastest mark counts, marks behind or far off-axis do not', () => {
  const speed = createScreenSpeed();
  speed.begin(poseAt(1000), 1000);
  speed.add({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
  speed.add({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 });
  // Behind the eye.
  speed.add({ x: 0, y: 0, z: 2000 }, { x: 500, y: 0, z: 2000 });
  // 80° off the axis.
  speed.add({ x: 5000, y: 0, z: 900 }, { x: 5500, y: 0, z: 900 });
  const focal = 500 / Math.tan(Math.PI / 6);
  assert.ok(Math.abs(speed.pxPerSec(1) - (5 / 1000) * focal) < 0.01);
});

test('screen speed: a mark moving with the eye stands still on screen', () => {
  const speed = createScreenSpeed();
  speed.begin(poseAt(1000), 1000, { x: 7, y: 0, z: 0 });
  speed.add({ x: 0, y: 0, z: 0 }, { x: 7, y: 0, z: 0 });
  assert.equal(speed.pxPerSec(1), 0);
});

test('screen speed: no camera, no reading', () => {
  const speed = createScreenSpeed();
  assert.equal(speed.begin(null, 900), false);
  speed.add({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
  assert.equal(speed.pxPerSec(1), 0);
});

test('a need of ten a second, once held, falls back to single frames at ten', () => {
  const { pace, timers } = makePace();
  pace.start();
  pace.set(30);
  for (let i = 0; i < 40; i++) pace.set(10);
  assert.equal(pace.state().held, false);
  assert.equal(Math.round(pace.state().hz), 10);
  assert.equal(timers.size, 1);
});

test('a mark read over less time counts at the speed it moves, not slower', () => {
  const speed = createScreenSpeed();
  const pose = {
    position: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    fovy: Math.PI / 3,
  };
  // 100 m a second, 10 km ahead: read over a full second, and over 50 ms.
  speed.begin(pose, 900);
  speed.add({ x: 0, y: 0, z: -10_000 }, { x: 100, y: 0, z: -10_000 });
  const full = speed.pxPerSec(1);
  speed.begin(pose, 900);
  speed.add({ x: 0, y: 0, z: -10_000 }, { x: 5, y: 0, z: -10_000 }, 20);
  assert.ok(full > 0);
  assert.ok(Math.abs(speed.pxPerSec(1) - full) < 1e-3 * full);
});

test('coalescedIdleDelayMs aligns staggered 3 Hz timers onto one grid and avoids early-wake double fires', () => {
  const period = 1000 / PACE_MIN_HZ;
  // Fast waits up to and including IDLE_COALESCE_MIN_MS (10 Hz rotors) pass through untouched.
  assert.equal(coalescedIdleDelayMs(50, 123), 50);
  assert.equal(coalescedIdleDelayMs(IDLE_COALESCE_MIN_MS - 1, 77), 99);
  assert.equal(coalescedIdleDelayMs(IDLE_COALESCE_MIN_MS, 77), 100);

  // Staggered callers in the first half of a slot land on the exact same tick.
  const due0 = 0 + coalescedIdleDelayMs(period, 0);
  const due50 = 50 + coalescedIdleDelayMs(period, 50);
  const due120 = 120 + coalescedIdleDelayMs(period, 120);
  assert.ok(Math.abs(due0 - period) < 1e-6);
  assert.ok(Math.abs(due50 - period) < 1e-6);
  assert.ok(Math.abs(due120 - period) < 1e-6);

  // A timer waking 2 ms early before tick 1 advances to tick 2 rather than firing in 2 ms.
  const earlyWait = coalescedIdleDelayMs(period, period - 2);
  assert.ok(Math.abs(earlyWait - (period + 2)) < 1e-6);
});

test('scheduleCoalescedIdle coalesces four staggered orbital layers into one shared timer tick', () => {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  const fakeSetTimeout = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { fn, dueMs: nowMs + ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };
  const fired = [];
  const period = 1000 / PACE_MIN_HZ;
  const opts = {
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    now: () => nowMs,
    shared: true,
  };

  const c1 = scheduleCoalescedIdle(() => fired.push('flights'), period, opts);
  nowMs = 40;
  const c2 = scheduleCoalescedIdle(() => fired.push('military'), period, opts);
  nowMs = 90;
  const c3 = scheduleCoalescedIdle(
    () => fired.push('satellites'),
    period,
    opts,
  );
  nowMs = 140;
  const c4 = scheduleCoalescedIdle(
    () => fired.push('ais-live-vessels'),
    period,
    opts,
  );

  // All 4 staggered layers share a single underlying timer.
  assert.equal(timers.size, 1);

  // Cancelling one leaves the shared timer active for the other three.
  c2();
  assert.equal(timers.size, 1);

  const [[id, entry]] = [...timers];
  timers.delete(id);
  nowMs = entry.dueMs;
  entry.fn();
  assert.deepEqual(fired, ['flights', 'satellites', 'ais-live-vessels']);
  assert.equal(timers.size, 0);

  // Cancelling the sole caller clears the underlying timer immediately.
  const c5 = scheduleCoalescedIdle(() => fired.push('late'), period, opts);
  assert.equal(timers.size, 1);
  c5();
  assert.equal(timers.size, 0);
  c1();
  c3();
  c4();
});

test('scheduleCoalescedIdle invokes clearTimeout without a plain-object receiver (browser Illegal invocation guard)', () => {
  const timers = new Map();
  let nextId = 1;
  function strictSetTimeout(fn, ms) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation');
    }
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  }
  function strictClearTimeout(id) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation');
    }
    timers.delete(id);
  }
  const period = 1000 / PACE_MIN_HZ;
  const cancel = scheduleCoalescedIdle(() => {}, period, {
    setTimeout: strictSetTimeout,
    clearTimeout: strictClearTimeout,
    now: () => 10,
    shared: true,
  });
  assert.equal(timers.size, 1);
  assert.doesNotThrow(() => cancel());
  assert.equal(timers.size, 0);
});

test('screen speed: sees(to) is true exactly for the moves add counts', () => {
  const pose = poseAt(1000);
  const ends = [];
  for (let x = -3000; x <= 3000; x += 250)
    for (let z = -2000; z <= 2000; z += 250) ends.push({ x, y: 0, z });
  ends.push(null);
  for (const to of ends) {
    const speed = createScreenSpeed();
    speed.begin(pose, 1000);
    const from = to && { x: to.x - 10, y: to.y, z: to.z };
    const seen = speed.sees(to);
    speed.add(from, to);
    assert.equal(seen, speed.pxPerSec(1) > 0, JSON.stringify(to));
  }
  // Before begin, nothing is seen.
  assert.equal(createScreenSpeed().sees({ x: 0, y: 0, z: 0 }), false);
});

test('screen speed: the kept move reads as sees and add read the same points', () => {
  const pose = {
    position: { x: 0, y: 0, z: 1_000_000 },
    direction: { x: 0, y: 0, z: -1 },
    fovy: Math.PI / 3,
  };
  const byPoints = createScreenSpeed();
  const byMove = createScreenSpeed();
  for (const eyeMove of [null, { x: 3, y: -2, z: 0.5 }]) {
    const move = byMove.move;
    for (let x = -900_000; x <= 900_000; x += 150_000)
      for (let y = -900_000; y <= 900_000; y += 150_000)
        for (const z of [-5_000, 0, 400_000, 1_200_000]) {
          // A fresh reading each move, so each is compared alone (not a
          // running fastest).
          byPoints.begin(pose, 900, eyeMove);
          byMove.begin(pose, 900, eyeMove);
          const to = { x, y, z };
          const from = { x: x - 250.5, y: y + 75.25, z: z - 10 };
          move.toX = to.x;
          move.toY = to.y;
          move.toZ = to.z;
          assert.equal(byMove.seesMove(), byPoints.sees(to), `${x},${y},${z}`);
          move.fromX = from.x;
          move.fromY = from.y;
          move.fromZ = from.z;
          byMove.addMove();
          byPoints.add(from, to);
          assert.ok(
            Object.is(byMove.pxPerSec(1), byPoints.pxPerSec(1)),
            `${x},${y},${z}`,
          );
        }
  }
});
