import test from 'node:test';
import assert from 'node:assert/strict';
import { createThinningState, thinAircraft } from './aircraftThinning.js';
import { groundCellKey } from '../geo/viewCells.js';

const OPTIONS = {
  perCell: 2,
  minCellM: 1000,
  typeHideCellM: 16000,
  levelMargin: 0.3,
};
const c = (id, lat, lon, cellM, altitudeM) => ({
  id,
  lat,
  lon,
  cellM,
  airborne: true,
  altitudeM,
  pinned: false,
  smallType: false,
});
const shownOf = (contacts, hidden) =>
  contacts
    .map((x) => x.id)
    .filter((id) => !hidden.has(id))
    .sort();

// The pair holds level 16. A newcomer just outside the margin opens level 17.
test('a newcomer in the larger level does not regroup a held pair on a still pass', () => {
  const state = createThinningState();
  const lat = 0.1;
  const lon = 0.1;
  thinAircraft(
    [c('a', lat, lon, 65000, 11000), c('b', lat, lon, 65000, 10000)],
    state,
    OPTIONS,
  );
  const pair = [c('a', lat, lon, 80600, 11000), c('b', lat, lon, 80600, 10000)];
  assert.deepEqual(shownOf(pair, thinAircraft(pair, state, OPTIONS)), [
    'a',
    'b',
  ]);
  const three = [...pair, c('c', lat, lon, 80800, 9000)];
  const first = shownOf(three, thinAircraft(three, state, OPTIONS));
  const second = shownOf(three, thinAircraft(three, state, OPTIONS));
  assert.deepEqual(second, first);
});

// A neighbour opens the shared level-17 parent while the two lower newcomers
// are hidden in the full level-16 square.
test('a neighbour opening the parent level does not reveal hidden newcomers on a still pass', () => {
  const state = createThinningState();
  const lat = 0.1;
  const a = c('a', lat, 0.1, 65000, 14000);
  const b = c('b', lat, 0.1, 65000, 13000);
  thinAircraft([a, b], state, OPTIONS);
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
    c('c', lat, 0.1, 67000, 5000),
    c('d', lat, 0.1, 67000, 4000),
    c('e', lat, lonE, 67000, 8000),
  ];
  const first = shownOf(all, thinAircraft(all, state, OPTIONS));
  const second = shownOf(all, thinAircraft(all, state, OPTIONS));
  assert.deepEqual(second, first);
});
