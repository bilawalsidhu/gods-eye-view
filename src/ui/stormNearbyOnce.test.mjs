import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import SpotConditions from './views/panels/SpotConditions.vue';
import { useEntityCardStore } from './stores/entityCard.js';

const HERE = { lat: 30.27, lon: -97.74 };
const issuedAt = new Date(Date.now() - 3600_000).toISOString();
const snapshot = {
  schemaVersion: 1,
  source: 'NOAA NHC / CPHC',
  attribution: 'NOAA/NWS',
  coverage: 'Atlantic',
  fetchedAt: Date.now(),
  stale: false,
  unavailable: false,
  reason: null,
  storms: [
    {
      id: 'al052026',
      name: 'Testa',
      classification: 'TS',
      basin: 'AL',
      position: { longitude: -96.9, latitude: 29.4 },
      positionAt: issuedAt,
      issuedAt,
      advisoryNumber: '3',
      windKt: 45,
      pressureHpa: 1000,
      movement: { directionDegrees: null, speedKt: null },
      advisoryUrl: 'https://www.nhc.noaa.gov/text/MIATCMAT5.shtml',
      outlookUrl: 'https://www.nhc.noaa.gov/gtwo.php?basin=atlc&fdays=7',
      geometryStatus: 'pending',
      geometryAdvisoryNumber: null,
      forecastPoints: [],
      track: null,
      cone: null,
    },
  ],
};

function fixture(t, layers) {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url) === '/api/cyclones'
      ? Response.json(snapshot)
      : new Response(null, { status: 503 }),
  );
  document.body.replaceChildren();
  const pinia = createPinia();
  const manager = {
    layers: new Map(layers.map((layer) => [layer.id, layer])),
    isEnabled: (id) => layers.some((layer) => layer.id === id && layer.enabled),
    getAll: () => layers,
    subscribe: () => () => {},
  };
  const store = useEntityCardStore(pinia);
  store.connect({ dataManager: () => manager });
  const app = createApp({
    render: () =>
      h(SpotConditions, {
        ...HERE,
        excludeKey: 'flights:a1',
        ownLayer: 'flights',
      }),
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.clear();
  });
  return store;
}

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
};
test('one named storm in the radius lists once in Nearby', async (t) => {
  const cyclone = createCyclonesLayer({
    feed: { getSnapshot: async () => snapshot },
    createRendering: () => ({
      setSnapshot: async () => true,
      setSelection() {},
      clear() {},
      destroy() {},
    }),
  });
  cyclone.init(null);
  cyclone.enable();
  await cyclone.update();
  t.after(() => cyclone.destroy());
  const store = fixture(t, [
    {
      id: 'weather-cyclones',
      enabled: true,
      name: 'Storms',
      module: cyclone,
    },
    {
      id: 'flights',
      enabled: true,
      name: 'Flights',
      module: {
        getAnalystRecords: () => [{ id: 'a1', name: 'Origin', ...HERE }],
      },
    },
  ]);
  assert.ok(store.open({ layerId: 'flights', id: 'a1' }));
  await settle();
  const text = document.body.textContent.replace(/\s+/g, ' ');
  const head = /Cyclone advisories (\d+)/.exec(text);
  assert.ok(head, 'the storms group is listed');
  assert.equal(head[1], '1', `one advisory counted (got ${head[1]})`);
  const group = text.slice(head.index, text.indexOf('Live', head.index));
  assert.equal(
    (group.match(/Testa/g) || []).length,
    1,
    `one Testa row: ${group}`,
  );
});
