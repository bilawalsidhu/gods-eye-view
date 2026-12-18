import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLOCATION_ELASTIC } from '../../data/detectionPolicy.js';
import { LabelArbiter } from '../../data/labelArbiter.js';
import { buildFireLabel } from './cards.js';

// Fire labels as the overlay host hands them to the arbiter: priority = acres.
const cand = (key, priority, x, extra = {}) => ({
  key,
  layerId: 'fire-perimeter-labels',
  sourceId: key,
  priority,
  centerDistance: x,
  keyholeAlpha: 1,
  placements: [{ corner: 'N', rect: { x: x * 40, y: 0, w: 30, h: 12 } }],
  ...extra,
});

test('a new biggest fire gets a label once 64 smaller ones are shown', () => {
  const extra = {
    stateless: buildFireLabel(
      { id: 'x', acres: 1 },
      { gapPx: 0, range: [0, 1] },
    ).stateless,
  };
  const small = Array.from({ length: 64 }, (_, i) =>
    cand(`f${i}`, i + 1, i, extra),
  );
  const warm = new LabelArbiter();
  warm.solve(small, { capacity: 64, strategy: ALLOCATION_ELASTIC, now: 1000 });
  assert.equal(warm.selectedKeys.size, 64);
  const all = [...small, cand('big', 1000, 64, extra)];
  for (const now of [100000, 200000, 300000])
    warm.solve(all, { capacity: 64, strategy: ALLOCATION_ELASTIC, now });
  const fresh = new LabelArbiter();
  fresh.solve(all, { capacity: 64, strategy: ALLOCATION_ELASTIC, now: 1000 });
  assert.equal(
    fresh.selectedKeys.has('big'),
    true,
    'a fresh overlay labels the 1,000-acre fire',
  );
  assert.equal(
    warm.selectedKeys.has('big'),
    true,
    'a warm overlay labels it too',
  );
});
