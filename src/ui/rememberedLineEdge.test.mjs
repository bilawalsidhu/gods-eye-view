import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewMeasure, viewRememberedRows } from './stores/entityCard.js';
import { CONTEXT_LINES, contextLine } from '../data/contextGeometry.js';

function line(id, points) {
  const [lon, lat] = points[0];
  const record = { id, name: id, lat, lon };
  Object.defineProperty(record, CONTEXT_LINES, {
    value: [contextLine(points.map(([lon, lat]) => ({ lon, lat })))],
  });
  return record;
}

test('exterior line edge distance ranks a line by its nearest approach to the view', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, south: -1, north: 1 },
    corners: null,
    heightM: 300_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  // Ends about 1 km past the north-east corner.
  const zone = line('zone', [
    [1.45, 0],
    [1.009, 1],
  ]);
  // About 5 km east of the east edge.
  const point = { id: 'point', name: 'point', lat: 0, lon: 1.045 };
  const module = { getSeenRecords: () => [zone, point] };
  const two = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    2,
    measure,
  );
  assert.equal(two.inside.length, 0);
  assert.equal(
    two.outside[0].identity.id,
    'zone',
    'the line passing 1 km from the corner ranks first',
  );
  const one = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    1,
    measure,
  );
  assert.equal(one.outside[0]?.identity.id, 'zone');
});
