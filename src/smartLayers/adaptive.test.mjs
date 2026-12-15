import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayerQuality, layerLimits } from './adaptive.js';
import { LAYER_POLICY, planSmartLayers } from './policy.js';

const ALL_IDS = Object.keys(LAYER_POLICY);
const BOSTON = { lat: 42.36, lon: -71.06 };

test('layerLimits scales desktop slots and settle delays while holding mobile ceilings', () => {
  assert.deepEqual(layerLimits('desktop', 'low'), {
    maxAuto: 6,
    settleMs: 1150,
  });
  assert.deepEqual(layerLimits('desktop', 'balanced'), {
    maxAuto: 8,
    settleMs: 850,
  });
  assert.deepEqual(layerLimits('desktop', 'high'), {
    maxAuto: 10,
    settleMs: 700,
  });
  assert.deepEqual(layerLimits('desktop', 'ultra'), {
    maxAuto: 12,
    settleMs: 550,
  });
  assert.deepEqual(layerLimits('constrained', 'low'), {
    maxAuto: 5,
    settleMs: 1150,
  });
  assert.deepEqual(layerLimits('constrained', 'ultra'), {
    maxAuto: 6,
    settleMs: 1000,
  });
  assert.deepEqual(layerLimits('desktop', undefined), {
    maxAuto: 10,
    settleMs: 1300,
  });
});

test('createLayerQuality steps down after two expensive motion windows and recovers after four cheap windows', () => {
  const quality = createLayerQuality();
  assert.equal(quality.configure({ preset: 'auto', resolved: 'high' }), true);
  assert.equal(quality.adaptive(), true);
  assert.equal(quality.tier(), 'high');

  // Two bad 30-frame windows lower high -> balanced.
  for (let i = 0; i < 60; i++) quality.sample({ cpuMs: 28, gpuMs: 10 }, 60);
  assert.equal(quality.tier(), 'balanced');

  // Four cheap 30-frame windows restore balanced -> high without exceeding ceiling.
  for (let i = 0; i < 120; i++) quality.sample({ cpuMs: 8, gpuMs: 6 }, 60);
  assert.equal(quality.tier(), 'high');

  // Fixed preset disables adaptive stepping.
  assert.equal(quality.configure({ preset: 'ultra', resolved: 'ultra' }), true);
  assert.equal(quality.adaptive(), false);
  for (let i = 0; i < 90; i++) quality.sample({ cpuMs: 40, gpuMs: 40 }, 60);
  assert.equal(quality.tier(), 'ultra');
});

test('Low desktop keeps active rail alongside transit and traffic before cold camera probe', () => {
  const plan = planSmartLayers({
    band: 6,
    profile: 'desktop',
    tier: 'low',
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
    ],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    hydratedIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
    ],
    registeredIds: ALL_IDS,
    camerasNear: null,
  });
  assert.equal(plan.retire.includes('rail'), false);
  assert.equal(plan.enable.includes('traffic'), true);
  assert.equal(plan.probe.includes('cctv'), false);
});
