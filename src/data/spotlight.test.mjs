import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRLINE_DESIGNATORS,
  SpotlightBitset,
  buildSpotlightPredicate,
  clearSpotlight,
  computeFlightInterestScore,
  getSpotlightRevision,
  getSpotlightState,
  hasLayerSpotlight,
  isSpotlightActive,
  isSpotlightMatch,
  refreshSpotlightFromAnalystItems,
  resolveAirlineName,
  resolveAirlinePrefixes,
  setSpotlight,
  subscribeSpotlight,
} from './spotlight.js';
import { mapAnalystRecord } from './flights.js';

afterEach(() => {
  clearSpotlight();
});

test('resolveAirlinePrefixes expands major airlines, aliases, and IATA codes', () => {
  const cases = [
    ['Delta', ['DAL']],
    ['Delta Air Lines', ['DAL']],
    ['Delta flights', ['DAL']],
    ['all delta planes', ['DAL']],
    ['DL', ['DAL']],
    ['DAL', ['DAL']],
    ['United', ['UAL']],
    ['UA', ['UAL']],
    ['American', ['AAL']],
    ['AA', ['AAL']],
    ['Southwest', ['SWA']],
    ['WN', ['SWA']],
    ['JetBlue', ['JBU']],
    ['B6', ['JBU']],
    ['Alaska', ['ASA']],
    ['AS', ['ASA']],
    ['Spirit', ['NKS']],
    ['Frontier', ['FFT']],
    ['Air Canada', ['ACA']],
    ['British Airways', ['BAW']],
    ['BA', ['BAW']],
    ['Lufthansa', ['DLH']],
    ['LH', ['DLH']],
    ['Air France', ['AFR']],
    ['AF', ['AFR']],
    ['KLM', ['KLM']],
    ['Emirates', ['UAE']],
    ['EK', ['UAE']],
    ['Qatar', ['QTR']],
    ['Singapore', ['SIA']],
    ['Qantas', ['QFA']],
    ['Ryanair', ['RYR']],
    ['easyJet', ['EZY']],
    ['FedEx', ['FDX']],
    ['FX', ['FDX']],
    ['UPS', ['UPS']],
    ['5X', ['UPS']],
    ['DHL', ['DHK', 'BCS']],
    ['Turkish', ['THY']],
    ['ANA', ['ANA']],
    ['JAL', ['JAL']],
    ['Cathay', ['CPA']],
    ['Korean', ['KAL']],
    ['Swiss', ['SWR']],
    ['Iberia', ['IBE']],
    ['Aeromexico', ['AMX']],
    ['LATAM', ['LAN']],
    ['Virgin Atlantic', ['VIR']],
    ['Scandinavian', ['SAS']],
    ['SAS', ['SAS']],
    ['Etihad', ['ETD']],
    ['Hawaiian', ['HAL']],
    ['Allegiant', ['AAY']],
    ['Sun Country', ['SCX']],
    ['WestJet', ['WJA']],
    ['Porter', ['POE']],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(resolveAirlinePrefixes(query), expected, query);
  }
  assert.equal(resolveAirlineName('DL'), 'Delta');
  assert.equal(resolveAirlineName('5X'), 'UPS');
  assert.equal(
    resolveAirlineName('all british airways flights'),
    'British Airways',
  );
  assert.ok(AIRLINE_DESIGNATORS.delta.includes('DAL'));
  assert.ok(AIRLINE_DESIGNATORS.DL.includes('DAL'));
});

test('resolveAirlinePrefixes avoids false positives from 2-letter IATA codes inside sentences', () => {
  assert.deepEqual(resolveAirlinePrefixes('planes as high as possible'), []);
  assert.deepEqual(resolveAirlinePrefixes('flights near LA'), []);
  assert.deepEqual(resolveAirlinePrefixes('unknown carrier xyz'), []);
  assert.deepEqual(resolveAirlinePrefixes(''), []);
  assert.deepEqual(resolveAirlinePrefixes(null), []);
});

test('SpotlightBitset uses 376 bytes for 3000 rows and handles all word boundaries', () => {
  const bits = new SpotlightBitset();
  bits.ensureCapacity(3000);
  assert.equal(bits.capacity, 3000);
  assert.equal(bits.byteLength, 376);

  const slots = [0, 1, 30, 31, 32, 63, 64, 511, 2999];
  for (const slot of slots) {
    assert.equal(bits.has(slot), false, `initial slot ${slot}`);
    bits.set(slot);
    assert.equal(bits.has(slot), true, `set slot ${slot}`);
  }
  assert.equal(bits.has(2), false);
  assert.equal(bits.has(-1), false);
  assert.equal(bits.has(3000), false);

  // Out-of-range writes are ignored safely.
  bits.set(-5);
  bits.set(3000);
  assert.equal(bits.has(3000), false);

  // Unset one bit without affecting neighbors.
  bits.unset(31);
  assert.equal(bits.has(31), false);
  assert.equal(bits.has(30), true);
  assert.equal(bits.has(32), true);

  // Growth preserves existing bits.
  bits.ensureCapacity(4000);
  assert.equal(bits.has(0), true);
  assert.equal(bits.has(2999), true);
  assert.equal(bits.has(3500), false);
  bits.set(3500);
  assert.equal(bits.has(3500), true);

  // Clear resets all bits in place without changing capacity.
  const bytesBefore = bits.byteLength;
  bits.clear();
  assert.equal(bits.byteLength, bytesBefore);
  for (const slot of slots) assert.equal(bits.has(slot), false);
  assert.equal(bits.has(3500), false);
});

test('singleton spotlight lifecycle, revision bumps, subscriptions, and frozen summary', () => {
  assert.equal(isSpotlightActive(), false);
  assert.equal(hasLayerSpotlight('flights'), false);
  const startRev = getSpotlightRevision();

  const events = [];
  const unsubscribe = subscribeSpotlight((snapshot) => events.push(snapshot));

  const state = setSpotlight({
    label: 'Delta flights',
    layerKey: 'flights',
    matchField: 'operator',
    matchValue: 'Delta',
    matchIdsByLayer: { flights: new Set(['a1b2c3', 'd4e5f6']) },
    predicate: buildSpotlightPredicate({
      layerKey: 'flights',
      operator: 'Delta',
    }),
    spec: { layerKey: 'flights', operator: 'Delta' },
  });

  assert.equal(isSpotlightActive(), true);
  assert.equal(getSpotlightRevision(), startRev + 1);
  assert.strictEqual(getSpotlightState(), state, 'state snapshot is cached');
  assert.equal(Object.isFrozen(state), true);
  assert.equal(state.active, true);
  assert.equal(state.label, 'Delta flights');
  assert.equal(state.layerKey, 'flights');
  assert.equal(state.matchField, 'operator');
  assert.equal(state.matchValue, 'Delta');
  assert.equal(state.matchCount, 2);

  assert.equal(hasLayerSpotlight('flights'), true);
  assert.equal(hasLayerSpotlight('ais-live-vessels'), false);

  // Direct O(1) Set hit
  assert.equal(isSpotlightMatch('flights', 'a1b2c3'), true);
  assert.equal(isSpotlightMatch('flights', 'other'), false);
  assert.equal(isSpotlightMatch('ais-live-vessels', 'a1b2c3'), false);

  // Live predicate fallback matches newly ingested un-enriched ADS-B flight immediately!
  assert.equal(
    isSpotlightMatch('flights', 'new999', {
      callsign: 'DAL402',
      airline: null,
    }),
    true,
  );
  assert.equal(
    isSpotlightMatch('flights', 'new998', {
      callsign: '  dal17 ',
      airline: null,
    }),
    true,
  );
  assert.equal(
    isSpotlightMatch('flights', 'new997', {
      callsign: null,
      operator: 'Delta Air Lines',
    }),
    true,
  );
  assert.equal(
    isSpotlightMatch('flights', 'new996', {
      callsign: 'UAL123',
      airline: 'United Airlines',
    }),
    false,
  );

  // Multi-layer spotlight applies to all layers
  setSpotlight({
    label: 'Emergency contacts',
    layerKey: null,
    matchIdsByLayer: new Map([
      ['flights', ['f1']],
      ['ais-live-vessels', ['v1']],
    ]),
  });
  assert.equal(getSpotlightRevision(), startRev + 2);
  assert.equal(hasLayerSpotlight('flights'), true);
  assert.equal(hasLayerSpotlight('ais-live-vessels'), true);
  assert.equal(hasLayerSpotlight('satellites'), true);
  assert.equal(isSpotlightMatch('flights', 'f1'), true);
  assert.equal(isSpotlightMatch('ais-live-vessels', 'v1'), true);
  assert.equal(isSpotlightMatch('satellites', '25544'), false);

  assert.equal(clearSpotlight(), true);
  assert.equal(isSpotlightActive(), false);
  assert.equal(getSpotlightRevision(), startRev + 3);
  assert.equal(clearSpotlight(), false, 'clearing when inactive is idempotent');
  assert.equal(getSpotlightRevision(), startRev + 3);
  assert.equal(events.length, 3);

  unsubscribe();
  setSpotlight({ label: 'After unsubscribe', layerKey: 'flights' });
  assert.equal(events.length, 3);
});

test('refreshSpotlightFromAnalystItems indexes canonical IDs and counts unique items', () => {
  const rev0 = getSpotlightRevision();
  const state = refreshSpotlightFromAnalystItems(
    [
      {
        layerKey: 'flights',
        id: 'DAL101',
        icao24: 'A1B2C3',
        callsign: 'DAL101',
      },
      {
        layerKey: 'flights',
        id: 'DAL202',
        icao24: 'd4e5f6',
        callsign: 'DAL202',
      },
    ],
    {
      label: 'Delta flights',
      layerKey: 'flights',
      matchField: 'operator',
      matchValue: 'Delta',
      predicate: buildSpotlightPredicate({
        layerKey: 'flights',
        operator: 'Delta',
      }),
    },
  );
  assert.equal(getSpotlightRevision(), rev0 + 1);
  assert.equal(state.active, true);
  assert.equal(state.matchCount, 2);
  assert.equal(state.layerKey, 'flights');
  // Matches both display id and canonical lowercase/raw icao24
  assert.equal(isSpotlightMatch('flights', 'DAL101'), true);
  assert.equal(isSpotlightMatch('flights', 'a1b2c3'), true);
  assert.equal(isSpotlightMatch('flights', 'A1B2C3'), true);
  assert.equal(isSpotlightMatch('flights', 'd4e5f6'), true);
  assert.equal(isSpotlightMatch('flights', 'ual999'), false);
});

test('buildSpotlightPredicate handles filters, aircraftClass synonyms, and DHL multi-prefix', () => {
  const dhlPred = buildSpotlightPredicate({
    layerKey: 'flights',
    operator: 'DHL',
  });
  assert.equal(dhlPred('flights', { callsign: 'DHK123' }), true);
  assert.equal(dhlPred('flights', { callsign: 'BCS901' }), true);
  assert.equal(dhlPred('flights', { airline: 'DHL Air UK' }), true);
  assert.equal(dhlPred('flights', { callsign: 'FDX100' }), false);

  const heavyPred = buildSpotlightPredicate({
    layerKey: 'flights',
    aircraftClass: 'heavy',
  });
  assert.equal(heavyPred('flights', { klass: 'widebody' }), true);
  assert.equal(heavyPred('flights', { aircraftClass: 'quadjet' }), true);
  assert.equal(heavyPred('flights', { klass: 'airliner' }), false);

  const filterPred = buildSpotlightPredicate({
    layers: ['flights'],
    filters: [
      { field: 'operator', op: 'contains', value: 'United' },
      { field: 'altitudeM', op: 'gte', value: 9000 },
    ],
  });
  assert.equal(
    filterPred('flights', {
      callsign: 'UAL870',
      operator: null,
      altitude: 10500,
    }),
    true,
  );
  assert.equal(
    filterPred('flights', {
      callsign: 'UAL870',
      operator: null,
      altitude: 5000,
    }),
    false,
  );
  assert.equal(
    filterPred('flights', {
      callsign: 'DAL870',
      operator: null,
      altitude: 10500,
    }),
    false,
  );
});

test('computeFlightInterestScore returns camera-independent integer in [0, 15]', () => {
  assert.equal(computeFlightInterestScore(null), 0);
  assert.equal(computeFlightInterestScore(undefined), 0);

  // Grounded + stale clamps at 0
  assert.equal(
    computeFlightInterestScore({
      callsign: 'DAL1',
      onGround: true,
      stale: true,
    }),
    0,
  );

  // Standard cruise airliner: callsign (+2) + FL300+ (+1) = 3
  const cruiseAirliner = computeFlightInterestScore({
    klass: 'airliner',
    callsign: 'DAL123',
    altitude: 10500,
    verticalRate: 0.2,
    onGround: false,
    stale: false,
  });
  assert.equal(cruiseAirliner, 3);

  // Widebody with route climbing at FL320: widebody (+4) + route (+2) + climb (+2) + FL300+ (+1) + callsign (+2) = 11
  const widebodyClimb = computeFlightInterestScore({
    aircraftClass: 'widebody',
    callsign: 'UAL870',
    altitudeM: 9800,
    verticalRateMps: 7.5,
    routeOrigin: 'SFO',
    routeDestination: 'SYD',
  });
  assert.equal(widebodyClimb, 11);

  // Super A380 with route climbing: super (+6) + route (+2) + climb (+2) + FL300+ (+1) + callsign (+2) = 13
  const superA380 = computeFlightInterestScore({
    klass: 'quadjet',
    typeCode: 'A388',
    callsign: 'UAE215',
    altitude: 11200,
    verticalRate: -6.5,
    route: { origin: { code: 'DXB' }, destination: { code: 'LAX' } },
  });
  assert.equal(superA380, 13);

  // Medevac/lifeguard callsign gets special (+3) + callsign (+2) + climb (+2) = 7
  const medevac = computeFlightInterestScore({
    callsign: 'LIFE1',
    verticalRate: 6.2,
  });
  assert.equal(medevac, 7);

  // Military super heavy climbing at cruise with route clamps to 15
  const maxed = computeFlightInterestScore({
    typeCode: 'C5M',
    klass: 'quadjet',
    military: true,
    callsign: 'RCH401',
    altitude: 11000,
    verticalRate: 9.0,
    routeOrigin: 'KDOV',
    routeDestination: 'ETAR',
  });
  assert.equal(maxed, 15);
  assert.equal(Number.isInteger(maxed), true);

  // Ground penalty reduces widebody score cleanly: widebody (+4) + callsign (+2) - onGround (-4) = 2
  assert.equal(
    computeFlightInterestScore({
      klass: 'widebody',
      callsign: 'DAL55',
      onGround: true,
    }),
    2,
  );
});

test('a recognized ICAO designator matches the whole normalized aircraft type', () => {
  const matches = buildSpotlightPredicate({ query: 'highlight c17 flights' });
  assert.equal(matches('flights', { typeCode: ' C17 ' }), true);
  assert.equal(
    matches('flights', { typeCode: 'C172', callsign: 'C1721' }),
    false,
  );
});

test('aircraft class Spotlight uses the Flights categories and type classification', () => {
  const regional = buildSpotlightPredicate({ aircraftClass: 'regional' });
  assert.equal(regional('flights', { klass: 'regionaljet' }), true);
  assert.equal(regional('flights', { aircraftClass: 'turboprop' }), true);
  assert.equal(regional('flights', { klass: 'widebody' }), false);
  const helicopters = buildSpotlightPredicate({ query: 'helicopters' });
  assert.equal(helicopters('flights', { typeCode: 'EC35' }), true);
  assert.equal(
    helicopters('flights', { typeCode: 'EC35', klass: 'station' }),
    false,
  );
});

test('a Spotlight altitude filter does not read an unknown altitude as 0 m', () => {
  const low = buildSpotlightPredicate({
    filters: [{ field: 'altitudeM', op: 'lt', value: 500 }],
  });
  // A civil contact first seen airborne with no barometric report.
  const unknownLive = { altitude: null, renderAltitudeM: 10000, onGround: false };
  const unknownRow = mapAnalystRecord('abc123', { ...unknownLive, rawLat: 1, rawLon: 1 });
  assert.equal(unknownRow.altitudeM, null);
  assert.equal(low('flights', unknownRow), false, 'analyst row');
  assert.equal(low('flights', unknownLive), false, 'live record');
  // A measured zero still matches.
  assert.equal(low('flights', { altitude: 0 }), true);
});
