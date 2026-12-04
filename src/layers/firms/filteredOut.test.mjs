import test from 'node:test';
import assert from 'node:assert/strict';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { createModel } from './model.js';
import { createFirmsState } from './state.js';
import { createIngestion } from './ingestion.js';
import { createQueries } from './queries.js';
import { rememberedRows } from '../../ui/stores/entityCard.js';

// Three fires near 0,0 and one far away; only the strong one passes a
// 50 MW floor.
const FIRES = [
  { lat: 0.01, lon: 0, frp: 120, acqMs: 1, satellite: 'N', index: 1 },
  { lat: 0.02, lon: 0, frp: 4, acqMs: 2, satellite: 'N', index: 2 },
  { lat: 0.0001, lon: 0, frp: 2, acqMs: 3, satellite: 'N', index: 3 },
  { lat: 10, lon: 10, frp: 8, acqMs: 4, satellite: 'N', index: 4 },
];

function layer(fires = FIRES, filter = { minFrp: 50, confidence: 'all' }) {
  const layerState = createFirmsState({
    services: {},
    config: { id: 'local-firms' },
  });
  layerState._allFires = fires;
  layerState._allFiresByFrp = [...fires].sort((a, b) => b.frp - a.frp);
  layerState._filter = filter;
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
  return { layerState, methods, components, renders: () => renders };
}

/** A seeded feed of `count` detections spread over the inhabited latitudes. */
function randomFires(count, frp) {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: count }, (_, i) => ({
    index: i,
    lat: rnd() * 120 - 60,
    lon: rnd() * 360 - 180,
    frp: frp(rnd),
    acqMs: 1e12 + i,
    satellite: 'N',
  }));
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

test('nearest cache keyed by exact centre', () => {
  const fires = [
    { lat: 0, lon: 0.001, frp: 2, acqMs: 1, satellite: 'N', index: 1 },
    { lat: 0, lon: 0.004, frp: 2, acqMs: 2, satellite: 'N', index: 2 },
    { lat: 5, lon: 5, frp: 120, acqMs: 3, satellite: 'N', index: 3 },
  ];
  const warm = layer(fires);
  warm.methods.getFilteredOutNearest(0, 0.001, 5);
  const second = warm.methods.getFilteredOutNearest(0, 0.004, 5);
  const fresh = layer(fires).methods.getFilteredOutNearest(0, 0.004, 5);
  assert.deepEqual(
    second.rows.map((r) => r.id),
    fresh.rows.map((r) => r.id),
  );
});

// The list keeps at most 100 rows: a cold query must not sort the whole
// excluded population (~180,000 of a 200,000-detection feed under 50 MW).
test('a cold nearest query does not sort every excluded detection', () => {
  const fires = randomFires(200000, (rnd) =>
    rnd() < 0.9 ? rnd() * 40 : 50 + rnd() * 400,
  );
  const { methods } = layer(fires);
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

// The sparse-view fallback keeps at most 100 rows: the first read after a
// filter change must not format a detection key for every shown fire.
test('the first remembered-rows read after a filter change keys only what it lists', () => {
  // A detection key names the satellite: count the fires whose key is formatted.
  let keyed = 0;
  let counting = false;
  const fires = randomFires(200000, (rnd) => rnd() * 400).map((fire) =>
    Object.defineProperty(fire, 'satellite', {
      enumerable: true,
      get() {
        if (counting) keyed++;
        return 'N';
      },
    }),
  );
  const { methods, layerState, components } = layer(fires, {
    minFrp: 0,
    confidence: 'all',
  });
  // A new threshold that keeps almost every detection.
  layerState._filter = { minFrp: 1, confidence: 'all' };
  components.ingestion.applyFilter();
  assert.ok(layerState._firesByFrp.length > 190000);
  counting = true;
  const t0 = performance.now();
  const rows = rememberedRows(
    methods,
    'local-firms',
    { lat: 0, lon: -150 },
    [],
    100,
  );
  counting = false;
  const ms = performance.now() - t0;
  assert.equal(rows.length, 100);
  assert.ok(
    keyed <= 10000,
    `read ${keyed} satellites in ${ms.toFixed(1)} ms to list 100 rows`,
  );
});
