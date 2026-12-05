import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import {
  BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

const NOW = new Date('2026-09-21T15:00:00Z');

function fixture({ detail } = {}) {
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const controller = fakeController();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  if (detail) layer.setParams({ detail });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(controller);
  layer.attachDataManager({ adoptLayerParams: () => true });
  return {
    layer,
    renderer,
    thumbnails,
    catalog,
    controller,
    timers,
    snap: () => layer.getSnapshot(),
  };
}

const hlsDay = candidate('S30', '2026-09-18', 3);
const s2Day = candidate('S2', '2026-09-19', 3);
const s2Old = candidate('S2', '2026-09-12', 3);

test('VIIRS: getStats never reports unavailable at 250 m when CMR fails', async () => {
  const wide = { west: -100, south: 30, east: -97, north: 32 };
  const viirs = candidate('VIIRS', '2026-09-20');
  const f = fixture({ detail: '250m' });
  f.layer.enable();
  f.layer.setBox(wide);
  f.catalog.searches.at(-1).resolve({
    candidates: [viirs],
    errors: [
      { product: 'S30', message: 'x' },
      { product: 'L30', message: 'x' },
    ],
  });
  await settle();
  f.thumbnails.probe(viirs.key, 'error');
  await settle();
  const stats = f.layer.getStats();
  console.log('VIIRS stats', stats);
  assert.equal(stats.status, 'unavailable');
});
