import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageUnit } from './ageUnit.js';

test('an age counts down to its largest whole unit', () => {
  assert.deepEqual(ageUnit(0), { count: 1, unit: 's' });
  assert.deepEqual(ageUnit(59_999), { count: 59, unit: 's' });
  assert.deepEqual(ageUnit(60_000), { count: 1, unit: 'm' });
  assert.deepEqual(ageUnit(3_599_999), { count: 59, unit: 'm' });
  assert.deepEqual(ageUnit(3_600_000), { count: 1, unit: 'h' });
  assert.deepEqual(ageUnit(47.9 * 3_600_000), { count: 47, unit: 'h' });
  assert.deepEqual(ageUnit(48 * 3_600_000), { count: 2, unit: 'd' });
});

test('an age is never under one second and is null when unknown', () => {
  assert.deepEqual(ageUnit(-5_000), { count: 1, unit: 's' });
  assert.equal(ageUnit(Number.NaN), null);
  assert.equal(ageUnit(undefined), null);
  assert.equal(ageUnit(Infinity), null);
});
