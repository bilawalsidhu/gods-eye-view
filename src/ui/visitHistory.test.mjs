import test from 'node:test';
import assert from 'node:assert/strict';
import { newestVisit, withVisit } from './visitHistory.js';

test('newestVisit skips unusable visits and forgets only gone ones', () => {
  const history = ['A', 'B', 'C', 'D'];
  const at = newestVisit(
    history,
    (id) => id === 'A',
    (id) => id === 'C',
  );
  assert.equal(history[at], 'A');
  assert.deepEqual(history, ['A', 'B', 'D']);
  assert.equal(
    newestVisit(history, () => false),
    -1,
  );
});

test('withVisit appends without changing the history, up to a limit', () => {
  const history = ['A', 'B'];
  assert.deepEqual(withVisit(history, 'C'), ['A', 'B', 'C']);
  assert.deepEqual(withVisit(history, 'C', 2), ['B', 'C']);
  assert.deepEqual(history, ['A', 'B']);
});
