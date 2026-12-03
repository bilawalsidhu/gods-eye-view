import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirmsState } from './state.js';
import { createIngestion } from './ingestion.js';

// With no selected or revealed fire, applyFilter has no exception to resolve
// and must not build a detection key per shown fire (2 toFixed calls each).
test('applyFilter does no per-fire key work when there is no exception', () => {
  const fires = Array.from({ length: 200000 }, (_, i) => ({
    index: i,
    lat: (i % 1800) / 10 - 89,
    lon: (i % 3600) / 10 - 179,
    frp: (i * 7919) % 500,
    acqMs: 1e12 + i,
    satellite: 'N',
  }));
  const layerState = createFirmsState({ services: {}, config: { id: 'f' } });
  layerState._allFires = fires;
  layerState._allFiresByFrp = [...fires].sort((a, b) => b.frp - a.frp);
  layerState._filter = { minFrp: 0, confidence: 'all' };
  const ingestion = createIngestion({
    layerState,
    services: { context: {} },
    components: {},
    config: { id: 'f' },
    feed: {},
  });
  const original = Number.prototype.toFixed;
  let calls = 0;
  Number.prototype.toFixed = function (...args) {
    calls++;
    return original.apply(this, args);
  };
  const t0 = performance.now();
  try {
    ingestion.applyFilter();
  } finally {
    Number.prototype.toFixed = original;
  }
  const ms = performance.now() - t0;
  assert.equal(layerState._fires.length, 200000);
  assert.equal(
    calls,
    0,
    `toFixed called ${calls} times in ${ms.toFixed(1)} ms`,
  );
});
