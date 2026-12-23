import assert from 'node:assert/strict';
import test from 'node:test';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import {
  LAYER_RESTORE_ORIGINS,
  LAYER_STATE_REGISTRY,
  LAYER_STATE_STORAGE_KEY,
  REGISTERED_LAYER_IDS,
  createDefaultLayerState,
  serializeStoredLayerState,
} from '../data/layerState.js';
import { CLEARED_LAYERS_STORAGE_KEY } from '../data/layerStateCoordinator.js';
import { createSmartLayersController } from '../smartLayers/controller.js';
import {
  readSmartLayersEnabled,
  SMART_LAYERS_STORAGE_KEY,
} from '../smartLayers/preference.js';
import { ShareRestoration } from './shareRestoration.js';

const START = ['flights', 'military', 'satellites'];

function installStorage(t) {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
  return storage;
}

function layerManager({ failing = null } = {}) {
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => id !== failing,
      update: async () => true,
      disable: async () => true,
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  return manager;
}

/** One load of a bare address (or of a link naming the `link` layers): the shell's restore and Smart Layers over one manager. */
async function load(storage, { link = null, linkOrigin, failing = null } = {}) {
  const manager = layerManager({ failing });
  const restoration = new ShareRestoration({
    syncModels3d() {},
    startLayers: START,
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  if (link)
    restoration._initialShareState = {
      layerState: { ...createDefaultLayerState(), enabledLayerIds: link },
      layerOrigin: linkOrigin,
    };
  restoration.connect(manager);
  const smart = createSmartLayersController({
    manager,
    storage,
    startLayerIds: START,
    hasShareState: () => Boolean(link),
  });
  await restoration._layerStateRestorePromise;
  return {
    manager,
    smart,
    on: () => [...manager.getEnabledLayerIds()].sort(),
    leave() {
      smart.destroy();
      restoration._layerStateCoordinator.destroy();
      manager.destroy?.();
    },
  };
}

test('with Smart Layers off, layers cleared in the last visit stay off on a bare address', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  assert.deepEqual(first.on(), START);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  assert.deepEqual(first.on(), []);
  first.leave();

  const second = await load(storage);
  assert.equal(second.smart.getState().enabled, false);
  assert.deepEqual(second.on(), []);
  second.leave();
});

test('with Smart Layers off, only the start layers switched off stay off, and other saved layers do not come back', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.setEnabled('military', false, { origin: 'user' });
  await first.manager.setEnabled('earthquakes', true, { origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['flights', 'satellites']);
  second.leave();
});

test('with Smart Layers on, a bare address still starts with every start layer', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), START);
  second.leave();
});

test("switching Smart Layers off keeps the layers on now, not an older visit's clear", async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), START);
  second.smart.setEnabled(false);
  second.leave();

  const third = await load(storage);
  assert.deepEqual(third.on(), START);
  third.leave();
});

test('with Smart Layers off and no readable record, a bare address starts with its start layers', async (t) => {
  const storage = installStorage(t);
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  // An older version's saved choice says nothing about what was cleared.
  storage.setItem(
    LAYER_STATE_STORAGE_KEY,
    serializeStoredLayerState(createDefaultLayerState()),
  );
  for (const saved of [null, '{broken', '{}', 'null']) {
    if (saved) storage.setItem(CLEARED_LAYERS_STORAGE_KEY, saved);
    const visit = await load(storage);
    assert.deepEqual(visit.on(), START);
    visit.leave();
  }
});

test('a layer Smart Layers brought back is no longer cleared when it is switched off again', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.smart.setEnabled(true);
  await first.manager.setEnabled('flights', true, { origin: 'smart' });
  first.smart.setEnabled(false);
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['flights']);
  second.leave();
});

test('toggling another layer on a link clears no start layer', async (t) => {
  const storage = installStorage(t);
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  const visit = await load(storage, { link: ['earthquakes'] });
  await visit.manager.setEnabled('cctv', true, { origin: 'user' });
  assert.deepEqual(visit.on(), ['cctv', 'earthquakes']);
  visit.leave();

  const next = await load(storage);
  assert.deepEqual(next.on(), START);
  next.leave();
});

test('a link, a scene or a tour turning a cleared layer on leaves it cleared', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  await first.manager.setEnabled('military', true, { origin: 'scene' });
  // A tour drives layers with Smart Layers' origin while the switch is off.
  await first.manager.setEnabled('satellites', true, { origin: 'smart' });
  first.leave();
  const link = await load(storage, { link: ['flights'] });
  assert.deepEqual(link.on(), ['flights']);
  link.leave();

  const next = await load(storage);
  assert.deepEqual(next.on(), []);
  next.leave();
});

test('a start layer the person switches back on starts again', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  await first.manager.setEnabled('flights', true, { origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['flights']);
  second.leave();
});

test('switching a cleared start layer on counts even when its feed is down', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();
  const second = await load(storage, { failing: 'flights' });
  await second.manager.setEnabled('flights', true, { origin: 'user' });
  assert.deepEqual(second.on(), []);
  second.leave();

  const third = await load(storage);
  assert.deepEqual(third.on(), ['flights']);
  third.leave();
});

test("the tab's own earlier view turning a cleared layer on leaves it cleared", async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();
  const earlier = await load(storage, {
    link: ['flights'],
    linkOrigin: LAYER_RESTORE_ORIGINS.local,
  });
  assert.deepEqual(earlier.on(), ['flights']);
  earlier.leave();

  const next = await load(storage);
  assert.deepEqual(next.on(), []);
  next.leave();
});

test('clearing the layers clears a start layer a mode held off at the time', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.setEnabled('flights', false, { origin: 'programmatic' });
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), []);
  second.leave();
});

test('selecting something on a cleared start layer a mode turned on makes the layer start again', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  await first.manager.setEnabled('flights', true, { origin: 'programmatic' });
  first.manager.adoptLayerVisibility('flights', true, { origin: 'user' });
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['flights']);
  second.leave();
});

test('a visit with Smart Layers on ends an older clear even when a feed was down in it', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();
  const second = await load(storage, { failing: 'flights' });
  second.smart.setEnabled(false);
  second.leave();

  const third = await load(storage);
  assert.deepEqual(third.on(), START);
  third.leave();
});

test('switching Smart Layers off on a link keeps the layers it shows, not an older clear', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  await first.manager.clearSelectedLayers({ origin: 'user' });
  first.leave();
  const link = await load(storage, { link: ['flights'] });
  link.smart.setEnabled(false);
  link.leave();

  const next = await load(storage);
  assert.deepEqual(next.on(), ['flights']);
  next.leave();
});

test('a switch that is cancelled leaves what was cleared as it was', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  await first.manager.setEnabled('military', false, { origin: 'user' });
  for (const [id, enabled] of [
    ['flights', false],
    ['military', true],
  ]) {
    const stop = new AbortController();
    const asked = first.manager.setEnabled(id, enabled, {
      origin: 'voice',
      signal: stop.signal,
    });
    stop.abort();
    await asked;
  }
  assert.deepEqual(first.on(), ['flights', 'satellites']);
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['flights', 'satellites']);
  second.leave();
});

test('a switch overtaken by a scene still counts as the person asked', async (t) => {
  const storage = installStorage(t);
  const first = await load(storage);
  first.smart.setEnabled(false);
  const asked = first.manager.setEnabled('flights', false, { origin: 'user' });
  await first.manager.setEnabled('flights', true, { origin: 'scene' });
  await asked;
  first.leave();

  const second = await load(storage);
  assert.deepEqual(second.on(), ['military', 'satellites']);
  second.leave();
});

test('Clear All on a constrained device cancels queued start layers before they enable and keeps them off next visit', async (t) => {
  const storage = installStorage(t);
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  let militaryStarted;
  const waitMilitaryStarted = new Promise((r) => (militaryStarted = r));
  let releaseMilitary;
  const waitMilitary = new Promise((r) => (releaseMilitary = r));
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => true,
      update: async () => {
        if (id === 'military') {
          militaryStarted();
          await waitMilitary;
        }
        return true;
      },
      disable: async () => true,
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const { LayerStateCoordinator } =
    await import('../data/layerStateCoordinator.js');
  const coordinator = new LayerStateCoordinator(manager, null, {
    storage,
    profile: () => 'constrained',
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  const restoring = coordinator.start({
    allowLocalState: false,
    startLayerIds: START,
  });
  await waitMilitaryStarted;
  // Flights is enabled, Military is updating, Satellites is still queued in serialized restore.
  const clearing = manager.clearSelectedLayers({ origin: 'user' });
  releaseMilitary();
  await Promise.all([clearing, restoring]);
  assert.deepEqual([...manager.getEnabledLayerIds()].sort(), []);
  coordinator.destroy();
  manager.destroy?.();

  const next = await load(storage);
  assert.deepEqual(next.on(), []);
  next.leave();
});

test('corrupt non-string entries in gev:cleared-layers:v1 never crash start-up restore', async (t) => {
  const storage = installStorage(t);
  storage.setItem(
    CLEARED_LAYERS_STORAGE_KEY,
    '["flights",{"toString":0},{"toString":1}]',
  );
  // With Smart Layers on, start-up writes cleared layers back on and must not throw.
  const onVisit = await load(storage);
  assert.deepEqual(onVisit.on(), START);
  onVisit.leave();

  // With Smart Layers off, valid string ids still stay cleared while corrupt entries are ignored.
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  storage.setItem(
    CLEARED_LAYERS_STORAGE_KEY,
    '["flights",{"toString":0},123,null,"not-a-layer"]',
  );
  const offVisit = await load(storage);
  assert.deepEqual(offVisit.on(), ['military', 'satellites']);
  offVisit.leave();
});

test('a single cancelled voice request never undoes a Clear All that ran before it cancelled', async (t) => {
  const storage = installStorage(t);
  let disableStarted;
  const waitDisableStarted = new Promise((r) => (disableStarted = r));
  let releaseDisable;
  const waitDisable = new Promise((r) => (releaseDisable = r));
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => true,
      update: async () => true,
      disable: async () => {
        if (id === 'flights') {
          disableStarted();
          await waitDisable;
        }
        return true;
      },
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const restoration = new ShareRestoration({
    syncModels3d() {},
    startLayers: START,
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  restoration.connect(manager);
  const smart = createSmartLayersController({
    manager,
    storage,
    startLayerIds: START,
    hasShareState: () => false,
  });
  await restoration._layerStateRestorePromise;
  smart.setEnabled(false);

  // Start a slow voice OFF request for flights, complete Clear All, then cancel the older voice request.
  const stop = new AbortController();
  const voiceOff = manager.setEnabled('flights', false, {
    origin: 'voice',
    signal: stop.signal,
  });
  await waitDisableStarted;
  const clearing = manager.clearSelectedLayers({ origin: 'user' });
  stop.abort();
  releaseDisable();
  await Promise.all([voiceOff, clearing]);
  smart.destroy();
  restoration._layerStateCoordinator.destroy();
  manager.destroy?.();

  const next = await load(storage);
  assert.deepEqual(next.on(), []);
  next.leave();
});

test('Clear All during a link navigation does not abort an in-flight passive disable or resurrect that layer', async (t) => {
  const storage = installStorage(t);
  let flightsDisableStarted;
  const waitFlightsDisableStarted = new Promise(
    (r) => (flightsDisableStarted = r),
  );
  let releaseFlightsDisable;
  const waitFlightsDisable = new Promise((r) => (releaseFlightsDisable = r));
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => true,
      update: async () => true,
      disable: async () => {
        if (id === 'flights') {
          flightsDisableStarted();
          await waitFlightsDisable;
        }
        return true;
      },
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const { LayerStateCoordinator } =
    await import('../data/layerStateCoordinator.js');
  const coordinator = new LayerStateCoordinator(manager, null, {
    storage,
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  await coordinator.start({
    allowLocalState: false,
    startLayerIds: ['flights', 'satellites'],
  });
  assert.deepEqual([...manager.getEnabledLayerIds()].sort(), [
    'flights',
    'satellites',
  ]);
  // Navigate to a share naming only earthquakes: flights & satellites begin passive disable.
  const nav = coordinator.applyShareLayerState({
    shareLayerState: {
      ...createDefaultLayerState(),
      enabledLayerIds: ['earthquakes'],
    },
  });
  await waitFlightsDisableStarted;
  // User hits Clear All while flights is mid-disable: flights must stay OFF, not resurrect.
  const clearing = manager.clearSelectedLayers({ origin: 'user' });
  releaseFlightsDisable();
  await Promise.all([nav, clearing]);
  assert.deepEqual([...manager.getEnabledLayerIds()].sort(), []);
  coordinator.destroy();
  manager.destroy?.();
});

test('Clear All records every targeted and durable layer synchronously before individual disables settle', async (t) => {
  const storage = installStorage(t);
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  let disableStarted;
  const waitDisableStarted = new Promise((r) => (disableStarted = r));
  let releaseDisable;
  const waitDisable = new Promise((r) => (releaseDisable = r));
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => true,
      update: async () => true,
      disable: async () => {
        if (id === 'satellites') {
          disableStarted();
          await waitDisable;
        }
        return true;
      },
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const restoration = new ShareRestoration({
    syncModels3d() {},
    startLayers: START,
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  restoration.connect(manager);
  await restoration._layerStateRestorePromise;
  // Start Clear All, wait for the first disable to stall, then verify all start layers are already recorded cleared.
  const clearing = manager.clearSelectedLayers({ origin: 'user' });
  await waitDisableStarted;
  const clearedBeforeFinish = JSON.parse(
    storage.getItem(CLEARED_LAYERS_STORAGE_KEY) || '[]',
  ).sort();
  assert.deepEqual(clearedBeforeFinish, START);
  releaseDisable();
  await clearing;
  restoration._layerStateCoordinator.destroy();
  manager.destroy?.();

  const next = await load(storage);
  assert.deepEqual(next.on(), []);
  next.leave();
});

test('Clear All completion does not overwrite a newer failed explicit enable started mid-clear', async (t) => {
  const storage = installStorage(t);
  storage.setItem(SMART_LAYERS_STORAGE_KEY, '0');
  let disableStarted;
  const waitDisableStarted = new Promise((r) => (disableStarted = r));
  let releaseDisable;
  const waitDisable = new Promise((r) => (releaseDisable = r));
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS)
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      init: async () => true,
      enable: async () => id !== 'flights',
      update: async () => true,
      disable: async () => {
        if (id === 'satellites') {
          disableStarted();
          await waitDisable;
        }
        return true;
      },
    });
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const restoration = new ShareRestoration({
    syncModels3d() {},
    startLayers: START,
    keepClearedStartLayers: () => !readSmartLayersEnabled(storage),
  });
  restoration.connect(manager);
  await restoration._layerStateRestorePromise;

  // Start Clear All while flights is unavailable and satellites disables slowly.
  const clearing = manager.clearSelectedLayers({ origin: 'user' });
  await waitDisableStarted;
  // User explicitly retries flights during Clear All; its feed is still down.
  await manager.setEnabled('flights', true, { origin: 'user' });
  assert.deepEqual(
    JSON.parse(storage.getItem(CLEARED_LAYERS_STORAGE_KEY) || '[]').sort(),
    ['military', 'satellites'],
  );
  // Clear All finishes disabling satellites; flights must stay out of the cleared record.
  releaseDisable();
  await clearing;
  assert.deepEqual(
    JSON.parse(storage.getItem(CLEARED_LAYERS_STORAGE_KEY) || '[]').sort(),
    ['military', 'satellites'],
  );
  restoration._layerStateCoordinator.destroy();
  manager.destroy?.();

  // Next plain visit once flights recovers: flights turns on, military & satellites stay off.
  const next = await load(storage);
  assert.deepEqual(next.on(), ['flights']);
  next.leave();
});
