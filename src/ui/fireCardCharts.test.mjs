// src/ui/fireCardCharts.test.mjs — an Active Fire card keeps its hourly
// charts under the fire summary, without repeating the summary's fire power.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';

function fireRecords(secondPower) {
  const now = Date.now();
  return [
    {
      id: 'FIRE-1',
      lat: 30.27,
      lon: -97.74,
      frp: 7.5,
      confidence: 0.9,
      acqTime: now - 30 * 60_000,
    },
    {
      id: 'FIRE-2',
      lat: 30.28,
      lon: -97.75,
      frp: secondPower,
      confidence: 0.8,
      acqTime: now - 3 * 3_600_000,
    },
  ];
}

async function openFireCard(t, records, id) {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 503 }),
  );
  document.body.replaceChildren();
  const row = {
    id: 'local-firms',
    name: 'local-firms',
    enabled: true,
    module: {
      getAnalystRecords: () => records,
      getContextRecord: (id) =>
        records.find((record) => record.id === id) ?? null,
    },
  };
  const manager = {
    layers: new Map([['local-firms', row]]),
    isEnabled: () => true,
    getAll: () => [row],
    subscribe: () => () => {},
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
  store.select({ layerId: 'local-firms', id }, { fly: false });
  await nextTick();

  return document.querySelector('#entity-card');
}

test('an Active Fire card shows its hourly charts under the summary', async (t) => {
  const card = await openFireCard(t, fireRecords(12), 'FIRE-2');
  const summary = card.querySelector('.fire-summary');
  const charts = card.querySelector('.item-charts');
  assert.ok(summary, 'fire summary shown');
  assert.ok(
    charts?.querySelector('.item-charts__chart'),
    'hourly charts shown',
  );
  assert.ok(
    summary.compareDocumentPosition(charts) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  // This fire is the strongest nearby: its power leads the summary only.
  assert.doesNotMatch(charts.textContent, /MW/);
});

test('an Active Fire card does not repeat its own sub-10 MW power in the chart', async (t) => {
  const card = await openFireCard(t, fireRecords(5), 'FIRE-1');
  assert.doesNotMatch(card.querySelector('.item-charts').textContent, /MW/);
});

test("a stronger nearby fire shows its power with the summary's rounding", async (t) => {
  const card = await openFireCard(t, fireRecords(5), 'FIRE-2');
  assert.equal(
    card.querySelector('.item-charts__row:last-child strong').textContent,
    '7.5 MW',
  );
});
