import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIEW_BAND_BOUNDS_M,
  VIEW_BAND_HYSTERESIS,
  nextBand,
} from '../../data/viewBands.js';
import { LAYER_POLICY, planSmartLayers } from '../../smartLayers/policy.js';
import { ACTIVATION_ALTITUDE, CITY_OVERVIEW_MAX_ALTITUDE } from './policy.js';

test('without a coarse flow source Street Traffic starts and stops at the detail threshold', () => {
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

test('City admits only verified coarse flow, honoring layer locks, coverage and clock restrictions', () => {
  assert.equal(CITY_OVERVIEW_MAX_ALTITUDE, 50_400);
  assert.equal(nextBand(5, CITY_OVERVIEW_MAX_ALTITUDE), 5);
  assert.equal(nextBand(5, CITY_OVERVIEW_MAX_ALTITUDE + 1), 4);
  const lookAt = { lat: 30.27, lon: -97.74 };
  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    for (const profile of ['desktop', 'constrained']) {
      const city = {
        lookAt,
        band: 5,
        tier,
        profile,
        cityFlow: true,
        camerasNear: true,
      };
      const enabled = (extra = {}) =>
        planSmartLayers({ ...city, ...extra }).enable.includes('traffic');
      assert.ok(enabled());
      assert.ok(!enabled({ cityFlow: false }));
      assert.ok(!enabled({ tier: undefined }));
      assert.ok(!enabled({ band: 4 }));
      assert.ok(!enabled({ lookAt: { lat: 0, lon: -145 } }));
      assert.ok(!enabled({ timeMode: 'replay' }));
      assert.ok(!enabled({ eligible: (id) => id !== 'traffic' }));
      assert.ok(!enabled({ sessionLockedOff: ['traffic'] }));
      assert.ok(enabled({ band: 6, cityFlow: false }));
    }
  }
});
