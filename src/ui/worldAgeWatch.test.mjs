import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorldAgeWatch } from './worldAgeWatch.js';

const T = Date.UTC(2026, 5, 1, 12);
const MINUTE = 60_000;

function fakeClock(start) {
  const clock = {
    time: start,
    subscribed: 0,
    listeners: new Set(),
    subscribe(listener) {
      clock.subscribed++;
      clock.listeners.add(listener);
      return () => clock.listeners.delete(listener);
    },
    timeFor: () => () => clock.time,
    move(ms) {
      clock.time += ms;
      for (const listener of [...clock.listeners]) listener();
    },
  };
  return clock;
}

const statsAt = (atMs) => ({ stale: true, lastUpdate: T - 3 * MINUTE, atMs });

test('playback re-words an age only when its count changes, following the clock once', () => {
  const clock = fakeClock(T);
  const changed = [];
  const watch = createWorldAgeWatch(clock, (ids) => {
    changed.push(...ids);
    // The surface re-words from stats at the clock's time now.
    for (const id of ids) watch.watch(id, statsAt(clock.time));
  });
  watch.watch('flights', statsAt(T));
  clock.move(30_000);
  assert.deepEqual(changed, []);
  for (let step = 0; step < 6; step++) clock.move(20_000);
  assert.deepEqual(changed, ['flights', 'flights']);
  assert.equal(clock.subscribed, 1);
  assert.equal(clock.listeners.size, 1);
  watch.stop();
  assert.equal(clock.listeners.size, 0);
});

test('an age shown again after the time moved is re-worded at once, and only once', async () => {
  const clock = fakeClock(T);
  const changed = [];
  const watch = createWorldAgeWatch(clock, (ids) => changed.push(...ids));
  // Worded at T, shown again two minutes later with the clock paused.
  clock.time = T + 2 * MINUTE;
  watch.watch('flights', statsAt(T));
  await Promise.resolve();
  assert.deepEqual(changed, ['flights']);
  // Re-worded from the same lagging stats: watched, not re-worded again.
  watch.watch('flights', statsAt(T));
  await Promise.resolve();
  assert.deepEqual(changed, ['flights']);
  assert.equal(watch.has('flights'), true);
  for (let step = 0; step < 5; step++) clock.move(1_000);
  assert.deepEqual(changed, ['flights']);
  assert.equal(clock.subscribed, 1);
  watch.stop();
});
