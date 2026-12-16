import test from 'node:test';
import assert from 'node:assert/strict';
import { LAYER_POLICY, PRIORITY, planSmartLayers } from './policy.js';
import { createSmartLayersController } from './controller.js';

test('planSmartLayers supports injectable host policy, roles, priorities, limits, coverage, and desktop reclaim', () => {
  const customPolicy = {
    layerPolicy: {
      traffic: {
        ...LAYER_POLICY.traffic,
        roles: [null, null, null, null, 'on', 'on', 'on'],
      },
      news: {
        costMb: 19.5,
        dwell: 'short',
        constrained: false,
        roles: [null, 'on', 'on', 'on', null, null, null],
      },
    },
    priorityFor: (band) =>
      band === 4
        ? ['flights', 'traffic', 'rail', 'transit']
        : PRIORITY[band],
    maxAuto: 3,
    reclaimOnRetire: (id, profile) =>
      profile === 'constrained' || id === 'news',
    coverageCheck: (id) => (id === 'rail' ? false : undefined),
  };

  const eligibleCalls = [];
  const plan = planSmartLayers({
    band: 4,
    profile: 'desktop',
    lookAt: { lat: 42.36, lon: -71.06 },
    autoActiveIds: ['news'],
    enabledIds: ['news'],
    hydratedIds: ['news'],
    eligible: (id, ctx) => {
      eligibleCalls.push({ id, band: ctx.band, profile: ctx.profile });
      return true;
    },
    policy: customPolicy,
  });

  assert.deepEqual(plan.enable, ['flights', 'traffic', 'transit']);
  assert.deepEqual(plan.retire, ['news']);
  assert.deepEqual(plan.reclaim, ['news']);
  assert.ok(
    eligibleCalls.some(
      (c) => c.id === 'traffic' && c.band === 4 && c.profile === 'desktop',
    ),
  );
});

test('controller honors injectable host.policy settling, desktop reclaim, and subscribeChange', async () => {
  const timers = [];
  let nowMs = 10_000;
  let policyListener = null;
  let released = [];
  const enabled = new Set(['news']);
  const rows = [
    { id: 'news', enabled: true, lifecycleState: 'enabled' },
    { id: 'traffic', enabled: false, lifecycleState: 'disabled' },
    { id: 'flights', enabled: false, lifecycleState: 'disabled' },
  ];
  const modules = new Map([
    [
      'news',
      {
        module: {
          releaseMemory: () => {
            released.push('news');
            return true;
          },
        },
      },
    ],
    ['traffic', { module: {} }],
    ['flights', { module: {} }],
  ]);

  const manager = {
    layers: modules,
    getAll: () => rows,
    isEnabled: (id) => enabled.has(id),
    isEffectivelyEnabled: (id) => enabled.has(id),
    getLayerLifecycleState: (id) => ({
      enabled: enabled.has(id),
      lifecycleState: enabled.has(id) ? 'enabled' : 'disabled',
    }),
    setEnabled: async (id, next) => {
      if (next) enabled.add(id);
      else enabled.delete(id);
      const row = rows.find((r) => r.id === id);
      if (row) {
        row.enabled = next;
        row.lifecycleState = next ? 'enabled' : 'disabled';
      }
      return true;
    },
  };

  let maxAuto = 2;
  const controller = createSmartLayersController({
    manager,
    camera: {
      pose: () => ({ lat: 37.77, lon: -122.42, height: 30_000 }),
      viewRectangle: () => null,
      on: () => () => {},
      flying: false,
    },
    timers: {
      now: () => nowMs,
      setTimeout: (fn, ms) => {
        const id = timers.length + 1;
        timers.push({ id, fn, at: nowMs + ms, cleared: false });
        return id;
      },
      clearTimeout: (id) => {
        const item = timers.find((t) => t.id === id);
        if (item) item.cleared = true;
      },
    },
    profile: () => 'desktop',
    storage: null,
    reducedMotion: true,
    startLayerIds: ['news'],
    host: {
      policy: {
        layerPolicy: {
          traffic: {
            ...LAYER_POLICY.traffic,
            roles: [null, null, null, null, 'on', 'on', 'on'],
          },
          news: {
            costMb: 19.5,
            dwell: 'short',
            constrained: false,
            roles: [null, 'on', 'on', 'on', null, null, null],
          },
        },
        priorityFor: () => ['traffic', 'flights', 'news'],
        limits: () => ({ maxAuto, settleMs: 550, waveStaggerMs: 0 }),
        reclaimOnRetire: (id, profile) =>
          profile === 'constrained' || id === 'news',
        subscribeChange: (cb) => {
          policyListener = cb;
          return () => {
            policyListener = null;
          };
        },
      },
    },
  });

  const flush = async (advanceMs) => {
    nowMs += advanceMs;
    for (const t of [...timers]) {
      if (!t.cleared && t.at <= nowMs) {
        t.cleared = true;
        t.fn();
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  };

  controller.notifyInitialShareRestoreSettled();
  // Should schedule at custom settleMs (550 ms), not 1300 ms.
  await flush(600);
  await flush(10);

  assert.equal(enabled.has('traffic'), true);
  assert.equal(enabled.has('flights'), true);
  assert.equal(enabled.has('news'), false);
  assert.deepEqual(released, ['news']);

  // Trigger policy change narrowing cap to 1.
  maxAuto = 1;
  assert.equal(typeof policyListener, 'function');
  policyListener();
  await flush(600);
  await flush(10);

  assert.equal(enabled.has('traffic'), true);
  assert.equal(enabled.has('flights'), false);

  controller.destroy();
  assert.equal(policyListener, null);
});
