// src/data/aircraftClass.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRCRAFT_CATEGORIES,
  AIRCRAFT_CATEGORY_LABELS,
  AIRCRAFT_CLASS_LABELS,
  aircraftCategory,
  classifyAircraft,
  isGroundTransmitter,
  isJetCategory,
  wrongAircraftType,
} from './aircraftClass.js';

test('type-code classification (military layer path)', () => {
  assert.equal(classifyAircraft({ typeCode: 'F16' }), 'fastjet');
  assert.equal(classifyAircraft({ typeCode: 'EC35' }), 'helicopter');
  assert.equal(classifyAircraft({ typeCode: 'B744' }), 'quadjet');
  assert.equal(classifyAircraft({ typeCode: 'B77W' }), 'widebody');
  assert.equal(classifyAircraft({ typeCode: 'C17' }), 'widebody');
  assert.equal(classifyAircraft({ typeCode: 'AT76' }), 'turboprop');
  assert.equal(classifyAircraft({ typeCode: 'C172' }), 'light');
  assert.equal(classifyAircraft({ typeCode: 'b738' }), 'airliner'); // case-insensitive default-jet
});

test('bizjet + uav classes (2026-08-16 Hangar fleet)', () => {
  assert.equal(classifyAircraft({ typeCode: 'C25A' }), 'bizjet');
  assert.equal(classifyAircraft({ typeCode: 'C56X' }), 'bizjet');
  assert.equal(classifyAircraft({ typeCode: 'GLF5' }), 'bizjet');
  assert.equal(classifyAircraft({ typeCode: 'CL60' }), 'bizjet');
  // SF50 Cirrus Vision Jet is a JET — it must NOT fall back to the light/prop class.
  assert.equal(classifyAircraft({ typeCode: 'SF50' }), 'bizjet');
  assert.equal(classifyAircraft({ typeCode: 'MQ9' }), 'uav');
  assert.equal(classifyAircraft({ typeCode: 'Q4' }), 'uav');
  assert.equal(classifyAircraft({ typeCode: 'TB2' }), 'uav');
});

test('category fallback (flights layer path — OpenSky extended int)', () => {
  assert.equal(classifyAircraft({ category: 8 }), 'helicopter');
  assert.equal(classifyAircraft({ category: 6 }), 'widebody');
  assert.equal(classifyAircraft({ category: 7 }), 'fastjet');
  assert.equal(classifyAircraft({ category: 2 }), 'light');
  assert.equal(classifyAircraft({ category: 9 }), 'glider');
  assert.equal(classifyAircraft({ category: 4 }), 'airliner');
});

test('ADS-B emitter string categories', () => {
  assert.equal(classifyAircraft({ category: 'A7' }), 'helicopter');
  assert.equal(classifyAircraft({ category: 'A5' }), 'widebody');
  assert.equal(classifyAircraft({ category: 'A1' }), 'light');
  assert.equal(classifyAircraft({ category: 'B1' }), 'glider');
});

test('typeCode outranks category; unknown → unknown', () => {
  assert.equal(classifyAircraft({ typeCode: 'F18', category: 6 }), 'fastjet');
  // No type and no usable category: the default airliner, as before.
  assert.equal(classifyAircraft({}), 'airliner');
  assert.equal(classifyAircraft({ typeCode: null, category: 0 }), 'airliner');
  assert.equal(classifyAircraft({ typeCode: '', category: 'A0' }), 'airliner');
  // A type in no set with no category to go on is unknown.
  assert.equal(classifyAircraft({ typeCode: 'ZZZZ' }), 'unknown');
  assert.equal(classifyAircraft({ typeCode: 'ZZZZ', category: 0 }), 'unknown');
  assert.equal(AIRCRAFT_CLASS_LABELS.unknown, 'Aircraft');
});

test('a type in no set takes the feed emitter category', () => {
  // A Kodiak (KODI, in no set) sent as light is a light aircraft, not Other.
  assert.equal(classifyAircraft({ typeCode: 'KODI', category: 'A1' }), 'light');
  assert.equal(
    aircraftCategory(classifyAircraft({ typeCode: 'KODI', category: 'A1' })),
    'light',
  );
  assert.equal(
    classifyAircraft({ typeCode: 'ZZZZ', category: 'A7' }),
    'helicopter',
  );
  assert.equal(
    classifyAircraft({ typeCode: 'ZZZZ', category: 'A5' }),
    'widebody',
  );
  assert.equal(
    classifyAircraft({ typeCode: 'ZZZZ', category: 8 }),
    'helicopter',
  );
  // A small or large category names an airliner by weight alone: still
  // unknown for a type in no set (src/data/unlistedTypeOther.test.mjs).
  assert.equal(classifyAircraft({ typeCode: 'ZZZZ', category: 4 }), 'unknown');
  assert.equal(
    classifyAircraft({ typeCode: 'ZZZZ', category: 'A3' }),
    'unknown',
  );
  // A known type still outranks the category.
  assert.equal(classifyAircraft({ typeCode: 'C172', category: 'A5' }), 'light');
});

test('narrow-body jets are airliners, regional jets their own class', () => {
  for (const typeCode of ['A20N', 'A321', 'B38M', 'B752', 'BCS3', 'MD88'])
    assert.equal(classifyAircraft({ typeCode }), 'airliner', typeCode);
  for (const typeCode of ['CRJ9', 'E75L', 'E190', 'E45X', 'E275', 'RJ85'])
    assert.equal(classifyAircraft({ typeCode }), 'regionaljet', typeCode);
  assert.equal(
    AIRCRAFT_CLASS_LABELS.regionaljet,
    AIRCRAFT_CLASS_LABELS.airliner,
  );
});

test('light, turboprop, business-jet and balloon types from a live sample', () => {
  const expected = {
    light: [
      'C402',
      'T210',
      'PA31',
      'P212',
      'T206',
      'PA30',
      'TB20',
      'DV20',
      'PA11',
      'PA22',
      'C140',
      'C77R',
      'BE55',
      'BE95',
      'M7',
      'ERCO',
      'RV12',
      'XL2',
      'WT9',
      'CH7A',
      'CH7B',
      'DHC1',
      'T34P',
      'LNP4',
      'PISI',
      'PIAT',
      'P06T',
      'P208',
      'P68',
      'BN2P',
    ],
    turboprop: ['F406', 'SC7', 'BE9L', 'BE10', 'C27J', 'C30J'],
    bizjet: ['E35L', 'EA50', 'C55B', 'GALX'],
    balloon: ['BALL'],
  };
  for (const [klass, codes] of Object.entries(expected))
    for (const typeCode of codes)
      assert.equal(classifyAircraft({ typeCode }), klass, typeCode);
});

test('lighter-than-air, ultralight and drone emitter categories', () => {
  assert.equal(classifyAircraft({ category: 'B2' }), 'balloon');
  assert.equal(classifyAircraft({ category: 10 }), 'balloon');
  assert.equal(classifyAircraft({ category: 'B4' }), 'light');
  assert.equal(classifyAircraft({ category: 12 }), 'light');
  assert.equal(classifyAircraft({ category: 'B6' }), 'uav');
  assert.equal(classifyAircraft({ category: 14 }), 'uav');
});

test('TWR and GND are ground stations, as GRND is', () => {
  for (const typeCode of ['GRND', 'TWR', 'GND', ' twr '])
    assert.equal(classifyAircraft({ typeCode }), 'station', typeCode);
});

test('ground and test transmitters are ground stations whatever their type', () => {
  for (const callsign of [
    'TXLU00',
    'TXLU13',
    ' txlu7 ',
    'TXP1HAWK',
    'TXP2RUAO',
    'TXP0EKRK',
    'TXPCUZCO',
    'TXPEVA13',
  ])
    for (const typeCode of [null, 'ZVEH', 'GRND', 'A320']) {
      assert.equal(isGroundTransmitter({ callsign }), true, callsign);
      assert.equal(
        classifyAircraft({ typeCode, callsign }),
        'station',
        `${callsign} ${typeCode}`,
      );
    }
  // A test callsign on the ground; the same callsign flying is an aircraft.
  for (const callsign of ['ADSTEST', 'TEST', 'TEST1', 'ADSTEST12']) {
    assert.equal(
      classifyAircraft({ typeCode: 'ZVEH', callsign, onGround: true }),
      'testtransmitter',
      callsign,
    );
    assert.equal(
      classifyAircraft({ typeCode: 'A320', callsign, onGround: false }),
      'airliner',
      callsign,
    );
  }
  // A feed's ground transmitter (readsb C0 adsb_icao_nt on the ground).
  assert.equal(classifyAircraft({ transmitter: true }), 'station');
  assert.equal(
    classifyAircraft({ typeCode: 'ZVEH', transmitter: true }),
    'station',
  );
  // Look-alikes are not transmitters: a TXP callsign of seven characters or
  // fewer is an airline's flight, of nine or more no TXP transmitter's.
  for (const callsign of [
    'TXLU',
    'TXLUX1',
    'TESTA',
    'ATEST',
    'DLH400',
    'TXP123',
    'TXP123A',
    'TXP1HAWK2',
    'ATXP1HAWK',
  ])
    assert.equal(
      isGroundTransmitter({ callsign, onGround: true }),
      false,
      callsign,
    );
});

test('every class falls in one of the seven categories', () => {
  assert.deepEqual(AIRCRAFT_CATEGORIES, [
    'airliners',
    'regional',
    'bizjets',
    'light',
    'helicopters',
    'ground',
    'other',
  ]);
  const expected = {
    airliner: 'airliners',
    widebody: 'airliners',
    quadjet: 'airliners',
    turboprop: 'regional',
    regionaljet: 'regional',
    bizjet: 'bizjets',
    light: 'light',
    helicopter: 'helicopters',
    vehicle: 'ground',
    station: 'ground',
    testtransmitter: 'ground',
    glider: 'other',
    balloon: 'other',
    fastjet: 'other',
    uav: 'other',
    unknown: 'other',
  };
  assert.deepEqual(
    Object.keys(AIRCRAFT_CLASS_LABELS).sort(),
    Object.keys(expected).sort(),
  );
  for (const [klass, category] of Object.entries(expected))
    assert.equal(aircraftCategory(klass), category, klass);
  assert.equal(aircraftCategory(undefined), 'other');
  assert.equal(aircraftCategory('constructor'), 'other');
  for (const category of AIRCRAFT_CATEGORIES)
    assert.ok(AIRCRAFT_CATEGORY_LABELS[category], category);
  // Each category from the classifier end to end.
  const samples = {
    airliners: { typeCode: 'A320' },
    regional: { typeCode: 'AT76' },
    bizjets: { typeCode: 'C56X' },
    light: { typeCode: 'C172' },
    helicopters: { typeCode: 'EC35' },
    ground: { typeCode: 'ZVEH' },
    other: { typeCode: 'F16' },
  };
  for (const [category, record] of Object.entries(samples))
    assert.equal(
      aircraftCategory(classifyAircraft(record)),
      category,
      category,
    );
  assert.equal(aircraftCategory(classifyAircraft({})), 'airliners');
  assert.equal(
    aircraftCategory(classifyAircraft({ typeCode: 'ZZZZ' })),
    'other',
  );
});

test('every class has a label', () => {
  for (const kind of [
    'light',
    'glider',
    'turboprop',
    'airliner',
    'regionaljet',
    'widebody',
    'quadjet',
    'helicopter',
    'fastjet',
    'bizjet',
    'uav',
    'balloon',
    'vehicle',
    'station',
    'testtransmitter',
    'unknown',
  ]) {
    assert.ok(AIRCRAFT_CLASS_LABELS[kind], kind);
  }
});

test('airport vehicles and ground stations class apart from aircraft', () => {
  // A feed's own types, in any case.
  assert.equal(classifyAircraft({ typeCode: 'ZVEH' }), 'vehicle');
  assert.equal(classifyAircraft({ typeCode: ' zveh ' }), 'vehicle');
  assert.equal(classifyAircraft({ typeCode: 'GRND' }), 'station');
  // Emitter categories: surface vehicles, then obstacles.
  assert.equal(classifyAircraft({ category: 'C1' }), 'vehicle');
  assert.equal(classifyAircraft({ category: 'C2' }), 'vehicle');
  for (const category of ['C3', 'C4', 'C5'])
    assert.equal(classifyAircraft({ category }), 'station', category);
  // OpenSky's integer categories for the same.
  assert.equal(classifyAircraft({ category: 16 }), 'vehicle');
  assert.equal(classifyAircraft({ category: 17 }), 'vehicle');
  assert.equal(classifyAircraft({ category: 18 }), 'station');
  // A type code still outranks the category.
  assert.equal(
    classifyAircraft({ typeCode: 'ZVEH', category: 'A3' }),
    'vehicle',
  );
  assert.equal(
    classifyAircraft({ typeCode: 'A320', category: 'C1' }),
    'airliner',
  );
});

test('helicopter types and categories', () => {
  for (const typeCode of ['EC35', 'R44', 'S76', 'H60', 'AS50', 'B407'])
    assert.equal(classifyAircraft({ typeCode }), 'helicopter', typeCode);
  assert.equal(classifyAircraft({ category: 'A7' }), 'helicopter');
  assert.equal(classifyAircraft({ category: 8 }), 'helicopter');
});

test('a small aircraft type the flight proves wrong decides nothing', () => {
  // An airliner whose feed type says glider, at cruise.
  const cruise = { typeCode: 'GLID', speedMps: 246.9, altitudeM: 9982 };
  assert.equal(classifyAircraft({ ...cruise, callsign: 'SAA366' }), 'airliner');
  assert.equal(classifyAircraft({ ...cruise, category: 'A3' }), 'airliner');
  assert.equal(classifyAircraft({ ...cruise, category: 'A5' }), 'widebody');
  assert.equal(classifyAircraft({ ...cruise, category: 6 }), 'widebody');
  assert.equal(classifyAircraft({ ...cruise, category: 'A6' }), 'fastjet');
  assert.equal(classifyAircraft(cruise), 'unknown');
  // A small aircraft's category is no better than its type.
  for (const category of ['A1', 'A2', 'A7', 'B1', 2, 8, 9])
    assert.equal(classifyAircraft({ ...cruise, category }), 'unknown');
  for (const typeCode of ['C172', 'EC35', 'BALL'])
    assert.equal(classifyAircraft({ ...cruise, typeCode }), 'unknown');
  // Found before, now slow and low: still wrong, with the type or without it.
  const landing = { wrongType: 'GLID', speedMps: 70, altitudeM: 900 };
  assert.equal(classifyAircraft({ ...landing, typeCode: 'GLID' }), 'unknown');
  assert.equal(
    classifyAircraft({ ...landing, callsign: 'SAA366' }),
    'airliner',
  );
  // Another small aircraft's type, found since, is no better.
  for (const typeCode of ['EC35', 'C172', 'BALL', 'DISC'])
    assert.equal(classifyAircraft({ ...landing, typeCode }), 'unknown');
  // Any other type decides as it always does.
  assert.equal(classifyAircraft({ ...landing, typeCode: 'A333' }), 'widebody');
});

test('small aircraft at speeds and heights they do fly keep their type', () => {
  const cases = [
    ['a glider', 'glider', 'GLID', 40, 3000],
    ['a glider in high mountain wave', 'glider', 'GLID', 45, 9000],
    [
      'a wave glider with the jet stream behind it',
      'glider',
      'GLID',
      150,
      9000,
    ],
    ['a Cessna with a tailwind', 'light', 'C172', 90, 3500],
    ['a piston twin with the jet stream behind it', 'light', 'C421', 205, 7600],
    ['a V-22 with a tailwind', 'helicopter', 'V22', 195, 7300],
    ['a helicopter', 'helicopter', 'EC35', 70, 1500],
    ['a balloon in the jet stream', 'balloon', 'BALL', 110, 12000],
    ['one bad speed low down', 'light', 'C172', 300, 900],
    ['no height', 'glider', 'GLID', 246.9, null],
    ['no speed', 'glider', 'GLID', undefined, 9982],
  ];
  for (const [what, klass, typeCode, speedMps, altitudeM] of cases) {
    const record = { typeCode, speedMps, altitudeM, category: 'A3' };
    assert.equal(classifyAircraft(record), klass, what);
    assert.equal(wrongAircraftType(typeCode, speedMps, altitudeM), null, what);
  }
  // Types of faster classes are never judged.
  for (const typeCode of ['B738', 'GLF5', 'AT76', 'F16', 'ZZZZ', '', null])
    assert.equal(wrongAircraftType(typeCode, 300, 11000), null);
});

test('a type found wrong is held for the aircraft', () => {
  assert.equal(wrongAircraftType('GLID', 246.9, 9982), 'GLID');
  assert.equal(wrongAircraftType('GLID', 70, 900, 'GLID'), 'GLID');
  assert.equal(wrongAircraftType('B738', 240, 11000, 'GLID'), 'GLID');
  assert.equal(wrongAircraftType('B738', 70, 900, 'GLID'), 'GLID');
  assert.equal(wrongAircraftType(null, 70, 900, 'GLID'), 'GLID');
  // Another small aircraft's type is wrong too, at any speed or with none.
  assert.equal(wrongAircraftType('EC35', 70, 900, 'GLID'), 'EC35');
  assert.equal(wrongAircraftType('C172', null, null, 'GLID'), 'C172');
});

test('jet emitter categories', () => {
  for (const category of ['A3', 'A4', 'A5', 'A6', 'a3', 3, 4, 5, 6, 7])
    assert.equal(isJetCategory(category), true, String(category));
  for (const category of ['A0', 'A1', 'A2', 'A7', 'B1', 'C1', 0, 2, 8, null])
    assert.equal(isJetCategory(category), false, String(category));
});
