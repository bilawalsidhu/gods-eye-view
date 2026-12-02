import test from 'node:test';
import assert from 'node:assert/strict';
import { thinAircraft } from './aircraftThinning.js';
import { rng } from '../testSupport/rng.mjs';

const OPTIONS = Object.freeze({ overlap: 0.8 });

/** A contact for the selector; every field it reads, defaulted. */
function contact(id, fields = {}) {
  return {
    id,
    x: 100,
    y: 100,
    sizePx: 20,
    airborne: true,
    pinned: false,
    smallType: false,
    ...fields,
  };
}

const shownOf = (contacts, hidden) =>
  contacts.map((c) => c.id).filter((id) => !hidden.has(id));

test('icons piled on one spot show one', () => {
  const contacts = ['a', 'b', 'c', 'd'].map((id) => contact(id));
  assert.equal(shownOf(contacts, thinAircraft(contacts, OPTIONS)).length, 1);
});

test('icons that do not overlap all show', () => {
  const contacts = [0, 1, 2, 3].map((i) => contact(`a${i}`, { x: i * 17 }));
  assert.equal(thinAircraft(contacts, OPTIONS).size, 0);
});

test('closer than the overlap share of their size, one goes', () => {
  // 0.8 of a 20 px icon is 16 px.
  const apart = [contact('a'), contact('b', { x: 116.5 })];
  assert.equal(thinAircraft(apart, OPTIONS).size, 0);
  const close = [contact('a'), contact('b', { x: 115.5 })];
  assert.equal(thinAircraft(close, OPTIONS).size, 1);
});

test('larger icons need more room', () => {
  const small = [contact('a'), contact('b', { x: 125 })];
  assert.equal(thinAircraft(small, OPTIONS).size, 0);
  const large = small.map((c) => ({ ...c, sizePx: 40 }));
  assert.equal(thinAircraft(large, OPTIONS).size, 1);
});

test('airborne planes win a spot over grounded ones', () => {
  const contacts = [
    contact('ground', { airborne: false }),
    contact('air', { airborne: true }),
  ];
  assert.deepEqual(shownOf(contacts, thinAircraft(contacts, OPTIONS)), ['air']);
});

test('a pinned plane always shows, and nothing piles on it', () => {
  const contacts = [
    contact('a'),
    contact('pinned', { airborne: false, pinned: true }),
    contact('pinned2', { pinned: true }),
  ];
  assert.deepEqual(shownOf(contacts, thinAircraft(contacts, OPTIONS)).sort(), [
    'pinned',
    'pinned2',
  ]);
});

test('small types are left out even alone, unless pinned', () => {
  const contacts = [
    contact('heli', { smallType: true, x: 10 }),
    contact('tracked', { smallType: true, pinned: true, x: 300 }),
  ];
  assert.deepEqual([...thinAircraft(contacts, OPTIONS)], ['heli']);
});

test('the same icons give the same set, in any order', () => {
  const random = rng(3);
  const contacts = Array.from({ length: 2000 }, (_, i) =>
    contact(`id${i}`, { x: random() * 800, y: random() * 600 }),
  );
  const a = thinAircraft(contacts, OPTIONS);
  const b = thinAircraft([...contacts].reverse(), OPTIONS);
  assert.deepEqual([...a].sort(), [...b].sort());
  assert.ok(a.size > 0);
});

test('no two shown icons overlap', () => {
  const random = rng(5);
  const contacts = Array.from({ length: 3000 }, (_, i) =>
    contact(`id${i}`, {
      x: random() * 800,
      y: random() * 600,
      sizePx: 12 + random() * 20,
    }),
  );
  const hidden = thinAircraft(contacts, OPTIONS);
  const shown = contacts.filter((c) => !hidden.has(c.id));
  for (let i = 0; i < shown.length; i++)
    for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i];
      const b = shown[j];
      const apart = (0.8 * (a.sizePx + b.sizePx)) / 2;
      assert.ok(
        Math.hypot(a.x - b.x, a.y - b.y) >= apart,
        `${a.id} and ${b.id} overlap`,
      );
    }
});
