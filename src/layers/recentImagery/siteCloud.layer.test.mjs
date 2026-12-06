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
const OTHER_BOX = {
  west: -9680000,
  south: 3020000,
  east: -9670000,
  north: 3030000,
};

const newest = candidate('S2', '2026-09-20', 10);
const middle = candidate('S2', '2026-09-18', 10);
const oldest = candidate('S2', '2026-09-15', 10);

function fixture({ siteCloud = fakeSiteCloud() } = {}) {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const thumbnails = fakeThumbnails();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails,
    siteCloud,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '10m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  layer.enable();
  const answer = (index, candidates, extra = {}) =>
    catalog.searches[index].resolve({
      candidates,
      truncated: false,
      errors: [],
      s2Cutoff: null,
      ...extra,
    });
  return {
    layer,
    catalog,
    thumbnails,
    siteCloud,
    timers,
    answer,
    snap: () => layer.getSnapshot(),
  };
}

/** Keys asked at one priority, in order, each once. */
const askedAt = (siteCloud, priority) => [
  ...new Set(
    siteCloud.requests.filter(([, p]) => p === priority).map(([key]) => key),
  ),
];
const entry = (snapshot, key) =>
  snapshot.candidates.find((candidate) => candidate.key === key);

async function searched(f, days = [newest, middle, oldest]) {
  f.layer.setParams(QBOX);
  f.answer(0, days);
  await settle();
}

test('the newest 10 m day is measured first and the chain stops at the first clear one', async () => {
  const f = fixture();
  await searched(f);
  assert.deepEqual(askedAt(f.siteCloud, 0), [newest.key]);
  f.siteCloud.answer(newest.key, { cloudPct: 50 });
  await settle();
  assert.deepEqual(askedAt(f.siteCloud, 0), [newest.key, middle.key]);
  f.siteCloud.answer(middle.key, { cloudPct: 5 });
  await settle();
  assert.deepEqual(askedAt(f.siteCloud, 0), [newest.key, middle.key]);
});

test('a failed or empty measurement moves the chain on', async () => {
  const f = fixture();
  await searched(f);
  f.siteCloud.fail(newest.key);
  await settle();
  f.siteCloud.answer(middle.key, { cloudPct: null });
  await settle();
  assert.deepEqual(askedAt(f.siteCloud, 0), [
    newest.key,
    middle.key,
    oldest.key,
  ]);
});

test('the strip days are asked as their cards come into view, after the pick', async () => {
  const f = fixture();
  await searched(f);
  assert.deepEqual(askedAt(f.siteCloud, 2), [
    newest.key,
    middle.key,
    oldest.key,
  ]);
});

test('HLS days are never measured', async () => {
  const f = fixture();
  f.layer.setParams({ detail: '30m' });
  await searched(f, [candidate('S30', '2026-09-20', 40)]);
  assert.deepEqual(f.siteCloud.requests, []);
});

test('a new box resets the measurements and old results never reach it', async () => {
  const f = fixture();
  await searched(f);
  f.siteCloud.answer(newest.key, { cloudPct: 3 });
  const before = f.siteCloud.resets;
  f.layer.setParams(OTHER_BOX);
  assert.equal(f.siteCloud.resets, before + 1);
  f.answer(1, [newest]);
  await settle();
  assert.equal(entry(f.snap(), newest.key).siteCloud, undefined);
});

test('disable resets the measurements', async () => {
  const f = fixture();
  await searched(f);
  const before = f.siteCloud.resets;
  f.layer.disable();
  assert.equal(f.siteCloud.resets, before + 1);
});

test('a measured day carries its figure; a failed one keeps the tile figure', async () => {
  const f = fixture();
  await searched(f);
  f.siteCloud.answer(newest.key, { cloudPct: 31, snowPct: 2 });
  f.siteCloud.fail(middle.key);
  await settle();
  const snapshot = f.snap();
  assert.deepEqual(entry(snapshot, newest.key).siteCloud, {
    cloudPct: 31,
    snowPct: 2,
  });
  assert.equal(entry(snapshot, middle.key).siteCloud, undefined);
});

test('START HERE follows the site figure and says so', async () => {
  const f = fixture();
  await searched(f);
  assert.equal(f.snap().recommended.key, newest.key);
  assert.equal(f.snap().recommended.site, undefined);
  f.siteCloud.answer(newest.key, { cloudPct: 70 });
  await settle();
  f.siteCloud.answer(middle.key, { cloudPct: 4 });
  await settle();
  const { recommended } = f.snap();
  assert.equal(recommended.key, middle.key);
  assert.equal(recommended.reason, 'clear');
  assert.equal(recommended.cloud, 4);
  assert.equal(recommended.site, true);
  assert.equal(f.snap().preview.key, middle.key);
});

test('with Max cloud set every 10 m day is asked, newest first, hidden ones too', async () => {
  const f = fixture();
  const cloudyTile = candidate('S2', '2026-09-17', 60);
  await searched(f, [newest, cloudyTile, oldest]);
  f.layer.setParams({ maxCloud: '20' });
  assert.deepEqual(askedAt(f.siteCloud, 1), [
    newest.key,
    cloudyTile.key,
    oldest.key,
  ]);
});

test('a 60 % tile clear at the site is listed at ≤ 20 %', async () => {
  const f = fixture();
  const cloudyTile = candidate('S2', '2026-09-17', 60);
  await searched(f, [newest, cloudyTile]);
  f.layer.setParams({ maxCloud: '20' });
  assert.equal(entry(f.snap(), cloudyTile.key), undefined);
  f.siteCloud.answer(cloudyTile.key, { cloudPct: 8 });
  await settle();
  assert.ok(entry(f.snap(), cloudyTile.key));
});

test('a pinned day stays listed when measured cloudy', async () => {
  const f = fixture();
  await searched(f);
  assert.equal(f.layer.setAssignment('a', middle.key), true);
  f.layer.setParams({ maxCloud: '20' });
  f.siteCloud.answer(middle.key, { cloudPct: 70 });
  await settle();
  assert.equal(entry(f.snap(), middle.key)?.pinned, 'a');
});

test('older 10 m days join only once measured clear; 99 % tiles are never read', async () => {
  const f = fixture();
  const window = candidate('S2', '2026-09-20', 60);
  await searched(f, [window]);
  f.siteCloud.answer(window.key, { cloudPct: 80 });
  await settle();
  assert.equal(f.snap().lookback.state, 'searching');
  const a = candidate('S2', '2026-08-20', 30);
  const skip = candidate('S2', '2026-08-15', 99);
  const b = candidate('S2', '2026-08-10', 10);
  f.answer(1, [a, skip, b]);
  await settle();
  const older = () =>
    f
      .snap()
      .candidates.filter((c) => c.older)
      .map((c) => c.key);
  assert.deepEqual(older(), []);
  assert.deepEqual(askedAt(f.siteCloud, 1), [a.key, b.key]);
  f.siteCloud.answer(a.key, { cloudPct: 2 });
  f.siteCloud.answer(b.key, { cloudPct: 60 });
  await settle();
  assert.deepEqual(older(), [a.key]);
  assert.equal(f.snap().recommended.key, a.key);
});

test('a window day measured cloudy at the site starts the look-back', async () => {
  const f = fixture();
  const window = candidate('S2', '2026-09-20', 5);
  await searched(f, [window]);
  assert.equal(f.catalog.searches.length, 1, 'the tile figure says clear');
  f.siteCloud.answer(window.key, { cloudPct: 60 });
  await settle();
  assert.equal(f.catalog.searches.length, 2);
  assert.equal(f.snap().lookback.state, 'searching');
});
