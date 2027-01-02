import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import LayerCard from './views/panels/LayerCard.vue';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { readPanelContext } from './panelContext.js';
import { clearCardShown, setCardShown } from './cardsShown.js';

const rows = Array.from({ length: 8 }, (_, i) => ({
  key: `ships:${i + 1}`,
  title: `Ship ${i + 1}`,
  distanceKm: i + 1,
  identity: { layerId: 'ships', id: String(i + 1), record: {} },
}));

const cards = {
  card: null,
  view: { center: { lat: 10, lon: 20 } },
  panelSurface: 'view',
  liveLayers: () => [],
  allLayers: () => [
    { id: 'ships', name: 'Ships', enabled: true, stats: { count: 8 } },
  ],
  valueAt: () => undefined,
  layerModule: () => ({ getAnalystRecords: () => [] }),
  sourceOf: () => null,
  readWeather: async () => null,
  nearbyLayers: () => [],
  inspectorRows: [],
  readViewContextShown: () => true,
  inView: () => [],
  inspectorGroups: () => [
    {
      layerId: 'ships',
      layerName: 'Ships',
      scope: 'view',
      count: 8,
      items: rows,
      beyond: [],
    },
  ],
  viewWeather: null,
};

async function shipsExport() {
  const panel = await readPanelContext(cards, {
    hazards: async () => ({ rows: [], failed: [] }),
    waitMs: 50,
    radiusKm: 250,
    lastLoaded: { recent: () => null },
    query: '',
  });
  return panel.view.layers.find((layer) => layer.layerId === 'ships');
}

const titles = (items) => items.map(({ title }) => title);

test('the Inspect export says which layer card is folded and which page it shows', async (t) => {
  resetListCardMemory();
  t.after(resetListCardMemory);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(LayerCard, {
    memoryId: 'layer:ships',
    layerId: 'ships',
    name: 'Ships',
    rows,
    collapsed: true,
  }).use(createPinia());
  app.mount(host);
  let mounted = true;
  t.after(() => {
    if (mounted) app.unmount();
    host.remove();
  });
  const nearest = ['Ship 1', 'Ship 2', 'Ship 3', 'Ship 4', 'Ship 5'];

  const folded = await shipsExport();
  assert.equal(folded.folded, true);
  assert.equal(folded.page, undefined);
  assert.deepEqual(titles(folded.items), nearest);

  host.querySelector('.layer-card__toggle').click();
  await nextTick();
  host.querySelector('[data-list-next]').click();
  await nextTick();
  const second = await shipsExport();
  assert.equal(second.folded, undefined);
  assert.deepEqual(titles(second.items), nearest);
  assert.equal(second.page.number, 2);
  assert.equal(second.page.of, 2);
  assert.deepEqual(titles(second.page.items), ['Ship 6', 'Ship 7', 'Ship 8']);

  app.unmount();
  mounted = false;
  const gone = await shipsExport();
  assert.equal(gone.folded, undefined);
  assert.equal(gone.page, undefined);
});

test('a card page past the range exports its rows under the divider they sit under', async (t) => {
  resetListCardMemory();
  t.after(resetListCardMemory);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(LayerCard, {
    memoryId: 'layer:ships',
    layerId: 'ships',
    name: 'Ships',
    rows: rows.slice(0, 3),
    beyond: rows.slice(3),
    divider: 'Beyond the view',
  }).use(createPinia());
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  host.querySelector('[data-list-next]').click();
  await nextTick();
  const { page } = await shipsExport();
  assert.equal(page.number, 2);
  assert.equal(page.of, 2);
  assert.deepEqual(page.items, []);
  assert.deepEqual(titles(page.beyond), ['Ship 6', 'Ship 7', 'Ship 8']);

  // A page that holds rows the layer's filter leaves out lists them too.
  const owner = {};
  t.after(() => clearCardShown('layer:ships', owner));
  setCardShown('layer:ships', owner, {
    folded: false,
    page: 1,
    pages: 2,
    rows: [],
    overhead: [],
    beyond: [],
    filteredOut: [{ id: 'FIRE-1', key: 'firms:1', frp: 3.5, distanceKm: 6.2 }],
  });
  const filtered = await shipsExport();
  assert.deepEqual(filtered.page.filteredOut, [
    { id: 'FIRE-1', key: 'firms:1', frpMw: 3.5, distanceKm: 6.2 },
  ]);
  assert.equal(filtered.page.beyond, undefined);
});
