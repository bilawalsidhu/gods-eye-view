import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { useEntityCardStore } from './entityCard.js';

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

/** A store over layers given as `{id, name, records, stats, module?}`, all on. */
function setup(layers) {
  const rows = layers.map((layer) => ({
    enabled: true,
    ...layer,
    module: {
      name: layer.name,
      getAnalystRecords: () => layer.records,
      ...(layer.module || {}),
    },
  }));
  const dataManager = {
    layers: new Map(rows.map((row) => [row.id, row])),
    isEnabled: (id) => rows.some((row) => row.id === id && row.enabled),
    getAll: () => rows,
    subscribe: () => () => {},
  };
  const store = useEntityCardStore(createPinia());
  store.connect({ dataManager: () => dataManager });
  return store;
}

test('countInside names the layers still loading or unavailable instead of counting them as empty', () => {
  const now = Date.now();
  const inside = { id: 'v1', lat: 51.05, lon: 4.05 };
  const store = setup([
    {
      id: 'vessels',
      name: 'Vessels',
      records: [inside],
      stats: { count: 1, lastUpdate: now },
    },
    {
      id: 'quiet',
      name: 'Quiet',
      records: [],
      stats: { count: 0, lastUpdate: now },
    },
    {
      id: 'local-feed',
      name: 'Local feed',
      records: [],
      stats: { count: 0, loading: true },
    },
    {
      id: 'quakes',
      name: 'Earthquakes',
      records: [],
      stats: { count: 0, status: 503 },
    },
    // A layer that keeps no records (a raster) is neither counted nor waited for.
    {
      id: 'imagery',
      name: 'Imagery',
      records: [],
      stats: { count: 0 },
      module: { getAnalystRecords: undefined },
    },
  ]);
  const counted = store.countInside(SQUARE);
  assert.equal(counted.on, 5);
  assert.deepEqual(counted.rows, [
    { layerId: 'vessels', name: 'Vessels', count: 1 },
  ]);
  assert.deepEqual(counted.waiting, [
    { layerId: 'local-feed', name: 'Local feed', state: 'loading' },
    { layerId: 'quakes', name: 'Earthquakes', state: 'unavailable' },
  ]);
});

test('countInside marks a count whose layer holds only some of the items inside', () => {
  const now = Date.now();
  const inside = { id: 'v1', lat: 51.05, lon: 4.05 };
  const layer = (id, records, state) => ({
    id,
    name: id,
    records,
    stats: { count: 1, lastUpdate: now },
    module: {
      getAreaRecordsState: () => {
        if (state === 'throws') throw new Error('gone');
        return state;
      },
    },
  });
  const counted = setup([
    layer('a-whole', [inside], null),
    layer('b-part', [inside], 'partial'),
    layer('c-coming', [inside], 'loading'),
    layer('d-throws', [inside], 'throws'),
    layer('none', [], null),
    layer('none-part', [], 'partial'),
    layer('none-coming', [], 'loading'),
  ]).countInside(SQUARE);
  assert.deepEqual(
    counted.rows.map((row) => [row.layerId, row.count, row.partial === true]),
    [
      ['a-whole', 1, false],
      ['b-part', 1, true],
      ['c-coming', 1, true],
      ['d-throws', 1, false],
    ],
  );
  assert.deepEqual(
    counted.waiting.map((row) => [row.layerId, row.state]),
    [
      ['none-part', 'unavailable'],
      ['none-coming', 'loading'],
    ],
  );
});
