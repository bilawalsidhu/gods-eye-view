import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chartTilesFor,
  clearFilling,
  createSectionalChartsLayer,
  sectionalChartsSpec,
} from './sectionalCharts.js';

test('a tile is drawn from the chart tiles two levels finer, as far as they go', () => {
  // Atlanta, level 8.
  const parts = chartTilesFor({ level: 8, x: 67, y: 102 });
  assert.equal(parts.length, 16);
  assert.deepEqual(parts[5], {
    level: 10,
    x: 269,
    y: 409,
    left: 256,
    top: 256,
    size: 256,
  });
  assert.deepEqual(
    chartTilesFor({ level: 11, x: 67 * 8, y: 102 * 8 }).map((p) => [
      p.level,
      p.size,
    ]),
    Array(4).fill([12, 512]),
  );
  // The FAA's coarsest level is 8: farther out, more of its tiles.
  assert.equal(chartTilesFor({ level: 5, x: 8, y: 12 }).length, 64);
});

test('nothing is asked for off the charts or from too far out', () => {
  assert.deepEqual(chartTilesFor({ level: 8, x: 128, y: 85 }), []);
  assert.deepEqual(chartTilesFor({ level: 4, x: 4, y: 6 }), []);
});

/** `size` x `size` pixels of one grey, with some set apart. */
function pixels(size, grey, set = {}) {
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let at = 0; at < size * size; at++)
    data.fill(set[at] ?? grey, at * 4, at * 4 + 3);
  return data;
}
const alphas = (data) => data.filter((_, i) => i % 4 === 3);

test('the filling is cleared with the blur at its edge, and snow is kept', () => {
  assert.equal(clearFilling(pixels(8, 255), 8, 8), false, 'snow');

  const all = pixels(8, 253);
  assert.equal(clearFilling(all, 8, 8), true);
  assert.ok(alphas(all).every((a) => a === 0));

  // The left half filled, one blurred column, then chart.
  const set = {};
  for (let y = 0; y < 8; y++) {
    set[y * 8 + 4] = 240;
    for (let x = 5; x < 8; x++) set[y * 8 + x] = 120;
  }
  const half = pixels(8, 253, set);
  clearFilling(half, 8, 8);
  assert.deepEqual([...alphas(half).slice(0, 8)], [0, 0, 0, 0, 0, 255, 255, 255]);
});

test('the opacity chips set the imagery, and hold while the layer is off', () => {
  const added = [];
  const globe = {
    isGlobeVisible: () => true,
    imagery: {
      add(spec) {
        const imagery = { spec, alpha: 1, remove() {} };
        added.push(imagery);
        return imagery;
      },
    },
  };
  const layer = createSectionalChartsLayer({ globeOf: () => globe });
  layer.init({});
  layer.setParams({ opacity: 'light' });
  layer.setParams({ opacity: 'none' });
  assert.deepEqual(layer.getParams(), { opacity: 'light' });
  layer.enable();
  assert.equal(added[0].alpha, 0.5);
  assert.equal(added[0].spec.url, sectionalChartsSpec().url);
  layer.setParams({ opacity: 'strong' });
  assert.equal(added[0].alpha, 1);
  assert.deepEqual(
    layer.getRowControls().chips.map(({ active }) => active),
    [false, true],
  );
});
