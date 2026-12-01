import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftOverheadTest } from './inspectorOverhead.js';

test('aircraft enter at 10 degrees and remain until they drop under 8', () => {
  const overhead = aircraftOverheadTest({ lat: 0, lon: 0 });
  const at = { lat: 0, lon: 0.05 };
  assert.equal(overhead(at, 1100, false), true);
  assert.equal(overhead(at, 900, false), false);
  assert.equal(overhead(at, 900, true), true);
  assert.equal(overhead(at, 700, true), false);
  assert.equal(overhead(at, null, true), false);
});
