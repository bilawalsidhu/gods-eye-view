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

test('Google Places results are not kept for later Context rows after the live search', async () => {
  const f = fixture();
  await f.load({
    boxNext: { west: 1, east: 1.1, south: 2, north: 2.1 },
    mappedNext: { records: [site('osm:1', 1.05, 2.05)], wide: false },
    placesNext: [
      {
        id: 'P1',
        name: 'Fictional Base',
        latitude: 2.06,
        longitude: 1.06,
        types: [],
      },
    ],
    searchPlaces: true,
  });
  assert.ok(
    f.state.records.some((r) => r.id === 'google:P1'),
    'live search shows the place',
  );
  await f.load({
    boxNext: { west: 5, east: 5.1, south: 6, north: 6.1 },
    mappedNext: { records: [], wide: false },
  });
  const seen = f.methods.getSeenRecords().map((r) => r.id);
  assert.ok(
    !seen.includes('google:P1'),
    `Places result retained after search: ${seen}`,
  );
});

test('the remembered entry for a departed polygon does not keep its geometry', async () => {
  const f = fixture();
  const ring = Array.from({ length: 100 }, (_, i) => [
    1.05 + 0.01 * Math.cos(i),
    2.05 + 0.01 * Math.sin(i),
  ]);
  const footprint = { type: 'Polygon', coordinates: [ring] };
  await f.load({
    boxNext: { west: 1, east: 1.1, south: 2, north: 2.1 },
    mappedNext: {
      records: [site('osm:poly', 1.05, 2.05, { footprint, outline: ring })],
      wide: false,
    },
  });
  await f.load({
    boxNext: { west: 5, east: 5.1, south: 6, north: 6.1 },
    mappedNext: { records: [], wide: false },
  });
  const kept = f.state.seen.get('osm:poly');
  assert.ok(kept, 'remembered');
  assert.equal(
    kept.footprint ?? null,
    null,
    'remembered entry still holds the polygon footprint',
  );
});

test('a point superseded by a polygon (aliasIds) is not listed twice from memory', async () => {
  const f = fixture();
  const box = { west: 1, east: 1.1, south: 2, north: 2.1 };
  await f.load({
    boxNext: box,
    mappedNext: {
      records: [
        site('osm:point', 1.05, 2.05, {
          pointOnly: true,
          namedArea: true,
          areaM2: 1e6,
        }),
      ],
      wide: true,
    },
  });
  await f.load({
    boxNext: box,
    mappedNext: {
      records: [
        site('osm:poly', 1.051, 2.051, {
          aliasIds: ['osm:point'],
          footprint: {},
        }),
        site('osm:other', 1.09, 2.09),
      ],
      wide: false,
    },
  });
  const live = f.state.records.map((r) => r.id);
  assert.ok(
    !live.includes('osm:point'),
    `live handoff drops the point: ${live}`,
  );
  const rows = [
    { key: 'mapped-installations:osm:poly' },
    { key: 'mapped-installations:osm:other' },
  ];
  const extra = rememberedRows(
    f.methods,
    'mapped-installations',
    { lat: 2.05, lon: 1.05 },
    rows,
    5,
  ).map((r) => r.identity.id);
  assert.ok(
    !extra.includes('osm:point'),
    `superseded point listed again from memory: ${extra}`,
  );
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

test('a remembered site keeps its names by language and its name as mapped', async () => {
  const f = fixture();
  await f.load({
    boxNext: { west: 1, east: 1.1, south: 2, north: 2.1 },
    mappedNext: {
      records: [
        site('osm:balad', 1.05, 2.05, {
          name: 'Balad Air Base',
          originalName: 'قاعدة بلد الجوية',
          localNames: { en: 'Balad Air Base', ru: 'Авиабаза Балад' },
        }),
      ],
      wide: false,
    },
  });
  await f.load({
    boxNext: { west: 5, east: 5.1, south: 6, north: 6.1 },
    mappedNext: { records: [], wide: false },
  });
  const [seen] = f.methods.getSeenRecords();
  assert.equal(seen.originalName, 'قاعدة بلد الجوية');
  assert.deepEqual(seen.localNames, {
    en: 'Balad Air Base',
    ru: 'Авиабаза Балад',
  });
});
