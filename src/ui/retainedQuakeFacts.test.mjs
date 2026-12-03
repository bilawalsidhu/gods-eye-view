import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';

async function retainedCard(t, layerId, record) {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 503 }),
  );
  document.body.replaceChildren();
  let present = true;
  let notify;
  const row = {
    id: layerId,
    name: layerId,
    enabled: true,
    module: {
      getAnalystRecords: () => (present ? [record] : []),
      getContextRecord: (id) => (present && record.id === id ? record : null),
    },
  };
  const manager = {
    layers: new Map([[layerId, row]]),
    isEnabled: () => true,
    getAll: () => [row],
    subscribe(listener) {
      notify = listener;
      return () => {};
    },
  };
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  const store = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  t.after(() => {
    store.connect(null);
    chrome.detach(owner);
    app.unmount();
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  store.connect({ dataManager: () => manager });
  store.publishInspectorRows([row]);
  store.select({ layerId, id: record.id }, { fly: false });
  await nextTick();
  assert.ok(document.querySelector('#entity-card .quake-summary__mag'));
  present = false;
  notify({ type: 'data' });
  store.pulseInspector();
  await nextTick();
  return document.querySelector('#entity-card');
}

test('retained quake card keeps magnitude and depth', async (t) => {
  const card = await retainedCard(t, 'earthquakes', {
    id: 'q1',
    title: 'Quake one',
    lat: 30.27,
    lon: -97.74,
    magnitude: 4.7,
    depthKm: 18,
    timeMs: Date.now() - 3_600_000,
  });
  assert.equal(card.querySelector('.quake-summary__mag')?.textContent, '4.7');
  assert.match(card.textContent, /18 km/);
});

test('retained fire card keeps its fire power', async (t) => {
  const card = await retainedCard(t, 'local-firms', {
    id: 'FIRE-00001',
    lat: 30.27,
    lon: -97.74,
    frp: 7.5,
    confidence: 0.9,
  });
  assert.match(
    card.querySelector('.fire-summary .quake-summary__mag')?.textContent ?? '',
    /7\.5\s*MW/,
  );
  assert.match(card.textContent, /90%/);
});
