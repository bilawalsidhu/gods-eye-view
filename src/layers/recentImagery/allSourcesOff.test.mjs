import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import { createRecentImagerySource } from './source.js';
import {
  BOX,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

const NOW = new Date('2026-09-21T15:00:00Z');
// BOX in share units (degrees x 100000).
const Q = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };

function fixture({ params, tenMetre } = {}) {
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    ...(tenMetre === undefined ? {} : { tenMetre }),
    renderer,
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  if (params) layer.setParams(params);
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  return {
    layer,
    thumbnails,
    catalog,
    timers,
    snap: () => layer.getSnapshot(),
  };
}

test('d.n restore with a box asks no catalog', async () => {
  const f = fixture({ params: { ...Q, detail: 'none' } });
  f.layer.enable();
  await settle();
  const req = f.catalog.searches.at(-1)?.request;
  assert.ok(
    !req || (req.nasa === false && req.s2 === false),
    'all sources off, yet the layer searched NASA',
  );
});

test('10 m only with a box over 200 km asks no catalog', async () => {
  const big = {
    west: -9900000,
    south: 3000000,
    east: -9600000,
    north: 3200000,
  };
  const f = fixture({ params: { ...big, detail: '10m' } });
  f.layer.enable();
  await settle();
  const req = f.catalog.searches.at(-1)?.request;
  assert.ok(
    !req || req.nasa === false,
    'S2-only over 200 km still searched NASA',
  );
});

test('source.search with s2 and nasa both false makes no request', async () => {
  const calls = [];
  const src = createRecentImagerySource({
    cog: null,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [] }),
        headers: { get: () => null },
      };
    },
    stacFetchImpl: async () => {
      calls.push('stac');
      throw new Error('unexpected');
    },
  });
  await src
    .search({ box: BOX, now: NOW, s2: false, nasa: false })
    .catch(() => {});
  assert.equal(calls.length, 0, 'CMR was called: ' + calls[0]);
});
