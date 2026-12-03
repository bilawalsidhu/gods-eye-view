import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import FilteredOut from './views/panels/FilteredOut.vue';
import { useEntityCardStore } from './stores/entityCard.js';

// Detections X and Y keep stable keys; FIRE-<index> is regenerated per FIRMS fetch.
test('the saved focus key of an outside-the-filter row follows the detection, not its snapshot index', async (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  let rows = [
    { id: 'FIRE-00001', key: 'firms:X', frp: 1, lat: 0, lon: 0, distanceKm: 1 },
    { id: 'FIRE-00002', key: 'firms:Y', frp: 1, lat: 0, lon: 0, distanceKm: 2 },
  ];
  const module = {
    getRowControls: () => ({
      slider: { min: 0, value: 10, valueText: '≥ 10 MW' },
    }),
    getFilteredOutCount: () => rows.length,
    getFilteredOutNearest: () => ({ rows, total: rows.length }),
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
  store.open = (identity) => (opened.push(identity.id), true);
  const saved = [];
  const app = createApp({
    render: () =>
      h(FilteredOut, {
        layerId: 'local-firms',
        lat: 0,
        lon: 0,
        from: 0,
        to: 5,
        onKeyboardSelection: (k) => saved.push(k),
      }),
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  const x = document.querySelector('[data-filtered-row="FIRE-00001"]');
  x.focus();
  x.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.deepEqual(opened, ['firms:X']);
  // The 10-minute refresh renumbers: Y inherits X's old index.
  rows = [
    { id: 'FIRE-00001', key: 'firms:Y', frp: 1, lat: 0, lon: 0, distanceKm: 2 },
    { id: 'FIRE-00007', key: 'firms:X', frp: 1, lat: 0, lon: 0, distanceKm: 1 },
  ];
  store.layerRevision++;
  await nextTick();
  // ContextView restores focus to the [data-row-key] equal to the saved key, and Enter activates it.
  const target = [...document.querySelectorAll('[data-row-key]')].find(
    (el) => el.dataset.rowKey === saved[0],
  );
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.equal(
    opened.at(-1),
    'firms:X',
    `restored focus reopened ${opened.at(-1)}`,
  );
});
