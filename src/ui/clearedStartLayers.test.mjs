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
