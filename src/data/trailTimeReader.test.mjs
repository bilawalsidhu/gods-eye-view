import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrailTimeReader, trailTimeAt } from './trailContinuity.js';

const fix = (timeMs, x) => ({ timeMs, position: { x, y: 0, z: 0 } });

test('within a frame the trail time is read once per trail and drawn position', () => {
  const reader = createTrailTimeReader();
  const fixes = [fix(0, 0), fix(10_000, 100), fix(20_000, 200)];
  const at = { x: 150, y: 0, z: 0 };
  const read = [];
  reader.within(() => {
    read.push(reader.read(fixes, at));
    // The trail does not change inside a frame's trail work: a fix moved in
    // place is not seen again until the next frame, which reads it afresh.
    fixes[1].position = { x: 50, y: 0, z: 0 };
    read.push(reader.read(fixes, { x: 150, y: 0, z: 0 }));
    // Another drawn position, or a trail of another length, is read afresh.
    read.push(reader.read(fixes, { x: 175, y: 0, z: 0 }));
    fixes.push(fix(30_000, 300));
    read.push(reader.read(fixes, { x: 175, y: 0, z: 0 }));
  });
  assert.equal(read[0], 15_000);
  assert.equal(read[1], read[0]);
  assert.equal(read[2], trailTimeAt(fixes.slice(0, 3), { x: 175, y: 0, z: 0 }));
  assert.equal(read[3], trailTimeAt(fixes, { x: 175, y: 0, z: 0 }));
  // Outside a frame every read is trailTimeAt's own.
  assert.equal(reader.read(fixes, at), trailTimeAt(fixes, at));
  assert.ok(Number.isNaN(reader.read(fixes, null)));
});
