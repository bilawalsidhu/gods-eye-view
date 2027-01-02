import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { viewFrameOf } from '../geo/viewFrame.js';
import { poseAt } from '../testSupport/cameraPoses.mjs';
import {
  AIRLINE_DESIGNATORS,
  SPOTLIGHT_MATCH_COLOR_CSS,
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  SpotlightBitset,
  applySpotlight,
  beginSpotlightReconcile,
  buildSpotlightPredicate,
  canonicalSpotlightAircraftClass,
  canonicalSpotlightSatelliteClass,
  canonicalSpotlightVesselCategory,
  clearSpotlight,
  clearSpotlightLayerCount,
  computeFlightInterestScore,
  countryCodeForMmsi,
  endSpotlightReconcile,
  getSpotlightClock,
  getSpotlightLiveCount,
  getSpotlightMode,
  getSpotlightRevision,
  getSpotlightState,
  hasLayerSpotlight,
  hasReconciledSpotlight,
  isSpotlightActive,
  isSpotlightHidden,
  isSpotlightHighlighted,
  isSpotlightMatch,
  isSpotlightReconciledHidden,
  isSpotlightReconciledHiddenAt,
  isSpotlightReconciledHighlighted,
  isSpotlightReconciledMatch,
  isSpotlightReconciledMatchAt,
  layerMatchesSpotlightTarget,
  refreshSpotlightFromAnalystItems,
  resolveAirlineName,
  resolveAirlinePrefixes,
  resolveSpotlightCountryCode,
  setSpotlight,
  spotlightVisit,
  subscribeSpotlight,
  subscribeSpotlightCount,
} from './spotlight.js';
import { createContactIcons } from './aircraftIconLayer.js';
import { spotlightSpriteAlpha } from './focusDeemphasis.js';
import {
  fromDegrees,
  LonLat,
  toLonLatH,
  toLonLatInto,
} from '../geo/ellipsoid.js';
import { createAnalystEngine } from './analystEngine.js';
import { VOICE_LAYER_MANIFEST } from '../voice/layerManifest.js';
import { mapAnalystRecord as mapFlightAnalystRecord } from './flights.js';
import { mapAnalystRecord as mapMilitaryAnalystRecord } from './militaryFlights.js';
import aisLiveVesselsLayer from './aisLiveVessels.js';
import { mapAnalystRecord as mapEarthquakeAnalystRecord } from '../layers/earthquakes/model.js';
import { mapAnalystRecord as mapSatelliteAnalystRecord } from '../layers/satellites/records.js';
import { createModel as createFirmsModel } from '../layers/firms/model.js';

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

test('spotlight modes follow the 3-state contract (spotlight, isolate, exclude) without dimming on exclude', () => {
  const dal = { callsign: 'DAL101', operator: 'Delta Air Lines' };
  const ual = { callsign: 'UAL202', operator: 'United Airlines' };

  // 1) spotlight: dims non-matches, hides nothing
  applySpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta flights',
  });
  assert.equal(getSpotlightMode(), 'spotlight');
  assert.equal(hasLayerSpotlight('flights'), true);
  assert.equal(hasLayerSpotlight('ais-live-vessels'), false);
  assert.equal(isSpotlightMatch('flights', 'a1', dal), true);
  assert.equal(isSpotlightMatch('flights', 'b2', ual), false);
  assert.equal(isSpotlightHidden('flights', 'a1', dal), false);
  assert.equal(isSpotlightHidden('flights', 'b2', ual), false);
  const settledMs = Date.now() + 1000;
  assert.equal(spotlightSpriteAlpha('flights', 'b2', ual, settledMs), 0.25);

  // 2) isolate: pins matches, hides non-matches in target layer only
  applySpotlight({
    mode: 'isolate',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta flights',
  });
  assert.equal(getSpotlightMode(), 'isolate');
  assert.equal(hasLayerSpotlight('flights'), true);
  assert.equal(isSpotlightMatch('flights', 'a1', dal), true);
  assert.equal(isSpotlightMatch('flights', 'b2', ual), false);
  assert.equal(isSpotlightHidden('flights', 'a1', dal), false);
  assert.equal(isSpotlightHidden('flights', 'b2', ual), true);
  assert.equal(
    isSpotlightHidden('ais-live-vessels', 'v1', { type: 'Cargo' }),
    false,
  );

  // 3) exclude: hides matches, NEVER dims non-matches, NEVER pins matches
  applySpotlight({
    mode: 'exclude',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta flights',
  });
  assert.equal(getSpotlightMode(), 'exclude');
  assert.equal(hasLayerSpotlight('flights'), false);
  assert.equal(isSpotlightMatch('flights', 'a1', dal), false);
  assert.equal(isSpotlightMatch('flights', 'b2', ual), false);
  assert.equal(isSpotlightHidden('flights', 'a1', dal), true);
  assert.equal(isSpotlightHidden('flights', 'b2', ual), false);
  assert.equal(spotlightSpriteAlpha('flights', 'b2', ual, settledMs + 1000), 1);

  // 4) Safety guard: isolate/exclude without explicit layers downgrades to spotlight
  applySpotlight({
    mode: 'isolate',
    operator: 'Delta',
    label: 'Delta flights',
  });
  assert.equal(getSpotlightMode(), 'spotlight');
  assert.equal(isSpotlightHidden('flights', 'b2', ual), false);

  // 5) applySpotlight(null) clears cleanly
  applySpotlight(null);
  assert.equal(isSpotlightActive(), false);
});

test('vesselCategory, maritime flag (MMSI MID + explicit flag), and vessel layer aliasing work seamlessly', () => {
  assert.equal(resolveSpotlightCountryCode('Russian'), 'RU');
  assert.equal(resolveSpotlightCountryCode('Iranian'), 'IR');
  assert.equal(countryCodeForMmsi('273456789'), 'RU');
  assert.equal(countryCodeForMmsi(273456789), 'RU');
  assert.equal(countryCodeForMmsi('211123456'), 'DE');
  assert.equal(countryCodeForMmsi('12345'), null);
  // 234 is the United Kingdom's, not the Isle of Man's alone.
  assert.equal(countryCodeForMmsi('234567890'), 'GB');
  for (const [mmsi, iso] of [
    ['353136000', 'PA'],
    ['375123000', 'VC'],
    ['533123000', 'MY'],
    ['548123000', 'PH'],
    ['620123000', 'KM'],
    ['770123000', 'UY'],
    ['501123000', 'TF'],
    ['607123000', 'TF'],
    ['618123000', 'TF'],
    ['635123000', 'TF'],
    ['306123000', null],
    ['200123000', null],
  ])
    assert.equal(countryCodeForMmsi(mmsi), iso, mmsi);

  applySpotlight({
    mode: 'isolate',
    layers: ['vessels'], // alias for 'ais-live-vessels'
    vesselCategory: 'tankers',
    label: 'Tankers',
  });
  assert.equal(hasLayerSpotlight('ais-live-vessels'), true);
  assert.equal(hasLayerSpotlight('vessels'), true);
  const tanker = { id: 'v1', type: '80', lat: 26.5, lon: 56.3 };
  const cargo = { id: 'v2', type: '70', lat: 26.5, lon: 56.3 };
  assert.equal(isSpotlightMatch('ais-live-vessels', 'v1', tanker), true);
  assert.equal(isSpotlightHidden('ais-live-vessels', 'v1', tanker), false);
  assert.equal(isSpotlightHidden('ais-live-vessels', 'v2', cargo), true);

  applySpotlight({
    mode: 'exclude',
    layers: ['ais-live-vessels'],
    flag: 'Russian',
    label: 'Russian ships',
  });
  const ruShip = { id: 'v-ru', mmsi: '273998877', type: 'Cargo' };
  const deShip = { id: 'v-de', mmsi: '211001122', type: 'Cargo' };
  assert.equal(isSpotlightHidden('ais-live-vessels', 'v-ru', ruShip), true);
  assert.equal(isSpotlightHidden('ais-live-vessels', 'v-de', deShip), false);
});

test('a frame region tests aircraft at their drawn height', () => {
  const frame = viewFrameOf(poseAt(30.27, -97.74, 5000, 0, -20));
  const matches = buildSpotlightPredicate({ layers: ['flights'], region: { frame } });
  const air = { rawLat: 33.87, rawLon: -97.74, renderAltitudeM: 11000, onGround: false };
  assert.equal(matches('flights', air), true);
  assert.equal(matches('flights', { ...air, onGround: true }), false);
  assert.equal(matches('flights', { ...air, rawLat: 30.27 }), false);
});

test('a frame region matches across the antimeridian', () => {
  const frame = viewFrameOf(poseAt(-17, 179.9, 200000, 90, -70));
  const layer = 'ais-live-vessels';
  const matches = buildSpotlightPredicate({ layers: [layer], region: { frame } });
  assert.equal(matches(layer, { lat: -17, lon: -178.5 }), true);
  assert.equal(matches(layer, { lat: -17, lon: 178 }), false);
  assert.equal(matches(layer, { lat: -17, lon: -175 }), false);
});

test('an unreadable frame matches nothing', () => {
  const frame = { position: { x: 0, y: 0, z: 0 } };
  const matches = buildSpotlightPredicate({ layers: ['flights'], region: { frame } });
  assert.equal(matches('flights', { lat: 30.36, lon: -97.74 }), false);
});

test('an aircraft entering the frozen frame matches on the next test', () => {
  const pose = poseAt(30.27, -97.74, 5000, 0, -20);
  const matches = buildSpotlightPredicate({ layers: ['flights'], region: { frame: viewFrameOf(pose) } });
  const record = { rawLat: 30.18, rawLon: -97.74, renderAltitudeM: 9000 };
  assert.equal(matches('flights', record), false);
  record.rawLat = 30.9;
  assert.equal(matches('flights', record), true);
});

test('spatial region scoping supports antimeridian bbox, polygon with holes, and center+radiusKm', () => {
  // 1) Antimeridian bbox [170, -20, -170, 20]
  const antiPred = buildSpotlightPredicate({
    layers: ['ais-live-vessels'],
    region: { bbox: [170, -20, -170, 20] },
  });
  assert.equal(antiPred('ais-live-vessels', { lat: 0, lon: 175 }), true);
  assert.equal(antiPred('ais-live-vessels', { lat: 0, lon: -175 }), true);
  assert.equal(antiPred('ais-live-vessels', { lat: 0, lon: 0 }), false);
  assert.equal(antiPred('ais-live-vessels', { lat: 35, lon: 175 }), false);

  // 2) Polygon with hole (outer square [0..10, 0..10], inner hole [3..7, 3..7])
  const polyPred = buildSpotlightPredicate({
    layers: ['ais-live-vessels'],
    vesselCategory: 'tankers',
    region: {
      polygons: [
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          [
            [3, 3],
            [7, 3],
            [7, 7],
            [3, 7],
            [3, 3],
          ],
        ],
      ],
    },
  });
  assert.equal(
    polyPred('ais-live-vessels', { type: 'Tanker', lat: 1, lon: 1 }),
    true,
  );
  assert.equal(
    polyPred('ais-live-vessels', { type: 'Tanker', lat: 5, lon: 5 }),
    false,
  ); // inside hole
  assert.equal(
    polyPred('ais-live-vessels', { type: 'Cargo', lat: 1, lon: 1 }),
    false,
  ); // wrong category

  // 3) Center + radiusKm (near London 51.5074, -0.1278, 50 km)
  const londonPred = buildSpotlightPredicate({
    layers: ['flights'],
    operator: 'Delta',
    region: { center: { lat: 51.5074, lon: -0.1278 }, radiusKm: 50 },
  });
  assert.equal(
    londonPred('flights', { callsign: 'DAL10', lat: 51.47, lon: -0.4543 }), // LHR ~23 km
    true,
  );
  assert.equal(
    londonPred('flights', { callsign: 'DAL10', lat: 48.8566, lon: 2.3522 }), // Paris ~344 km
    false,
  );
});

test('earthquake minMagnitude predicate supports inclusive and exclusive thresholds', () => {
  const gte5 = buildSpotlightPredicate({
    layers: ['earthquakes'],
    minMagnitude: 5,
  });
  assert.equal(gte5('earthquakes', { mag: 5.0 }), true);
  assert.equal(gte5('earthquakes', { mag: 6.2 }), true);
  assert.equal(gte5('earthquakes', { mag: 4.9 }), false);

  const gt5 = buildSpotlightPredicate({
    layers: ['earthquakes'],
    minMagnitude: 5,
    minMagnitudeExclusive: true,
  });
  assert.equal(gt5('earthquakes', { mag: 5.0 }), false);
  assert.equal(gt5('earthquakes', { mag: 5.1 }), true);
});

test('live reconcile updates subscribeSpotlightCount without bumping revision or firing subscribeSpotlight', () => {
  applySpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta flights',
  });
  const revAfterApply = getSpotlightRevision();
  let stateEvents = 0;
  let countEvents = 0;
  let lastCount = -1;
  const unsubState = subscribeSpotlight(() => {
    stateEvents += 1;
  });
  const unsubCount = subscribeSpotlightCount((s) => {
    countEvents += 1;
    lastCount = s.matchCount;
  });

  beginSpotlightReconcile('flights');
  spotlightVisit('flights', 'a1', { callsign: 'DAL101' });
  spotlightVisit('flights', 'a2', { callsign: 'DAL202' });
  spotlightVisit('flights', 'b1', { callsign: 'UAL303' });
  endSpotlightReconcile('flights');

  assert.equal(getSpotlightRevision(), revAfterApply);
  assert.equal(stateEvents, 0);
  assert.equal(countEvents, 1);
  assert.equal(lastCount, 2);
  assert.equal(getSpotlightLiveCount(), 2);
  assert.equal(getSpotlightState().matchCount, 2);

  // Reconciling the same count again is a no-op
  beginSpotlightReconcile('flights');
  spotlightVisit('flights', 'a1', { callsign: 'DAL101' });
  spotlightVisit('flights', 'a2', { callsign: 'DAL202' });
  endSpotlightReconcile('flights');
  assert.equal(countEvents, 1);

  unsubState();
  unsubCount();
});

test('a layer first counted at zero still notifies subscribeSpotlightCount, once per revision', () => {
  applySpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    operator: 'Nobody Air',
    label: 'Nobody Air flights',
  });
  let countEvents = 0;
  const unsubCount = subscribeSpotlightCount(() => {
    countEvents += 1;
  });
  assert.equal(hasReconciledSpotlight('flights'), false);
  beginSpotlightReconcile('flights');
  spotlightVisit('flights', 'b1', { callsign: 'UAL303' });
  endSpotlightReconcile('flights');
  assert.equal(hasReconciledSpotlight('flights'), true);
  assert.equal(getSpotlightLiveCount(), 0);
  assert.equal(countEvents, 1, 'the first zero count reads as counted');
  beginSpotlightReconcile('flights');
  endSpotlightReconcile('flights');
  assert.equal(countEvents, 1, 'a repeated zero is a no-op');
  unsubCount();
});

test('createContactIcons spotlightHidden is independent of setThinned', () => {
  const icons = createContactIcons(null);
  icons.put({ id: 'a1', pos: { x: 1, y: 2, z: 3 }, show: true });
  assert.equal(icons.shown('a1'), true);

  icons.setSpotlightHidden('a1', true);
  assert.equal(icons.shown('a1'), false);
  assert.equal(icons.spotlightHidden('a1'), true);

  // Altitude unthinning must NOT reveal a spotlight-hidden aircraft
  icons.setThinned('a1', true);
  icons.setThinned('a1', false);
  assert.equal(icons.shown('a1'), false);

  icons.setSpotlightHidden('a1', false);
  assert.equal(icons.shown('a1'), true);
});

test('frozen spotlight snapshot preserves numeric bbox and polygon rings across applySpotlight round-trip', () => {
  const outer = [
    [100, -1],
    [104, -1],
    [104, 3],
    [100, 3],
    [100, -1],
  ];
  const hole = [
    [101.5, 0.5],
    [102.5, 0.5],
    [102.5, 1.5],
    [101.5, 1.5],
    [101.5, 0.5],
  ];
  applySpotlight({
    mode: 'isolate',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta in polygon',
    region: {
      bbox: [100, -1, 104, 3],
      polygons: [[outer, hole]],
    },
  });
  const snap = getSpotlightState();
  assert.deepEqual(snap.spec.region.bbox, [100, -1, 104, 3]);
  assert.deepEqual(snap.spec.region.polygons[0][0][0], [100, -1]);

  clearSpotlight();
  applySpotlight(snap.spec);
  assert.equal(
    isSpotlightMatch('flights', 'in-shell', {
      callsign: 'DAL1',
      lat: 0,
      lon: 100.5,
    }),
    true,
    'point inside outer shell matches after snapshot round-trip',
  );
  assert.equal(
    isSpotlightMatch('flights', 'in-hole', {
      callsign: 'DAL2',
      lat: 1.0,
      lon: 102.0,
    }),
    false,
    'point inside polygon hole does not match after snapshot round-trip',
  );
  assert.equal(
    isSpotlightMatch('flights', 'outside', {
      callsign: 'DAL3',
      lat: 5.0,
      lon: 102.0,
    }),
    false,
    'point outside polygon does not match after snapshot round-trip',
  );
});

test('live spatial predicate overrides stale seeded match IDs when a flight leaves the area', () => {
  const spec = {
    mode: 'exclude',
    layers: ['flights'],
    operator: 'Delta',
    label: 'Delta near JFK',
    region: { center: { lat: 40.6413, lon: -73.7781 }, radiusKm: 20 },
  };
  const predicate = buildSpotlightPredicate(spec);
  const state = refreshSpotlightFromAnalystItems(
    [{ layerKey: 'flights', id: 'dal-1', icao24: 'a00001' }],
    {
      label: spec.label,
      mode: spec.mode,
      layerKey: 'flights',
      layers: ['flights'],
      predicate,
      spec,
    },
  );
  assert.equal(state.matchCount, 1);

  // While near JFK, the seeded flight is hidden under exclude.
  assert.equal(
    isSpotlightHidden('flights', 'dal-1', {
      callsign: 'DAL100',
      lat: 40.65,
      lon: -73.78,
    }),
    true,
  );
  // Once it flies to Heathrow, live predicate wins over the stale seeded ID.
  assert.equal(
    isSpotlightHidden('flights', 'dal-1', {
      callsign: 'DAL100',
      lat: 51.47,
      lon: -0.4543,
    }),
    false,
  );
});

test('dateline-crossing polygons unwrap continuously and exclude Greenwich', () => {
  const pred = buildSpotlightPredicate({
    layers: ['flights'],
    region: {
      polygons: [
        [
          [
            [179, -2],
            [-179, -2],
            [-179, 2],
            [179, 2],
            [179, -2],
          ],
          [
            [179.7, -0.5],
            [-179.7, -0.5],
            [-179.7, 0.5],
            [179.7, 0.5],
            [179.7, -0.5],
          ],
        ],
      ],
    },
  });
  assert.equal(pred('flights', { lat: 0, lon: 179.5 }), true);
  assert.equal(pred('flights', { lat: 0, lon: -179.5 }), true);
  assert.equal(
    pred('flights', { lat: 0, lon: 179.9 }),
    false,
    'point inside dateline-crossing hole is excluded',
  );
  assert.equal(
    pred('flights', { lat: 0, lon: 0 }),
    false,
    'Greenwich must not match an antimeridian polygon',
  );
});

test('flag matching rejects substring collisions (US vs Russia) and non-numeric MMSI strings', () => {
  assert.equal(countryCodeForMmsi('273ABCDEF'), null);
  assert.equal(countryCodeForMmsi('27312345 '), null);
  assert.equal(countryCodeForMmsi(273123456.5), null);
  assert.equal(countryCodeForMmsi('273456789'), 'RU');

  const usPred = buildSpotlightPredicate({
    layers: ['ais-live-vessels'],
    flag: 'US',
  });
  assert.equal(
    usPred('ais-live-vessels', { flag: 'Russia', country: 'Russia' }),
    false,
    'flag "US" must never false-match "Russia"',
  );
  assert.equal(
    usPred('ais-live-vessels', { country: 'United States' }),
    true,
    'flag "US" matches "United States"',
  );
  assert.equal(
    usPred('ais-live-vessels', { flagCode: 'US' }),
    true,
    'flag "US" matches exact ISO code "US"',
  );
});

test('polar radius circle matches across opposite longitudes near the pole', () => {
  const polarPred = buildSpotlightPredicate({
    layers: ['flights'],
    region: { center: { lat: 88, lon: 0 }, radiusKm: 250 },
  });
  // 88N 0E -> 89.9N 180E is ~233.5 km over the North Pole.
  assert.equal(polarPred('flights', { lat: 89.9, lon: 180 }), true);
  // 88N 0E -> 85N 0E is ~333.6 km.
  assert.equal(polarPred('flights', { lat: 85, lon: 0 }), false);
});

test('clearSpotlightLayerCount clears a disabled layer count and notifies listeners', () => {
  applySpotlight({
    mode: 'spotlight',
    layers: ['flights', 'military'],
    aircraftClass: 'helicopter',
    label: 'Helicopters',
  });
  beginSpotlightReconcile('flights');
  spotlightVisit('flights', 'f1', { aircraftClass: 'helicopter' });
  spotlightVisit('flights', 'f2', { aircraftClass: 'helicopter' });
  endSpotlightReconcile('flights');

  beginSpotlightReconcile('military');
  spotlightVisit('military', 'm1', { aircraftClass: 'helicopter' });
  endSpotlightReconcile('military');
  assert.equal(getSpotlightLiveCount(), 3);

  let notifiedCount = -1;
  const unsub = subscribeSpotlightCount((s) => {
    notifiedCount = s.matchCount;
  });
  clearSpotlightLayerCount('flights');
  unsub();
  assert.equal(getSpotlightLiveCount(), 1);
  assert.equal(notifiedCount, 1);
});

test('multi-family spotlight scopes aircraft and vessel predicates to their own layers and supports maxMagnitude', () => {
  const mixedPred = buildSpotlightPredicate({
    layers: ['military', 'ais-live-vessels'],
    militaryOnly: true,
    vesselCategory: 'military',
    region: { bbox: [118, 21, 124, 26] },
  });
  assert.equal(
    mixedPred('military', { military: true, lat: 23.5, lon: 121 }),
    true,
    'military aircraft in Taiwan matches multi-family military+naval spotlight',
  );
  assert.equal(
    mixedPred('ais-live-vessels', { type: '35', lat: 23.5, lon: 121 }),
    true,
    'naval vessel in Taiwan matches multi-family military+naval spotlight',
  );
  assert.equal(
    mixedPred('ais-live-vessels', { type: '70', lat: 23.5, lon: 121 }),
    false,
    'civilian cargo vessel does not match naval vesselCategory',
  );
  assert.equal(
    mixedPred('military', { military: true, lat: 40, lon: -74 }),
    false,
    'military aircraft outside Taiwan bbox does not match',
  );

  const lt4 = buildSpotlightPredicate({
    layers: ['earthquakes'],
    maxMagnitude: 4,
    maxMagnitudeExclusive: true,
  });
  assert.equal(lt4('earthquakes', { mag: 3.9 }), true);
  assert.equal(lt4('earthquakes', { mag: 4.0 }), false);

  const filterLt4 = buildSpotlightPredicate({
    layers: ['earthquakes'],
    filters: [{ field: 'magnitude', op: 'lt', value: 4 }],
  });
  assert.equal(filterLt4('earthquakes', { mag: 3.5 }), true);
  assert.equal(filterLt4('earthquakes', { mag: 4.2 }), false);
});

test('FIRMS MW/FRP spotlight predicates and fires/active-fires layer canonicalization', () => {
  clearSpotlight();
  const lt2 = buildSpotlightPredicate({
    layers: ['fires'],
    maxFrpMw: 2,
    maxFrpExclusive: true,
  });
  assert.equal(lt2('firms', { frp: 0.7 }), true);
  assert.equal(lt2('local-firms', { frp: 1.9 }), true);
  assert.equal(lt2('local-firms', { frp: 2.0 }), false);
  assert.equal(lt2('local-firms', { frp: 3.1 }), false);

  const gt10 = buildSpotlightPredicate({
    layers: ['active-fires'],
    minFrpMw: 10,
    minFrpExclusive: true,
  });
  assert.equal(gt10('local-firms', { frp: 30 }), true);
  assert.equal(gt10('local-firms', { frp: 10 }), false);
  assert.equal(gt10('firms', { frp: 10.1 }), true);

  setSpotlight({
    mode: 'exclude',
    layers: ['fires'],
    spec: { maxFrpMw: 2, maxFrpExclusive: true },
    predicate: lt2,
    label: 'Fires <2 MW',
  });
  assert.deepEqual(getSpotlightState().layers, ['firms']);
  assert.equal(layerMatchesSpotlightTarget('local-firms'), true);
  assert.equal(layerMatchesSpotlightTarget('firms'), true);
  assert.equal(
    isSpotlightHidden('local-firms', 'FIRE-00001', { frp: 0.6 }),
    true,
  );
  assert.equal(
    isSpotlightHidden('local-firms', 'FIRE-00002', { frp: 3.1 }),
    false,
  );
  // Canonicalization of 'local-firms' -> 'firms' in endSpotlightReconcile / clearSpotlightLayerCount
  beginSpotlightReconcile('local-firms');
  spotlightVisit('local-firms', 'FIRE-00001', { frp: 0.6 });
  endSpotlightReconcile('local-firms');
  assert.equal(getSpotlightLiveCount(), 1);
  clearSpotlightLayerCount('firms');
  assert.equal(getSpotlightLiveCount(), 0);
  clearSpotlight();
});

test('SPOTLIGHT_MATCH constants and isSpotlightHighlighted apply ONLY in spotlight mode', () => {
  assert.equal(SPOTLIGHT_MATCH_COLOR_CSS, '#3bff7a');
  assert.ok(Object.isFrozen(SPOTLIGHT_MATCH_RGBA));
  assert.deepEqual(
    [...SPOTLIGHT_MATCH_RGBA],
    [59 / 255, 255 / 255, 122 / 255, 1],
  );
  assert.equal(SPOTLIGHT_MATCH_SCALE_FACTOR, 1.12);

  // Inactive -> never highlighted
  assert.equal(
    isSpotlightHighlighted('flights', 'a1', { callsign: 'DAL1' }),
    false,
  );

  // Active in spotlight mode -> matches on targeted layer only
  setSpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    spec: { operator: 'Delta' },
    label: 'Delta flights',
  });
  assert.equal(
    isSpotlightHighlighted('flights', 'a1', { callsign: 'DAL123' }),
    true,
  );
  assert.equal(
    isSpotlightHighlighted('flights', 'a2', { callsign: 'UAL456' }),
    false,
  );
  assert.equal(
    isSpotlightHighlighted('ais-live-vessels', 'v1', { callsign: 'DAL123' }),
    false,
  );

  // Isolate and exclude modes -> NEVER tint/highlight (non-matches are hidden)
  setSpotlight({
    mode: 'isolate',
    layers: ['flights'],
    spec: { operator: 'Delta' },
    label: 'Delta flights',
  });
  assert.equal(
    isSpotlightHighlighted('flights', 'a1', { callsign: 'DAL123' }),
    false,
  );

  setSpotlight({
    mode: 'exclude',
    layers: ['flights'],
    spec: { operator: 'Delta' },
    label: 'Delta flights',
  });
  assert.equal(
    isSpotlightHighlighted('flights', 'a1', { callsign: 'DAL123' }),
    false,
  );

  clearSpotlight();
  assert.equal(
    isSpotlightHighlighted('flights', 'a1', { callsign: 'DAL123' }),
    false,
  );
});

test('toLonLatInto matches toLonLatH across sea level, flight, LEO, and GEO altitudes', () => {
  const samples = [
    { lon: -73.7781, lat: 40.6413, height: 10_500 }, // JFK FL345
    { lon: 56.25, lat: 26.55, height: 0 }, // Strait of Hormuz sea level
    { lon: 179.95, lat: -33.86, height: 420_000 }, // Antimeridian LEO
    { lon: -122.42, lat: 37.77, height: 35_786_000 }, // GEO satellite
    { lon: 12.34, lat: 89.5, height: 800_000 }, // Near North Pole
    { lon: -45.0, lat: -89.5, height: 12_000 }, // Near South Pole
  ];
  const out = new LonLat();
  for (const s of samples) {
    const ecef = fromDegrees(s.lon, s.lat, s.height);
    const ref = toLonLatH(ecef);
    toLonLatInto(ecef, out);
    assert.ok(
      Math.abs(out.lon - ref.lon) < 1e-6,
      `lon mismatch for ${JSON.stringify(s)}: ${out.lon} vs ${ref.lon}`,
    );
    assert.ok(
      Math.abs(out.lat - ref.lat) < 1e-6,
      `lat mismatch for ${JSON.stringify(s)}: ${out.lat} vs ${ref.lat}`,
    );
  }
  toLonLatInto({ x: 0, y: 0, z: 0 }, out);
  assert.ok(Number.isNaN(out.lon) && Number.isNaN(out.lat));
});

test('vessel detection objects with type="SEA" and shipType="tanker" match tanker spotlight + region', () => {
  const hormuzPolygon = [
    [
      [54.5, 25.0],
      [57.5, 25.0],
      [57.5, 27.5],
      [54.5, 27.5],
      [54.5, 25.0],
    ],
  ];
  setSpotlight({
    mode: 'spotlight',
    layers: ['ais-live-vessels'],
    spec: {
      vesselCategory: 'tankers',
      region: { polygons: hormuzPolygon },
    },
    label: 'Tankers in Strait of Hormuz',
  });

  const tankerDetectable = {
    sourceId: 'mmsi:477123456',
    id: 'SEA OPERA',
    type: 'SEA',
    shipType: 'tanker',
    typeBroad: 'tanker',
    mmsi: '477123456',
    flagCode: 'HK',
    lat: 26.4,
    lon: 56.2,
  };
  const cargoDetectable = {
    sourceId: 'mmsi:351999888',
    id: 'CARGO KING',
    type: 'SEA',
    shipType: 'cargo',
    typeBroad: 'cargo',
    mmsi: '351999888',
    flagCode: 'PA',
    lat: 26.4,
    lon: 56.2,
  };
  const tankerOutside = {
    ...tankerDetectable,
    sourceId: 'mmsi:477123457',
    lat: 20.0,
    lon: 65.0,
  };

  assert.equal(
    isSpotlightMatch(
      'ais-live-vessels',
      tankerDetectable.sourceId,
      tankerDetectable,
    ),
    true,
  );
  assert.equal(
    isSpotlightHighlighted(
      'ais-live-vessels',
      tankerDetectable.sourceId,
      tankerDetectable,
    ),
    true,
  );
  assert.equal(
    isSpotlightMatch(
      'ais-live-vessels',
      cargoDetectable.sourceId,
      cargoDetectable,
    ),
    false,
  );
  assert.equal(
    isSpotlightMatch('ais-live-vessels', tankerOutside.sourceId, tankerOutside),
    false,
  );
});

test('reconciled spotlight parity holds across all 6 layers x 3 modes even on slimmed detectable records', () => {
  const layerFixtures = [
    {
      layerId: 'flights',
      spec: { layers: ['flights'], operator: 'Delta', label: 'Delta' },
      matchId: 'a10001',
      missId: 'a10002',
      matchFull: { callsign: 'DAL101', lat: 33.6, lon: -84.4 },
      missFull: { callsign: 'UAL202', lat: 33.6, lon: -84.4 },
      slimStub: { id: 'STUB' },
    },
    {
      layerId: 'military',
      spec: {
        layers: ['military'],
        aircraftClass: 'helicopter',
        label: 'Military helis',
      },
      matchId: 'ae0001',
      missId: 'ae0002',
      matchFull: {
        military: true,
        aircraftClass: 'helicopter',
        typeCode: 'H60',
      },
      missFull: { military: true, aircraftClass: 'fighter', typeCode: 'F16' },
      slimStub: { id: 'STUB' },
    },
    {
      layerId: 'ais-live-vessels',
      spec: {
        layers: ['ais-live-vessels'],
        vesselCategory: 'tanker',
        label: 'Tankers',
      },
      matchId: 'vessel-1',
      matchAlias: '477111222',
      missId: 'vessel-2',
      missAlias: '351333444',
      matchFull: { shipType: 'tanker', mmsi: '477111222' },
      missFull: { shipType: 'cargo', mmsi: '351333444' },
      slimStub: { type: 'SEA' },
    },
    {
      layerId: 'satellites',
      spec: {
        layers: ['satellites'],
        query: 'Starlink',
        label: 'Starlink',
      },
      matchId: '44713',
      missId: '25544',
      matchFull: { name: 'STARLINK-1007', noradId: 44713 },
      missFull: { name: 'ISS (ZARYA)', noradId: 25544 },
      slimStub: { type: 'SAT' },
    },
    {
      layerId: 'earthquakes',
      spec: { layers: ['earthquakes'], minMagnitude: 5, label: 'M5+' },
      matchId: 'us7001',
      missId: 'us7002',
      matchFull: { mag: 6.1, lat: 35, lon: 140 },
      missFull: { mag: 3.2, lat: 35, lon: 140 },
      slimStub: { type: 'EQ' },
    },
    {
      layerId: 'local-firms',
      spec: { layers: ['local-firms'], minFrpMw: 20, label: 'Fires >=20 MW' },
      matchId: 'FIRE-00001',
      matchAlias: '34.1000:-118.2000:1700000000000',
      missId: 'FIRE-00002',
      missAlias: '34.2000:-118.3000:1700000000000',
      matchFull: { frp: 45, lat: 34.1, lon: -118.2 },
      missFull: { frp: 5, lat: 34.2, lon: -118.3 },
      slimStub: { type: 'FIRE' },
    },
  ];

  for (const mode of ['spotlight', 'isolate', 'exclude']) {
    for (const fx of layerFixtures) {
      applySpotlight({ ...fx.spec, mode });
      beginSpotlightReconcile(fx.layerId);
      assert.equal(
        spotlightVisit(
          fx.layerId,
          fx.matchId,
          fx.matchFull,
          fx.matchAlias ?? null,
        ),
        true,
        `${fx.layerId}/${mode} match full`,
      );
      assert.equal(
        spotlightVisit(
          fx.layerId,
          fx.missId,
          fx.missFull,
          fx.missAlias ?? null,
        ),
        false,
        `${fx.layerId}/${mode} miss full`,
      );
      endSpotlightReconcile(fx.layerId);

      // Alias keys must never double-count the layer's live match count.
      assert.equal(
        getSpotlightLiveCount(),
        1,
        `${fx.layerId}/${mode} live count stays deduplicated on primary ID`,
      );

      // Reconciled readers must agree with full-record evaluation on BOTH primary
      // and alias IDs, even when given a slim stub missing every predicate field.
      for (const lookupId of [
        fx.matchId,
        ...(fx.matchAlias ? [fx.matchAlias] : []),
      ]) {
        assert.equal(
          isSpotlightReconciledMatch(fx.layerId, lookupId, fx.slimStub),
          mode !== 'exclude',
          `${fx.layerId}/${mode} match parity (${lookupId})`,
        );
        assert.equal(
          isSpotlightReconciledHighlighted(fx.layerId, lookupId, fx.slimStub),
          mode === 'spotlight',
          `${fx.layerId}/${mode} highlight parity (${lookupId})`,
        );
        assert.equal(
          isSpotlightReconciledHidden(fx.layerId, lookupId, fx.slimStub),
          mode === 'exclude',
          `${fx.layerId}/${mode} hide parity (${lookupId})`,
        );
      }

      for (const lookupId of [
        fx.missId,
        ...(fx.missAlias ? [fx.missAlias] : []),
      ]) {
        assert.equal(
          isSpotlightReconciledMatch(fx.layerId, lookupId, fx.slimStub),
          false,
          `${fx.layerId}/${mode} miss parity (${lookupId})`,
        );
        assert.equal(
          isSpotlightReconciledHighlighted(fx.layerId, lookupId, fx.slimStub),
          false,
          `${fx.layerId}/${mode} miss highlight parity (${lookupId})`,
        );
        assert.equal(
          isSpotlightReconciledHidden(fx.layerId, lookupId, fx.slimStub),
          mode === 'isolate',
          `${fx.layerId}/${mode} miss hide parity (${lookupId})`,
        );
      }
    }
  }
});

test('reconciled spotlight updates moving contacts, falls back for unvisited contacts, and clears cleanly', () => {
  applySpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    region: { bbox: [-100, 30, -90, 36] },
    label: 'Texas flights',
  });

  // Pass 1: flight starts outside bbox.
  beginSpotlightReconcile('flights');
  assert.equal(spotlightVisit('flights', 'fl-1', { lat: 40, lon: -95 }), false);
  endSpotlightReconcile('flights');
  assert.equal(
    isSpotlightReconciledMatch('flights', 'fl-1', { lat: 33, lon: -95 }),
    false,
    'reconciled visited ID trusts committed pass until next reconcile',
  );

  // Unvisited brand-new flight arriving between reconciles falls back to live predicate.
  assert.equal(
    isSpotlightReconciledMatch('flights', 'fl-new', { lat: 33, lon: -95 }),
    true,
    'unvisited contact falls back to live predicate without cold-start blink',
  );

  // Pass 2: fl-1 flies into bbox — spotlightVisit ALWAYS evaluates fresh full record.
  beginSpotlightReconcile('flights');
  assert.equal(spotlightVisit('flights', 'fl-1', { lat: 33, lon: -95 }), true);
  endSpotlightReconcile('flights');
  assert.equal(
    isSpotlightReconciledMatch('flights', 'fl-1', { id: 'STUB' }),
    true,
    'updated reconcile pass immediately promotes moving contact',
  );

  // Disabling the layer invalidates committed buffers immediately.
  assert.equal(hasReconciledSpotlight('flights'), true);
  clearSpotlightLayerCount('flights');
  assert.equal(hasReconciledSpotlight('flights'), false);
  assert.equal(
    isSpotlightReconciledMatch('flights', 'fl-1', { id: 'STUB' }),
    false,
    'clearSpotlightLayerCount invalidates stale reconciled IDs',
  );
});

test('reconciled spotlight handles ID-only alias matches, spatial satellites, empty passes, and cross-alias layer names', () => {
  // 1. ID-only matchIdsByLayer with only the FIRMS detection key survives reconcile.
  const detKey = '34.1000:-118.2000:1700000000000';
  setSpotlight({
    mode: 'spotlight',
    layers: ['local-firms'],
    matchIdsByLayer: { 'local-firms': [detKey] },
    label: 'Selected fire',
  });
  beginSpotlightReconcile('local-firms');
  assert.equal(
    spotlightVisit('local-firms', 'FIRE-00001', { frp: 40 }, detKey),
    true,
    'ID-only spotlightVisit checks aliasId when primary ID misses',
  );
  endSpotlightReconcile('local-firms');
  assert.equal(getSpotlightLiveCount(), 1, 'alias match counts primary once');
  assert.equal(
    isSpotlightReconciledMatch('firms', detKey, { type: 'FIRE' }),
    true,
    'cross-alias layer lookup ("firms" vs "local-firms") finds reconciled match',
  );

  // 2. Spatial satellite spotlight stays live-evaluated so catalog records without
  // propagated lat/lon never override in-region propagated coordinates in detection.
  applySpotlight({
    mode: 'spotlight',
    layers: ['satellites'],
    query: 'Starlink',
    region: { bbox: [-105, 35, -95, 45] },
    label: 'Starlink over US',
  });
  beginSpotlightReconcile('satellites');
  // Catalog record has no lat/lon -> spotlightVisit misses on region.
  assert.equal(
    spotlightVisit('satellites', '44713', { name: 'STARLINK-1007' }),
    false,
  );
  endSpotlightReconcile('satellites');
  assert.equal(
    isSpotlightReconciledMatch('satellites', '44713', {
      name: 'STARLINK-1007',
      lat: 40,
      lon: -100,
    }),
    true,
    'spatial satellite spotlight evaluates live propagated coordinates',
  );

  // 3. Empty reconcile pass clears stale committed count and membership.
  applySpotlight({
    mode: 'spotlight',
    layers: ['ais-live-vessels'],
    vesselCategory: 'tanker',
    label: 'Tankers',
  });
  beginSpotlightReconcile('ais-live-vessels');
  spotlightVisit('ais-live-vessels', 'v1', { shipType: 'tanker' }, '477111222');
  endSpotlightReconcile('ais-live-vessels');
  assert.equal(getSpotlightLiveCount(), 1);
  assert.equal(
    isSpotlightReconciledMatch('vessels', '477111222', { type: 'SEA' }),
    true,
  );
  beginSpotlightReconcile('ais-live-vessels');
  endSpotlightReconcile('ais-live-vessels');
  assert.equal(getSpotlightLiveCount(), 0);
  assert.equal(
    isSpotlightReconciledMatch('vessels', '477111222', { type: 'SEA' }),
    false,
  );
});

test('a satellite class Spotlight matches that legend class alone', () => {
  const starlink = buildSpotlightPredicate({
    layers: ['satellites'],
    satelliteClass: 'Starlink',
  });
  assert.equal(starlink('satellites', { satelliteClass: 'starlink' }), true);
  assert.equal(starlink('satellites', { satelliteClass: 'telecom' }), false);
  assert.equal(starlink('satellites', {}), false);
  assert.equal(starlink('flights', { satelliteClass: 'starlink' }), false);
});

test('canonical class names are what the predicate understands', () => {
  assert.equal(canonicalSpotlightAircraftClass(' Helicopters '), 'helicopters');
  assert.equal(canonicalSpotlightAircraftClass('heavy'), 'heavy');
  assert.equal(canonicalSpotlightAircraftClass('zeppelin'), null);
  assert.equal(canonicalSpotlightVesselCategory('Tanker'), 'tankers');
  assert.equal(canonicalSpotlightVesselCategory('coast guard'), 'military');
  assert.equal(canonicalSpotlightVesselCategory('submarine'), null);
  assert.equal(canonicalSpotlightSatelliteClass('DEBRIS'), 'debris');
  assert.equal(canonicalSpotlightSatelliteClass('spy'), null);
  assert.equal(canonicalSpotlightSatelliteClass(7), null);
});

test('group filter matches multi-group satellite records via record.groups', () => {
  const gps = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'group', op: 'eq', value: 'gps-ops' }],
  });
  // First accepted tag was 'visual', while 'gps-ops' is carried in `groups`.
  assert.equal(
    gps('satellites', { group: 'visual', groups: ['visual', 'gps-ops'] }),
    true,
  );
  assert.equal(
    gps('satellites', { group: 'galileo', groups: ['galileo'] }),
    false,
  );
  const notGps = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'group', op: 'neq', value: 'gps-ops' }],
  });
  assert.equal(
    notGps('satellites', { group: 'visual', groups: ['visual', 'gps-ops'] }),
    false,
  );
  assert.equal(
    notGps('satellites', { group: 'galileo', groups: ['galileo'] }),
    true,
  );
});

test('field-accessor parity: Spotlight on raw render records matches Analyst on mapped records for every manifest field', async () => {
  const mapVesselAnalystRecord =
    aisLiveVesselsLayer.testing.parts.queries.mapAnalystRecord;
  const mapFirmsAnalystRecord = createFirmsModel({
    layerState: { glowSpriteCache: new Map() },
    services: { anchors: { fireAnchorHeight: () => 0 } },
    parts: {},
  }).mapAnalystRecord;

  const t1 = Date.UTC(2026, 4, 1, 10, 0, 0);
  const t2 = Date.UTC(2026, 4, 1, 14, 0, 0);
  const sqk = (squawk, kind) => ({
    severity: 'emergency',
    kind,
    source: 'squawk',
    squawk,
  });
  const rte = (o, d) => ({ origin: { code: o }, destination: { code: d } });
  const ship = (id, mmsi, name, speed, course, type, destination) => ({
    id,
    mmsi,
    name,
    lat: 26.5,
    lon: 56.3,
    speed,
    course,
    type,
    destination,
  });
  const sat = (id, noradId, altitudeM, speedMps, group) => ({
    id,
    noradId,
    name: id,
    lat: 48,
    lon: 10,
    altitudeM,
    speedMps,
    satelliteClass: group,
    group,
  });
  const eq = (usgsId, mag, depthKm, time, place) => ({
    usgsId,
    mag,
    depthKm,
    lat: 36,
    lon: 140,
    time,
    place,
  });
  const fire = (index, frp, confidence, satellite, sensor, acqMs) => ({
    index,
    lat: 38,
    lon: 23,
    frp,
    confidence,
    satellite,
    sensor,
    acqMs,
  });

  const fixtures = {
    flights: {
      raw: [
        {
          id: 'DAL101',
          icao24: 'a11111',
          callsign: 'DAL101',
          rawLat: 37.6,
          rawLon: -122.4,
          altitude: 10_500,
          velocity: 245,
          verticalRate: 5.5,
          true_track: 270,
          originCountry: 'United States',
          airline: 'Delta Air Lines',
          klass: 'airliner',
          military: false,
          onGround: false,
          squawk: '7700',
          emergency: sqk('7700', 'general'),
          lastContactEpochMs: t2,
          route: rte('KSFO', 'KJFK'),
        },
        {
          id: 'UAL202',
          icao24: 'a22222',
          callsign: 'UAL202',
          rawLat: 37.7,
          rawLon: -122.3,
          altitude: 0,
          velocity: 12,
          verticalRate: 0,
          true_track: 90,
          originCountry: 'Canada',
          airline: 'United Airlines',
          klass: 'helicopter',
          military: true,
          onGround: true,
          squawk: '1200',
          emergency: null,
          lastContactEpochMs: t1,
          route: rte('CYYZ', 'KORD'),
        },
      ],
      map: (r) =>
        mapFlightAnalystRecord(r.icao24, r, {
          military: r.military,
          routeOk: true,
        }),
      filters: [
        ['altitudeM', 'gt', 5000],
        ['speedMps', 'gt', 100],
        ['verticalRateMps', 'gt', 1],
        ['heading', 'gt', 180],
        ['callsign', 'contains', 'DAL'],
        ['icao24', 'eq', 'a11111'],
        ['originCountry', 'eq', 'United States'],
        ['flag', 'eq', 'US'],
        ['operator', 'eq', 'Delta'],
        ['aircraftClass', 'eq', 'helicopters'],
        ['military', 'eq', true],
        ['onGround', 'eq', true],
        ['squawk', 'eq', '7700'],
        ['emergency', 'eq', true],
        ['emergencyKind', 'eq', 'general'],
        ['emergencySource', 'eq', 'squawk'],
        ['emergencyBroadcast', 'contains', '7700'],
        ['lastContactAtMs', 'gt', t1 + 1000],
        ['routeOrigin', 'eq', 'KSFO'],
        ['routeDestination', 'eq', 'KJFK'],
      ],
    },
    military: {
      raw: [
        {
          id: 'RCH01',
          icao24: 'ae1111',
          callsign: 'RCH01',
          rawLat: 38.9,
          rawLon: -77.0,
          altitudeFt: 32_000,
          speedMps: 230,
          verticalRateMps: -2.5,
          track: 45,
          originCountry: null,
          operator: 'USAF',
          klass: 'fastjet',
          onGround: false,
          squawk: '7600',
          emergency: sqk('7600', 'nordo'),
          lastContactEpochMs: t2,
        },
        {
          id: 'PAT02',
          icao24: 'ae2222',
          callsign: 'PAT02',
          rawLat: 38.8,
          rawLon: -77.1,
          altitudeFt: 0,
          groundAltitudeM: 120,
          speedMps: 40,
          verticalRateMps: 0,
          track: 220,
          originCountry: null,
          operator: 'US Army',
          klass: 'helicopter',
          onGround: true,
          squawk: '1200',
          emergency: null,
          lastContactEpochMs: t1,
        },
      ],
      map: (r) => mapMilitaryAnalystRecord(r.icao24, r),
      filters: [
        ['altitudeM', 'gt', 5000],
        ['speedMps', 'gt', 100],
        ['verticalRateMps', 'lt', 0],
        ['heading', 'lt', 90],
        ['callsign', 'contains', 'RCH'],
        ['icao24', 'eq', 'ae1111'],
        ['originCountry', 'eq', 'US'],
        ['flag', 'eq', 'US'],
        ['operator', 'contains', 'USAF'],
        ['aircraftClass', 'eq', 'fighter'],
        ['military', 'eq', true],
        ['onGround', 'eq', true],
        ['squawk', 'eq', '7600'],
        ['emergency', 'eq', true],
        ['emergencyKind', 'eq', 'nordo'],
        ['emergencySource', 'eq', 'squawk'],
        ['emergencyBroadcast', 'contains', 'radio failure'],
        ['lastContactAtMs', 'gt', t1 + 1000],
      ],
    },
    'ais-live-vessels': {
      raw: [
        ship('v1', '273456789', 'NEVA SPIRIT', 14.5, 115, '80', 'FUJAIRAH'),
        ship('v2', '353136000', 'EVER GIVEN', 8.2, 295, 'Cargo', 'ROTTERDAM'),
        // SART beacon carries shipType 'Cargo' but projects vesselCategory 'service'.
        ship('b1', '970123456', 'SART', 0, 0, 'Cargo', 'SART'),
        // No type reported, in the feed's words, as a code, and with a hull length.
        {
          ...ship('u1', '244123456', 'STIL', 0, 200, 'Unspecified', null),
          length: 40,
        },
        { ...ship('u2', '244123457', 'WIT', 0, 200, null, null), length: 399 },
        // A type no rule places is other, but it is a type.
        ship('o1', '244123458', 'MYSTERY', 0, 200, 'Mystery Hull', null),
      ],
      map: (r) => mapVesselAnalystRecord(r),
      filters: [
        ['speedKts', 'gt', 10],
        ['courseDeg', 'lt', 180],
        ['name', 'contains', 'NEVA'],
        ['mmsi', 'eq', '273456789'],
        ['shipType', 'contains', 'Cargo'],
        ['vesselCategory', 'eq', 'tankers'],
        ['vesselCategory', 'eq', 'cargo', ['EVER GIVEN']],
        ['vesselCategory', 'eq', 'service', ['SART']],
        ['vesselCategory', 'eq', 'other', ['STIL', 'WIT', 'MYSTERY']],
        ['vesselCategory', 'eq', 'unspecified', ['STIL', 'WIT']],
        ['lengthM', 'gte', 100, ['WIT']],
        ['flag', 'eq', 'Russian'],
        ['destination', 'eq', 'FUJAIRAH'],
      ],
    },
    satellites: {
      raw: [
        sat('STARLINK-1007', 44713, 550_000, 7580, 'starlink'),
        sat('ISS (ZARYA)', 25544, 420_000, 7660, 'stations'),
      ],
      map: (r) => mapSatelliteAnalystRecord(r),
      filters: [
        ['altitudeM', 'gt', 500_000],
        ['speedMps', 'gt', 7600],
        ['name', 'contains', 'STARLINK'],
        ['noradId', 'eq', '44713'],
        ['satelliteClass', 'eq', 'stations'],
        ['group', 'eq', 'starlink'],
      ],
    },
    earthquakes: {
      raw: [
        eq('us7000a', 5.8, 42, t2, 'Honshu, Japan'),
        eq('us7000b', 2.9, 10, t1, 'Izu, Japan'),
      ],
      map: (r, idx) => mapEarthquakeAnalystRecord(r, idx),
      filters: [
        ['magnitude', 'gte', 5],
        ['depthKm', 'gt', 20],
        ['place', 'contains', 'Honshu'],
        ['timeMs', 'gt', t1 + 1000],
      ],
    },
    'local-firms': {
      raw: [
        fire(1, 48.5, 0.9, 'N20', 'VIIRS', t2),
        fire(2, 8.0, 0.4, '', 'MODIS', t1),
      ],
      map: (r) => mapFirmsAnalystRecord(r),
      filters: [
        ['frp', 'gt', 20],
        ['confidence', 'gte', 0.8],
        ['satellite', 'eq', 'MODIS'],
        ['sensor', 'eq', 'VIIRS'],
        ['acqTime', 'gt', t1 + 1000],
      ],
    },
  };

  for (const [layerId, fixture] of Object.entries(fixtures)) {
    const manifestEntry = VOICE_LAYER_MANIFEST.find(
      (entry) => entry.id === layerId,
    );
    assert.ok(manifestEntry?.query?.fields, `${layerId} manifest entry`);
    const declaredFields = Object.keys(manifestEntry.query.fields).sort();
    const testedFields = [
      ...new Set(fixture.filters.map(([field]) => field)),
    ].sort();
    assert.deepEqual(
      testedFields,
      declaredFields,
      `${layerId} parity fixture must cover every manifest query field`,
    );

    const mapped = fixture.raw.map((r, i) => fixture.map(r, i));
    const engine = createAnalystEngine({
      getRecords: (key) => (key === layerId ? mapped : []),
    });

    for (const [field, op, value, expectedIds] of fixture.filters) {
      const filter = { field, op, value };
      const pred = buildSpotlightPredicate({
        layers: [layerId],
        filters: [filter],
      });
      const rawMatchedIds = fixture.raw
        .map((r, i) => ({ raw: r, mappedId: mapped[i].id }))
        .filter(({ raw }) => pred(layerId, raw))
        .map(({ mappedId }) => mappedId);
      const mappedSpotlightIds = mapped
        .filter((row) => pred(layerId, row))
        .map((row) => row.id);
      const analystResult = await engine.query({
        layers: [layerId],
        scope: { kind: 'anywhere' },
        filters: [filter],
        limit: 50,
      });
      assert.equal(analystResult.ok, true, `${layerId}.${field}`);
      const analystIds = analystResult.items.map((item) => item.id);
      if (expectedIds) {
        assert.deepEqual(
          analystIds,
          expectedIds,
          `${layerId}.${field}=${value}: explicit membership`,
        );
      }
      assert.deepEqual(
        rawMatchedIds,
        analystIds,
        `${layerId}.${field}=${value}: raw Spotlight predicate must match Analyst`,
      );
      assert.deepEqual(
        mappedSpotlightIds,
        analystIds,
        `${layerId}.${field}=${value}: mapped Spotlight predicate must match Analyst`,
      );
    }
  }
});

test('getSpotlightClock names the clock an ageHours predicate reads, and null for one that reads none', (t) => {
  const age = {
    layers: ['firms'],
    filters: [{ field: 'ageHours', op: 'lt', value: 1 }],
  };
  const clockNow = () => 100;
  applySpotlight({ ...age, clockNow });
  assert.equal(getSpotlightClock(), clockNow);

  applySpotlight(age);
  t.mock.method(Date, 'now', () => 42);
  assert.equal(getSpotlightClock()(), 42);

  applySpotlight({ ...age, referenceTimeMs: 100 });
  assert.equal(getSpotlightClock(), null);
  applySpotlight({
    layers: ['firms'],
    filters: [{ field: 'frp', op: 'gt', value: 1 }],
  });
  assert.equal(getSpotlightClock(), null);

  applySpotlight(age);
  clearSpotlight();
  assert.equal(getSpotlightClock(), null);
});

test('ageHours earthquake spotlight predicate derives age from event time and shared clock', () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const pred = buildSpotlightPredicate({
    layers: ['earthquakes'],
    filters: [{ field: 'ageHours', op: 'lte', value: 4 }],
    clockNow: () => nowMs,
  });
  assert.equal(
    pred('earthquakes', { id: 'eq-recent', time: nowMs - 2 * 3_600_000 }),
    true,
  );
  assert.equal(
    pred('earthquakes', { id: 'eq-old', time: nowMs - 10 * 3_600_000 }),
    false,
  );
});

test('multi-value OR text filters match WorldView/LEGION, Planet fleet, neq NOR, and fail closed on invalid arrays', async () => {
  // WorldView / Vantor OR predicate matches both WORLDVIEW and LEGION 1..6
  const wvPred = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [
      { field: 'name', op: 'contains', value: ['WORLDVIEW', 'LEGION'] },
    ],
  });
  assert.equal(wvPred('satellites', { name: 'WORLDVIEW-3 (WV-3)' }), true);
  assert.equal(wvPred('satellites', { name: 'LEGION 1' }), true);
  assert.equal(wvPred('satellites', { name: 'LEGION 6' }), true);
  assert.equal(wvPred('satellites', { name: 'SENTINEL-2A' }), false);

  // Planet fleet OR predicate
  const planetPred = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [
      {
        field: 'name',
        op: 'contains',
        value: ['FLOCK', 'DOVE', 'SKYSAT', 'PELICAN', 'TANAGER', 'PLANET'],
      },
    ],
  });
  for (const name of [
    'FLOCK 4Y-12',
    'SUPERDOVE-1',
    'SKYSAT-C19',
    'PELICAN-2',
    'TANAGER-1',
    'PLANET-DEMO',
  ]) {
    assert.equal(planetPred('satellites', { name }), true, name);
  }
  assert.equal(planetPred('satellites', { name: 'STARLINK-1001' }), false);

  // neq requires present field unequal to EVERY member (NOR semantics)
  const neqPred = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'name', op: 'neq', value: ['LEGION 1', 'LEGION 2'] }],
  });
  assert.equal(neqPred('satellites', { name: 'LEGION 1' }), false);
  assert.equal(neqPred('satellites', { name: 'LEGION 2' }), false);
  assert.equal(neqPred('satellites', { name: 'LEGION 3' }), true);
  assert.equal(neqPred('satellites', {}), false);

  // Secondary group parity between Spotlight and Analyst
  const satRows = [
    {
      id: 'WV3',
      name: 'WORLDVIEW-3',
      group: 'visual',
      groups: ['visual', 'resource'],
      satelliteClass: 'imaging',
      lat: 10,
      lon: 10,
    },
    {
      id: 'L1',
      name: 'LEGION 1',
      group: 'resource',
      groups: ['resource'],
      satelliteClass: 'imaging',
      lat: 11,
      lon: 11,
    },
    {
      id: 'S2A',
      name: 'SENTINEL-2A',
      group: 'resource',
      groups: ['resource'],
      satelliteClass: 'imaging',
      lat: 12,
      lon: 12,
    },
  ];
  const groupOrPred = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'group', op: 'eq', value: ['resource', 'planet'] }],
  });
  assert.deepEqual(
    satRows.filter((r) => groupOrPred('satellites', r)).map((r) => r.id),
    ['WV3', 'L1', 'S2A'],
  );

  // Analyst engine parity for array filters + secondary groups
  const { createAnalystEngine } = await import('./analystEngine.js');
  const engine = createAnalystEngine({
    getRecords: () => satRows,
    getViewContext: () => ({ lat: 10, lon: 10, viewRadiusKm: 1000 }),
  });
  const res = await engine.query({
    layers: ['satellites'],
    scope: { kind: 'anywhere' },
    filters: [
      { field: 'name', op: 'contains', value: ['WORLDVIEW', 'LEGION'] },
    ],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.items.map((i) => i.id).sort(), ['L1', 'WV3']);

  // Fail closed on empty, blank, nested, mixed-type, or oversized (>16) arrays
  for (const badVal of [
    [],
    [''],
    ['   '],
    [['WORLDVIEW']],
    ['WORLDVIEW', 42],
    Array.from({ length: 17 }, (_, i) => `SAT-${i}`),
  ]) {
    const badPred = buildSpotlightPredicate({
      layers: ['satellites'],
      filters: [{ field: 'name', op: 'contains', value: badVal }],
    });
    assert.equal(
      badPred('satellites', { name: 'WORLDVIEW-3' }),
      false,
      `invalid array ${JSON.stringify(badVal)} must fail closed`,
    );
  }
});

test('expanded aircraft class synonyms, free-text fallback order, and military typeCode bridge', () => {
  const biz = { id: 'b1', typeCode: 'GLF6', callsign: 'N650GA' };
  const heli = { id: 'h1', typeCode: 'EC35', callsign: 'MED1' };
  const jet = { id: 'f1', type: 'F16', callsign: 'VIPER1', military: true };
  const tanker = { id: 'k1', type: 'K35R', callsign: 'RCH10', military: true };
  const uav = { id: 'u1', type: 'MQ9', callsign: 'REAP1', military: true };

  for (const q of [
    'show me all private jets',
    'private jets',
    'business flights',
    'business jets',
  ]) {
    const pred = buildSpotlightPredicate({ layers: ['flights'], query: q });
    assert.equal(pred('flights', biz), true, q);
    assert.equal(pred('flights', heli), false, q);
  }

  const rotorPred = buildSpotlightPredicate({
    layers: ['flights'],
    aircraftClass: 'rotorcraft',
  });
  assert.equal(rotorPred('flights', heli), true);
  assert.equal(rotorPred('flights', biz), false);

  const fighterPred = buildSpotlightPredicate({
    layers: ['military', 'flights'],
    aircraftClass: 'fighter jets',
  });
  assert.equal(fighterPred('military', jet), true);
  assert.equal(fighterPred('military', tanker), false);

  const dronePred = buildSpotlightPredicate({
    layers: ['military', 'flights'],
    aircraftClass: 'drones',
  });
  assert.equal(dronePred('military', uav), true);
  assert.equal(dronePred('military', jet), false);

  const tankerPred = buildSpotlightPredicate({
    layers: ['military'],
    filters: [{ field: 'typeCode', op: 'eq', value: ['K35R', 'KC46', 'IL78'] }],
  });
  assert.equal(tankerPred('military', tanker), true);
  assert.equal(tankerPred('military', jet), false);
});

test('prepareBboxArea handles polar, antimeridian, and >180-degree regions accurately', async () => {
  const { prepareBboxArea, pointInPreparedArea } =
    await import('./areaGeometry.js');
  // Arctic polar cap: [-180, 66, 180, 90]
  const arctic = prepareBboxArea([-180, 66, 180, 90]);
  assert.equal(pointInPreparedArea(arctic, 78, 15), true);
  assert.equal(pointInPreparedArea(arctic, 89.5, -120), true);
  assert.equal(pointInPreparedArea(arctic, 60, 15), false);

  // Pacific crossing antimeridian: [120, -50, -70, 60]
  const pacific = prepareBboxArea([120, -50, -70, 60]);
  assert.equal(pacific.crossesAntimeridian, true);
  assert.equal(pointInPreparedArea(pacific, 21, -157), true); // Hawaii
  assert.equal(pointInPreparedArea(pacific, 35, 145), true); // East of Japan
  assert.equal(pointInPreparedArea(pacific, 0, 180), true); // Dateline
  assert.equal(pointInPreparedArea(pacific, 40, 0), false); // Greenwich / Europe

  // Wide >180-degree non-crossing span: [-130, 0, 130, 60] (260° wide, includes Greenwich)
  const wide = prepareBboxArea([-130, 0, 130, 60]);
  assert.equal(wide.crossesAntimeridian, false);
  assert.equal(pointInPreparedArea(wide, 51.5, 0), true); // Greenwich
  assert.equal(pointInPreparedArea(wide, 20, 179), false); // Pacific
  assert.equal(pointInPreparedArea(wide, 20, -179), false); // Pacific
});

test('Astra post-build parity: numeric array filters fail closed & analystEngine accepts typeCode on flights/military', async () => {
  const { validateAnalystSpec } = await import('./analystEngine.js');

  // Numeric fields must never accept array string values (even with neq).
  const badMagNeq = buildSpotlightPredicate({
    layers: ['earthquakes'],
    filters: [{ field: 'magnitude', op: 'neq', value: ['5'] }],
  });
  assert.equal(badMagNeq('earthquakes', { id: 'q1', magnitude: 6.2 }), false);
  assert.equal(badMagNeq('earthquakes', { id: 'q2', magnitude: 5.0 }), false);

  const badAltEq = buildSpotlightPredicate({
    layers: ['flights'],
    filters: [{ field: 'altitudeM', op: 'eq', value: ['10000'] }],
  });
  assert.equal(badAltEq('flights', { id: 'f1', altitudeM: 10000 }), false);

  // Analyst engine accepts typeCode text filter (single or array) on flights & military
  // without UNKNOWN_FIELD, matching Spotlight & viewCodec parity.
  const validFlights = validateAnalystSpec(
    {
      filters: [{ field: 'typeCode', op: 'eq', value: ['A320', 'B738'] }],
    },
    ['flights'],
  );
  assert.equal(validFlights.refusal, undefined);
  assert.equal(validFlights.spec.filters[0].field, 'typeCode');

  const validMilitary = validateAnalystSpec(
    {
      filters: [{ field: 'typeCode', op: 'eq', value: ['K35R', 'KC46'] }],
    },
    ['military'],
  );
  assert.equal(validMilitary.refusal, undefined);

  // Non-aircraft layers still reject typeCode cleanly.
  const invalidQuakes = validateAnalystSpec(
    { filters: [{ field: 'typeCode', op: 'eq', value: ['A320'] }] },
    ['earthquakes'],
  );
  assert.equal(invalidQuakes.refusal?.code, 'UNKNOWN_FIELD');
});

test('a Spotlight altitude filter does not read an unknown altitude as 0 m', () => {
  const low = buildSpotlightPredicate({
    filters: [{ field: 'altitudeM', op: 'lt', value: 500 }],
  });
  // A civil contact first seen airborne with no barometric report.
  const unknownLive = {
    altitude: null,
    renderAltitudeM: 10000,
    onGround: false,
  };
  const unknownRow = mapFlightAnalystRecord('abc123', {
    ...unknownLive,
    rawLat: 1,
    rawLon: 1,
  });
  assert.equal(unknownRow.altitudeM, null);
  assert.equal(low('flights', unknownRow), false, 'analyst row');
  assert.equal(low('flights', unknownLive), false, 'live record');
  // A measured zero still matches.
  assert.equal(low('flights', { altitude: 0 }), true);
});

test("a row's record is read only where no committed result answers", () => {
  const region = { center: { lat: 30, lon: -97 }, radiusKm: 100 };
  const near = { lat: 30, lon: -97 };
  const far = { lat: 50, lon: 10 };
  const records = [near, far, near, far];
  // The third and fourth were not visited.
  const ids = ['a', 'b', 'c', 'd'];
  let reads = 0;
  const read = (source, slot) => {
    reads++;
    return source[slot];
  };
  const answers = (layerId) =>
    ids.map((id, slot) => {
      const match = isSpotlightReconciledMatchAt(
        layerId,
        id,
        read,
        records,
        slot,
      );
      const hidden = isSpotlightReconciledHiddenAt(
        layerId,
        id,
        read,
        records,
        slot,
      );
      assert.equal(
        match,
        isSpotlightReconciledMatch(layerId, id, records[slot]),
      );
      assert.equal(
        hidden,
        isSpotlightReconciledHidden(layerId, id, records[slot]),
      );
      return [match, hidden];
    });
  const commit = (layerId) => {
    beginSpotlightReconcile(layerId);
    spotlightVisit(layerId, 'a', near);
    spotlightVisit(layerId, 'b', far);
    endSpotlightReconcile(layerId);
  };
  const readsOf = (layerId) => {
    reads = 0;
    const got = answers(layerId);
    return { got, reads };
  };

  assert.equal(readsOf('flights').reads, 0, 'no spotlight');

  applySpotlight({ mode: 'spotlight', layers: ['flights'], region });
  assert.equal(readsOf('flights').reads, 4, 'nothing committed yet');
  commit('flights');
  assert.deepEqual(readsOf('flights'), {
    got: [
      [true, false],
      [false, false],
      [true, false],
      [false, false],
    ],
    reads: 2,
  });
  assert.equal(readsOf('military').reads, 0, 'a layer it does not target');

  applySpotlight({ mode: 'isolate', layers: ['flights'], region });
  commit('flights');
  assert.deepEqual(readsOf('flights'), {
    got: [
      [true, false],
      [false, true],
      [true, false],
      [false, true],
    ],
    reads: 4,
  });

  // Satellites move past their committed place: always tested live.
  applySpotlight({ mode: 'spotlight', layers: ['satellites'], region });
  commit('satellites');
  [records[0], records[1]] = [far, near];
  assert.deepEqual(readsOf('satellites'), {
    got: [
      [false, false],
      [true, false],
      [true, false],
      [false, false],
    ],
    reads: 4,
  });
});

test('a highlight by ship type matches AIS codes in words and as themselves', () => {
  const ship = { shipType: '80', lat: 1, lon: 1 };
  const passes = (op, value) =>
    buildSpotlightPredicate({ filters: [{ field: 'shipType', op, value }] })(
      'ais-live-vessels',
      ship,
    );
  assert.equal(passes('contains', 'tanker'), true);
  assert.equal(passes('eq', '80'), true);
  assert.equal(passes('neq', '80'), false);
  assert.equal(passes('neq', 'tanker'), false);
  assert.equal(passes('eq', 'cargo'), false);
});

test("a text search reads a ship type, never another layer's own type", () => {
  const search = buildSpotlightPredicate({ query: 'uake' });
  assert.equal(search('earthquakes', { type: 'QUAKE', id: 'a' }), false);
  const tankers = buildSpotlightPredicate({ query: 'tanker' });
  assert.equal(tankers('ais-live-vessels', { shipType: '80', id: 'a' }), true);
});
