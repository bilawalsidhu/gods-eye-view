import assert from 'node:assert/strict';
import test from 'node:test';
import { nNumberToIcao24 } from './nNumber.js';

test('US registrations map onto their ICAO addresses', () => {
  // The two ends of the block, and the first few in order.
  assert.equal(nNumberToIcao24('N1'), 'a00001');
  assert.equal(nNumberToIcao24('N1A'), 'a00002');
  assert.equal(nNumberToIcao24('N1AA'), 'a00003');
  assert.equal(nNumberToIcao24('N1AB'), 'a00004');
  assert.equal(nNumberToIcao24('N99999'), 'adf7c7');
  // A well-known aircraft, published with its address.
  assert.equal(nNumberToIcao24('N628TS'), 'a835af');
  // Written any way a person might.
  assert.equal(nNumberToIcao24(' n628ts '), 'a835af');
  assert.equal(nNumberToIcao24('N-628TS'), 'a835af');
});

test('every N-number has its own address, in order', () => {
  // Every registration the FAA's scheme allows, in its order: the number
  // itself, then its letter suffixes, then the numbers one digit longer. Each
  // takes the next address, so none collide and none are skipped.
  const letters = [...'ABCDEFGHJKLMNPQRSTUVWXYZ'];
  function* all(prefix, digits) {
    yield prefix;
    if (digits <= 3) {
      for (const a of letters) {
        yield prefix + a;
        for (const b of letters) yield prefix + a + b;
      }
    } else if (digits === 4) {
      for (const a of letters) yield prefix + a;
    }
    if (digits < 5)
      for (const d of '0123456789') yield* all(prefix + d, digits + 1);
  }
  let expected = 0xa00001;
  for (const first of '123456789') {
    for (const reg of all('N' + first, 1)) {
      assert.equal(nNumberToIcao24(reg), expected.toString(16), reg);
      expected += 1;
    }
  }
  assert.equal(expected - 1, 0xadf7c7, 'the walk ends at the last address');
});

test('what is not an N-number is not converted', () => {
  for (const no of [
    '',
    'N',
    'N0',
    'N01',
    'G-ABCD',
    'C-FABC',
    '07-7175',
    'N1I',
    'N1O',
    'N1ABC',
    'N12345A',
    'N123456',
    'NA1',
    'UAL123',
    null,
    undefined,
  ]) {
    assert.equal(nNumberToIcao24(no), null, String(no));
  }
});
