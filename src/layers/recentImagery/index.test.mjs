import test from 'node:test';
import * as Cesium from 'cesium';
import assert from 'node:assert/strict';
import { until } from '../../testSupport/kartaViewFakes.mjs';
import { searchHls } from './catalog.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import { createRecentImagerySource } from './source.js';
import { createThumbnailLoader } from './thumbnails.js';
import {
  boxKey,
  boxViewHeightM,
  boxViewFrame,
  gibsTemplate,
  nonCrossingBoxes,
} from './model.js';
import { NO_IMAGERY_HOST } from '../../maps/imageryHost.js';
import { acquireImageryComparison } from '../../maps/imageryComparison.js';
import { MapSourceController } from '../../maps/controller.js';
import '../../render/cesium/mapEngine.js';
import { createDefaultMapSources } from '../../maps/defaultSources.js';
import { resetPointerOwnership } from '../../data/inputOwnership.js';
import { initImageryBoxTool } from '../../ui/imageryBoxTool.js';
import {
  FOCUS_DEBOUNCE_MS,
  SPLIT_PUBLISH_MS,
  createRecentImageryLayer,
} from './index.js';
import {
  createImageryBoxPreview,
  createRecentImageryRenderer,
} from './rendering.js';
import { fakeGlobePort } from '../../testSupport/fakeGlobePort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import {
  BOX,
  CANDIDATES,
  FIJI_BOX,
  boxToolFakes,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeSceneQuery } from '../../testSupport/fakeCesiumScene.mjs';

const NOW = new Date('2026-09-21T15:00:00Z');
const LINK_BOX = {
  west: -9780000,
  south: 3020000,
  east: -9770000,
  north: 3030000,
};
const S18 = 'S30:2026-09-18';
const L16 = 'L30:2026-09-16';
const V21 = 'VIIRS:2026-09-21';
const V15 = 'VIIRS:2026-09-15';

/**
 * A photoreal map controller with the real lease (`acquireImageryComparison`):
 * one owner, an asynchronous stack switch and a restore on release. `stuck`
 * never leaves photoreal, so the lease fails. With `subscribable`, every
 * settled switch notifies its subscribers, as `MapSourceController` does,
 * after `onSettled(id)` has moved the host.
 */
function leasingController({ stuck = false, subscribable = false } = {}) {
  const subscribers = new Set();
  const controller = {
    calls: [],
    acquisitions: 0,
    _activeId: 'photoreal',
    _generation: 0,
    onSettled: null,
    getActiveId() {
      return this._activeId;
    },
    getSwitchGeneration() {
      return this._generation;
    },
    getSwitchOrigin() {
      return 'manual';
    },
    async setStack(id) {
      this.calls.push(['setStack', id]);
      const generation = ++this._generation;
      await settle();
      if (generation !== this._generation) return { status: 'superseded' };
      if (!stuck) this._activeId = id;
      this.onSettled?.(this._activeId);
      for (const listener of [...subscribers]) listener();
      return { status: 'ready', activeId: this._activeId };
    },
    acquireImageryComparison(options) {
      this.acquisitions += 1;
      return acquireImageryComparison(this, options);
    },
  };
  /** Tell every subscriber the (unchanged) switch settled again. */
  controller.notify = () => {
    for (const listener of [...subscribers]) listener();
  };
  if (subscribable)
    controller.subscribe = (listener) => {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    };
  return controller;
}

/**
 * A swipe mode takes its own lease (IMAGE's hands back first); the fake
 * controller's lease settles when the test says so.
 */
async function grantSwipe(f) {
  await settle();
  f.controller.lease.settle();
  await settle();
}

/** The layer manager's publish hook, recording what the layer adopts. */
function fakeDataManager(layerRef) {
  const adopted = [];
  return {
    adopted,
    adoptLayerParams(id, params, options) {
      const live = layerRef.layer.getParams();
      assert.ok(
        Object.entries(params).every(([key, value]) =>
          Object.is(live[key], value),
        ),
        'adopted params match the live params',
      );
      adopted.push([id, params, options.origin]);
      return true;
    },
  };
}

/**
 * The daily overview is off on a first run; the fixture turns it on so the
 * strip holds all four candidates unless told otherwise.
 */
function fixture({
  hostKind = 'globe',
  controller = fakeController(),
  viirs = true,
  detail,
  globeOf,
  groundOf,
  ports = () => ({}),
  thumbnails = fakeThumbnails(),
} = {}) {
  const renderer = fakeRenderer();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const hostState = { kind: hostKind };
  const collections = { none: null, globe: {}, tileset: {} };
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
    host: () => ({
      collection: collections[hostState.kind],
      kind: hostState.kind,
    }),
    ...(globeOf && { globeOf }),
    ...(groundOf && { groundOf }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  if (detail) layer.setParams({ detail });
  else if (viirs) layer.setSources({ viirs: true });
  else layer.setParams({ detail: '30m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, ports(viewer));
  const reasons = [];
  layer.subscribe((snapshot, reason) => reasons.push(reason));
  const panel = { invalidations: 0, invalidate: () => panel.invalidations++ };
  layer.init(viewer, { panel });
  if (controller) layer.attachMapStackController(controller);
  const dataManager = fakeDataManager({ layer });
  layer.attachDataManager(dataManager);
  const toolCalls = [];
  layer.setToolHandler(() => toolCalls.push('cancel'));
  /** Enable, select BOX and land the catalog. */
  const ready = async (candidates) => {
    layer.enable();
    layer.setBox(BOX);
    catalog.resolveLast(candidates);
    await settle();
  };
  const owned = () => renderer.getOwned();
  /** Slot keys and split directions, compactly. */
  const drapes = () => {
    const o = renderer.getOwned();
    return {
      a: o.a && `${o.a.key}|${o.a.splitDirection}`,
      b: o.b && `${o.b.key}|${o.b.splitDirection}`,
    };
  };
  return {
    layer,
    renderer,
    thumbnails,
    catalog,
    controller,
    dataManager,
    hostState,
    viewer,
    reasons,
    panel,
    timers,
    toolCalls,
    ready,
    owned,
    drapes,
    snap: () => layer.getSnapshot(),
    diag: () => layer.diagnostics(),
  };
}

const settleTimes = async (count = 4) => {
  for (let i = 0; i < count; i += 1) await settle();
};

/** A `computeViewRectangle` fake: the view in degrees, answered in radians. */
const viewRect = (west, south, east, north) => () => ({
  west: Cesium.Math.toRadians(west),
  south: Cesium.Math.toRadians(south),
  east: Cesium.Math.toRadians(east),
  north: Cesium.Math.toRadians(north),
});

test('a refused box is loud, says its size and persists until a box succeeds; so does a tool refusal', async () => {
  const f = fixture();
  f.layer.enable();
  assert.equal(
    f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 }),
    false,
  );
  assert.match(f.snap().boxError, /^Box is 2,226 km wide · limit 1,000 km$/);
  assert.equal(f.snap().error, null, 'a box refusal is not a layer error');
  assert.equal(f.catalog.searches.length, 0);
  assert.equal(
    f.layer.reportBoxRefusal('Select one side of the dateline'),
    true,
  );
  assert.equal(f.layer.reportBoxRefusal(''), false);
  f.layer.setSources({ viirs: false });
  assert.equal(f.snap().boxError, 'Select one side of the dateline');
  // A share-link box spanning the world is refused too, not read as a sliver.
  f.layer.setParams({
    west: -18000000,
    south: -8000000,
    east: 18000000,
    north: 8000000,
  });
  assert.match(f.snap().boxError, /^Box is [\d,]+ km wide/);
  assert.equal(f.snap().box, null);
  assert.equal(f.layer.setBox(BOX), true);
  assert.equal(f.snap().boxError, null);
});

test("a site's outline is the person's box, padded, and searched once on enable", async () => {
  const f = fixture();
  const site = { west: -97.8, south: 30.2, east: -97.6, north: 30.4 };
  assert.equal(f.layer.boxFromOutline(site), true);
  const { box } = f.snap();
  assert.ok(
    Math.abs(box.west - -97.815) < 1e-9 && Math.abs(box.north - 30.415) < 1e-9,
  );
  assert.deepEqual(
    f.dataManager.adopted.map(([id, params, origin]) => [
      id,
      Object.keys(params),
      origin,
    ]),
    [['recent-imagery', ['west', 'south', 'east', 'north'], 'user']],
  );
  assert.equal(f.catalog.searches.length, 0, 'no search while off');
  f.layer.enable();
  assert.equal(f.catalog.searches.length, 1);
  assert.deepEqual(f.snap().box, box, 'the enable keeps it');
  assert.equal(f.snap().notice, null);
});

test('an oversized site shows its centre with a notice; a polar one is refused', () => {
  const f = fixture();
  f.layer.enable();
  assert.equal(
    f.layer.boxFromOutline({ west: -120, south: 35, east: -104, north: 42 }),
    true,
  );
  assert.equal(
    f.snap().notice,
    'Site is larger than one box covers · showing its centre',
  );
  assert.equal(f.snap().boxError, null);
  assert.equal(f.catalog.searches.length, 1);
  // The next box drops the notice.
  f.layer.setBox(BOX);
  assert.equal(f.snap().notice, null);
  assert.equal(
    f.layer.boxFromOutline({ west: 10, south: 86, east: 10.2, north: 86.1 }),
    false,
  );
  assert.match(f.snap().boxError, /^Imagery stops at/);
  assert.deepEqual(f.snap().box, BOX, 'the last box stays');
  assert.equal(f.layer.boxFromOutline(null), false);
  assert.equal(f.snap().boxError, 'That outline cannot anchor a box');
});

test('a valid box searches and previews the START HERE day alone in IMAGE mode', async () => {
  const f = fixture();
  f.layer.enable();
  f.layer.setBox(BOX);
  assert.equal(f.snap().searching, true);
  assert.equal(f.catalog.searches[0].request.days, 30);
  f.catalog.resolveLast();
  await settle();
  const snapshot = f.snap();
  assert.equal(snapshot.searching, false);
  assert.equal(snapshot.mode, 'image');
  assert.equal(snapshot.candidates.length, 4);
  assert.deepEqual(snapshot.auto, { key: S18, reason: 'clear', certain: true });
  assert.deepEqual(snapshot.recommended, {
    key: S18,
    reason: 'clear',
    day: '2026-09-18',
    ageDays: 3,
    cloud: 12,
  });
  assert.equal(snapshot.focus.key, S18, 'focus starts on it');
  assert.equal(snapshot.preview.key, S18);
  assert.equal(snapshot.preview.slot, 'a');
  assert.equal(snapshot.preview.label, 'Sep 18 · Sentinel-2 · 30\u00a0m');
  assert.equal(snapshot.candidates[1].preview, true);
  const none = {
    key: null,
    candidate: null,
    label: null,
    sourceOff: false,
    drapable: false,
  };
  assert.deepEqual(snapshot.pins, { a: none, b: none });
  assert.deepEqual(snapshot.shown, { a: S18, b: null, swipe: 'none' });
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  assert.equal(f.layer.getStats().count, 4);
  assert.ok(
    f.thumbnails.calls.some((c) => c[0] === 'ordered' && c[1].length === 4),
  );
  assert.deepEqual(
    f.dataManager.adopted.map(([, params]) => Object.keys(params)),
    [['west', 'south', 'east', 'north']],
    'the chosen box is published',
  );
  // The same box again is a no-op; a new box aborts the running search.
  f.layer.setBox(BOX);
  assert.equal(f.catalog.searches.length, 1);
  f.layer.setBox({ ...BOX, east: -97.6 });
  f.layer.setBox({ ...BOX, east: -97.5 });
  assert.equal(f.catalog.searches[1].request.signal.aborted, true);
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().preview.key, S18);
});

test('the focused day is the enriched strip entry, never the raw catalog candidate', async () => {
  const f = fixture();
  await f.ready();
  f.thumbnails.setStatus(S18, 'present');
  let { focus, candidates, focusIndex } = f.snap();
  assert.equal(focus.preview, true);
  assert.equal(focus.pinned, null);
  assert.equal(focus.drapable, true);
  assert.equal(focus.thumbnail.status, 'present');
  assert.deepEqual(focus, candidates[focusIndex]);
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  f.layer.focus(1);
  ({ focus } = f.snap());
  assert.equal(focus.key, S18);
  assert.equal(focus.pinned, 'a');
  assert.equal(f.snap().candidates[2].pinned, 'b');
});

test('a catalog of partial-coverage days still yields a START HERE day, labelled partial', async () => {
  const f = fixture();
  await f.ready(
    CANDIDATES.map((c) =>
      c.product === 'VIIRS' ? c : { ...c, coverage: 'partial' },
    ),
  );
  assert.equal(f.snap().auto.reason, 'partial');
  assert.deepEqual(f.snap().recommended, {
    key: S18,
    reason: 'partial',
    day: '2026-09-18',
    ageDays: 3,
    cloud: 12,
  });
});

test('IMAGE: SHOW pins a day, focus stops moving the map, a second SHOW moves the pin and unpinning drops the layer at once', async () => {
  const f = fixture();
  await f.ready();
  assert.equal(f.layer.toggleAssignment('a', L16), true);
  assert.equal(f.snap().pins.a.key, L16);
  assert.equal(f.snap().preview.key, null, 'the preview gives way');
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  assert.equal(f.snap().focus.key, L16, 'focus follows the pin');
  // Focus no longer changes the map.
  f.thumbnails.setStatus(V15, 'present');
  f.layer.focus(3);
  assert.equal(f.timers.armed(), 0);
  assert.equal(f.layer.preview(V15), false, 'a click only focuses');
  assert.equal(f.snap().focus.key, V15);
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  // SHOW on another day moves the pin.
  f.layer.toggleAssignment('a', S18);
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  // SHOW again unpins; nothing replaces it until focus moves.
  assert.equal(f.layer.toggleAssignment('a', S18), true);
  assert.equal(f.snap().pins.a.key, null);
  assert.equal(f.renderer.ownedCount(), 0);
  f.layer.focus(2);
  f.timers.flush();
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  assert.equal(f.snap().preview.key, L16);
  assert.deepEqual(
    f.dataManager.adopted.slice(1).map(([, params]) => params),
    [
      { a: L16, b: null },
      { a: S18, b: null },
      { a: null, b: null },
    ],
  );
  // Unknown, empty or off-source days cannot be pinned.
  assert.equal(f.layer.setAssignment('a', 'nope'), false);
  f.thumbnails.probe(V21, 'empty');
  assert.equal(f.layer.setAssignment('a', V21), false);
  assert.equal(f.layer.setAssignment('c', S18), false);
});

test('VS BASEMAP: the day swipes on the left with no second layer; the preview swipes too; the lease borrows Esri', async () => {
  const controller = leasingController();
  const f = fixture({ controller });
  await f.ready();
  await settleTimes();
  assert.equal(
    controller.getActiveId(),
    'photoreal',
    'IMAGE drapes on Google 3D',
  );
  assert.equal(f.snap().borrowedEsri, false);
  assert.equal(f.layer.setMode('basemap'), true);
  assert.equal(f.layer.setMode('basemap'), false);
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'esri-imagery', 'the swipe borrows');
  assert.equal(f.snap().borrowedEsri, true);
  assert.equal(f.snap().mode, 'basemap');
  assert.deepEqual(f.snap().shown, { a: S18, b: null, swipe: 'basemap' });
  assert.equal(f.snap().comparison.active, true);
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: null });
  f.layer.setAssignment('a', L16);
  assert.deepEqual(f.drapes(), { a: `${L16}|left`, b: null });
  assert.equal(f.renderer.ownedCount(), 1);
  assert.deepEqual(f.dataManager.adopted.at(-2)[1], { mode: 1 });
  // Back to IMAGE: the same pin, no divider, Google 3D back.
  f.layer.setMode('image');
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  assert.equal(f.snap().comparison.active, false);
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'photoreal');
  assert.equal(f.snap().borrowedEsri, false);
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
});

test('A / B: A pins, the focused day previews as B against it, B pins, and a day is in one slot only', async () => {
  const f = fixture();
  await f.ready();
  f.controller.lease.settle();
  await settle();
  f.layer.setMode('ab');
  await grantSwipe(f);
  assert.deepEqual(
    f.drapes(),
    { a: `${S18}|none`, b: null },
    'the preview fills A',
  );
  f.layer.setAssignment('a', S18);
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  assert.equal(f.snap().preview.key, null);
  // The next focus previews in B, behind the swipe.
  f.layer.focus(2);
  f.timers.flush();
  assert.equal(f.snap().preview.slot, 'b');
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
  assert.equal(f.snap().comparison.active, true);
  // Focus back on A's own card takes the B preview off.
  f.layer.focus(1);
  f.timers.flush();
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  f.layer.setAssignment('b', L16);
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
  // Pinning B's day as A moves it: A is L16, B is empty again.
  f.layer.setAssignment('a', L16);
  assert.deepEqual([f.snap().pins.a.key, f.snap().pins.b.key], [L16, null]);
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  f.layer.setAssignment('b', S18);
  // B alone is a single image.
  f.layer.setAssignment('a', null);
  assert.deepEqual(f.drapes(), { a: null, b: `${S18}|none` });
  // Pins survive a mode switch; B only drapes in A / B.
  f.layer.setAssignment('a', L16);
  f.layer.setMode('image');
  assert.deepEqual(f.drapes(), { a: `${L16}|none`, b: null });
  f.layer.setMode('ab');
  await grantSwipe(f);
  assert.deepEqual(f.drapes(), { a: `${L16}|left`, b: `${S18}|right` });
  assert.ok(f.renderer.peak() <= 2, 'never more than two layers');
});

test('the divider recentres on every new comparison but not while scrubbing the second day', async () => {
  const f = fixture();
  await f.ready();
  f.controller.lease.settle();
  await settle();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  f.layer.setSplit(0.8);
  assert.equal(f.timers.armed(), 1, 'split publish is debounced');
  assert.equal([...f.timers.pending.values()][0].ms, SPLIT_PUBLISH_MS);
  f.timers.flush();
  assert.deepEqual(f.dataManager.adopted.at(-1)[1], { split: 80 });
  f.layer.setAssignment('b', null);
  assert.equal(f.snap().split, 0.8, 'one image keeps the last framing');
  f.layer.preview(L16);
  assert.equal(f.snap().shown.swipe, 'ab');
  assert.equal(f.snap().split, 0.5, 'a new comparison starts centred');
  f.layer.setSplit(0.3);
  f.thumbnails.setStatus(V15, 'present');
  f.layer.focus(3);
  f.timers.flush();
  assert.equal(f.snap().shown.b, V15);
  assert.equal(f.snap().split, 0.3, 'scrubbing B keeps the divider');
  f.layer.setMode('basemap');
  assert.equal(f.snap().split, 0.5, 'a new kind of comparison recentres');
});

test('SWAP trades the sides of a live divider, again restores, never publishes and resets on a new comparison or CLEAR', async () => {
  const f = fixture();
  await f.ready();
  f.controller.lease.settle();
  await settle();
  const directions = () => [
    f.owned().a?.splitDirection,
    f.owned().b?.splitDirection,
  ];
  // IMAGE mode: no swipe, nothing to swap.
  assert.equal(f.layer.swapSides(), false);
  assert.equal(f.snap().swapped, false);
  // VS BASEMAP: the image moves to the right half, the basemap shows left.
  f.layer.setMode('basemap');
  await grantSwipe(f);
  assert.deepEqual(directions(), ['left', undefined]);
  assert.equal(f.layer.swapSides(), true);
  assert.equal(f.snap().swapped, true);
  assert.deepEqual(directions(), ['right', undefined]);
  assert.equal(f.layer.swapSides(), true);
  assert.deepEqual(directions(), ['left', undefined]);
  // A / B: A moves right and B left; the divider position stays.
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  f.layer.setSplit(0.3);
  const adopted = f.dataManager.adopted.length;
  f.layer.swapSides();
  assert.deepEqual(directions(), ['right', 'left']);
  assert.equal(f.snap().split, 0.3);
  assert.equal(f.dataManager.adopted.length, adopted, 'nothing published');
  assert.equal('swapped' in f.layer.getParams(), false, 'not in the link');
  // Unpinning B ends the comparison; the next one starts unswapped.
  f.layer.setAssignment('b', null);
  f.layer.preview(L16);
  assert.equal(f.snap().shown.swipe, 'ab');
  assert.equal(f.snap().swapped, false, 'a new comparison is unswapped');
  assert.deepEqual(directions(), ['left', 'right']);
  f.layer.swapSides();
  f.layer.clear();
  assert.equal(f.snap().swapped, false, 'CLEAR resets it');
});

test('a swipe mode holds the Esri lease while any image shows; the last image cleared hands Google 3D back', async () => {
  const controller = leasingController();
  const f = fixture({ controller });
  await f.ready();
  await settleTimes();
  assert.deepEqual(controller.calls, [], 'IMAGE switches nothing');
  f.layer.setMode('basemap');
  await settleTimes(8);
  assert.deepEqual(controller.calls, [['setStack', 'esri-imagery']]);
  f.layer.setAssignment('a', S18);
  f.layer.clearPreview();
  await settleTimes();
  assert.equal(controller.getActiveId(), 'esri-imagery', 'still showing A');
  f.layer.setAssignment('a', null);
  assert.equal(f.renderer.ownedCount(), 0);
  await settleTimes();
  assert.equal(controller.getActiveId(), 'photoreal');
  assert.equal(f.snap().borrowedEsri, false);
  // A new image borrows again; disable hands it back.
  f.layer.preview(L16);
  await settleTimes();
  assert.equal(controller.getActiveId(), 'esri-imagery');
  f.layer.disable();
  await settleTimes();
  assert.equal(controller.getActiveId(), 'photoreal');
});

test('a refused lease is guidance and the images still drape without a swipe', async () => {
  const f = fixture({ controller: fakeController({ refuse: true }) });
  await f.ready();
  f.layer.setMode('basemap');
  assert.equal(f.snap().error, 'Comparison in use by another scene');
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  f.layer.clearPreview();
  assert.equal(f.snap().error, null, 'nothing shown, nothing refused');
});

test('a lease that cannot reach the Esri map never shows the divider and says why', async () => {
  const f = fixture({ controller: leasingController({ stuck: true }) });
  await f.ready();
  f.layer.setMode('basemap');
  await settleTimes();
  assert.equal(f.snap().comparison.active, false);
  assert.equal(f.snap().error, 'Esri map unavailable · no swipe');
  assert.equal(f.owned().a.splitDirection, 'none');
});

test('unpin then pin before the release settles recovers the lease', async () => {
  const controller = leasingController();
  const f = fixture({ controller });
  await f.ready();
  f.layer.setMode('basemap');
  f.layer.setAssignment('a', S18);
  await settleTimes();
  assert.equal(controller.getActiveId(), 'esri-imagery');
  f.layer.setAssignment('a', null);
  assert.equal(f.diag().releasing, true);
  f.layer.setAssignment('a', L16);
  assert.equal(f.diag().lease, false, 'no lease while releasing');
  await settleTimes(8);
  assert.equal(f.diag().lease, true);
  assert.equal(f.snap().comparison.active, true);
  assert.equal(controller.getActiveId(), 'esri-imagery');
});

/**
 * A / B on Esri from Google 3D, with the host following the active stack:
 * Google 3D hides the globe (tileset host), every other stack is a globe.
 */
async function comparingOnEsri() {
  const controller = leasingController({ subscribable: true });
  const f = fixture({ controller, hostKind: 'tileset' });
  controller.onSettled = (id) => {
    f.hostState.kind = id === 'photoreal' ? 'tileset' : 'globe';
  };
  await f.ready();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'esri-imagery');
  assert.equal(f.snap().comparison.active, true);
  assert.deepEqual(controller.calls, [['setStack', 'esri-imagery']]);
  return { controller, f };
}

test('a manual switch to Google 3D while a day is shown takes Esri back once and the divider stays', async () => {
  const { controller, f } = await comparingOnEsri();
  // The operator picks Google 3D by hand: the layer re-leases Esri at once.
  await controller.setStack('photoreal');
  await settleTimes(8);
  assert.deepEqual(controller.calls, [
    ['setStack', 'esri-imagery'],
    ['setStack', 'photoreal'],
    ['setStack', 'esri-imagery'],
  ]);
  assert.equal(controller.getActiveId(), 'esri-imagery');
  assert.equal(f.snap().shown.swipe, 'ab');
  assert.equal(f.snap().comparison.active, true);
  assert.equal(f.snap().comparison.suspended, false);
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
  assert.equal(
    f.snap().notice,
    'Imagery stays on Esri · CLEAR to use Google 3D',
  );
  assert.equal(f.snap().error, null);
  // Once per switch generation: a repeated notification is not a new
  // switch, and the re-lease's own switch landing on Google 3D (a fallback)
  // is not the operator's.
  controller.notify();
  controller._activeId = 'photoreal';
  controller.notify();
  await settleTimes(8);
  assert.equal(controller.calls.length, 3, 'no second re-lease');
  controller._activeId = 'esri-imagery';
  controller.notify();
  // Globe stacks just rebind: Esri → OSM keeps the swipe and switches nothing.
  await controller.setStack('osm');
  await settleTimes(8);
  assert.equal(controller.calls.length, 4);
  assert.equal(controller.getActiveId(), 'osm');
  assert.equal(f.snap().comparison.active, true);
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
});

test('CLEAR after a re-lease hands Google 3D back and does not take Esri again', async () => {
  const { controller, f } = await comparingOnEsri();
  await controller.setStack('photoreal');
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'esri-imagery');
  const acquisitions = controller.acquisitions;
  f.layer.clear();
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'photoreal');
  assert.deepEqual(controller.calls.at(-1), ['setStack', 'photoreal']);
  assert.equal(controller.calls.length, 4);
  assert.equal(controller.acquisitions, acquisitions, 'no new lease');
  assert.equal(f.diag().lease, false);
  assert.equal(f.snap().notice, 'Box and images cleared');
});

test('disable after a re-lease hands Google 3D back and does not take Esri again', async () => {
  const { controller, f } = await comparingOnEsri();
  await controller.setStack('photoreal');
  await settleTimes(8);
  const acquisitions = controller.acquisitions;
  f.layer.disable();
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'photoreal');
  assert.equal(controller.calls.length, 4);
  assert.equal(controller.acquisitions, acquisitions);
  assert.equal(f.diag().lease, false);
});

test('a re-lease refused by another owner says so, drapes without a swipe and does not loop', async () => {
  const { controller, f } = await comparingOnEsri();
  const acquire = controller.acquireImageryComparison;
  const held = controller.acquisitions;
  controller.acquireImageryComparison = function () {
    this.acquisitions += 1;
    throw new Error('Imagery comparison is already held by nepal');
  };
  await controller.setStack('photoreal');
  await settleTimes(8);
  assert.equal(controller.acquisitions, held + 1, 'one attempt');
  assert.equal(f.snap().error, 'Comparison in use by another scene');
  assert.notEqual(
    f.snap().notice,
    'Imagery stays on Esri · CLEAR to use Google 3D',
  );
  assert.equal(f.snap().comparison.active, false);
  assert.equal(f.owned().a.kind, 'tileset');
  assert.equal(f.owned().a.splitDirection, 'none');
  // More notifications and renders never try again.
  controller.notify();
  controller.notify();
  f.layer.setAlpha(0.5);
  f.layer.setMode('basemap');
  f.layer.setMode('ab');
  await settleTimes(8);
  assert.equal(controller.acquisitions, held + 1);
  assert.deepEqual(controller.calls.at(-1), ['setStack', 'photoreal']);
  controller.acquireImageryComparison = acquire;
});

test('without a lease (another owner held it first) a switch to Google 3D takes nothing', async () => {
  const controller = leasingController({ subscribable: true });
  const nepal = acquireImageryComparison(controller, { owner: 'nepal' });
  await nepal.ready;
  controller.calls.length = 0;
  const f = fixture({ controller, hostKind: 'tileset' });
  await f.ready();
  f.layer.setMode('basemap');
  assert.equal(f.snap().error, 'Comparison in use by another scene');
  await controller.setStack('photoreal');
  await settleTimes(8);
  assert.deepEqual(controller.calls, [['setStack', 'photoreal']]);
  assert.equal(f.snap().error, 'Comparison in use by another scene');
});

/**
 * The real `MapSourceController` on Google 3D over the default sources, with
 * Esri tiles that can fail after it activated (`failEsriTiles`) and an OSM
 * map that never activates, so a tile fallback recovers to Google 3D.
 * Every `setStack` (the layer's, the operator's, the fallback's) is
 * recorded in `calls`.
 */
function failingMapController() {
  const listeners = new Set();
  const esriErrors = {
    addEventListener(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const registry = createDefaultMapSources({ googleTileset: { show: true } });
  for (const source of registry.sources) {
    if (!source.imagery) continue;
    const id = source.descriptor.id;
    source.imagery =
      id === 'osm'
        ? async () => {
            throw new Error('OSM offline');
          }
        : async () => ({
            id,
            errorEvent:
              id === 'esri-imagery' ? esriErrors : { addEventListener() {} },
          });
    source.terrain = {
      id: 'keyless',
      create: async () => ({ provider: { id: 'terrain' } }),
    };
  }
  const viewer = {
    scene: {
      globe: { show: false },
      requestRender() {},
      frameState: {
        creditDisplay: {
          addStaticCredit() {},
          removeStaticCredit() {},
        },
      },
      primitives: { add() {}, remove() {} },
    },
    imageryLayers: { add() {}, remove() {} },
  };
  const controller = new MapSourceController(viewer, {
    registry,
    initialStack: 'photoreal',
    createImageryLayer: (provider) => ({ provider }),
    onError: () => {},
  });
  const calls = [];
  const setStack = controller.setStack.bind(controller);
  controller.setStack = (id, options) => {
    calls.push(id);
    return setStack(id, options);
  };
  const failEsriTiles = () => {
    for (const fn of [...listeners]) fn({});
    for (const fn of [...listeners]) fn({});
  };
  return { controller, calls, failEsriTiles };
}

for (const path of ['subscription', 'stats poll']) {
  test(`an automatic fallback to Google 3D drops the swipe instead of re-leasing Esri; a manual switch re-leases once (${path})`, async () => {
    const { controller, calls, failEsriTiles } = failingMapController();
    // Without `subscribe` the layer watches the map from the stats poll.
    const attached =
      path === 'subscription'
        ? controller
        : {
            getActiveId: () => controller.getActiveId(),
            getSwitchGeneration: () => controller.getSwitchGeneration(),
            getSwitchOrigin: () => controller.getSwitchOrigin(),
            acquireImageryComparison: (options) =>
              controller.acquireImageryComparison(options),
          };
    const f = fixture({ controller: attached, hostKind: 'tileset' });
    Object.defineProperty(f.hostState, 'kind', {
      get: () =>
        controller.getActiveId() === 'photoreal' ? 'tileset' : 'globe',
    });
    const watch = async () => {
      await settleTimes(8);
      if (path === 'stats poll') f.layer.getStats();
      await settleTimes(8);
    };
    await f.ready();
    f.layer.setMode('ab');
    f.layer.setAssignment('a', S18);
    f.layer.setAssignment('b', L16);
    await watch();
    assert.equal(controller.getActiveId(), 'esri-imagery');
    assert.equal(f.snap().comparison.active, true);
    assert.deepEqual(calls, ['esri-imagery']);

    // Esri tiles fail: the controller falls back to OSM, OSM cannot
    // activate, and it recovers to Google 3D. Nobody chose Google 3D, so
    // the layer lets the lease go and shows both days without a swipe.
    failEsriTiles();
    await watch();
    assert.deepEqual(calls, ['esri-imagery', 'osm'], 'no Esri retry');
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(controller.getSwitchOrigin(), 'automatic');
    assert.equal(f.diag().lease, false);
    assert.equal(f.diag().host, 'tileset');
    assert.equal(f.snap().shown.swipe, 'ab');
    assert.equal(f.snap().comparison.active, false);
    assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: `${L16}|none` });
    assert.equal(f.owned().a.kind, 'tileset');
    assert.equal(f.snap().error, 'Esri map unavailable · no swipe');
    assert.notEqual(
      f.snap().notice,
      'Imagery stays on Esri · CLEAR to use Google 3D',
    );
    // More polls, renders and dead Esri listeners never retry.
    failEsriTiles();
    f.layer.setAlpha(0.5);
    f.layer.setMode('basemap');
    f.layer.setMode('ab');
    await watch();
    assert.deepEqual(calls, ['esri-imagery', 'osm']);

    // The operator picks Google 3D by hand: that is answered once.
    await controller.setStack('photoreal');
    await watch();
    await watch();
    assert.deepEqual(calls, [
      'esri-imagery',
      'osm',
      'photoreal',
      'esri-imagery',
    ]);
    assert.equal(controller.getActiveId(), 'esri-imagery');
    assert.equal(f.diag().lease, true);
    assert.equal(f.snap().comparison.active, true);
    assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
    assert.equal(
      f.snap().notice,
      'Imagery stays on Esri · CLEAR to use Google 3D',
    );
    assert.equal(f.snap().error, null);
    controller.destroy();
  });
}

test('without a host the drapes hide and say so; the stats poll rebinds when no subscription exists', async () => {
  const f = fixture({ hostKind: 'none' });
  await f.ready();
  assert.equal(f.renderer.ownedCount(), 0);
  assert.equal(f.layer.getStats().error, NO_IMAGERY_HOST);
  assert.equal(f.snap().error, NO_IMAGERY_HOST);
  f.hostState.kind = 'tileset';
  assert.equal(f.layer.getStats().error, null);
  assert.equal(f.owned().a.kind, 'tileset');
});

test("the renderer is bound with the viewer's globe port, and the attached tileset while that is the host", async () => {
  const globe = { name: 'globe port' };
  const asked = [];
  const f = fixture({
    globeOf: (viewer) => {
      asked.push(viewer);
      return globe;
    },
  });
  await f.ready();
  const last = () => f.renderer.hosts.at(-1);
  assert.equal(last().globe, globe);
  assert.equal(last().tileset, null, 'a globe host carries no tileset');
  assert.ok(asked.every((viewer) => viewer === f.viewer));
  const tileset = { name: 'photoreal' };
  f.hostState.kind = 'tileset';
  f.layer.attachTileset(tileset);
  assert.equal(last().kind, 'tileset');
  assert.equal(last().globe, globe);
  assert.equal(last().tileset, tileset);
  f.hostState.kind = 'none';
  f.layer.getStats();
  assert.equal(last().globe, null, 'no host, no port');
  f.layer.destroy();
});

test('a controller subscription moves the drape to the new host on every settled switch', async () => {
  const listeners = new Set();
  const controller = {
    ...fakeController(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const f = fixture({ controller });
  await f.ready();
  f.hostState.kind = 'tileset';
  f.layer.getStats();
  assert.equal(
    f.owned().a.kind,
    'globe',
    'the poll defers to the subscription',
  );
  const before = f.reasons.length;
  for (const listener of listeners) listener();
  assert.equal(f.owned().a.kind, 'tileset');
  assert.equal(f.reasons.length, before + 1, 'the panel re-renders');
  f.hostState.kind = 'globe';
  for (const listener of listeners) listener();
  assert.equal(f.owned().a.kind, 'globe');
  const quiet = f.reasons.length;
  for (const listener of listeners) listener();
  assert.equal(f.reasons.length, quiet, 'a no-op switch is quiet');
  f.layer.destroy();
  assert.equal(listeners.size, 0);
});

test('a catalog failure is exposed and leaves nothing draped', async () => {
  const f = fixture();
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches[0].reject(new Error('CMR down'));
  await settle();
  assert.equal(f.snap().error, 'CMR down');
  assert.equal(f.snap().candidates.length, 0);
  assert.equal(f.renderer.ownedCount(), 0);
});

test('share links restore the box, both pins, the mode and a non-default split once, without publishing back', async () => {
  const f = fixture();
  f.layer.setParams({ split: 50 });
  assert.equal(f.diag().splitFromLink, false, 'a stored default is not a link');
  f.layer.setParams({
    ...LINK_BOX,
    a: S18,
    b: L16,
    mode: 2,
    split: 30,
  });
  assert.equal(f.diag().splitFromLink, true);
  f.layer.enable();
  f.catalog.resolveLast();
  await settle();
  f.controller.lease.settle();
  await settle();
  assert.equal(f.snap().mode, 'ab');
  assert.deepEqual(f.drapes(), { a: `${S18}|left`, b: `${L16}|right` });
  assert.equal(f.snap().auto, null, 'a restored pin is never auto');
  assert.equal(f.snap().focus.key, S18);
  assert.equal(f.snap().split, 0.3, 'the link framing is honoured');
  assert.equal(f.diag().splitFromLink, false, 'and consumed');
  assert.deepEqual(f.layer.getParams(), {
    ...LINK_BOX,
    a: S18,
    b: L16,
    mode: 2,
    split: 30,
    viirs: false,
    detail: '250m',
    maxCloud: 'any',
    satellite: 'any',
    kind: 'optical',
    show: '',
  });
  assert.deepEqual(f.dataManager.adopted, [], 'a restore publishes nothing');
  // String modes and junk.
  f.layer.setParams({ mode: 'basemap' });
  assert.equal(f.snap().mode, 'basemap');
  f.layer.setParams({ mode: 7 });
  assert.equal(f.snap().mode, 'basemap');
  // A pin repeated in both slots keeps A.
  f.layer.setParams({ a: L16, b: L16, mode: 2 });
  assert.deepEqual([f.snap().pins.a.key, f.snap().pins.b.key], [L16, null]);
});

test('restored pins the catalog no longer lists are dropped and START HERE previews', async () => {
  const f = fixture();
  f.layer.setParams({ ...LINK_BOX, a: 'S30:2026-09-01', b: 'S30:2026-09-02' });
  f.layer.enable();
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().pins.a.key, null);
  assert.equal(f.snap().preview.key, S18);
  assert.equal(f.snap().auto.reason, 'clear');
});

test('the row is one DETAIL switch', () => {
  const { layer } = fixture({ viirs: false });
  const { segmented, chips } = layer.getRowControls();
  assert.equal(chips, undefined);
  assert.equal(segmented.id, 'detail');
  assert.deepEqual(
    segmented.options.map((o) => o.id),
    ['detail-10m', 'detail-30m', 'detail-250m'],
  );
  assert.deepEqual(
    segmented.options.map((o) => o.active),
    [false, true, false],
  );
  layer.setSources({ s2: false, hls: true });
  assert.equal(
    layer.getRowControls().segmented.options.some((o) => o.active),
    false,
  );
});

test('automatic detail is 30 m and prefers 10 m within 200 km', async () => {
  const { layer, snap, ready } = fixture({ detail: 'auto' });
  await ready([hlsDay]);
  assert.deepEqual(snap().detail, { tier: '30m', auto: true, prefer10m: true });
  assert.ok(snap().candidates.some((c) => c.key === hlsDay.key));
  layer.setBox({ ...BOX, north: 33 });
  assert.deepEqual(snap().detail, {
    tier: '30m',
    auto: true,
    prefer10m: false,
  });
  layer.setParams({ detail: '250m' });
  layer.clear();
  layer.setBox(BOX);
  assert.deepEqual(snap().detail, {
    tier: '250m',
    auto: false,
    prefer10m: false,
  });
});

test('automatic START HERE drapes the newest clear S2 day over a newer clear HLS day', async () => {
  const hls = candidate('S30', '2026-09-20', 1);
  for (const day of ['2026-09-16', '2026-09-19']) {
    const s2 = candidate('S2', day, 1);
    const f = fixture({ detail: 'auto' });
    await f.ready([hls, s2]);
    for (const c of [s2, hls]) f.thumbnails.probe(c.key, 'present');
    await settle();
    assert.equal(f.snap().shown.a, s2.key);
    f.layer.setParams({ detail: '30m' });
    assert.equal(f.snap().shown.a, day === '2026-09-19' ? s2.key : hls.key);
    f.layer.setParams({ detail: 'auto' });
    assert.equal(f.snap().shown.a, s2.key);
    f.layer.setSources({ hls: true });
    assert.equal(f.snap().shown.a, day === '2026-09-19' ? s2.key : hls.key);
  }
});

test('automatic START HERE uses HLS while S2 is loading or failed', async () => {
  const f = fixture({ detail: 'auto' });
  f.layer.enable();
  f.layer.setBox(BOX);
  const search = f.catalog.searches.at(-1);
  search.request.onEarly({ candidates: [hlsDay], errors: [] });
  f.thumbnails.probe(hlsDay.key, 'present');
  await settle();
  assert.equal(f.snap().shown.a, hlsDay.key);
  search.resolve({
    candidates: [hlsDay],
    errors: [{ product: 'S2', message: 'offline' }],
  });
  await settle();
  assert.equal(f.snap().shown.a, hlsDay.key);
});

test('setSources is a manual pick', () => {
  const { layer, snap } = fixture({ detail: 'auto' });
  layer.setSources({ hls: true });
  layer.setBox(BOX);
  assert.deepEqual(snap().detail, {
    tier: '30m',
    auto: false,
    prefer10m: false,
  });
});

test('a link without a tier opens automatic; v=1 opens 250 m', () => {
  const { layer, snap } = fixture({ detail: 'auto' });
  layer.setParams(LINK_BOX);
  assert.deepEqual(snap().detail, { tier: '30m', auto: true, prefer10m: true });
  layer.setParams({ ...LINK_BOX, detail: 'auto', viirs: true });
  assert.deepEqual(snap().detail, {
    tier: '250m',
    auto: false,
    prefer10m: false,
  });
});

test('a catalog with only searchHls still lists days and offers no 10 m', async () => {
  const layer = createRecentImageryLayer({
    catalog: { searchHls: async () => ({ candidates: CANDIDATES }) },
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
  });
  layer.enable();
  layer.setBox(BOX);
  await settle();
  assert.ok(layer.getSnapshot().candidates.length);
  assert.deepEqual(
    layer.getRowControls().segmented.options.map((o) => o.id),
    ['detail-30m', 'detail-250m'],
  );
});

test('USE VIEW takes the camera rectangle and refuses a view over the cap instead of shrinking it', () => {
  const f = fixture();
  f.layer.enable();
  assert.equal(f.layer.useCurrentView(), false);
  assert.equal(
    f.snap().boxError,
    'Point the camera at the ground to use the view',
  );
  const rad = (deg) => (deg * Math.PI) / 180;
  const view = (west, south, east, north) => () => ({
    west: rad(west),
    south: rad(south),
    east: rad(east),
    north: rad(north),
  });
  f.viewer.camera.computeViewRectangle = view(-97.8, 30.2, -97.7, 30.3);
  assert.equal(f.layer.useCurrentView(), true);
  assert.ok(Math.abs(f.snap().box.west + 97.8) < 1e-9);
  f.viewer.camera.computeViewRectangle = view(-108, 20, -88, 40);
  assert.equal(f.layer.useCurrentView(), false);
  assert.match(f.snap().boxError, /^View is 2,2\d\d km wide · limit 1,000 km$/);
  assert.equal(f.catalog.searches.length, 1, 'nothing searched');
  assert.ok(Math.abs(f.snap().box.west + 97.8) < 1e-9, 'the box is kept');
});

test('at enable a remembered box off-screen gives way to the view; a box chosen for this enable, or one on screen, stays', () => {
  const kyiv = viewRect(30.4, 50.4, 30.6, 50.5);
  const near = (value, expected) => Math.abs(value - expected) < 1e-9;

  // Restored from local storage while the camera looks at Kyiv: the view wins.
  const local = fixture();
  local.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  local.viewer.camera.computeViewRectangle = kyiv;
  local.layer.enable();
  assert.ok(near(local.snap().box.west, 30.4), 'the view is the box');
  assert.equal(local.catalog.searches.length, 1, 'one search, for the view');

  // A share link that turns the layer on keeps its box.
  const shared = fixture();
  shared.layer.setParams(LINK_BOX, { origin: 'share-restore' });
  shared.viewer.camera.computeViewRectangle = kyiv;
  shared.layer.enable(shared.viewer, { visibilityOrigin: 'share-restore' });
  assert.ok(near(shared.snap().box.west, -97.8), 'the link box stays');

  // A share link that turns the layer on without a box moves a remembered
  // off-screen box to the view, and writes nothing as the recipient's choice.
  const boxless = fixture();
  boxless.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  boxless.viewer.camera.computeViewRectangle = kyiv;
  boxless.layer.enable(boxless.viewer, { visibilityOrigin: 'share-restore' });
  assert.ok(near(boxless.snap().box.west, 30.4), 'the view is the box');
  assert.deepEqual(boxless.dataManager.adopted, [], 'nothing published');

  // The same switch-on by a person publishes each key once.
  const person = fixture();
  person.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  person.viewer.camera.computeViewRectangle = kyiv;
  person.layer.enable(person.viewer, { visibilityOrigin: 'user' });
  assert.deepEqual(
    person.dataManager.adopted.flatMap(([, params]) => Object.keys(params)),
    ['west', 'south', 'east', 'north', 'a', 'b'],
    'one write per key',
  );

  // The live hash restores the box while the layer stays off: the next enable follows the view.
  const reloaded = fixture();
  reloaded.layer.setParams(LINK_BOX, { origin: 'share-restore' });
  reloaded.viewer.camera.computeViewRectangle = kyiv;
  reloaded.layer.enable(reloaded.viewer, { visibilityOrigin: 'user' });
  assert.ok(near(reloaded.snap().box.west, 30.4), 'the view is the box');

  // A remembered box the camera still shows stays.
  const onScreen = fixture();
  onScreen.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  onScreen.viewer.camera.computeViewRectangle = viewRect(-98, 30, -97.5, 30.5);
  onScreen.layer.enable();
  assert.ok(near(onScreen.snap().box.west, -97.8), 'the box on screen stays');

  // A box left from before the last disable gives way too.
  const drawn = fixture();
  drawn.layer.enable();
  drawn.layer.setBox(BOX);
  drawn.layer.disable();
  drawn.viewer.camera.computeViewRectangle = kyiv;
  drawn.layer.enable();
  assert.ok(
    near(drawn.snap().box.west, 30.4),
    'the box from before the disable gives way',
  );

  // A box set while the layer is off is kept.
  const setWhileOff = fixture();
  setWhileOff.layer.setBox(BOX);
  setWhileOff.viewer.camera.computeViewRectangle = kyiv;
  setWhileOff.layer.enable();
  assert.ok(near(setWhileOff.snap().box.west, -97.8), 'the set box stays');

  const programmatic = fixture();
  programmatic.layer.setParams(LINK_BOX);
  programmatic.viewer.camera.computeViewRectangle = kyiv;
  programmatic.layer.enable();
  assert.ok(
    near(programmatic.snap().box.west, -97.8),
    'a programmatic box stays',
  );

  // Without ground in view the remembered box stays and is searched.
  const noView = fixture();
  noView.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  noView.layer.enable();
  assert.ok(near(noView.snap().box.west, -97.8), 'the box stays');
  assert.equal(noView.catalog.searches.length, 1);
  assert.ok(
    Math.abs(noView.catalog.searches[0].request.box.west + 97.8) < 1e-9,
  );

  // A dateline box overlaps a view across the dateline.
  const dateline = fixture();
  dateline.layer.enable();
  dateline.layer.setBox(FIJI_BOX);
  dateline.layer.disable();
  dateline.viewer.camera.computeViewRectangle = viewRect(178, -19, -176, -16);
  dateline.layer.enable();
  assert.ok(near(dateline.snap().box.west, 179), 'the dateline box stays');
});

test('at enable a remembered box off-screen with a view over the cap is dropped and the view refused with its size', () => {
  const f = fixture();
  f.layer.setParams(LINK_BOX, { origin: 'local-restore' });
  f.viewer.camera.computeViewRectangle = viewRect(0, 20, 40, 60);
  f.layer.enable();
  assert.equal(f.snap().box, null, 'the far box is not searched');
  assert.match(f.snap().boxError, /^View is [\d,]+ km wide · limit 1,000 km$/);
  assert.equal(f.catalog.searches.length, 0, 'nothing searched');
  assert.deepEqual(
    f.dataManager.adopted.at(-1)?.[1],
    { west: null, south: null, east: null, north: null, a: null, b: null },
    'the dropped box is published, so a reload does not bring it back',
  );
});

test('leaving Contacts or a cancelled switch-off brings the box and pins back wherever the camera is', async () => {
  for (const options of [
    { visibilityOrigin: 'context-restore' },
    { visibilityOrigin: 'context-intent-replay' },
    { compensation: true },
  ]) {
    const message = String(JSON.stringify(options));
    const f = fixture();
    f.viewer.camera.computeViewRectangle = viewRect(-98, 30, -97.5, 30.5);
    await f.ready();
    f.layer.setMode('ab');
    f.layer.setAssignment('a', S18);
    f.layer.setAssignment('b', L16);
    f.layer.disable();
    f.viewer.camera.computeViewRectangle = viewRect(30.4, 50.4, 30.6, 50.5);
    f.layer.enable(f.viewer, options);
    assert.ok(Math.abs(f.snap().box.west - BOX.west) < 1e-9, message);
    assert.equal(f.catalog.searches.length, 2, message);
    f.catalog.resolveLast();
    await settle();
    assert.equal(f.snap().pins.a.key, S18, message);
    assert.equal(f.snap().pins.b.key, L16, message);
    assert.equal(
      f.dataManager.adopted.some(([, params]) => params.west === null),
      false,
      message,
    );
  }
});

test('flyToBox flies top-down to the chosen box, high enough to see all of it', async () => {
  const f = fixture({ groundOf: () => 0 });
  const flights = [];
  const landing = () =>
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(flights[0].destination);
  const deg = (rad) => (rad * 180) / Math.PI;
  const fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / 2);
  Object.assign(f.viewer, { canvas: { clientWidth: 1000, clientHeight: 500 } });
  Object.assign(f.viewer.camera, {
    frustum: { fovy },
    flyTo: (options) => flights.push(options),
  });
  f.layer.enable();
  assert.equal(await f.layer.flyToBox(), null, 'no box, no flight');
  assert.equal(flights.length, 0);
  const box = { west: 51.3, south: 25.1, east: 51.7, north: 25.5 };
  assert.equal(f.layer.setBox(box), true);
  const height = await f.layer.flyToBox();
  assert.ok(
    Math.abs(height - boxViewHeightM(box, { width: 1000, height: 500, fovy })) <
      1e-6,
  );
  assert.equal(flights.length, 1);
  assert.ok(Math.abs(deg(landing().longitude) - 51.5) < 1e-9);
  assert.ok(Math.abs(deg(landing().latitude) - 25.3) < 1e-9);
  assert.ok(Math.abs(landing().height - height) < 1e-6);
  assert.deepEqual(flights[0].orientation, {
    heading: 0,
    pitch: -Math.PI / 2,
    roll: 0,
  });
});

test('a new comparison starts its divider over the box as last framed', async () => {
  const f = fixture({ groundOf: () => 0 });
  Object.assign(f.viewer, {
    canvas: {
      clientWidth: 1000,
      clientHeight: 500,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 500,
      }),
    },
  });
  Object.assign(f.viewer.camera, { frustum: { fovy: 1 }, flyTo: () => {} });
  await f.ready();
  await f.layer.flyToBox({
    insetsFor: () => ({ left: 400, right: 0, top: 0, bottom: 0 }),
  });
  f.layer.setMode('basemap');
  assert.equal(f.snap().split, 0.7);
  assert.deepEqual(f.dataManager.adopted.at(-1)[1], { mode: 1 });
  // Another box, not framed yet: the canvas's middle.
  f.layer.setMode('image');
  f.layer.setBox({ west: 10, south: 50, east: 10.2, north: 50.2 });
  f.catalog.resolveLast();
  await settle();
  f.layer.setMode('basemap');
  assert.equal(f.snap().split, 0.5);
});

test('a comparison started while the ground is still loading lines up with the framing', async () => {
  let answer;
  const f = fixture({
    groundOf: () => new Promise((resolve) => (answer = resolve)),
  });
  Object.assign(f.viewer, {
    canvas: {
      clientWidth: 1000,
      clientHeight: 500,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 500,
      }),
    },
  });
  Object.assign(f.viewer.camera, { frustum: { fovy: 1 }, flyTo: () => {} });
  await f.ready();
  const flight = f.layer.flyToBox({
    insetsFor: () => ({ left: 400, right: 0, top: 0, bottom: 0 }),
  });
  f.layer.setMode('basemap');
  assert.equal(f.snap().split, 0.7);
  answer(0);
  await flight;
  assert.equal(f.snap().split, 0.7);
});

test('of two framings of one box, the newer flies even when its ground comes first', async () => {
  const answers = [];
  const f = fixture({
    groundOf: () => new Promise((resolve) => answers.push(resolve)),
  });
  const flights = [];
  const deg = (rad) => (rad * 180) / Math.PI;
  Object.assign(f.viewer, {
    canvas: {
      clientWidth: 1000,
      clientHeight: 500,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 500,
      }),
    },
  });
  Object.assign(f.viewer.camera, {
    frustum: { fovy: 1 },
    flyTo: (options) => flights.push(options),
  });
  await f.ready();
  const older = f.layer.flyToBox({
    insetsFor: () => ({ left: 400, right: 0, top: 0, bottom: 0 }),
  });
  const newer = f.layer.flyToBox({ insetsFor: () => ({}) });
  answers[1](0);
  answers[0](0);
  assert.equal(await older, null, 'the older framing is dropped');
  assert.ok((await newer) > 0);
  assert.equal(flights.length, 1);
  const landed = Cesium.Ellipsoid.WGS84.cartesianToCartographic(
    flights[0].destination,
  );
  // Over the box's centre: the newer framing had no panels.
  const centre = (BOX.west + BOX.east) / 2;
  assert.ok(Math.abs(deg(landed.longitude) - centre) < 1e-3);
  f.layer.setMode('basemap');
  assert.equal(f.snap().split, 0.5);
});

test('flyToBox frames the box from the ground under it, not sea level', async () => {
  const asked = [];
  let ground = 3600;
  const f = fixture({
    groundOf: async (viewer, point) => (asked.push(point), ground),
  });
  const flights = [];
  const fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / 2);
  Object.assign(f.viewer, { canvas: { clientWidth: 1000, clientHeight: 500 } });
  Object.assign(f.viewer.camera, {
    frustum: { fovy },
    flyTo: (options) => flights.push(options),
  });
  f.layer.enable();
  // About 1 km at La Paz, whose ground is about 3,600 m up.
  const box = { west: -68.155, south: -16.505, east: -68.145, north: -16.495 };
  assert.equal(f.layer.setBox(box), true);
  const view = boxViewHeightM(box, { width: 1000, height: 500, fovy });
  const landed = () =>
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(flights.at(-1).destination)
      .height;
  await f.layer.flyToBox();
  assert.ok(Math.abs(asked[0].lat + 16.5) < 1e-9);
  assert.ok(Math.abs(asked[0].lon + 68.15) < 1e-9);
  assert.ok(Math.abs(landed() - (3600 + view)) < 1e-6, `landed ${landed()}`);
  // The ground still unknown: high enough for any town.
  ground = null;
  await f.layer.flyToBox();
  assert.ok(Math.abs(landed() - (4500 + view)) < 1e-6, `landed ${landed()}`);
});

test('flyToBox waits for the ground, and drops the flight if the box changed meanwhile', async () => {
  let answer;
  const f = fixture({
    groundOf: () => new Promise((resolve) => (answer = resolve)),
  });
  const flights = [];
  Object.assign(f.viewer, { canvas: { clientWidth: 1000, clientHeight: 500 } });
  Object.assign(f.viewer.camera, {
    frustum: { fovy: 1 },
    flyTo: (options) => flights.push(options),
  });
  f.layer.enable();
  assert.equal(
    f.layer.setBox({ west: 51.3, south: 25.1, east: 51.7, north: 25.5 }),
    true,
  );
  const first = f.layer.flyToBox();
  assert.equal(flights.length, 0, 'no flight before the ground is known');
  assert.equal(
    f.layer.setBox({ west: 10, south: 50, east: 10.2, north: 50.2 }),
    true,
  );
  answer(12);
  assert.equal(await first, null);
  assert.equal(flights.length, 0, 'the person chose another box meanwhile');
});

test('ZOOM IN: an oversized box or view flies top-down to its centre at the height whose view is 400 km wide', () => {
  // The renderer's query port picks the ellipsoid through the camera's own.
  const f = fixture({ ports: (viewer) => ({ query: fakeSceneQuery(viewer) }) });
  const flights = [];
  const landing = (i) =>
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(flights[i].destination);
  const deg = (rad) => (rad * 180) / Math.PI;
  const rad = (value) => (value * Math.PI) / 180;
  // A 1000 × 500 canvas with a 60° horizontal FOV.
  const fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / 2);
  const expected = 400_000 / (2 * Math.tan(Math.PI / 6));
  let centreHit = null;
  Object.assign(f.viewer, {
    canvas: { clientWidth: 1000, clientHeight: 500 },
  });
  Object.assign(f.viewer.camera, {
    frustum: { fovy },
    flyTo: (options) => flights.push(options),
    pickEllipsoid: (position) => {
      assert.deepEqual(
        [position.x, position.y],
        [500, 250],
        'the canvas centre',
      );
      return (
        centreHit &&
        Cesium.Cartesian3.fromRadians(
          centreHit.longitude,
          centreHit.latitude,
          centreHit.height,
        )
      );
    },
  });
  f.layer.enable();
  assert.equal(f.snap().zoomToFit, false);
  assert.equal(f.layer.zoomToFit(), null, 'nothing refused, nothing to fit');
  // A box over the cap: its centre.
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  assert.equal(f.snap().zoomToFit, true);
  const height = f.layer.zoomToFit();
  assert.ok(Math.abs(height - expected) < 1e-6, String(height));
  assert.equal(flights.length, 1);
  const [flight] = flights;
  assert.ok(Math.abs(deg(landing(0).longitude) - 10) < 1e-9);
  assert.ok(Math.abs(deg(landing(0).latitude) - 10) < 1e-9);
  assert.ok(Math.abs(landing(0).height - height) < 1e-6);
  assert.deepEqual(flight.orientation, {
    heading: 0,
    pitch: -Math.PI / 2,
    roll: 0,
  });
  assert.equal(flight.duration, 1.2);
  // A view over the cap: the ground under the canvas centre.
  f.viewer.camera.computeViewRectangle = () => ({
    west: rad(-108),
    south: rad(20),
    east: rad(-88),
    north: rad(40),
  });
  centreHit = { longitude: rad(-97), latitude: rad(31), height: 0 };
  assert.equal(f.layer.useCurrentView(), false);
  assert.equal(f.snap().zoomToFit, true);
  f.layer.zoomToFit();
  assert.ok(Math.abs(deg(landing(1).longitude) + 97) < 1e-9);
  assert.ok(Math.abs(deg(landing(1).latitude) - 31) < 1e-9);
  // Sky at the centre: the view rectangle's centre instead.
  centreHit = null;
  f.layer.useCurrentView();
  f.layer.zoomToFit();
  assert.ok(Math.abs(deg(landing(2).longitude) + 98) < 1e-9);
  assert.ok(Math.abs(deg(landing(2).latitude) - 30) < 1e-9);
  // The box tool's own oversized drag carries its box.
  f.layer.reportBoxRefusal('Box is 2,226 km wide · limit 1,000 km', {
    west: 0,
    south: 0,
    east: 20,
    north: 20,
  });
  assert.equal(f.snap().zoomToFit, true);
  // Other refusals and a box that succeeds offer nothing to fit.
  f.layer.reportBoxRefusal('Select one side of the dateline');
  assert.equal(f.snap().zoomToFit, false);
  f.layer.setBox({ west: 179, south: 0, east: -179, north: 1 });
  assert.equal(f.snap().zoomToFit, false);
  assert.equal(f.layer.zoomToFit(), null);
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  assert.equal(f.snap().zoomToFit, true);
  f.layer.setBox(BOX);
  assert.equal(f.snap().zoomToFit, false);
  assert.equal(f.layer.zoomToFit(), null);
  assert.equal(flights.length, 3);
  // A polar box: its centre moves south until the fitted view is accepted.
  f.layer.setBox({ west: 10, south: 82, east: 140, north: 89.9 });
  assert.match(f.snap().boxError, /^Box is 1,022 km wide/);
  f.layer.zoomToFit();
  assert.equal(flights.length, 4);
  assert.ok(Math.abs(deg(landing(3).longitude) - 75) < 1e-9);
  assert.ok(Math.abs(deg(landing(3).latitude) - 84.151) < 1e-3);
});

test('alpha, split and visible range notify without re-rendering the row', async () => {
  const f = fixture();
  await f.ready();
  f.layer.takePanelChanges();
  const invalidations = f.panel.invalidations;
  f.layer.setAlpha(0.4);
  assert.deepEqual(f.renderer.calls.at(-1), ['alpha', 'b', 0.4]);
  assert.equal(f.owned().a.alpha, 1, 'the fake keeps the look it was given');
  f.layer.setSplit(0.25);
  f.layer.setVisibleRange(1, 3);
  assert.equal(f.thumbnails.calls.at(-1)[2].firstVisible, 1);
  assert.ok(
    f.thumbnails.retained.at(-1).includes(f.snap().focus.key),
    'the current focus remains in the retained refinement intent',
  );
  // The panels are told, and what they take back are light changes only:
  // the readout updates the slider and the strip in place, and the row's
  // controls are unchanged, so nothing is rebuilt.
  assert.ok(f.panel.invalidations > invalidations);
  const changes = f.layer.takePanelChanges();
  assert.ok(changes.has('alpha') && changes.has('split'));
  assert.equal(changes.has('state'), false, 'no change rebuilds the readout');
  assert.equal(f.layer.takePanelChanges().size, 0, 'taking clears them');
  assert.deepEqual(f.reasons.slice(-2), ['alpha', 'split']);
  f.layer.setAlpha('bad');
  assert.equal(f.snap().alpha, 0.4);
});

test('disable releases the lease, hides the drapes and cancels the tool; pins come back on enable', async () => {
  const f = fixture();
  await f.ready();
  f.layer.setMode('basemap');
  f.layer.setAssignment('a', S18);
  f.controller.lease.settle();
  await settle();
  f.layer.disable();
  await settle();
  assert.equal(f.renderer.ownedCount(), 0);
  assert.deepEqual(f.controller.calls.at(-1), ['release']);
  assert.deepEqual(f.toolCalls, ['cancel']);
  assert.equal(f.snap().enabled, false);
  f.layer.enable();
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().pins.a.key, S18);
  assert.equal(f.snap().shown.swipe, 'basemap');
  f.layer.destroy();
  assert.ok(f.renderer.calls.some((c) => c[0] === 'destroy'));
  assert.ok(f.thumbnails.calls.some((c) => c[0] === 'destroy'));
  assert.equal(f.layer.enable(), false);
});

test('an empty day never drapes: the automatic preview re-ranks, a pick is refused and an empty pin is unpinned', async () => {
  const f = fixture();
  await f.ready();
  const before = f.reasons.length;
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.snap().preview.key, L16);
  assert.equal(f.snap().auto.reason, 'cloudy');
  assert.equal(f.owned().a.key, L16);
  assert.deepEqual(f.reasons.slice(before), ['thumbnail', 'state']);
  f.thumbnails.probe(V15, 'empty');
  f.layer.setShowUnavailable(true);
  assert.equal(f.layer.preview(V15), false);
  assert.equal(f.diag().following, null, 'an empty day is not followed');
  assert.equal(f.owned().a.key, L16, 'the previous preview stays');
  // A restored pin that resolves empty is unpinned.
  const g = fixture();
  g.layer.setParams({ ...LINK_BOX, a: S18, b: L16, mode: 2 });
  g.layer.enable();
  g.catalog.resolveLast();
  await settle();
  assert.equal(g.renderer.ownedCount(), 2);
  g.thumbnails.probe(S18, 'empty');
  assert.equal(g.snap().pins.a.key, null);
  assert.deepEqual(g.drapes(), { a: null, b: `${L16}|none` });
});

test('an automatic overview that probes empty hands over to the next ranked day', async () => {
  const f = fixture();
  await f.ready([CANDIDATES[0], CANDIDATES[3]]);
  assert.equal(f.diag().following, V21, 'the newest overview is followed');
  f.thumbnails.probe(V21, 'empty');
  assert.equal(f.diag().following, V15, 'the next overview takes over');
  assert.equal(f.snap().preview.pending, V15);
  f.thumbnails.probe(V15, 'present');
  assert.deepEqual(f.drapes(), { a: `${V15}|none`, b: null });
});

test('with empty days shown, focus leaves an empty automatic overview with the hand-over and its successor drapes', async () => {
  const f = fixture();
  f.layer.setSources({ hls: false });
  f.layer.setShowUnavailable(true);
  await f.ready();
  assert.equal(f.diag().following, V21, 'today is followed');
  f.thumbnails.probe(V21, 'empty');
  assert.equal(f.diag().following, V15, 'yesterday takes over');
  assert.equal(f.snap().focus.key, V15, 'focus goes with it');
  f.thumbnails.probe(V15, 'present');
  assert.equal(f.snap().preview.key, V15);
  assert.equal(f.snap().preview.pending, null);
  assert.deepEqual(f.drapes(), { a: `${V15}|none`, b: null });
});

test('focus on an empty automatic day moves to the next ranked day, not the nearest card, and it drapes once present', async () => {
  const f = fixture();
  await f.ready([CANDIDATES[0], CANDIDATES[1], CANDIDATES[3]]);
  assert.equal(f.snap().preview.key, S18);
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.diag().following, V21, 'the newest overview takes over');
  assert.equal(f.snap().focus.key, V21, 'not the older neighbour V15');
  f.thumbnails.probe(V21, 'present');
  assert.equal(f.snap().preview.key, V21);
  assert.deepEqual(f.drapes(), { a: `${V21}|none`, b: null });
});

test('a pinned day still being probed drapes once the probe says present', async () => {
  const f = fixture();
  f.layer.setParams({ ...LINK_BOX, a: V21, mode: 0 });
  f.layer.enable();
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().pins.a.key, V21);
  assert.equal(f.renderer.ownedCount(), 0, 'unknown days never drape');
  f.thumbnails.probe(V21, 'present');
  assert.deepEqual(f.drapes(), { a: `${V21}|none`, b: null });
});

/** Thirty daily VIIRS days, newest first, from NOW back. */
const dailyViirs = () =>
  Array.from({ length: 30 }, (_, back) =>
    candidate(
      'VIIRS',
      new Date(Date.UTC(2026, 8, 21 - back)).toISOString().slice(0, 10),
    ),
  );

test('empty auto VIIRS re-requests a cancelled successor', async () => {
  const f = fixture();
  const days = dailyViirs();
  const newest = days[0].key;
  const next = days[1].key;
  f.layer.setSources({ hls: false });
  await f.ready(days);

  assert.equal(f.diag().following, newest);
  assert.ok(
    f.thumbnails.retained.at(-1).includes(next),
    'the next day was originally scheduled',
  );

  // Move the visible window away before either day answers: retention
  // cancels the next day's probe but keeps the currently followed day.
  f.layer.setVisibleRange(25, 29);
  assert.equal(
    f.thumbnails.retained.at(-1).includes(next),
    false,
    'the next day is no longer retained',
  );
  const before = f.thumbnails.requests.filter(([key]) => key === next).length;

  f.thumbnails.probe(newest, 'empty');
  assert.equal(f.diag().following, next);
  assert.equal(f.snap().preview.pending, next);
  assert.ok(
    f.thumbnails.retained.at(-1).includes(next),
    'the new follow day is retained without scrolling again',
  );
  assert.equal(
    f.thumbnails.requests.filter(([key]) => key === next).length,
    before + 1,
    'the cancelled successor is requested again',
  );

  f.thumbnails.probe(next, 'present');
  assert.equal(f.snap().preview.key, next);
  assert.deepEqual(f.drapes(), { a: `${next}|none`, b: null });
});

test('with empty days shown, an off-screen successor is probed once the visible days return empty', async () => {
  const f = fixture();
  const days = dailyViirs();
  f.layer.setSources({ hls: false });
  f.layer.setShowUnavailable(true);
  f.layer.setVisibleRange(0, 5);
  await f.ready(days);
  const offscreen = days.findIndex(
    ({ key }) => !f.thumbnails.requested.includes(key),
  );
  assert.ok(offscreen > 5, 'the first unrequested day is off-screen');
  for (const { key } of days.slice(0, offscreen)) {
    assert.equal(f.diag().following, key);
    f.thumbnails.probe(key, 'empty');
  }
  const successor = days[offscreen].key;
  assert.equal(f.diag().following, successor);
  assert.equal(f.snap().focus.key, successor);
  assert.deepEqual(f.thumbnails.requests.at(-1), [successor, 0]);
  assert.ok(f.thumbnails.retained.at(-1).includes(successor));
  f.thumbnails.probe(successor, 'present');
  assert.equal(f.snap().preview.key, successor);
  assert.deepEqual(f.drapes(), { a: `${successor}|none`, b: null });
});

test('a pick still being probed or debounced survives a late empty result for the automatic preview', async () => {
  const f = fixture();
  await f.ready([CANDIDATES[0], CANDIDATES[1], CANDIDATES[3]]);
  assert.equal(f.snap().preview.key, S18);
  assert.equal(f.layer.preview(V15), false);
  assert.equal(f.diag().following, V15);
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.diag().following, V15, 'the pick is kept');
  assert.equal(f.snap().focus.key, V15);
  f.thumbnails.probe(V21, 'present');
  f.thumbnails.probe(V15, 'present');
  assert.equal(f.snap().preview.key, V15);
  assert.deepEqual(f.drapes(), { a: `${V15}|none`, b: null });
  // An arrow-key pick waiting out the debounce is kept too.
  const g = fixture();
  await g.ready();
  g.thumbnails.setStatus(V15, 'present');
  g.layer.focus(3);
  assert.equal(g.diag().pending, V15);
  g.thumbnails.probe(S18, 'empty');
  assert.equal(g.owned().a, null, 'no other day drapes meanwhile');
  g.timers.flush();
  assert.equal(g.snap().preview.key, V15);
});

test('restored pins outside the visible strip window are probed and swipe once present', async () => {
  const f = fixture();
  const days = dailyViirs();
  const newest = days[0].key;
  const older = days[25].key;
  assert.equal(older, 'VIIRS:2026-08-27');
  f.layer.setVisibleRange(0, 5);
  f.layer.setParams({ ...LINK_BOX, a: newest, b: older, mode: 2 });
  f.layer.enable();
  f.catalog.resolveLast(days);
  await settle();
  assert.ok(
    f.thumbnails.requested.includes(older),
    'the offscreen B pin is probed',
  );
  assert.deepEqual(
    f.thumbnails.requests.find(([key]) => key === older),
    [older, 0],
    'at the focused card priority',
  );
  f.thumbnails.probeRequested('present');
  f.controller.lease.settle();
  await settle();
  assert.deepEqual(f.snap().shown, { a: newest, b: older, swipe: 'ab' });
  assert.deepEqual(f.drapes(), { a: `${newest}|left`, b: `${older}|right` });
});

test('pinning an offscreen day probes it at once', async () => {
  const f = fixture();
  const days = dailyViirs();
  const older = days[25].key;
  f.layer.setVisibleRange(0, 5);
  await f.ready(days);
  f.layer.setMode('ab');
  assert.ok(!f.thumbnails.requested.includes(older), 'not probed yet');
  assert.equal(f.layer.setAssignment('b', older), true);
  assert.deepEqual(f.thumbnails.requests.at(-1), [older, 0]);
  f.thumbnails.probe(older, 'present');
  assert.equal(f.snap().shown.b, older);
});

test('turning a source off hides its cards and drapes, disarms its pending preview and labels its pins "Source off"', async () => {
  const f = fixture();
  await f.ready();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.thumbnails.setStatus(V21, 'present');
  f.layer.setAssignment('b', V21);
  f.layer.setAssignment('b', null);
  f.layer.focus(2);
  assert.equal(f.diag().pending, L16);
  assert.equal(f.layer.setSources({ hls: false }), true);
  assert.equal(f.diag().pending, undefined);
  f.timers.flush();
  const snapshot = f.snap();
  assert.deepEqual(
    snapshot.candidates.map((c) => c.key),
    [V21, V15],
  );
  assert.equal(snapshot.pins.a.sourceOff, true);
  assert.equal(f.owned().a, null);
  assert.equal(f.layer.getParams().a, S18, 'the link keeps it');
  f.layer.setSources({ hls: true });
  assert.equal(f.owned().a.key, S18);
  assert.equal(f.layer.setSources({ hls: true }), false);
});

test('arrow focus previews the focused present day after the 250 ms debounce; only the last of a burst drapes', async () => {
  const f = fixture();
  await f.ready();
  f.thumbnails.setStatus(V15, 'present');
  f.layer.focus(2);
  assert.equal(f.snap().preview.key, S18, 'not yet');
  assert.equal(f.snap().preview.pending, L16);
  assert.equal(f.snap().candidates[2].pending, true);
  assert.equal([...f.timers.pending.values()][0].ms, FOCUS_DEBOUNCE_MS);
  f.layer.focus(3);
  assert.equal(f.timers.armed(), 1, 'a single timer');
  f.timers.flush();
  assert.equal(f.snap().preview.key, V15);
  assert.equal(f.snap().auto, null);
  assert.equal(f.renderer.ownedCount(), 1, 'never a second layer');
  // Focus back on the previewed day disarms everything.
  f.layer.focus(2);
  f.layer.focus(3);
  assert.equal(f.timers.armed(), 0);
  assert.equal(f.diag().pending, undefined);
});

test('an unprobed day never drapes; a followed one previews once the probe says present, unless focus moved on', async () => {
  const f = fixture();
  await f.ready();
  f.layer.focus(0);
  assert.equal(f.timers.armed(), 0, 'no debounce for an unconfirmed day');
  assert.equal(f.diag().following, V21);
  f.thumbnails.probe(V21, 'present');
  assert.equal(f.snap().preview.key, V21);
  assert.equal(f.diag().following, null);
  // A click on an unknown day is followed too; moving focus away forgets it.
  assert.equal(f.layer.preview(V15), false);
  assert.equal(f.diag().following, V15);
  f.layer.focus(2);
  f.timers.flush();
  f.thumbnails.probe(V15, 'present');
  assert.equal(f.snap().preview.key, L16, 'not followed');
});

test('a card click previews at once; a repeat click is a no-op and focus follows', async () => {
  const f = fixture();
  await f.ready();
  const shows = () => f.renderer.calls.filter((c) => c[0] === 'show').length;
  const before = shows();
  assert.equal(f.layer.preview(L16), true);
  assert.equal(f.snap().focus.key, L16);
  assert.equal(f.owned().a.key, L16);
  f.layer.preview(L16);
  assert.equal(shows(), before + 1, 'no redraw');
  assert.equal(f.layer.preview('nope'), false);
});

test('Escape order: clearPreview takes the preview off and keeps pins; nothing to clear says so', async () => {
  const f = fixture();
  await f.ready();
  assert.equal(f.layer.clearPreview(), true);
  assert.equal(f.renderer.ownedCount(), 0);
  assert.equal(f.snap().preview.key, null);
  assert.equal(f.layer.clearPreview(), false);
  f.layer.setAssignment('a', S18);
  assert.equal(f.layer.clearPreview(), false, 'a pin is not a preview');
  assert.equal(f.owned().a.key, S18);
  // A preview still on its way counts.
  f.layer.setMode('ab');
  f.layer.focus(2);
  assert.equal(f.layer.clearPreview(), true);
  assert.equal(f.timers.armed(), 0);
});

test('CLEAR forgets the box, pins, preview, pending pick, opacity, split and the tool; mode and sources survive', async () => {
  const f = fixture();
  await f.ready();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAlpha(0.3);
  f.layer.setSplit(0.2);
  f.layer.setSources({ viirs: false });
  f.layer.focus(1);
  f.layer.clear();
  const snapshot = f.snap();
  assert.deepEqual(
    [
      snapshot.box,
      snapshot.pins.a.key,
      snapshot.pins.b.key,
      snapshot.preview.key,
      snapshot.alpha,
      snapshot.split,
      snapshot.mode,
    ],
    [null, null, null, null, 1, 0.5, 'ab'],
  );
  assert.equal(snapshot.notice, 'Box and images cleared');
  assert.equal(snapshot.sources.viirs, false);
  assert.equal(f.renderer.ownedCount(), 0);
  assert.equal(f.timers.armed(), 0);
  assert.deepEqual(f.toolCalls, ['cancel']);
  assert.deepEqual(f.dataManager.adopted.at(-1)[1], {
    west: null,
    south: null,
    east: null,
    north: null,
    a: null,
    b: null,
    split: 50,
  });
});

test('confirmed-empty days hide behind the toggle and focus keeps its key or moves to the nearest older card', async () => {
  const f = fixture();
  await f.ready();
  f.layer.focus(2);
  f.thumbnails.probe(L16, 'empty');
  assert.deepEqual(
    f.snap().candidates.map((c) => c.key),
    [V21, S18, V15],
  );
  assert.equal(f.snap().hiddenCount, 1);
  assert.equal(f.snap().focus.key, V15, 'ties go older');
  f.layer.setShowUnavailable(true);
  assert.equal(f.snap().candidates.length, 4);
  assert.equal(f.snap().hiddenCount, 0);
  assert.equal(f.snap().focus.key, V15, 'same key kept');
  assert.equal(f.snap().candidates[2].drapable, false);
});

test('a new box takes the old drapes down at once; pins the new catalog still lists survive', async () => {
  const f = fixture();
  await f.ready();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  f.layer.setBox({ ...BOX, north: 30.4 });
  assert.equal(f.renderer.ownedCount(), 0, 'down before the search lands');
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().shown.swipe, 'ab');
  assert.equal(f.renderer.ownedCount(), 2);
});

test('with SELECT BOX armed, Escape clears the preview first and the next Escape cancels the tool', async () => {
  resetPointerOwnership();
  const f = fixture();
  const fakes = boxToolFakes();
  const cancels = [];
  const tool = initImageryBoxTool({
    viewer: fakes.viewer,
    createPreview: (viewer, dragBox) =>
      createImageryBoxPreview(viewer, dragBox, { draw: fakeDrawPort() }),
    pickWorld: fakes.pickWorld,
    documentRef: fakes.documentRef,
    onBox: (box) => f.layer.setBox(box),
    onCancel: (reason) => cancels.push(reason),
    onActive: (active) => f.layer.setToolActive(active),
    // The wiring in src/app/tools.js.
    onEscape: () => f.layer.clearPreview(),
  });
  await f.ready();
  assert.equal(tool.start(), true);
  fakes.key('Escape');
  assert.equal(f.snap().preview.key, null, 'Escape clears the preview');
  assert.equal(tool.isActive(), true, 'and leaves SELECT BOX armed');
  fakes.key('Escape');
  assert.equal(tool.isActive(), false);
  assert.deepEqual(cancels, ['escape']);
  assert.equal(f.snap().toolActive, false);
  await tool.destroy();
});

test('a voice search cancelled mid-flight says so instead of looking empty', async () => {
  const f = fixture();
  f.layer.enable();
  f.layer.setBox(BOX);
  assert.equal(f.snap().searching, true);
  f.layer.cancelPendingSearch();
  assert.equal(f.snap().searching, false);
  assert.equal(f.snap().notice, 'Search cancelled');
});

test('a box dragged across the dateline is searched, listed and draped as one box', async () => {
  const f = fixture();
  const box = { west: 179.8, south: 10, east: -179.8, north: 10.4 };
  f.layer.enable();
  assert.equal(f.layer.setBox(box), true);
  assert.equal(f.snap().boxError, null);
  assert.deepEqual(f.catalog.searches.at(-1).request.box, box);
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().candidates.length, 4);
  assert.equal(f.snap().preview.key, S18);
  assert.equal(f.drapes().a, `${S18}|none`, 'the crossing box is draped');
  assert.equal(f.snap().boxSizeKm.width < 100, true, 'the short arc, not 360°');
});

test('a new probe of a shown dateline day hands the renderer the halves it now allows', async () => {
  const f = fixture();
  const priorGet = f.thumbnails.get;
  const box = { west: 179.8, south: 10, east: -179.8, north: 10.4 };
  const [west, east] = nonCrossingBoxes(box);
  let boxes = [west];
  f.thumbnails.get = (key) => ({ ...priorGet(key), availableBoxes: boxes });
  f.layer.enable();
  f.layer.setBox(box);
  f.catalog.resolveLast();
  await settle();
  f.thumbnails.probeRequested();
  const slot = Object.keys(f.owned()).find((id) => f.owned()[id]);
  assert.ok(slot, 'a day is already on the map');
  const key = f.owned()[slot].key;
  assert.deepEqual(f.owned()[slot].availableBoxes, [west]);
  boxes = [west, east];
  f.thumbnails.probe(key, 'present');
  assert.deepEqual(f.owned()[slot].availableBoxes, boxes);
  f.layer.destroy();
});

const sideOf = (url) =>
  Number(new URL(url).searchParams.get('BBOX').split(',')[1]) > 0
    ? 'west'
    : 'east';
/** A snapshot response; `present: null` sends no Data-Present header. */
const snapshotAnswer = (present, status = 200) =>
  new Response('img', {
    status,
    headers: present === null ? {} : { 'Data-Present': String(present) },
  });

function realLayer({
  fetchImpl,
  candidates,
  maxDecoded = 16,
  halfDeadlineMs = 50,
}) {
  const source = createRecentImagerySource({ fetchImpl, halfDeadlineMs });
  let nextUrl = 0;
  const loader = createThumbnailLoader({
    requestThumbnail: source.getThumbnail,
    createObjectUrl: () => `blob:${++nextUrl}`,
    revokeObjectUrl: () => {},
    maxDecoded,
  });
  const globe = fakeGlobePort();
  const layer = createRecentImageryLayer({
    catalog: {
      search: async () => ({ candidates, truncated: false, errors: [] }),
    },
    renderer: createRecentImageryRenderer({
      tileTemplate: gibsTemplate,
      creditFor: () => 'NASA GIBS',
    }),
    thumbnails: loader,
    host: () => ({ collection: globe.imagery, kind: 'globe' }),
    globeOf: () => globe,
    now: () => new Date('2026-11-13T15:00:00Z'),
  });
  layer.setParams({ detail: '30m' });
  layer.init({ camera: {} });
  return { layer, loader, globe };
}

test('a VIIRS dateline day with data on one side drapes only that side through the real layer', async () => {
  const day = candidate('VIIRS', '2026-11-10');
  const sides = [];
  const { layer, loader, globe } = realLayer({
    candidates: [day],
    fetchImpl: async (url) => {
      const side = sideOf(url);
      sides.push(side);
      return snapshotAnswer(side === 'east');
    },
  });
  layer.setSources({ viirs: true });
  layer.enable();
  assert.equal(layer.setBox(FIJI_BOX), true);
  // The probe asks about both halves, wider first. The layer drapes the one with data.
  assert.equal(
    await until(() => globe.layers.length > 0, { ticks: 2000 }),
    true,
  );
  assert.deepEqual(sides, ['east', 'west']);
  assert.deepEqual(
    globe.layers.map((layer) => layer.spec.rectangle),
    [nonCrossingBoxes(FIJI_BOX)[1]],
  );
  assert.equal(loader.get(day.key).status, 'present');
  assert.match(layer.getValueAt(-17.5, -179)?.detail ?? '', /Daily overview/);
  assert.equal(layer.getValueAt(-17.5, 179.5), null);
  assert.deepEqual(layer.getValueAt(-17.5, 180), layer.getValueAt(-17.5, -179));
  assert.deepEqual(
    layer.getValueAt(-17.5, -180),
    layer.getValueAt(-17.5, -179),
  );
  const snapshot = layer.getSnapshot();
  assert.equal(snapshot.candidates[0].thumbnail.status, 'present');
  assert.equal(snapshot.candidates[0].drapable, true);
  assert.equal(snapshot.auto?.key, day.key);
  layer.destroy();
  assert.equal(globe.layers.length, 0);
});

test('a crossing HLS footprint cannot report imagery on a half confirmed empty', async () => {
  const day = candidate('S30', '2026-11-10');
  day.granules[0].footprint = [
    [179, -18],
    [-177, -18],
    [-177, -17],
    [179, -17],
  ];
  const { layer, loader } = realLayer({
    candidates: [day],
    fetchImpl: async (url) => snapshotAnswer(sideOf(url) === 'west'),
  });
  layer.enable();
  layer.setBox(FIJI_BOX);
  assert.equal(
    await until(() => loader.get(day.key).status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  assert.equal(
    layer.getValueAt(-17.5, 179.5)?.at,
    Date.parse(day.timeRange.end),
  );
  assert.equal(layer.getValueAt(-17.5, -179), null);
  assert.equal(layer.getValueAt(-17.5, 180)?.at, Date.parse(day.timeRange.end));
  assert.deepEqual(layer.getValueAt(-17.5, -180), layer.getValueAt(-17.5, 180));
  layer.destroy();
});

test('a dateline day both halves confirm empty never drapes and leaves the strip', async () => {
  const day = candidate('VIIRS', '2026-11-10');
  const { layer, loader, globe } = realLayer({
    candidates: [day],
    fetchImpl: async () => snapshotAnswer(false),
  });
  layer.setSources({ viirs: true });
  layer.enable();
  layer.setBox(FIJI_BOX);
  assert.equal(
    await until(() => loader.get(day.key).status === 'empty', { ticks: 2000 }),
    true,
  );
  assert.equal(globe.layers.length, 0);
  assert.equal(
    layer.getSnapshot().candidates.some((c) => c.key === day.key),
    false,
    'an empty day leaves the strip',
  );
  layer.destroy();
});

for (const [label, box] of [
  ['a plain box', { west: -98, south: 30, east: -97, north: 31 }],
  ['a dateline box', FIJI_BOX],
]) {
  test(`an HLS day draped before its probe keeps its layers when the probe confirms ${label}`, async () => {
    const day = candidate('S30', '2026-11-10');
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { layer, loader, globe } = realLayer({
      candidates: [day],
      halfDeadlineMs: 5000,
      fetchImpl: async () => {
        await gate;
        return snapshotAnswer(true);
      },
    });
    layer.enable();
    layer.setBox(box);
    assert.equal(
      await until(() => globe.layers.length === nonCrossingBoxes(box).length, {
        ticks: 2000,
      }),
      true,
    );
    const before = [...globe.layers];
    const added = globe.added.length;
    release();
    assert.equal(
      await until(() => loader.get(day.key).status === 'present', {
        ticks: 2000,
      }),
      true,
    );
    assert.equal(globe.added.length, added);
    assert.deepEqual(globe.layers, before);
    layer.destroy();
  });
}

test('a re-probe of a present VIIRS dateline day keeps a half that failed this time', async () => {
  const day1 = candidate('VIIRS', '2026-11-10');
  const day2 = candidate('VIIRS', '2026-11-11');
  let eastCalls = 0;
  let releaseDay2;
  const gate = new Promise((resolve) => {
    releaseDay2 = resolve;
  });
  const { layer, loader, globe } = realLayer({
    candidates: [day2, day1],
    maxDecoded: 1,
    halfDeadlineMs: 5000,
    fetchImpl: async (url) => {
      if (new URL(url).searchParams.get('TIME') === day2.day) await gate;
      else if (sideOf(url) === 'east' && ++eastCalls === 2)
        throw new TypeError('Failed to fetch');
      return snapshotAnswer(true);
    },
  });
  layer.setSources({ hls: false, viirs: true });
  layer.enable();
  layer.setBox(FIJI_BOX);
  assert.equal(
    await until(() => loader.get(day1.key).status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  assert.equal(loader.get(day1.key).availableBoxes.length, 2);
  releaseDay2();
  assert.equal(
    await until(() => loader.get(day2.key).status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  assert.equal(loader.get(day1.key).objectUrl, null);
  layer.setAssignment('a', day1.key);
  assert.equal(
    await until(() => eastCalls === 2 && !loader.get(day1.key).loading, {
      ticks: 2000,
    }),
    true,
  );
  assert.equal(loader.get(day1.key).status, 'present');
  assert.equal(loader.get(day1.key).availableBoxes.length, 2);
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  assert.deepEqual(
    globe.layers.map((layer) => layer.spec.rectangle),
    [west, east],
    'a half that failed on the re-probe stays draped',
  );
  layer.destroy();
});

test('a re-probe of a present HLS dateline day keeps a half confirmed empty when that half fails this time', async () => {
  const day1 = candidate('S30', '2026-11-10');
  const day2 = candidate('S30', '2026-11-11');
  let eastCalls = 0;
  let releaseDay2;
  const gate = new Promise((r) => (releaseDay2 = r));
  const { layer, loader, globe } = realLayer({
    candidates: [day2, day1],
    maxDecoded: 1,
    halfDeadlineMs: 5000,
    fetchImpl: async (url) => {
      if (new URL(url).searchParams.get('TIME') === day2.day) {
        await gate;
        return snapshotAnswer(true);
      }
      if (sideOf(url) === 'east') {
        eastCalls += 1;
        if (eastCalls === 1) return snapshotAnswer(false);
        throw new TypeError('Failed to fetch');
      }
      return snapshotAnswer(true);
    },
  });
  layer.enable();
  layer.setBox(FIJI_BOX);
  assert.equal(
    await until(() => loader.get(day1.key).status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  const [west] = nonCrossingBoxes(FIJI_BOX);
  assert.deepEqual(loader.get(day1.key).availableBoxes, [west]);
  assert.equal(loader.get(day1.key).emptyBoxes.length, 1);
  releaseDay2();
  assert.equal(
    await until(() => loader.get(day2.key).status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  assert.equal(loader.get(day1.key).objectUrl, null);
  layer.setAssignment('a', day1.key);
  assert.equal(
    await until(() => eastCalls === 2 && !loader.get(day1.key).loading, {
      ticks: 2000,
    }),
    true,
  );
  await until(() => false, { ticks: 50 });
  const entry = loader.get(day1.key);
  assert.deepEqual(
    {
      available: entry.availableBoxes.length,
      empty: entry.emptyBoxes.length,
      layers: globe.layers.length,
    },
    { available: 1, empty: 1, layers: 1 },
  );
  layer.destroy();
});

test('a shown HLS day on a plain box stays draped after a probe without Data-Present', async () => {
  const day = candidate('S30', '2026-11-10');
  let release;
  const gate = new Promise((r) => (release = r));
  const { layer, loader, globe } = realLayer({
    candidates: [day],
    halfDeadlineMs: 5000,
    fetchImpl: async () => {
      await gate;
      return snapshotAnswer(null);
    },
  });
  layer.enable();
  layer.setBox({ west: -98, south: 30, east: -97, north: 31 });
  assert.equal(
    await until(() => globe.layers.length === 1, { ticks: 2000 }),
    true,
  );
  release();
  assert.equal(
    await until(() => loader.get(day.key).status === 'error', { ticks: 2000 }),
    true,
  );
  await until(() => false, { ticks: 50 });
  assert.equal(globe.layers.length, 1);
  layer.destroy();
});

for (const [label, failEast] of [
  ['answers 503', async () => snapshotAnswer(null, 503)],
  [
    'rejects',
    async () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  ['never answers', () => new Promise(() => {})],
]) {
  test(`an HLS dateline day leaves out a half confirmed empty when the other half ${label}`, async () => {
    const day = candidate('S30', '2026-11-10');
    const { layer, loader, globe } = realLayer({
      candidates: [day],
      fetchImpl: async (url) =>
        sideOf(url) === 'west' ? snapshotAnswer(false) : failEast(),
    });
    layer.enable();
    layer.setBox(FIJI_BOX);
    assert.equal(
      await until(() => loader.get(day.key)?.status === 'error', {
        ticks: 2000,
      }),
      true,
    );
    layer.setAssignment('a', day.key);
    await until(() => false, { ticks: 50 });
    const entry = loader.get(day.key);
    const [west] = nonCrossingBoxes(FIJI_BOX);
    assert.deepEqual(
      {
        empty: (entry.emptyBoxes ?? []).map(boxKey),
        layers: globe.layers.length,
      },
      { empty: [boxKey(west)], layers: 1 },
    );
    layer.destroy();
  });
}

test('a re-probe of a present HLS dateline day takes a fresh empty half when the shown half has no Data-Present', async () => {
  const day1 = candidate('S30', '2026-11-10');
  const day2 = candidate('S30', '2026-11-11');
  let round = 0;
  let releaseDay2;
  const gate = new Promise((r) => (releaseDay2 = r));
  const { layer, loader, globe } = realLayer({
    candidates: [day2, day1],
    maxDecoded: 1,
    halfDeadlineMs: 5000,
    fetchImpl: async (url) => {
      if (new URL(url).searchParams.get('TIME') === day2.day) {
        await gate;
        return snapshotAnswer(true);
      }
      if (round === 0)
        return sideOf(url) === 'west'
          ? snapshotAnswer(true)
          : snapshotAnswer(null);
      return sideOf(url) === 'west'
        ? snapshotAnswer(null)
        : snapshotAnswer(false);
    },
  });
  layer.enable();
  layer.setBox(FIJI_BOX);
  assert.equal(
    await until(() => loader.get(day1.key)?.status === 'present', {
      ticks: 2000,
    }),
    true,
  );
  round = 1;
  releaseDay2();
  assert.equal(
    await until(
      () =>
        loader.get(day2.key)?.status === 'present' &&
        loader.get(day1.key).objectUrl === null,
      { ticks: 2000 },
    ),
    true,
  );
  layer.setAssignment('a', day1.key);
  await until(() => false, { ticks: 50 });
  await until(() => !loader.get(day1.key).loading, { ticks: 2000 });
  await until(() => false, { ticks: 50 });
  const entry = loader.get(day1.key);
  const [, east] = nonCrossingBoxes(FIJI_BOX);
  assert.deepEqual(
    {
      status: entry.status,
      empty: (entry.emptyBoxes ?? []).map(boxKey),
      layers: globe.layers.length,
    },
    { status: 'present', empty: [boxKey(east)], layers: 1 },
  );
  layer.destroy();
});

test('a pick that probes empty after the automatic day lets the next ranked day drape', async () => {
  for (const order of [
    [S18, V15],
    [V15, S18],
  ]) {
    const f = fixture();
    await f.ready();
    f.thumbnails.probe(L16, 'present');
    assert.equal(f.snap().preview.key, S18);
    f.layer.preview(V15);
    assert.equal(f.diag().following, V15);
    for (const key of order) f.thumbnails.probe(key, 'empty');
    assert.equal(f.snap().preview.key, L16, `order ${order.join(' then ')}`);
    assert.equal(f.owned().a?.key, L16, `order ${order.join(' then ')}`);
  }
  // A catalog day can also probe empty during the arrow-key debounce.
  const f = fixture();
  await f.ready();
  f.thumbnails.probe(V21, 'present');
  f.layer.focus(2);
  assert.equal(f.diag().pending, L16);
  f.thumbnails.probe(S18, 'empty');
  f.thumbnails.probe(L16, 'empty');
  assert.equal(f.owned().a, null);
  f.timers.flush();
  assert.equal(f.owned().a?.key, V21);
  assert.equal(f.snap().focus.key, V21);
});

test('a deferred hand-over goes ahead once the pick fails or its source turns off', async () => {
  const f = fixture();
  await f.ready();
  f.thumbnails.probe(L16, 'present');
  f.layer.preview(V15);
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.owned().a, null, 'the pick keeps the slot while it is probed');
  f.thumbnails.probe(V15, 'error');
  assert.equal(f.diag().following, null);
  assert.equal(f.owned().a?.key, L16);
  assert.equal(f.snap().focus.key, L16, 'focus leaves the failed pick');
  const g = fixture();
  await g.ready();
  g.thumbnails.probe(L16, 'present');
  g.layer.preview(V15);
  g.thumbnails.probe(S18, 'empty');
  g.layer.setSources({ viirs: false });
  assert.equal(g.diag().following, null);
  assert.equal(g.owned().a?.key, L16);
});

test('turning off the source of a followed pick does not block the hand-over', async () => {
  const f = fixture();
  await f.ready();
  f.thumbnails.probe(L16, 'present');
  f.layer.preview(V15);
  assert.equal(f.diag().following, V15);
  f.layer.setSources({ viirs: false });
  f.thumbnails.probe(S18, 'empty');
  assert.notEqual(
    f.diag().following,
    V15,
    'a pick whose source is off is no longer followed',
  );
  assert.equal(f.owned().a?.key, L16);
});

// The fake loader's 'error' status stands for the real loader's terminal error (never re-fetched).
test('a pick whose probe failed does not block the hand-over', async () => {
  const f = fixture();
  await f.ready();
  f.thumbnails.probe(L16, 'present');
  f.layer.preview(V15);
  f.thumbnails.probe(V15, 'error');
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.owned().a?.key, L16);
});

test('a pick dropped for an empty card lets a deferred hand-over go ahead at once', async () => {
  const f = fixture();
  await f.ready();
  f.layer.setShowUnavailable(true);
  f.thumbnails.probe(V21, 'empty');
  f.layer.preview(V15);
  f.thumbnails.probe(S18, 'empty');
  assert.equal(f.owned().a, null, 'the pick keeps the slot while it is probed');
  assert.equal(f.layer.preview(V21), false);
  assert.equal(f.owned().a?.key, L16, 'a click on an empty card');
  const g = fixture();
  await g.ready();
  g.layer.setShowUnavailable(true);
  g.thumbnails.probe(V21, 'empty');
  g.layer.preview(V15);
  g.thumbnails.probe(S18, 'empty');
  g.layer.focus(0);
  assert.equal(g.owned().a?.key, L16, 'an arrow key onto an empty card');
  assert.equal(g.snap().focus.key, V21, 'focus stays where the user put it');
  assert.equal(g.diag().following, null, 'an empty day is not followed');
});

test('an arrow-key pick waiting out the debounce keeps Esri through an empty automatic result', async () => {
  const controller = leasingController();
  const f = fixture({ controller });
  await f.ready();
  f.layer.setMode('basemap');
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'esri-imagery');
  f.thumbnails.probe(L16, 'present');
  f.thumbnails.probe(V15, 'present');
  const before = controller.calls.length;
  f.layer.focus(3);
  f.thumbnails.probe(S18, 'empty');
  await settleTimes(8);
  assert.equal(f.owned().a, null, 'no other day drapes meanwhile');
  assert.equal(
    controller.getActiveId(),
    'esri-imagery',
    'Esri held during the debounce',
  );
  f.timers.flush();
  await settleTimes(8);
  assert.equal(f.owned().a?.key, V15);
  assert.deepEqual(controller.calls.slice(before), [], 'no stack switches');
});

test('Escape ends a deferred hand-over, and a followed pick keeps Esri through it', async () => {
  const escapeController = leasingController();
  const f = fixture({ controller: escapeController });
  await f.ready();
  f.layer.setMode('basemap');
  await settleTimes(8);
  f.thumbnails.probe(L16, 'present');
  f.layer.preview(V15);
  f.thumbnails.probe(S18, 'empty');
  f.layer.clearPreview();
  await settleTimes(8);
  assert.equal(escapeController.getActiveId(), 'photoreal');
  f.thumbnails.probe(V21, 'present');
  assert.equal(f.owned().a, null, 'nothing drapes after Escape');
  const controller = leasingController();
  const g = fixture({ controller });
  await g.ready();
  g.layer.setMode('basemap');
  await settleTimes(8);
  g.thumbnails.probe(L16, 'present');
  const before = controller.calls.length;
  g.layer.preview(V15);
  g.thumbnails.probe(S18, 'empty');
  await settleTimes(8);
  assert.equal(controller.getActiveId(), 'esri-imagery');
  g.thumbnails.probe(V15, 'empty');
  await settleTimes(8);
  assert.equal(g.owned().a?.key, L16);
  assert.deepEqual(controller.calls.slice(before), [], 'no stack switches');
});

test('the S2 chip hides and shows Sentinel-2 days', async () => {
  const E27 = 'S2:2026-09-20';
  const f = fixture();
  await f.ready([
    candidate('VIIRS', '2026-09-21'),
    candidate('S2', '2026-09-20', 3),
    candidate('S30', '2026-09-18', 12),
  ]);
  const keys = () => f.snap().candidates.map((c) => c.key);
  assert.ok(keys().includes(E27));
  assert.equal(f.snap().sources.s2, true);
  assert.equal(f.layer.setSources({ s2: false }), true);
  assert.equal(f.snap().sources.s2, false);
  assert.deepEqual(keys(), [V21, S18]);
  assert.equal(f.snap().recommended.key, S18);
  assert.equal(f.layer.getParams().detail, 'hls+viirs');
  assert.equal(f.layer.setSources({ s2: true }), true);
  assert.ok(keys().includes(E27));
  assert.equal(f.snap().detail.tier, '250m');
});

test('a 300 km box reports tenMetre too-large', async () => {
  const f = fixture();
  assert.equal(f.snap().tenMetreAllowed, true);
  f.layer.enable();
  assert.equal(
    f.layer.setBox({ west: -99.5, south: 29, east: -96.5, north: 31.5 }),
    true,
  );
  assert.equal(f.snap().tenMetreAllowed, false);
  f.layer.setBox(BOX);
  assert.equal(f.snap().tenMetreAllowed, true);
});

test('EXPORT of a pinned or previewed S2 day renders through the renderer and names the file by day', async () => {
  const E20 = 'S2:2026-09-20';
  const f = fixture();
  await f.ready([
    candidate('VIIRS', '2026-09-21'),
    candidate('S2', '2026-09-20', 3),
    candidate('S30', '2026-09-18', 12),
  ]);
  assert.equal(f.snap().preview.key, E20, 'START HERE previews the S2 day');
  const signal = new AbortController().signal;
  const bytes = await f.layer.exportImage(f.snap().preview.candidate, {
    signal,
  });
  assert.ok(bytes instanceof ArrayBuffer);
  const [call] = f.renderer.exports;
  assert.equal(call.candidate.key, E20);
  assert.deepEqual(call.box, BOX);
  assert.equal(call.options.signal, signal);
  // The footer names the metres per pixel of this box: native 10 m.
  assert.equal(call.options.scale.replace(/\s/gu, ' '), '10 m per pixel');
  // An HLS day is not the worker's: the panel keeps its Worldview export.
  f.layer.setAssignment('a', S18);
  assert.equal(await f.layer.exportImage(f.snap().pins.a.candidate), null);
  assert.equal(f.renderer.exports.length, 1);
});

test('EXPORT of an S2 day passes the SHOW preset to the renderer', async () => {
  registerRecentImageryExtensions({
    displays: [
      // prettier-ignore
      { id: 'true', label: 'True colour', kinds: ['optical'], products: ['S2'], notes: 'As the eye sees it.', recipe: { type: 'tile' } },
      // prettier-ignore
      { id: 'ndbi', label: 'NDBI', kinds: ['optical'], products: ['S2'], notes: 'Built-up index.', recipe: { type: 'bands', op: 'nd', bands: ['swir16', 'nir'], ramp: [[-1, '#000000'], [1, '#ffffff']] } },
    ],
  });
  try {
    const f = fixture();
    await f.ready([candidate('S2', '2026-09-20', 3)]);
    assert.equal(f.layer.setShow('ndbi'), true);
    await f.layer.exportImage(f.snap().preview.candidate);
    assert.equal(f.renderer.exports[0].options.display?.id, 'ndbi');
  } finally {
    resetRecentImageryExtensionsForTests();
  }
});

test('an S2 export with nothing drawn returns null', async () => {
  const f = fixture();
  await f.ready([candidate('S2', '2026-09-20', 3)]);
  f.renderer.exportAnswer = { bytes: null, drawn: false };
  assert.equal(await f.layer.exportImage(f.snap().preview.candidate), null);
});

test('the search asks for S2 only while its chip is on; turning it on searches again', async () => {
  const E20 = 'S2:2026-09-20';
  const f = fixture();
  f.layer.setSources({ s2: false });
  await f.ready([
    candidate('VIIRS', '2026-09-21'),
    candidate('S30', '2026-09-18', 12),
  ]);
  assert.equal(f.catalog.searches.length, 1);
  assert.equal(f.catalog.searches[0].request.s2, false);
  // The row chip turns it on through setParams.
  f.layer.setParams({ detail: '250m' });
  assert.equal(f.catalog.searches.length, 2, 'S2 is searched now');
  assert.equal(f.catalog.searches[1].request.s2, true);
  assert.deepEqual(
    f.snap().candidates.map((c) => c.key),
    [V21, S18],
    'the listed days stay while S2 is searched',
  );
  f.catalog.resolveLast([
    candidate('VIIRS', '2026-09-21'),
    candidate('S2', '2026-09-20', 3),
    candidate('S30', '2026-09-18', 12),
  ]);
  await settle();
  assert.ok(f.snap().candidates.some((c) => c.key === E20));
  // Off and on again: S2 days are already listed, no new search.
  f.layer.setSources({ s2: false });
  f.layer.setSources({ s2: true });
  assert.equal(f.catalog.searches.length, 2);
});

test('turning the S2 chip on over a box wider than 200 km does not search again', async () => {
  const f = fixture();
  f.layer.setSources({ s2: false });
  f.layer.enable();
  f.layer.setBox({ west: -99.5, south: 29, east: -96.5, north: 31.5 });
  f.catalog.resolveLast();
  await settle();
  f.layer.setSources({ s2: true });
  assert.equal(f.catalog.searches.length, 1);
});

test('an automatic S2 day whose preview fails hands over to the next drapable day and stays listed', async () => {
  const E20 = 'S2:2026-09-20';
  const f = fixture();
  await f.ready([
    candidate('VIIRS', '2026-09-21'),
    candidate('S2', '2026-09-20', 3),
    candidate('S30', '2026-09-18', 12),
  ]);
  assert.equal(f.snap().preview.key, E20, 'START HERE previews the S2 day');
  assert.deepEqual(f.drapes(), { a: `${E20}|none`, b: null });
  f.thumbnails.probe(S18, 'present');
  f.thumbnails.probe(E20, 'error');
  assert.equal(f.snap().auto.key, S18);
  assert.equal(f.snap().preview.key, S18);
  assert.deepEqual(f.drapes(), { a: `${S18}|none`, b: null });
  assert.ok(
    f.snap().candidates.some((c) => c.key === E20),
    'a failed preview is not an empty day',
  );
});

const sentinelDay = candidate('S2', '2026-09-18', 3);
const hlsDay = candidate('S30', '2026-09-18', 3);
const landsatDay = candidate('L30', '2026-09-16', 60);

test('an Earth Search outage with only S2 on is a catalog error, not an empty result', async () => {
  const { layer, catalog } = fixture({ detail: 'auto' });
  layer.setSources({ s2: true, hls: false, viirs: false });
  layer.enable();
  layer.setBox(BOX);
  catalog.searches.at(-1).resolve({
    candidates: [hlsDay, landsatDay],
    truncated: false,
    errors: [{ product: 'S2', message: 'STAC search failed (HTTP 503)' }],
  });
  await settle();
  assert.ok(layer.getSnapshot().error, 'snapshot.error names the outage');
});

test('both CMR collections failing does not mark the catalog unavailable beside a valid S2 day', async () => {
  const { layer, catalog } = fixture({ detail: 'auto' });
  layer.setParams({ detail: '30m' });
  layer.enable();
  layer.setBox(BOX);
  catalog.searches.at(-1).resolve({
    candidates: [sentinelDay],
    truncated: false,
    errors: [
      { product: 'S30', message: 'x' },
      { product: 'L30', message: 'x' },
    ],
  });
  await settle();
  assert.notEqual(layer.getSnapshot().error, 'Imagery catalog unavailable');
});

test('an S2 chip refresh keeps a manual preview of a day still listed', async () => {
  const { layer, catalog, thumbnails } = fixture({ detail: 'auto' });
  layer.setSources({ s2: false });
  layer.enable();
  layer.setBox(BOX);
  catalog.searches.at(-1).resolve({
    candidates: [hlsDay, landsatDay],
    truncated: false,
    errors: [],
  });
  await settle();
  thumbnails.probe(hlsDay.key, 'present');
  thumbnails.probe(landsatDay.key, 'present');
  await settle();
  layer.setSources({ s2: true });
  assert.equal(catalog.searches.length, 2);
  assert.equal(layer.preview(landsatDay.key), true);
  assert.equal(layer.getSnapshot().shown.a, landsatDay.key);
  catalog.searches.at(-1).resolve({
    candidates: [sentinelDay, hlsDay, landsatDay],
    truncated: false,
    errors: [],
  });
  await settle();
  thumbnails.probe(sentinelDay.key, 'present');
  await settle();
  assert.equal(
    layer.getSnapshot().shown.a,
    landsatDay.key,
    'manual preview kept',
  );
});

test('a restored S2 pin survives a search that left Sentinel-2 out', async () => {
  const { layer, catalog } = fixture({ detail: 'auto' });
  layer.enable();
  layer.setSources({ s2: false, hls: true });
  layer.setParams({ ...LINK_BOX, mode: 0, a: sentinelDay.key });
  assert.equal(catalog.searches.at(-1).request.s2, false);
  catalog.searches.at(-1).resolve({
    candidates: [hlsDay, landsatDay],
    truncated: false,
    errors: [],
  });
  await settle();
  assert.equal(
    layer.getParams().a,
    sentinelDay.key,
    'the pin is kept while S2 is off',
  );
  layer.setSources({ s2: true });
  catalog.searches.at(-1).resolve({
    candidates: [sentinelDay, hlsDay, landsatDay],
    truncated: false,
    errors: [],
  });
  await settle();
  assert.equal(
    layer.getParams().a,
    sentinelDay.key,
    'the pin is back in slot a',
  );
});

test('turning S2 off hands the automatic preview to the next START HERE day', async () => {
  const { layer, catalog, thumbnails } = fixture({ detail: 'auto' });
  layer.setParams({ detail: '30m' });
  layer.enable();
  layer.setBox(BOX);
  catalog.searches.at(-1).resolve({
    candidates: [sentinelDay, hlsDay, landsatDay],
    truncated: false,
    errors: [],
  });
  await settle();
  for (const c of [sentinelDay, hlsDay, landsatDay])
    thumbnails.probe(c.key, 'present');
  await settle();
  assert.equal(layer.getSnapshot().shown.a, sentinelDay.key);
  layer.setSources({ s2: false });
  await settle();
  const snap = layer.getSnapshot();
  assert.equal(snap.recommended.key, hlsDay.key);
  assert.equal(snap.shown.a, hlsDay.key, 'the HLS START HERE day drapes');
});

test('a failed Sentinel-2 lookup is retried when the S2 chip comes back on', async () => {
  const { layer, catalog } = fixture({ detail: 'auto' });
  layer.enable();
  layer.setBox(BOX);
  catalog.searches.at(-1).resolve({
    candidates: [hlsDay, landsatDay],
    truncated: false,
    errors: [{ product: 'S2', message: 'Sentinel-2 search timed out' }],
  });
  await settle();
  assert.equal(catalog.searches.length, 1);
  layer.setSources({ s2: false });
  layer.setSources({ s2: true });
  await settle();
  assert.equal(catalog.searches.length, 2, 'the chip re-enable retries S2');
});

test('re-selecting the same box retries a failed S2 lookup', async () => {
  const f = fixture({ detail: '10m' });
  f.layer.enable();
  f.layer.setParams({ ...LINK_BOX, a: sentinelDay.key });
  f.catalog.searches.at(-1).resolve({
    candidates: [],
    errors: [{ product: 'S2', message: 'offline' }],
  });
  await settle();
  assert.equal(f.layer.getParams().a, sentinelDay.key);
  f.layer.setBox(BOX);
  assert.equal(f.catalog.searches.length, 2);
});
test('HLS cards list before the S2 search lands', async () => {
  const f = fixture({ detail: '30m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches
    .at(-1)
    .request.onEarly({ candidates: [hlsDay], errors: [] });
  assert.equal(f.snap().searching, true);
  assert.equal(f.snap().recommended.key, hlsDay.key);
  assert.deepEqual(
    f.snap().candidates.map((c) => c.key),
    [hlsDay.key],
  );
  f.catalog.resolveLast([sentinelDay, hlsDay]);
  await settle();
  assert.equal(f.snap().recommended.key, sentinelDay.key);
});

test("A/B keeps B's preview across a refresh", async () => {
  const f = fixture({ detail: '30m' });
  f.layer.setSources({ s2: false });
  await f.ready();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.thumbnails.probe(L16, 'present');
  f.layer.preview(L16);
  f.layer.setParams({ detail: '30m' });
  f.catalog.resolveLast([sentinelDay, ...CANDIDATES]);
  await settle();
  assert.equal(f.snap().preview.key, L16);
  assert.equal(f.snap().preview.slot, 'b');
});
test('picking 10 m hands an automatic HLS preview to the S2 START HERE day', async () => {
  const f = fixture({ detail: '30m' });
  const recent = candidate('S30', '2026-09-21', 1);
  await f.ready([recent, sentinelDay]);
  f.thumbnails.probe(recent.key, 'present');
  f.thumbnails.probe(sentinelDay.key, 'present');
  assert.equal(f.snap().shown.a, recent.key);
  f.layer.setParams({ detail: '10m' });
  assert.equal(f.snap().shown.a, sentinelDay.key);
});

test('a click on the automatic preview keeps it when a late result ranks another day first', async () => {
  const f = fixture({ detail: 'auto' });
  f.layer.enable();
  f.layer.setBox(BOX);
  const search = f.catalog.searches.at(-1);
  search.request.onEarly({ candidates: [hlsDay], errors: [] });
  f.thumbnails.probe(hlsDay.key, 'present');
  assert.equal(f.layer.preview(hlsDay.key), true);
  const s2 = candidate('S2', '2026-09-20', 1);
  search.resolve({ candidates: [s2, hlsDay], errors: [] });
  await settle();
  f.thumbnails.probe(s2.key, 'present');
  assert.equal(f.snap().recommended.key, s2.key);
  assert.equal(f.snap().shown.a, hlsDay.key);
});

test('a retry that fails Sentinel-2 again keeps the listed S2 day', async () => {
  const f = fixture({ detail: '30m' });
  const s2 = candidate('S2', '2026-09-19', 3);
  const errors = [{ product: 'S2', message: 'again' }];
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({ candidates: [s2, hlsDay], errors });
  await settle();
  for (const c of [s2, hlsDay]) f.thumbnails.probe(c.key, 'present');
  f.layer.setMode('ab');
  f.layer.setAssignment('a', s2.key);
  f.layer.setAssignment('b', hlsDay.key);
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({ candidates: [hlsDay], errors });
  await settle();
  assert.deepEqual(f.snap().shown, { a: s2.key, b: hlsDay.key, swipe: 'ab' });
  f.layer.setBox(BOX);
  f.catalog.resolveLast([hlsDay]);
  await settle();
  assert.equal(f.layer.getParams().a, null);
});

test('an S2 pin on or before the cap cutoff survives the final result', async () => {
  const f = fixture({ detail: 'auto' });
  const pin = 'S2:2026-09-01';
  f.layer.setParams({ ...LINK_BOX, a: pin });
  f.layer.enable();
  const candidates = [candidate('S2', '2026-09-19', 3)];
  f.catalog.searches
    .at(-1)
    .resolve({ candidates, errors: [], s2Cutoff: '2026-09-10' });
  await settle();
  assert.equal(f.layer.getParams().a, pin);
  assert.ok(
    f.dataManager.adopted.every(([, params]) => !Object.hasOwn(params, 'a')),
  );
  f.layer.setParams({ ...LINK_BOX, east: LINK_BOX.east + 100, a: pin });
  f.catalog.searches.at(-1).resolve({ candidates, errors: [], s2Cutoff: null });
  await settle();
  assert.equal(f.layer.getParams().a, null);
});

test('a DETAIL pick clears the legacy viirs flag', () => {
  const { layer } = fixture({ viirs: false });
  for (const { id, params } of layer.getRowControls().segmented.options)
    assert.deepEqual(params, {
      detail: id.slice('detail-'.length),
      viirs: false,
    });
  const restored = fixture({ viirs: true });
  restored.layer.setParams({ detail: 'auto', viirs: false });
  assert.deepEqual(restored.snap().detail, {
    tier: '30m',
    auto: true,
    prefer10m: false,
  });
});

test('a catalog with search but no 10 m capability offers no 10 m', () => {
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    tenMetre: false,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
  });
  layer.enable();
  layer.setBox(BOX);
  assert.equal(catalog.searches.at(-1).request.s2, false);
  assert.deepEqual(
    layer.getRowControls().segmented.options.map((o) => o.id),
    ['detail-30m', 'detail-250m'],
  );
  const tier = layer.getSnapshot().detail.tier;
  layer.setParams({ detail: '10m' });
  assert.equal(layer.getSnapshot().detail.tier, tier);
  layer.destroy();
});

test('picking 30 m after a 10 m search loads NASA and restores its pin', async () => {
  const f = fixture({ detail: '10m' });
  f.layer.setParams({ ...LINK_BOX, a: hlsDay.key });
  f.layer.enable();
  assert.equal(f.catalog.searches.at(-1).request.nasa, false);
  f.catalog.resolveLast([sentinelDay]);
  await settle();
  assert.equal(f.layer.getParams().a, hlsDay.key);
  f.layer.setParams({ detail: '30m' });
  assert.equal(f.catalog.searches.length, 2);
  assert.equal(f.catalog.searches.at(-1).request.nasa, true);
  f.catalog.resolveLast([hlsDay, sentinelDay]);
  await settle();
  f.thumbnails.probe(hlsDay.key, 'present');
  assert.equal(f.snap().shown.a, hlsDay.key);
});

test('a same-box retry probes new scenes on a previously hidden empty day', async () => {
  const calls = [];
  const thumbnails = createThumbnailLoader({
    requestThumbnail: async (day) => {
      calls.push(day.granules.map((scene) => scene.id));
      return new Response(null, {
        headers: { 'Data-Present': day.granules.length > 1 ? 'true' : 'false' },
      });
    },
  });
  const f = fixture({ thumbnails, detail: '10m' });
  const day = candidate('S2', '2026-09-18');
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [day],
    errors: [{ product: 'S2', message: 'partial' }],
  });
  await settle();
  assert.equal(thumbnails.get(day.key).status, 'empty');
  assert.equal(f.snap().candidates.length, 0);
  f.layer.setBox(BOX);
  const expanded = {
    ...day,
    granules: [...day.granules, { ...day.granules[0], id: 'B' }],
  };
  f.catalog.resolveLast([expanded]);
  await settle();
  assert.deepEqual(calls, [[day.granules[0].id], [day.granules[0].id, 'B']]);
  assert.equal(thumbnails.get(day.key).status, 'present');
  assert.equal(f.snap().candidates[0].key, day.key);
  f.layer.destroy();
});

test("clearDayWindow is the window's last day and its sources, null while neither 10 m nor 30 m is on", () => {
  const { layer } = fixture();
  assert.equal(layer.clearDayWindow(), '2026-09-21 s2+hls');
  layer.setSources({ hls: false, viirs: true });
  assert.equal(layer.clearDayWindow(), '2026-09-21 s2');
  layer.setSources({ s2: false });
  assert.equal(layer.clearDayWindow(), null);
  layer.setSources({ hls: true });
  assert.equal(layer.clearDayWindow(), '2026-09-21 hls');
  // A catalog that cannot draw 10 m days never offers them.
  const hlsOnly = createRecentImageryLayer({
    catalog: { searchHls: () => new Promise(() => {}) },
    now: () => NOW,
  });
  assert.equal(hlsOnly.clearDayWindow(), '2026-09-21 hls');
});

function sliver(product, day, cloud) {
  const c = candidate(product, day, cloud);
  const footprint = [
    [-97.9, 30.1],
    [-97.76, 30.1],
    [-97.76, 30.4],
    [-97.9, 30.4],
  ];
  return { ...c, granules: c.granules.map((g) => ({ ...g, footprint })) };
}

test('readClearDays and clearDayIn find the newest clear day for a box without changing what the layer shows', async () => {
  const f = fixture();
  const before = f.snap();
  const reading = f.layer.readClearDays(BOX);
  assert.equal(f.catalog.searches.length, 1);
  const { request } = f.catalog.searches[0];
  assert.deepEqual(request.box, BOX);
  assert.equal(request.days, 30, "the layer's own window");
  assert.equal(request.now, NOW, "the layer's own clock");
  assert.equal(request.maxRecords, 200);
  assert.equal(request.s2MaxItems, 100, 'one Earth Search page');
  assert.equal(request.preconnect, false, 'no file is read for the row');
  // A newer partial and a newer cloudy day lose to the clear one.
  f.catalog.resolveLast([
    candidate('VIIRS', '2026-09-21'),
    sliver('S30', '2026-09-20', 2),
    candidate('L30', '2026-09-19', 60),
    candidate('S30', '2026-09-18', 12),
  ]);
  assert.deepEqual(f.layer.clearDayIn(await reading, BOX), {
    day: '2026-09-18',
    resolutionM: 30,
  });
  assert.equal(f.snap().box, null, 'no box is chosen');
  assert.equal(f.snap().enabled, false);
  assert.deepEqual(f.snap().candidates, before.candidates);
  assert.deepEqual(f.dataManager.adopted, [], 'nothing is published');
});

test('clearDayIn answers null for no clear day or a refused box, and throws when a catalog failed', async () => {
  const f = fixture();
  const cloudy = f.layer.readClearDays(BOX);
  f.catalog.resolveLast([
    candidate('VIIRS', '2026-09-21'),
    candidate('L30', '2026-09-19', 60),
    sliver('S30', '2026-09-18', 3),
  ]);
  assert.equal(f.layer.clearDayIn(await cloudy, BOX), null);
  assert.equal(f.layer.clearDayIn(null, BOX), null);
  assert.equal(
    await f.layer.readClearDays({ west: 0, south: 0, east: 20, north: 20 }),
    null,
  );
  assert.equal(f.catalog.searches.length, 1, 'a refused box is not searched');
  const failed = f.layer.readClearDays(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [candidate('VIIRS', '2026-09-21')],
    truncated: false,
    errors: [{ product: 'S30', message: 'HTTP 503 from CMR' }],
  });
  const answer = await failed;
  assert.throws(
    () => f.layer.clearDayIn(answer, BOX),
    /Imagery catalog unavailable/,
  );
  // One collection failing still answers with the other's clear day.
  const partly = f.layer.readClearDays(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [candidate('L30', '2026-09-17', 4)],
    truncated: false,
    errors: [{ product: 'S30', message: 'HTTP 503 from CMR' }],
  });
  assert.equal(f.layer.clearDayIn(await partly, BOX)?.day, '2026-09-17');
  const controller = new AbortController();
  const aborted = f.layer.readClearDays(BOX, { signal: controller.signal });
  assert.equal(f.catalog.searches.at(-1).request.signal, controller.signal);
  controller.abort();
  await assert.rejects(aborted);
});

test('readClearDays asks Earth Search while Sentinel-2 is on and the NASA catalogs while HLS is on', async () => {
  const f = fixture();
  void f.layer.readClearDays(BOX);
  assert.equal(f.catalog.searches.at(-1).request.s2, true);
  assert.equal(f.catalog.searches.at(-1).request.nasa, true);
  f.layer.setSources({ s2: false });
  void f.layer.readClearDays(BOX);
  assert.equal(f.catalog.searches.at(-1).request.s2, false);
  assert.equal(f.catalog.searches.at(-1).request.nasa, true);
  f.layer.setSources({ s2: true, hls: false });
  void f.layer.readClearDays(BOX);
  assert.equal(f.catalog.searches.at(-1).request.s2, true);
  assert.equal(f.catalog.searches.at(-1).request.nasa, false);
});

test('clearDayIn names the clear 10 m day START HERE would open on', async () => {
  const auto = fixture({ detail: 'auto' });
  const answer = {
    candidates: [
      candidate('S30', '2026-09-20', 2),
      candidate('S2', '2026-09-17', 3),
      candidate('L30', '2026-09-16', 4),
    ],
    truncated: false,
    s2Cutoff: null,
    errors: [],
  };
  // Auto detail prefers the newest clear 10 m day, as START HERE does.
  assert.deepEqual(auto.layer.clearDayIn(answer, BOX), {
    day: '2026-09-17',
    resolutionM: 10,
  });
  // A detail the person chose takes 10 m only within a day of the newest.
  const manual = fixture();
  assert.deepEqual(manual.layer.clearDayIn(answer, BOX), {
    day: '2026-09-20',
    resolutionM: 30,
  });
  const near = {
    ...answer,
    candidates: [...answer.candidates, candidate('S2', '2026-09-19', 1)],
  };
  assert.deepEqual(manual.layer.clearDayIn(near, BOX), {
    day: '2026-09-19',
    resolutionM: 10,
  });
});

test('clearDayIn leaves out 10 m days over a view past the 10 m limit', async () => {
  const { layer } = fixture({ detail: 'auto' });
  const answer = {
    candidates: [
      candidate('S2', '2026-09-19', 1),
      candidate('S2', '2026-09-18', 1),
      candidate('S30', '2026-09-15', 4),
    ],
    truncated: false,
    s2Cutoff: null,
    errors: [],
  };
  // About 290 km across: within the layer's limit, past the 10 m one.
  const wide = { west: -99, south: 30, east: -96, north: 32 };
  assert.deepEqual(layer.clearDayIn(answer, wide), {
    day: '2026-09-15',
    resolutionM: 30,
  });
  // Earth Search failing with no clear day left is not "no clear day".
  const failed = {
    candidates: [candidate('S30', '2026-09-15', 70)],
    truncated: false,
    s2Cutoff: '2026-09-21',
    errors: [{ product: 'S2', message: 'STAC search failed (HTTP 503)' }],
  };
  assert.throws(
    () => layer.clearDayIn(failed, BOX),
    /Imagery catalog unavailable/,
  );
});

test("clearDayIn names START HERE's day under a stricter Max cloud", async () => {
  const f = fixture({ detail: 'auto' });
  f.layer.setParams({ maxCloud: '10' });
  const answer = {
    candidates: [
      candidate('S2', '2026-09-19', 15),
      candidate('S30', '2026-09-18', 5),
    ],
    truncated: false,
    s2Cutoff: null,
    errors: [],
  };
  const row = f.layer.clearDayIn(answer, BOX);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({ ...answer });
  await settle();
  assert.equal(f.snap().recommended.key, 'S30:2026-09-18');
  assert.deepEqual(row, { day: '2026-09-18', resolutionM: 30 });
});

test("after a capped Earth Search read, clearDayIn names START HERE's day", async () => {
  const f = fixture({ detail: 'auto' });
  // The cap kept only its newest day, on the cutoff (stac.js keeps one).
  const answer = {
    candidates: [
      candidate('S2', '2026-09-19', 1),
      candidate('S30', '2026-09-15', 4),
    ],
    truncated: false,
    s2Cutoff: '2026-09-19',
    errors: [],
  };
  const row = f.layer.clearDayIn(answer, BOX);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({ ...answer });
  await settle();
  assert.equal(f.snap().recommended.key, 'S2:2026-09-19');
  assert.deepEqual(row, { day: '2026-09-19', resolutionM: 10 });
});

// A capped page: one cloudy 10 m day after the cutoff, a clear 30 m day.
const CAPPED_PAGE = Object.freeze({
  candidates: [
    candidate('S2', '2026-09-20', 80),
    candidate('S30', '2026-09-12', 4),
  ],
  truncated: false,
  s2Cutoff: '2026-09-19',
  errors: [],
});

test('a capped clear-day read takes one Earth Search page and no more', async () => {
  const f = fixture({ detail: 'auto' });
  const reading = f.layer.readClearDays(BOX);
  f.catalog.searches[0].resolve({ ...CAPPED_PAGE });
  assert.deepEqual(await reading, { ...CAPPED_PAGE });
  assert.equal(f.catalog.searches.length, 1);
});

test('clearDayIn hides a 30 m day when an older clear 10 m day may lie past the Earth Search cap', async () => {
  // Automatic detail: START HERE opens the newest clear 10 m day in the
  // whole window, which may be one the capped page did not reach.
  const auto = fixture({ detail: 'auto' });
  assert.equal(auto.layer.clearDayIn({ ...CAPPED_PAGE }, BOX), null);
  // A clear 10 m day after the cut is the newest one: the row names it.
  const clear10 = {
    ...CAPPED_PAGE,
    candidates: [
      candidate('S2', '2026-09-20', 6),
      candidate('S30', '2026-09-12', 4),
    ],
  };
  assert.deepEqual(auto.layer.clearDayIn(clear10, BOX), {
    day: '2026-09-20',
    resolutionM: 10,
  });
  // Chosen detail takes a 10 m day only within a day of the newest clear
  // day, so a 30 m day more than a day after the cut stands.
  const manual = fixture();
  assert.equal(manual.layer.clearDayIn({ ...CAPPED_PAGE }, BOX), null);
  const late = {
    ...CAPPED_PAGE,
    candidates: [candidate('S30', '2026-09-20', 4)],
  };
  assert.equal(manual.layer.clearDayIn(late, BOX), null);
  const later = {
    ...CAPPED_PAGE,
    candidates: [candidate('S30', '2026-09-21', 4)],
  };
  assert.deepEqual(manual.layer.clearDayIn(later, BOX), {
    day: '2026-09-21',
    resolutionM: 30,
  });
  // Past the 10 m limit no 10 m day counts: the 30 m day stands.
  const wide = { west: -99, south: 30, east: -96, north: 32 };
  assert.deepEqual(auto.layer.clearDayIn({ ...CAPPED_PAGE }, wide), {
    day: '2026-09-12',
    resolutionM: 30,
  });
});

// A day the one satellite took, as the catalog lists it (per granule).
const takenBy = (product, day, cloud, satellite) => {
  const c = candidate(product, day, cloud);
  return { ...c, granules: c.granules.map((g) => ({ ...g, satellite })) };
};

test('clearDayIn names only a day the chosen satellite took', async () => {
  const { layer } = fixture({ detail: 'auto' });
  const answer = {
    candidates: [
      takenBy('S2', '2026-09-20', 3, 'S2B'),
      takenBy('S30', '2026-09-18', 4, 'S2C'),
    ],
    truncated: false,
    s2Cutoff: null,
    errors: [],
  };
  layer.setParams({ satellite: 'S2C' });
  assert.deepEqual(layer.clearDayIn(answer, BOX), {
    day: '2026-09-18',
    resolutionM: 30,
  });
});

test('with a Landsat satellite chosen, a capped Earth Search page does not hide the 30 m day', async () => {
  const { layer } = fixture({ detail: 'auto' });
  const answer = {
    ...CAPPED_PAGE,
    candidates: [
      takenBy('S2', '2026-09-20', 80, 'S2B'),
      takenBy('L30', '2026-09-12', 4, 'L9'),
    ],
  };
  assert.equal(layer.clearDayIn(answer, BOX), null);
  // No 10 m day can win while only Landsat 9's days count.
  layer.setParams({ satellite: 'L9' });
  assert.deepEqual(layer.clearDayIn(answer, BOX), {
    day: '2026-09-12',
    resolutionM: 30,
  });
  // With a Sentinel-2 ticked as well, a 10 m day past the cap may still win.
  layer.setParams({ satellite: 'L9,S2B' });
  assert.equal(layer.clearDayIn(answer, BOX), null);
});

test('clearDayIn cannot tell when Earth Search failed and a 30 m day is clear', async () => {
  const { layer } = fixture({ detail: 'auto' });
  const failed = {
    candidates: [candidate('S30', '2026-09-12', 4)],
    truncated: false,
    s2Cutoff: '2026-09-21',
    errors: [{ product: 'S2', message: 'STAC search timed out' }],
  };
  // A throw is a failed read: the row drops it and reads again later.
  assert.throws(
    () => layer.clearDayIn(failed, BOX),
    /Imagery catalog unavailable/,
  );
});

test('a clear-day read with Earth Search keeps which NASA collection was capped', async () => {
  // S30 fills its one page with cloudy days; L30 is read whole and its one
  // day is clear. Earth Search answers with no scenes.
  const ring = [
    [-98, 30],
    [-97, 30],
    [-97, 31],
    [-98, 31],
    [-98, 30],
  ];
  const item = (i, id, day, cloud) => ({
    meta: { 'concept-id': `${id}-${i}` },
    umm: {
      TemporalExtent: {
        RangeDateTime: { BeginningDateTime: day + 'T17:00:00Z' },
      },
      AdditionalAttributes: [
        { Name: 'CLOUD_COVERAGE', Values: [String(cloud)] },
      ],
      SpatialExtent: {
        HorizontalSpatialDomain: {
          Geometry: {
            GPolygons: [
              {
                Boundary: {
                  Points: ring.map(([Longitude, Latitude]) => ({
                    Longitude,
                    Latitude,
                  })),
                },
              },
            ],
          },
        },
      },
    },
  });
  const hitsOf = { C2021957295: 538, C2021957657: 3 };
  const fetchImpl = async (url) => {
    const id = Object.keys(hitsOf).find((k) => url.includes(k));
    const rows = Math.min(200, hitsOf[id]);
    return {
      ok: true,
      headers: { get: () => (rows < hitsOf[id] ? 'cursor-x' : null) },
      json: async () => ({
        hits: hitsOf[id],
        items: Array.from({ length: rows }, (_, i) =>
          id === 'C2021957295'
            ? item(
                i,
                id,
                '2026-09-' + String(20 - Math.floor(i / 30)).padStart(2, '0'),
                80,
              )
            : item(i, id, '2026-09-10', 3),
        ),
      }),
    };
  };
  const empty = { type: 'FeatureCollection', features: [], links: [] };
  const stacFetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/geo+json' },
    text: async () => JSON.stringify(empty),
    json: async () => empty,
  });
  const layer = createRecentImageryLayer({
    catalog: createRecentImagerySource({ fetchImpl, stacFetchImpl, cog: null }),
    tenMetre: true,
    now: () => NOW,
  });
  const answer = await layer.readClearDays(BOX);
  assert.deepEqual(answer.truncatedProducts, ['S30']);
  assert.deepEqual(layer.clearDayIn(answer, BOX), {
    day: '2026-09-10',
    resolutionM: 30,
  });
});

test('the clear-day read takes one CMR page per collection', async () => {
  const ring = [
    [-98, 30],
    [-97, 30],
    [-97, 31],
    [-98, 31],
    [-98, 30],
  ];
  const item = (i, product, day) => ({
    meta: { 'concept-id': `${product}-${i}` },
    umm: {
      TemporalExtent: {
        RangeDateTime: { BeginningDateTime: day + 'T17:00:00Z' },
      },
      AdditionalAttributes: [{ Name: 'CLOUD_COVERAGE', Values: ['5'] }],
      SpatialExtent: {
        HorizontalSpatialDomain: {
          Geometry: {
            GPolygons: [
              {
                Boundary: {
                  Points: ring.map(([Longitude, Latitude]) => ({
                    Longitude,
                    Latitude,
                  })),
                },
              },
            ],
          },
        },
      },
    },
  });
  const hitsOf = { C2021957295: 538, C2021957657: 386 };
  for (const spread of [true, false]) {
    const served = { C2021957295: 0, C2021957657: 0 };
    const requests = [];
    const fetchImpl = async (url) => {
      const id = Object.keys(hitsOf).find((k) => url.includes(k));
      requests.push(id);
      const size = new URL(url).searchParams.get('page_size');
      const pageSize = Number(size) || 200;
      const rows = Math.min(pageSize, hitsOf[id] - served[id]);
      const start = served[id];
      served[id] += rows;
      return {
        ok: true,
        headers: {
          get: () => (served[id] < hitsOf[id] ? `cursor-${served[id]}` : null),
        },
        json: async () => ({
          hits: hitsOf[id],
          items: Array.from({ length: rows }, (_, i) => {
            const index = start + i;
            const day = spread ? 18 - Math.floor(index / 30) : 18;
            return item(index, id, '2026-09-' + String(day).padStart(2, '0'));
          }),
        }),
      };
    };
    const catalog = { searchHls: (q) => searchHls({ ...q, fetchImpl }) };
    const layer = createRecentImageryLayer({ catalog, now: () => NOW });
    const found = layer.clearDayIn(await layer.readClearDays(BOX), BOX);
    if (spread) assert.equal(found?.day, '2026-09-18');
    else assert.equal(found, null);
    assert.deepEqual(requests.sort(), Object.keys(hitsOf));
  }
});

test('clearing both pins on an area already searched previews START HERE again', async () => {
  const f = fixture();
  await f.ready();
  assert.equal(f.snap().preview.key, S18);
  // A run opened again re-applies its area and its empty pins.
  f.layer.setBox(BOX);
  f.layer.setParams({ a: null, b: null, mode: 0, satellite: 'any' });
  await settle();
  assert.equal(f.snap().preview.key, S18);
});
