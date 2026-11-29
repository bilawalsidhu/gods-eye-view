import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDump1090Aircraft } from '../../sources/adsbRecords.js';
import { localAdsbClass } from './enrichment.js';

/** A receiver's aircraft.json with one row. */
const heard = (row) =>
  normalizeDump1090Aircraft(
    { now: 1_790_127_100, aircraft: [{ hex: 'a1b2c3', seen: 0, ...row }] },
    1_790_127_100_000,
  )[0];

test('a ground transmitter heard locally classes as a station, as on Flights', () => {
  // A receiver's C0 non-transponder row standing on the ground.
  const nt = heard({
    type: 'adsb_icao_nt',
    category: 'C0',
    alt_baro: 'ground',
    gs: 0,
  });
  assert.equal(nt.transmitter, true);
  assert.deepEqual(localAdsbClass(nt), { klass: 'station', evidence: true });
  // Whatever type a lookup gives it.
  assert.equal(localAdsbClass(nt, { typeCode: 'A320' }).klass, 'station');
  // A TXLU transmitter and a test transmitter on the ground.
  const txlu = heard({ flight: 'TXLU13  ', alt_baro: 'ground' });
  assert.deepEqual(localAdsbClass(txlu), { klass: 'station', evidence: true });
  const test = heard({ flight: 'ADSTEST ', alt_baro: 'ground' });
  assert.deepEqual(localAdsbClass(test), {
    klass: 'testtransmitter',
    evidence: true,
  });
});

test('a transmitter callsign reported airborne classes as any other aircraft', () => {
  const airborne = heard({ flight: 'TXLU13', alt_baro: 3000, category: 'A1' });
  assert.equal(localAdsbClass(airborne).klass, 'light');
  // A moving C0 row is no fixed transmitter.
  const moving = heard({
    type: 'adsb_icao_nt',
    category: 'C0',
    alt_baro: 'ground',
    gs: 30,
  });
  assert.equal(moving.transmitter, undefined);
  assert.notEqual(localAdsbClass(moving).klass, 'station');
});
