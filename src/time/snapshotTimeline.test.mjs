import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldClock } from './worldClock.js';
import {
  createSnapshotTimeline,
  SNAPSHOT_HOLD_MARGIN_MS,
  SNAPSHOT_AHEAD_MS,
  SNAPSHOT_EVERY_MS,
  SNAPSHOT_KEEP_MISSING_MS,
  SNAPSHOT_PREFETCH_MS,
  SNAPSHOT_REST_MS,
  SNAPSHOT_STRIDE_MAX_MS,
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
  also = [],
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
    load: (atMs, { signal, replace, quiet, applying }) =>
      new Promise((resolve, reject) => {
        calls.push({ type: 'load', atMs, replace });
        pending.push({
          atMs,
          replace,
          quiet,
          signal,
          applying,
          resolve,
          reject,
        });
      }),
    clear: () => calls.push({ type: 'clear' }),
    resumeLive: () => {
      calls.push({ type: 'live' });
      return live();
    },
    now: () => t.mono,
    ...timers,
  });
  // Other layers following the same clock, and when each asks.
  const others = also.map((id) => {
    const asked = [];
    const layer = createSnapshotTimeline({
      id,
      clock,
      source: () => source,
      load: async (atMs) => {
        asked.push({ atMs, at: t.mono });
        return true;
      },
      clear() {},
      resumeLive: () => true,
      now: () => t.mono,
      ...timers,
    });
    return { layer, asked };
  });
  return {
    t,
    clock,
    follower,
    others,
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
    async answer(index = 0, value = true) {
      pending.splice(index, 1)[0].resolve(value);
      await flush();
    },
  };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
const loads = (calls) => calls.filter((call) => call.type === 'load');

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

test('the layer tells the time its source covers while it follows the clock', () => {
  const h = harness({ coverage: null });
  assert.equal(h.follower.coverage(), null, 'not started');
  h.follower.start();
  assert.equal(h.follower.coverage(), null, 'coverage not known yet');
  h.setCoverage({ start: WALL - 7_200_000, end: WALL });
  assert.deepEqual(h.follower.coverage(), {
    start: WALL - 7_200_000,
    end: WALL,
  });
  h.setCoverage({ start: WALL, end: WALL - 1 });
  assert.equal(h.follower.coverage(), null, 'an end before the start is none');
  h.follower.stop();
  assert.equal(h.follower.coverage(), null, 'stopped');
});

test('a read of the time shown that fails tells the clock; a load says whether it is quiet', async () => {
  const h = harness();
  h.follower.start();
  await flush();
  h.clock.seek(WALL - 600_000);
  h.clock.pause();
  await flush();
  assert.equal(h.pending[0].replace, true);
  assert.equal(h.pending[0].quiet, false, 'a jump is not quiet');
  let heard = 0;
  const off = h.clock.subscribe(() => {
    heard += 1;
  });
  await h.answer(0, false);
  assert.ok(heard > 0, 'the failure was told');
  off();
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
  // Paused on a step after the newest: the step there.
  const newest = loads(h.calls).at(-1).atMs;
  h.clock.seek(newest + 3 * STEP + 1_000);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: newest + 3 * STEP,
    replace: true,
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

test('paused, a move to the next step asks for it, however far the fixes might reach', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  // Within the step loaded: nothing more to ask for.
  h.clock.seek(at + STEP - 1_000);
  await flush();
  assert.equal(loads(h.calls).length, 1);
  // Its contacts' fixes may end anywhere past it: the step moved to is asked
  // for, nothing cleared.
  const before = h.calls.length;
  h.clock.seek(at + STEP + 1_000);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  assert.deepEqual(h.calls.slice(before), [
    { type: 'load', atMs: at + STEP, replace: true },
  ]);
  assert.equal(h.clock.getState().buffering, false);
  // Moving within that step while it loads asks for nothing more.
  h.clock.seek(at + STEP + 2_000);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  await h.answer();
  h.clock.seek(at + STEP + 3_000);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  h.follower.stop();
});

test('paused, moves back and forth before anything loads end on the step of the time', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  // Back, forward past the loaded step, and back again: the earlier step is
  // asked for afresh, the later one dropped.
  h.clock.seek(at - STEP);
  await flush();
  h.clock.seek(at + STEP);
  await flush();
  assert.equal(h.pending.at(-1).signal.aborted, true);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  const later = h.pending.at(-1);
  h.clock.seek(at - STEP);
  await flush();
  assert.equal(later.signal.aborted, true);
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at - STEP,
    replace: true,
  });
  // Forward again and back to the step loaded: nothing still loading takes
  // its place.
  h.clock.seek(at + STEP);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  const count = loads(h.calls).length;
  h.clock.seek(at);
  await flush();
  assert.equal(h.pending.at(-1).signal.aborted, true);
  assert.equal(loads(h.calls).length, count);
  h.follower.stop();
});

test('paused, a drag forward asks only for the step it comes to rest on', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (let step = 1; step <= 8; step++) {
    h.clock.seek(at + step * STEP);
    h.advance(SNAPSHOT_REST_MS - 1);
    await flush();
  }
  assert.equal(loads(h.calls).length, 1);
  h.advance(1);
  await flush();
  assert.deepEqual(loads(h.calls).slice(1), [
    { type: 'load', atMs: at + 8 * STEP, replace: true },
  ]);
  // Playing on, or back at live, before it rests: nothing asked for it.
  await h.answer();
  h.clock.seek(at + 10 * STEP);
  h.clock.goLive();
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  assert.equal(loads(h.calls).length, 2);
  h.follower.stop();
});

test('play from a step moved on to while paused waits where the loaded fixes end', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at + 20 * STEP);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  h.clock.play();
  h.advance(1_000);
  h.clock.coverageChanged();
  await flush();
  assert.equal(h.clock.getState().buffering, true);
  await h.answer();
  assert.equal(h.clock.getState().buffering, false);
  h.follower.stop();
});

test('paused, a reload dropped by a move forward is asked for again back on its step', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  h.clock.seek(at + STEP);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  assert.equal(h.pending.at(-1).atMs, at + STEP);
  h.clock.seek(at);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at,
    replace: true,
  });
  assert.equal(h.pending.at(-1).signal.aborted, false);
  h.follower.stop();
});

test('paused, a better answer told while a dropped step loaded is asked for back on the newest', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at + STEP);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  for (const listener of h.coverageListeners) listener();
  await flush();
  h.clock.seek(at);
  await flush();
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at,
    replace: true,
  });
  assert.equal(h.pending.at(-1).signal.aborted, false);
  h.follower.stop();
});

test('playing, a seek drops a step asked for while paused at another time', async () => {
  const h = harness({ spanMs: 20 * STEP });
  h.follower.start();
  const at = WALL - 60 * STEP;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.seek(at + 8 * STEP);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  const paused = h.pending.at(-1);
  assert.equal(paused.atMs, at + 8 * STEP);
  h.clock.play();
  h.clock.seek(at + STEP);
  await flush();
  assert.equal(paused.signal.aborted, true);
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
  // The next, passing over the steps between, is not due yet.
  assert.ok(newest > time, 'steps asked for ahead of the time');
  assert.ok(newest + RATE * SNAPSHOT_AHEAD_MS - time >= ahead);
  assert.ok(
    newest - time < RATE * SNAPSHOT_AHEAD_MS + SNAPSHOT_STRIDE_MAX_MS,
    'and no further',
  );
  assert.ok(
    loads(h.calls).every((call, k) => k === 0 || call.replace === false),
    'each in step with the last, moving contacts on',
  );
  h.follower.stop();
});

/** The times asked for while playing at `rate` for `forMs` of real time, and
 * the harness they were asked of. */
async function playedAt(rate, forMs) {
  const h = harness({
    spanMs: 1_200_000,
    stepMs: 60_000,
    coverage: { start: WALL - 14_400_000, end: WALL },
  });
  h.follower.start();
  const at = WALL - 7_200_000;
  h.furthest = 0;
  h.nearest = Infinity;
  h.steps = new Set();
  const answerAll = async () => {
    while (h.pending.length) {
      h.steps.add(h.follower.stepsApplied());
      const ahead = h.pending[0].atMs - h.clock.now();
      h.furthest = Math.max(h.furthest, ahead);
      if (h.clock.isPlaying() && h.clock.now() > at + 60_000)
        h.nearest = Math.min(h.nearest, ahead);
      await h.answer();
    }
  };
  h.answerAll = answerAll;
  h.clock.seek(at);
  await flush();
  await answerAll();
  h.clock.setRate(rate);
  h.clock.play();
  for (let ms = 0; ms < forMs; ms += 100) {
    h.advance(100);
    h.clock.coverageChanged();
    await flush();
    await answerAll();
  }
  return { h, times: loads(h.calls).map((call) => call.atMs - at) };
}

test('with fixes past each snapshot, a fast play asks for a snapshot about every SNAPSHOT_EVERY_MS', async () => {
  const { h, times } = await playedAt(60, 20_000);
  const stride = 60 * SNAPSHOT_EVERY_MS;
  assert.ok(times.length > 3);
  times.forEach((time, k) => assert.equal(time, k * stride));
  // Each is asked for while the newest is still ahead of the time, by about
  // SNAPSHOT_AHEAD_MS of play, and no sooner.
  assert.ok(h.nearest >= 60 * SNAPSHOT_AHEAD_MS + stride - 2 * 6_000);
  assert.ok(h.furthest <= 60 * SNAPSHOT_AHEAD_MS + stride);
  assert.deepEqual([...h.steps].sort(), [1, 6], 'the first, then each');
  assert.equal(h.follower.stepsApplied(), 1, 'none being applied');
  // Stopped, the snapshot of the very step it stopped at is asked for.
  h.advance(1_100);
  h.clock.pause();
  h.clock.coverageChanged();
  await flush();
  const last = loads(h.calls).at(-1);
  assert.equal(last.atMs, Math.floor(h.clock.now() / 60_000) * 60_000);
  assert.equal(last.replace, true);
  h.follower.stop();
});

/**
 * Play `legs` (`{rate, forMs}`), each load after the first answered
 * `delays[k]` ms after it is asked for (none: at once), or failed for
 * 'fails'. For each applied: the clock then, and how long a contact it lacks
 * is kept.
 */
async function appliedOver(legs, delays) {
  const h = harness({
    spanMs: 1_200_000,
    stepMs: 60_000,
    coverage: { start: WALL - 14_400_000, end: WALL },
  });
  h.follower.start();
  h.clock.seek(WALL - 7_200_000);
  await flush();
  const applied = [{ at: h.clock.now(), keepMs: h.follower.keepMissingMs() }];
  await h.answer();
  let asked = 0;
  let left = null;
  h.clock.play();
  for (const { rate, forMs } of legs) {
    h.clock.setRate(rate);
    for (let ms = 0; ms < forMs; ms += 100) {
      h.advance(100);
      h.clock.coverageChanged();
      await flush();
      if (!h.pending.length) continue;
      left ??= delays[asked++] ?? 0;
      if (left === 'fails') {
        h.pending.shift().reject(new Error('down'));
        left = null;
        await flush();
        continue;
      }
      if (left > 0) {
        left -= 100;
        continue;
      }
      left = null;
      applied.push({
        at: h.clock.now(),
        keepMs: h.follower.keepMissingMs(),
      });
      await h.answer();
    }
  }
  h.follower.stop();
  return applied;
}

/** One snapshot's lack never takes a contact away; the next one's does, or,
 * where some came close together around a late one, at most the fourth's
 * (`within`), for those not seen for over SNAPSHOT_KEEP_MISSING_MS. */
function keptThroughOne(applied, name, within = 2) {
  for (let k = 1; k < applied.length; k++) {
    const { at, keepMs } = applied[k];
    assert.ok(at - applied[k - 1].at < keepMs, `${name}: kept at ${k}`);
    const before = applied[k - within];
    if (before && at - before.at > 2 * SNAPSHOT_KEEP_MISSING_MS)
      assert.ok(at - before.at >= keepMs, `${name}: gone at ${k}`);
  }
}

test('a contact one snapshot lacks is kept through it, however late it comes', async () => {
  const fast = [{ rate: 60, forMs: 40_000 }];
  const steady = await appliedOver(fast, []);
  assert.ok(steady.length > 4);
  keptThroughOne(steady, 'steady');
  const late = await appliedOver(fast, [0, 0, 6_500, 0, 6_500]);
  assert.ok(late.length > 4);
  assert.ok(
    late.some(({ at }, k) => k > 0 && at - late[k - 1].at > 540_000),
    "over one and a half times the snapshots' distance",
  );
  keptThroughOne(late, 'late', 4);
  const failed = await appliedOver(fast, [0, 0, 'fails', 0]);
  assert.ok(
    failed.some(({ at }, k) => k > 0 && at - failed[k - 1].at > 540_000),
  );
  keptThroughOne(failed, 'failed', 4);
});

test('slowed down after a fast play, a contact the next snapshot lacks is kept through it', async () => {
  for (const [from, to] of [
    [60, 1],
    [60, 10],
    [120, 1],
    [300, 10],
  ]) {
    const applied = await appliedOver(
      [
        { rate: from, forMs: 15_000 },
        { rate: to, forMs: 1_500_000 / to },
      ],
      [],
    );
    assert.ok(applied.length > 4);
    keptThroughOne(applied, `${from}x to ${to}x`);
  }
});

test('played a step at a time, a contact is kept SNAPSHOT_KEEP_MISSING_MS', async () => {
  const applied = await appliedOver([{ rate: 10, forMs: 40_000 }], []);
  assert.ok(applied.length > 4);
  for (const { keepMs } of applied)
    assert.equal(keepMs, SNAPSHOT_KEEP_MISSING_MS);
});

test('however fast it plays, snapshots stay within SNAPSHOT_STRIDE_MAX_MS of each other and no further ahead', async () => {
  for (const rate of [120, 300]) {
    const { h, times } = await playedAt(rate, 12_000);
    assert.ok(times.length > 3);
    times.forEach((time, k) =>
      assert.equal(time, k * SNAPSHOT_STRIDE_MAX_MS, `${rate}x`),
    );
    // The furthest a snapshot's own fixes reach back: its span.
    assert.ok(h.furthest <= 1_200_000);
    h.follower.stop();
  }
});

test('a play slower than a step in SNAPSHOT_EVERY_MS asks for every step', async () => {
  for (const rate of [1, 10]) {
    const { h, times } = await playedAt(rate, 300_000 / rate);
    assert.ok(times.length > 3);
    times.forEach((time, k) => assert.equal(time, k * 60_000));
    assert.deepEqual([...h.steps], [1]);
    h.follower.stop();
  }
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

test('the rows applied reach only as far as the snapshot’s fixes, when that is short of the span', async () => {
  const SPAN = 600_000;
  const h = harness({ spanMs: SPAN });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer(0, { reachMs: at + 120_000 });
  assert.equal(h.follower.knowsAt(at + 240_000), true, 'within the span');
  assert.equal(h.follower.reachesAt(at + 120_000), true);
  assert.equal(h.follower.reachesAt(at + 240_000), false, 'past its fixes');
  assert.equal(h.follower.reachesAt(at - 60_000), true);
  h.follower.stop();
  assert.equal(h.follower.reachesAt(at), false, 'off');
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

test('a better answer told while paused does not hold the next play', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  const reload = loads(h.calls).at(-1);
  assert.equal(reload.atMs, at, 'the time shown is loaded again');
  assert.equal(reload.replace, true);
  h.clock.play();
  await flush();
  assert.equal(h.clock.getState().buffering, false, 'play goes on meanwhile');
  h.t.mono += 1_000;
  assert.ok(h.clock.now() > at, 'the time moves on');
  // A failed reload clears nothing: the contacts shown stay.
  const clears = h.calls.filter(({ type }) => type === 'clear').length;
  await h.answer(
    h.pending.findIndex((p) => p.atMs === at && !p.signal.aborted),
    false,
  );
  assert.equal(h.calls.filter(({ type }) => type === 'clear').length, clears);
  h.follower.stop();
});

test('a quiet reload that fails while paused is asked for again', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  const before = loads(h.calls).length;
  assert.equal(h.pending.at(-1).quiet, true, 'the reload is quiet');
  await h.answer(h.pending.length - 1, false);
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, before + 1, 'asked again');
  assert.equal(loads(h.calls).at(-1).atMs, at);
  await h.answer(h.pending.length - 1);
  h.advance(SNAPSHOT_RETRY_MS);
  await flush();
  assert.equal(loads(h.calls).length, before + 1, 'once answered, no more');
  h.follower.stop();
});

test('play drops a quiet reload still loading and loads the steps it needs', async () => {
  const h = harness();
  h.follower.start();
  const at = WALL - 600_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  const reload = h.pending.at(-1);
  assert.equal(reload.atMs, at);
  h.clock.play();
  await flush();
  assert.equal(reload.signal.aborted, true, 'the reload is dropped');
  const next = loads(h.calls).at(-1);
  assert.equal(next.atMs, at + STEP, 'the next step loads');
  h.advance(3 * STEP);
  assert.ok(
    h.clock.now() <= at + STEP,
    'play holds at the step still loading, not past what is loaded',
  );
  h.follower.stop();
});

test('a better answer told while the paused time still loads is asked for once that load is in', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  h.clock.seek(WALL - 600_000);
  await flush();
  // The first of the answer is drawn; the rest lands meanwhile.
  h.setCoverage({ start: WALL - 3_600_000, end: WALL });
  await flush();
  assert.equal(loads(h.calls).length, 1, 'the load out is not dropped');
  await h.answer();
  assert.deepEqual(loads(h.calls), [
    { type: 'load', atMs: WALL - 600_000, replace: true },
    { type: 'load', atMs: WALL - 600_000, replace: true },
  ]);
  assert.equal(h.pending[0].quiet, true);
  await h.answer();
  assert.equal(h.pending.length, 0, 'asked once a notice');
  assert.equal(
    h.calls.some((call) => call.type === 'clear'),
    false,
  );
});

test('a better answer told before the time moved on is not asked for again', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  h.clock.seek(WALL - 1_800_000);
  await flush();
  h.setCoverage({ start: WALL - 3_600_000, end: WALL });
  h.clock.seek(WALL - 600_000);
  await flush();
  await h.answer(1);
  assert.deepEqual(
    loads(h.calls).map(({ atMs }) => atMs),
    [WALL - 1_800_000, WALL - 600_000],
  );
});

test('paused after a fast play, the time shown is asked for, not the time ahead that was loaded', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  h.clock.seek(WALL - 1_800_000);
  await flush();
  await h.answer();
  h.clock.setRate(5);
  h.clock.play();
  await flush();
  await h.answer();
  assert.ok(h.pending.length === 1, 'the step after loads');
  const ahead = h.pending[0];
  h.clock.pause();
  await flush();
  assert.equal(ahead.signal.aborted, true, 'a step ahead is not taken in');
  const asked = h.pending.at(-1);
  assert.equal(asked.atMs, WALL - 1_800_000);
  assert.equal(asked.replace, true);
  assert.equal(asked.quiet, true, 'the contacts shown stay meanwhile');
  await h.answer(1);
  assert.equal(h.pending.length, 1, 'nothing more while paused');
  // Playing on asks for the steps ahead again.
  h.clock.play();
  await flush();
  assert.equal(h.pending.at(-1).atMs, WALL - 1_800_000 + STEP);
  assert.equal(h.pending.at(-1).replace, false);
});

test('paused with the snapshot of the time shown the newest, only the step ahead is dropped', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  h.clock.seek(WALL - 1_800_000);
  await flush();
  await h.answer();
  h.clock.play();
  await flush();
  const ahead = h.pending[0];
  h.clock.pause();
  await flush();
  assert.equal(ahead.signal.aborted, true);
  assert.equal(h.pending.length, 1, 'nothing asked in its place');
  assert.equal(loads(h.calls).length, 2);
});

test('paused on a snapshot the source told of more for while playing, it is asked for again', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  h.clock.seek(WALL - 1_800_000);
  await flush();
  await h.answer();
  h.clock.play();
  await flush();
  for (const listener of h.coverageListeners) listener();
  h.clock.pause();
  await flush();
  const asked = h.pending.at(-1);
  assert.equal(asked.atMs, WALL - 1_800_000);
  assert.equal(asked.replace, true);
  assert.equal(asked.quiet, true);
  await h.answer(h.pending.length - 1);
  assert.equal(loads(h.calls).length, 3, 'asked for once');
});

test('moved on to the newest snapshot, an earlier step still loading does not take its place', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.setRate(5);
  h.clock.play();
  await flush();
  await h.answer();
  h.clock.pause();
  await flush();
  const earlier = h.pending.at(-1);
  assert.equal(earlier.atMs, at);
  h.clock.seek(at + STEP);
  await flush();
  assert.equal(earlier.signal.aborted, true);
  // Back again, the earlier step is asked for again.
  h.clock.seek(at);
  await flush();
  assert.equal(h.pending.at(-1).atMs, at);
  assert.equal(h.pending.at(-1).signal.aborted, false);
});

test('a move within the newest snapshot keeps the reload of it that is still loading', async () => {
  const h = harness({ spanMs: 60 * STEP });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  const reload = h.pending.at(-1);
  assert.equal(reload.atMs, at);
  h.clock.seek(at + STEP - 1_000);
  await flush();
  assert.equal(reload.signal.aborted, false);
  // On to the next step: once the time rests there, its snapshot stands in
  // for every contact, as the reload it drops would have.
  h.clock.seek(at + STEP);
  await flush();
  assert.equal(reload.signal.aborted, false);
  h.advance(SNAPSHOT_REST_MS);
  await flush();
  assert.equal(reload.signal.aborted, true);
  assert.deepEqual(loads(h.calls).at(-1), {
    type: 'load',
    atMs: at + STEP,
    replace: true,
  });
});

test('paused while the rows of the time shown go in, they all go in', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  h.clock.play();
  h.advance(STEP + 100);
  h.clock.coverageChanged();
  await flush();
  const next = h.pending.at(-1);
  assert.equal(next.atMs, at + STEP);
  next.applying();
  h.clock.pause();
  await flush();
  assert.equal(next.signal.aborted, false);
});

test('a reload dropped by play is asked for again when paused on the same snapshot', async () => {
  const h = harness({ spanMs: 6 * STEP });
  h.follower.start();
  const at = WALL - 1_800_000;
  h.clock.seek(at);
  await flush();
  await h.answer();
  for (const listener of h.coverageListeners) listener();
  await flush();
  const reload = h.pending.at(-1);
  h.clock.play();
  await flush();
  assert.equal(reload.signal.aborted, true);
  h.clock.pause();
  await flush();
  assert.equal(h.pending.at(-1).atMs, at);
  assert.equal(h.pending.at(-1).replace, true);
  assert.equal(h.pending.at(-1).signal.aborted, false);
});

test('layers following one clock ask for a snapshot in turns, each step by all; one that stops gives up its turn', async () => {
  const h = harness({
    spanMs: 1_200_000,
    stepMs: 60_000,
    coverage: { start: WALL - 14_400_000, end: WALL },
    also: ['ships', 'buses'],
  });
  const [ships, buses] = h.others;
  h.follower.start();
  ships.layer.start();
  buses.layer.start();
  const at = WALL - 7_200_000;
  h.clock.seek(at);
  await flush();
  while (h.pending.length) await h.answer();
  h.clock.setRate(10);
  h.clock.play();
  const planes = [];
  const play = async (ms) => {
    for (let k = 0; k < ms; k += 100) {
      h.advance(100);
      h.clock.coverageChanged();
      await flush();
      while (h.pending.length) {
        planes.push({ atMs: h.pending[0].atMs, at: h.t.mono });
        await h.answer();
      }
    }
  };
  await play(40_000);
  const askedAt = (list, atMs) => list.find((ask) => ask.atMs === atMs)?.at;
  const steps = planes.slice(-3).map((ask) => ask.atMs);
  assert.equal(steps.length, 3);
  for (const step of steps) {
    const turns = [buses.asked, ships.asked, planes].map((list) =>
      askedAt(list, step),
    );
    assert.ok(turns.every(Number.isFinite), 'every layer asked for it');
    assert.ok(turns[1] - turns[0] >= 1_000, 'buses, then ships');
    assert.ok(turns[2] - turns[1] >= 1_000, 'then planes');
  }
  ships.layer.stop();
  await play(20_000);
  const last = planes.at(-1);
  const gap = last.at - askedAt(buses.asked, last.atMs);
  assert.ok(gap >= 1_000 && gap < 2_000, 'buses are next to planes now');
  buses.layer.stop();
  h.follower.stop();
});
