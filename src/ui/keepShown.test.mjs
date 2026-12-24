// src/ui/keepShown.test.mjs — a recomputed list that shows the same keeps
// the last one, item by item and as a whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepItems, keepRecord, sameFields, sameValue } from './keepShown.js';

test('sameValue compares arrays and plain objects down its depth, the rest by identity', () => {
  const record = { id: 'r' };
  assert.equal(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }, 3), true);
  assert.equal(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }, 3), false);
  // Past the depth, objects compare by identity.
  assert.equal(sameValue({ a: { b: 2 } }, { a: { b: 2 } }, 1), false);
  assert.equal(sameValue({ a: record }, { a: record }, 1), true);
  assert.equal(sameValue({ a: 1 }, { a: 1, b: undefined }, 2), false);
  assert.equal(sameValue([1, 2], [1, 2, 3], 2), false);
  assert.equal(sameValue(new Map(), new Map(), 3), false);
  assert.equal(sameValue(Number.NaN, Number.NaN, 0), true);
});

test('sameFields compares only the fields named', () => {
  assert.equal(
    sameFields({ id: 'a', at: 1 }, { id: 'a', at: 2 }, ['id']),
    true,
  );
  assert.equal(
    sameFields({ id: 'a', n: 1 }, { id: 'a', n: 2 }, ['id', 'n']),
    false,
  );
});

test('keepItems keeps the same items, and the whole list when every one is in place', () => {
  const same = (a, b) => a.n === b.n;
  const previous = [
    { id: 'a', n: 1 },
    { id: 'b', n: 2 },
  ];
  assert.equal(
    keepItems(
      previous,
      [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
      ],
      same,
    ),
    previous,
  );
  const changed = keepItems(
    previous,
    [
      { id: 'a', n: 1 },
      { id: 'b', n: 3 },
    ],
    same,
  );
  assert.notEqual(changed, previous);
  assert.equal(changed[0], previous[0]);
  assert.deepEqual(changed[1], { id: 'b', n: 3 });
  // A new order is a new list of the same items.
  const moved = keepItems(
    previous,
    [
      { id: 'b', n: 2 },
      { id: 'a', n: 1 },
    ],
    same,
  );
  assert.notEqual(moved, previous);
  assert.deepEqual(moved, [previous[1], previous[0]]);
  assert.equal(moved[0], previous[1]);
  const none = [];
  assert.equal(keepItems(none, [], same), none);
  assert.equal(keepItems(undefined, previous, same), previous);
});

test('keepRecord keeps the same entries, and the whole record when every one is', () => {
  const same = (a, b) => sameValue(a, b, 2);
  const previous = { a: { n: 1 }, b: { n: 2 } };
  assert.equal(
    keepRecord(previous, { a: { n: 1 }, b: { n: 2 } }, same),
    previous,
  );
  const changed = keepRecord(previous, { a: { n: 1 }, b: { n: 3 } }, same);
  assert.notEqual(changed, previous);
  assert.equal(changed.a, previous.a);
  assert.deepEqual(changed.b, { n: 3 });
  // An entry gone or added is a new record.
  assert.notEqual(keepRecord(previous, { a: { n: 1 } }, same), previous);
  const empty = {};
  assert.equal(keepRecord(empty, {}, same), empty);
});
