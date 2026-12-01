import test from 'node:test';
import assert from 'node:assert/strict';
import { rng } from '../testSupport/rng.mjs';
import { groundCellKey } from '../geo/viewCells.js';
import { createThinningState, thinAircraft } from './aircraftThinning.js';

const OPTIONS = Object.freeze({
  perCell: 2,
  minCellM: 1000,
  typeHideCellM: 16_000,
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
  // Three of one height in one square: only the id hash decides.
  const contacts = ['a', 'b', 'c'].map((id) => contact(id));
  const a = thinAircraft(contacts, createThinningState(), OPTIONS);
  const b = thinAircraft(
    [...contacts].reverse(),
    createThinningState(),
    OPTIONS,
  );
  assert.equal(a.size, 1);
  assert.deepEqual([...a], [...b]);
});

test('keeping shown planes hides fewer of them after a poll than ranking by height alone', () => {
  // A dense region: about 2,000 planes over a few hundred squares, each
  // moving up to ~7 km (30 s at cruise) between polls.
  const random = rng(7);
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

test('a filled square keeps its level until its size passes the margin', () => {
  const options = { ...OPTIONS, levelMargin: 0.3 };
  // Two pairs in neighbouring 65,536 m squares that one 131,072 m square holds.
  const pairs = (cellM) =>
    ['a', 'b', 'c', 'd'].map((id, i) =>
      contact(id, { lat: i < 2 ? 47.3 : 48, cellM }),
    );
  const state = createThinningState();
  assert.equal(thinAircraft(pairs(60_000), state, options).size, 0);
  // Just past 65,536 m (log2 16.1): the squares hold.
  assert.equal(thinAircraft(pairs(70_000), state, options).size, 0);
  // With no history the same size takes the larger square.
  assert.equal(
    thinAircraft(pairs(70_000), createThinningState(), options).size,
    2,
  );
  // Past the margin (log2 16.4) they regroup.
  assert.equal(thinAircraft(pairs(86_000), state, options).size, 2);
});

test('a newcomer joins the filled square at the level next to its own', () => {
  const options = { ...OPTIONS, levelMargin: 0.3 };
  const state = createThinningState();
  const incumbents = () =>
    ['a', 'b'].map((id) => contact(id, { cellM: 60_000 }));
  thinAircraft(incumbents(), state, options);
  const next = [
    ...incumbents(),
    ...['n1', 'n2'].map((id) => contact(id, { cellM: 70_000 })),
  ];
  assert.deepEqual([...thinAircraft(next, state, options)].sort(), [
    'n1',
    'n2',
  ]);
});

// The pair holds level 16. A newcomer just outside the margin opens level 17.
test('a newcomer past the margin does not regroup a held pair on a still pass', () => {
  const options = { ...OPTIONS, levelMargin: 0.3 };
  const state = createThinningState();
  const lat = 0.1;
  const lon = 0.1;
  const pairAt = (cellM) => [
    contact('a', { lat, lon, cellM, altitudeM: 11_000 }),
    contact('b', { lat, lon, cellM, altitudeM: 10_000 }),
  ];
  thinAircraft(pairAt(65_000), state, options);
  const pair = pairAt(80_600);
  assert.deepEqual(shownOf(pair, thinAircraft(pair, state, options)), [
    'a',
    'b',
  ]);
  const three = [
    ...pair,
    contact('c', { lat, lon, cellM: 80_800, altitudeM: 9000 }),
  ];
  const first = shownOf(three, thinAircraft(three, state, options));
  const second = shownOf(three, thinAircraft(three, state, options));
  assert.deepEqual(second, first);
});

// A neighbour opens the shared level-17 parent while the two lower newcomers
// are hidden in the full level-16 square.
test('a neighbour opening the larger level does not show hidden newcomers on a still pass', () => {
  const options = { ...OPTIONS, levelMargin: 0.3 };
  const state = createThinningState();
  const lat = 0.1;
  const a = contact('a', { lat, lon: 0.1, cellM: 65_000, altitudeM: 14_000 });
  const b = contact('b', { lat, lon: 0.1, cellM: 65_000, altitudeM: 13_000 });
  thinAircraft([a, b], state, options);
  let lonE = null;
  for (let lon = 0.11; lon < 2; lon += 0.01)
    if (
      groundCellKey(lat, lon, 16) !== groundCellKey(lat, 0.1, 16) &&
      groundCellKey(lat, lon, 17) === groundCellKey(lat, 0.1, 17)
    ) {
      lonE = lon;
      break;
    }
  assert.ok(lonE !== null);
  const all = [
    a,
    b,
    contact('c', { lat, lon: 0.1, cellM: 67_000, altitudeM: 5000 }),
    contact('d', { lat, lon: 0.1, cellM: 67_000, altitudeM: 4000 }),
    contact('e', { lat, lon: lonE, cellM: 67_000, altitudeM: 8000 }),
  ];
  const first = shownOf(all, thinAircraft(all, state, options));
  const second = shownOf(all, thinAircraft(all, state, options));
  assert.deepEqual(second, first);
});
