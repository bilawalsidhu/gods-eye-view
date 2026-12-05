import test from 'node:test';
import assert from 'node:assert/strict';
import { cockpitEyeHeightM } from './cardPreviews.js';

test('the cockpit preview looks out from the reported altitude, else the height the craft is drawn at', () => {
  assert.equal(cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: 10_000 }), 10_000);
  assert.equal(cockpitEyeHeightM({ altitudeM: 3_000, renderAltitudeM: 10_000 }), 3_000);
  assert.equal(cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: null }), 60);
});
