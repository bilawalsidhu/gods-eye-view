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
test('nearest cache keyed by exact centre', () => {
  const fires = [
    { lat: 0, lon: 0.001, frp: 2, acqMs: 1, satellite: 'N', index: 1 },
    { lat: 0, lon: 0.004, frp: 2, acqMs: 2, satellite: 'N', index: 2 },
    { lat: 5, lon: 5, frp: 120, acqMs: 3, satellite: 'N', index: 3 },
  ];
  const warm = layer(fires, { minFrp: 50, confidence: 'all' });
  warm.methods.getFilteredOutNearest(0, 0.001, 5);
  const second = warm.methods.getFilteredOutNearest(0, 0.004, 5);
  const fresh = layer(fires, {
    minFrp: 50,
    confidence: 'all',
  }).methods.getFilteredOutNearest(0, 0.004, 5);
  assert.deepEqual(
    second.rows.map((r) => r.id),
    fresh.rows.map((r) => r.id),
  );
});
