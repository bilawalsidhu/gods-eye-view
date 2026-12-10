import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useSmartLayersStore } from './stores/smartLayers.js';
import { useStatusStore } from './stores/status.js';
import { createToast } from './toast.js';
import {
  ENABLE_WAVE_STAGGER_MS,
  createSmartLayersController,
} from '../smartLayers/controller.js';
import {
  LAYER_POLICY,
  LONG_DWELL_MS,
  SETTLE_MS,
} from '../smartLayers/policy.js';
import {
  createSmartLayersPresenter,
  formatSmartLayersToast,
} from './smartLayersPresenter.js';

function fakeController() {
  const listeners = new Set();
  let state = {
    enabled: true,
    phase: 'active',
    band: 4,
    timeMode: 'live',
    profile: 'desktop',
    autoActiveIds: ['flights', 'transit'],
    sessionLockedOn: [],
    sessionLockedOff: [],
    paused: false,
  };
  let lastTransition = null;
  let undone = 0;
  const shownIds = [];
  const queuedIds = [];
  const dismissedIds = [];
  return {
    get undone() {
      return undone;
    },
    shownIds,
    queuedIds,
    dismissedIds,
    emit(event) {
      if (event.type === 'transition') lastTransition = event.transition;
      if (event.type === 'change') state = event.state;
      for (const fn of [...listeners]) fn(event);
    },
    controller: {
      getState: () => state,
      getLastTransition: () => lastTransition,
      setEnabled(next) {
        state = { ...state, enabled: Boolean(next) };
      },
      pin: () => true,
      undo() {
        undone += 1;
        lastTransition = null;
        for (const fn of [...listeners]) fn({ type: 'hide-toast' });
      },
      notifyToastQueued: (id) => queuedIds.push(id),
      notifyToastShown: (id) => shownIds.push(id),
      notifyToastDismissed: (id) => dismissedIds.push(id),
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  };
}

test('formatSmartLayersToast formats on, off, both, shared 3-name cap, accepted names, and clock leads', () => {
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 1 },
      enabled: ['earthquakes'],
      retired: [],
    }),
    'Continental view · Earthquakes (24h) on',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 2 },
      enabled: ['weather-radar'],
      retired: [],
    }),
    'Country view · Rain radar on',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 4 },
      enabled: ['transit', 'air-quality'],
      retired: ['earthquakes'],
    }),
    'Metro view · Transit, Air quality on · Earthquakes (24h) off',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 6 },
      enabled: ['traffic'],
      retired: [],
    }),
    'District view · Street Traffic on',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 0 },
      enabled: [],
      retired: ['earthquakes'],
    }),
    'Globe view · Earthquakes (24h) off',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 3 },
      enabled: ['local-firms', 'fire-perimeters'],
      retired: ['satellites'],
    }),
    'Regional view · Active Fires, Fire Perimeters on · Satellites off',
  );
  // #19: Shared 3-name budget across mixed enabled + retired lists.
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 3 },
      enabled: ['weather-radar', 'fire-perimeters', 'earthquakes'],
      retired: ['satellites'],
    }),
    'Regional view · Rain radar, Fire Perimeters +1 on · Satellites off',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'band', band: 5 },
      enabled: ['bikeshare', 'cctv', 'air-quality', 'weather-radar'],
      retired: [],
    }),
    'City view · Bike Share, Cameras, Air quality +1 on',
  );
  assert.equal(
    formatSmartLayersToast({
      lead: { kind: 'time', timeMode: 'replay' },
      enabled: [],
      retired: ['flights', 'ais-live-vessels', 'earthquakes'],
    }),
    'Replay · Live Flights, Live Vessels, Earthquakes (24h) off',
  );
});

test('presenter waits up to 2.5 s for another toast, suppresses in clean view, and notifies dismissal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  document.body.className = '';
  const pinia = createPinia();
  const store = useSmartLayersStore(pinia);
  const statusStore = useStatusStore(pinia);
  const fc = fakeController();
  const invalidated = [];
  const presentation = {
    attached: null,
    panel: { invalidate: (id) => invalidated.push(id ?? '*') },
    attachSmartLayers(c) {
      this.attached = c;
    },
  };
  const presenter = createSmartLayersPresenter({
    controller: fc.controller,
    presentation,
    store,
    statusStore,
    doc: document,
  });
  t.after(() => presenter.destroy());

  assert.equal(store.available, true);
  assert.equal(store.enabled, true);

  // Another owner's toast is up: presenter waits until it hides inside 2.5 s.
  const other = createToast({ durationMs: 1000, store: statusStore });
  other.show('Link copied');
  fc.emit({
    type: 'transition',
    transition: {
      id: 1,
      lead: { kind: 'band', band: 5 },
      enabled: ['bikeshare'],
      retired: [],
    },
  });
  await nextTick();
  assert.equal(statusStore.toast.text, 'Link copied');

  t.mock.timers.tick(1000);
  await nextTick();
  assert.equal(statusStore.toast.visible, true);
  assert.equal(statusStore.toast.text, 'City view · Bike Share on');
  assert.equal(statusStore.toast.action?.label, 'Undo');
  assert.deepEqual(fc.shownIds, [1]);

  // Clicking Undo runs controller.undo and hides the toast immediately.
  statusStore.toast.action.run();
  await nextTick();
  assert.equal(fc.undone, 1);
  assert.equal(statusStore.toast.visible, false);

  // Clean view suppresses the toast completely.
  document.body.classList.add('ui-clean-view');
  fc.emit({
    type: 'transition',
    transition: {
      id: 2,
      lead: { kind: 'band', band: 6 },
      enabled: ['traffic'],
      retired: [],
    },
  });
  await nextTick();
  assert.equal(statusStore.toast.visible, false);
  assert.ok(fc.dismissedIds.includes(2));
  document.body.classList.remove('ui-clean-view');

  // If another toast stays past 2.5 s, the queued transition is dropped.
  const longOther = createToast({ durationMs: 5000, store: statusStore });
  longOther.show('Busy');
  fc.emit({
    type: 'transition',
    transition: {
      id: 3,
      lead: { kind: 'band', band: 6 },
      enabled: ['traffic'],
      retired: [],
    },
  });
  t.mock.timers.tick(2500);
  await nextTick();
  assert.ok(fc.dismissedIds.includes(3));
  t.mock.timers.tick(3000);
  await nextTick();
  assert.equal(
    statusStore.toast.visible,
    false,
    'dropped transition does not appear late',
  );

  // #18: Entering clean view or recording dismisses an already-visible Smart Layers toast.
  fc.emit({
    type: 'transition',
    transition: {
      id: 4,
      lead: { kind: 'band', band: 1 },
      enabled: ['earthquakes'],
      retired: [],
    },
  });
  await nextTick();
  assert.equal(statusStore.toast.visible, true);
  assert.equal(statusStore.toast.text, 'Continental view · Earthquakes (24h) on');
  document.body.classList.add('ui-clean-view');
  presenter.syncSuppression();
  await nextTick();
  assert.equal(
    statusStore.toast.visible,
    false,
    'entering clean view hides an existing Smart Layers toast immediately',
  );
  assert.ok(fc.dismissedIds.includes(4));
  document.body.classList.remove('ui-clean-view');
});

test('R3 #11: queued transition behind another toast merges follow-up batches in place and preserves full Undo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  document.body.className = '';
  const pinia = createPinia();
  const store = useSmartLayersStore(pinia);
  const statusStore = useStatusStore(pinia);

  // Real controller + presenter end-to-end: the District batch (Cameras,
  // Transit on, Satellites off) arrives while "Link copied" is up, then slow
  // Street Traffic merges into the same queued transition before "Link copied"
  // clears!
  const rows = new Map(
    Object.keys(LAYER_POLICY).map((id) => [
      id,
      {
        id,
        enabled: ['flights', 'satellites', 'ais-live-vessels'].includes(id),
        lifecycleState: 'idle',
        showInTogglePanel: true,
        stats: { lastUpdate: 1 },
      },
    ]),
  );
  const listeners = new Set();
  const reqListeners = new Set();
  let releaseTraffic;
  const trafficLoaded = new Promise((resolve) => {
    releaseTraffic = resolve;
  });
  const manager = {
    layers: new Map([['cctv', { module: { hasCamerasNear: () => true } }]]),
    getAll: () => [...rows.values()].map((r) => ({ ...r })),
    isEnabled: (id) => Boolean(rows.get(id)?.enabled),
    subscribeVisibilityRequests(fn) {
      reqListeners.add(fn);
      return () => reqListeners.delete(fn);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async setEnabled(id, next, { origin = 'user' } = {}) {
      for (const fn of [...reqListeners]) {
        fn({
          type: 'visibility-requested',
          layerId: id,
          enabled: next,
          origin,
        });
      }
      if (id === 'traffic' && next) await trafficLoaded;
      const row = rows.get(id);
      if (row) row.enabled = Boolean(next);
      for (const fn of [...listeners]) {
        fn({ type: 'visibility', layerId: id, enabled: Boolean(next), origin });
      }
      return true;
    },
  };
  let pose = { lat: 42.36, lon: -71.06, height: 10_000_000 };
  const camListeners = new Map();
  const camera = {
    flying: false,
    pose: () => ({ ...pose }),
    viewRectangle: () => null,
    on(event, fn) {
      if (!camListeners.has(event)) camListeners.set(event, new Set());
      camListeners.get(event).add(fn);
      return () => camListeners.get(event)?.delete(fn);
    },
  };
  const emitCam = (event) => {
    for (const fn of [...(camListeners.get(event) || [])]) fn();
  };
  const mem = new Map();
  const ctrl = createSmartLayersController({
    manager,
    camera,
    storage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
    },
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const presenter = createSmartLayersPresenter({
    controller: ctrl,
    store,
    statusStore,
    doc: document,
  });
  t.after(() => {
    presenter.destroy();
    ctrl.destroy();
  });

  // Initial start settle (plus wave stagger for startup layers).
  t.mock.timers.tick(SETTLE_MS);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  t.mock.timers.tick(ENABLE_WAVE_STAGGER_MS * 2);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await nextTick();

  // Start District zoom; show "Link copied" right before the settle fires,
  // staying visible across both the first batch (t=1300) and slow Street
  // Traffic (t=2600), clearing at t=3000 (1700 ms after the first batch,
  // inside the 2500 ms wait window).
  pose = { lat: 42.36, lon: -71.06, height: 5_000 };
  emitCam('changed');
  t.mock.timers.tick(1_000);
  const other = createToast({ durationMs: 2_000, store: statusStore });
  other.show('Link copied');
  await nextTick();
  assert.equal(statusStore.toast.text, 'Link copied');

  // The settle fires at +300 ms (t=1300 ms) -> queued behind "Link copied".
  // Cameras come with it: there is no later Cameras stage.
  t.mock.timers.tick(300);
  for (let i = 0; i < 15; i++) await Promise.resolve();
  await nextTick();
  assert.equal(statusStore.toast.text, 'Link copied');
  assert.equal(manager.isEnabled('cctv'), true);
  assert.equal(manager.isEnabled('traffic'), false);

  // Street Traffic finishes loading at t=2600 ms -> merges in place!
  t.mock.timers.tick(LONG_DWELL_MS - SETTLE_MS);
  releaseTraffic();
  for (let i = 0; i < 15; i++) await Promise.resolve();
  await nextTick();
  assert.equal(statusStore.toast.text, 'Link copied');
  assert.equal(manager.isEnabled('traffic'), true);

  // "Link copied" clears at +400 ms (t=3000 ms) -> full merged toast appears!
  t.mock.timers.tick(400);
  for (let i = 0; i < 15; i++) await Promise.resolve();
  await nextTick();
  assert.equal(statusStore.toast.visible, true);
  assert.match(statusStore.toast.text, /^District view · /);
  assert.match(statusStore.toast.text, /Satellites \+1 off$/);
  // Cameras are named first.
  assert.match(statusStore.toast.text, /Cameras, Street Traffic \+3 on/);

  // Clicking Undo reverses EVERY layer from BOTH batches + restores Satellites!
  statusStore.toast.action.run();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await nextTick();
  assert.equal(manager.isEnabled('traffic'), false);
  assert.equal(manager.isEnabled('transit'), false);
  assert.equal(manager.isEnabled('rail'), false);
  assert.equal(manager.isEnabled('bikeshare'), false);
  assert.equal(manager.isEnabled('cctv'), false);
  assert.equal(manager.isEnabled('satellites'), true);
});
