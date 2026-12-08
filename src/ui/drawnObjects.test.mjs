// src/ui/drawnObjects.test.mjs — Context's list of drawn shapes: Draw's
// rows nearest the view centre first, filtered by kind and by Context's
// search, with a count of each kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { presentDrawMarks } from '../annotations/drawMarks.js';
import { drawnObjectList } from './drawnObjects.js';

const square = (lon, lat, d = 0.01) => [
  [lon, lat],
  [lon + d, lat],
  [lon + d, lat + d],
  [lon, lat + d],
];
const MARKS = [
  {
    id: 'far',
    type: 'area',
    manual: true,
    name: 'Far field',
    ring: square(1, 1),
  },
  { id: 'near', type: 'area', manual: true, name: null, ring: square(0, 0) },
  {
    id: 'road',
    type: 'route',
    manual: true,
    name: 'Road',
    path: [
      [0.5, 0],
      [0.5, 0.1],
    ],
  },
  {
    id: 'well',
    type: 'pin',
    manual: true,
    name: 'Well',
    anchor: { lon: 0.2, lat: 0 },
  },
  // Across the antimeridian: no geometry, so no centre to measure.
  {
    id: 'strait',
    type: 'area',
    manual: true,
    name: 'Strait',
    ring: [
      [179, 0],
      [-179, 0],
      [-179, 1],
    ],
  },
  {
    id: 'texas',
    type: 'area',
    manual: false,
    label: 'Texas',
    ring: square(-100, 30),
  },
];
const rows = presentDrawMarks(MARKS);

test('drawn shapes are listed nearest the view centre first, unmeasured ones after in board order', () => {
  const { counts, rows: listed } = drawnObjectList(rows, { lat: 0, lon: 0 });
  assert.deepEqual(
    listed.map(({ id }) => id),
    ['near', 'well', 'road', 'far', 'strait'],
  );
  assert.deepEqual(
    counts,
    { area: 3, line: 1, point: 1 },
    'the voice outline is not the person’s',
  );
  const [near, well] = listed;
  assert.equal(near.title, 'Area');
  assert.equal(near.icon, 'pentagon');
  assert.equal(well.icon, 'location_on');
  assert.ok(Math.abs(well.distanceKm - 22.2) < 0.1, `${well.distanceKm} km`);
  assert.equal(listed.at(-1).distanceKm, null);
  assert.deepEqual(
    drawnObjectList(rows, null).rows.map(({ id }) => id),
    ['far', 'near', 'road', 'well', 'strait'],
    'with no view centre, board order',
  );
});

test('the list keeps the kinds shown and the names holding the searched text; counts stay whole', () => {
  const lines = drawnObjectList(
    rows,
    { lat: 0, lon: 0 },
    { kinds: ['line', 'point'] },
  );
  assert.deepEqual(
    lines.rows.map(({ id }) => id),
    ['well', 'road'],
  );
  assert.deepEqual(lines.counts, { area: 3, line: 1, point: 1 });
  const found = drawnObjectList(rows, { lat: 0, lon: 0 }, { needle: 'fi' });
  assert.deepEqual(
    found.rows.map(({ id }) => id),
    ['far'],
  );
});
