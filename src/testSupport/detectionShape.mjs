import assert from 'node:assert/strict';
import { declareDetectionFields } from '../data/detectionFields.js';

const declared = () => {
  const object = {};
  declareDetectionFields(object);
  return Object.keys(object);
};

/**
 * Assert a layer's detection object is one shape: the same fields in the
 * same order after a pass as before it, detection's among them.
 * @param {object} object What one pass gave.
 * @param {() => object} again The next pass, after what it reads changed.
 */
export function assertOneShape(object, again) {
  const keys = Object.keys(object);
  for (const name of declared()) assert.ok(keys.includes(name), name);
  const next = again();
  assert.equal(next, object, 'the same kept object');
  assert.deepEqual(Object.keys(next), keys);
}
