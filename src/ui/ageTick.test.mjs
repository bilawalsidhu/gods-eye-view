import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import {
  collectShownAges,
  noteShownAge,
  onAgeTick,
  sameAgeSpan,
  scheduleAgeTick,
} from './ageTick.js';

/** A surface showing an age of `ms` at wall time `now`, and arming for it. */
const show = (ms, now, options) => {
  const collected = collectShownAges(() => noteShownAge(ms, now), options);
  scheduleAgeTick(collected.dueAt, now);
  return collected;
};

test('the age clock fires when the soonest shown age would read differently', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let fired = 0;
  const off = onAgeTick(() => fired++);
  try {
    // 3 min 10 s reads differently in 50 s.
    assert.equal(show(190_000, 0).showsAge, true);
    mock.timers.tick(49_000);
    assert.equal(fired, 0);
    mock.timers.tick(1_100);
    assert.equal(fired, 1);
    // Never sooner than a second, however close the change.
    show(12_990, Date.now());
    mock.timers.tick(999);
    assert.equal(fired, 1);
    mock.timers.tick(10);
    assert.equal(fired, 2);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('wording an age arms nothing: only a surface arms for what it shows', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let fired = 0;
  const off = onAgeTick(() => fired++);
  try {
    noteShownAge(5_000, 0);
    const { dueAt } = collectShownAges(() => noteShownAge(5_000, 0));
    assert.equal(dueAt, 1_020, 'the surface learns when it would change');
    mock.timers.tick(60_000);
    assert.equal(fired, 0);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('ages counted to a paused world clock never run the wall-clock timer', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let fired = 0;
  const off = onAgeTick(() => {
    fired++;
    show(10 * 60_000, Date.now(), { worldClock: true });
  });
  try {
    const { showsAge, dueAt } = show(10 * 60_000, 0, { worldClock: true });
    assert.equal(showsAge, true);
    assert.equal(dueAt, Infinity);
    mock.timers.tick(10 * 60_000);
    assert.equal(fired, 0);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('the clock waits while the page is hidden, leaves no timer and keeps a second between firings', () => {
  const hadDocument = Object.hasOwn(globalThis, 'document');
  const priorDocument = globalThis.document;
  const page = new EventTarget();
  page.hidden = false;
  globalThis.document = page;
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fired = [];
  const off = onAgeTick(() => fired.push(Date.now()));
  try {
    show(30_000, 0);
    page.hidden = true;
    // Due while hidden: owed, not run.
    mock.timers.tick(5_000);
    assert.deepEqual(fired, []);
    // An age shown while hidden arms nothing.
    show(10_000, Date.now());
    mock.timers.tick(5_000);
    assert.deepEqual(fired, []);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.deepEqual(fired, [10_000]);
    // A second catch-up within the second waits its turn.
    page.hidden = true;
    show(1_500, Date.now());
    mock.timers.tick(100);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(fired.length, 1, 'the catch-up waits a second');
    mock.timers.tick(1_000);
    assert.ok(
      fired.length === 2 && fired[1] - fired[0] >= 1_000,
      String(fired),
    );
    // Armed again, then the last listener leaves: no timer is left behind.
    show(5_000, Date.now());
    off();
    const listen = onAgeTick(() => fired.push(-1));
    mock.timers.tick(60_000);
    listen();
    assert.equal(fired.length, 2);
  } finally {
    off();
    mock.timers.reset();
    if (hadDocument) globalThis.document = priorDocument;
    else delete globalThis.document;
  }
});

test('an age words the same over the span of its count', () => {
  assert.deepEqual(sameAgeSpan(3 * 60_000 + 10_000), {
    from: 3 * 60_000,
    to: 4 * 60_000,
  });
  assert.deepEqual(sameAgeSpan(500), { from: 0, to: 2_000 });
  assert.deepEqual(sameAgeSpan(12_400), { from: 12_000, to: 13_000 });
});
