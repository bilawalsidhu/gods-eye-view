import test from 'node:test';
import assert from 'node:assert/strict';
import { floorNearEye } from './recordPolicy.js';

test('a floor is near the eye within 150 km of the camera, its height counted', () => {
  // Right under a camera 2 km up.
  assert.equal(floorNearEye(39, -77, 2, 39, -77), true);
  // 100 km along the ground from a low camera.
  assert.equal(floorNearEye(39, -77, 2, 39.9, -77), true);
  // 200 km along the ground.
  assert.equal(floorNearEye(39, -77, 2, 40.8, -77), false);
  // Right under a camera 200 km up.
  assert.equal(floorNearEye(39, -77, 200, 39, -77), false);
  // Right under a whole-globe view.
  assert.equal(floorNearEye(39, -77, 23_000, 39, -77), false);
  // No camera.
  assert.equal(floorNearEye(null, null, 0, 39, -77), false);
  // An unknown height counts as on the ground.
  assert.equal(floorNearEye(39, -77, Number.NaN, 39, -77), true);
  // Another radius.
  assert.equal(floorNearEye(39, -77, 2, 39.1, -77, 25), true);
  assert.equal(floorNearEye(39, -77, 30, 39, -77, 25), false);
});
