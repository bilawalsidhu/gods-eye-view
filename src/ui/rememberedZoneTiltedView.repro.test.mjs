import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewMeasure, viewRememberedRows } from './stores/entityCard.js';
import {
  CONTEXT_LINES,
  CONTEXT_AREA,
  contextLine,
} from '../data/contextGeometry.js';

function zone(id, ring, anchor) {
  const record = { id, name: id, lat: anchor.lat, lon: anchor.lon };
  Object.defineProperty(record, CONTEXT_LINES, {
    value: [contextLine(ring.map(([lon, lat]) => ({ lon, lat })))],
  });
  Object.defineProperty(record, CONTEXT_AREA, {
    value: [[ring.map(([lon, lat]) => [lon, lat])]],
  });
  return record;
}

test('a zone crossing a tilted footprint away from its nearest in-rectangle point is in view', () => {
  const where = {
    center: { lat: 0.1, lon: 0 },
    rect: { west: -2, east: 2, south: -0.3, north: 0.5 },
    corners: [
      { lat: 0.5, lon: -2 },
      { lat: -0.3, lon: -0.5 },
      { lat: -0.3, lon: 0.5 },
      { lat: 0.5, lon: 2 },
    ],
    heightM: 100_000,
    eye: { lat: -1, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  assert.ok(measure, 'measure');
  // sanity: A outside the footprint, B inside it
  assert.equal(measure.member({ lat: 0, lon: -1.5 }), false, 'A outside');
  assert.equal(measure.member({ lat: 0.45, lon: -1.8 }), true, 'B inside');
  const sliver = zone(
    'sliver',
    [
      [-1.5, 0],
      [-1.8, 0.45],
      [-1.82, 0.45],
      [-1.52, 0],
      [-1.5, 0],
    ],
    { lat: 0, lon: -1.5 },
  );
  const module = { getSeenRecords: () => [sliver] };
  const { inside, outside } = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.equal(outside.length, 0);
  assert.ok(
    inside.some((r) => r.identity.id === 'sliver'),
    'zone crossing the footprint listed beyond the view',
  );
});
