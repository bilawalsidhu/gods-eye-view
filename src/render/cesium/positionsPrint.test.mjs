/**
 * A print of a line's positions (`PositionsPrint`) tells the same numbers
 * from any others to the bit, as comparing a copy of them did.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PositionsPrint } from './positionsPrint.js';

const positions = () =>
  Float64Array.from({ length: 600 }, (_, k) => 6.4e6 * Math.sin(k + 0.5));

test('a print matches the same numbers, wherever they are held', () => {
  const print = new PositionsPrint().take(positions());
  assert.ok(print.matches(positions()));
  const within = new Float64Array(700);
  within.set(positions(), 50);
  assert.ok(print.matches(within.subarray(50, 650)));
});

test('a print matches no line with a number changed, swapped, added or gone', () => {
  const print = new PositionsPrint().take(positions());
  const bits = new BigUint64Array(1);
  const number = new Float64Array(bits.buffer);
  for (const at of [0, 1, 299, 598, 599])
    for (const bit of [0n, 31n, 32n, 51n, 63n]) {
      const moved = positions();
      number[0] = moved[at];
      bits[0] ^= 1n << bit;
      moved[at] = number[0];
      assert.ok(!print.matches(moved), `bit ${bit} of number ${at}`);
    }
  const swapped = positions();
  [swapped[3], swapped[6]] = [swapped[6], swapped[3]];
  assert.ok(!print.matches(swapped), 'two swapped');
  // Two signs turned undo each other in a plain multiply-and-add.
  for (let k = 1; k < 600; k++) {
    const turned = positions();
    turned[0] = -turned[0];
    turned[k] = -turned[k];
    assert.ok(!print.matches(turned), `signs of 0 and ${k}`);
  }
  assert.ok(!print.matches(positions().subarray(0, 597)), 'a point gone');
  assert.ok(!print.matches([{ x: 1, y: 2, z: 3 }]), 'points, not numbers');
});

test('0 and -0 differ, and NaN is itself', () => {
  const print = new PositionsPrint().take(new Float64Array([0, NaN]));
  assert.ok(print.matches(new Float64Array([0, NaN])));
  assert.ok(!print.matches(new Float64Array([-0, NaN])));
});
