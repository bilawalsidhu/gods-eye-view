import test from 'node:test';
import assert from 'node:assert/strict';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { createModel } from './model.js';
import { createFirmsState } from './state.js';
import { createIngestion } from './ingestion.js';
import { createQueries } from './queries.js';

// Three fires near 0,0 and one far away; only the strong one passes a
// 50 MW floor.
const FIRES = [
  { lat: 0.01, lon: 0, frp: 120, acqMs: 1, satellite: 'N', index: 1 },
  { lat: 0.02, lon: 0, frp: 4, acqMs: 2, satellite: 'N', index: 2 },
  { lat: 0.0001, lon: 0, frp: 2, acqMs: 3, satellite: 'N', index: 3 },
  { lat: 10, lon: 10, frp: 8, acqMs: 4, satellite: 'N', index: 4 },
];

function layer() {
  const layerState = createFirmsState({
    services: {},
    config: { id: 'local-firms' },
  });
  layerState._allFires = FIRES;
  layerState._allFiresByFrp = [...FIRES].sort((a, b) => b.frp - a.frp);
  layerState._filter = { minFrp: 50, confidence: 'all' };
  layerState._enabled = true;
  let renders = 0;
  const components = {
    model: createModel({ layerState, services: { anchors: {} } }),
    rendering: { renderCurrentLod: () => renders++ },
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
  return { layerState, methods, renders: () => renders };
}

test('the fires the filter leaves out come nearest first, with their keys', () => {
  const { methods } = layer();
  const out = methods.getFilteredOutNearest(0, 0, 5);
  assert.equal(out.total, 3, 'every fire under the floor');
  assert.deepEqual(
    out.rows.map((row) => row.frp),
    [2, 4, 8],
    'nearest first; a fire 11 m away is still listed',
  );
  assert.equal(out.rows[0].key, fireDetectionKey(FIRES[2]));
  assert.ok(out.rows[0].distanceKm < 0.02);
  assert.ok(out.rows[2].distanceKm > 1000);
  assert.deepEqual(
    methods.getFilteredOutNearest(0, 0, 1).rows.length,
    1,
    'limited',
  );
  assert.deepEqual(methods.getFilteredOutNearest(Number.NaN, 0), {
    rows: [],
    total: 0,
  });
});

test('a revealed fire is drawn past the filter until it is let go', () => {
  const { layerState, methods, renders } = layer();
  const key = fireDetectionKey(FIRES[1]);
  assert.equal(layerState._fires.length, 1);
  assert.equal(methods.revealFire(key), true);
  assert.equal(methods.revealedFireKey(), key);
  assert.ok(layerState._fires.includes(FIRES[1]), 'drawn past the filter');
  assert.equal(renders(), 1);
  assert.equal(
    methods.getFilteredOutNearest(0, 0, 5).rows.some((row) => row.key === key),
    false,
    'no longer listed as left out',
  );
  assert.equal(methods.revealFire(key), true, 'the same key again is a no-op');
  assert.equal(renders(), 1);
  methods.revealFire(null);
  assert.equal(methods.revealedFireKey(), null);
  assert.equal(layerState._fires.includes(FIRES[1]), false, 'let go');
});

test('a 1 MW floor reads back as a set slider, not All', () => {
  const { layerState, methods } = layer();
  layerState._filter.minFrp = 1;
  const { slider } = methods.getRowControls();
  assert.ok(slider.value > slider.min);
  assert.match(slider.valueText, /1/);
  layerState._filter.minFrp = 0;
  assert.equal(methods.getRowControls().slider.value, 0);
});
