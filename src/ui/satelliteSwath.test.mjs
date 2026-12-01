import test from 'node:test';
import assert from 'node:assert/strict';
import { satelliteSwath } from './satelliteSwath.js';

test('an imaging satellite uses its known sensor width', () => {
  assert.equal(satelliteSwath({ sensor: { label: 'MSI', swathKm: 290 } }), 290);
});

test('a catalog entry without a valid sensor width has no swath', () => {
  assert.equal(satelliteSwath({ sensor: null }), null);
  assert.equal(satelliteSwath({ sensor: { swathKm: 0 } }), null);
  assert.equal(satelliteSwath(null), null);
});
