import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIEW_BAND_BOUNDS_M,
  VIEW_BAND_HYSTERESIS,
  nextBand,
} from '../../data/viewBands.js';
import { LAYER_POLICY } from '../../smartLayers/policy.js';
import { ACTIVATION_ALTITUDE } from './policy.js';

test('Street Traffic is drawn at every height Smart Layers has it on', () => {
  assert.equal(
    ACTIVATION_ALTITUDE,
    Math.round(VIEW_BAND_BOUNDS_M[5] * (1 + VIEW_BAND_HYSTERESIS)),
  );
  assert.equal(ACTIVATION_ALTITUDE, 8_960);
  assert.deepEqual(LAYER_POLICY.traffic.roles, [
    null,
    null,
    null,
    null,
    null,
    null,
    'on',
  ]);
  // A view that came down into District holds it up to the ceiling, and
  // leaves it one metre above.
  assert.equal(nextBand(6, ACTIVATION_ALTITUDE), 6);
  assert.equal(nextBand(6, ACTIVATION_ALTITUDE + 1), 5);
});
