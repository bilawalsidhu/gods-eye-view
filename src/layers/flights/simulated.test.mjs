import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createQueries } from './queries.js';
import { createRendering } from './rendering.js';
import { createIcons } from './icons.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { FlightRecords } from './records.js';
import { isSimulated } from './recordPolicy.js';
import {
  findRecord,
  layerRecords,
  recordFacts,
  searchEntities,
} from '../../data/entityContext.js';
import { assertLightReaders } from '../../testSupport/lightReaders.mjs';

const REAL = 'abc123';
const SIM = 'sim001';

/** A real contact and a simulated one, both drawn at the same place. */
function fixture() {
  const real = { callsign: 'TEST123', altitude: 1000, rawLat: 1, rawLon: 2 };
  const simulated = {
    callsign: 'SIM1',
    altitude: 1000,
    rawLat: 1,
    rawLon: 2,
    simulated: true,
  };
  const icons = createContactIcons();
  const flightState = {
    feed: { _count: 2 },
    _icons: icons,
    _models: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    _scratchNearbyPos: new Cesium.Cartesian3(),
    _simulatedIds: new Set([SIM]),
    records: {
      data: new Map([
        [REAL, real],
        [SIM, simulated],
      ]),
      missingPolls: new Map(),
    },
  };
  const services = {
    aircraftPresentation: {
      isTr3b: () => false,
      tr3bAircraftClass: (_, k) => k,
      tr3bTypeLabel: (_, label) => label,
    },
    militaryRegistry: { isMilitaryIcao: () => false },
    camera: {},
    focus: {},
    recession: {},
    labels: { formatFlightLevel: (altitude) => String(altitude) },
  };
  const parts = {
    testing: {},
    tracking: {
      _trackedModelRegimeActive: () => true,
      _routeIsPlausible: () => false,
    },
    motion: {
      _trackedVisualCached: () => null,
      _trackedDisplayCached: () => null,
      _deadReckon: () => null,
    },
  };
  parts.rendering = createRendering({ flightState, services, parts });
  parts.icons = createIcons({ flightState, services, parts });
  const queries = createQueries({ flightState, services, parts }).methods;
  const at = Cesium.Cartesian3.fromDegrees(2, 1, 1000);
  for (const id of [REAL, SIM]) {
    icons.put({ id, pos: { x: 0, y: 0, z: 0 }, show: true });
    icons.update(
      id,
      {
        pos: { x: at.x, y: at.y, z: at.z },
        motion: { kind: 'hold', courseDeg: 0 },
      },
      { expiresAt: Infinity },
    );
  }
  return { flightState, queries, at };
}

test('isSimulated reads the record’s own flag', () => {
  assert.equal(isSimulated({ simulated: true }), true);
  assert.equal(isSimulated({ simulated: 'yes' }), false);
  assert.equal(isSimulated({}), false);
  assert.equal(isSimulated(null), false);
});

test('a simulated observation is carried on its record', () => {
  const store = new FlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    approxDistanceKm: () => 0,
    fleetModels: () => null,
  });
  store.geoidReady = true;
  const observation = (fields) => ({
    id: SIM,
    reference: SIM,
    longitude: 2,
    latitude: 1,
    callsign: 'SIM1',
    baroAltitudeM: 1000,
    onGround: false,
    speedMps: 100,
    courseDeg: 90,
    positionTimeMs: 1700000000000,
    ...fields,
  });
  assert.equal(
    store.receive(observation({ simulated: true }), {}).meta.simulated,
    true,
  );
  assert.equal(store.receive(observation({}), {}).meta.simulated, false);
});

test('a simulated record is drawn but not counted', () => {
  const { flightState, queries } = fixture();
  assert.equal(flightState._icons.has(SIM), true);
  assert.equal(queries.getStats().count, 1);
  // Gone from the drawn contacts, it is not taken off the count again.
  flightState._icons.remove(SIM);
  flightState.feed._count = 1;
  assert.equal(queries.getStats().count, 1);
});

test('the count reads each drawn contact’s own record: one no longer simulated counts again', () => {
  const { flightState, queries } = fixture();
  flightState.records.data.set(SIM, { callsign: 'SIM1' });
  assert.equal(queries.getStats().count, 2);
});

test('getAnalystRecords leaves it out by default and keeps it with includeSimulated', () => {
  const { queries } = fixture();
  assert.deepEqual(
    queries.getAnalystRecords().map((record) => record.icao24),
    [REAL],
  );
  const all = queries.getAnalystRecords(2000, { includeSimulated: true });
  assert.deepEqual(
    all.map((record) => record.icao24),
    [REAL, SIM],
  );
  assert.equal(all[1].trackSource, 'simulated');
  assert.equal('trackSource' in all[0], false);
});

test('its card lists Track: simulated, first', () => {
  const { queries, flightState } = fixture();
  const record = queries.mapAnalystRecord(
    SIM,
    flightState.records.data.get(SIM),
  );
  const { facts } = recordFacts(record);
  assert.deepEqual(
    { label: facts[0].label, value: facts[0].value },
    { label: 'Track', value: 'Simulated' },
  );
  const real = recordFacts(
    queries.mapAnalystRecord(REAL, flightState.records.data.get(REAL)),
  );
  assert.equal(
    real.facts.some((fact) => fact.label === 'Track'),
    false,
  );
});

test('getNearby, getAllPositions and findByQuery leave it out unless asked', () => {
  const { queries, at } = fixture();
  const ids = (list) => list.map((entry) => entry.icao24 ?? entry.id);
  assert.deepEqual(ids(queries.getNearby(at, 1e6, 10)), [REAL]);
  assert.deepEqual(
    ids(queries.getNearby(at, 1e6, 10, { includeSimulated: true })).sort(),
    [REAL, SIM],
  );
  assert.deepEqual(ids(queries.getAllPositions()), [REAL]);
  assert.deepEqual(
    ids(queries.getAllPositions(500, { includeSimulated: true })),
    [REAL, SIM],
  );
  assert.equal(queries.findByQuery('SIM1'), null);
  assert.equal(queries.findByQuery(SIM), null);
  assert.equal(
    queries.findByQuery('SIM1', { includeSimulated: true })?.icao24,
    SIM,
  );
  assert.equal(queries.findByQuery('TEST123')?.icao24, REAL);
});

test('a card asks for its record with simulated records kept', () => {
  const { queries } = fixture();
  const dataManager = {
    isEnabled: () => true,
    layers: new Map([['flights', { module: queries }]]),
  };
  const found = findRecord(dataManager, {
    layerId: 'flights',
    id: `flights:${SIM}`,
    label: 'SIM1',
  });
  assert.equal(found?.icao24, SIM);
  assert.equal(found?.trackSource, 'simulated');
});

test('search finds it by its callsign, while counts and answers still leave it out', () => {
  const { queries } = fixture();
  const layer = { id: 'flights', enabled: true, module: queries };
  const dataManager = {
    isEnabled: () => true,
    getAll: () => [layer],
    layers: new Map([['flights', layer]]),
  };
  const found = searchEntities(dataManager, 'SIM1');
  assert.deepEqual(
    found.map((item) => item.identity.id),
    [SIM],
  );
  assert.equal(found[0].identity.record.trackSource, 'simulated');
  assert.deepEqual(
    searchEntities(dataManager, 'TEST123').map((item) => item.identity.id),
    [REAL],
  );
  assert.deepEqual(
    layerRecords(dataManager, 'flights').map((record) => record.icao24),
    [REAL],
  );
  assert.deepEqual(
    queries.getAnalystRecords().map((record) => record.icao24),
    [REAL],
  );
});

test('its light readers give the records its list does, simulated ones left out', () => {
  const { flightState, queries } = fixture();
  const { data } = flightState.records;
  data.set('sos001', {
    callsign: 'SOS1',
    rawLat: 3,
    rawLon: 4,
    squawk: '7700',
    emergency: { kind: 'general', severity: 'emergency', squawk: '7700' },
  });
  data.set('low001', {
    callsign: 'LOW1',
    rawLat: 5,
    rawLon: 6,
    emergency: { kind: 'minfuel', severity: 'priority' },
  });
  data.set('raw001', { callsign: 'RAW1', squawk: '7600' });
  data.set('simsos', { ...data.get('sos001'), simulated: true });
  const { placed, warning } = assertLightReaders(queries);
  assert.deepEqual(
    placed.map((record) => record.icao24),
    [REAL, 'sos001', 'low001'],
  );
  assert.deepEqual(
    warning.map((record) => record.icao24),
    ['sos001', 'low001', 'raw001'],
  );
  flightState._icons = null;
  assert.deepEqual(assertLightReaders(queries).placed, []);
});
