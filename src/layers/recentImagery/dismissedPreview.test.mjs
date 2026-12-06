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

test('ESCAPE: final adopt re-creates a dismissed automatic preview', async () => {
  const f = fixture({ detail: 'auto' });
  f.layer.enable();
  f.layer.setBox(BOX);
  const search = f.catalog.searches.at(-1);
  search.request.onEarly({ candidates: [hlsDay], errors: [] });
  f.thumbnails.probe(hlsDay.key, 'present');
  await settle();
  assert.equal(f.snap().shown.a, hlsDay.key, 'early HLS shown');
  const acquiresBefore = f.controller.calls.filter(
    (c) => c[0] === 'acquire',
  ).length;
  assert.equal(f.layer.clearPreview(), true);
  assert.equal(f.snap().shown.a, null, 'Escape cleared');
  search.resolve({
    candidates: [hlsDay],
    errors: [{ product: 'S2', message: 'offline' }],
  });
  await settle();
  const acquiresAfter = f.controller.calls.filter(
    (c) => c[0] === 'acquire',
  ).length;
  console.log(
    'ESCAPE after final: shown.a =',
    f.snap().shown.a,
    'acquire',
    acquiresBefore,
    '->',
    acquiresAfter,
  );
  assert.equal(
    f.snap().shown.a,
    null,
    'dismissed preview should stay dismissed',
  );
});
