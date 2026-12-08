import test from 'node:test';
import assert from 'node:assert/strict';
import { stalkOffset, STALK } from './stalkOrbit.js';

const range = (o) => Math.hypot(o.x, o.y, o.z);
const close = (a, b, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('stalk orbit turns the eye about the target and keeps the look-down angle', () => {
  const start = { x: 0, y: -8000, z: 6000 };
  const next = stalkOffset(start, 0.2, { ...STALK, closeInPerS: 0 });
  close(range(next), range(start));
  close(next.z, start.z);
  const turned = Math.atan2(next.y, next.x) - Math.atan2(start.y, start.x);
  close((turned * 180) / Math.PI, STALK.degPerS * 0.2);
});

test('stalk orbit closes in toward its range, never past it or outward', () => {
  const far = { x: 0, y: -8000, z: 6000 };
  const next = stalkOffset(far, 0.2);
  assert.ok(range(next) < range(far) && range(next) > STALK.rangeM);
  close(next.z / range(next), far.z / range(far));
  const near = { x: 0, y: -600, z: 800 };
  close(range(stalkOffset(near, 1)), range(near));
});

test('stalk orbit caps a stalled frame and refuses an unusable offset', () => {
  const start = { x: 1000, y: 0, z: 1000 };
  const capped = stalkOffset(start, 30, { ...STALK, closeInPerS: 0 });
  close(Math.atan2(capped.y, capped.x), (STALK.degPerS * 0.25 * Math.PI) / 180);
  assert.equal(stalkOffset(null, 1), null);
  assert.equal(stalkOffset({ x: 0, y: 0, z: 0 }, 1), null);
  assert.equal(stalkOffset({ x: NaN, y: 0, z: 1 }, 1), null);
});
