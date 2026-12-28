import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from './model.js';
import { createCalibration } from './calibration.js';
import { DEFAULT_CAMERA_CALIBRATION } from './policy.js';

const parts = {};
parts.model = createModel({
  state: {},
  services: {
    focus: { focusPassIsNeeded: () => false, getFocusTarget: () => null },
  },
  parts,
  source: null,
});
parts.calibration = createCalibration({ state: {}, services: {}, parts });

test('cameras without a calibration of their own share one frozen default, the same values', () => {
  const a = { id: 'a', lat: 40.7, lon: -74, headingDeg: 90 };
  const b = {
    id: 'b',
    lat: 51.5,
    lon: -0.1,
    calibration: DEFAULT_CAMERA_CALIBRATION,
  };
  parts.model.ensureCameraPose(a);
  parts.model.ensureCameraPose(b);
  assert.equal(a.calibration, b.calibration);
  assert.ok(Object.isFrozen(a.calibration));
  assert.deepEqual(
    a.calibration,
    parts.calibration.normalizeCalibration(DEFAULT_CAMERA_CALIBRATION),
  );
  // Called again, it keeps the shared one.
  parts.model.ensureCameraPose(a);
  assert.equal(a.calibration, b.calibration);
  // A camera with its own keeps its own, normalised.
  const c = { id: 'c', lat: 1, lon: 1, calibration: { headingDeg: 12.34 } };
  parts.model.ensureCameraPose(c);
  assert.notEqual(c.calibration, a.calibration);
  assert.equal(c.calibration.headingDeg, 12.3);
});
