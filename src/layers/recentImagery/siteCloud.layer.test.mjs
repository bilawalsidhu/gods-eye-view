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
const { clearDayNote } = await import('../../ui/recentImagery/notices.js');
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

function fixture({ siteCloud = fakeSiteCloud(), detail = '10m' } = {}) {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const thumbnails = fakeThumbnails();
  const renderer = fakeRenderer();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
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
    renderer,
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

test('an older 10 m day whose mask fails joins by its tile figure', async () => {
  const f = fixture();
  const window = candidate('S2', '2026-09-20', 60);
  await searched(f, [window]);
  f.siteCloud.answer(window.key, { cloudPct: 80 });
  await settle();
  const older = candidate('S2', '2026-08-20', 5);
  f.answer(1, [older]);
  await settle();
  f.siteCloud.fail(older.key);
  await settle();
  const listed = f
    .snap()
    .candidates.filter((c) => c.older)
    .map((c) => c.key);
  assert.deepEqual(listed, [older.key]);
  assert.equal(f.snap().recommended.key, older.key);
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

const siteWaits = (timers) =>
  [...timers.pending].filter(([, { ms }]) => ms === 3000);

/** Fire the 3 s wait for measurements (and no other timer). */
function endWait(timers) {
  const waits = siteWaits(timers);
  assert.equal(waits.length, 1, 'one 3 s wait is armed');
  const [[id, { fn }]] = waits;
  timers.pending.delete(id);
  fn();
}

const cloudyNewest = candidate('S2', '2026-09-20', 60);
const clearOlder = candidate('S2', '2026-09-18', 10);

test("the pick waits for the newest day's measurement", async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  assert.equal(f.snap().recommended, null);
  assert.equal(f.snap().siteWaiting, true);
  assert.equal(f.snap().preview.key ?? null, null);
  f.siteCloud.answer(cloudyNewest.key, { cloudPct: 3 });
  await settle();
  const snapshot = f.snap();
  assert.equal(snapshot.siteWaiting, false);
  assert.equal(snapshot.recommended.key, cloudyNewest.key);
  assert.equal(snapshot.recommended.reason, 'clear');
  assert.equal(snapshot.preview.key, cloudyNewest.key);
});

test('after 3 s the pick goes ahead on what it knows', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  endWait(f.timers);
  assert.equal(f.snap().siteWaiting, false);
  assert.equal(f.snap().recommended.key, clearOlder.key);
  assert.equal(f.snap().preview.key, clearOlder.key);
});

test('a late measurement replaces an automatic pick', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  endWait(f.timers);
  f.siteCloud.answer(cloudyNewest.key, { cloudPct: 3 });
  await settle();
  assert.equal(f.snap().preview.key, cloudyNewest.key);
});

test('a late measurement never replaces a pick the user made', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  endWait(f.timers);
  f.layer.preview(clearOlder.key);
  f.siteCloud.answer(cloudyNewest.key, { cloudPct: 3 });
  await settle();
  assert.equal(f.snap().preview.key, clearOlder.key);
});

test('a pick made during the wait stays when the wait ends', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  f.layer.preview(cloudyNewest.key);
  endWait(f.timers);
  assert.equal(f.snap().preview.key, cloudyNewest.key);
});

test('every measurement failing shows the pick at once', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  f.siteCloud.fail(cloudyNewest.key);
  await settle();
  f.siteCloud.fail(clearOlder.key);
  await settle();
  assert.equal(f.snap().siteWaiting, false);
  assert.equal(f.snap().preview.key, clearOlder.key);
});

test('a box change during the wait clears it', async () => {
  const f = fixture();
  await searched(f, [cloudyNewest, clearOlder]);
  const [[id]] = [...f.timers.pending].filter(([, { ms }]) => ms === 3000);
  f.layer.setParams(OTHER_BOX);
  assert.ok(f.timers.cleared.includes(id));
});

test('a box without 10 m days does not wait', async () => {
  const f = fixture();
  f.layer.setParams({ detail: '30m' });
  await searched(f, [candidate('S30', '2026-09-20', 5)]);
  assert.equal(f.snap().siteWaiting, false);
  assert.equal(f.snap().recommended.key, 'S30:2026-09-20');
});

test("the look-back waits for the window's measurements", async () => {
  const f = fixture();
  await searched(f, [cloudyNewest]);
  assert.equal(f.catalog.searches.length, 1);
  f.siteCloud.answer(cloudyNewest.key, { cloudPct: 2 });
  await settle();
  assert.equal(f.catalog.searches.length, 1, 'clear at the site: no look-back');
});

test('the HLS copy of an overpass measured cloudy is not a clear day', async () => {
  const f = fixture({ detail: '30m' });
  const s2 = candidate('S2', '2026-09-18', 5);
  const s30 = candidate('S30', '2026-09-18', 5);
  await searched(f, [s2, s30]);
  f.siteCloud.answer(s2.key, { cloudPct: 60 });
  await settle();
  assert.notEqual(f.snap().recommended?.key, s30.key);
  assert.equal(entry(f.snap(), s30.key).siteCloud?.cloudPct, 60);
  assert.equal(
    f.catalog.searches.length,
    2,
    'no clear day: the look-back runs',
  );
  f.layer.setParams({ maxCloud: '20' });
  await settle();
  assert.equal(entry(f.snap(), s30.key), undefined);
});

test('the pick made after the wait takes focus and the readout with it', async () => {
  const f = fixture();
  const cloudy = candidate('S2', '2026-09-20', 60);
  const clear = candidate('S2', '2026-09-18', 60);
  await searched(f, [cloudy, clear]);
  assert.equal(f.snap().siteWaiting, true);
  f.siteCloud.answer(cloudy.key, { cloudPct: 70 });
  await settle();
  f.siteCloud.answer(clear.key, { cloudPct: 2 });
  await settle();
  const s = f.snap();
  assert.equal(s.recommended.key, clear.key);
  assert.equal(s.preview.key, clear.key);
  assert.equal(s.focus?.key, clear.key);
  assert.match(s.readout, /Sep 18/);
});

/** A previewed day P measured after the user picked it, under Max cloud 20. */
async function previewMeasured(cloudPct) {
  const f = fixture();
  f.layer.setParams({ maxCloud: '20' });
  const q = candidate('S2', '2026-09-20', 10);
  const p = candidate('S2', '2026-09-18', 10);
  await searched(f, [q, p]);
  f.siteCloud.answer(q.key, { cloudPct: 5 });
  await settle();
  assert.equal(f.layer.preview(p.key), true);
  f.siteCloud.answer(p.key, { cloudPct });
  await settle();
  return { s: f.snap(), q: q.key, p: p.key };
}

test('a preview measured over Max cloud hands its slot to START HERE', async () => {
  const hidden = await previewMeasured(70);
  assert.equal(hidden.s.recommended.key, hidden.q);
  assert.equal(hidden.s.shown.a, hidden.q);
  const listed = await previewMeasured(15);
  assert.equal(listed.s.shown.a, listed.p, 'a listed preview stays');
});

test('a measurement does not bring back a day the user unpinned', async () => {
  const f = fixture();
  const r = candidate('S2', '2026-09-20', 10);
  const x = candidate('S2', '2026-09-18', 10);
  await searched(f, [r, x]);
  f.siteCloud.answer(r.key, { cloudPct: 2 });
  await settle();
  assert.equal(f.layer.setAssignment('a', r.key), true);
  assert.equal(f.layer.setAssignment('a', null), true);
  assert.equal(f.snap().shown.a, null);
  f.siteCloud.answer(x.key, { cloudPct: 70 });
  await settle();
  assert.equal(f.snap().recommended.key, r.key);
  assert.equal(f.snap().shown.a, null);
});

test('Escape stays when a measured older day joins', async () => {
  const f = fixture();
  const r = candidate('S2', '2026-09-20', 60);
  await searched(f, [r]);
  f.siteCloud.answer(r.key, { cloudPct: 70 });
  await settle();
  assert.equal(f.snap().shown.a, r.key);
  assert.equal(f.layer.clearPreview(), true);
  const older = candidate('S2', '2026-08-10', 30);
  f.answer(1, [older]);
  await settle();
  f.siteCloud.answer(older.key, { cloudPct: 2 });
  await settle();
  assert.equal(f.snap().recommended.key, older.key);
  assert.equal(f.snap().shown.a, null);
});

/** The no-clear-day note while an older day is measured, then after. */
async function olderNote(cloudPct) {
  const f = fixture();
  const r = candidate('S2', '2026-09-20', 60);
  await searched(f, [r]);
  f.siteCloud.answer(r.key, { cloudPct: 70 });
  await settle();
  const older = candidate('S2', '2026-08-10', 40);
  f.answer(1, [older]);
  await settle();
  const pending = clearDayNote(f.snap());
  f.siteCloud.answer(older.key, { cloudPct });
  await settle();
  return { pending, after: clearDayNote(f.snap()) };
}

test('no "no clear day in 90 days" while an older day is still measured', async () => {
  const clear = await olderNote(2);
  assert.doesNotMatch(clear.pending ?? '', /no clear day in 90 days/);
  assert.match(clear.after, /newest clear day/);
  const cloudy = await olderNote(70);
  assert.match(cloudy.after, /no clear day in 90 days/);
});

test('a pin restored from a link still arms the 3 s wait', async () => {
  const f = fixture();
  const r = candidate('S2', '2026-09-20', 60);
  f.layer.setParams({ ...QBOX, a: r.key });
  f.answer(0, [r]);
  await settle();
  assert.equal(f.snap().shown.a, r.key);
  assert.equal(siteWaits(f.timers).length, 1);
  endWait(f.timers);
  await settle();
  assert.equal(f.snap().siteWaiting, false);
  assert.equal(f.snap().recommended?.key, r.key);
  assert.equal(f.snap().shown.a, r.key);
});

test('an HLS day already on the map stays during the wait', async () => {
  const f = fixture({ detail: '30m' });
  const hls = candidate('S30', '2026-09-19', 3);
  const s2 = candidate('S2', '2026-09-20', 60);
  f.layer.setParams(QBOX);
  await settle();
  f.catalog.searches[0].request.onEarly?.({
    candidates: [hls],
    truncated: false,
    errors: [],
  });
  await settle();
  assert.equal(f.snap().shown.a, hls.key);
  f.answer(0, [s2, hls]);
  await settle();
  assert.equal(f.snap().siteWaiting, true);
  assert.equal(f.snap().shown.a, hls.key);
});
