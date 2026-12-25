import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselLayer } from './index.js';
import { createVesselState } from './state.js';
import { createVesselSource } from '../../sources/live/standalone.js';
import {
  LAYER_COUNTS_REFETCH_MS,
  selectCountTiles,
  worldwideCountOf,
} from '../../ui/layerCounts.js';
import { presentLayerCount } from '../../ui/layerPanel.js';
import { worldClock } from '../../time/worldClock.js';
import * as Cesium from 'cesium';
import { createIconBook } from '../../render/motion/iconBook.js';
import { liftedForHorizon } from '../../geo/horizon.js';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { aidSprite, vesselSprite } from '../../data/vesselSprites.js';
import { VESSEL_KIND_STYLES } from '../../data/vesselTypes.js';
import { AID_TO_NAVIGATION_STYLE } from '../../data/vesselLabels.js';
import { cssColor } from '../../render/color.js';

/** A query port with nothing on screen: the viewer doubles have no scene. */
const offscreen = {
  project: () => null,
  projectMany: (source, out) => out.fill(NaN),
};

const noop = () => {};
function services() {
  return {
    context: {
      clearSelectedEntityContextForLayer: noop,
      registerEntityContext: () => null,
    },
    trails: {
      createTrail: () => ({ setPositions: noop, clear: noop, destroy: noop }),
    },
    labels: { formatKnots: (knots) => `${knots} kt` },
    picking: { unregisterPickOwner: noop },
    overlay: {
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
      clearOverlaySource: noop,
    },
    geoid: {},
    sprites: {},
    focus: {
      focusNowMs: (now) => now,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
      forgetSpriteFocus: noop,
    },
    worldFocus: {},
    render: {
      holdContinuousRender: noop,
      releaseContinuousRender: noop,
      governorRequestRender: noop,
    },
  };
}
function setup(source, options = {}, viewer = {}) {
  const layer = createVesselLayer({ source, services: services(), options });
  const icons = createIconBook();
  if (viewer.camera)
    bindFakeCesiumCamera(viewer, { query: offscreen, draw: fakeDrawPort() });
  layer.testing._setVesselStateForTest({ viewer, icons });
  let now = 1000;
  layer.testing._setAisRuntimeForTest({
    now: () => now,
    setTimeout,
    clearTimeout,
  });
  return {
    layer,
    icons,
    advance: (ms) => {
      now += ms;
    },
  };
}
const observation = (id, reference = id) => ({
  id,
  reference,
  latitude: 51.93,
  longitude: 4.05,
  name: id,
  observedAtMs: 500,
  speedMps: 4,
  headingDeg: 180,
  courseDeg: 170,
});
const snapshot = (records, extra = {}) => ({
  records,
  source: 'Fixture vessels',
  complete: true,
  stale: false,
  freshness: 'current',
  observedAtMs: 500,
  transportStatus: 'live',
  rawRowCount: records.length,
  ...extra,
});

test('vessel construction is inert and each instance owns its records and clock', () => {
  let requested = 0;
  const source = {
    getSnapshot() {
      requested++;
    },
  };
  const one = createVesselState({ source, services: services() });
  const two = createVesselState({ source, services: services() });
  assert.notEqual(one.state, two.state);
  assert.notEqual(one.state.records.byId, two.state.records.byId);
  assert.notEqual(one.state.feed, two.state.feed);
  assert.notEqual(one.state.records.all, two.state.records.all);
  assert.notEqual(one.state.records.unkeyed, two.state.records.unkeyed);
  assert.notEqual(one.state.trailPositions, two.state.trailPositions);
  const { layer } = setup(source);
  const other = createVesselLayer({ source, services: services() });
  layer.testing.parts.lifecycle.beginAisSession();
  assert.equal(other.getStats().loading, false);
  assert.equal(requested, 0);
  layer.testing._setVesselStateForTest({ enabled: false });
});

test('missing vessel source fails before mutating the viewer', () => {
  const layer = createVesselLayer({ services: services() });
  assert.throws(() => layer.init({}), /snapshot source/);
  layer.setSource({ getSnapshot: noop });
});

test('a capped snapshot reports its cap and total in the layer stats', async () => {
  let current = snapshot([observation('111')], {
    capped: true,
    totalCount: 215047,
  });
  const { layer } = setup({
    async getSnapshot() {
      return current;
    },
  });
  await layer.update();
  assert.equal(layer.getStats().capped, true);
  assert.equal(layer.getStats().totalCount, 215047);
  current = snapshot([observation('111')]);
  await layer.update();
  assert.equal(layer.getStats().capped, false);
  assert.equal(layer.getStats().totalCount, null);
});

function vesselCounts(layer, summary) {
  const id = 'ais-live-vessels';
  const now = Date.now();
  const stats = layer.getStats();
  const [tile] = selectCountTiles([{ id, enabled: true, stats }], {
    worldwide: summary ? { [id]: { count: summary, at: now } } : {},
    recent: () => null,
    now,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  return [presentLayerCount(stats).text, tile.count, tile.shown];
}

test('a vessel cap pairs only compatible subscriptions with the worldwide summary', async () => {
  const now = Date.now();
  const body = {
    rows: [{ mmsi: '366999001', lat: 4.2, lon: 6.2 }],
    status: 'live',
    countScope: 'truncated',
  };
  const { layer } = setup(
    createVesselSource({ fetchImpl: async () => Response.json(body) }),
  );
  const read = async (summary = 2) => {
    await layer.update();
    return vesselCounts(layer, summary);
  };
  // Older responses omit the total. A regional subscription and the mixed
  // cache just after switching back explicitly withhold it.
  assert.deepEqual(await read(), ['1', 2, null]);
  body.truncated = true;
  body.totalCount = null;
  for (const scope of ['configured-region', 'warming-up']) {
    body.countScope = scope;
    assert.deepEqual(await read(), ['1', 2, null], scope);
  }
  const shipTime = now - 20 * 60_000;
  body.countScope = 'warming-up';
  body.totalCount = 3;
  body.totalCountAt = new Date(shipTime).toISOString();
  body.newestPositionAt = new Date(now).toISOString();
  assert.deepEqual(await read(null), ['1 of 3', 1, null]);
  assert.equal(
    worldwideCountOf(null, 'ais-live-vessels', 'nominal', layer.getStats()),
    null,
  );
  assert.deepEqual(await read(), ['1 of 3', 2, null]);
  body.countScope = 'truncated';
  assert.deepEqual(await read(), ['1 of 3', 3, 1]);
  assert.equal(layer.getStats().totalCountAt, shipTime);
  assert.equal(layer.getStats().lastUpdate, now);
});

test('a legacy vessel cut never pairs with an independently configured count service', async () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({
    mmsi: `36699901${i}`,
    lat: 4.2 + i,
    lon: 6.2,
  }));
  const body = { rows, status: 'live', countScope: 'truncated' };
  const { layer } = setup(
    createVesselSource({ fetchImpl: async () => Response.json(body) }),
  );
  await layer.update();
  // Another provider's summary, or an older poll of the same feed.
  for (const summary of [34000, 17000]) {
    const [row, count, shown] = vesselCounts(layer, summary);
    assert.equal(row, '3');
    assert.equal(count, summary, 'the summary stays a last-known total');
    assert.equal(shown, null);
  }
  assert.equal(layer.getStats().totalCountWorldwide, false);
});

test('a capped vessel source needs confirmed coverage to use a worldwide summary', async () => {
  const current = snapshot([observation('111')], {
    capped: true,
    loadedCountArea: { lat: 51.93, lon: 4.05, radiusKm: 25 },
  });
  const { layer } = setup({ getSnapshot: async () => current });
  await layer.update();
  assert.deepEqual(vesselCounts(layer, 1000), ['1', 1000, null]);
  current.totalCount = 10;
  await layer.update();
  assert.deepEqual(vesselCounts(layer, 1000), ['1 of 10', 1000, null]);
  delete current.loadedCountArea;
  await layer.update();
  assert.deepEqual(vesselCounts(layer, 1000), ['1 of 10', 1000, null]);
});

test('a vessel cap follows the applied snapshot across live and replay', async (t) => {
  const now = Date.now();
  const poll = (totalCount) =>
    snapshot([observation('111')], { capped: true, totalCount });
  const replay = Promise.withResolvers();
  const live = Promise.withResolvers();
  let answer = poll(20);
  const { layer } = setup({
    timeline: {
      stepMs: 60_000,
      coverage: () => ({ start: now - 7_200_000, end: now }),
    },
    getSnapshot: async () => answer,
  });
  const { timeline } = layer.testing.vesselState;
  t.after(() => {
    timeline.stop();
    worldClock.goLive();
  });
  const invalidate = t.mock.fn();
  layer.testing._setVesselStateForTest({ viewer: {}, panel: { invalidate } });
  const row = () => presentLayerCount(layer.getStats()).text;
  timeline.start();
  await layer.update();
  assert.equal(row(), '1 of 20');
  answer = replay.promise;
  invalidate.mock.resetCalls();
  worldClock.seek(now - 3_600_000);
  await new Promise(setImmediate);
  assert.equal(row(), '1');
  assert.ok(invalidate.mock.callCount());
  replay.resolve(poll(10));
  await new Promise(setImmediate);
  assert.equal(row(), '1 of 10');
  answer = live.promise;
  invalidate.mock.resetCalls();
  worldClock.goLive();
  await new Promise(setImmediate);
  assert.equal(row(), '1');
  assert.ok(invalidate.mock.callCount());
  invalidate.mock.resetCalls();
  live.resolve(poll(10));
  await new Promise(setImmediate);
  assert.equal(row(), '1 of 10');
  assert.ok(invalidate.mock.callCount(), 'same total, new clock mode');
});

test('partial observations retain missing contacts only until their receipt deadline', async () => {
  let current = snapshot([observation('111'), observation('222')]);
  const { layer, advance } = setup({
    async getSnapshot() {
      return current;
    },
  });
  await layer.update();
  current = snapshot([observation('111')], { complete: false, rawRowCount: 2 });
  await layer.update();
  assert.equal(layer.hasContact('222'), true);
  assert.equal(layer.getStats().stale, false);
  assert.equal(layer.getStats().partial, true);
  assert.equal(layer.getStats().rawRowCount, 2);
  assert.equal(layer.getStats().acceptedRowCount, 1);
  assert.equal(layer.getStats().lastUpdate, 500);
  advance(5 * 60 * 1000);
  await layer.update();
  assert.equal(layer.hasContact('222'), false);
});

test('a complete feed still removes an absent unselected vessel immediately', async () => {
  let current = snapshot([observation('111'), observation('222')]);
  const { layer } = setup({
    async getSnapshot() {
      return current;
    },
  });
  await layer.update();
  current = snapshot([observation('111')]);
  await layer.update();
  assert.equal(layer.hasContact('222'), false);
});

test('an incomplete feed bounds its retained union to the configured row budget', async () => {
  let current = snapshot(
    Array.from({ length: 500 }, (_, i) => observation(String(i + 1000))),
  );
  const { layer } = setup(
    {
      async getSnapshot() {
        return current;
      },
    },
    { maxRows: 500 },
  );
  await layer.update();
  current = snapshot(
    Array.from({ length: 500 }, (_, i) => observation(String(i + 2000))),
    { complete: false },
  );
  await layer.update();
  assert.equal(layer.getStats().count, 500);
  assert.equal(layer.hasContact('1000'), false);
  assert.equal(layer.hasContact('2000'), true);
});

test('unknown source time does not become fresh at the time of receipt', async () => {
  const { layer } = setup({
    async getSnapshot() {
      return snapshot([observation('111')], {
        observedAtMs: null,
        freshness: 'unknown',
      });
    },
  });
  await layer.update();
  assert.equal(layer.getStats().lastUpdate, null);
  assert.equal(layer.getStats().stale, true);
});

test('refresh replaces the history reference and clearing selection cancels late history', async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let current = snapshot([observation('111', 'old-reference')]);
  let request;
  let resolveTrack;
  const { layer } = setup({
    async getSnapshot() {
      return current;
    },
    getTrack(reference, { signal }) {
      request = { reference, signal };
      return new Promise((resolve) => {
        resolveTrack = resolve;
      });
    },
  });
  await layer.update();
  current = snapshot([observation('111', 'new-reference')]);
  await layer.update();
  assert.equal(layer.selectById('111'), true);
  assert.equal(request.reference, 'new-reference');
  layer.clearSelection();
  assert.equal(request.signal.aborted, true);
  resolveTrack({ records: [{ latitude: 51.94, longitude: 4.04 }] });
  await new Promise(setImmediate);
  assert.equal(layer.testing._getVesselStateForTest().trailPositionCount, 0);
});

test('destroy cancels pending observations and ignores their later completion', async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let requestSignal;
  let resolve;
  const { layer } = setup({
    getSnapshot(_query, { signal }) {
      requestSignal = signal;
      return new Promise((done) => {
        resolve = done;
      });
    },
  });
  const pending = layer.update();
  layer.destroy();
  assert.equal(requestSignal.aborted, true);
  resolve(snapshot([observation('111')]));
  await pending;
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.hasContact('111'), null);
});

test('partial-feed expiry releases a selected vessel and its pending trail', async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let current = snapshot([observation('111'), observation('222')]);
  let signal;
  let finish;
  const { layer, advance } = setup({
    async getSnapshot() {
      return current;
    },
    getTrack(_reference, options) {
      signal = options.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await layer.update();
  layer.selectById('222');
  current = snapshot([observation('111')], { complete: false });
  await layer.update();
  assert.equal(layer.getSelectedInfo().id, '222');
  assert.equal(signal.aborted, false);
  advance(5 * 60 * 1000);
  await layer.update();
  assert.equal(layer.getSelectedInfo(), null);
  assert.equal(signal.aborted, true);
  finish({ records: [] });
  await new Promise(setImmediate);
  assert.equal(layer.testing._getVesselStateForTest().trailPositionCount, 0);
});

test('refresh keeps the icon row and its pick identity, and eviction releases the row', async () => {
  let current = snapshot([observation('111')]);
  const { layer, icons } = setup({ getSnapshot: async () => current });
  await layer.update();
  assert.deepEqual(icons.ids(), ['111']);
  const meta = icons.item('111').meta;
  const drawn = () => icons.item('111').pos;
  const near = (a, b) => Cesium.Cartesian3.distance(a, b) < 0.01;
  assert.ok(near(layer.findByQuery('111').position, drawn()));
  const oldPosition = drawn();
  current = snapshot([{ ...observation('111'), longitude: 4.06 }]);
  await layer.update();
  assert.equal(icons.size, 1);
  assert.equal(
    icons.item('111').meta,
    meta,
    'focus identity survives a refresh',
  );
  assert.ok(!near(drawn(), oldPosition));
  assert.ok(near(layer.findByQuery('111').position, drawn()));
  current = snapshot([observation('222')]);
  await layer.update();
  assert.equal(icons.has('111'), false);
  assert.equal(layer.findByQuery('111'), null);
});

test('partial vessel snapshots preserve freshness and recover after a complete update', async (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const { vesselSnapshot } = await import('../../sources/live/vessels.js');
  const { layerFeedState } = await import('../../data/feedState.js');
  const valid = {
    mmsi: '123456789',
    lat: 51.93,
    lon: 4.05,
    last_position_epoch: 1,
  };
  let current = vesselSnapshot({
    rows: [valid, { ...valid }, { mmsi: '987654321', lat: 200, lon: 4 }],
    status: 'live',
  });
  const { layer } = setup({ getSnapshot: async () => current });
  await layer.update();
  assert.equal(layer.getStats().partial, true);
  assert.equal(layer.getStats().stale, false);
  assert.equal(layer.getStats().rawRowCount, 3);
  assert.equal(layer.getStats().acceptedRowCount, 1);
  assert.equal(layerFeedState(layer.getStats()), 'partial');
  assert.equal(layer.hasContact('123456789'), true);

  for (const extra of [
    { stale: true },
    { freshness: 'stale' },
    { freshness: 'unknown', observedAtMs: null },
    { transportStatus: 'stale' },
  ]) {
    const original = current;
    current = { ...original, ...extra };
    await layer.update();
    assert.equal(layer.getStats().partial, true);
    assert.equal(layerFeedState(layer.getStats()), 'stale');
    current = original;
  }
  current = { ...current, transportStatus: 'reconnecting' };
  await layer.update();
  assert.equal(layerFeedState(layer.getStats()), 'degraded');
  assert.match(layer.getStats().error, /reconnecting/);

  current = vesselSnapshot({ rows: [valid], status: 'live' });
  await layer.update();
  assert.equal(layer.getStats().partial, false);
  assert.equal(layer.getStats().stale, false);
  assert.equal(layer.getStats().error, null);
  assert.equal(layerFeedState(layer.getStats()), 'nominal');
  current = { ...current, complete: false };
  await layer.update();
  assert.equal(layer.getStats().partial, true);
  layer.destroy();
  assert.equal(layer.getStats().partial, false);
});

test('authoritative empty coverage clears old contacts without declaring an outage', async () => {
  let current = snapshot([observation('111')]);
  const { layer } = setup({
    async getSnapshot() {
      return current;
    },
  });
  await layer.update();
  current = snapshot([], { observedAtMs: null, lastMessageAt: 500 });
  await layer.update();
  assert.ok(!layer.hasContact('111'));
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getStats().error, null);
  assert.equal(layer.getStats().stale, false);
  assert.equal(layer.getStats().lastUpdate, null);
});

test('empty coverage cannot hide stale, incomplete or rejected source data', async () => {
  for (const patch of [
    { freshness: 'unknown' },
    { freshness: 'stale' },
    { complete: false },
    { rawRowCount: 1 },
    { transportStatus: 'stale' },
    { lastMessageAt: null },
  ]) {
    let current = snapshot([observation('111')]);
    const { layer } = setup({
      async getSnapshot() {
        return current;
      },
    });
    await layer.update();
    current = snapshot([], {
      observedAtMs: null,
      lastMessageAt: 500,
      ...patch,
    });
    await layer.update();
    assert.equal(layer.hasContact('111'), true, JSON.stringify(patch));
    assert.ok(layer.getStats().error, JSON.stringify(patch));
  }
});

test('cards and detection judge the horizon where the icon shader culls the row', async () => {
  // A camera over the limb that sees the row's cull point (lifted to 12 m) but
  // not the drawn position (3 m above the ellipsoid before the geoid loads).
  const ship = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 3);
  const lifted = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 12);
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, ship);
  let positionWC = null;
  for (let lon = 4.05; lon < 40 && !positionWC; lon += 0.0005) {
    occluder.cameraPosition = Cesium.Cartesian3.fromDegrees(
      lon,
      51.93,
      400_000,
    );
    if (occluder.isPointVisible(lifted) && !occluder.isPointVisible(ship))
      positionWC = occluder.cameraPosition;
  }
  assert.ok(positionWC, 'found a camera between the two horizons');
  const viewer = { camera: { positionWC, heading: 0, pitch: 0, roll: 0 } };
  const current = snapshot([observation('111')]);
  const { layer, icons } = setup(
    { getSnapshot: async () => current },
    {},
    viewer,
  );
  await layer.update();
  occluder.cameraPosition = positionWC;
  assert.equal(
    occluder.isPointVisible(liftedForHorizon(icons.item('111').pos)),
    true,
  );
  assert.deepEqual(
    layer.getDetectableObjects().map((entry) => entry.sourceId),
    ['111'],
  );
  layer.testing._setVesselStateForTest({ enabled: false });
});

test('vessel stats name the provider the last snapshot reported', async () => {
  const { layer } = setup({
    label: 'Vessels',
    async getSnapshot() {
      return snapshot([observation('111')], { source: 'Datalastic' });
    },
  });
  assert.equal(layer.getStats().source, 'Vessels');
  await layer.update();
  assert.equal(layer.getStats().source, 'Datalastic');
});

test('two vessels sharing an MMSI under different ids stay two vessels', async () => {
  const shared = (id, longitude) => ({
    ...observation(id),
    mmsi: '123456789',
    longitude,
    name: `HULL ${id}`,
  });
  const { layer, icons } = setup({
    getSnapshot: async () =>
      snapshot([shared('hull-a', 4.05), shared('hull-b', 4.25)]),
  });
  await layer.update();
  assert.equal(layer.getStats().count, 2);
  assert.equal(icons.size, 2);
  assert.equal(layer.hasContact('hull-a'), true);
  assert.equal(layer.hasContact('hull-b'), true);
  // An MMSI is not a key, but a link naming one still finds a vessel with it.
  assert.equal(layer.hasContact('123456789'), true);
  assert.equal(layer.hasContact('987654321'), false);
  assert.deepEqual(
    layer
      .getAllPositions()
      .map(({ id }) => id)
      .sort(),
    ['hull-a', 'hull-b'],
  );
  assert.equal(layer.selectById('hull-b'), true);
  assert.deepEqual(
    [layer.getSelectedInfo().id, layer.getSelectedInfo().mmsi],
    ['hull-b', '123456789'],
  );
  assert.equal(
    layer.selectById('123456789'),
    true,
    'a link naming the MMSI selects a vessel with it',
  );
  assert.equal(layer.getSelectedInfo().mmsi, '123456789');
  assert.equal(layer.selectById('hull-b'), true);
  // A lookup by the shared MMSI still finds a vessel that has it.
  assert.equal(layer.findByQuery('123456789').mmsi, '123456789');
});

test('a vessel with an id and no MMSI renders and can be selected', async () => {
  const { layer, icons } = setup({
    getSnapshot: async () =>
      snapshot([{ ...observation('7f3c9a10-provider-id'), name: 'NO MMSI' }]),
  });
  await layer.update();
  // Its icon row is keyed by its id.
  assert.deepEqual(icons.ids(), ['7f3c9a10-provider-id']);
  assert.equal(layer.findByQuery('7f3c9a10-provider-id').mmsi, '');
  assert.equal(layer.selectById('7f3c9a10-provider-id'), true);
  const info = layer.getSelectedInfo();
  assert.equal(info.id, '7f3c9a10-provider-id');
  assert.equal(info.mmsi, '');
  assert.equal(layer.getCockpitSubject().id, '7f3c9a10-provider-id');
  assert.equal(layer.testing._getVesselStateForTest().trailId, info.id);
});

test('a vessel keyed by a UUID is found in any case and names its drawn fix', async () => {
  const uuid = '0770e3ca-b896-c307-f499-4f9df2b8f86b';
  const { layer } = setup({
    getSnapshot: async () =>
      snapshot([{ ...observation(uuid.toUpperCase()), name: 'UUID HULL' }]),
  });
  await layer.update();
  assert.equal(layer.getSelectedFix(), null, 'nothing selected');
  // A share link carries the UUID in lowercase.
  assert.equal(layer.hasContact(uuid), true);
  assert.equal(layer.selectById(uuid), true);
  const fix = layer.getSelectedFix();
  assert.equal(fix.id, uuid.toUpperCase());
  assert.ok(fix.position, 'where the vessel is drawn');
  assert.equal(fix.observedAtMs, 500);
  assert.equal(layer.hasContact('0770e3ca-b896-c307-f499-4f9df2b8f86c'), false);
});

test('AIS feed rows stay keyed by their MMSI', async () => {
  const { vesselSnapshot } = await import('../../sources/live/vessels.js');
  const row = { mmsi: '235000001', lat: 51.93, lon: 4.05, name: 'TERN' };
  const { layer } = setup({
    getSnapshot: async () =>
      vesselSnapshot({ rows: [row, { ...row, lon: 4.2 }], status: 'live' }),
  });
  await layer.update();
  assert.equal(layer.getStats().count, 1, 'one MMSI is one vessel on AIS');
  assert.equal(layer.selectById('235000001'), true);
  assert.deepEqual(
    [layer.getSelectedInfo().id, layer.getSelectedInfo().mmsi],
    ['235000001', '235000001'],
  );
});

test('an aid to navigation is drawn as the upright buoy, a vessel as its kind’s hull turned with course', async () => {
  const aid = {
    ...observation('993672001'),
    mmsi: '993672001',
    type: 'Port Hand Mark',
    speedMps: 0,
  };
  const ship = { ...observation('366999002'), type: 'Cargo' };
  const sailing = { ...observation('366999003'), type: '36' };
  const { layer, icons } = setup({
    async getSnapshot() {
      return snapshot([aid, ship, sailing]);
    },
  });
  await layer.update();
  const itemOf = (id) => {
    assert.ok(icons.has(id), id);
    return icons.item(id);
  };
  const buoy = itemOf('993672001');
  assert.equal(buoy.image, aidSprite());
  assert.equal(buoy.rotationMode, 'screen', 'upright');
  assert.equal(buoy.rotation, 0, 'never turned');
  assert.deepEqual(buoy.color, cssColor(AID_TO_NAVIGATION_STYLE.css));
  // The source's virtual flag reaches the layer's record.
  const recordOf = (id) => layer.testing.vesselState.state.records.byId.get(id);
  assert.equal(recordOf('993672001').virtual, false);
  assert.equal(recordOf('366999002').virtual, false);
  const cargo = itemOf('366999002');
  assert.equal(cargo.image, vesselSprite('cargo'));
  assert.equal(cargo.rotationMode, 'course');
  assert.deepEqual(cargo.color, cssColor(VESSEL_KIND_STYLES.cargo.css));
  const sail = itemOf('366999003');
  assert.equal(sail.image, vesselSprite('sailing'));
  assert.deepEqual(sail.color, cssColor(VESSEL_KIND_STYLES.sailing.css));
  // Every vessel and aid draws the same size before its speed scale.
  assert.deepEqual(cargo.size, buoy.size);
  assert.deepEqual(sail.size, buoy.size);
});

test('selecting a vessel or an aid never changes its colour', async () => {
  const aid = {
    ...observation('993672002'),
    mmsi: '993672002',
    type: 'Port Hand Mark',
    speedMps: 0,
  };
  const ship = { ...observation('366999004'), type: 'Cargo' };
  const { layer, icons } = setup({
    async getSnapshot() {
      return snapshot([aid, ship]);
    },
  });
  await layer.update();
  for (const [id, css] of [
    ['366999004', VESSEL_KIND_STYLES.cargo.css],
    ['993672002', AID_TO_NAVIGATION_STYLE.css],
  ]) {
    assert.equal(layer.selectById(id), true);
    assert.deepEqual(icons.item(id).color, cssColor(css), id);
  }
});

test('a virtual aid to navigation keeps its buoy and its virtual flag', async () => {
  const aid = {
    ...observation('993672009'),
    mmsi: '993672009',
    type: 'Isolated danger',
    virtual: true,
  };
  const { layer, icons } = setup({
    async getSnapshot() {
      return snapshot([aid]);
    },
  });
  await layer.update();
  assert.ok(icons.has('993672009'));
  assert.equal(
    layer.testing.vesselState.state.records.byId.get('993672009').virtual,
    true,
  );
  assert.equal(icons.item('993672009').image, aidSprite());
});

test('a feed with no AISStream key reports its key as required, and a live one does not', async () => {
  let current = snapshot([], {
    transportStatus: 'missing-key',
    complete: false,
  });
  const { layer } = setup({
    async getSnapshot() {
      return current;
    },
  });
  assert.equal(layer.requiresKeyId, 'aisstream');
  await layer.update();
  assert.equal(layer.getStats().keyRequired, true);
  current = snapshot([observation('111')]);
  await layer.update();
  assert.equal(layer.getStats().keyRequired, false);
});

test('a poll asks the terrain for the water under the vessels in view, and a lake vessel moves onto it', async () => {
  // Lake Michigan: water 176.8 m above sea level, 140.4 m ellipsoidal.
  const cache = new Map();
  const requested = [];
  const ground = {
    cachedRealEllipsoidalGround: (lat, lon) =>
      cache.get(`${lat},${lon}`) ?? null,
    cachedRealOrthometricGround: (lat, lon) =>
      cache.has(`${lat},${lon}`) ? cache.get(`${lat},${lon}`) + 36.4 : null,
    async resolveEllipsoidalGround(cells) {
      requested.push(...cells.map((c) => `${c.lat},${c.lon}`));
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const c of cells) cache.set(`${c.lat},${c.lon}`, 140.4);
    },
  };
  const viewer = {
    camera: {
      positionCartographic: {
        latitude: (44 * Math.PI) / 180,
        longitude: (-87 * Math.PI) / 180,
        height: 5000,
      },
    },
  };
  bindFakeCesiumCamera(viewer, { query: offscreen, draw: fakeDrawPort() });
  const lake = { ...observation('367000001'), latitude: 44, longitude: -87 };
  const layer = createVesselLayer({
    source: { getSnapshot: async () => snapshot([lake]) },
    services: { ...services(), ground },
  });
  layer.testing._setVesselStateForTest({
    viewer,
    icons: createIconBook(),
  });
  layer.testing._setAisRuntimeForTest({
    now: () => 1000,
    setTimeout,
    clearTimeout,
  });
  await layer.update();
  for (let i = 0; i < 10; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(requested.includes('44,-87'), 'the poll asked for its cell');
  // Its own cell and the one it is heading into, each with the eight around.
  assert.equal(requested.length, 18);
  const [drawn] = layer.getAllPositions();
  const height = Cesium.Cartographic.fromCartesian(drawn.position).height;
  assert.ok(Math.abs(height - (140.4 + 3)) < 0.01, `drawn at ${height}`);
});

test('the bridge reads the lake under its ship, and its floor is the lower of sea and lake', async () => {
  const cache = new Map();
  const ground = {
    cachedRealEllipsoidalGround: (lat, lon) =>
      cache.get(`${lat},${lon}`) ?? null,
    cachedRealOrthometricGround: (lat, lon) =>
      cache.has(`${lat},${lon}`) ? cache.get(`${lat},${lon}`) + 36.4 : null,
    async resolveEllipsoidalGround(cells) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const c of cells) cache.set(`${c.lat},${c.lon}`, 140.4);
    },
  };
  const viewer = {
    camera: {
      positionCartographic: {
        latitude: (44 * Math.PI) / 180,
        longitude: (-87 * Math.PI) / 180,
        height: 5000,
      },
    },
  };
  bindFakeCesiumCamera(viewer, { query: offscreen, draw: fakeDrawPort() });
  const lake = {
    ...observation('367000002'),
    latitude: 44,
    longitude: -87,
    speedMps: 0,
  };
  const layer = createVesselLayer({
    source: { getSnapshot: async () => snapshot([lake]) },
    services: { ...services(), ground },
  });
  layer.testing._setVesselStateForTest({
    viewer,
    icons: createIconBook(),
  });
  layer.testing._setAisRuntimeForTest({
    now: () => 1000,
    setTimeout,
    clearTimeout,
  });
  await layer.update();
  for (let i = 0; i < 10; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
  layer.selectById('367000002');
  const subject = layer.getCockpitSubject();
  assert.ok(subject, 'a selected vessel describes its bridge');
  // The grid of the bundled geoid is not loaded in this test: the floor is
  // the lower of what is known, the water it is drawn on.
  assert.ok(Math.abs(subject.seaSurfaceHeightM - 140.4) < 0.01);
  // The sprite is drawn 3 m above the lake.
  assert.ok(Math.abs(subject.markHeightM - 143.4) < 0.01);
});

test('a capped worldwide vessel total is dated on the browser clock', async (t) => {
  const serverNow = Date.parse('2026-12-22T12:00:00Z');
  const browserNow = serverNow + 2 * 60 * 60_000;
  t.mock.timers.enable({ apis: ['Date'], now: browserNow });
  const positionAt = new Date(serverNow - 60_000).toISOString();
  const body = {
    rows: [
      {
        mmsi: '211000001',
        lat: 10,
        lon: 20,
        type: 'Cargo',
        last_position_UTC: positionAt,
      },
    ],
    source: 'AISStream',
    truncated: true,
    totalCount: 30_000,
    totalCountAt: positionAt,
    countScope: 'truncated',
    status: 'live',
    newestPositionAt: positionAt,
    lastMessageAt: serverNow,
    now: serverNow,
  };
  const source = createVesselSource({
    fetchImpl: async () => Response.json(body),
  });
  const snapshot = await source.getSnapshot({});
  const stats = {
    count: 1,
    lastUpdate: browserNow,
    loadedCountArea: snapshot.loadedCountArea,
    capped: snapshot.capped,
    cappedShownCount: 1,
    totalCount: snapshot.totalCount,
    totalCountAt: snapshot.totalCountAt,
    totalCountWorldwide: snapshot.totalCountWorldwide,
  };
  const counts = {
    state: {
      counts: {
        'ais-live-vessels': { count: 29_000, at: browserNow - 60_000 },
      },
    },
  };
  const known = worldwideCountOf(counts, 'ais-live-vessels', 'nominal', stats);
  assert.equal(known.count, 30_000);
  const ageMs = browserNow - known.at;
  assert.ok(
    ageMs < LAYER_COUNTS_REFETCH_MS,
    `age ${ageMs} ms marks the fresh capped total last known`,
  );
  assert.equal(ageMs, 60_000);
});
