import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldClock } from './worldClock.js';
import {
  createSnapshotTimeline,
  SNAPSHOT_END_ASK_MS,
  SNAPSHOT_HOLD_MARGIN_MS,
  SNAPSHOT_PREFETCH_MS,
  SNAPSHOT_RETRY_MS,
  SNAPSHOT_WAIT_MS,
  snapshotAnswer,
} from './snapshotTimeline.js';

const STEP = 10_000;
const WALL = Date.UTC(2026, 10, 1, 12);

function harness({
  timeline = true,
  coverage,
  spanMs,
  stepMs = STEP,
  live = () => true,
  satellites = false,
} = {}) {
  const t = {
    wall: WALL,
    mono: 1_000,
    timers: new Map(),
    nextId: 1,
  };
  const clock = createWorldClock({
    now: () => t.wall,
    monotonicNow: () => t.mono,
    setInterval: () => 0,
    clearInterval: () => {},
    requestFrame: null,
    cancelFrame: null,
  });
  // Satellites, which the app follows past the follower's coverage. The raw
  // clock stops at no coverage end either way, so this only records it; the
  // store's stop at the end of the timeline (worldTime.js) is not modelled.
  if (satellites) clock.follow('satellites');
  let span =
    coverage === undefined ? { start: WALL - 3_600_000, end: WALL } : coverage;
  const coverageListeners = new Set();
  const source = {
    getSnapshot() {},
    ...(timeline && {
      timeline: {
        coverage: () => span,
        stepMs,
        ...(spanMs && { spanMs }),
        subscribe(listener) {
          coverageListeners.add(listener);
          return () => coverageListeners.delete(listener);
        },
      },
    }),
  };
  const calls = [];
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => {
      const id = t.nextId++;
      t.timers.set(id, { fn, at: t.mono + ms });
      return id;
    },
    clearTimeout: (id) => t.timers.delete(id),
  };
  const follower = createSnapshotTimeline({
    id: 'flights',
    clock,
    source: () => source,
    load: (atMs, { signal, replace, applying }) =>
      new Promise((resolve, reject) => {
        calls.push({ type: 'load', atMs, replace });
        pending.push({ atMs, replace, signal, applying, resolve, reject });
      }),
    clear: () => calls.push({ type: 'clear' }),
    resumeLive: () => {
      calls.push({ type: 'live' });
      return live();
    },
    now: () => t.mono,
    ...timers,
  });
  return {
    t,
    clock,
    follower,
    calls,
    pending,
    setCoverage(next) {
      span = next;
      for (const listener of coverageListeners) listener();
    },
    coverageListeners,
    advance(ms) {
      t.wall += ms;
      t.mono += ms;
      for (const [id, timer] of [...t.timers]) {
        if (timer.at > t.mono) continue;
        t.timers.delete(id);
        timer.fn();
      }
    },
    // `value` may be a function of the load it answers.
    async answer(index = 0, value = true) {
      const load = pending.splice(index, 1)[0];
      load.resolve(typeof value === 'function' ? value(load) : value);
      await flush();
    },
  };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
const loads = (calls) => calls.filter((call) => call.type === 'load');
/** Answers as real sources do: the fixes reach a little short of the time asked for. */
const shortOfAsked = ({ atMs }) => ({ reachMs: atMs - 3_000 });
/** A Flights-like layer (60 s step, 10 min span) on a clock that also follows Satellites. */
const FLIGHTS = { stepMs: 60_000, spanMs: 600_000, satellites: true };
/** A 16 ms frame: time moves on and the clock tells its listeners. */
async function frame(h, ms = 16) {
  h.advance(ms);
  h.clock.coverageChanged();
  await flush();
}

test('a source with no timeline never follows the clock nor asks for a time', async () => {
  const h = harness({ timeline: false });
  h.follower.start();
  assert.equal(h.follower.timeline, null);
  assert.equal(h.clock.follows('flights'), false);
  assert.equal(h.clock.coverage(), null);
  h.clock.seek(WALL - 600_000);
  h.clock.play();
  h.advance(30_000);
  h.clock.goLive();
  await flush();
  assert.equal(h.follower.active(), false);
  assert.deepEqual(h.calls, []);
  h.follower.stop();
});

test('at the live edge a layer with a timeline only follows and registers', async () => {
  const h = harness();
  h.follower.start();
  await flush();
  assert.equal(h.clock.follows('flights'), true);
  assert.deepEqual(h.clock.coverage(), {
    start: WALL - 3_600_000,
    end: WALL,
    marks: [],
    markDetails: [],
  });
  assert.equal(h.follower.active(), false);
  assert.deepEqual(h.calls, []);
  h.follower.stop();
  assert.equal(h.clock.follows('flights'), false);
  assert.equal(h.clock.coverage(), null);
});

test('a seek asks for the step at or before the time, holding play while it loads', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000 + 4_321;
  h.clock.seek(at);
  await flush();
  assert.equal(h.follower.active(), true);
  assert.deepEqual(loads(h.calls), [
    { type: 'load', atMs: WALL - 600_000, replace: true },
  ]);
  h.clock.play();
  h.advance(2_000);
  assert.equal(h.clock.now(), at, 'play waits on the snapshot');
  assert.equal(h.clock.getState().buffering, true);
  await h.answer();
  assert.equal(h.clock.getState().buffering, false);
  h.follower.stop();
});

test('a seek back replaces the contacts and an older answer is dropped', async () => {
  const h = harness();
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  const first = h.pending[0];
  h.clock.seek(WALL - 1_200_000);
  await flush();
  assert.equal(first.signal.aborted, true, 'the older load is cancelled');
  first.resolve(true);
  await flush();
  assert.deepEqual(
    loads(h.calls).map(({ atMs, replace }) => [atMs, replace]),
    [
      [WALL - 600_000, true],
      [WALL - 1_200_000, true],
    ],
  );
  await h.answer(1);
  // Going backwards in time is a jump too, even without a seek.
  h.clock.seek(WALL - 1_300_000);
  await flush();
  assert.equal(loads(h.calls).at(-1).replace, true);
  h.follower.stop();
});

test('playing on asks for the next step and play does not pass it unloaded', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  h.advance(100);
  // A tick: the clock tells its listeners as play goes on.
  h.clock.coverageChanged();
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at + STEP,
    replace: false,
  });
  h.advance(STEP * 2);
  assert.equal(h.clock.now(), at + STEP, 'gated at the step still loading');
  h.clock.coverageChanged();
  assert.equal(h.clock.getState().buffering, true);
  await h.answer(h.pending.length - 1);
  assert.equal(h.clock.getState().buffering, false);
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at + 2 * STEP,
    replace: false,
  });
  // A step that never comes holds play for at most SNAPSHOT_WAIT_MS.
  h.advance(STEP * 2);
  h.clock.coverageChanged();
  assert.equal(h.clock.getState().buffering, true);
  h.advance(SNAPSHOT_WAIT_MS);
  assert.equal(h.clock.getState().buffering, false);
  h.advance(1_000);
  assert.ok(h.clock.now() > at + 2 * STEP, 'play went on without it');
  h.follower.stop();
});

test('a failed snapshot clears the time and is asked again later', async () => {
  const h = harness();
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  await h.answer(0, false);
  assert.deepEqual(h.calls.at(-1), { type: 'clear' });
  assert.equal(loads(h.calls).length, 1);
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  assert.equal(loads(h.calls)[1].replace, true);
  h.follower.stop();
});

test('outside coverage the layer is cleared and nothing loads; unknown coverage waits', async () => {
  const h = harness({ coverage: null });
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  assert.deepEqual(h.calls, [], 'no coverage yet: nothing loads or clears');
  h.setCoverage({ start: WALL - 3_600_000, end: WALL });
  await flush();
  assert.deepEqual(loads(h.calls), [
    { type: 'load', atMs: WALL - 600_000, replace: true },
  ]);
  await h.answer();
  h.clock.seek(WALL - 7_200_000);
  await flush();
  assert.deepEqual(h.calls.at(-1), { type: 'clear' });
  assert.equal(loads(h.calls).length, 1);
  h.follower.stop();
  assert.equal(h.coverageListeners.size, 0);
});

test('back at live the layer polls at once and keeps its contacts for the live snapshot', async () => {
  const h = harness();
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  const inflight = h.pending[0];
  h.clock.goLive();
  await flush();
  assert.equal(inflight.signal.aborted, true);
  assert.deepEqual(h.calls.at(-1), { type: 'live' });
  assert.equal(
    h.calls.some((call) => call.type === 'clear'),
    false,
    'the live snapshot takes the place of the contacts; nothing is cleared',
  );
  assert.equal(h.follower.active(), false);
  h.follower.stop();
});

test('back at live, a live snapshot that cannot be had clears the layer', async () => {
  for (const answer of [
    () => false,
    () => Promise.resolve(false),
    () => Promise.reject(new Error('down')),
  ]) {
    const h = harness({ live: answer });
    h.follower.start();
    h.clock.seek(WALL - 600_000);
    await flush();
    await h.answer();
    h.clock.goLive();
    await flush();
    assert.deepEqual(h.calls.slice(-2), [{ type: 'live' }, { type: 'clear' }]);
    h.follower.stop();
  }
});

test('back at live, a live poll dropped for a newer one, or answered after leaving live, clears nothing', async () => {
  const dropped = harness({
    live: () =>
      Promise.reject(
        Object.assign(new Error('dropped'), { name: 'AbortError' }),
      ),
  });
  dropped.follower.start();
  dropped.clock.seek(WALL - 600_000);
  await flush();
  await dropped.answer();
  dropped.clock.goLive();
  await flush();
  assert.deepEqual(dropped.calls.at(-1), { type: 'live' });
  dropped.follower.stop();

  let fail;
  const late = harness({
    live: () => new Promise((resolve) => (fail = () => resolve(false))),
  });
  late.follower.start();
  late.clock.seek(WALL - 600_000);
  await flush();
  await late.answer();
  late.clock.goLive();
  await flush();
  late.clock.seek(WALL - 1_200_000);
  await flush();
  fail();
  await flush();
  assert.equal(
    late.calls.some((call) => call.type === 'clear'),
    false,
    'the time shown now is not cleared by the old live answer',
  );
  late.follower.stop();
});

test('a load the source drops for a newer one is no failure: nothing clears, it is asked again', async () => {
  const h = harness();
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  h.pending
    .shift()
    .reject(new DOMException('Superseded by a newer request', 'AbortError'));
  await flush();
  assert.equal(
    h.calls.some((call) => call.type === 'clear'),
    false,
    'the layer keeps what it shows',
  );
  assert.equal(loads(h.calls).length, 1);
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, 2, 'the time is asked for again');
  assert.equal(loads(h.calls)[1].replace, true);
  h.follower.stop();
});

test('a layer never has two loads out: the older is aborted before a newer starts', async () => {
  const h = harness();
  h.follower.start();
  const live = () => h.pending.filter(({ signal }) => !signal.aborted).length;
  h.clock.seek(WALL - 600_000);
  await flush();
  await h.answer();
  h.clock.play();
  await flush();
  assert.equal(live(), 1, 'the next step loads');
  h.follower.reload();
  await flush();
  assert.equal(live(), 1, 'a reload drops it first');
  h.clock.seek(WALL - 900_000);
  await flush();
  assert.equal(live(), 1, 'a seek drops it first');
  assert.equal(h.pending.length, 3);
  h.follower.stop();
  assert.equal(live(), 0);
});

test('a reload says when the snapshot it asked for is shown, or that it is not', async () => {
  const h = harness();
  h.follower.start();
  assert.equal(await h.follower.reload(), false, 'live: nothing to reload');
  h.clock.seek(WALL - 600_000);
  await flush();
  await h.answer();
  let shown;
  h.follower.reload().then((value) => (shown = value));
  await flush();
  assert.equal(shown, undefined, 'not before it is answered');
  await h.answer(0, { reachMs: WALL - 590_000 });
  assert.equal(shown, true);
  const failed = h.follower.reload();
  await flush();
  await h.answer(0, false);
  assert.equal(await failed, false, 'a failed load');
  const dropped = h.follower.reload();
  await flush();
  h.clock.seek(WALL - 900_000);
  assert.equal(await dropped, false, 'dropped for a newer one');
  h.follower.stop();
});

test('a source that tells of a better answer has the paused time loaded again, not a playing one', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  const before = loads(h.calls).length;
  for (const listener of h.coverageListeners) listener();
  await flush();
  assert.equal(loads(h.calls).length, before + 1);
  assert.equal(loads(h.calls).at(-1).atMs, at);
  await h.answer(h.pending.length - 1);
  h.clock.play();
  const playing = loads(h.calls).length;
  for (const listener of h.coverageListeners) listener();
  await flush();
  assert.ok(
    loads(h.calls)
      .slice(playing)
      .every((call) => call.atMs !== at),
    'playing, the time shown is not loaded again',
  );
  h.clock.goLive();
  await flush();
  const live = loads(h.calls).length;
  for (const listener of h.coverageListeners) listener();
  await flush();
  assert.equal(loads(h.calls).length, live, 'live, nothing is loaded');
  h.follower.stop();
});

test('with fixes either side, a move back within them asks for its step once, clearing nothing and holding nothing', async () => {
  const SPAN = 5 * STEP;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  assert.equal(loads(h.calls).length, 1);
  // Within the step loaded: the contacts move along their fixes.
  h.clock.seek(at + STEP / 2);
  h.clock.seek(at + 1_000);
  await flush();
  assert.equal(loads(h.calls).length, 1);
  // Back two steps: the contacts move along their fixes, and the step there
  // stands in for every contact once it loads, bringing back any that left
  // after it. Nothing is cleared and play does not wait.
  const before = h.calls.length;
  h.clock.seek(at - 2 * STEP);
  await flush();
  assert.deepEqual(h.calls.slice(before), [
    { type: 'load', atMs: at - 2 * STEP, replace: true },
  ]);
  assert.equal(h.clock.getState().buffering, false);
  // Moving within that step while it loads asks for nothing more.
  h.clock.seek(at - 2 * STEP + 1_000);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  await h.answer();
  h.clock.seek(at - 2 * STEP + 2_000);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  // Playing on from there asks for the next step, as play does.
  h.clock.play();
  h.advance(STEP - 2_000);
  h.clock.coverageChanged();
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at - STEP,
    replace: false,
  });
  await h.answer();
  h.clock.pause();
  // Paused past the outer half after the newest: the step there.
  const newest = loads(h.calls).at(-1).atMs;
  h.clock.seek(newest + 3 * STEP + 1_000);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: newest + 3 * STEP,
    replace: false,
  });
  await h.answer();
  // Beyond the fixes is a jump: the time is shown afresh, play held.
  h.clock.seek(at - 60 * STEP);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at - 60 * STEP,
    replace: true,
  });
  h.follower.stop();
});

test('playing, a seek back within the fixes does not hold play on its step', async () => {
  const SPAN = 5 * STEP;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  h.clock.seek(at - 2 * STEP + 1_000);
  await flush();
  assert.equal(loads(h.calls).at(-1).atMs, at - 2 * STEP);
  h.advance(STEP / 4);
  h.clock.coverageChanged();
  await flush();
  assert.equal(h.clock.getState().buffering, false);
  h.follower.stop();
});

test('without a span every move back is a jump', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at - STEP);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at - STEP,
    replace: true,
  });
  h.follower.stop();
});

test('a snapshot the loaded fixes do not reach starts the held stretch afresh', async () => {
  const SPAN = 5 * STEP;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_200_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  h.advance(100);
  h.clock.coverageChanged();
  await flush();
  // The next step is slow: play holds near the end of the fixes, then goes
  // on without it, far past them.
  h.advance(SPAN);
  h.clock.coverageChanged();
  h.advance(SNAPSHOT_WAIT_MS);
  h.advance(30 * STEP);
  h.clock.coverageChanged();
  await h.answer();
  const far = loads(h.calls).at(-1).atMs;
  assert.ok(far > at + STEP + 2 * SPAN, 'asked for a step past the fixes');
  assert.equal(
    loads(h.calls).at(-1).replace,
    true,
    'in place of every contact',
  );
  await h.answer();
  h.clock.pause();
  // Back between the two: no snapshot's fixes cover it, so it is a jump.
  h.clock.seek(at + SPAN + 2 * STEP);
  await flush();
  assert.equal(loads(h.calls).at(-1).replace, true);
  h.follower.stop();
});

test('the held stretch is kept to the newest stretch every contact covers', async () => {
  const SPAN = 5 * STEP;
  const h = harness({
    spanMs: SPAN,
    coverage: { start: WALL - 6 * 3_600_000, end: WALL },
  });
  h.follower.start();
  const at = WALL - 3 * 3_600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  // Playing on for well over TIMELINE_HELD_MS, a step at a time.
  for (let k = 0; k < 160; k++) {
    h.advance(STEP);
    h.clock.coverageChanged();
    await flush();
    while (h.pending.length) await h.answer(h.pending.length - 1);
  }
  h.clock.pause();
  // Back to the first snapshot's time: past what is held, so a jump.
  h.clock.seek(at);
  await flush();
  assert.equal(loads(h.calls).at(-1).replace, true);
  h.follower.stop();
});

test('a step a move back asked for that the source drops is asked again', async () => {
  const SPAN = 5 * STEP;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at - 2 * STEP);
  await flush();
  const asked = loads(h.calls).length;
  h.pending
    .shift()
    .reject(Object.assign(new Error('dropped'), { name: 'AbortError' }));
  await flush();
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, asked + 1);
  assert.equal(loads(h.calls).at(-1).atMs, at - 2 * STEP);
  h.follower.stop();
});

test('a step a move back asked for that fails clears nothing and is asked again while paused', async () => {
  const SPAN = 5 * STEP;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at - 3 * STEP - 1_000);
  await flush();
  const asked = loads(h.calls).length;
  await h.answer(0, false);
  assert.equal(
    h.calls.some((call) => call.type === 'clear'),
    false,
  );
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, asked + 1);
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at - 4 * STEP,
    replace: true,
  });
  h.follower.stop();
});

test('with fixes past each snapshot, play holds near their end, not at the step still loading', async () => {
  const SPAN = 600_000;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  h.advance(100);
  h.clock.coverageChanged();
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at + STEP,
    replace: false,
  });
  // Past the step still loading: the newest snapshot's fixes carry them.
  h.advance(3 * STEP);
  h.clock.coverageChanged();
  assert.ok(h.clock.now() > at + 3 * STEP);
  assert.equal(h.clock.getState().buffering, false);
  // Play holds a margin short of the end of those fixes, and waits there.
  h.advance(SPAN);
  assert.equal(h.clock.now(), at + SPAN - SNAPSHOT_HOLD_MARGIN_MS);
  h.clock.coverageChanged();
  assert.equal(h.clock.getState().buffering, true);
  await h.answer();
  assert.equal(h.clock.getState().buffering, false);
  h.follower.stop();
});

test('with fixes past each snapshot, a fast play asks for steps well ahead of the time', async () => {
  const SPAN = 600_000;
  const RATE = 60;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.setRate(RATE);
  h.clock.play();
  h.advance(100);
  h.clock.coverageChanged();
  await flush();
  // Each step answered asks for the next until they reach far enough ahead.
  while (h.pending.length) await h.answer();
  const ahead = RATE * SNAPSHOT_PREFETCH_MS;
  const newest = loads(h.calls).at(-1).atMs;
  const time = h.clock.now();
  assert.ok(newest - time >= ahead, 'steps asked for ahead of the time');
  assert.ok(newest - time < ahead + STEP, 'and no further');
  assert.ok(
    loads(h.calls).every((call, k) => k === 0 || call.replace === false),
    'each in step with the last, moving contacts on',
  );
  h.follower.stop();
});

test('without fixes past each snapshot, a fast play still asks a step at a time', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.setRate(60);
  h.clock.play();
  h.advance(10);
  h.clock.coverageChanged();
  await flush();
  assert.equal(loads(h.calls).at(-1).atMs, at + STEP);
  await h.answer();
  assert.equal(h.pending.length, 1);
  assert.equal(loads(h.calls).at(-1).atMs, at + 2 * STEP);
  h.follower.stop();
});

test('play holds short of where the applied snapshot’s fixes actually reach, when that is short of the span', async () => {
  const SPAN = 600_000;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  // Its records' fixes end two minutes after its time, not ten.
  await h.answer(0, { reachMs: at + 120_000 });
  h.clock.play();
  h.advance(100);
  h.clock.coverageChanged();
  await flush();
  h.advance(SPAN);
  assert.equal(h.clock.now(), at + 120_000 - SNAPSHOT_HOLD_MARGIN_MS);
  h.follower.stop();
});

test('a layer answers how far an applied snapshot’s fixes reach', () => {
  assert.equal(snapshotAnswer({ records: [{ id: 'a' }] }), true);
  assert.deepEqual(
    snapshotAnswer({
      records: [
        { fixes: [{ atMs: 3 }, { atMs: 9 }] },
        { fixes: [{ atMs: 12 }, { atMs: 'x' }] },
        { id: 'b' },
      ],
    }),
    { reachMs: 12 },
  );
  // One record reaching far ahead does not stand for the rest.
  const records = Array.from({ length: 20 }, (_, k) => ({
    fixes: [{ atMs: k === 0 ? 900 : 100 + k }],
  }));
  assert.deepEqual(snapshotAnswer({ records }), { reachMs: 118 });
});

test("knowsAt holds where the loaded snapshots' fixes reach, from as their rows apply, and not while a jump loads", async () => {
  const SPAN = 120_000;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_200_000;
  h.clock.seek(at);
  await flush();
  assert.equal(h.follower.knowsAt(at), false, 'nothing is loaded yet');
  await h.answer();
  assert.equal(h.follower.knowsAt(at), true);
  assert.equal(h.follower.knowsAt(at + SPAN), true, 'its fixes reach on');
  assert.equal(h.follower.knowsAt(at + SPAN + 1), false);
  assert.equal(h.follower.knowsAt(at - SPAN), true, 'and reach back');
  assert.equal(h.follower.knowsAt(at - SPAN - 1), false);
  // A jump far back: until its snapshot lands, nothing is known there, nor
  // at the time shown before it.
  const far = WALL - 3_000_000;
  h.clock.seek(far);
  await flush();
  assert.equal(h.follower.knowsAt(far), false);
  assert.equal(h.follower.knowsAt(at), false);
  // Known as its rows apply, before the load answers: they are planned then.
  h.pending[0].applying();
  assert.equal(h.follower.knowsAt(far), true);
  assert.equal(h.follower.knowsAt(at), false);
  await h.answer();
  assert.equal(h.follower.knowsAt(far), true);
  h.follower.stop();
  assert.equal(h.follower.knowsAt(far), false, 'a stopped layer knows nothing');
});

/** A coverage whose end is the wall clock, as at the live edge. */
function liveEdge(options) {
  const h = harness(options);
  h.setCoverage({
    start: WALL - 3_600_000,
    get end() {
      return h.t.wall;
    },
  });
  return h;
}

/** A live-edge layer playing on from the step at WALL, which it has loaded. */
async function playingAtLiveEdge(options) {
  const h = liveEdge(options);
  h.follower.start();
  h.clock.seek(WALL);
  await flush();
  await h.answer();
  h.clock.play();
  return h;
}

test('played from live with answers straight back, the moving end is not asked for again at once', async () => {
  const h = liveEdge({ spanMs: 10 * 60_000, stepMs: 60_000 });
  h.follower.start();
  h.clock.play();
  await flush();
  // Each answer comes back a millisecond of wall time after it is asked for;
  // the cap stops a loop that would never end.
  for (let i = 0; i < 50 && h.pending.length; i += 1) {
    h.advance(1);
    await h.answer(h.pending.length - 1);
  }
  assert.deepEqual(
    loads(h.calls).map((call) => call.atMs),
    [WALL, WALL + 1],
  );
  h.follower.stop();
});

test('playing at a coverage end that moves with the wall clock asks for it at most once a second', async () => {
  const h = await playingAtLiveEdge();
  for (let i = 0; i < 5; i += 1) {
    h.advance(3);
    h.clock.coverageChanged();
    await flush();
    if (h.pending.length) await h.answer(h.pending.length - 1);
  }
  assert.equal(loads(h.calls).length, 2, 'the step, then its end once');
  // The end was asked for 3 ms after play began, 12 ms ago.
  h.advance(SNAPSHOT_END_ASK_MS - 13);
  h.clock.coverageChanged();
  await flush();
  assert.equal(loads(h.calls).length, 2);
  h.advance(1);
  h.clock.coverageChanged();
  await flush();
  assert.equal(loads(h.calls).length, 3);
  h.follower.stop();
});

test('after a jump, the moving end is asked for again once the step has loaded', async () => {
  const h = await playingAtLiveEdge();
  h.advance(3);
  h.clock.coverageChanged();
  await flush();
  await h.answer(h.pending.length - 1);
  // The end was asked for just now; the jump's step loads, then the end again.
  h.clock.seek(WALL + 3);
  await flush();
  await h.answer(h.pending.length - 1);
  assert.deepEqual(
    loads(h.calls).map((call) => call.atMs),
    [WALL, WALL + 3, WALL, WALL + 3],
  );
  h.follower.stop();
});

test('played from live with answers that take 150 ms, play stays one answer behind the wall clock and stands still only for the first load', async () => {
  const h = liveEdge({ spanMs: 10 * 60_000, stepMs: 60_000 });
  // Mid-minute, as a real press of Play is.
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  let last = h.clock.now();
  let stood = 0;
  for (let i = 0; i < 400; i += 1) {
    for (const p of h.pending) p.due ??= h.t.mono + 150;
    h.advance(16);
    for (const p of h.pending.filter((p) => p.due <= h.t.mono)) {
      h.pending.splice(h.pending.indexOf(p), 1);
      // Real answers carry their fixes' reach, a little short of the time asked.
      p.resolve({ reachMs: p.atMs - 3_000 });
    }
    await flush();
    h.clock.coverageChanged();
    await flush();
    const now = h.clock.now();
    if (now === last) stood += 16;
    last = now;
  }
  h.follower.stop();
  // The jump's own load holds play for about 150 ms; nothing else may.
  assert.ok(
    stood <= 150 + 2 * 16,
    `the clock stood still for ${stood} ms in all`,
  );
  // One answer and a frame behind (main falls two answers behind).
  assert.ok(
    h.t.wall - h.clock.now() <= 150 + 16 && h.t.wall >= h.clock.now(),
    `play is ${h.t.wall - h.clock.now()} ms behind the wall clock`,
  );
  // The moving end is asked for again about once a second.
  assert.ok(loads(h.calls).length >= 6, `${loads(h.calls).length} loads`);
  assert.ok(loads(h.calls).at(-1).atMs > h.t.wall - 2 * SNAPSHOT_END_ASK_MS);
});

test('playing at the live edge, a seek back within the loaded fixes asks for the moving end once the older step has loaded', async () => {
  const h = await playingAtLiveEdge({ spanMs: 10 * 60_000, stepMs: 60_000 });
  h.advance(100);
  h.clock.coverageChanged();
  await flush();
  await h.answer();
  h.advance(5);
  // Within the loaded fixes: the step at WALL is asked for again in place of every contact.
  h.clock.seek(WALL + 104);
  await flush();
  await h.answer();
  h.clock.coverageChanged();
  await flush();
  assert.deepEqual(
    loads(h.calls).map(({ atMs, replace }) => [atMs - WALL, replace]),
    [
      [0, true],
      [100, false],
      [0, true],
      [105, false],
    ],
  );
  h.follower.stop();
});

test('a full step covered while the end waits to be asked for loads at once', async () => {
  const h = await playingAtLiveEdge();
  h.advance(3);
  h.clock.coverageChanged();
  await flush();
  await h.answer();
  h.setCoverage({ start: WALL - 3_600_000, end: WALL + 3 + STEP });
  await flush();
  assert.deepEqual(
    loads(h.calls).map((call) => call.atMs),
    [WALL, WALL + 3, WALL + 3 + STEP],
  );
  h.follower.stop();
});

test('the moving end waits out a second of monotonic time, however far the wall clock moves', async () => {
  const h = await playingAtLiveEdge();
  h.advance(3);
  h.clock.coverageChanged();
  await flush();
  await h.answer();
  h.t.wall += 2 * SNAPSHOT_END_ASK_MS;
  h.clock.coverageChanged();
  await flush();
  assert.equal(loads(h.calls).length, 2);
  h.advance(SNAPSHOT_END_ASK_MS);
  h.clock.coverageChanged();
  await flush();
  assert.equal(loads(h.calls).length, 3);
  h.follower.stop();
});

for (const latency of [150, 320]) {
  test(`60x play from live with Satellites and ${latency} ms answers runs past now, held for one answer at most (as on main)`, async () => {
    const h = liveEdge(FLIGHTS);
    h.advance(30_000); // mid-minute, as a real press of Play is
    h.follower.start();
    h.clock.play({ rate: 60 });
    await flush();
    // Answers arrive between 16 ms frames.
    let nextFrame = h.t.mono + 16;
    let frames = 0;
    let aheadAt4s = null;
    let last = h.clock.now();
    let still = 0;
    let longest = 0;
    while (frames < 400) {
      for (const p of h.pending) p.due ??= h.t.mono + latency;
      const due = h.pending.reduce((m, p) => Math.min(m, p.due), Infinity);
      if (due < nextFrame) {
        h.advance(due - h.t.mono);
        while (h.pending.length && h.pending[0].due <= h.t.mono)
          await h.answer(0, shortOfAsked);
        continue;
      }
      h.advance(nextFrame - h.t.mono);
      nextFrame += 16;
      frames += 1;
      h.clock.coverageChanged();
      await flush();
      const now = h.clock.now();
      still = now === last ? still + 16 : 0;
      longest = Math.max(longest, still);
      last = now;
      if (frames === 250)
        aheadAt4s = h.clock.timeFor('satellites')() - h.t.wall;
    }
    // Only the jump's own step holds play: one answer at most, in all.
    assert.ok(longest <= latency, `the clock stood still for ${longest} ms`);
    assert.ok(
      aheadAt4s >= 59 * 4_000 - 60 * latency,
      `Satellites time is ${aheadAt4s} ms from now at 4 s`,
    );
    h.follower.stop();
  });
}

test('with fixes past each snapshot, a failed request for a fixed coverage end does not hold play at that end', async () => {
  const E = WALL - 270_000; // a historical end, mid-minute
  const h = harness({
    ...FLIGHTS,
    coverage: { start: WALL - 3_600_000, end: E },
  });
  h.follower.start();
  h.clock.seek(E - 1_000);
  await flush();
  await h.answer(0, shortOfAsked); // the step before E; its fixes end 3 s short of it
  h.clock.play();
  await flush();
  assert.equal(h.pending[0]?.atMs, E, 'the coverage end is asked for');
  h.advance(1_000); // play lands exactly on E while E loads, so it waits there; E then fails
  h.clock.coverageChanged();
  await flush();
  assert.equal(h.clock.getState().buffering, true, 'play waits at E');
  await h.answer(0, false);
  assert.equal(h.clock.getState().buffering, false, 'the failure lets play go');
  for (let i = 0; i < 125; i += 1) await frame(h);
  assert.ok(
    h.clock.now() - E >= 900,
    `play stands at E + ${h.clock.now() - E} ms`,
  );
  assert.equal(loads(h.calls).length, 2, 'no retry before SNAPSHOT_RETRY_MS');
  h.follower.stop();
});

test('with fixes past each snapshot, a failed request for the moving end does not hold play at the live edge', async () => {
  const h = liveEdge(FLIGHTS);
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  h.advance(1);
  await h.answer(0, shortOfAsked);
  h.advance(12); // play reaches the moving end it asked for while that loads
  h.clock.coverageChanged();
  await flush();
  assert.equal(h.clock.getState().buffering, true, 'play waits at that end');
  await h.answer(0, false);
  assert.equal(h.clock.getState().buffering, false, 'the failure lets play go');
  const at = h.clock.now();
  for (let i = 0; i < 125; i += 1) await frame(h);
  assert.ok(
    h.clock.now() - at >= 1_900,
    `play moved ${h.clock.now() - at} ms in 2 s`,
  );
  assert.equal(loads(h.calls).length, 2, 'no retry before SNAPSHOT_RETRY_MS');
  h.follower.stop();
});

test('a moving end the source drops for a newer request is asked for again on the next frame', async () => {
  const h = liveEdge(FLIGHTS);
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  h.advance(1);
  await h.answer(0, shortOfAsked);
  h.advance(12);
  assert.equal(loads(h.calls).length, 2, 'the step, then the moving end');
  h.pending
    .shift()
    .reject(Object.assign(new Error('dropped'), { name: 'AbortError' }));
  await flush();
  assert.equal(
    loads(h.calls).length,
    2,
    'not asked again before the clock moves',
  );
  await frame(h);
  assert.equal(loads(h.calls).length, 3, 'the moving end is asked for again');
  assert.ok(loads(h.calls).at(-1).atMs > loads(h.calls)[1].atMs);
  h.follower.stop();
});

test('coverage that becomes unknown while the end waits to be asked for does not stop play', async () => {
  const h = liveEdge(FLIGHTS);
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  h.advance(1);
  await h.answer(0, shortOfAsked);
  h.advance(12);
  await h.answer(0, shortOfAsked); // the moving end; the next ask now waits a second
  h.setCoverage(null);
  await flush();
  const at = h.clock.now();
  for (let i = 0; i < 625; i += 1) await frame(h);
  assert.ok(
    h.clock.now() - at >= 9_900,
    `play moved ${h.clock.now() - at} ms in 10 s`,
  );
  assert.equal(
    h.calls.filter((c) => c.type === 'clear').length,
    0,
    'contacts kept',
  );
  h.follower.stop();
});

test('a seek back made after the end answered starts a quiet replacement and does not leave play at the old end gate', async () => {
  const h = liveEdge(FLIGHTS);
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  h.advance(1);
  await h.answer(0, shortOfAsked);
  h.advance(12);
  await h.answer(0, shortOfAsked); // the moving end, 30 s past WALL
  h.advance(2);
  // Back to the older step itself, where the gate set before the end was
  // asked for holds play: within the loaded fixes, before the newest snapshot.
  h.clock.seek(WALL);
  await flush();
  assert.ok(
    h.pending.some((p) => p.atMs === WALL && p.replace),
    'the older step is asked for in place of every contact',
  );
  for (let i = 0; i < 750; i += 1) await frame(h); // the replacement stays pending
  assert.ok(
    h.clock.now() - WALL >= 11_900,
    `play moved ${h.clock.now() - WALL} ms in 12 s`,
  );
  assert.equal(h.clock.getState().buffering, false);
  h.follower.stop();
});

test('played from live with answers that take 320 ms, play falls one answer behind the wall clock, not two', async () => {
  const h = liveEdge(FLIGHTS);
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  let answered = null;
  for (let i = 0; i < 400; i += 1) {
    for (const p of h.pending) p.due ??= h.t.mono + 320;
    await frame(h);
    while (h.pending.length && h.pending[0].due <= h.t.mono) {
      answered = h.pending[0].atMs;
      await h.answer(0, shortOfAsked);
    }
  }
  const behind = h.t.wall - h.clock.now();
  assert.ok(
    behind >= 0 && behind <= 320,
    `play is ${behind} ms behind the wall clock`,
  );
  // The moving end is still asked for and answered about once a second.
  assert.ok(
    answered > h.t.wall - 2 * SNAPSHOT_END_ASK_MS,
    `the newest answer is ${h.t.wall - answered} ms old`,
  );
  h.follower.stop();
});

test('played from live into a coverage end floored to 100 ms, with answers that take 320 ms, play lags no more than an answer and a floor step', async () => {
  const h = harness(FLIGHTS);
  h.setCoverage({
    start: WALL - 3_600_000,
    get end() {
      return Math.floor(h.t.wall / 100) * 100;
    },
  });
  h.advance(30_000);
  h.follower.start();
  h.clock.play();
  await flush();
  let answered = null;
  for (let i = 0; i < 400; i += 1) {
    for (const p of h.pending) p.due ??= h.t.mono + 320;
    await frame(h);
    while (h.pending.length && h.pending[0].due <= h.t.mono) {
      answered = h.pending[0].atMs;
      await h.answer(0, shortOfAsked);
    }
  }
  const behind = h.t.wall - h.clock.now();
  assert.ok(
    behind >= 0 && behind <= 320 + 100,
    `play is ${behind} ms behind the wall clock`,
  );
  assert.equal(h.calls.filter((c) => c.type === 'clear').length, 0);
  // The floored end is still asked for and answered about once a second.
  assert.ok(
    answered > h.t.wall - 2 * SNAPSHOT_END_ASK_MS,
    `the newest answer is ${h.t.wall - answered} ms old`,
  );
  h.follower.stop();
});

test('above 1x from the past, play runs on past a coverage end that moves with the wall clock, and the layer clears', async () => {
  const h = liveEdge(FLIGHTS);
  h.follower.start();
  h.clock.seek(WALL - 120_000);
  await flush();
  await h.answer(0, shortOfAsked);
  h.clock.play({ rate: 60 });
  await flush();
  // Answers take 150 ms and arrive between 16 ms frames.
  let nextFrame = h.t.mono + 16;
  // Where play and the coverage end stood when the layer first cleared, and
  // the loads asked for before it.
  let firstClear = null;
  const noteClear = () => {
    const at = h.calls.findIndex((c) => c.type === 'clear');
    if (firstClear || at < 0) return;
    firstClear = {
      cursor: h.clock.now(),
      end: h.t.wall,
      loaded: loads(h.calls.slice(0, at)),
    };
  };
  for (let frames = 0; frames < 600;) {
    for (const p of h.pending) p.due ??= h.t.mono + 150;
    const due = h.pending.reduce((m, p) => Math.min(m, p.due), Infinity);
    if (due < nextFrame) {
      h.advance(due - h.t.mono);
      while (h.pending.length && h.pending[0].due <= h.t.mono) {
        await h.answer(0, shortOfAsked);
        noteClear();
      }
      continue;
    }
    h.advance(nextFrame - h.t.mono);
    nextFrame += 16;
    frames += 1;
    h.clock.coverageChanged();
    await flush();
    noteClear();
  }
  // Between the asks for the moving end nothing holds play, so it passes now.
  assert.equal(h.calls.filter((c) => c.type === 'clear').length, 1);
  assert.ok(
    firstClear.cursor > firstClear.end,
    `the layer cleared with play ${firstClear.cursor - firstClear.end} ms from the coverage end`,
  );
  assert.ok(
    firstClear.loaded.some((call) => call.atMs > WALL),
    'the moving end was asked for before the layer cleared',
  );
  assert.ok(
    h.clock.now() > h.t.wall,
    `play is ${h.clock.now() - h.t.wall} ms from now`,
  );
  h.follower.stop();
});

test('only an ask for the coverage end starts the wait: the end is asked for at once after a full step answers', async () => {
  const h = harness({
    stepMs: 1_000,
    coverage: { start: WALL - 3_600_000, end: WALL + 1_500 },
  });
  h.follower.start();
  h.clock.seek(WALL);
  await flush();
  await h.answer();
  h.clock.play();
  await flush();
  assert.equal(h.pending[0]?.atMs, WALL + 1_000, 'a full step is asked for');
  h.advance(16);
  await h.answer();
  assert.deepEqual(
    loads(h.calls).map((call) => call.atMs),
    [WALL, WALL + 1_000, WALL + 1_500],
  );
  h.follower.stop();
});

test('a full step still loading holds play at once when play is already past the hold point, as on main', async () => {
  const S = WALL - 300_000;
  const h = harness(FLIGHTS);
  h.follower.start();
  h.clock.seek(S + 30_000);
  await flush();
  // The step's fixes end 5 s past it, so play is already past its hold point.
  await h.answer(0, { reachMs: S + 5_000 });
  h.clock.play();
  await flush();
  assert.equal(
    h.pending[0]?.atMs,
    S + 60_000,
    'the next full step is asked for',
  );
  await frame(h);
  assert.equal(h.clock.getState().buffering, true);
  h.follower.stop();
});

test('answers that resolve at once do not chain asks for the moving end within one task', async () => {
  const h = harness({ stepMs: 60_000, spanMs: 600_000 });
  const asked = [];
  const follower = createSnapshotTimeline({
    id: 'flights-cached',
    clock: h.clock,
    source: () => ({
      getSnapshot() {},
      timeline: {
        // The moving end, read from a clock that moves on with every answer.
        coverage: () => ({ start: WALL - 3_600_000, end: h.t.wall }),
        stepMs: 60_000,
        spanMs: 600_000,
        subscribe: () => () => {},
      },
    }),
    load: (atMs) => {
      asked.push(atMs);
      // Cap a chain that would never end, as a cached source's would.
      if (asked.length > 50) return new Promise(() => {});
      h.t.wall += 1;
      h.t.mono += 1;
      return Promise.resolve({ reachMs: atMs });
    },
    clear: () => {},
    resumeLive: () => true,
    now: () => h.t.mono,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  h.advance(30_000);
  follower.start();
  h.clock.play();
  await flush();
  assert.deepEqual(
    asked,
    [WALL, WALL + 30_001],
    'the step at WALL, then the moving end once',
  );
  follower.stop();
});
