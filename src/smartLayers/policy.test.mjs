import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOUNDS_M,
  HYSTERESIS,
  LAYER_COST_MB,
  LAYER_POLICY,
  LIGHT_FLOOR_MB,
  MAX_HEAVY_AUTO,
  MOBILE_LAYER_VOLUME_CAPS,
  SESSION_BUDGET_MB,
  bandFor,
  costMbOf,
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
      'news',
      'local-firms',
      'fire-perimeters',
      'weather-lightning',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'earthquakes',
      'weather-cyclones',
      'weather-radar',
      'news',
      'local-firms',
      'fire-perimeters',
      'weather-lightning',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'rail',
      'local-firms',
      'fire-perimeters',
      'weather-radar',
      'air-quality',
      'news',
      'weather-lightning',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'cctv',
      'air-quality',
      'military-installations',
      'local-datacenters',
      'fire-perimeters',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'cctv',
      'air-quality',
      'military-installations',
      'local-datacenters',
      'fire-perimeters',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'traffic',
      'transit',
      'rail',
      'cctv',
      'air-quality',
      'military-installations',
      'local-datacenters',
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
    for (const id of plan.reclaim) hydrated.delete(id);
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

  // Direct G6 arrival admits CCTV, traffic, transit, and rail (never cold fire-perimeters or bikeshare).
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
  assert.equal(directG6.enable.includes('fire-perimeters'), false);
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
      'transit',
      'rail',
      'air-quality',
    ],
    [
      'flights',
      'military',
      'ais-live-vessels',
      'transit',
      'rail',
      'air-quality',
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
    ['cctv', 'fire-perimeters', 'local-firms', 'weather-radar'],
    ['cctv', 'fire-perimeters', 'local-firms'],
    ['cctv', 'fire-perimeters', 'local-firms'],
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
      'cctv',
      'fire-perimeters',
      'flights',
      'local-firms',
      'military',
      'weather-radar',
    ],
    [
      'ais-live-vessels',
      'cctv',
      'fire-perimeters',
      'flights',
      'local-firms',
      'military',
    ],
    // With lean local-firms (28 MB), total replay heap stays well under 300 MB so CCTV is admitted from G4..G6.
    [
      'ais-live-vessels',
      'cctv',
      'fire-perimeters',
      'flights',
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
  assert.equal(g2.enable.includes('news'), true);
  assert.equal(g2.enable.includes('air-quality'), false);
  assert.equal(g2.enable.includes('bikeshare'), false);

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

test('fire-perimeters is keep-only at G5–G6, retainOwnedOverCap caps only new admissions, and admitOnlyIds blocks unrelated cold layers', () => {
  assert.equal(LAYER_POLICY['fire-perimeters'].roles[5], 'keep');
  assert.equal(LAYER_POLICY['fire-perimeters'].roles[6], 'keep');

  // Direct G5 arrival never cold-starts fire-perimeters (matches local-firms).
  const directG5 = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'ultra',
    lookAt: BOSTON,
    autoActiveIds: ['flights'],
    enabledIds: ['flights'],
    hydratedIds: ['flights'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.equal(directG5.enable.includes('fire-perimeters'), false);
  assert.equal(directG5.enable.includes('local-firms'), false);

  // Already-owned fire-perimeters descending from G4 into G5 is kept.
  const keepG5 = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'ultra',
    lookAt: BOSTON,
    autoActiveIds: ['flights', 'fire-perimeters'],
    enabledIds: ['flights', 'fire-perimeters'],
    hydratedIds: ['flights', 'fire-perimeters'],
    registeredIds: ALL_IDS,
    camerasNear: true,
  });
  assert.equal(keepG5.retire.includes('fire-perimeters'), false);

  // retainOwnedOverCap retains 9 eligible owned layers under balanced (cap 8)
  // while blocking higher-priority non-owned admissions (e.g. traffic).
  const nineOwned = [
    'flights',
    'military',
    'ais-live-vessels',
    'transit',
    'cctv',
    'rail',
    'air-quality',
    'military-installations',
    'local-datacenters',
  ];
  const retained = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: nineOwned,
    enabledIds: nineOwned,
    hydratedIds: nineOwned,
    registeredIds: ALL_IDS,
    camerasNear: true,
    retainOwnedOverCap: true,
  });
  assert.deepEqual(retained.retire, []);
  assert.deepEqual(retained.enable, []);

  // Under memory pressure (spentMb > budgetMb), retainOwnedOverCap does NOT hold excess.
  const overBudget = planSmartLayers({
    band: 5,
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: nineOwned,
    enabledIds: [...nineOwned, 'telegeography-submarine-cables'],
    hydratedIds: [...nineOwned, 'telegeography-submarine-cables'],
    registeredIds: ALL_IDS,
    camerasNear: true,
    retainOwnedOverCap: true,
  });
  assert.ok(
    overBudget.retire.includes('local-datacenters'),
    'memory pressure still enforces maxAuto cap',
  );

  // admitOnlyIds: empty set during Live -> Replay retires incompatible layers
  // and never cold-admits unrelated layers into freed slots.
  const replayTimeCapable = new Set([
    'flights',
    'military',
    'ais-live-vessels',
    'cctv',
    'local-datacenters',
    'fire-perimeters',
  ]);
  const liveToReplay = planSmartLayers({
    band: 5,
    timeMode: 'replay',
    profile: 'desktop',
    tier: 'balanced',
    cityFlow: true,
    lookAt: BOSTON,
    autoActiveIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'traffic',
      'transit',
      'cctv',
      'rail',
      'air-quality',
    ],
    enabledIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'traffic',
      'transit',
      'cctv',
      'rail',
      'air-quality',
    ],
    hydratedIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'traffic',
      'transit',
      'cctv',
      'rail',
      'air-quality',
    ],
    registeredIds: ALL_IDS,
    timeCapable: (id) => replayTimeCapable.has(id),
    camerasNear: true,
    admitOnlyIds: [],
  });
  assert.deepEqual(liveToReplay.retire.sort(), [
    'air-quality',
    'rail',
    'traffic',
    'transit',
  ]);
  assert.deepEqual(liveToReplay.enable, []);
  assert.deepEqual(liveToReplay.probe, []);
});
