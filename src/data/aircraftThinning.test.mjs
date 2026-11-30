import test from 'node:test';
import assert from 'node:assert/strict';
import { createThinningState, thinAircraft } from './aircraftThinning.js';

const OPTIONS = Object.freeze({
  perCell: 2,
  minCellM: 1000,
  typeHideCellM: 16_000,
  levelMargin: 0.3,
});

/** A contact for the selector; every field it reads, defaulted. */
function contact(id, fields = {}) {
  return {
    id,
    lat: 48,
    lon: 11,
    cellM: 100_000,
    airborne: true,
    altitudeM: 10_000,
    pinned: false,
    smallType: false,
    ...fields,
  };
}

const shownOf = (contacts, hidden) =>
  contacts.map((c) => c.id).filter((id) => !hidden.has(id));

test('a square shows at most its per-cell count', () => {
  const contacts = ['a', 'b', 'c', 'd'].map((id) => contact(id));
  const hidden = thinAircraft(contacts, createThinningState(), OPTIONS);
  assert.equal(shownOf(contacts, hidden).length, 2);
  assert.equal(hidden.size, 2);
});

test('separate squares each keep their own planes', () => {
  const contacts = [
    contact('a', { lat: 10 }),
    contact('b', { lat: 20 }),
    contact('c', { lat: 30 }),
  ];
  const hidden = thinAircraft(contacts, createThinningState(), OPTIONS);
  assert.equal(hidden.size, 0);
});

test('close up nothing is thinned', () => {
  const contacts = ['a', 'b', 'c', 'd'].map((id) =>
    contact(id, { cellM: 500 }),
  );
  const hidden = thinAircraft(contacts, createThinningState(), OPTIONS);
  assert.equal(hidden.size, 0);
});

test('airborne planes win a square over grounded ones, higher over lower', () => {
  const contacts = [
    contact('ground', { airborne: false, altitudeM: 0 }),
    contact('low', { altitudeM: 1000 }),
    contact('high', { altitudeM: 11_000 }),
  ];
  const hidden = thinAircraft(contacts, createThinningState(), OPTIONS);
  assert.deepEqual(shownOf(contacts, hidden).sort(), ['high', 'low']);
});

test('a pinned plane always shows and takes no slot', () => {
  const contacts = [
    contact('a', { altitudeM: 12_000 }),
    contact('b', { altitudeM: 11_000 }),
    contact('pinned', { airborne: false, altitudeM: 0, pinned: true }),
  ];
  const hidden = thinAircraft(contacts, createThinningState(), OPTIONS);
  assert.equal(hidden.size, 0);
});

test('small types hide when zoomed out, but not close in or when pinned', () => {
  const far = [
    contact('heli', { smallType: true, lat: 10 }),
    contact('tracked', { smallType: true, pinned: true, lat: 20 }),
  ];
  const farHidden = thinAircraft(far, createThinningState(), OPTIONS);
  assert.deepEqual([...farHidden], ['heli']);

  const near = [contact('heli', { smallType: true, cellM: 8_000 })];
  assert.equal(thinAircraft(near, createThinningState(), OPTIONS).size, 0);
});

test('a plane already shown keeps its slot against a higher newcomer', () => {
  const state = createThinningState();
  const first = [contact('a', { altitudeM: 9_000 }), contact('b')];
  thinAircraft(first, state, OPTIONS);
  const next = [...first, contact('new', { altitudeM: 12_000 })];
  const hidden = thinAircraft(next, state, OPTIONS);
  assert.deepEqual([...hidden], ['new']);
});

test('the same snapshot gives the same set, in any order', () => {
  const contacts = Array.from({ length: 300 }, (_, i) =>
    contact(`id${i}`, {
      lat: 40 + (i % 17) * 0.4,
      lon: 5 + (i % 23) * 0.4,
      altitudeM: 3000 + ((i * 7919) % 9000),
    }),
  );
  const a = thinAircraft(contacts, createThinningState(), OPTIONS);
  const b = thinAircraft([...contacts].reverse(), createThinningState(), OPTIONS);
  assert.deepEqual([...a].sort(), [...b].sort());
  assert.ok(a.size > 0);
});

test('keeping shown planes hides fewer of them after a poll than ranking by height alone', () => {
  // A dense region: about 2,000 planes over a few hundred squares, each
  // moving up to ~7 km (30 s at cruise) between polls.
  const random = mulberry32(7);
  const planes = Array.from({ length: 2000 }, (_, i) => ({
    id: `p${i}`,
    lat: 45 + random() * 8,
    lon: 0 + random() * 12,
    heading: random() * 2 * Math.PI,
    altitudeM: 2000 + random() * 10_000,
  }));
  const snapshot = (step) =>
    planes.map((p) =>
      contact(p.id, {
        lat: p.lat + step * 0.06 * Math.cos(p.heading),
        lon: p.lon + step * 0.09 * Math.sin(p.heading),
        altitudeM: p.altitudeM,
        cellM: 60_000,
      }),
    );
  const state = createThinningState();
  const before = new Set(
    shownOf(snapshot(0), thinAircraft(snapshot(0), state, OPTIONS)),
  );
  const goneOf = (hidden) => [...before].filter((id) => hidden.has(id)).length;
  // The same poll judged with no memory of what was shown.
  const byHeight = goneOf(
    thinAircraft(snapshot(1), createThinningState(), OPTIONS),
  );
  const kept = goneOf(thinAircraft(snapshot(1), state, OPTIONS));
  assert.ok(before.size < planes.length / 2, 'the region is thinned');
  assert.ok(kept < byHeight * 0.85, `${kept} hidden, ${byHeight} by height`);
  assert.ok(kept / before.size <= 0.1, `${kept} of ${before.size} hidden`);
});

test('a cell near a power-of-two step keeps its level as the camera nudges', () => {
  // At 2^16 m these are two squares of two; at 2^17 m one square of four.
  const at = (cellM) => [
    contact('a', { cellM, lat: 47.3, altitudeM: 9000 }),
    contact('b', { cellM, lat: 47.35, altitudeM: 9500 }),
    contact('c', { cellM, lat: 47.9, altitudeM: 10_000 }),
    contact('d', { cellM, lat: 48.0, altitudeM: 11_000 }),
  ];
  const held = createThinningState();
  assert.equal(thinAircraft(at(64_000), held, OPTIONS).size, 0);
  assert.equal(thinAircraft(at(67_000), held, OPTIONS).size, 0);
  // Without the margin the same nudge regroups them and hides two.
  const plain = { ...OPTIONS, levelMargin: 0 };
  const unheld = createThinningState();
  thinAircraft(at(64_000), unheld, plain);
  assert.equal(thinAircraft(at(67_000), unheld, plain).size, 2);
});

test('contacts no longer given are forgotten', () => {
  const state = createThinningState();
  thinAircraft([contact('a'), contact('b')], state, OPTIONS);
  thinAircraft([contact('b')], state, OPTIONS);
  assert.equal(state.levels.has('a'), false);
  assert.equal(state.shown.has('a'), false);
});

/** A small seeded random generator, so the motion test is repeatable. */
function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
