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

const hls = candidate('S30', '2026-09-18', 3);
const s2 = candidate('S2', '2026-09-19', 3);

test('after clicking the HLS preview, picking 10 m previews the S2 START HERE day', async () => {
  const f = fixture({ params: { detail: 'hls' } });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches
    .at(-1)
    .resolve({ candidates: [hls], truncated: false, errors: [] });
  await settle();
  f.thumbnails.probe(hls.key, 'present');
  await settle();
  assert.equal(f.snap().shown.a, hls.key);
  f.layer.preview(hls.key);
  f.layer.setParams({ detail: '10m' });
  await settle();
  f.catalog.searches
    .at(-1)
    .resolve({ candidates: [s2], truncated: false, errors: [] });
  await settle();
  f.thumbnails.probe(s2.key, 'present');
  await settle();
  const s = f.snap();
  assert.equal(s.recommended?.key, s2.key);
  assert.equal(
    s.shown.a,
    s2.key,
    'map stays blank: the stale click hold blocks the S2 preview',
  );
});
