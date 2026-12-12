import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUFFER_LIMITS,
  bufferProblem,
  bufferStart,
  bufferStops,
  bufferable,
} from './bufferRules.js';

const DEF = { buffers: true };

test('an area, a line and a point take a buffer; the view and an item do not', () => {
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'polygon' }), 'polygon');
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'line' }), 'line');
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'point' }), 'point');
  assert.equal(bufferable(DEF, { kind: 'scene' }), null);
  assert.equal(bufferable({ buffers: false }, { kind: 'aoi', geometry: 'point' }), null);
});

test('a point, like a line, only grows', () => {
  assert.deepEqual(BUFFER_LIMITS.point, [0, 50]);
  assert.equal(bufferProblem(2, 'point'), null);
  assert.match(bufferProblem(-1, 'point'), /0 to 50 km/);
});

test('an area offers −5 … +50 km with None; a line and a point start at +1 km, with no None', () => {
  assert.deepEqual(bufferStops('polygon'), [-5, -2, -1, 0, 1, 2, 5, 10, 25, 50]);
  assert.deepEqual(bufferStops('line'), [0.5, 1, 2, 5, 10, 25, 50]);
  assert.deepEqual(bufferStops('point'), [0.5, 1, 2, 5, 10, 25, 50]);
  assert.equal(bufferStart('polygon'), 0);
  assert.equal(bufferStart('line'), 1);
  assert.equal(bufferStart('point'), 1);
});
