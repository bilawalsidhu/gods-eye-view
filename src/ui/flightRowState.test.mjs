import assert from 'node:assert/strict';
import test from 'node:test';
import { indexAirports } from '../data/airports.js';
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
    flightRowState({ ...flight, onGround: false, altitudeM: 1400 }, airports),
    '',
  );
  assert.equal(
    flightRowState({ ...flight, onGround: true, lat: 26 }, airports),
    '',
  );
});
