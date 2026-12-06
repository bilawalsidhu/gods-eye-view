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

function fixture() {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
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
  return { layer, catalog, answer, snap: () => layer.getSnapshot() };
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
  assert.equal(new Date(request.now).toISOString(), '2026-08-22T15:00:00.000Z');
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
    assert.deepEqual(snap().lookback, { state: 'skipped', days: 30 });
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
