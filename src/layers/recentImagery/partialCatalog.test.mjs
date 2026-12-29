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

test('PARTIAL: 10 m tier shows unavailable banner beside a usable S2 day', async () => {
  const f = fixture({ detail: '10m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [s2Day],
    errors: [{ product: 'S2', message: 'STAC search failed (HTTP 503)' }],
  });
  await settle();
  f.thumbnails.probe(s2Day.key, 'present');
  await settle();
  const s = f.snap();
  console.log(
    'PARTIAL error=',
    s.error,
    'shown.a=',
    s.shown.a,
    'cards=',
    s.candidates.map((c) => c.key),
  );
  assert.notEqual(s.error, 'Imagery catalog unavailable');
});

// The catalog is read newest first, so a capped read leaves out older days.
test('a capped read says older days may be missing and from which day', async () => {
  const f = fixture({ detail: '30m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [
      candidate('S30', '2026-09-18', 3),
      candidate('S30', '2026-09-12', 3),
      candidate('L30', '2026-09-16', 3),
      candidate('L30', '2026-09-08', 3),
    ],
    truncated: true,
    truncatedProducts: ['S30', 'L30'],
    errors: [],
  });
  await settle();
  // Before Sep 12 the S30 read may hold no days at all.
  assert.ok(
    f
      .snap()
      .notes.includes('Catalog truncated · days before Sep 12 may be missing'),
    f.snap().notes.join(' | '),
  );
  assert.ok(!f.snap().notes.some((note) => /newer|clear/.test(note)));
});

test('a capped read without its day still says older days may be missing', async () => {
  const f = fixture({ detail: '30m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [candidate('S30', '2026-09-18', 3)],
    truncated: true,
    errors: [],
  });
  await settle();
  assert.ok(
    f.snap().notes.includes('Catalog truncated · older days may be missing'),
    f.snap().notes.join(' | '),
  );
});
