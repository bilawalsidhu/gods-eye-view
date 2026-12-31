import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import WelcomeView from '../ui/views/WelcomeView.vue';
import { applySpotlight, clearSpotlight } from '../data/spotlight.js';
import { useFirstRunStore } from '../ui/stores/firstRun.js';
import { createSmartLayersController } from '../smartLayers/controller.js';
import { LAYER_POLICY, SETTLE_MS } from '../smartLayers/policy.js';
import {
  isCoreSmartLayersPaused,
  observeCoreSmartLayersPause,
} from './smartLayersPause.js';

function mountWelcome(t) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const pinia = createPinia();
  const app = createApp(WelcomeView);
  app.use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    document.documentElement.className = '';
    document.body.className = '';
  });
  return { host, pinia, store: useFirstRunStore(pinia) };
}

function minimalControllerHarness(pausedFn) {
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
  const manager = {
    getAll: () => [...rows.values()].map((r) => ({ ...r })),
    isEnabled: (id) => Boolean(rows.get(id)?.enabled),
    async setEnabled(id, next) {
      const row = rows.get(id);
      if (row) row.enabled = Boolean(next);
      return true;
    },
  };
  const camera = {
    flying: false,
    pose: () => ({ lat: 42.36, lon: -71.06, height: 3_500_000 }),
    viewRectangle: () => null,
    on: () => () => {},
  };
  const mem = new Map();
  return {
    manager,
    controller: createSmartLayersController({
      manager,
      camera,
      paused: pausedFn,
      storage: {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
      },
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    }),
  };
}

test('R3 #12: hidden WelcomeView launcher does NOT pause Smart Layers, while shown launcher pauses and dismissal wakes controller', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { pinia, store } = mountWelcome(t);
  await nextTick();
  await Promise.resolve();

  // Hosted / pre-init state: WelcomeView renders #first-run-launcher with
  // hidden=true and holds launcher-shown on <html>. Smart Layers must NOT pause.
  assert.ok(document.getElementById('first-run-launcher'));
  assert.equal(document.getElementById('first-run-launcher').hidden, true);
  assert.equal(
    document.documentElement.classList.contains('launcher-shown'),
    true,
  );
  assert.equal(
    isCoreSmartLayersPaused({ doc: document }),
    false,
    'hidden #first-run-launcher with html.launcher-shown must not pause Smart Layers (Hosted)',
  );

  // Core shows the first-run launcher -> paused becomes true.
  store.publish({ removed: false, shown: true, visible: true });
  await nextTick();
  await Promise.resolve();
  assert.equal(document.getElementById('first-run-launcher').hidden, false);
  assert.equal(isCoreSmartLayersPaused({ doc: document }), true);

  const { manager, controller } = minimalControllerHarness(() =>
    isCoreSmartLayersPaused({ doc: document }),
  );
  const stopObservers = observeCoreSmartLayersPause({
    doc: document,
    pinia,
    onChange: () => controller.syncPause(),
  });
  t.after(() => {
    stopObservers();
    controller.destroy();
  });

  // While launcher is shown, controller stays paused in starting with zero enables.
  t.mock.timers.tick(5_000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(controller.getState().phase, 'starting');
  assert.equal(manager.isEnabled('earthquakes'), false);

  // Dismiss launcher via store (removes #first-run-launcher from DOM and clears html.launcher-shown).
  store.publish({ removed: true });
  await nextTick();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(document.getElementById('first-run-launcher'), null);
  assert.equal(isCoreSmartLayersPaused({ doc: document }), false);

  t.mock.timers.tick(SETTLE_MS);
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(
    controller.getState().phase,
    'active',
    'dismissing first-run launcher automatically wakes controller out of starting',
  );
  assert.equal(manager.isEnabled('earthquakes'), true);
});

test('R3 #12: direct DOM removal of #first-run-launcher wakes Smart Layers via MutationObserver', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { pinia, store } = mountWelcome(t);
  store.publish({ removed: false, shown: true, visible: true });
  await nextTick();
  await Promise.resolve();
  assert.equal(isCoreSmartLayersPaused({ doc: document }), true);

  const { manager, controller } = minimalControllerHarness(() =>
    isCoreSmartLayersPaused({ doc: document }),
  );
  const stopObservers = observeCoreSmartLayersPause({
    doc: document,
    pinia: null, // Force DOM MutationObservers alone (no Pinia subscription)
    onChange: () => controller.syncPause(),
  });
  t.after(() => {
    stopObservers();
    controller.destroy();
  });

  // Directly remove the element from the DOM outside Pinia.
  document.getElementById('first-run-launcher').remove();
  await nextTick();
  for (let i = 0; i < 10; i++) await Promise.resolve();

  t.mock.timers.tick(SETTLE_MS);
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(controller.getState().phase, 'active');
  assert.equal(manager.isEnabled('earthquakes'), true);
});

test('the AR view pauses Smart Layers while it is open', (t) => {
  t.after(() => document.body.classList.remove('ar-mode'));
  assert.equal(isCoreSmartLayersPaused({ doc: document }), false);
  document.body.classList.add('ar-mode');
  assert.equal(isCoreSmartLayersPaused({ doc: document }), true);
});

test('active Spotlight pauses Smart Layers and clearing Spotlight resumes evaluation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  applySpotlight({
    mode: 'isolate',
    layers: ['flights'],
    operator: 'Example',
  });
  t.after(() => clearSpotlight());

  assert.equal(isCoreSmartLayersPaused({ doc: document }), true);
  let changes = 0;
  const stop = observeCoreSmartLayersPause({
    doc: document,
    pinia: null,
    onChange: () => {
      changes += 1;
    },
  });
  t.after(stop);

  clearSpotlight();
  assert.equal(isCoreSmartLayersPaused({ doc: document }), false);
  assert.ok(changes >= 1);
});
