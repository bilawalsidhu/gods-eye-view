import test from 'node:test';
import assert from 'node:assert/strict';
import { firesByPower } from './fireOrder.js';

const byComparator = (fires) => [...fires].sort((a, b) => b.frp - a.frp);

/** The two lists hold the same objects in the same order. */
function sameOrder(actual, expected) {
  assert.equal(actual.length, expected.length);
  const other = actual.findIndex((fire, i) => fire !== expected[i]);
  assert.equal(other, -1);
}

test('fires by power are in the order a comparator sorts them, ties as given', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const count of [0, 1, 2, 3, 10, 5_000]) {
    for (const steps of [1, 4, 300, 1e9]) {
      const fires = Array.from({ length: count }, (_, index) => ({
        index,
        frp: Math.floor(random() * steps) / 10,
      }));
      sameOrder(firesByPower(fires), byComparator(fires));
    }
  }
});

test('no power, a negative zero and a negative power sort as a comparator has them', () => {
  const fires = [0, -0, 3, -2, 0, -0, 3, 1e-9, -2].map((frp, index) => ({
    index,
    frp,
  }));
  const before = [...fires];
  sameOrder(firesByPower(fires), byComparator(fires));
  sameOrder(fires, before);
});
