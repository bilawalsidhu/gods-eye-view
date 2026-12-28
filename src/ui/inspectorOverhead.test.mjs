import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aircraftOverheadTest,
  cardScopeRank,
  overheadFold,
} from './inspectorOverhead.js';

test('empty scopes rank by whether the card has rows past the range', () => {
  assert.equal(cardScopeRank('overhead', 0, 0), 2);
  assert.equal(cardScopeRank('overhead', 2, 0), 1);
  assert.equal(cardScopeRank('view', 1, 0), 1);
  assert.equal(cardScopeRank('closest', 0, 0), 2);
  assert.equal(cardScopeRank(undefined, 0, 0), 2);
  assert.equal(cardScopeRank('none', 1, 0), 1);
  assert.equal(cardScopeRank('none', 0, 0), 2);
  assert.equal(cardScopeRank('none', 1, null), 1);
  assert.equal(cardScopeRank('none', 0, null), 2);
});

test('an unavailable feed ranks as empty only when it has no count or items', () => {
  assert.equal(cardScopeRank('overhead', 0, null, true), 2);
  assert.equal(cardScopeRank(undefined, 1, null, true), 1);
  assert.equal(cardScopeRank('view', 1, 3, true), 0);
});

test('loading and uncounted cards stay in the first group', () => {
  assert.equal(cardScopeRank('overhead', 0, null), 0);
  assert.equal(cardScopeRank(undefined, 0, null), 0);
});

test('positive counts rank first unless they count closest rows', () => {
  assert.equal(cardScopeRank('closest', 0, 2), 1);
  assert.equal(cardScopeRank('none', 1, 1), 0);
  assert.equal(cardScopeRank('none', 0, 1), 0);
});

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
