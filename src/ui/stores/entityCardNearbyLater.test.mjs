// Nearby for a layer whose records come later, off the main thread
// (getNearbyRecords): loading until they arrive, then the panel reads them
// again on its own; an uncached read takes the synchronous records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { computed } from 'vue';
import { useEntityCardStore } from './entityCard.js';

const record = (noradId, lat, lon) => ({
  id: `SAT-${noradId}`,
  noradId: String(noradId),
  lat,
  lon,
  altitudeM: 500_000,
  speedMps: 7600,
  satelliteClass: 'stations',
});

function harness() {
  let answer = null;
  let revision = 0;
  let synchronousReads = 0;
  const module = {
    getAnalystRecords() {
      synchronousReads++;
      return [record(1, 0, 0)];
    },
    getNearbyRecords: () => answer ?? { pending: true },
    getStats: () => ({ count: 2, lastUpdate: 1, nearbyRevision: revision }),
  };
  const row = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    module,
    get stats() {
      return module.getStats();
    },
  };
  let activity = null;
  const manager = {
    layers: new Map([['satellites', row]]),
    isEnabled: () => true,
    getAll: () => [row],
    subscribe() {},
    subscribeActivity(callback) {
      activity = callback;
    },
  };
  const store = useEntityCardStore(createPinia());
  store.connect({ dataManager: () => manager });
  return {
    store,
    answer(records) {
      // What the satellites' positions client does when the worker answers.
      // Its light points here are the records themselves.
      answer = {
        source: { recordForPoint: (point) => point },
        points: records,
        atMs: 1,
      };
      revision++;
      activity({ type: 'panel', layerId: 'satellites' });
    },
    notify: () => activity({ type: 'panel', layerId: 'satellites' }),
    synchronousReads: () => synchronousReads,
  };
}

test('Nearby shows loading until the worker answers, then reads again by itself', () => {
  const { store, answer, notify, synchronousReads } = harness();
  let reads = 0;
  // As the panel reads its groups: again whenever layerRevision moves.
  const panel = computed(() => {
    void store.layerRevision;
    reads++;
    return store.nearbyLayers(0, 0, {
      onlyLayers: ['satellites'],
      radiusKm: 500,
    })[0];
  });
  assert.equal(panel.value.loading, true);
  assert.equal(panel.value.count, null);
  answer([record(1, 0, 0), record(2, 1, 0), record(3, 40, 40)]);
  const after = panel.value;
  assert.equal(reads, 2, 'the answer alone made the panel read again');
  assert.equal(after.loading, undefined);
  assert.equal(after.count, 2);
  assert.deepEqual(
    after.items.map((item) => item.identity.id),
    ['1', '2'],
  );
  assert.equal(synchronousReads(), 0, 'no records read on the main thread');
  // A panel notice without a new answer reads nothing again.
  notify();
  assert.equal(panel.value, after);
  assert.equal(reads, 2);
});

test("an uncached read (the assistant's export) reads the records synchronously", () => {
  const { store, synchronousReads } = harness();
  const [list] = store.nearbyLayers(0, 0, {
    onlyLayers: ['satellites'],
    radiusKm: 500,
    cache: false,
  });
  assert.equal(list.count, 1);
  assert.equal(synchronousReads(), 1);
});
