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

test('createLayerQuality steps down at most one tier below ceiling and recovers after four cheap windows', () => {
  const quality = createLayerQuality();
  assert.equal(quality.configure({ preset: 'auto', resolved: 'high' }), true);
  assert.equal(quality.adaptive(), true);
  assert.equal(quality.steppedDown(), false);
  assert.equal(quality.tier(), 'high');

  // Two bad 30-frame windows lower high -> balanced.
  for (let i = 0; i < 60; i++) quality.sample({ cpuMs: 28, gpuMs: 10 }, 60);
  assert.equal(quality.tier(), 'balanced');
  assert.equal(quality.steppedDown(), true);

  // Sustained bad motion windows never walk high below ceiling - 1 (balanced).
  for (let i = 0; i < 180; i++) quality.sample({ cpuMs: 32, gpuMs: 32 }, 60);
  assert.equal(quality.tier(), 'balanced');
  assert.equal(quality.steppedDown(), true);

  // Four cheap 30-frame windows restore balanced -> high without exceeding ceiling.
  for (let i = 0; i < 120; i++) quality.sample({ cpuMs: 8, gpuMs: 6 }, 60);
  assert.equal(quality.tier(), 'high');
  assert.equal(quality.steppedDown(), false);

  // Auto ultra clamps at high (never drops to balanced or low).
  assert.equal(quality.configure({ preset: 'auto', resolved: 'ultra' }), true);
  for (let i = 0; i < 180; i++) quality.sample({ cpuMs: 32, gpuMs: 32 }, 60);
  assert.equal(quality.tier(), 'high');
  assert.equal(quality.steppedDown(), true);

  // Fixed preset disables adaptive stepping and clears steppedDown.
  assert.equal(quality.configure({ preset: 'ultra', resolved: 'ultra' }), true);
  assert.equal(quality.adaptive(), false);
  assert.equal(quality.steppedDown(), false);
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
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    registeredIds: ALL_IDS,
    camerasNear: null,
  });
  assert.equal(plan.retire.includes('rail'), false);
  assert.equal(plan.enable.includes('traffic'), true);
  assert.equal(plan.probe.includes('cctv'), false);
});

test('G4 to G5 transition avoids churn on desktop low and balanced while preserving high and ultra', () => {
  // Desktop low (6 slots) + cityFlow: G4 reserves 1 slot so cctv does not flash
  // on (or waste a cold probe) at G4 only to be evicted by traffic at G5.
  const lowG4 = planSmartLayers({
    band: 4,
    profile: 'desktop',
    tier: 'low',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels', 'rail'],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'rail'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'rail'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.deepEqual(lowG4.enable, ['transit']);
  assert.equal(lowG4.enable.includes('cctv'), false);
  assert.equal(lowG4.enable.includes('military-installations'), false);

  const lowG4ColdProbe = planSmartLayers({
    band: 4,
    profile: 'desktop',
    tier: 'low',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
    ],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    registeredIds: ALL_IDS,
    camerasNear: null,
  });
  assert.deepEqual(lowG4ColdProbe.probe, []);

  const lowG5 = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'low',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
    ],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.deepEqual(lowG5.enable, ['traffic']);
  assert.deepEqual(lowG5.retire, []);

  // Without cityFlow, G5 does not admit traffic so low still admits cctv at G4.
  const lowG4NoCityFlow = planSmartLayers({
    band: 4,
    profile: 'desktop',
    tier: 'low',
    cityFlow: false,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
    ],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'transit', 'rail'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.deepEqual(lowG4NoCityFlow.enable, ['cctv']);

  // Desktop balanced (8 slots) + cityFlow: military-installations is not cold-admitted
  // and 1 slot is reserved on G4 so nothing admitted at G4 gets evicted at G5.
  const balG4 = planSmartLayers({
    band: 4,
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'air-quality',
    ],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'air-quality',
    ],
    hydratedIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'air-quality',
    ],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.deepEqual(balG4.enable, ['cctv']);
  assert.equal(balG4.enable.includes('military-installations'), false);
  assert.equal(balG4.enable.includes('local-datacenters'), false);

  const balG5 = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'cctv',
      'air-quality',
    ],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'cctv',
      'air-quality',
    ],
    hydratedIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'cctv',
      'air-quality',
    ],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.deepEqual(balG5.enable, ['traffic']);
  assert.deepEqual(balG5.retire, []);

  // Balanced never cold-admits military-installations at G5/G6 either, while
  // high and ultra admit it cleanly alongside all local layers and traffic.
  const balG6 = planSmartLayers({
    band: 6,
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: ['flights'],
    enabledIds: ['flights'],
    hydratedIds: ['flights'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.equal(balG6.enable.includes('military-installations'), false);

  for (const tier of ['high', 'ultra']) {
    const g4 = planSmartLayers({
      band: 4,
      profile: 'desktop',
      tier,
      cityFlow: true,
      lookAt: BOSTON,
      autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
      enabledIds: ['flights', 'military', 'ais-live-vessels'],
      hydratedIds: ['flights', 'military', 'ais-live-vessels'],
      registeredIds: ALL_IDS,
      camerasNear: true,
    });
    assert.ok(
      g4.enable.includes('military-installations'),
      `${tier} cold-admits military-installations at G4`,
    );
  }
});
