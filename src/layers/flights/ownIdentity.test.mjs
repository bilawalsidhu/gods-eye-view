import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueries } from './queries.js';
import { createRendering } from './rendering.js';
import { createIcons } from './icons.js';
import { createEnrichment } from './enrichment.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { FlightRecords } from './records.js';
import { describeEntity, recordFacts } from '../../data/entityContext.js';

// A record may carry its own registration, operator and route ends: they
// show when the layer's lookups give nothing, and a lookup's answer wins.

const OWN = Object.freeze({
  registration: 'N123AB',
  operator: 'Test Air',
  origin: 'KSFO',
  destination: 'KLAX',
});

function store() {
  const records = new FlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    approxDistanceKm: () => 0,
    fleetModels: () => null,
  });
  records.geoidReady = true;
  return records;
}

const observation = (id, fields = {}) => ({
  id,
  reference: id,
  longitude: 2,
  latitude: 1,
  callsign: 'BALLOON7',
  baroAltitudeM: 1000,
  onGround: false,
  speedMps: 100,
  courseDeg: 90,
  positionTimeMs: 1700000000000,
  ...fields,
});

/** The layer's queries, enrichment and records, lookups answered by hand. */
function layer() {
  const records = store();
  const lookups = new Map();
  const flightState = {
    feed: { _count: 0 },
    _icons: createContactIcons(),
    _models: new Map(),
    _specCache: new Map(),
    _detectionObjects: new Map(),
    _simulatedIds: new Set(),
    _trackedIcao: null,
    _enrich: {
      enqueue: (key, _request, answer) => lookups.set(key, answer),
      forget: () => {},
    },
    records,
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
      _routeIsPlausible: () => true,
      _updateTrackedLabelModel() {},
    },
    motion: {},
  };
  parts.rendering = createRendering({ flightState, services, parts });
  parts.icons = createIcons({ flightState, services, parts });
  const queries = createQueries({ flightState, services, parts }).methods;
  const enrichment = createEnrichment({ flightState, services, parts });
  return { records, lookups, queries, enrichment };
}

const factValues = (record) =>
  recordFacts(record).facts.map((fact) => String(fact.value));

test('a record’s own registration, operator and route ends are kept on it', () => {
  const records = store();
  const { meta } = records.receive(observation('own-7', OWN), {});
  assert.equal(meta.registration, 'N123AB');
  assert.equal(meta.airline, 'Test Air');
  assert.equal(meta.ownOrigin, 'KSFO');
  assert.equal(meta.ownDestination, 'KLAX');
  // An airport given whole is read by its code; blanks are none.
  const next = records.receive(
    observation('own-8', {
      registration: ' ',
      origin: { code: 'EGLL', name: 'Heathrow' },
    }),
    {},
  ).meta;
  assert.equal(next.registration, null);
  assert.equal(next.ownOrigin, 'EGLL');
  assert.equal(next.ownDestination, null);
});

test('with no lookup to answer, the card shows the record’s own registration, operator and origin', () => {
  const { records, queries } = layer();
  // Not a six-hex address, and not an airline's callsign: no lookup answers.
  const { meta } = records.receive(observation('own-7', OWN), {});
  records.data.set('own-7', meta);
  const card = queries.mapAnalystRecord('own-7', meta, { routeOk: false });
  assert.equal(card.registration, 'N123AB');
  assert.equal(card.operator, 'Test Air');
  assert.equal(card.routeOrigin, 'KSFO');
  assert.equal(card.routeDestination, 'KLAX');
  const values = factValues(card);
  for (const value of ['N123AB', 'Test Air'])
    assert.ok(values.includes(value), `${value} in ${values.join(', ')}`);
  // Its route, from its own ends.
  const described = describeEntity(null, {
    layerId: 'flights',
    id: 'own-7',
    record: card,
  });
  assert.equal(described.route.from, 'KSFO');
  assert.equal(described.route.to, 'KLAX');
});

test('a lookup that answers wins over the record’s own fields, and keeps winning', () => {
  const { records, lookups, queries, enrichment } = layer();
  const id = 'a1b2c3';
  const own = { ...OWN, callsign: 'UAL123' };
  records.data.set(id, records.receive(observation(id, own), {}).meta);
  enrichment._requestTypeEnrichment(id);
  enrichment._requestRouteEnrichment(id);
  lookups.get(`t:${id}`)({ registration: 'N999UA' });
  lookups.get('r:UAL123')({
    airline: 'United Airlines',
    origin: { code: 'KORD', lat: 41.97, lon: -87.9 },
    destination: { code: 'KDEN', lat: 39.86, lon: -104.67 },
  });
  const check = () => {
    const meta = records.data.get(id);
    const card = queries.mapAnalystRecord(id, meta, { routeOk: true });
    assert.equal(card.registration, 'N999UA');
    assert.equal(card.operator, 'United Airlines');
    assert.equal(card.routeOrigin, 'KORD');
    assert.equal(card.routeDestination, 'KDEN');
  };
  check();
  // The next report brings its own fields again: the lookup's stay.
  records.data.set(id, records.receive(observation(id, own), {}).meta);
  check();
});

test('a lookup that answers without a field leaves the record’s own', () => {
  const { records, lookups, queries, enrichment } = layer();
  const id = 'a1b2c4';
  const own = { ...OWN, callsign: 'UAL124' };
  records.data.set(id, records.receive(observation(id, own), {}).meta);
  enrichment._requestTypeEnrichment(id);
  enrichment._requestRouteEnrichment(id);
  lookups.get(`t:${id}`)({ typeName: 'Boeing 737' });
  lookups.get('r:UAL124')({});
  records.data.set(id, records.receive(observation(id, own), {}).meta);
  const card = queries.mapAnalystRecord(id, records.data.get(id));
  assert.equal(card.registration, 'N123AB');
  assert.equal(card.operator, 'Test Air');
  assert.equal(card.routeOrigin, 'KSFO');
});

test('a looked-up small aircraft type the flight proves wrong is not taken', () => {
  const { records, lookups, enrichment } = layer();
  const id = 'a1b2c5';
  const cruise = { ...OWN, speedMps: 246.9, baroAltitudeM: 9982 };
  const poll = (fields) => {
    const { meta } = records.receive(
      observation(id, { ...cruise, ...fields }),
      {},
    );
    records.data.set(id, meta);
    return meta;
  };
  const meta = poll({ typeCode: 'A333' });
  enrichment._requestTypeEnrichment(id);
  lookups.get(`t:${id}`)({ typeCode: 'GLID', typeName: 'Glider' });
  assert.equal(meta.typeCode, 'A333');
  assert.equal(meta.typeName, null);
  assert.equal(meta.klass, 'widebody');
  assert.equal(poll({ typeCode: 'A333', speedMps: 70 }).klass, 'widebody');
});

test('a small aircraft type looked up on the approach is not taken once one was wrong', () => {
  const { records, lookups, enrichment } = layer();
  const id = 'a1b2c6';
  const poll = (fields) => {
    const { meta } = records.receive(
      observation(id, { ...OWN, callsign: 'SAA366', ...fields }),
      {},
    );
    records.data.set(id, meta);
    return meta;
  };
  poll({ typeCode: 'GLID', speedMps: 246.9, baroAltitudeM: 9982 });
  const approach = { typeCode: 'GLID', speedMps: 72, baroAltitudeM: 500 };
  const meta = poll(approach);
  enrichment._requestTypeEnrichment(id);
  lookups.get(`t:${id}`)({ typeCode: 'EC35', typeName: 'EC135' });
  assert.equal(meta.typeCode, null);
  assert.equal(meta.typeName, null);
  assert.equal(meta.klass, 'airliner');
  assert.equal(poll(approach).klass, 'airliner');
});
