import assert from 'node:assert/strict';
import test from 'node:test';
import {
  alignOverlayAnchor,
  snapToHalfPixel,
  snapToPixel,
} from './pixelSnap.js';

// A tracked satellite held at the centre of a view 2334 x 1015 px projected at
// these, a frame apart (measured in a browser).
const X = [1166.999999999998, 1167.0000000000014];
const Y = [507.4999999999974, 507.5000000000026];

test('a corner on a half pixel snaps to the same pixel every frame', () => {
  assert.equal(snapToPixel(Y[0]), snapToPixel(Y[1]));
  assert.equal(snapToPixel(X[0]), snapToPixel(X[1]));
  assert.equal(snapToPixel(507.6), 508);
  assert.equal(snapToPixel(507.4), 507);
});

test('a line through a whole pixel snaps to the same pixel centre every frame', () => {
  assert.equal(snapToHalfPixel(X[0]), snapToHalfPixel(X[1]));
  assert.equal(snapToHalfPixel(Y[0]), snapToHalfPixel(Y[1]));
  assert.equal(snapToHalfPixel(1167), 1167.5);
  assert.equal(snapToHalfPixel(1167.7), 1167.5);
  assert.equal(snapToHalfPixel(1166.9), 1166.5);
});

for (const dpr of [1, 2]) {
  test(`a parked anchor aligns to device pixels and keeps its phase through a slow glide at DPR ${dpr}`, () => {
    const state = {};
    const at = (x, y, now) => alignOverlayAnchor({ x, y }, state, dpr, now);
    at(100.35, 200.75, 0);
    const rest = at(100.35, 200.75, 250);
    assert.equal(rest.x * dpr, Math.round(rest.x * dpr));
    assert.equal(rest.y * dpr, Math.round(rest.y * dpr));
    for (let i = 1; i <= 20; i++) {
      const next = at(100.35 + i * 0.125, 200.75 - i * 0.1, 250 + 16 * i);
      assert.ok(Math.abs(next.x - rest.x - i * 0.125) < 1e-7);
      assert.ok(Math.abs(next.y - rest.y + i * 0.1) < 1e-7);
    }
  });
}
