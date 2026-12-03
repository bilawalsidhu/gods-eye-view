// The remembered-installations map (layerState.seen) and getSeenRecords.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createControls } from './controls.js';
import { createIngestion } from './ingestion.js';
import { rememberedRows } from '../../ui/stores/entityCard.js';

function fixture() {
  const state = { enabled: true, viewer: {}, records: [] };
  let box = { west: 1, east: 1.1, south: 2, north: 2.1 };
  let mapped = { records: [], wide: false };
  let places = [];
  const ingestion = createIngestion({
    state,
    source: {
      getMappedSites: async () => mapped,
      searchNearby: async () => ({ places }),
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
  const { methods } = createControls({
    state,
    services: {},
    parts: {},
    source: {},
  });
  return {
    state,
    methods,
    async load({ boxNext, mappedNext, placesNext = [], searchPlaces = false }) {
      box = boxNext;
      mapped = mappedNext;
      places = placesNext;
      await ingestion.loadInstallations({ searchPlaces });
    },
  };
}

const site = (id, lon, lat, extra = {}) => ({
  id,
  name: `Site ${id}`,
  kind: 'installation',
  class: 'military_land',
  latitude: lat,
  longitude: lon,
  sources: [],
  ...extra,
});

test('installation_seen_alias: one OSM way named in a wide view and loaded by Overpass is remembered once', async () => {
  const f = fixture();
  const box = { west: 1, east: 1.1, south: 2, north: 2.1 };
  // Wide view: the named-site pack spells the way osm:military:w123.
  await f.load({
    boxNext: box,
    mappedNext: {
      records: [
        site('osm:military:w123', 1.05, 2.05, {
          name: 'Camp Example',
          pointOnly: true,
          namedArea: true,
          areaM2: 1e6,
          sources: [{ name: 'OpenStreetMap', id: 'w123' }],
        }),
      ],
      wide: true,
    },
  });
  // Detailed view: Overpass spells the same way osm:way:123, no aliasIds.
  await f.load({
    boxNext: box,
    mappedNext: {
      records: [
        site('osm:way:123', 1.0501, 2.0501, {
          name: 'Camp Example',
          osmType: 'way',
          sources: [{ name: 'OpenStreetMap', id: 'way/123' }],
        }),
      ],
      wide: false,
    },
  });
  await f.load({
    boxNext: { west: 1.3, east: 1.4, south: 2.3, north: 2.4 },
    mappedNext: { records: [], wide: false },
  });
  const rows = rememberedRows(
    { getSeenRecords: () => f.methods.getSeenRecords() },
    'military-installations',
    { lat: 2.35, lon: 1.35 },
    [],
    5,
  );
  assert.deepEqual(
    rows.map((r) => r.identity.id),
    ['osm:way:123'],
    `one way listed under two ids: ${rows.map((r) => r.identity.id)}`,
  );
});
