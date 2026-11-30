import test from 'node:test';
import assert from 'node:assert/strict';
import { perfBudgetTestOptions } from '../../scripts/run-perf-tests.mjs';
import { createAnalystEngine } from './analystEngine.js';

// What the scan answers, and that it yields, is checked in analystEngine.test.mjs.
test(
  'ranking 250k rows stays within a budget',
  perfBudgetTestOptions(),
  async () => {
    const rows = Array.from({ length: 250_000 }, (_, i) => ({
      id: `F${i}`,
      lat: (i % 170) - 85,
      lon: (i % 350) - 175,
      frp: (i * 7919) % 100_003,
    }));
    const engine = createAnalystEngine({
      getRecords: () => rows,
      getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
    });
    const started = performance.now();
    const result = await engine.query({
      layers: ['local-firms'],
      scope: { kind: 'anywhere' },
      sortBy: 'frp',
      limit: 1,
    });
    const elapsed = performance.now() - started;
    assert.equal(result.count, 250_000);
    assert.equal(result.items[0].frp, 100_002);
    console.log(`[analyst] ranking 250,000 rows: ${elapsed.toFixed(1)} ms`);
    assert.ok(elapsed < 400, `took ${Math.round(elapsed)} ms`);
  },
);
