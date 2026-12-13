import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayerQuality, layerLimits } from './adaptive.js';
import { planSmartLayers } from './policy.js';

test('only automatic quality adapts to sustained motion cost and recovers slowly', () => {
  const q = createLayerQuality();
  q.configure({ preset: 'auto', resolved: 'high' });
  const send = (n, cpuMs, gpuMs, cap) => {
    for (let i = 0; i < n; i++) q.sample({ cpuMs, gpuMs }, cap);
  };
  send(59, 5, 30);
  assert.equal(q.tier(), 'high');
  send(1, 5, 30);
  assert.equal(q.tier(), 'balanced');
  send(119, 5);
  assert.equal(q.tier(), 'balanced');
  send(1, 5);
  assert.equal(q.tier(), 'high');
  send(120, 30, undefined, 30);
  assert.equal(q.tier(), 'high');
  send(120, 50);
  assert.equal(q.tier(), 'low');
  q.configure({ preset: 'ultra', resolved: 'ultra' });
  send(180, 80);
  assert.equal(q.tier(), 'ultra');
  assert.equal(layerLimits('constrained', q.tier()).maxAuto, 6);
});

test('regional transit and direct district arrivals respect local priorities, locks and phone limits', () => {
  const lookAt = { lat: 42.36, lon: -71.06 };
  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    for (const profile of ['desktop', 'constrained']) {
      const start = { tier, profile, lookAt, camerasNear: true };
      const regional = planSmartLayers({ ...start, band: 3 });
      assert.equal(regional.enable.includes('transit'), tier !== 'low');
      const summary = planSmartLayers({
        ...start,
        band: 3,
        transitActivity: { heightM: 290_000 },
      });
      assert.ok(summary.enable.includes('transit'));
      const district = planSmartLayers({ ...start, band: 6 });
      assert.ok(district.enable.includes('traffic'));
      assert.ok(district.enable.includes('transit'));
      assert.equal(
        district.enable.includes('local-datacenters'),
        tier !== 'low' && profile === 'desktop',
      );
      assert.equal(district.enable.includes('cctv'), profile === 'desktop');
      assert.ok(district.enable.length <= layerLimits(profile, tier).maxAuto);
      const locked = planSmartLayers({
        ...start,
        band: 6,
        sessionLockedOff: ['transit', 'traffic'],
      });
      assert.ok(
        !locked.enable.includes('traffic') &&
          !locked.enable.includes('transit'),
      );
    }
  }
});

test('country admission is conditional on compact coverage and honors every tier, lock and time source', () => {
  const lookAt = { lat: 42.36, lon: -71.06 };
  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    for (const profile of ['desktop', 'constrained']) {
      const options = { tier, profile, lookAt, band: 2 };
      const admits = (changes) =>
        planSmartLayers({ ...options, ...changes }).enable.includes('transit');
      assert.ok(!admits({}));
      const transitActivity = { heightM: 1_150_000 };
      assert.ok(admits({ transitActivity }));
      assert.ok(!admits({ transitActivity, sessionLockedOff: ['transit'] }));
      assert.ok(
        !admits({ transitActivity, eligible: (id) => id !== 'transit' }),
      );
      assert.ok(!admits({ transitActivity, lookAt: { lat: 0, lon: -31 } }));
      assert.ok(!admits({ transitActivity, timeMode: 'replay' }));
      assert.ok(
        admits({
          transitActivity,
          timeMode: 'replay',
          timeCapable: (id) => id === 'transit',
        }),
      );
      assert.ok(
        !admits({
          transitActivity,
          timeMode: 'replay',
          timeCapable: () => true,
          transitFeeds: [
            { center: lookAt, loadRadiusKm: 15, historyRetention: false },
          ],
        }),
      );
    }
  }
});

test('station layers require compact sources and a tier, respect live coverage and release reservations', () => {
  const lookAt = { lat: 42.36, lon: -71.06 };
  const registeredIds = ['air-quality', 'bikeshare'];
  const config = {
    registeredIds,
    lookAt,
    band: 5,
    tier: 'high',
    autoBikes: true,
    measuredAir: true,
  };
  const plan = (changes = {}) => planSmartLayers({ ...config, ...changes });
  assert.deepEqual(plan().enable, ['bikeshare', 'air-quality']);
  assert.deepEqual(plan({ autoBikes: false, measuredAir: false }).enable, []);
  assert.deepEqual(plan({ tier: undefined }).enable, []);
  assert.deepEqual(plan({ lookAt: null }).enable, []);
  assert.deepEqual(plan({ lookAt: { lat: 0, lon: -145 } }).enable, []);
  assert.deepEqual(plan({ coverageOverrides: { 'air-quality': [] } }).enable, [
    'bikeshare',
  ]);
  assert.deepEqual(plan({ eligible: () => false }).enable, []);
  assert.deepEqual(plan({ band: 2 }).enable, []);
  assert.deepEqual(plan({ band: 3 }).enable, ['air-quality']);
  assert.deepEqual(plan({ band: 4 }).enable, ['air-quality']);
  assert.deepEqual(plan({ band: 6 }).enable, ['bikeshare']);
  const owned = {
    enabledIds: registeredIds,
    autoActiveIds: registeredIds,
    hydratedIds: registeredIds,
  };
  assert.deepEqual(plan({ ...owned, band: 6 }).retire, []);
  assert.deepEqual(plan({ ...owned, band: 4 }).retire, ['bikeshare']);
  assert.deepEqual(plan({ ...owned, band: 2 }).retire.sort(), registeredIds);
  assert.deepEqual(
    plan({ ...owned, autoBikes: false, measuredAir: false }).retire.sort(),
    registeredIds,
  );
  assert.deepEqual(
    plan({ ...owned, band: 2, selectionLayerId: 'bikeshare' }).retire,
    ['air-quality'],
  );
  assert.deepEqual(plan({ sessionLockedOff: registeredIds }).enable, []);
  assert.deepEqual(plan({ sessionLockedOn: registeredIds }).enable, []);
  assert.deepEqual(plan({ timeMode: 'replay' }).enable, []);
  assert.deepEqual(
    plan({ timeMode: 'replay', timeCapable: (id) => id === 'air-quality' })
      .enable,
    ['air-quality'],
  );
});

test('full local coverage across quality levels never spends a phone or desktop slot twice', () => {
  const lookAt = { lat: 42.36, lon: -71.06 };
  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    for (const profile of ['desktop', 'constrained']) {
      const options = {
        tier,
        profile,
        lookAt,
        cityFlow: true,
        autoBikes: true,
        measuredAir: true,
        camerasNear: true,
      };
      const ceiling = layerLimits(profile, tier).maxAuto;
      const active = new Set();
      const hydrated = new Set();
      for (const band of [0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0]) {
        const heightM = [
          12_000_000, 4_000_000, 1_200_000, 280_000, 75_000, 24_000, 2200,
        ][band];
        const result = planSmartLayers({
          ...options,
          band,
          transitActivity: { heightM, mode: 'live' },
          autoActiveIds: active,
          enabledIds: active,
          hydratedIds: hydrated,
        });
        for (const id of result.retire) {
          active.delete(id);
          if (profile === 'constrained') hydrated.delete(id);
        }
        for (const id of result.enable) {
          assert.ok(!active.has(id));
          active.add(id);
          hydrated.add(id);
        }
        const trace = JSON.stringify({
          tier,
          profile,
          band,
          enabled: [...active],
        });
        assert.ok(active.size <= ceiling, trace);
        assert.equal(active.has('transit'), band >= 2, trace);
        assert.equal(active.has('traffic'), band >= 5, trace);
        if (band === 5 && tier === 'high')
          assert.ok(active.has('bikeshare'), trace);
        if (band === 3 && tier !== 'low')
          assert.ok(active.has('air-quality'), trace);
        if (profile === 'constrained')
          assert.ok(
            !active.has('cctv') && !active.has('local-datacenters'),
            trace,
          );
      }
    }
  }
});

test('Low keeps covered rail in the last desktop slot during a city approach', () => {
  const regional = [
    'flights',
    'military',
    'ais-live-vessels',
    'transit',
    'rail',
    'air-quality',
  ];
  for (const band of [5, 6]) {
    const input = {
      profile: 'desktop',
      tier: 'low',
      band,
      lookAt: { lat: 59.912, lon: 10.751 },
      cityFlow: true,
      measuredAir: true,
      autoBikes: true,
      autoActiveIds: regional,
      enabledIds: regional,
      hydratedIds: regional,
    };
    for (const camerasNear of [true, null]) {
      const plan = planSmartLayers({ ...input, camerasNear });
      assert.deepEqual(plan.retire, ['air-quality']);
      assert.deepEqual(plan.enable, ['traffic']);
      assert.deepEqual(plan.probe, []);
      const withoutRail = planSmartLayers({
        ...input,
        camerasNear,
        eligible: (id) => id !== 'rail',
      });
      assert.ok(withoutRail.retire.includes('rail'));
      assert.ok(
        (camerasNear ? withoutRail.enable : withoutRail.probe).includes('cctv'),
      );
    }
    const withCamera = [...regional.slice(0, 5), 'cctv'];
    const protectedCamera = planSmartLayers({
      ...input,
      camerasNear: true,
      enabledIds: withCamera,
      hydratedIds: withCamera,
      autoActiveIds: withCamera,
      selectionLayerId: 'cctv',
    });
    assert.deepEqual(protectedCamera.retire, ['rail']);
    assert.deepEqual(protectedCamera.enable, ['traffic']);
  }
});

test('an off-centre city in Metro stays eligible until the same handoff height as the transit overview', () => {
  const view = (heightM, owned) => {
    const ids = owned ? ['transit'] : [];
    return planSmartLayers({
      tier: 'low',
      profile: 'constrained',
      band: 4,
      registeredIds: ['transit'],
      autoActiveIds: ids,
      enabledIds: ids,
      lookAt: { lat: 44.39, lon: -79.69 },
      transitFeeds: [
        { id: 'city', center: { lat: 43.65, lon: -79.38 }, loadRadiusKm: 20 },
      ],
      transitActivity: {
        heightM,
        bounds: { south: 43.55, north: 44.6, west: -80.2, east: -79.1 },
      },
    });
  };
  assert.ok(view(100_000, false).enable.includes('transit'));
  assert.ok(view(96_000, false).enable.includes('transit'));
  assert.ok(!view(95_999, false).enable.includes('transit'));
  assert.ok(!view(72_000, true).retire.includes('transit'));
  assert.ok(view(71_999, true).retire.includes('transit'));
});

test('a Metro overview does not confer detail coverage outside a feed service area', () => {
  const view = (heightM, overview, feeds = []) =>
    planSmartLayers({
      tier: 'low',
      profile: 'constrained',
      band: 4,
      registeredIds: ['transit'],
      autoActiveIds: ['transit'],
      enabledIds: ['transit'],
      lookAt: { lat: 44.24, lon: -76.2 },
      transitActivity: {
        heightM,
        overview,
        detailFeedIds: new Set(feeds),
        bounds: { west: -76.8, east: -75.6, south: 43.8, north: 44.6 },
      },
    }).retire.includes('transit');
  assert.equal(view(105_000, false), false);
  assert.equal(view(82_000, true), false);
  assert.equal(view(70_000, true), true);
  assert.equal(view(80_000, false), true);
  assert.equal(view(70_000, false, ['other']), true);
  assert.equal(view(70_000, false, ['kingston-transit']), false);
});
