import test from 'node:test';
import assert from 'node:assert/strict';
const { createRecentImageryLayer } = await import('./index.js');
const {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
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

// The 30-day window: only cloudy days.
const cloudy = [
  candidate('S30', '2026-09-20', 43),
  candidate('L30', '2026-09-12', 66),
];
// Days 31–90 back: five clear days, a cloudy one and the overview.
const older = [
  candidate('VIIRS', '2026-08-21'),
  candidate('S30', '2026-08-20', 15),
  candidate('L30', '2026-08-12', 10),
  candidate('S30', '2026-08-01', 90),
  candidate('S30', '2026-07-30', 3),
  candidate('L30', '2026-07-20', 2),
  candidate('S30', '2026-07-10', 1),
];

function fixture({ detail = '30m', enable = true } = {}) {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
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
  if (enable) layer.enable();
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
    renderer,
    thumbnails,
    answer,
    snap: () => layer.getSnapshot(),
  };
}

const olderKeys = (snapshot) =>
  snapshot.candidates.filter((c) => c.older).map((c) => c.key);

test('nothing clear in 30 days: one look-back search ending 30 days back', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  assert.equal(catalog.searches.length, 2);
  const { request } = catalog.searches[1];
  assert.equal(request.days, 60);
  assert.equal(new Date(request.now).toISOString(), '2026-08-22T23:59:59.999Z');
  assert.equal(request.s2, catalog.searches[0].request.s2, 'same sources');
  assert.equal(request.nasa, true);
  assert.equal(snap().lookback.state, 'searching');
});

test('the newest older clear day becomes START HERE and the list gains at most 3', async () => {
  const { layer, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  answer(1, older);
  await settle();
  const snapshot = snap();
  assert.deepEqual(olderKeys(snapshot), [
    'S30:2026-08-20',
    'L30:2026-08-12',
    'S30:2026-07-30',
  ]);
  assert.equal(snapshot.recommended.key, 'S30:2026-08-20');
  assert.equal(snapshot.recommended.reason, 'clear');
  assert.equal(snapshot.recommended.day, '2026-08-20');
  assert.equal(snapshot.recommended.cloud, 15);
  assert.deepEqual(snapshot.lookback, { state: 'done', days: 90 });
  assert.ok(!snapshot.candidates.some((c) => c.key === 'VIIRS:2026-08-21'));
});

test('a clear day in 30 days: no look-back', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, [...cloudy, candidate('S30', '2026-09-05', 8)]);
  await settle();
  assert.equal(catalog.searches.length, 1);
  assert.equal(snap().lookback.state, 'none');
});

for (const [name, extra] of [
  ['capped', { truncated: true }],
  ['failed', { errors: [{ product: 'L30', message: 'timeout' }] }],
  ['cut off', { s2Cutoff: '2026-09-10' }],
])
  test(`a ${name} 30-day answer skips the look-back`, async () => {
    const { layer, catalog, answer, snap } = fixture();
    layer.setParams(QBOX);
    answer(0, cloudy, extra);
    await settle();
    assert.equal(catalog.searches.length, 1);
    assert.deepEqual(snap().lookback, { state: 'incomplete', days: 30 });
  });

test('a failed look-back says 30 days', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  catalog.searches[1].reject(new Error('CMR down'));
  await settle();
  assert.deepEqual(snap().lookback, { state: 'failed', days: 30 });
  assert.deepEqual(olderKeys(snap()), []);
});

test('a look-back that got no answer is asked again at the next change', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  catalog.searches[1].reject(new Error('CMR down'));
  await settle();
  layer.setParams({ maxCloud: '10' });
  await settle();
  assert.equal(catalog.searches.length, 3);
  answer(2, older);
  await settle();
  assert.equal(snap().lookback.state, 'done');
  assert.ok(olderKeys(snap()).length > 0);
});

test('a look-back answer after the box changed is ignored', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  const stale = catalog.searches[1];
  layer.setParams(OTHER_BOX);
  assert.equal(stale.request.signal.aborted, true);
  stale.resolve({ candidates: older, truncated: false, errors: [] });
  await settle();
  assert.deepEqual(olderKeys(snap()), []);
});

test('a stricter Max cloud drops unpinned older days and decides again', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  answer(1, older);
  await settle();
  layer.setParams({ maxCloud: '10' });
  await settle();
  assert.equal(catalog.searches.length, 2, 'the answer is filtered again');
  assert.deepEqual(olderKeys(snap()), [
    'L30:2026-08-12',
    'S30:2026-07-30',
    'L30:2026-07-20',
  ]);
  assert.equal(snap().recommended.key, 'L30:2026-08-12');
});

test('a pinned older day survives a stricter Max cloud', async () => {
  const { layer, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  answer(1, older);
  await settle();
  layer.setParams({ a: 'S30:2026-08-20' });
  layer.setParams({ maxCloud: '10' });
  await settle();
  assert.ok(olderKeys(snap()).includes('S30:2026-08-20'));
  assert.equal(snap().pins.a?.key, 'S30:2026-08-20');
});

/** The one-day search a pinned day older than the window starts. */
const pinSearch = (catalog) =>
  catalog.searches.find((search) => search.request.days === 1);

for (const [age, day] of [
  ['45 days', '2026-08-07'],
  ['120 days', '2026-05-24'],
])
  test(`a link pinning a cloudy day ${age} old restores it`, async () => {
    const { layer, catalog, answer, snap } = fixture();
    const key = `S30:${day}`;
    layer.setParams({ ...QBOX, a: key });
    answer(0, cloudy);
    await settle();
    const search = pinSearch(catalog);
    assert.ok(search, 'the pinned day is searched itself');
    assert.equal(
      new Date(search.request.now).toISOString(),
      `${day}T23:59:59.000Z`,
    );
    assert.equal(search.request.s2, false);
    assert.equal(search.request.nasa, true);
    search.resolve({
      candidates: [candidate('S30', day, 70)],
      truncated: false,
      errors: [],
    });
    await settle();
    assert.equal(snap().pins.a.key, key);
    const listed = snap().candidates.find((c) => c.key === key);
    assert.equal(listed?.older, true);
  });

test('a pinned old day the catalogue no longer has is dropped', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams({ ...QBOX, a: 'S30:2026-08-07' });
  answer(0, cloudy);
  await settle();
  pinSearch(catalog).resolve({ candidates: [], truncated: false, errors: [] });
  await settle();
  assert.equal(snap().pins.a.key, null);
});

test('a pinned old day is kept when its search fails', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams({ ...QBOX, a: 'S30:2026-08-07' });
  answer(0, cloudy);
  await settle();
  pinSearch(catalog).reject(new Error('CMR down'));
  await settle();
  assert.equal(snap().pins.a.key, 'S30:2026-08-07');
  assert.ok(!snap().candidates.some((c) => c.key === 'S30:2026-08-07'));
});

test('a pinned older day stays listed when the catalog answers again', async () => {
  const { layer, catalog, answer, snap } = fixture({ detail: '10m' });
  const s2Cloudy = [candidate('S2', '2026-09-20', 43)];
  layer.setParams({ ...QBOX, a: 'S2:2026-08-07' });
  answer(0, s2Cloudy);
  await settle();
  pinSearch(catalog).resolve({
    candidates: [candidate('S2', '2026-08-07', 70)],
    truncated: false,
    errors: [],
  });
  await settle();
  const before = catalog.searches.length;
  layer.setParams({ detail: '30m' });
  await settle();
  const again = catalog.searches.at(-1);
  assert.equal(catalog.searches.length, before + 1, 'HLS is searched');
  assert.equal(again.request.days, 30);
  again.resolve({
    candidates: [...s2Cloudy, ...cloudy],
    truncated: false,
    errors: [],
  });
  await settle();
  assert.equal(snap().pins.a.key, 'S2:2026-08-07');
  assert.ok(snap().candidates.some((c) => c.key === 'S2:2026-08-07'));
});

test('a restore while the layer is off searches nothing, and enable starts with 30 days', async () => {
  const { layer, catalog, snap } = fixture({ enable: false });
  layer.setParams({ ...QBOX, maxCloud: '20' }, { origin: 'local-restore' });
  await settle();
  assert.equal(snap().enabled, false);
  assert.equal(catalog.searches.length, 0);
  layer.enable();
  await settle();
  assert.equal(catalog.searches.at(-1)?.request.days, 30);
});

const lookedBack = async ({ layer, answer, thumbnails }) => {
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  answer(1, older);
  await settle();
  thumbnails.probeRequested('present');
  await settle();
};

test('a Max cloud change that keeps the older days keeps the drape', async () => {
  const f = fixture();
  await lookedBack(f);
  assert.equal(f.renderer.getOwned().a?.key, 'S30:2026-08-20');
  f.layer.setParams({ maxCloud: '50' });
  await settle();
  f.thumbnails.probeRequested('present');
  await settle();
  assert.equal(f.snap().recommended.key, 'S30:2026-08-20');
  assert.equal(f.renderer.getOwned().a?.key ?? null, 'S30:2026-08-20');
});

test('a Max cloud change keeps a clicked older day that still qualifies', async () => {
  const f = fixture();
  await lookedBack(f);
  assert.equal(f.layer.preview('S30:2026-07-30'), true);
  await settle();
  f.layer.setParams({ maxCloud: '10' });
  await settle();
  f.thumbnails.probeRequested('present');
  await settle();
  assert.ok(olderKeys(f.snap()).includes('S30:2026-07-30'));
  assert.equal(f.renderer.getOwned().a?.key ?? null, 'S30:2026-07-30');
});

test('a pinned older day does not count as a clear day of the window', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams(QBOX);
  answer(0, cloudy);
  await settle();
  answer(1, older);
  await settle();
  layer.setParams({ a: 'L30:2026-08-12' });
  layer.setParams({ maxCloud: '20' });
  await settle();
  assert.equal(catalog.searches.length, 2, 'the cached answer is reused');
  assert.deepEqual(olderKeys(snap()), [
    'S30:2026-08-20',
    'L30:2026-08-12',
    'S30:2026-07-30',
  ]);
  assert.equal(snap().recommended.key, 'S30:2026-08-20');
  assert.deepEqual(snap().lookback, { state: 'done', days: 90 });
});

test('an early NASA answer keeps an old HLS pin for its own search', async () => {
  const { layer, catalog, answer, snap } = fixture();
  layer.setParams({ ...QBOX, a: 'S30:2026-08-07' });
  const primary = catalog.searches[0];
  assert.equal(primary.request.s2, true, 'the 30 m tier also asks Sentinel-2');
  primary.request.onEarly({ candidates: cloudy, truncated: false, errors: [] });
  assert.equal(layer.getParams().a, 'S30:2026-08-07');
  answer(0, cloudy);
  await settle();
  const search = pinSearch(catalog);
  assert.ok(search, 'the final answer starts the one-day search');
  search.resolve({
    candidates: [candidate('S30', '2026-08-07', 70)],
    truncated: false,
    errors: [],
  });
  await settle();
  assert.equal(snap().pins.a.key, 'S30:2026-08-07');
});

test('a restored old pin keeps focus until its own search finds it', async () => {
  const { layer, catalog, answer, snap, thumbnails } = fixture();
  const old = 'S30:2026-05-24';
  layer.setParams({ ...QBOX, a: old, mode: 0 });
  answer(0, [candidate('S30', '2026-09-18', 5), ...cloudy]);
  await settle();
  thumbnails.probeRequested('present');
  await settle();
  pinSearch(catalog).resolve({
    candidates: [candidate('S30', '2026-05-24', 30)],
    truncated: false,
    errors: [],
  });
  await settle();
  thumbnails.probeRequested('present');
  await settle();
  assert.equal(snap().shown.a, old);
  assert.equal(snap().focus?.key, old);
});
