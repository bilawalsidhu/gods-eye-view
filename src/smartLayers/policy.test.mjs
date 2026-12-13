import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOUNDS_M,
  CCTV_KEEP_SLACK_KM,
  CCTV_PROBE_RADIUS_KM,
  HYSTERESIS,
  LAYER_COST_MB,
  LAYER_POLICY,
  LIGHT_FLOOR_MB,
  MAX_AUTO,
  MAX_HEAVY_AUTO,
  MOBILE_LAYER_VOLUME_CAPS,
  PRIORITY,
  SESSION_BUDGET_MB,
  bandFor,
  costMbOf,
  fitTransitBudget,
  mobileVolumeCapFor,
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
    [5, 6, 7_040, 8_960],
  ];
  for (const [upper, lower, enterLower, returnUpper] of table) {
    assert.equal(
      nextBand(upper, enterLower),
      upper,
      `stay ${upper} at ${enterLower}`,
    );
    assert.equal(
      nextBand(upper, enterLower - 1),
      lower,
      `enter ${lower} at ${enterLower - 1}`,
    );
    assert.equal(
      nextBand(lower, returnUpper),
      lower,
      `stay ${lower} at ${returnUpper}`,
    );
    assert.equal(
      nextBand(lower, returnUpper + 1),
      upper,
      `return ${upper} at ${returnUpper + 1}`,
    );
  }
  // Multi-band jumps in a single reading.
  assert.equal(nextBand(0, 500_000), 3);
  assert.equal(nextBand(0, 5_000), 6);
  assert.equal(nextBand(6, 10_000_000), 0);
  // First reading uses nominal boundaries.
  assert.equal(nextBand(null, 7_000_000), 0);
  assert.equal(nextBand(null, 6_999_999), 1);
  assert.equal(bandFor(7_999), 6);
  assert.equal(bandFor(8_000), 5);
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
  // Session desktop budget is 300 MB: with lean local-firms (28 MB) and rail (8 MB),
  // full G0..G6 descent stays comfortably under 300 MB so CCTV is admitted at G6.
  let owned = new Set();
  const hydrated = new Set();
  const desktopExpected = [
    [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'earthquakes',
      'local-firms',
      'fire-perimeters',
      'weather-lightning',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'earthquakes',
      'weather-radar',
      'local-firms',
      'fire-perimeters',
      'weather-lightning',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'weather-cyclones',
      'earthquakes',
      'weather-radar',
      'rail',
      'weather-lightning',
      'local-firms',
      'fire-perimeters',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'weather-radar',
      'local-datacenters',
      'transit',
      'rail',
      'local-firms',
      'fire-perimeters',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'cctv',
      'local-datacenters',
      'transit',
      'rail',
      'local-firms',
      'fire-perimeters',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'cctv',
      'traffic',
      'local-datacenters',
      'transit',
      'rail',
      'local-firms',
      'fire-perimeters',
    ],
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
  assert.ok(owned.size <= 10);

  // Direct G6 arrival admits CCTV, traffic, transit, rail, and fire-perimeters without a station provider.
  const directG6 = planSmartLayers({
    band: 6,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: ['flights', 'military', 'ais-live-vessels'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'satellites'],
    registeredIds: ALL_IDS,
    camerasNear: true,
    includeLongDwell: true,
  });
  assert.ok(directG6.enable.includes('cctv'));
  assert.ok(directG6.enable.includes('traffic'));
  assert.ok(directG6.enable.includes('transit'));
  assert.ok(directG6.enable.includes('rail'));
  assert.equal(directG6.enable.includes('bikeshare'), false);

  // Constrained descent from G0 through G6 (max 6, 130 MB budget, no cctv).
  owned = new Set();
  const constrainedHydrated = new Set();
  const constrainedExpected = [
    [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'earthquakes',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'weather-cyclones',
      'earthquakes',
      'weather-radar',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'weather-radar',
      'fire-perimeters',
      'rail',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'weather-radar',
      'fire-perimeters',
      'rail',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'fire-perimeters',
      'rail',
      'transit',
    ],
    ['flights', 'military', 'ais-live-vessels', 'rail', 'transit', 'traffic'],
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
    assert.ok(owned.size <= 6);
    assert.equal(owned.has('cctv'), false);
  }

  // Constrained device with room in its 130 MB budget admits lean 28 MB local-firms
  // and 5 MB weather-lightning at G1 Continental.
  const constrainedDirectG1 = planSmartLayers({
    band: 1,
    profile: 'constrained',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'satellites'],
    enabledIds: ['flights', 'satellites'],
    hydratedIds: ['flights', 'satellites'],
    registeredIds: [
      'flights',
      'satellites',
      'local-firms',
      'weather-lightning',
    ],
  });
  assert.deepEqual(constrainedDirectG1.enable, [
    'local-firms',
    'weather-lightning',
  ]);
});

test('replay sets match free and paid timeCapable tables', () => {
  const freeReplay = new Set([
    'satellites',
    'weather-cyclones',
    'weather-radar',
    'weather-lightning',
    'local-firms',
    'fire-perimeters',
    'cctv',
    'local-datacenters',
  ]);
  const paidReplay = new Set([
    ...freeReplay,
    'flights',
    'military',
    'ais-live-vessels',
  ]);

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
    ['local-firms', 'satellites', 'weather-cyclones'],
    [
      'fire-perimeters',
      'local-firms',
      'satellites',
      'weather-cyclones',
      'weather-lightning',
    ],
    [
      'fire-perimeters',
      'local-firms',
      'satellites',
      'weather-cyclones',
      'weather-lightning',
      'weather-radar',
    ],
    [
      'fire-perimeters',
      'local-firms',
      'weather-cyclones',
      'weather-lightning',
      'weather-radar',
    ],
    ['fire-perimeters', 'local-datacenters', 'local-firms', 'weather-radar'],
    ['cctv', 'fire-perimeters', 'local-datacenters', 'local-firms'],
    ['cctv', 'fire-perimeters', 'local-datacenters', 'local-firms'],
  ]);

  assert.deepEqual(runDescent(paidReplay), [
    [
      'ais-live-vessels',
      'flights',
      'local-firms',
      'military',
      'satellites',
      'weather-cyclones',
    ],
    [
      'ais-live-vessels',
      'fire-perimeters',
      'flights',
      'local-firms',
      'military',
      'satellites',
      'weather-cyclones',
      'weather-lightning',
    ],
    [
      'ais-live-vessels',
      'fire-perimeters',
      'flights',
      'local-firms',
      'military',
      'satellites',
      'weather-cyclones',
      'weather-lightning',
      'weather-radar',
    ],
    [
      'ais-live-vessels',
      'fire-perimeters',
      'flights',
      'local-firms',
      'military',
      'weather-cyclones',
      'weather-lightning',
      'weather-radar',
    ],
    [
      'ais-live-vessels',
      'fire-perimeters',
      'flights',
      'local-datacenters',
      'local-firms',
      'military',
      'weather-radar',
    ],
    // Total replay heap stays well under 300 MB, so Cameras are admitted at City.
    [
      'ais-live-vessels',
      'cctv',
      'fire-perimeters',
      'flights',
      'local-datacenters',
      'local-firms',
      'military',
    ],
    [
      'ais-live-vessels',
      'cctv',
      'fire-perimeters',
      'flights',
      'local-datacenters',
      'local-firms',
      'military',
    ],
  ]);
});

test('budget blocks cold heavy layers once 305 MB is spent, admits light layers and warm heavy layers', () => {
  const hydratedWithCables = [
    'telegeography-submarine-cables',
    'flights',
    'military',
    'ais-live-vessels',
    'satellites',
  ];
  const g3 = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels', 'satellites'],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'telegeography-submarine-cables',
    ],
    hydratedIds: hydratedWithCables,
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(g3.enable.includes('local-firms'), false);
  assert.ok(
    g3.skipped.some((s) => s.id === 'local-firms' && s.reason === 'budget'),
  );
  assert.ok(g3.enable.includes('weather-radar'));
  assert.ok(g3.enable.includes('fire-perimeters'));

  const g6 = planSmartLayers({
    band: 6,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'telegeography-submarine-cables',
    ],
    hydratedIds: hydratedWithCables,
    registeredIds: ALL_IDS,
    camerasNear: true,
    includeLongDwell: true,
  });
  assert.equal(g6.enable.includes('cctv'), false);
  assert.ok(g6.skipped.some((s) => s.id === 'cctv' && s.reason === 'budget'));
  assert.ok(g6.enable.includes('traffic'));
  assert.ok(g6.enable.includes('transit'));
  assert.ok(g6.enable.includes('rail'));
  assert.equal(g6.enable.includes('bikeshare'), false);

  // Warm heavy layer is admitted even over budget.
  const warmG3 = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'telegeography-submarine-cables',
    ],
    hydratedIds: [...hydratedWithCables, 'local-firms'],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.ok(warmG3.enable.includes('local-firms'));
});

test('keep-only roles never start, locked-off layers stay off, and allowlist excludes unknown layers', () => {
  // G2: satellites is keep-only (○), so it never starts from empty, while
  // local-firms, fire-perimeters, and weather-lightning are all 'on'.
  const g2 = planSmartLayers({
    band: 2,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    registeredIds: [
      ...ALL_IDS,
      'telegeography-submarine-cables',
      'news',
      'air-quality',
    ],
    includeLongDwell: true,
  });
  assert.equal(g2.enable.includes('satellites'), false);
  assert.equal(g2.enable.includes('local-firms'), true);
  assert.equal(g2.enable.includes('fire-perimeters'), true);
  assert.equal(g2.enable.includes('weather-lightning'), true);
  assert.equal(g2.enable.includes('telegeography-submarine-cables'), false);
  assert.equal(g2.enable.includes('news'), false);
  assert.equal(g2.enable.includes('air-quality'), false);

  // G3 Regional: transit is keep-only (○), so it never starts from empty.
  const g3 = planSmartLayers({
    band: 3,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(g3.enable.includes('transit'), false);

  // G4 Metro: weather-radar is keep-only (○), while transit, rail, and local-firms start cleanly.
  const g4 = planSmartLayers({
    band: 4,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(g4.enable.includes('weather-radar'), false);
  assert.equal(g4.enable.includes('transit'), true);
  assert.equal(g4.enable.includes('rail'), true);
  assert.equal(g4.enable.includes('local-firms'), true);

  // Core without weather-lightning registered skips it silently as unavailable.
  const noLightning = planSmartLayers({
    band: 1,
    lookAt: BOSTON,
    autoActiveIds: [],
    enabledIds: [],
    registeredIds: ALL_IDS.filter((id) => id !== 'weather-lightning'),
  });
  assert.equal(noLightning.enable.includes('weather-lightning'), false);
  assert.ok(
    noLightning.skipped.some(
      (s) => s.id === 'weather-lightning' && s.reason === 'unavailable',
    ),
  );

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
    hydratedIds: ['fire-perimeters', 'local-firms'],
    resumeAutoIds: [
      'fire-perimeters',
      'local-firms',
      'satellites',
      'weather-radar',
    ],
    registeredIds: ALL_IDS,
    includeLongDwell: false,
  });
  assert.ok(resumedG6.enable.includes('fire-perimeters'));
  assert.ok(resumedG6.enable.includes('local-firms'));
  assert.equal(
    resumedG6.enable.includes('satellites'),
    false,
    'retire-role layer is never resumed at G6',
  );
  assert.equal(
    resumedG6.enable.includes('weather-radar'),
    false,
    'weather-radar retires below 45 km and is never resumed at G6',
  );
});

test('selected auto layer reserves a cap slot on constrained devices and allowCctvProbe suppresses repeat probes', () => {
  // #13: With Satellites selected at G5 constrained (cap 6), total auto stays <= 6.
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
  // 3 already owned (satellites + flights + vessels) + 3 enabled (military + transit + rail) = 6.
  assert.deepEqual(constrainedWithSelectedSat.enable, [
    'military',
    'transit',
    'rail',
  ]);

  // #16: When allowCctvProbe is false and catalog is still cold, do not probe again.
  const noRepeatProbe = planSmartLayers({
    band: 6,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: ['flights', 'military', 'ais-live-vessels'],
    registeredIds: ALL_IDS,
    camerasNear: null,
    allowCctvProbe: false,
    includeLongDwell: true,
  });
  assert.deepEqual(noRepeatProbe.probe, []);
  assert.equal(noRepeatProbe.enable.includes('cctv'), false);

  // R3 #7: Previously confirmed Cameras in resumeAutoIds re-probes on renderer rebuild even when allowCctvProbe is false.
  const resumedCctv = planSmartLayers({
    band: 6,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: ['flights', 'military', 'ais-live-vessels'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'cctv'],
    resumeAutoIds: ['cctv'],
    registeredIds: ALL_IDS,
    camerasNear: null,
    allowCctvProbe: false,
    includeLongDwell: false,
  });
  assert.deepEqual(resumedCctv.probe, ['cctv']);
});

test('mid-Atlantic G3 never triggers 165 MB cold local-firms, and auto-owned unavailable layers retire', () => {
  const midAtlantic = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: { lat: 35.0, lon: -40.0 },
    autoActiveIds: ['flights', 'military', 'ais-live-vessels'],
    enabledIds: ['flights', 'military', 'ais-live-vessels'],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.equal(
    midAtlantic.enable.includes('local-firms'),
    false,
    'open mid-Atlantic ocean must not trigger 165 MB cold local-firms',
  );
  assert.ok(
    midAtlantic.skipped.some(
      (s) => s.id === 'local-firms' && s.reason === 'coverage',
    ),
  );

  // When an auto-owned layer disappears from registeredIds (e.g. auth-failed), retire it.
  const deRegistered = planSmartLayers({
    band: 0,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'ais-live-vessels'],
    enabledIds: ['flights', 'ais-live-vessels'],
    registeredIds: ALL_IDS.filter((id) => id !== 'ais-live-vessels'),
  });
  assert.deepEqual(deRegistered.retire, ['ais-live-vessels']);
});

test('cost table matches benchmark figures, and timeModeOf / profileOf match spec rules', () => {
  assert.equal(LAYER_COST_MB.flights, 11.9);
  assert.equal(LAYER_COST_MB['ais-live-vessels'], 69.3);
  assert.equal(LAYER_COST_MB.satellites, 11.5);
  assert.equal(LAYER_COST_MB['local-firms'], 28);
  assert.equal(LAYER_COST_MB['weather-radar'], 10.4);
  assert.equal(LAYER_COST_MB['weather-lightning'], 5);
  assert.equal(LAYER_COST_MB['fire-perimeters'], 10.1);
  assert.equal(LAYER_COST_MB.transit, 3);
  assert.equal(LAYER_COST_MB.traffic, 10.5);
  assert.equal(LAYER_COST_MB['telegeography-submarine-cables'], 305);

  assert.equal(
    timeModeOf({ isLive: () => true, now: () => 0, wallNow: () => 999_999 }),
    'live',
  );
  assert.equal(
    timeModeOf({
      isLive: () => false,
      now: () => 100_000,
      wallNow: () => 160_000,
    }),
    'live',
  );
  assert.equal(
    timeModeOf({
      isLive: () => false,
      now: () => 100_000,
      wallNow: () => 160_001,
    }),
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
  // Touch-only (coarse pointer, no fine pointer) matches constrained; coarse + fine (hybrid device with a trackpad) stays desktop.
  assert.equal(
    profileOf({
      matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }),
    }),
    'constrained',
  );
  assert.equal(
    profileOf({
      matchMedia: (q) => ({
        matches: q === '(pointer: coarse)' || q === '(any-pointer: fine)',
      }),
    }),
    'desktop',
  );
  assert.equal(
    profileOf({
      matchMedia: (q) => ({
        matches:
          q === '(pointer: coarse) and (hover: none)' ||
          q === '(pointer: coarse)' ||
          q === '(any-pointer: fine)',
      }),
    }),
    'desktop',
  );
  assert.equal(
    profileOf({
      matchMedia: () => {
        throw new Error('blocked');
      },
    }),
    'desktop',
  );
});

test('HAL-1704: mobile layer volume caps, constrained heavy cap, and refunded hydratedIds budget recycle without starving AIS', () => {
  // Desktop gets no mobile volume cap overrides; constrained gets bounded caps.
  for (const id of Object.keys(MOBILE_LAYER_VOLUME_CAPS)) {
    assert.equal(mobileVolumeCapFor(id, 'desktop'), null);
    assert.deepEqual(
      mobileVolumeCapFor(id, 'constrained'),
      MOBILE_LAYER_VOLUME_CAPS[id],
    );
  }
  assert.equal(mobileVolumeCapFor('unknown-layer', 'constrained'), null);
  assert.equal(LIGHT_FLOOR_MB, 12);
  assert.equal(MAX_HEAVY_AUTO.desktop, Infinity);
  assert.equal(MAX_HEAVY_AUTO.constrained, 1);

  // Constrained G0 -> G6 -> G0 round-trip with refunded hydratedIds:
  // plan.reclaim mirrors plan.retire on constrained (empty on desktop), active
  // hydrated spend stays within 130 MB, AIS is never starved, and AIS + FIRMS
  // never stack simultaneously on constrained even after refunds free room.
  const owned = new Set();
  const hydrated = new Set();
  const sequence = [0, 1, 2, 3, 4, 5, 6, 3, 0];
  for (const band of sequence) {
    const plan = planSmartLayers({
      band,
      profile: 'constrained',
      lookAt: BOSTON,
      autoActiveIds: owned,
      enabledIds: owned,
      hydratedIds: hydrated,
      registeredIds: ALL_IDS,
      camerasNear: true,
      includeLongDwell: true,
    });
    assert.deepEqual(plan.reclaim, plan.retire);
    for (const id of plan.retire) {
      owned.delete(id);
      hydrated.delete(id);
    }
    for (const id of plan.enable) {
      owned.add(id);
      hydrated.add(id);
    }
    let activeMb = 0;
    let heavyCount = 0;
    for (const id of hydrated) {
      const cost = costMbOf(id);
      activeMb += cost;
      if (cost > LIGHT_FLOOR_MB) heavyCount += 1;
    }
    assert.ok(
      activeMb <= SESSION_BUDGET_MB.constrained,
      `band G${band} spend ${activeMb} MB must stay <= ${SESSION_BUDGET_MB.constrained} MB`,
    );
    assert.ok(
      heavyCount <= MAX_HEAVY_AUTO.constrained,
      `band G${band} heavy count ${heavyCount} must stay <= ${MAX_HEAVY_AUTO.constrained}`,
    );
    assert.equal(
      owned.has('ais-live-vessels'),
      true,
      `AIS must stay admitted at band G${band}`,
    );
    assert.equal(
      owned.has('local-firms'),
      false,
      `local-firms must not stack with AIS on constrained at band G${band}`,
    );
  }

  // Constrained replacement planning: when flights, military, satellites,
  // cyclones, and local-firms are warm at Globe (67.4 MB; +69.3 MB AIS = 136.7 MB > 130 MB),
  // planner explicitly schedules local-firms retirement (dropping to 108.7 MB)
  // so AIS is never starved behind a lower-priority heavy layer.
  const replacePlan = planSmartLayers({
    band: 0,
    profile: 'constrained',
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
    enabledIds: [
      'flights',
      'military',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
    hydratedIds: [
      'flights',
      'military',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.ok(
    replacePlan.retire.includes('local-firms'),
    'planner retires lower-priority heavy local-firms to make room for AIS',
  );
  assert.ok(
    replacePlan.reclaim.includes('local-firms'),
    'planner schedules constrained reclaim for displaced local-firms',
  );
  assert.ok(
    replacePlan.enable.includes('ais-live-vessels'),
    'planner admits higher-priority AIS when replacing local-firms fits budget',
  );

  // Desktop plan never requests constrained reclaim and still admits both AIS and local-firms.
  const desktopG3 = planSmartLayers({
    band: 3,
    profile: 'desktop',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'military', 'ais-live-vessels', 'satellites'],
    enabledIds: ['flights', 'military', 'ais-live-vessels', 'satellites'],
    hydratedIds: ['flights', 'military', 'ais-live-vessels', 'satellites'],
    registeredIds: ALL_IDS,
    includeLongDwell: true,
  });
  assert.deepEqual(desktopG3.reclaim, []);
  assert.ok(desktopG3.retire.includes('satellites'));
  assert.ok(desktopG3.enable.includes('local-firms'));
});

// HAL-1665: Cameras from City, Data Centers from Metro.

const MID_ATLANTIC = { lat: 35, lon: -40 };

/** Walk `bands` in order over `lookAt`, returning what is owned after each. */
function walkBands(bands, { profile = 'desktop', lookAt = BOSTON } = {}) {
  const owned = new Set();
  const hydrated = new Set();
  const steps = [];
  for (const band of bands) {
    const plan = planSmartLayers({
      band,
      profile,
      lookAt,
      autoActiveIds: owned,
      enabledIds: owned,
      hydratedIds: hydrated,
      registeredIds: ALL_IDS,
      camerasNear: true,
    });
    for (const id of plan.retire) owned.delete(id);
    for (const id of plan.enable) {
      owned.add(id);
      hydrated.add(id);
    }
    const spentMb = [...hydrated].reduce(
      (sum, id) => sum + LAYER_POLICY[id].costMb,
      0,
    );
    steps.push({ band, owned: new Set(owned), spentMb, plan });
  }
  return steps;
}

test('a default desktop descent uses 276.4 MB of the planning budget and never passes ten layers', () => {
  const steps = walkBands([0, 1, 2, 3, 4, 5, 6]);
  const expectedSpentMb = [136.7, 156.8, 167.2, 175.2, 225.9, 265.9, 276.4];
  const expectedCounts = [6, 9, 10, 10, 9, 9, 10];
  for (const [index, step] of steps.entries()) {
    assert.equal(
      Math.round(step.spentMb * 10) / 10,
      expectedSpentMb[index],
      `G${step.band} cold heap`,
    );
    assert.equal(step.owned.size, expectedCounts[index], `G${step.band}`);
    assert.ok(step.owned.size <= MAX_AUTO.desktop);
    assert.ok(step.spentMb <= SESSION_BUDGET_MB.desktop);
    assert.deepEqual(
      step.plan.skipped.filter(
        (entry) => entry.reason === 'budget' || entry.reason === 'cap',
      ),
      [],
      `G${step.band} turns nothing away for budget or cap`,
    );
    assert.deepEqual(step.plan.deferred, [], 'no layer waits a long dwell');
  }
  // Every automatic layer, loaded cold in one page load, fits the budget.
  const everyLayerMb = ALL_IDS.reduce(
    (sum, id) => sum + LAYER_POLICY[id].costMb,
    0,
  );
  assert.equal(Math.round(everyLayerMb * 10) / 10, 286.4);
  assert.ok(everyLayerMb <= SESSION_BUDGET_MB.desktop);
  assert.equal(ALL_IDS.length, 17);
});

test('Cameras start at City, are kept through Metro and retire at Regional', () => {
  assert.deepEqual(LAYER_POLICY.cctv.roles, [
    null,
    null,
    null,
    null,
    'keep',
    'on',
    'on',
  ]);
  assert.equal(LAYER_POLICY.cctv.dwell, 'short');
  assert.equal(LAYER_POLICY.cctv.constrained, false);
  assert.equal(CCTV_PROBE_RADIUS_KM, 40);
  assert.equal(CCTV_KEEP_SLACK_KM, 10);
  for (const id of ALL_IDS) {
    assert.equal(LAYER_POLICY[id].dwell, 'short', `${id} dwell`);
  }

  const base = ['flights', 'military', 'ais-live-vessels'];
  const at = (band, extra = {}) =>
    planSmartLayers({
      band,
      lookAt: BOSTON,
      autoActiveIds: base,
      enabledIds: base,
      registeredIds: ALL_IDS,
      camerasNear: true,
      ...extra,
    });
  // Metro never starts Cameras; City starts them at the short dwell.
  assert.equal(at(4).enable.includes('cctv'), false);
  const city = at(5);
  assert.ok(city.enable.includes('cctv'));
  assert.deepEqual(city.deferred, []);
  assert.ok(at(6).enable.includes('cctv'));
  // A cold catalog is probed at City, not only at District.
  assert.deepEqual(at(5, { camerasNear: null }).probe, ['cctv']);
  assert.deepEqual(at(4, { camerasNear: null }).probe, []);
  assert.equal(at(5, { camerasNear: false }).enable.includes('cctv'), false);

  // Climbing back: kept at Metro, retired at Regional.
  const steps = walkBands([0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0]).slice(6);
  const byBand = new Map(steps.map((step) => [step.band, step]));
  assert.ok(byBand.get(5).owned.has('cctv'));
  assert.ok(byBand.get(4).owned.has('cctv'));
  assert.ok(byBand.get(3).plan.retire.includes('cctv'));
  assert.equal(byBand.get(5).owned.has('traffic'), false);
  assert.deepEqual(
    steps.map((step) => step.owned.size),
    [10, 9, 9, 9, 9, 9, 6],
  );
  for (const step of steps) assert.ok(step.owned.size <= MAX_AUTO.desktop);
  // Data Centers ride up through Regional and retire at Country.
  assert.ok(byBand.get(3).owned.has('local-datacenters'));
  assert.ok(byBand.get(2).plan.retire.includes('local-datacenters'));

  // Cameras come first among the layers that arrive at City and District.
  assert.equal(PRIORITY[5].indexOf('cctv'), 3);
  assert.equal(PRIORITY[6].indexOf('cctv'), 3);
  assert.equal(PRIORITY[6].indexOf('traffic'), 4);
});

test('Data Centers start at Metro and City, over land only, and never on a constrained device', () => {
  assert.deepEqual(LAYER_POLICY['local-datacenters'], {
    costMb: 47.7,
    dwell: 'short',
    constrained: false,
    roles: [null, null, null, 'keep', 'on', 'on', 'keep'],
  });
  assert.equal(
    LAYER_POLICY['local-datacenters'].costMb,
    LAYER_COST_MB['local-datacenters'],
  );

  const base = ['flights', 'military', 'ais-live-vessels'];
  const at = (band, lookAt, extra = {}) =>
    planSmartLayers({
      band,
      lookAt,
      autoActiveIds: base,
      enabledIds: base,
      registeredIds: ALL_IDS,
      camerasNear: false,
      ...extra,
    });
  for (const band of [4, 5]) {
    assert.ok(at(band, BOSTON).enable.includes('local-datacenters'));
    const ocean = at(band, MID_ATLANTIC);
    assert.equal(ocean.enable.includes('local-datacenters'), false);
    assert.ok(
      ocean.skipped.some(
        (entry) =>
          entry.id === 'local-datacenters' && entry.reason === 'coverage',
      ),
      `G${band} over open ocean`,
    );
    const phone = at(band, BOSTON, { profile: 'constrained' });
    assert.equal(phone.enable.includes('local-datacenters'), false);
    assert.equal(phone.enable.includes('cctv'), false);
  }
  // Regional and District keep an owned layer but never start one.
  for (const band of [3, 6]) {
    assert.equal(at(band, BOSTON).enable.includes('local-datacenters'), false);
    const owned = [...base, 'local-datacenters'];
    const kept = at(band, BOSTON, { autoActiveIds: owned, enabledIds: owned });
    assert.equal(kept.retire.includes('local-datacenters'), false);
  }
  // An owned layer retires once the view is over open ocean, and at Country.
  const owned = [...base, 'local-datacenters'];
  assert.ok(
    at(4, MID_ATLANTIC, {
      autoActiveIds: owned,
      enabledIds: owned,
    }).retire.includes('local-datacenters'),
  );
  assert.ok(
    at(2, BOSTON, {
      autoActiveIds: owned,
      enabledIds: owned,
    }).retire.includes('local-datacenters'),
  );
  // Iceland is land for Data Centers.
  assert.ok(
    at(4, { lat: 64.13, lon: -21.9 }).enable.includes('local-datacenters'),
  );
  // Replay keeps the static dataset with no host to say so.
  const replay = at(4, BOSTON, {
    timeMode: 'replay',
    autoActiveIds: owned,
    enabledIds: owned,
  });
  assert.equal(replay.retire.includes('local-datacenters'), false);
  assert.ok(replay.retire.includes('flights'));
});

test('ALPR cameras and the other manual layers are in no band', () => {
  const manual = [
    'alpr-cameras',
    'telegeography-submarine-cables',
    'military-installations',
    'local-dams',
    'gnss-integrity',
    'rocket-launches',
    'wind',
    'weather-satellite',
    'news',
    'radio',
    'street-level',
    'sea-marks',
    'ski-pistes',
  ];
  for (const id of manual) {
    assert.equal(Object.hasOwn(LAYER_POLICY, id), false, id);
    for (const order of PRIORITY) assert.equal(order.includes(id), false, id);
  }
  const district = planSmartLayers({
    band: 6,
    lookAt: BOSTON,
    registeredIds: [...ALL_IDS, ...manual],
    camerasNear: true,
  });
  for (const id of manual) assert.equal(district.enable.includes(id), false);
});

test('every band lists exactly the layers that have a role in it', () => {
  for (let band = 0; band <= 6; band++) {
    const withRole = ALL_IDS.filter((id) => LAYER_POLICY[id].roles[band]);
    assert.deepEqual([...PRIORITY[band]].sort(), withRole.sort(), `G${band}`);
    assert.equal(new Set(PRIORITY[band]).size, PRIORITY[band].length);
  }
});

test('a constrained descent is what it was before Cameras and Data Centers moved', () => {
  const steps = walkBands([0, 1, 2, 3, 4, 5, 6], { profile: 'constrained' });
  for (const step of steps) {
    assert.ok(step.owned.size <= MAX_AUTO.constrained);
    assert.equal(step.owned.has('cctv'), false);
    assert.equal(step.owned.has('local-datacenters'), false);
  }
  // Rain radar holds its slot through Metro, to the end of its fade.
  assert.ok(steps[4].owned.has('weather-radar'));
  assert.equal(steps[5].owned.has('weather-radar'), false);
});

test('the memory budget includes live placement only at detail scale', () => {
  const detail = { heightM: 30_000, mode: 'live', placementMb: 34 };
  assert.equal(costMbOf('transit'), 3);
  assert.equal(costMbOf('transit', detail), 37);
  assert.equal(costMbOf('transit', { ...detail, placementMb: 6 }), 9);
  assert.equal(costMbOf('transit', { ...detail, heightM: 300_000 }), 3);
  assert.equal(costMbOf('transit', { ...detail, mode: 'replay' }), 3);
  assert.equal(
    costMbOf('transit', { ...detail, heightM: 80_000, overview: true }),
    3,
  );
  const run = (transitActivity) =>
    planSmartLayers({
      band: 5,
      tier: 'high',
      profile: 'desktop',
      timeMode: 'live',
      lookAt: { lat: 42.36, lon: -71.06 },
      registeredIds: ['transit'],
      hydratedIds: [
        'gnss-integrity',
        'rocket-launches',
        'local-datacenters',
        'military-installations',
        'local-dams',
      ],
      transitActivity,
    });
  assert.equal(
    run(detail).skipped.find((item) => item.id === 'transit')?.reason,
    'budget',
  );
  assert.deepEqual(run({ ...detail, placementMb: 0 }).enable, ['transit']);
  assert.deepEqual(run({ ...detail, heightM: 300_000 }).enable, ['transit']);
});

const crowded = [
  'gnss-integrity',
  'rocket-launches',
  'local-datacenters',
  'military-installations',
  'local-dams',
];

test('an overview does not grant a free fleet on a warm return or an uninterrupted descent', () => {
  for (const owned of [false, true]) {
    const ids = owned ? ['transit'] : [];
    const input = {
      band: 5,
      tier: 'high',
      profile: 'desktop',
      lookAt: BOSTON,
      registeredIds: ['transit'],
      hydratedIds: [...crowded, 'transit'],
      autoActiveIds: ids,
      enabledIds: ids,
      transitActivity: { mode: 'live', heightM: 20_000, placementMb: 34 },
    };
    const unaffordable = planSmartLayers(input);
    assert.ok(
      unaffordable.skipped.some(
        (s) => s.id === 'transit' && s.reason === 'budget',
      ),
    );
    assert.deepEqual(unaffordable.retire, ids);
    assert.deepEqual(unaffordable.enable, []);
    const fitted = planSmartLayers({
      ...input,
      transitActivity: {
        ...input.transitActivity,
        placementBytesPerVehicle: 2205,
      },
    });
    assert.deepEqual(fitted.retire, []);
    assert.deepEqual(fitted.enable, owned ? [] : ['transit']);
    if (owned) {
      const selected = planSmartLayers({
        ...input,
        selectionLayerId: 'transit',
      });
      assert.deepEqual(selected.retire, []);
    }
  }
});

test('automatic transit budgets include histories, two terrain maps and placement, including admission after an overview', () => {
  const live = {
    heightM: 30_000,
    mode: 'live',
    placementBytesPerVehicle: 2205,
  };
  for (const [profile, tier, vehicles, mb] of [
    ['constrained', 'low', 300, 12],
    ['constrained', 'balanced', 300, 12],
    ['desktop', 'low', 300, 12],
    ['desktop', 'balanced', 1250, 37],
    ['desktop', 'high', 2500, 68],
    ['desktop', 'ultra', 5000, 129],
  ]) {
    const fitted = fitTransitBudget(live, profile, tier, [
      'transit',
      'flights',
    ]);
    assert.equal(fitted.autoCap.maxVehicles, vehicles);
    assert.equal(
      fitted.autoCap.maxTerrainEntries,
      Math.min(vehicles * 10, 20_000),
    );
    assert.equal(costMbOf('transit', fitted), mb);
    assert.equal(costMbOf('transit', { ...fitted, heightM: 300_000 }), 3);
    assert.equal(
      costMbOf('transit', {
        ...fitted,
        heightM: 300_000,
        detailFeedIds: new Set(['mbta']),
      }),
      mb,
    );
    assert.equal(costMbOf('transit', { ...fitted, mode: 'replay' }), 3);
  }
  const tight = fitTransitBudget(live, 'desktop', 'high', [
    ...crowded,
    'transit',
  ]);
  assert.equal(tight.autoCap.maxVehicles, 300);
  assert.ok(
    crowded.reduce(
      (sum, id) => sum + costMbOf(id),
      costMbOf('transit', tight),
    ) <= 300,
  );
  const full = fitTransitBudget(live, 'desktop', 'high', [
    ...crowded,
    'flights',
    'transit',
  ]);
  assert.equal(full.autoCap.summaryOnly, true);
  assert.equal(costMbOf('transit', full), 3);
});
