import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIST_ROWS,
  viewMeasure,
  viewRememberedRows,
} from './stores/entityCard.js';

test('a sky-only low view gives remembered ground sites distinct distances', () => {
  const view = {
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    heightM: 2000,
    groundFootprint: false,
    rect: { west: -180, south: -90, east: 180, north: 90 },
    corners: null,
  };
  const measure = viewMeasure(view);
  assert.equal(measure, null);
  const module = {
    getSeenRecords: () => [
      { id: 'a', lat: 0, lon: 0.045 },
      { id: 'b', lat: 0, lon: 0.18 },
    ],
  };
  const { inside, outside } = viewRememberedRows(
    module,
    'installations',
    view.center,
    [],
    LIST_ROWS,
    measure,
  );
  assert.deepEqual(inside, []);
  assert.ok(Math.abs(outside[0].distanceKm - 5) < 0.1);
  assert.ok(Math.abs(outside[1].distanceKm - 20) < 0.1);
});
