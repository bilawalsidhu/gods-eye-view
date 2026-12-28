import '../../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useEntityCardStore } from './entityCard.js';
import AreaInside from '../views/panels/AreaInside.vue';

const SQUARE = {
  type: 'Polygon',
  coordinates: [
    [
      [4, 51],
      [4.1, 51],
      [4.1, 51.1],
      [4, 51.1],
      [4, 51],
    ],
  ],
};
const settle = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};

function managerOf(rows) {
  return {
    layers: new Map(rows.map((row) => [row.id, row])),
    isEnabled: (id) => rows.some((row) => row.id === id && row.enabled),
    getAll: () => rows,
    subscribe: () => () => {},
  };
}

function mount(t, manager) {
  const pinia = createPinia();
  const store = useEntityCardStore(pinia);
  store.connect({
    dataManager: () => manager,
    isOpen: () => true,
    openPanel() {},
    flyTo() {},
  });
  document.body.replaceChildren();
  const app = createApp({ render: () => h(AreaInside, { geometry: SQUARE }) });
  app
    .use(pinia)
    .mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.clear();
    store.connect(null);
  });
  return store;
}

const item = (pattern) =>
  [...document.querySelectorAll('[data-area-inside-item]')].find((element) =>
    pattern.test(element.textContent),
  );

test('a camera opened from an area becomes the active camera, as a list row makes it', async (t) => {
  const activated = [];
  const cameras = [
    { id: 'camA', name: 'Cam A', lat: 51.02, lon: 4.02 },
    { id: 'camB', name: 'Cam B', lat: 51.05, lon: 4.05 },
  ];
  const store = mount(
    t,
    managerOf([
      {
        id: 'cctv',
        name: 'Cameras',
        enabled: true,
        stats: { count: 2, lastUpdate: 1 },
        module: {
          name: 'Cameras',
          getAnalystRecords: () => cameras,
          findByQuery: (id) => cameras.find((camera) => camera.id === id),
          selectCamera: (id) => activated.push(id) > 0,
        },
      },
    ]),
  );
  await settle();
  document.querySelector('[data-area-inside-open]').click();
  await settle();
  item(/Cam B/).click();
  await settle();
  assert.equal(store.card?.identity?.id, 'camB');
  assert.deepEqual(activated, ['camB']);
});

test("a layer's own openAreaRecord opens its item, at the pin inside", async (t) => {
  const opened = [];
  const report = {
    id: 'news-report:r1',
    title: 'Port reopens',
    reportId: 'r1',
    lat: 40,
    lon: 10,
    positions: [
      { lat: 40, lon: 10 },
      { lat: 51.05, lon: 4.05 },
    ],
  };
  const store = mount(
    t,
    managerOf([
      {
        id: 'news',
        name: 'News',
        enabled: true,
        stats: { count: 1, lastUpdate: 1 },
        module: {
          name: 'News',
          getAreaRecords: () => [report],
          openAreaRecord: (record, pin) =>
            opened.push([record.reportId, pin]) > 0,
        },
      },
    ]),
  );
  await settle();
  document.querySelector('[data-area-inside-open]').click();
  await settle();
  item(/Port reopens/).click();
  await settle();
  assert.deepEqual(opened, [['r1', 1]]);
  assert.equal(store.card, null, 'no record card of its own');
});

test('a layer that only gives area records shows as loading or unavailable, not empty', () => {
  const store = useEntityCardStore(createPinia());
  const rows = [
    {
      id: 'news',
      name: 'News',
      enabled: true,
      stats: { count: 0, loading: true },
      module: { name: 'News', getAreaRecords: () => [] },
    },
    {
      id: 'news2',
      name: 'News 2',
      enabled: true,
      stats: { count: 0, status: 'unavailable', sourceUnavailable: true },
      module: { name: 'News 2', getAreaRecords: () => [] },
    },
    {
      id: 'done',
      name: 'Done',
      enabled: true,
      stats: { count: 0, lastUpdate: Date.now() },
      module: { name: 'Done', getAreaRecords: () => [] },
    },
  ];
  store.connect({ dataManager: () => managerOf(rows) });
  try {
    assert.deepEqual(
      store.countInside(SQUARE).waiting.map((row) => [row.layerId, row.state]),
      [
        ['news', 'loading'],
        ['news2', 'unavailable'],
      ],
    );
  } finally {
    store.connect(null);
  }
});
