import assert from 'node:assert/strict';
import test from 'node:test';
import { perfBudgetTestOptions } from '../../scripts/run-perf-tests.mjs';
import {
  rememberedRows,
  viewMeasure,
  viewRememberedRows,
} from './stores/entityCard.js';

// About one VIIRS world pull (the FIRMS provider notes ~130k rows); 200k is a busy fire season.
for (const [name, read] of [
  [
    'filling a short fire list does not rank the whole feed on each recompute',
    (module, center) => rememberedRows(module, 'local-firms', center, [], 100),
  ],
  [
    'filling a view ranks remembered fires within a frame',
    (module, center) => {
      const rect = {
        west: center.lon - 2,
        east: center.lon + 2,
        south: center.lat - 1,
        north: center.lat + 1,
      };
      const measure = viewMeasure({
        center,
        rect,
        heightM: 200_000,
        groundFootprint: true,
      });
      return viewRememberedRows(
        module,
        'local-firms',
        center,
        [],
        100,
        measure,
      );
    },
  ],
])
  test(name, perfBudgetTestOptions(), () => {
    const records = Array.from({ length: 200_000 }, (_, i) => ({
      id: `FIRE-${i}`,
      key: `k${i}`,
      lat: ((i * 7919) % 14000) / 100 - 70,
      lon: ((i * 104729) % 36000) / 100 - 180,
      name: `FIRE-${i}`,
    }));
    const module = { getSeenRecords: () => records };
    read(module, { lat: 10, lon: 10 }); // warm-up
    const times = [];
    for (const center of [
      { lat: 10, lon: 10 },
      { lat: -30, lon: 140 },
      { lat: 60, lon: -100 },
    ]) {
      const t0 = performance.now();
      read(module, center);
      times.push(performance.now() - t0);
    }
    const worst = Math.max(...times);
    assert.ok(
      worst < 16,
      `one recompute took ${worst.toFixed(0)} ms (budget: one 60 Hz frame)`,
    );
  });
