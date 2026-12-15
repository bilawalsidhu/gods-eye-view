import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeometryQueue } from './geometryQueue.js';
import { GEO_LOAD_BATCH_DELAY_MS, VIEW_GEOMETRY_RETRY_MS } from './policy.js';

function setup(t, count) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  const records = Array.from({ length: count }, (_, id) => ({
    camera: { id, lat: 0, lon: id / 100 },
  }));
  const visits = [];
  const updates = [];
  const state = {
    _viewer: {},
    _enabled: true,
    _records: records,
    _viewRecords: records,
    _coverageVisibleIds: new Set(),
  };
  const parts = {
    selection: { getActiveRecord: () => state.active },
    model: { eyePose: () => ({ lat: 0, lon: 0, height: 1000 }) },
    geometry: {
      updateRecordGeometry: (record) => visits.push(record.camera.id),
    },
    ground: {
      currentSurfaceRegime: () => 'terrain-globe',
      needsGeometry: (record) => record.unresolved,
    },
    rendering: { refreshCoverageStyles() {} },
    cards: { refreshAmbientCards() {} },
    presentation: {
      notifyListeners() {
        updates.push([
          state._geoLoading,
          state._geoLoadDone,
          state._geoLoadTotal,
        ]);
      },
    },
  };
  const queue = createGeometryQueue({ state, parts });
  return { queue, state, records, visits, updates };
}

test('geometry batches promote pending cameras and preserve the remaining distance order', (t) => {
  const { queue, state, records, visits, updates } = setup(t, 16);
  state.active = records[15];
  queue.startGeometryLoadQueue();
  t.mock.timers.tick(0);
  assert.deepEqual(visits, [15, 0, 1, 2]);
  assert.equal(state._geoQueue.head, 4);

  // Two selections before the next tick. Refreshing can requeue a visited
  // record, but must leave pending records in place and enqueue each once.
  queue.prioritizeActiveCctvGeometryRecord(state._geoQueue, records[12]);
  state.active = records[14];
  queue.enqueueGeometryRefresh([records[12], records[0], records[0]]);
  t.mock.timers.tick(GEO_LOAD_BATCH_DELAY_MS);
  assert.deepEqual(visits.slice(4), [14, 12, 3, 4]);
  t.mock.timers.tick(GEO_LOAD_BATCH_DELAY_MS);
  t.mock.timers.tick(GEO_LOAD_BATCH_DELAY_MS);
  assert.deepEqual(updates, [[true, 16, 16]]);
  t.mock.timers.tick(GEO_LOAD_BATCH_DELAY_MS);
  assert.deepEqual(visits.slice(8), [5, 6, 7, 8, 9, 10, 11, 13, 0]);
  assert.deepEqual(updates.at(-1), [false, 16, 16]);
  assert.equal(state._geoQueue.length, 0);
  assert.equal(state._geoQueue.head, 0);
  assert.equal(state._geoQueueTimer, 0);
});

test('stopping a partial drain clears progress, pending work and retry timers', (t) => {
  const { queue, state, records, visits } = setup(t, 6);
  queue.startGeometryLoadQueue();
  t.mock.timers.tick(0);
  queue.stopGeometryLoadQueue();
  assert.equal(state._geoLoading, false);
  assert.equal(state._geoLoadDone, 0);
  assert.equal(state._geoLoadTotal, 0);
  assert.equal(state._geoQueue.length, 0);
  assert.equal(state._geoQueue.head, 0);

  records[5].unresolved = true;
  queue.enqueueViewGeometry();
  t.mock.timers.tick(0);
  assert.deepEqual(visits, [0, 1, 2, 3, 5]);
  assert.ok(state._viewGeometryRetryTimer);
  queue.stopGeometryLoadQueue();
  t.mock.timers.tick(VIEW_GEOMETRY_RETRY_MS);
  assert.deepEqual(visits, [0, 1, 2, 3, 5]);
  queue.enqueueViewGeometry();
  t.mock.timers.tick(0);
  assert.deepEqual(visits, [0, 1, 2, 3, 5, 5]);
  assert.equal(state._viewGeometryRetryTimer, 0);
});

test('only unresolved neighbors retry after the cooldown, once per record', (t) => {
  const { queue, state, records, visits } = setup(t, 3);
  state.active = records[0];
  records[0].unresolved = records[2].unresolved = true;
  queue.startGeometryLoadQueue();
  t.mock.timers.tick(0);
  t.mock.timers.tick(VIEW_GEOMETRY_RETRY_MS - 1);
  assert.deepEqual(visits, [0, 1, 2]);
  t.mock.timers.tick(1);
  assert.deepEqual(visits, [0, 1, 2, 2]);
  assert.equal(state._viewGeometryRetryTimer, 0);
});
