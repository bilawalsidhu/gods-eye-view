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

test('RETRY: same-box S2 retry hides a pinned S2 drape while NASA answers first', async () => {
  const f = fixture({ detail: '30m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [s2Day, hlsDay],
    errors: [{ product: 'S2', message: 'STAC search failed (HTTP 503)' }],
  });
  await settle();
  f.thumbnails.probe(s2Day.key, 'present');
  f.thumbnails.probe(hlsDay.key, 'present');
  await settle();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', s2Day.key);
  f.layer.setAssignment('b', hlsDay.key);
  await settle();
  const before = { ...f.snap().shown };
  const n = f.catalog.searches.length;
  f.layer.setBox(BOX);
  const retried = f.catalog.searches.length > n;
  const search = f.catalog.searches.at(-1);
  if (retried) search.request.onEarly({ candidates: [hlsDay], errors: [] });
  await settle();
  const during = { ...f.snap().shown, pinA: f.layer.getParams().a };
  if (retried)
    search.resolve({
      candidates: [hlsDay],
      errors: [{ product: 'S2', message: 'again' }],
    });
  await settle();
  const after = { ...f.snap().shown, pinA: f.layer.getParams().a };
  console.log(
    'RETRY retried=',
    retried,
    'before',
    before,
    'during',
    during,
    'after',
    after,
  );
  assert.equal(during.a, s2Day.key);
});
