import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOUNDS_M,
  HYSTERESIS,
  LAYER_COST_MB,
  LAYER_POLICY,
  bandFor,
  nextBand,
  planSmartLayers,
  profileOf,
  timeModeOf,
} from './policy.js';

const BOSTON = { lat: 42.36, lon: -71.06 };
const ALL_IDS = Object.keys(LAYER_POLICY);

test('nextBand respects every ±12 % threshold at ±1 m in both directions and multi-band jumps', () => {
  const table = [
    [0, 1, 6_160_000, 7_840_000],
    [1, 2, 2_112_000, 2_688_000],
    [2, 3, 704_000, 896_000],
    [3, 4, 105_600, 134_400],
    [4, 5, 39_600, 50_400],
    [5, 6, 7_920, 10_080],
  ];
  for (const [upper, lower, enterLower, returnUpper] of table) {
    assert.equal(nextBand(upper, enterLower), upper, `stay ${upper} at ${enterLower}`);
    assert.equal(nextBand(upper, enterLower - 1), lower, `enter ${lower} at ${enterLower - 1}`);
    assert.equal(nextBand(lower, returnUpper), lower, `stay ${lower} at ${returnUpper}`);
    assert.equal(nextBand(lower, returnUpper + 1), upper, `return ${upper} at ${returnUpper + 1}`);
  }
  // Multi-band jumps in a single reading.
  assert.equal(nextBand(0, 500_000), 3);
  assert.equal(nextBand(0, 5_000), 6);
  assert.equal(nextBand(6, 10_000_000), 0);
  // First reading uses nominal boundaries.
  assert.equal(nextBand(null, 7_000_000), 0);
  assert.equal(nextBand(null, 6_999_999), 1);
  assert.equal(bandFor(8_999), 6);
});

test('oscillating ±10 % around every boundary never changes band', () => {
  for (let i = 0; i < BOUNDS_M.length; i++) {
    const bound = BOUNDS_M[i];
    let b = i;
    for (let step = 0; step < 6; step++) {
      b = nextBand(b, bound * (1 - 0.1));
      assert.equal(b, i);
      b = nextBand(b, bound * (1 + 0.1));
      assert.equal(b, i);
    }
    let below = i + 1;
    for (let step = 0; step < 6; step++) {
      below = nextBand(below, bound * (1 + 0.1));
      assert.equal(below, i + 1);
      below = nextBand(below, bound * (1 - 0.1));
      assert.equal(below, i + 1);
    }
  }
  assert.equal(HYSTERESIS, 0.12);
});

test('desktop and constrained band sets match the policy tables over Boston', () => {
  // Desktop descent from G0 through G6 with long dwell settled at each band.
  let owned = new Set();
  const hydrated = new Set();
  const desktopExpected = [
    ['flights', 'ais-live-vessels', 'satellites'],
    ['flights', 'ais-live-vessels', 'satellites', 'earthquakes'],
    ['flights', 'ais-live-vessels', 'earthquakes', 'weather-radar', 'satellites'],
    ['flights', 'ais-live-vessels', 'local-firms', 'weather-radar', 'fire-perimeters', 'earthquakes'],
    ['flights', 'ais-live-vessels', 'transit', 'air-quality', 'weather-radar', 'fire-perimeters', 'local-firms'],
    ['flights', 'ais-live-vessels', 'transit', 'bikeshare', 'cctv', 'air-quality', 'weather-radar', 'local-firms', 'fire-perimeters'],
    ['flights', 'ais-live-vessels', 'traffic', 'transit', 'bikeshare', 'cctv', 'air-quality', 'weather-radar', 'local-firms', 'fire-perimeters'],
  ];
  for (let band = 0; band <= 6; band++) {
    const plan = planSmartLayers({
      band,
      profile: 'desktop',
      lookAt: BOSTON,
      autoActiveIds: owned,
      enabledIds: owned,
      hydratedIds: hydrated,
      registeredIds: ALL_IDS,
      camerasNear: true,
      includeLongDwell: true,
    });
    for (const id of plan.retire) owned.delete(id);
    for (const id of plan.enable) {
      owned.add(id);
      hydrated.add(id);
    }
    assert.deepEqual(
      [...owned].sort(),
      [...desktopExpected[band]].sort(),
      `desktop band G${band}`,
    );
  }
  assert.equal(owned.size, 10, 'desktop G6 keeps all ten layers');

  // Constrained descent from G0 through G6 (max 5, no local-firms, no cctv).
  owned = new Set();
  const constrainedHydrated = new Set();
  const constrainedExpected = [
    ['flights', 'ais-live-vessels', 'satellites'],
    ['flights', 'ais-live-vessels', 'satellites', 'earthquakes'],
    ['flights', 'ais-live-vessels', 'earthquakes', 'weather-radar', 'satellites'],
    ['flights', 'ais-live-vessels', 'weather-radar', 'fire-perimeters', 'earthquakes'],
    ['flights', 'ais-live-vessels', 'transit', 'air-quality', 'weather-radar'],
    ['flights', 'ais-live-vessels', 'transit', 'bikeshare', 'air-quality'],
    ['flights', 'ais-live-vessels', 'traffic', 'transit', 'bikeshare'],
  ];
  for (let band = 0; band <= 6; band++) {
    const plan = planSmartLayers({
      band,
      profile: 'constrained',
      lookAt: BOSTON,
      autoActiveIds: owned,
      enabledIds: owned,
      hydratedIds: constrainedHydrated,
      registeredIds: ALL_IDS,
      camerasNear: true,
      includeLongDwell: true,
    });
    for (const id of plan.retire) owned.delete(id);
    for (const id of plan.enable) {
      owned.add(id);
      constrainedHydrated.add(id);
    }
    assert.deepEqual(
      [...owned].sort(),
      [...constrainedExpected[band]].sort(),
      `constrained band G${band}`,
    );
    assert.ok(owned.size <= 5);
    assert.equal(owned.has('local-firms'), false);
    assert.equal(owned.has('cctv'), false);
  }
});

test('replay sets match free and paid timeCapable tables', () => {
  const freeReplay = new Set([
    'satellites',
    'weather-radar',
    'local-firms',
    'fire-perimeters',
    'air-quality',
    'cctv',
  ]);
  const paidReplay = new Set([...freeReplay, 'flights', 'ais-live-vessels']);

  const runDescent = (capSet) => {
    const owned = new Set();
    const hydrated = new Set();
    const perBand = [];
    for (let band = 0; band <= 6; band++) {
      const plan = planSmartLayers({
        band,
        timeMode: 'replay',
        profile: 'desktop',
        lookAt: BOSTON,
        autoActiveIds: owned,
        enabledIds: owned,
        hydratedIds: hydrated,
        registeredIds: ALL_IDS,
        timeCapable: (id) => capSet.has(id),
        camerasNear: true,
        includeLongDwell: true,
      });
      for (const id of plan.retire) owned.delete(id);
      for (const id of plan.enable) {
        owned.add(id);
        hydrated.add(id);
      }
      perBand.push([...owned].sort());
    }
    return perBand;
  };

  assert.deepEqual(runDescent(freeReplay), [
    ['satellites'],
    ['satellites'],
    ['satellites', 'weather-radar'],
    ['fire-perimeters', 'local-firms', 'weather-radar'],
    ['air-quality', 'fire-perimeters', 'local-firms', 'weather-radar'],
    ['air-quality', 'cctv', 'fire-perimeters', 'local-firms', 'weather-radar'],
    ['air-quality', 'cctv', 'fire-perimeters', 'local-firms', 'weather-radar'],
  ]);

  assert.deepEqual(runDescent(paidReplay), [
    ['ais-live-vessels', 'flights', 'satellites'],
    ['ais-live-vessels', 'flights', 'satellites'],
    ['ais-live-vessels', 'flights', 'satellites', 'weather-radar'],
    ['ais-live-vessels', 'fire-perimeters', 'flights', 'local-firms', 'weather-radar'],
    ['air-quality', 'ais-live-vessels', 'fire-perimeters', 'flights', 'local-firms', 'weather-radar'],
    ['air-quality', 'ais-live-vessels', 'cctv', 'fire-perimeters', 'flights', 'local-firms', 'weather-radar'],
    ['air-quality', 'ais-live-vessels', 'cctv', 'fire-perimeters', 'flights', 'local-firms', 'weather-radar'],
  ]);
});

test('budget blocks cold heavy layers once 305 MB is spent, admits light layers and warm heavy layers', () => {
  const hydratedWithCables = [
    'telegeography-submarine-cables',
    'flights',
    'ais-live-vessels',
    'satellites',
  ];
  const g3 = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels', 'satellites'],
    enabledIds: ['flights', 'ais-live-vessels', 'satellites', 'telegeography-submarine-cables'],
    hydratedIds: hydratedWithCables,
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(g3.enable.includes('local-firms'), false);
  assert.ok(g3.skipped.some((s) => s.id === 'local-firms' && s.reason === 'budget'));
  assert.ok(g3.enable.includes('weather-radar'));
  assert.ok(g3.enable.includes('fire-perimeters'));
  assert.ok(g3.enable.includes('earthquakes'));

  const g5 = planSmartLayers({
    band: 5,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels'],
    enabledIds: ['flights', 'ais-live-vessels', 'telegeography-submarine-cables'],
    hydratedIds: hydratedWithCables,
    registeredIds: ALL_IDS,
    camerasNear: true,
    includeLongDwell: true,
  });
  assert.equal(g5.enable.includes('cctv'), false);
  assert.ok(g5.skipped.some((s) => s.id === 'cctv' && s.reason === 'budget'));
  assert.ok(g5.enable.includes('transit'));
  assert.ok(g5.enable.includes('bikeshare'));

  // Warm heavy layer is admitted even over budget.
  const warmG3 = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels'],
    enabledIds: ['flights', 'ais-live-vessels', 'telegeography-submarine-cables'],
    hydratedIds: [...hydratedWithCables, 'local-firms'],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.ok(warmG3.enable.includes('local-firms'));
});

test('keep-only roles never start, locked-off layers stay off, and allowlist excludes unknown layers', () => {
  // G2: satellites and local-firms are keep-only (○), so neither starts from empty.
  const g2 = planSmartLayers({
    band: 2,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    registeredIds: [...ALL_IDS, 'telegeography-submarine-cables', 'news'],
    includeLongDwell: true,
  });
  assert.equal(g2.enable.includes('satellites'), false);
  assert.equal(g2.enable.includes('local-firms'), false);
  assert.equal(g2.enable.includes('telegeography-submarine-cables'), false);
  assert.equal(g2.enable.includes('news'), false);

  // Locked-off layer is never enabled.
  const locked = planSmartLayers({
    band: 1,
    lookAt: BOSTON,
    sessionLockedOff: ['earthquakes'],
    registeredIds: ALL_IDS,
  });
  assert.equal(locked.enable.includes('earthquakes'), false);

  // Renderer-switch resume restores keep-only layers that were previously owned,
  // while still respecting band roles, locks, and coverage.
  const resumedG6 = planSmartLayers({
    band: 6,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    hydratedIds: ['weather-radar', 'local-firms'],
    resumeAutoIds: ['weather-radar', 'local-firms', 'satellites'],
    registeredIds: ALL_IDS,
    includeLongDwell: false,
  });
  assert.ok(resumedG6.enable.includes('weather-radar'));
  assert.ok(resumedG6.enable.includes('local-firms'));
  assert.equal(
    resumedG6.enable.includes('satellites'),
    false,
    'retire-role layer is never resumed at G6',
  );
});

test('selected auto layer reserves a cap slot on constrained devices and allowCctvProbe suppresses repeat probes', () => {
  // #13: With Satellites selected at G5 constrained (cap 5), total auto stays <= 5.
  const constrainedWithSelectedSat = planSmartLayers({
    band: 5,
    profile: 'constrained',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels', 'satellites'],
    enabledIds: ['flights', 'ais-live-vessels', 'satellites'],
    selectionLayerId: 'satellites',
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(
    constrainedWithSelectedSat.retire.includes('satellites'),
    false,
    'selected satellite layer stays on',
  );
  // 3 already owned (satellites + flights + vessels) + 2 enabled (transit + bikeshare) = 5; air-quality dropped by cap.
  assert.deepEqual(constrainedWithSelectedSat.enable, ['transit', 'bikeshare']);
  assert.ok(
    constrainedWithSelectedSat.skipped.some(
      (s) => s.id === 'air-quality' && s.reason === 'cap',
    ),
  );

  // #16: When allowCctvProbe is false and catalog is still cold, do not probe again.
  const noRepeatProbe = planSmartLayers({
    band: 5,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels'],
    enabledIds: ['flights', 'ais-live-vessels'],
    registeredIds: ALL_IDS,
    camerasNear: null,
    allowCctvProbe: false,
    includeLongDwell: true,
  });
  assert.deepEqual(noRepeatProbe.probe, []);
  assert.equal(noRepeatProbe.enable.includes('cctv'), false);

  // R3 #7: Previously confirmed Cameras in resumeAutoIds re-probes on renderer rebuild even when allowCctvProbe is false.
  const resumedCctv = planSmartLayers({
    band: 5,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels'],
    enabledIds: ['flights', 'ais-live-vessels'],
    hydratedIds: ['flights', 'ais-live-vessels', 'cctv'],
    resumeAutoIds: ['cctv'],
    registeredIds: ALL_IDS,
    camerasNear: null,
    allowCctvProbe: false,
    includeLongDwell: false,
  });
  assert.deepEqual(resumedCctv.probe, ['cctv']);
});

test('cost table matches benchmark figures, and timeModeOf / profileOf match spec rules', () => {
  assert.equal(LAYER_COST_MB.flights, 11.9);
  assert.equal(LAYER_COST_MB['ais-live-vessels'], 69.3);
  assert.equal(LAYER_COST_MB.satellites, 11.5);
  assert.equal(LAYER_COST_MB['local-firms'], 165);
  assert.equal(LAYER_COST_MB['weather-radar'], 10.4);
  assert.equal(LAYER_COST_MB['fire-perimeters'], 10.1);
  assert.equal(LAYER_COST_MB.transit, 3);
  assert.equal(LAYER_COST_MB.traffic, 10.5);
  assert.equal(LAYER_COST_MB['telegeography-submarine-cables'], 305);

  assert.equal(
    timeModeOf({ isLive: () => true, now: () => 0, wallNow: () => 999_999 }),
    'live',
  );
  assert.equal(
    timeModeOf({ isLive: () => false, now: () => 100_000, wallNow: () => 160_000 }),
    'live',
  );
  assert.equal(
    timeModeOf({ isLive: () => false, now: () => 100_000, wallNow: () => 160_001 }),
    'replay',
  );

  assert.equal(profileOf({}), 'desktop');
  assert.equal(profileOf({ navigator: { deviceMemory: 4 } }), 'constrained');
  assert.equal(
    profileOf({
      matchMedia: (q) => ({ matches: q.includes('pointer: coarse') }),
    }),
    'constrained',
  );
  assert.equal(
    profileOf({
      body: { classList: { contains: (c) => c === 'mobile-shell' } },
    }),
    'constrained',
  );
});
