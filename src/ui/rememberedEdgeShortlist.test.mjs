import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIST_ROWS,
  viewMeasure,
  viewRememberedRows,
} from './stores/entityCard.js';

test('Beyond the view keeps the remembered record closest to the view edge', () => {
  const view = {
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    heightM: 200_000,
    groundFootprint: true,
    rect: { west: -2, east: 2, south: -0.5, north: 0.5 },
    corners: null,
  };
  const north = Array.from({ length: 100 }, (_, i) => ({
    id: `n${i}`,
    name: `n${i}`,
    lat: 0.6,
    lon: -0.5 + i * 0.01,
  }));
  const east = { id: 'east', name: 'east', lat: 0, lon: 2.01 };
  for (const order of [
    [...north, east],
    [east, ...north],
  ]) {
    const module = { getSeenRecords: () => order };
    const { inside, outside } = viewRememberedRows(
      module,
      'installations',
      view.center,
      [],
      LIST_ROWS,
      viewMeasure(view),
    );
    assert.equal(inside.length, 0);
    assert.equal(outside[0].identity.id, 'east');
    assert.ok(outside[0].distanceKm < 2);
  }
});
