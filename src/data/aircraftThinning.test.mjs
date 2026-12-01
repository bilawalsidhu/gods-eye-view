import test from 'node:test';
import assert from 'node:assert/strict';
import { BAND_LEVEL, nestedCellKey, thinAircraft } from './aircraftThinning.js';
import { rng } from '../testSupport/rng.mjs';

const OPTIONS = Object.freeze({ perCell: 2, level: 17 });

/** A contact for the selector; every field it reads, defaulted. */
function contact(id, fields = {}) {
  return {
    id,
    lat: 48,
    lon: 11,
    airborne: true,
    pinned: false,
    smallType: false,
    ...fields,
  };
}

const shownOf = (contacts, hidden) =>
  contacts.map((c) => c.id).filter((id) => !hidden.has(id));

test('a square shows at most its per-cell count', () => {
  const contacts = ['a', 'b', 'c', 'd'].map((id) => contact(id));
  const hidden = thinAircraft(contacts, OPTIONS);
  assert.equal(shownOf(contacts, hidden).length, 2);
});

test('separate squares each keep their own planes', () => {
  const contacts = [
    contact('a', { lat: 10 }),
    contact('b', { lat: 20 }),
    contact('c', { lat: 30 }),
  ];
  assert.equal(thinAircraft(contacts, OPTIONS).size, 0);
});

test('airborne planes win a square over grounded ones', () => {
  const contacts = [
    contact('ground1', { airborne: false }),
    contact('ground2', { airborne: false }),
    contact('air', { airborne: true }),
  ];
  const shown = shownOf(contacts, thinAircraft(contacts, OPTIONS));
  assert.ok(shown.includes('air'));
  assert.equal(shown.length, 2);
});

test('a pinned plane always shows and takes no slot', () => {
  const contacts = [
    contact('a'),
    contact('b'),
    contact('pinned', { airborne: false, pinned: true }),
  ];
  assert.equal(thinAircraft(contacts, OPTIONS).size, 0);
});

test('small types are left out even alone, unless pinned', () => {
  const contacts = [
    contact('heli', { smallType: true, lat: 10 }),
    contact('tracked', { smallType: true, pinned: true, lat: 20 }),
  ];
  assert.deepEqual([...thinAircraft(contacts, OPTIONS)], ['heli']);
});

test('the same contacts give the same set, in any order', () => {
  const contacts = Array.from({ length: 300 }, (_, i) =>
    contact(`id${i}`, { lat: 40 + (i % 17) * 0.4, lon: 5 + (i % 23) * 0.4 }),
  );
  const a = thinAircraft(contacts, OPTIONS);
  const b = thinAircraft([...contacts].reverse(), OPTIONS);
  assert.deepEqual([...a].sort(), [...b].sort());
  assert.ok(a.size > 0);
});

test('a smaller level only adds planes to a larger one', () => {
  // A dense region at every level from globe range down: each level's set
  // is a subset of the next smaller level's, so zooming never swaps planes.
  const random = rng(7);
  const contacts = Array.from({ length: 3000 }, (_, i) =>
    contact(`p${i}`, {
      lat: 35 + random() * 25,
      lon: -10 + random() * 40,
      airborne: random() > 0.1,
    }),
  );
  const shownAt = (level) =>
    new Set(shownOf(contacts, thinAircraft(contacts, { perCell: 2, level })));
  for (let level = 20; level > 14; level--) {
    const larger = shownAt(level);
    const smaller = shownAt(level - 1);
    const lost = [...larger].filter((id) => !smaller.has(id));
    assert.deepEqual(lost, [], `level ${level} → ${level - 1}`);
    assert.ok(smaller.size > larger.size, `level ${level - 1} adds planes`);
  }
});

test('a square splits into four of the level below', () => {
  const random = rng(11);
  for (let i = 0; i < 2000; i++) {
    const lat = -80 + random() * 160;
    const lon = -180 + random() * 360;
    for (let level = 12; level <= BAND_LEVEL; level++) {
      const [, rowL, colL] = nestedCellKey(lat, lon, level).split(':');
      const [, row, col] = nestedCellKey(lat, lon, level - 1).split(':');
      assert.equal(Math.floor(Number(row) / 2), Number(rowL));
      assert.equal(Math.floor(Number(col) / 2), Number(colL));
    }
  }
});
