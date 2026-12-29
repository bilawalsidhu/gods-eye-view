import test from 'node:test';
import assert from 'node:assert/strict';
import { recordViewshedColors } from './rendering.js';
import { cameraHue, viewshedColors } from '../../data/cctvViewshed.js';

test("a camera's viewshed colours are made when first drawn, the ones its hue gave at load before", () => {
  for (const index of [0, 1, 7, 1234, 27_937]) {
    const record = { viewshedHueIndex: index, viewshedColors: null };
    const colors = recordViewshedColors(record);
    assert.deepEqual(colors, viewshedColors(cameraHue(index)));
    // Made once, kept with the record.
    assert.equal(recordViewshedColors(record), colors);
    assert.equal(record.viewshedColors, colors);
  }
  assert.equal(recordViewshedColors(null), null);
});
