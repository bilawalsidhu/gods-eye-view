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

const QBOX = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };

// Newest first: the overview, then optical days at 80, 40, 15 and 5% cloud.
const viirs = candidate('VIIRS', '2026-09-21');
const c80 = candidate('S30', '2026-09-20', 80);
const c40 = candidate('S30', '2026-09-19', 40);
const c15 = candidate('S30', '2026-09-18', 15);
const c5 = candidate('L30', '2026-09-17', 5);
const ALL = [viirs, c80, c40, c15, c5];

async function fixture({
  days = ALL,
  detail = '250m',
  before = null,
  watch = null,
} = {}) {
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: manualTimers().setTimeoutImpl,
    clearTimeoutImpl: manualTimers().clearTimeoutImpl,
  });
  layer.setParams({ detail });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  if (watch) layer.subscribe(watch);
  layer.enable();
  if (before) layer.setParams(before);
  layer.setParams(QBOX);
  for (const search of catalog.searches)
    search.resolve({ candidates: days, errors: [], s2Cutoff: null });
  await settle();
  return { layer, snap: () => layer.getSnapshot() };
}
const keys = (snapshot) => snapshot.candidates.map((c) => c.key);

test('Any lists every day', async () => {
  const { layer, snap } = await fixture();
  assert.deepEqual(
    keys(snap()),
    ALL.map((c) => c.key),
  );
  const controls = layer.getRowControls();
  assert.equal(controls.slider.valueText, 'Any');
  assert.equal(controls.slider.value, 0);
  assert.equal(controls.info, undefined);
  assert.equal(layer.getParams().maxCloud, 'any');
});

test('the Max cloud slider sits beside DETAIL', async () => {
  const { layer } = await fixture();
  const { segmented, slider } = layer.getRowControls();
  assert.equal(segmented.id, 'detail');
  assert.equal(slider.id, 'max-cloud');
  assert.equal(slider.label, 'Max cloud');
  assert.equal(slider.ariaLabel, 'Highest cloud cover to list');
  assert.deepEqual([slider.min, slider.max, slider.step], [0, 3, 1]);
  assert.deepEqual(
    slider.ticks.map((tick) => [tick.at, tick.label]),
    [
      [0, 'Any'],
      [1 / 3, '50'],
      [2 / 3, '20'],
      [1, '10'],
    ],
  );
  assert.deepEqual(
    [0, 1, 2, 3].map((step) => slider.params(step)),
    [
      { maxCloud: 'any' },
      { maxCloud: '50' },
      { maxCloud: '20' },
      { maxCloud: '10' },
    ],
  );
});

test('≤20% hides the 40% and 80% days and keeps the overview', async () => {
  const { layer, snap } = await fixture();
  layer.setParams({ maxCloud: '20' });
  assert.deepEqual(keys(snap()), [viirs.key, c15.key, c5.key]);
  const controls = layer.getRowControls();
  assert.equal(controls.slider.value, 2);
  assert.equal(controls.slider.valueText, '≤ 20%');
  assert.equal(controls.info, '3 of 5 days shown');
  assert.equal(snap().maxCloud, 20);
});

test('START HERE picks only from the days that remain', async () => {
  const { layer, snap } = await fixture();
  assert.equal(snap().recommended.key, c15.key);
  layer.setParams({ maxCloud: '10' });
  assert.equal(snap().recommended.key, c5.key);
  assert.equal(snap().shown.a, c5.key);
});

test('a pinned cloudy day stays listed and draped', async () => {
  const { layer, snap } = await fixture();
  assert.equal(layer.setAssignment('a', c80.key), true);
  layer.setParams({ maxCloud: '20' });
  const pinned = snap().candidates.find((c) => c.key === c80.key);
  assert.equal(pinned?.pinned, 'a');
  assert.equal(snap().shown.a, c80.key);
  assert.equal(layer.getRowControls().info, '4 of 5 days shown');
});

test('an unpinned cloudy day leaves the list', async () => {
  const { layer, snap } = await fixture();
  layer.setAssignment('a', c80.key);
  layer.setParams({ maxCloud: '20' });
  layer.setAssignment('a', null);
  assert.equal(keys(snap()).includes(c80.key), false);
  assert.notEqual(snap().shown.a, c80.key);
});

test('a hidden clicked preview leaves the map', async () => {
  const { layer, snap } = await fixture();
  assert.equal(layer.preview(c40.key), true);
  assert.equal(snap().shown.a, c40.key);
  layer.setParams({ maxCloud: '20' });
  assert.notEqual(snap().shown.a, c40.key);
  assert.ok(keys(snap()).includes(snap().focus.key));
});

test('a limit that hides every day says so in the count', async () => {
  const { layer, snap } = await fixture({ days: [c80, c40], detail: '30m' });
  layer.setParams({ maxCloud: '10' });
  assert.deepEqual(keys(snap()), []);
  assert.equal(snap().error, null);
  assert.equal(snap().shown.a, null);
  assert.equal(layer.getRowControls().info, '0 of 2 days shown');
});

test('a limit set before results never previews a cloudy day', async () => {
  const seen = new Set();
  const { snap } = await fixture({
    before: { maxCloud: '10' },
    watch: (snapshot) => {
      if (!snapshot) return;
      for (const key of [
        snapshot.shown.a,
        snapshot.shown.b,
        snapshot.auto?.key,
        snapshot.recommended?.key,
      ])
        if (key) seen.add(key);
    },
  });
  for (const cloudy of [c80, c40, c15])
    assert.equal(seen.has(cloudy.key), false);
  assert.equal(snap().shown.a, c5.key);
});

test('getParams and setParams carry Max cloud; an unknown value is ignored', async () => {
  const { layer } = await fixture();
  layer.setParams({ maxCloud: '20' });
  assert.equal(layer.getParams().maxCloud, '20');
  layer.setParams({ maxCloud: '33' });
  assert.equal(layer.getParams().maxCloud, '20');
  layer.setParams({ maxCloud: 'any' });
  assert.equal(layer.getParams().maxCloud, 'any');
});
