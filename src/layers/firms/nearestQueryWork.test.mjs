import test from 'node:test';
import assert from 'node:assert/strict';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { createModel } from './model.js';
import { createFirmsState } from './state.js';
import { createIngestion } from './ingestion.js';
import { createQueries } from './queries.js';

function layer(fires, filter) {
  const layerState = createFirmsState({
    services: {},
    config: { id: 'local-firms' },
  });
  layerState._allFires = fires;
  layerState._allFiresByFrp = [...fires].sort((a, b) => b.frp - a.frp);
  layerState._filter = filter;
  layerState._enabled = true;
  const components = {
    model: createModel({ layerState, services: { anchors: {} } }),
    rendering: { renderCurrentLod() {} },
  };
  components.ingestion = createIngestion({
    layerState,
    services: { context: { clearSelectedEntityContextForLayer() {} } },
    components,
    config: { id: 'local-firms' },
    feed: {},
  });
  components.ingestion.applyFilter();
  const { methods } = createQueries({
    layerState,
    components,
    config: { id: 'local-firms' },
  });
  return { layerState, methods };
}
// The list keeps at most 100 rows: a cold query must not sort the whole
// excluded population (~180,000 of a 200,000-detection feed under 50 MW).
test('a cold nearest query does not sort every excluded detection', () => {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const fires = Array.from({ length: 200000 }, (_, i) => ({
    index: i,
    lat: rnd() * 120 - 60,
    lon: rnd() * 360 - 180,
    frp: rnd() < 0.9 ? rnd() * 40 : 50 + rnd() * 400,
    acqMs: 1e12 + i,
    satellite: 'N',
  }));
  const { methods } = layer(fires, { minFrp: 50, confidence: 'all' });
  const origSort = Array.prototype.sort;
  let maxLen = 0;
  Array.prototype.sort = function (...a) {
    maxLen = Math.max(maxLen, this.length);
    return origSort.apply(this, a);
  };
  let r;
  const t0 = performance.now();
  try {
    r = methods.getFilteredOutNearest(10, 10, 100);
  } finally {
    Array.prototype.sort = origSort;
  }
  const ms = performance.now() - t0;
  assert.ok(r.total > 150000);
  assert.equal(r.rows.length, 100);
  assert.ok(
    maxLen <= 1000,
    `sorted ${maxLen} items in ${ms.toFixed(1)} ms to keep 100`,
  );
});
