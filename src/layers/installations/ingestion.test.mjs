import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createControls } from './controls.js';
import { createIngestion } from './ingestion.js';
import { createInstallationSource } from './source.js';
import { decodeOpenFreeMapMilitaryTile } from '../../sources/openFreeMap.js';
import { baladSite } from '../../testSupport/baladInstallation.mjs';

// Taveuni, Fiji: Cesium reports a view across 180° with west > east. Each view
// is 0.4° wide and 0.2° tall; the last one does not cross 180°.
for (const [west, east, centre] of [
  [179.7, -179.9, 179.9],
  [179.9, -179.7, -179.9],
  [179.5, 179.9, 179.7],
])
  test(`a nearby search is centred on the view at ${centre}`, async () => {
    const box = { south: -17, west, north: -16.8, east };
    const searches = [];
    const state = {
      enabled: true,
      viewer: {},
      records: [],
    };
    const ingestion = createIngestion({
      state,
      source: {
        getMappedSites: async () => ({ records: [], wide: true }),
        searchNearby: async (query) => {
          searches.push(query);
          return { places: [] };
        },
      },
      services: {
        render: { governorRequestRender() {} },
        ground: { resolveGroundFloorCellsBounded: async () => {} },
      },
      parts: {
        viewport: {
          loadArea: () => ({ box, coverage: { kind: 'viewport' } }),
          clearUnavailableRetry() {},
          scheduleUnavailableRetry() {},
        },
        rendering: { renderRecords() {}, warmInstallationFloors() {} },
      },
    });
    await ingestion.loadInstallations({ searchPlaces: true });
    assert.equal(searches.length, 1);
    const { latitude, longitude, radiusM } = searches[0];
    assert.ok(Math.abs(latitude + 16.9) < 1e-9);
    assert.ok(Math.abs(longitude - centre) < 1e-9, `longitude ${longitude}`);
    // The width, not the height, sets the radius.
    assert.equal(radiusM, 22000);
  });

test('a withdrawn viewport request cannot send a later position or authorize a retry', async () => {
  const state = { enabled: true, viewer: {}, records: [] };
  const box = { west: 1, east: 1.1, south: 2, north: 2.1 };
  let first = true;
  let placeCalls = 0;
  const ingestion = createIngestion({
    state,
    source: {
      async getMappedSites() {
        if (first) {
          first = false;
          state.contextAnchor = { latitude: 3, longitude: 4 };
          state.abort.abort();
        }
        return { records: [], wide: true };
      },
      async searchNearby() {
        placeCalls++;
        return { places: [] };
      },
    },
    services: {
      render: { governorRequestRender() {} },
      ground: { resolveGroundFloorCellsBounded: async () => {} },
    },
    parts: {
      viewport: {
        loadArea: () => ({
          box,
          coverage: { kind: state.contextAnchor ? 'subject' : 'viewport' },
        }),
        clearUnavailableRetry() {},
        scheduleUnavailableRetry() {},
      },
      rendering: { renderRecords() {}, warmInstallationFloors() {} },
    },
  });
  const { methods } = createControls({
    state,
    parts: { ingestion },
    services: {},
    source: {},
  });
  await methods.searchNearby();
  await ingestion.loadInstallations();
  assert.equal(placeCalls, 0);
});

test('a Places result under any name of a mapped site at its spot is not added again', async () => {
  const site = baladSite({ lat: 33.94, lon: 44.36 });
  const box = { west: 44.2, east: 44.5, south: 33.8, north: 34.1 };
  const place = (id, name) => ({
    id,
    name,
    latitude: 33.9401,
    longitude: 44.3601,
    types: ['military_base'],
  });
  const state = { enabled: true, viewer: {}, records: [] };
  const ingestion = createIngestion({
    state,
    source: {
      getMappedSites: async () => ({ records: [site], wide: true }),
      searchNearby: async () => ({
        places: [
          place('a', 'BALAD AIR BASE'),
          place('b', 'قاعدة بلد الجوية'),
          place('c', 'Авиабаза Балад'),
          place('d', 'Balad Depot'),
        ],
      }),
    },
    services: {
      render: { governorRequestRender() {} },
      ground: { resolveGroundFloorCellsBounded: async () => {} },
    },
    parts: {
      viewport: {
        loadArea: () => ({ box, coverage: { kind: 'viewport' } }),
        clearUnavailableRetry() {},
        scheduleUnavailableRetry() {},
      },
      rendering: { renderRecords() {}, warmInstallationFloors() {} },
    },
  });
  await ingestion.loadInstallations({ searchPlaces: true });
  assert.deepEqual(
    state.records.map((record) => record.id),
    [site.id, 'google:d'],
  );
});

test(
  'transient Overpass 429 and 503 render tile sites immediately and ' +
    'preserve retry metadata on double failure',
  async () => {
    const box = { south: 30.3, west: -97.77, north: 30.32, east: -97.75 };
    const tile = decodeOpenFreeMapMilitaryTile(
      readFileSync(
        new URL(
          '../../data/fixtures/ofm-camp-mabry-12-935-1685.pbf',
          import.meta.url,
        ),
      ),
      12,
      935,
      1685,
    );
    const cases = [
      {
        status: 429,
        reason: 'rate_limited',
        retryAfterMs: 15000,
      },
      {
        status: 503,
        reason: 'timeout',
        retryAfterMs: 20000,
      },
    ];
    for (const { status, reason, retryAfterMs } of cases) {
      let failTiles = false;
      const scheduled = [];
      const state = { enabled: true, viewer: {}, records: [] };
      const source = createInstallationSource({
        fetchImpl: async () =>
          Response.json({ reason, retryAfterMs }, { status }),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            if (failTiles) throw new Error('tile server down');
            return { tiles: [tile], partial: false };
          },
        },
      });
      const ingestion = createIngestion({
        state,
        source,
        services: {
          render: { governorRequestRender() {} },
          ground: { resolveGroundFloorCellsBounded: async () => {} },
        },
        parts: {
          viewport: {
            loadArea: () => ({ box, coverage: { kind: 'viewport' } }),
            clearUnavailableRetry() {},
            scheduleUnavailableRetry(ms) {
              scheduled.push(ms);
            },
          },
          rendering: { renderRecords() {}, warmInstallationFloors() {} },
        },
      });

      await ingestion.loadInstallations();
      assert.equal(state.status, 'ready');
      assert.equal(state.error, null);
      assert.equal(state.failureReason, null);
      assert.ok(state.records.length > 0);
      assert.deepEqual(scheduled, []);

      failTiles = true;
      await ingestion.loadInstallations();
      assert.equal(state.status, 'unavailable');
      assert.equal(state.failureReason, reason);
      assert.deepEqual(scheduled, [retryAfterMs]);
    }
  },
);
