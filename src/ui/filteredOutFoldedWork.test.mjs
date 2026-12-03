import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick, ref } from 'vue';
import LayerCard from './views/panels/LayerCard.vue';
import FilteredOut from './views/panels/FilteredOut.vue';
import { useEntityCardStore } from './stores/entityCard.js';

function setup(t, { listed, rowsFor }) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const calls = [];
  const module = {
    getRowControls: () => ({
      slider: { min: 0, value: 10, valueText: '≥ 10 MW' },
    }),
    getFilteredOutCount: () => 9,
    getFilteredOutNearest: (lat, lon) => (
      calls.push([lat, lon]),
      { rows: rowsFor(lat, lon), total: 9 }
    ),
    revealFire: () => true,
  };
  const store = useEntityCardStore(pinia);
  store.connect({
    dataManager: () => ({
      layers: new Map([['local-firms', { module }]]),
      isEnabled: () => true,
      getAll: () => [],
      subscribe: () => () => {},
    }),
  });
  const opened = [];
  store.open = (identity) => (opened.push(identity), true);
  const lat = ref(0);
  const app = createApp({
    render: () =>
      h(
        LayerCard,
        {
          memoryId: t.name,
          layerId: 'local-firms',
          name: 'Fires',
          rows: listed,
          collapsed: true,
        },
        {
          after: (page) =>
            h(FilteredOut, {
              ...page,
              layerId: 'local-firms',
              lat: lat.value,
              lon: 0,
            }),
        },
      ),
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { calls, lat, store, opened };
}
const mk = (n) =>
  Array.from({ length: n }, (_, at) => ({
    id: `FIRE-0000${at}`,
    frp: 1,
    key: `firms:${at}`,
    lat: 0,
    lon: 0,
    distanceKm: at + 1,
  }));

test('a folded card skips ranking excluded fires when the centre changes', async (t) => {
  const { calls, lat } = setup(t, {
    listed: [
      { key: 'a', title: 'a', identity: { layerId: 'local-firms', id: 'a' } },
    ],
    rowsFor: () => mk(7),
  });
  await nextTick();
  assert.equal(
    document.querySelector('.layer-card__toggle').getAttribute('aria-expanded'),
    'false',
  );
  calls.length = 0;
  for (const v of [1, 2, 3]) {
    lat.value = v;
    await nextTick();
  }

  assert.equal(calls.length, 0, 'folded card should not rank excluded fires');
});
