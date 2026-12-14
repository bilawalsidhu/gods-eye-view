import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { collectShownAges, noteShownAge, onAgeTick } from './ageTick.js';

const shown = (ms, now, options) =>
  collectShownAges(() => noteShownAge(ms, now), options);

test('the age clock fires when the soonest shown age would read differently', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let fired = 0;
  const off = onAgeTick(() => fired++);
  try {
    // 3 min 10 s reads differently in 50 s.
    assert.equal(shown(190_000, 0).showsAge, true);
    mock.timers.tick(49_000);
    assert.equal(fired, 0);
    mock.timers.tick(1_100);
    assert.equal(fired, 1);
    // Never sooner than a second, however close the change.
    shown(12_990, 0);
    mock.timers.tick(999);
    assert.equal(fired, 1);
    mock.timers.tick(10);
    assert.equal(fired, 2);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('an age worded outside a showing surface registers nothing', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let fired = 0;
  const off = onAgeTick(() => fired++);
  try {
    noteShownAge(5_000, 0);
    mock.timers.tick(60_000);
    assert.equal(fired, 0);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('ages counted to a paused world clock never run the wall-clock timer', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let fired = 0;
  const off = onAgeTick(() => {
    fired++;
    // A surface re-wording its rows: the world time stands still.
    shown(10 * 60_000, 0, { worldClock: true });
  });
  try {
    const { showsAge } = shown(10 * 60_000, 0, { worldClock: true });
    assert.equal(showsAge, true, 'the surface still learns it shows an age');
    mock.timers.tick(10 * 60_000);
    assert.equal(fired, 0);
  } finally {
    off();
    mock.timers.reset();
  }
});

test('the clock waits while the page is hidden and catches up when it shows', () => {
  const hadDocument = Object.hasOwn(globalThis, 'document');
  const priorDocument = globalThis.document;
  const page = new EventTarget();
  page.hidden = true;
  globalThis.document = page;
  mock.timers.enable({ apis: ['setTimeout'] });
  let fired = 0;
  const off = onAgeTick(() => fired++);
  try {
    shown(30_000, 0);
    mock.timers.tick(5_000);
    assert.equal(fired, 0);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(fired, 1);
  } finally {
    off();
    mock.timers.reset();
    if (hadDocument) globalThis.document = priorDocument;
    else delete globalThis.document;
  }
});
