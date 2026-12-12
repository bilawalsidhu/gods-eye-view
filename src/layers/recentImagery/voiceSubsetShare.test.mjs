import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import { fakeCatalog, fakeRenderer, fakeThumbnails } from './testDoubles.mjs';

const mk = () =>
  createRecentImageryLayer({
    catalog: fakeCatalog(),
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
  });

test('an HLS-only or VIIRS-only selection round-trips its sources through getParams/setParams', () => {
  for (const sel of [
    { s2: false, hls: true, viirs: false },
    { s2: false, hls: false, viirs: true },
  ]) {
    const sender = mk();
    sender.setSources(sel);
    const recipient = mk();
    recipient.setParams(sender.getParams());
    assert.deepEqual(recipient.getSnapshot().sources, sel);
  }
});
