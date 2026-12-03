// A Missions-only share applied in a tab where the user had Satellites on
// must leave the same state as a fresh tab: Satellites not independently on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import {
  LAYER_STATE_REGISTRY,
  REGISTERED_LAYER_IDS,
  createDefaultLayerState,
} from './layerState.js';
import { LayerStateCoordinator } from './layerStateCoordinator.js';
import { createSatelliteIntents } from '../layers/launches/satelliteIntents.js';
import { createIngestion } from '../layers/launches/ingestion.js';
import { createPolicyHelpers } from '../layers/launches/policyHelpers.js';

function layer(id) {
  let params =
    id === 'satellites'
      ? {
          catalog: 'core',
          classes: 'sitpd',
          showPoints: true,
          showOrbits: true,
        }
      : null;
  return {
    id,
    name: id,
    icon: '',
    source: 'test',
    async init() {
      return true;
    },
    async enable() {
      return true;
    },
    async update() {
      return true;
    },
    async disable() {
      return true;
    },
    ...(params
      ? {
          setParams(n = {}) {
            params = { ...params, ...n };
            return true;
          },
          getParams() {
            return { ...params };
          },
        }
      : {}),
  };
}
function manager(overrides = {}) {
  const m = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    m.register({ ...layer(id), ...overrides[id] });
  m.finalizeRegistrations(LAYER_STATE_REGISTRY);
  return m;
}
const sink = () => ({ setLayerStateProvider() {}, onLayerStateChange() {} });
const store = () => ({ getItem: () => null, setItem() {} });

test('warm tab: a Missions-only share turns off the user-enabled Satellites like a cold tab', async () => {
  const share = createDefaultLayerState();
  share.enabledLayerIds = ['rocket-launches'];

  const cold = manager();
  const c1 = new LayerStateCoordinator(cold, sink(), { storage: store() });
  await c1.start({ shareLayerState: share });
  const coldSatellitesBeforeMissionDependency = cold.isEnabled('satellites');

  const warm = manager();
  const c2 = new LayerStateCoordinator(warm, sink(), { storage: store() });
  await c2.start({ allowLocalState: false, startLayerIds: [] });
  await warm.setEnabled('satellites', true, { origin: 'user' });
  await c2.applyShareLayerState({ shareLayerState: share });
  assert.equal(
    c2.getDurableState().enabledLayerIds.includes('satellites'),
    false,
    'durable state says Satellites off',
  );
  assert.equal(
    warm.isEnabled('satellites'),
    coldSatellitesBeforeMissionDependency,
    `cold tab satellites=${coldSatellitesBeforeMissionDependency}, warm tab satellites=${warm.isEnabled('satellites')}`,
  );
  c1.destroy();
  c2.destroy();
});

test('an explicit Missions enable wins while a share waits for Satellites to turn off', async (t) => {
  const disabling = Promise.withResolvers();
  const release = Promise.withResolvers();
  const starting = Promise.withResolvers();
  const finishEnable = Promise.withResolvers();
  const m = manager({
    satellites: {
      async disable() {
        disabling.resolve();
        await release.promise;
        return true;
      },
    },
    'rocket-launches': {
      async enable() {
        starting.resolve();
        await finishEnable.promise;
        return true;
      },
    },
  });
  const coordinator = new LayerStateCoordinator(m, sink(), {
    storage: store(),
  });
  t.after(() => coordinator.destroy());
  await coordinator.start({ allowLocalState: false, startLayerIds: [] });
  await m.setEnabled('satellites', true, { origin: 'user' });

  const share = createDefaultLayerState();
  share.enabledLayerIds = ['rocket-launches'];
  const restoring = coordinator.applyShareLayerState({
    shareLayerState: share,
  });
  await disabling.promise;
  const enabling = m.setEnabled('rocket-launches', true, { origin: 'user' });
  await starting.promise;
  release.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  finishEnable.resolve();
  await restoring;
  assert.equal(await enabling, true);
  assert.equal(m.isEnabled('rocket-launches'), true);
});

function missionManager(t, overrides = {}) {
  const state = { _enabled: false, _lifecycleToken: 0 };
  const ingestion = createIngestion({
    state,
    parts: { policyHelpers: createPolicyHelpers() },
    services: {},
    source: {},
  });
  const m = manager({
    ...overrides,
    'rocket-launches': {
      borrowRestoredSatellites: ingestion.borrowRestoredSatellites,
      keepRestoredSatellites: ingestion.keepRestoredSatellites,
      async enable() {
        state._enabled = true;
        state._lifecycleToken++;
        await ingestion.captureSatelliteDependency();
        return true;
      },
      async disable() {
        state._enabled = false;
        state._lifecycleToken++;
        await ingestion.restoreSatelliteDependency();
        return true;
      },
    },
  });
  state._dataManager = m;
  const coordinator = new LayerStateCoordinator(m, sink(), {
    storage: store(),
  });
  const intents = createSatelliteIntents({ state });
  intents.connect(m);
  t.after(() => {
    intents.connect(null);
    coordinator.destroy();
  });
  return { m, coordinator, intents };
}

test('a later share with Satellites enabled keeps them on after Missions stops', async (t) => {
  const { m, coordinator } = missionManager(t);
  await coordinator.start({ allowLocalState: false, startLayerIds: [] });
  await m.setEnabled('satellites', true, { origin: 'user' });
  m.setLayerParams(
    'satellites',
    { showPoints: false, showOrbits: true },
    { origin: 'user' },
  );
  assert.equal(
    await m.setEnabled('rocket-launches', true, { origin: 'user' }),
    true,
  );

  const share = createDefaultLayerState();
  share.enabledLayerIds = ['rocket-launches'];
  await coordinator.applyShareLayerState({ shareLayerState: share });
  assert.equal(
    m.isEnabled('satellites'),
    true,
    'Missions still borrows Satellites',
  );
  share.enabledLayerIds = ['rocket-launches', 'satellites'];
  await coordinator.applyShareLayerState({ shareLayerState: share });
  await m.setEnabled('rocket-launches', false, { origin: 'user' });

  assert.deepEqual(coordinator.getDurableState().enabledLayerIds, [
    'satellites',
  ]);
  assert.equal(m.isEnabled('satellites'), true);
  const { showPoints, showOrbits } = m.getLayerParams('satellites');
  assert.deepEqual(
    { showPoints, showOrbits },
    { showPoints: false, showOrbits: true },
  );
});

test('a newer explicit Satellites off cancels a Missions-only share waiting on that layer', async (t) => {
  const disabling = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { m, coordinator, intents } = missionManager(t, {
    satellites: {
      async disable() {
        disabling.resolve();
        await release.promise;
        return true;
      },
    },
  });
  await coordinator.start({ allowLocalState: false, startLayerIds: [] });
  await m.setEnabled('satellites', true, { origin: 'user' });
  const share = createDefaultLayerState();
  share.enabledLayerIds = ['rocket-launches'];
  const restoring = coordinator.applyShareLayerState({
    shareLayerState: share,
  });
  await disabling.promise;
  const disablingExplicitly = m.setEnabled('satellites', false, {
    origin: 'user',
  });
  release.resolve();
  await restoring;
  assert.equal(await disablingExplicitly, true);
  await intents.settled();
  assert.equal(m.isEnabled('rocket-launches'), false);
  assert.equal(m.isEnabled('satellites'), false);
  assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
});

test('a share that disables Missions and Satellites supersedes their earlier ownership', async (t) => {
  const { m, coordinator } = missionManager(t);
  await coordinator.start({ allowLocalState: false, startLayerIds: [] });
  await m.setEnabled('satellites', true, { origin: 'user' });
  await m.setEnabled('rocket-launches', true, { origin: 'user' });
  const share = createDefaultLayerState();
  share.enabledLayerIds = [];
  await coordinator.applyShareLayerState({ shareLayerState: share });
  assert.equal(m.isEnabled('rocket-launches'), false);
  assert.equal(m.isEnabled('satellites'), false);
  assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
});
