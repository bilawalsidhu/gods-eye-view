import assert from 'node:assert/strict';
import test from 'node:test';
import { snapToHalfPixel, snapToPixel } from './pixelSnap.js';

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
