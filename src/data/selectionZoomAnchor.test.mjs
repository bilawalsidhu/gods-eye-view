import assert from 'node:assert/strict';
import test from 'node:test';
import { claimSelection, releaseSelection } from './clickSelect.js';
import { selectionZoomAnchor } from './selectionZoomAnchor.js';

test('nothing selected, or a selection its layer gives no anchor: none', () => {
  releaseSelection('flights');
  assert.equal(selectionZoomAnchor(), null);
  claimSelection('places', 'x');
  assert.equal(selectionZoomAnchor(), null);
  releaseSelection('places');
});

test('the layer’s anchor: its drawn position, follow minimum and speed', () => {
  claimSelection('flights', 'abc123', {
    zoomAnchor: () => ({
      position: { x: 6_390_000, y: 1, z: 2 },
      minRangeM: 150,
      speedMps: 230,
    }),
  });
  assert.deepEqual(selectionZoomAnchor(), {
    position: { x: 6_390_000, y: 1, z: 2 },
    minRangeM: 150,
    speedMps: 230,
  });
  releaseSelection('flights');
});

test('no position yet, a throwing layer, or a nonsense speed', () => {
  claimSelection('flights', 'a', { zoomAnchor: () => ({ position: null }) });
  assert.equal(selectionZoomAnchor(), null);
  claimSelection('flights', 'b', {
    zoomAnchor: () => {
      throw new Error('gone');
    },
  });
  assert.equal(selectionZoomAnchor(), null);
  claimSelection('flights', 'c', {
    zoomAnchor: () => ({ position: { x: 1, y: 2, z: 3 }, speedMps: -5 }),
  });
  assert.equal(selectionZoomAnchor().speedMps, undefined);
  claimSelection('flights', 'd', {
    zoomAnchor: () => ({ position: { x: 1, y: 2, z: 3 }, speedMps: 9e9 }),
  });
  assert.equal(selectionZoomAnchor().speedMps, 12_000);
  releaseSelection('flights');
});
