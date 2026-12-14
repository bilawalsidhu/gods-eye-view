import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { noteShownAge, onAgeTick, shownAgeCount } from './ageTick.js';

test('the age clock fires when the soonest shown age would read differently', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let fired = 0;
    const off = onAgeTick(() => fired++);
    // 3 min 10 s reads differently in 50 s; 12 s in under a second.
    noteShownAge(190_000, 0);
    mock.timers.tick(49_000);
    assert.equal(fired, 0);
    mock.timers.tick(1_100);
    assert.equal(fired, 1);
    noteShownAge(12_400, 0);
    mock.timers.tick(700);
    assert.equal(fired, 2);
    off();
    noteShownAge(5_000, 0);
    mock.timers.tick(60_000);
    assert.equal(fired, 2, 'no listener, no timer');
  } finally {
    mock.timers.reset();
  }
});

test('every age worded is counted, so a surface knows which rows show one', () => {
  const before = shownAgeCount();
  noteShownAge(1_000, 0);
  noteShownAge(Number.NaN, 0);
  assert.equal(shownAgeCount(), before + 1);
});
