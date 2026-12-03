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
const sq = (lon, lat, d) => [
  [lon - d, lat - d],
  [lon + d, lat - d],
  [lon + d, lat + d],
  [lon - d, lat + d],
  [lon - d, lat - d],
];
test('a remembered zone wholly outside the view rectangle is not counted in view (corners null)', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -0.5, east: 0.5, south: -0.5, north: 0.5 },
    corners: null,
    heightM: 40_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  const far = zone('far', sq(5, 0, 0.05), { lat: 0, lon: 5 });
  const crossing = zone('cross', sq(0.5, 0, 0.1), { lat: 0, lon: 0.5 });
  const module = { getSeenRecords: () => [far, crossing] };
  const { inside, outside } = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.ok(outside.some((r) => r.identity.id === 'far'));
  assert.ok(inside.some((r) => r.identity.id === 'cross'));
  assert.ok(
    !inside.some((r) => r.identity.id === 'far'),
    'zone ~550 km east counted In view',
  );
});

test('a remembered zone that crosses a wide, shallow view away from its nearest point is counted in view', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -5, east: 5, south: -0.5, north: 0.5 },
    corners: null,
    heightM: 200_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  const cross = zone(
    'cross',
    [
      [0, 0.6],
      [4, 0.4],
      [4, 0.45],
      [0, 0.65],
      [0, 0.6],
    ],
    { lat: 0.6, lon: 0 },
  );
  const north = zone(
    'north',
    [
      [0, 2],
      [1, 2],
      [1, 2.5],
      [0, 2.5],
      [0, 2],
    ],
    { lat: 2, lon: 0 },
  );
  const { inside, outside } = viewRememberedRows(
    { getSeenRecords: () => [cross, north] },
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.ok(
    inside.some((r) => r.identity.id === 'cross'),
    'crossing zone not in view',
  );
  assert.ok(outside.some((r) => r.identity.id === 'north'));
});
