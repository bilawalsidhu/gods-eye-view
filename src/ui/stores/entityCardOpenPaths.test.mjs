import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { rememberedRows, useEntityCardStore } from './entityCard.js';

function setup(t, layerId, module, shell = {}) {
  const store = useEntityCardStore(createPinia());
  store.connect({
    dataManager: () => ({
      layers: new Map([[layerId, { module }]]),
      isEnabled: () => true,
      getAll: () => [],
    }),
    ...shell,
  });
  t.after(() => {
    store.clear();
    store.connect(null);
  });
  return store;
}

test('a Street Level city row flies to the city while a photo is docked', (t) => {
  const flown = [];
  const docked = [];
  const store = setup(
    t,
    'street-level',
    {
      isCity: (id) => id === 'city:paris',
      flyToCity: (id) => (flown.push(id), true),
    },
    { replaceDockedPhoto: ({ id }) => (docked.push(id), true) },
  );
  store.open({ layerId: 'street-level', id: 'city:paris' }, { fromCard: true });
  assert.deepEqual(flown, ['city:paris']);
  assert.deepEqual(docked, []);
  store.open({ layerId: 'street-level', id: 'mapillary:1' });
  assert.deepEqual(docked, ['mapillary:1']);
});

test("closing a mapped camera's card cancels its pending map pick", (t) => {
  const cancelled = [];
  const store = setup(t, 'alpr-cameras', {
    getAnalystRecords: () => [
      { id: 'alpr:43', name: 'Camera', lat: 30.28, lon: -97.74 },
    ],
    selectById: () => false,
    cancelPendingSelect: (id) => cancelled.push(id),
  });
  store.select({ layerId: 'alpr-cameras', id: 'alpr:43' }, { explicit: true });
  store.clear();
  assert.deepEqual(cancelled, ['alpr:43']);
});

test('a remembered fire opens its current detection with its fire power on the first read', (t) => {
  const id = 'local-firms';
  const key = 'firms:1.0000:2.0000:1:N';
  const point = { id: 'FIRE-00001', key, lat: 1, lon: 2 };
  const module = {
    getSeenRecords: () => [point],
    getContextRecord: (id) =>
      id === key ? { ...point, id: 'FIRE-00002', frp: 28 } : undefined,
  };
  const store = setup(t, id, module);
  const [row] = rememberedRows(module, id, point, [], 1);
  assert.ok(store.open(row.identity));
  assert.equal(store.card.identity.id, key);
  assert.equal(
    store.card.facts.find(({ field }) => field === 'frp')?.value,
    '28 MW',
  );
});

test('Back to a last-known aircraft cancels the camera card’s pending marker selection', (t) => {
  const store = useEntityCardStore(createPinia());
  const cancelled = [];
  let flights = [{ id: 'abc123', callsign: 'ABC123', lat: 30, lon: -97 }];
  const manager = {
    layers: new Map([
      ['flights', { module: { getAnalystRecords: () => flights } }],
      [
        'alpr-cameras',
        {
          module: {
            getAnalystRecords: () => [
              { id: 'alpr:43', lat: 30.28, lon: -97.74 },
            ],
            selectById: () => false,
            cancelPendingSelect: (id) => cancelled.push(id),
          },
        },
      ],
    ]),
    isEnabled: () => true,
    getAll: () => [],
  };
  store.connect({ dataManager: () => manager });
  t.after(() => {
    store.clear();
    store.connect(null);
  });
  assert.ok(store.select({ layerId: 'flights', id: 'abc123' }));
  assert.ok(
    store.open({ layerId: 'alpr-cameras', id: 'alpr:43' }, { fromCard: true }),
  );
  flights = [];
  assert.ok(store.back());
  assert.equal(store.card.key, 'flights:abc123');
  assert.equal(store.lost, true);
  assert.deepEqual(cancelled, ['alpr:43']);
});
