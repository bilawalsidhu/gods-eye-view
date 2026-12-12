import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gnssIntegrityLevel } from './records.js';

test('a score just under 2% stays low, and just over 10% stays high', () => {
  assert.equal(gnssIntegrityLevel(51, 2).percent, 1.96);
  assert.equal(gnssIntegrityLevel(209, 22).percent, 10.05);
  assert.equal(gnssIntegrityLevel(51, 2).level, 'low', '100*1/51 = 1.96%');
  assert.equal(gnssIntegrityLevel(101, 3).level, 'low', '100*2/101 = 1.98%');
  assert.equal(
    gnssIntegrityLevel(209, 22).level,
    'high',
    '100*21/209 = 10.048%',
  );
});

test('exact boundaries keep their bands (control)', () => {
  assert.equal(gnssIntegrityLevel(50, 2).level, 'medium', 'exactly 2%');
  assert.equal(
    gnssIntegrityLevel(10, 2).level,
    'medium',
    'exactly 10% is medium',
  );
});
