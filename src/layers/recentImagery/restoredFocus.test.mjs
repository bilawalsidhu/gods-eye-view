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

test('FOCUS: early NASA answer moves focus off a restored S2 pin', async () => {
  const run = async (early) => {
    const f = fixture({ detail: 'auto' });
    f.layer.enable();
    f.layer.setParams({
      west: -9780000,
      south: 3020000,
      east: -9770000,
      north: 3030000,
      a: s2Old.key,
    });
    const search = f.catalog.searches.at(-1);
    if (early) search.request.onEarly({ candidates: [hlsDay], errors: [] });
    search.resolve({ candidates: [s2Day, hlsDay, s2Old], errors: [] });
    await settle();
    f.thumbnails.probe(s2Old.key, 'present');
    await settle();
    const s = f.snap();
    return {
      focus: s.focus?.key ?? s.focusKey ?? JSON.stringify(s.focus),
      a: s.shown.a,
    };
  };
  const plain = await run(false);
  const early = await run(true);
  console.log('FOCUS plain', plain, 'early', early);
  assert.equal(early.focus, plain.focus);
});
