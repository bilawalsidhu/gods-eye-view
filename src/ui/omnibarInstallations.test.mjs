// src/ui/omnibarInstallations.test.mjs — OmniBar search, ranking, layer
// enablement, and selection for Mapped Installations (HAL-1739).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findMilitaryNames,
  foldInstallationName,
  isDistinctInstallationName,
  loadMilitaryNames,
  searchMilitaryNames,
} from '../data/militaryNames.js';
import { createControls } from '../layers/installations/controls.js';
import { findMatch, loadedId, lookupMatches } from './entityLookup.js';
import { createOmnibar } from './omnibarRows.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: false },
  {
    id: 'military-installations',
    name: 'Mapped Installations',
    enabled: false,
  },
];

const layers = (on = []) =>
  LAYERS.map((layer) => ({ ...layer, enabled: on.includes(layer.id) }));

test('bundled installation search finds named installations and leaves normal places untouched', async () => {
  const names = await loadMilitaryNames();

  for (const [query, expectedName] of [
    ['Fort Campbell', 'Fort Campbell'],
    ['fort campbell', 'Fort Campbell'],
    ['Ft. Campbell', 'Fort Campbell'],
    ['Fort Bragg', 'Fort Bragg'],
    ['Ramstein Air Base', 'Ramstein Air Base'],
    ['Area 51', 'Area 51'],
    ['The Pentagon', 'The Pentagon'],
    ['Pentagon', 'The Pentagon'],
    ['Camp Pendleton', 'Marine Corps Base Camp Pendleton'],
  ]) {
    const [top] = searchMilitaryNames(names, query);
    assert.ok(top, `expected hit for "${query}"`);
    assert.equal(top.name, expectedName, `query "${query}"`);
    assert.equal(top.exact, true, `exact match for "${query}"`);
    assert.equal(top.distinct, true, `distinct match for "${query}"`);
  }

  // Partial / prefix queries surface matching installations as non-exact suggestions.
  const [partialCampbell] = searchMilitaryNames(names, 'Fort Camp');
  assert.equal(partialCampbell?.name, 'Fort Campbell');
  assert.equal(partialCampbell?.exact, false);

  const [partialRamstein] = searchMilitaryNames(names, 'Ramstein');
  assert.equal(partialRamstein?.name, 'Ramstein Air Base');
  assert.equal(partialRamstein?.exact, false);

  // Normal cities, lakes, and bare generic terms produce zero false positives.
  for (const normalPlace of [
    'Austin',
    'Austin, TX',
    'Lake Tahoe',
    'Fort Worth',
    'Paris',
    'Tokyo',
    'Base',
    'Camp',
    'Fort',
    'Naval',
    'Military',
  ]) {
    assert.deepEqual(
      searchMilitaryNames(names, normalPlace),
      [],
      `no installation hit for "${normalPlace}"`,
    );
  }

  // City-name collisions in the pack (e.g. "Buenos Aires", "Gibraltar") are marked non-distinct.
  const [buenosAires] = await findMilitaryNames('Buenos Aires');
  assert.ok(buenosAires);
  assert.equal(buenosAires.distinct, false);
  assert.equal(isDistinctInstallationName('Buenos Aires'), false);
  assert.equal(isDistinctInstallationName('Fort Campbell'), true);
  assert.equal(foldInstallationName('Ft. Campbell'), 'fort campbell');
});

test('OmniBar leads with loaded Mapped Installation entity when layer is ON', () => {
  const omnibar = createOmnibar({
    layers: layers(['military-installations']),
  });
  const loadedFortCampbell = {
    key: 'military-installations:osm:relation:130448',
    layerId: 'military-installations',
    layerName: 'Mapped Installations',
    icon: 'factory',
    title: 'Fort Campbell',
    identity: {
      layerId: 'military-installations',
      id: 'osm:relation:130448',
      label: 'Fort Campbell',
      lat: 36.63134,
      lon: -87.61569,
    },
  };
  const photonPlace = {
    name: 'Fort Campbell',
    detail: 'Kentucky, United States',
    latitude: 36.65,
    longitude: -87.47,
    types: ['locality'],
  };
  const catalogHit = lookupMatches([
    {
      kind: 'installation',
      id: 'osm:military:r130448',
      name: 'Fort Campbell',
      lat: 36.63134,
      lon: -87.61569,
      bbox: [-87.85, 36.53, -87.41, 36.73],
      distinct: true,
    },
  ]);

  const { rows, defaultIndex } = omnibar.rows('Fort Campbell', {
    places: [photonPlace],
    entities: () => [loadedFortCampbell],
    found: catalogHit,
  });

  assert.equal(defaultIndex, 0);
  assert.equal(rows[0].kind, 'entity');
  assert.equal(rows[0].identity.layerId, 'military-installations');
  assert.equal(rows[0].identity.id, 'osm:relation:130448');
  // Bundled osm:military:r130448 deduplicates against loaded Overpass osm:relation:130448.
  assert.equal(
    rows.filter((row) => row.kind === 'found').length,
    0,
    'loaded installation deduplicates catalog hit',
  );
});

test('OmniBar leads with Mapped Installation lookup when layer is OFF and preserves normal places', () => {
  const omnibar = createOmnibar({ layers: layers([]) });
  const catalogHit = lookupMatches([
    {
      kind: 'installation',
      id: 'osm:military:r130448',
      name: 'Fort Campbell',
      lat: 36.63134,
      lon: -87.61569,
      bbox: [-87.85, 36.53, -87.41, 36.73],
      distinct: true,
    },
  ]);
  const photonFortCampbell = {
    name: 'Fort Campbell',
    detail: 'Kentucky, United States',
    latitude: 36.65,
    longitude: -87.47,
    types: ['locality'],
  };

  const offResult = omnibar.rows('Fort Campbell', {
    places: [photonFortCampbell],
    found: catalogHit,
  });
  assert.equal(offResult.defaultIndex, 0);
  assert.equal(offResult.rows[0].kind, 'found');
  assert.equal(offResult.rows[0].match.layerId, 'military-installations');
  assert.equal(offResult.rows[0].match.id, 'osm:military:r130448');

  // Non-distinct city collision never steals Enter from the city place row.
  const collisionHit = lookupMatches([
    {
      kind: 'installation',
      id: 'osm:military:w999',
      name: 'Buenos Aires',
      lat: -34.6,
      lon: -58.4,
      distinct: false,
    },
  ]);
  const cityResult = omnibar.rows('Buenos Aires', {
    places: [
      {
        name: 'Buenos Aires',
        detail: 'Argentina',
        latitude: -34.6037,
        longitude: -58.3816,
        types: ['city'],
      },
    ],
    found: collisionHit,
  });
  assert.equal(cityResult.defaultIndex, 0);
  assert.equal(cityResult.rows[0].kind, 'place');
  assert.equal(cityResult.rows[1].kind, 'found');

  // Partial match ("Fort Camp") offers Fort Campbell below the place row without stealing Enter.
  const partialResult = omnibar.rows('Fort Camp', {
    places: [photonFortCampbell],
    found: catalogHit,
  });
  assert.equal(partialResult.defaultIndex, 0);
  assert.equal(partialResult.rows[0].kind, 'place');
  assert.equal(partialResult.rows[1].kind, 'found');
  assert.equal(partialResult.rows[1].match.name, 'Fort Campbell');

  // Normal places ("Austin", "Lake Tahoe") follow the normal geocoder path.
  for (const placeName of ['Austin', 'Lake Tahoe']) {
    const placeResult = omnibar.rows(placeName, {
      places: [
        {
          name: placeName,
          detail: 'United States',
          latitude: 30.27,
          longitude: -97.74,
          types: ['city'],
        },
      ],
      found: [],
    });
    assert.equal(placeResult.defaultIndex, 0);
    assert.equal(placeResult.rows[0].kind, 'place');
    assert.equal(placeResult.rows[0].place, placeName);
  }
});

test('findMatch enables military-installations when OFF, flies to it, reconciles Overpass/bundled ids, and selects it', async () => {
  const listeners = new Set();
  const state = {
    enabled: false,
    records: [],
    recordById: new Map(),
    sets: {},
    selectedId: null,
  };
  const selectedIds = [];
  const { methods: module } = createControls({
    state,
    services: {},
    source: {},
    parts: {
      selection: {
        selectRecord(id) {
          state.selectedId = id;
          selectedIds.push(id);
          return true;
        },
      },
      rendering: {
        installationSurfaceHeightM: () => 0,
      },
    },
  });

  const switched = [];
  const dataManager = {
    layers: new Map([['military-installations', { module }]]),
    isEnabled: (id) => id === 'military-installations' && state.enabled,
    subscribeActivity(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const setLayer = async (id, on) => {
    switched.push([id, on]);
    if (id === 'military-installations') state.enabled = on;
    return true;
  };

  const [match] = lookupMatches([
    {
      kind: 'installation',
      id: 'osm:military:r130448',
      name: 'Fort Campbell',
      lat: 36.63134,
      lon: -87.61569,
      bbox: [-87.85, 36.53, -87.41, 36.73],
      distinct: true,
    },
  ]);

  const centred = [];
  const pending = findMatch({
    match,
    dataManager,
    setLayer,
    centre: (lat, lon, opts) => centred.push({ lat, lon, opts }),
  });

  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(switched, [['military-installations', true]]);
  assert.equal(centred.length, 1);
  assert.equal(centred[0].lat, 36.63134);
  assert.equal(centred[0].lon, -87.61569);
  assert.equal(centred[0].opts.kind, 'installation');
  assert.deepEqual(centred[0].opts.bbox, [-87.85, 36.53, -87.41, 36.73]);

  // Simulate viewport load returning Overpass id (`osm:relation:130448`) for the same site.
  const loadedRecord = {
    id: 'osm:relation:130448',
    kind: 'installation',
    name: 'Fort Campbell',
    class: 'military_land',
    latitude: 36.63134,
    longitude: -87.61569,
  };
  state.records = [loadedRecord];
  state.recordById = new Map([[loadedRecord.id, loadedRecord]]);
  for (const listener of [...listeners])
    listener({ layerId: 'military-installations' });

  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.picked, true);
  assert.equal(result.identity.layerId, 'military-installations');
  assert.equal(result.identity.id, 'osm:relation:130448');
  assert.deepEqual(selectedIds, ['osm:relation:130448']);

  // Once already enabled & loaded, loadedId and findMatch resolve immediately with picked: false.
  assert.equal(loadedId(dataManager, match), 'osm:relation:130448');
  // Free-text name queries never match via findByQuery.
  assert.equal(module.findByQuery('Fort Campbell'), null);

  const alreadyLoaded = await findMatch({
    match,
    dataManager,
    setLayer,
    centre: () => {
      throw new Error('should not re-centre an already-loaded installation');
    },
  });
  assert.equal(alreadyLoaded.ok, true);
  assert.equal(alreadyLoaded.picked, false);
  assert.equal(alreadyLoaded.identity.id, 'osm:relation:130448');
});
