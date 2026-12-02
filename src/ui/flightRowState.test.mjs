import assert from 'node:assert/strict';
import test from 'node:test';
import { indexAirports } from '../data/airports.js';
import { setLocale, t } from '../i18n/index.js';
import { flightRowState } from './flightRowState.js';

test('airport flight notes distinguish ground, departure, arrival and ordinary airborne rows', () => {
  const airports = indexAirports([
    ['XTEST', 'TST', 'Test Airport', 25, 1, 'large', 'Test', 'XX', 1000, 2],
  ]);
  const flight = { lat: 25, lon: 1, altitudeM: 610, verticalRateMps: 5 };
  assert.equal(
    flightRowState({ ...flight, onGround: true }, airports),
    'At TST',
  );
  assert.equal(
    flightRowState({ ...flight, onGround: false }, airports),
    'Departing',
  );
  assert.equal(
    flightRowState(
      { ...flight, onGround: false, verticalRateMps: -5 },
      airports,
    ),
    'Arriving',
  );
  assert.equal(
    flightRowState({ ...flight, onGround: false, altitudeM: 4000 }, airports),
    '',
  );
  assert.equal(
    flightRowState({ ...flight, onGround: true, lat: 26 }, airports),
    '',
  );
});

test('flight rows judge arrivals and departures like the airport card', () => {
  const airports = indexAirports([
    ['XTEST', 'TST', 'Test Airport', 25, 1, 'large', 'Test', 'XX', 1000, 2],
  ]);
  // About 20 km north of the field, 1,500 m above it, descending.
  const flight = {
    lat: 25.18,
    lon: 1,
    altitudeM: 1800,
    verticalRateMps: -4,
    onGround: false,
  };
  assert.equal(
    flightRowState({ ...flight, heading: 180 }, airports),
    'Arriving',
  );
  assert.equal(flightRowState({ ...flight, heading: 0 }, airports), '');
  assert.equal(
    flightRowState({ ...flight, verticalRateMps: 4, heading: 0 }, airports),
    'Departing',
  );
  assert.equal(
    flightRowState({ ...flight, verticalRateMps: 4, heading: 180 }, airports),
    '',
  );
});

test('a flight row names one flight, not the airport board headings', () => {
  const airports = indexAirports([
    ['XTEST', 'TST', 'Test Airport', 25, 1, 'large', 'Test', 'XX', 1000, 2],
  ]);
  const flight = { lat: 25, lon: 1, altitudeM: 610, onGround: false };
  setLocale('de');
  try {
    assert.equal(
      flightRowState({ ...flight, verticalRateMps: 5 }, airports),
      'Abflug',
    );
    assert.equal(
      flightRowState({ ...flight, verticalRateMps: -5 }, airports),
      'Anflug',
    );
    assert.equal(t('Departing'), 'Abflüge');
  } finally {
    setLocale('en');
  }
});

const svxAirports = indexAirports([
  [
    'USSS',
    'SVX',
    'Koltsovo Airport',
    56.7431,
    60.8027,
    'large',
    'Yekaterinburg',
    'RU',
    764,
    2,
  ],
  [
    'USSK',
    '',
    'Uktus Airport',
    56.7017,
    60.79,
    'medium',
    'Yekaterinburg',
    'RU',
    643,
    1,
  ],
]);

test('a ground aircraft at Uktus is not "At SVX"', () => {
  setLocale('en');
  assert.equal(
    flightRowState({ lat: 56.7017, lon: 60.79, onGround: true }, svxAirports),
    'At USSK',
  );
});

test('control: a ground aircraft at Koltsovo is "At SVX"', () => {
  setLocale('en');
  assert.equal(
    flightRowState({ lat: 56.7431, lon: 60.8027, onGround: true }, svxAirports),
    'At SVX',
  );
});
