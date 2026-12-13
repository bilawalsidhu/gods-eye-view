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
