// The satellite filter: Any, or the days the ticked satellites took.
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
const took = (day, satellites, product = 'S30', cloud = 5) => ({
  ...candidate(product, day, cloud),
  satellites,
});

// Newest first: the overview, then Sentinel-2B, Landsat 9, Sentinel-2C and
// a day both Sentinel-2B and 2C crossed.
const viirs = took('2026-09-21', ['N21'], 'VIIRS');
const b20 = took('2026-09-20', ['S2B']);
const l19 = took('2026-09-19', ['L9'], 'L30');
const c18 = took('2026-09-18', ['S2C'], 'S30', 60);
const bc17 = took('2026-09-17', ['S2B', 'S2C']);
const ALL = [viirs, b20, l19, c18, bc17];

async function fixture({ before = null } = {}) {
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
  layer.setParams({ detail: '250m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  layer.enable();
  if (before) layer.setParams(before);
  layer.setParams(QBOX);
  for (const search of catalog.searches)
    search.resolve({ candidates: ALL, errors: [], s2Cutoff: null });
  await settle();
  return { layer, snap: () => layer.getSnapshot() };
}
const keys = (snapshot) => snapshot.candidates.map((c) => c.key);

test('Any lists every day and names the satellites the days came from', async () => {
  const { layer, snap } = await fixture();
  assert.deepEqual(
    keys(snap()),
    ALL.map((c) => c.key),
  );
  assert.deepEqual(snap().satellitePicks, []);
  assert.deepEqual(snap().satellites, ['S2B', 'S2C', 'L9', 'N21']);
  assert.equal(layer.getParams().satellite, 'any');
});

test('a satellite lists only the days it took, a shared day included', async () => {
  const { layer, snap } = await fixture();
  layer.setParams({ satellite: 'S2B' });
  assert.deepEqual(keys(snap()), [b20.key, bc17.key]);
  assert.deepEqual(snap().satellitePicks, ['S2B']);
  assert.equal(snap().satelliteHiddenCount, 3);
  assert.equal(layer.getParams().satellite, 'S2B');
  // The filter list keeps every satellite, so another can be chosen.
  assert.deepEqual(snap().satellites, ['S2B', 'S2C', 'L9', 'N21']);
  layer.setParams({ satellite: 'any' });
  assert.equal(keys(snap()).length, ALL.length);
  assert.equal(snap().satelliteHiddenCount, 0);
});

test('START HERE picks from the chosen satellite’s days', async () => {
  const { layer, snap } = await fixture();
  layer.setParams({ satellite: 'S2C' });
  assert.equal(snap().recommended?.key, bc17.key);
});

test('a pinned day stays listed whatever the filter, and an unknown satellite changes nothing', async () => {
  const { layer, snap } = await fixture({ before: { a: l19.key } });
  layer.setParams({ satellite: 'S2B' });
  assert.deepEqual(keys(snap()), [b20.key, l19.key, bc17.key]);
  layer.setParams({ satellite: 'S1A' });
  assert.deepEqual(snap().satellitePicks, ['S2B']);
  // One unknown id in a list changes nothing either.
  layer.setParams({ satellite: 'S2C,S1A' });
  assert.deepEqual(snap().satellitePicks, ['S2B']);
});

test('with Max cloud on as well, the empty list says the satellite hid them', async () => {
  const { layer, snap } = await fixture({ before: { maxCloud: '50' } });
  layer.setParams({ satellite: 'S2C' });
  assert.deepEqual(keys(snap()), [bc17.key]);
  // Sentinel-2C's 60% day is the cloud limit's; the rest are the satellite's.
  assert.equal(snap().cloudHiddenCount, 1);
  assert.equal(snap().satelliteHiddenCount, 3);
});

test('unfilteredCandidates gives every day the satellite and Max cloud filters hide', async () => {
  const { layer, snap } = await fixture({ before: { maxCloud: '50' } });
  layer.setParams({ satellite: 'S2B' });
  assert.deepEqual(keys(snap()), [b20.key, bc17.key]);
  assert.deepEqual(
    layer.unfilteredCandidates().map((c) => c.key),
    ALL.map((c) => c.key),
  );
});

test('several ticked satellites list the days any of them took', async () => {
  const { layer, snap } = await fixture();
  // Given in any order, kept in display order.
  layer.setParams({ satellite: 'L9,S2B' });
  assert.deepEqual(keys(snap()), [b20.key, l19.key, bc17.key]);
  assert.deepEqual(snap().satellitePicks, ['S2B', 'L9']);
  assert.equal(snap().satelliteHiddenCount, 2);
  assert.equal(layer.getParams().satellite, 'S2B,L9');
  layer.setParams({ satellite: ['S2C', 'N21'] });
  assert.deepEqual(keys(snap()), [viirs.key, c18.key, bc17.key]);
  // Nothing ticked is Any.
  layer.setParams({ satellite: [] });
  assert.deepEqual(snap().satellitePicks, []);
  assert.equal(layer.getParams().satellite, 'any');
});

test('each satellite comes with the finest resolution of its days, whatever is ticked', async () => {
  const { layer, snap } = await fixture();
  layer.setParams({ satellite: 'L9' });
  await settle();
  assert.deepEqual(snap().satelliteMetres, {
    S2B: 30,
    S2C: 30,
    L9: 30,
    N21: 250,
  });
});

test('ticks set through setSatellites reach the link; Clear publishes Any', async () => {
  const { layer } = await fixture();
  const adopted = [];
  layer.attachDataManager({
    adoptLayerParams: (id, params) => {
      adopted.push(params);
      return true;
    },
  });
  assert.equal(layer.setSatellites(['S2C', 'L9']), true);
  const ticked = layer.getParams().satellite;
  assert.notEqual(ticked, 'any');
  assert.deepEqual(adopted, [{ satellite: ticked }]);
  assert.equal(layer.setSatellites(['L9', 'S2C']), false, 'the same ticks');
  assert.equal(adopted.length, 1, 'nothing new to publish');
  assert.equal(layer.setSatellites([]), true);
  assert.deepEqual(adopted.at(-1), { satellite: 'any' });
});
