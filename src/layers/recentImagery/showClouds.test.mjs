import test from 'node:test';
import assert from 'node:assert/strict';
const { createRecentImageryLayer } = await import('./index.js');
const {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeSiteCloud,
  fakeThumbnails,
  manualTimers,
  settle,
} = await import('./testDoubles.mjs');
const { bindFakeCesiumCamera } =
  await import('../../testSupport/fakeCameraPort.mjs');

const NOW = new Date('2026-09-21T15:00:00Z');
const QBOX = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };

const s2 = candidate('S2', '2026-09-20', 10);
const s30 = candidate('S30', '2026-09-20', 10);
const l30 = candidate('L30', '2026-09-18', 10);
const MASK = Object.freeze({ cols: 2, rows: 1, cloud: Uint8Array.from([1, 0]) });

async function searched(days = [s2, s30, l30], { detail = '10m' } = {}) {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const renderer = fakeRenderer();
  const siteCloud = fakeSiteCloud();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails: fakeThumbnails(),
    siteCloud,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  layer.enable();
  layer.setParams(QBOX);
  catalog.searches[0].resolve({
    candidates: days,
    truncated: false,
    errors: [],
    s2Cutoff: null,
  });
  await settle();
  const cloudsOn = (slot = 'a') => renderer.getOwned()[slot]?.clouds ?? null;
  return { layer, renderer, siteCloud, cloudsOn, snap: () => layer.getSnapshot() };
}

test('clouds are hidden until asked, then the shown day’s mask is hatched', async () => {
  const f = await searched();
  f.layer.setParams({ a: s2.key });
  f.siteCloud.answer(s2.key, { cloudPct: 50, mask: MASK });
  await settle();
  assert.equal(f.snap().showClouds, false);
  assert.equal(f.cloudsOn(), null);
  assert.equal(f.snap().cloudsAvailable, true);
  f.layer.setShowClouds(true);
  assert.equal(f.snap().showClouds, true);
  assert.equal(f.cloudsOn(), MASK);
  f.layer.setShowClouds(false);
  assert.equal(f.cloudsOn(), null);
});

test('an HLS S30 day hatches its Sentinel-2 overpass’s mask', async () => {
  const f = await searched([s2, s30, l30], { detail: '30m' });
  f.layer.setParams({ a: s30.key });
  f.siteCloud.answer(s2.key, { cloudPct: 50, mask: MASK });
  f.layer.setShowClouds(true);
  await settle();
  assert.equal(f.snap().cloudsAvailable, true);
  assert.equal(f.cloudsOn(), MASK);
});

test('a Landsat day has no cloud map: nothing is hatched and the toggle is unavailable', async () => {
  const f = await searched([s2, s30, l30], { detail: '30m' });
  f.layer.setParams({ a: l30.key });
  f.layer.setShowClouds(true);
  await settle();
  assert.equal(f.snap().cloudsAvailable, false);
  assert.equal(f.cloudsOn(), null);
});

test('showing clouds measures a shown day first and hatches it once measured', async () => {
  const f = await searched();
  f.layer.setParams({ a: s2.key });
  f.siteCloud.requests.length = 0;
  f.layer.setShowClouds(true);
  assert.deepEqual(f.siteCloud.requests[0], [s2.key, 0]);
  assert.equal(f.cloudsOn(), null);
  f.siteCloud.answer(s2.key, { cloudPct: 50, mask: MASK });
  await settle();
  assert.equal(f.cloudsOn(), MASK);
});
