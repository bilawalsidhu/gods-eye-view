import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceText } from './distanceText.js';

test('rounding to 1,000 metres uses kilometres', () => {
  assert.equal(distanceText(0.9994), '999 m');
  assert.equal(distanceText(0.9996), '1 km');
});

test('list rows read feet, then miles, in the imperial system', async () => {
  const { setUnitSystem } = await import('../units.js');
  try {
    setUnitSystem('imperial');
    assert.equal(distanceText(0.25), '820 ft');
    assert.equal(distanceText(4.6), '2.9 mi');
    assert.equal(distanceText(40), '25 mi');
    assert.equal(distanceText(4.6, true), '2.9 mi (approximate)');
  } finally {
    setUnitSystem('metric');
  }
  assert.equal(distanceText(4.6), '4.6 km', 'metric is unchanged');
});
