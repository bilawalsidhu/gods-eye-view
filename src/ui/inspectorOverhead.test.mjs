import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftOverheadTest, overheadFold } from './inspectorOverhead.js';

test('aircraft enter at 10 degrees and remain until they drop under 8', () => {
  const overhead = aircraftOverheadTest({ lat: 0, lon: 0 });
  const at = { lat: 0, lon: 0.05 };
  assert.equal(overhead(at, 1100, false), true);
  assert.equal(overhead(at, 900, false), false);
  assert.equal(overhead(at, 900, true), true);
  assert.equal(overhead(at, 700, true), false);
  assert.equal(overhead(at, null, true), false);
});

test('a folded Flights card keeps counting overhead aircraft beside a Beyond row', () => {
  const overhead = { count: 1, items: [{ id: 'o1' }] };
  const alone = overheadFold({ count: 0, overhead });
  assert.equal(alone.count, 1);
  assert.equal(alone.overheadOnly, true);
  const both = overheadFold({ count: 2, overhead });
  assert.equal(both.count, 3);
  assert.equal(both.both, true);
});
