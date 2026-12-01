// The Transit row's category toggles: which category each mode and GTFS
// route type falls in, the chips and their live counts, what a hidden
// category leaves out, and how the toggles travel in share links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransitLayer } from './index.js';
import {
  DEFAULT_TRANSIT_CATEGORIES,
  TRANSIT_CATEGORIES,
  TRANSIT_CATEGORY_SWATCH,
  normalizeTransitCategories,
  transitCategoryOfMode,
  transitCategoryOfRouteType,
} from './categories.js';
import { TRANSIT_MODE_COLORS } from './policy.js';
import { TRANSIT_MODES } from '../../data/transitFeeds.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { _resetSelectionForTest } from '../../data/clickSelect.js';
import { setLocale } from '../../i18n/index.js';
import {
  createDefaultLayerState,
  decodeLayerStateParams,
  encodeLayerStateParams,
  layerOptionsForRestore,
  optionSpecs,
} from '../../data/layerState.js';
import {
  SHARE_VIEW_LAYER_OPTION_ABSENT,
  decodeShareView,
  encodeShareView,
} from '../../share/viewCodec.js';

test('each mode falls in one of the seven categories', () => {
  assert.deepEqual(TRANSIT_CATEGORIES, [
    'bus',
    'tram',
    'metro',
    'rail',
    'ferry',
    'cable',
    'other',
  ]);
  const byMode = Object.fromEntries(
    TRANSIT_MODES.map((mode) => [mode, transitCategoryOfMode(mode)]),
  );
  assert.deepEqual(byMode, {
    bus: 'bus',
    trolleybus: 'bus',
    tram: 'tram',
    cable_tram: 'tram',
    subway: 'metro',
    monorail: 'metro',
    rail: 'rail',
    funicular: 'cable',
    aerial_lift: 'cable',
    ferry: 'ferry',
    unknown: 'other',
  });
  for (const mode of [undefined, null, '', 'hovercraft', 'toString'])
    assert.equal(transitCategoryOfMode(mode), 'other', String(mode));
});

test('the basic GTFS route types fall in their categories', () => {
  const basic = {
    0: 'tram',
    1: 'metro',
    2: 'rail',
    3: 'bus',
    4: 'ferry',
    5: 'tram',
    6: 'cable',
    7: 'cable',
    11: 'bus',
    12: 'metro',
  };
  for (const [type, category] of Object.entries(basic)) {
    assert.equal(transitCategoryOfRouteType(Number(type)), category, type);
    // As text, the way some feeds publish it.
    assert.equal(transitCategoryOfRouteType(type), category, `'${type}'`);
  }
});

test('the extended GTFS route types fall in the category of the mode they are a kind of', () => {
  const extended = {
    bus: [
      200, 201, 202, 209, 700, 701, 702, 704, 711, 712, 713, 714, 715, 716, 800,
    ],
    tram: [900, 901, 906],
    metro: [400, 401, 402, 403, 404, 405],
    rail: [100, 101, 102, 103, 106, 109, 116, 117, 300],
    ferry: [1000, 1200],
    cable: [1300, 1307, 1400, 1402],
  };
  for (const [category, types] of Object.entries(extended))
    for (const type of types)
      assert.equal(transitCategoryOfRouteType(type), category, String(type));
});

test('a route type GTFS does not define, or none, is Other', () => {
  for (const type of [
    null,
    undefined,
    '',
    'bus',
    -1,
    3.5,
    8,
    9,
    10,
    99,
    1100, // air service
    1500, // taxi
    1600,
    1700, // miscellaneous
    1702,
    1800,
    99999,
  ])
    assert.equal(transitCategoryOfRouteType(type), 'other', String(type));
});

test('every category is shown by default, and a malformed request hides nothing it did not name', () => {
  assert.deepEqual(
    DEFAULT_TRANSIT_CATEGORIES,
    Object.fromEntries(TRANSIT_CATEGORIES.map((key) => [key, true])),
  );
  const current = { ...DEFAULT_TRANSIT_CATEGORIES, ferry: false };
  assert.deepEqual(
    normalizeTransitCategories(
      { bus: false, ferry: 'yes', coach: false, tram: 0 },
      current,
    ),
    { ...DEFAULT_TRANSIT_CATEGORIES, bus: false, ferry: false },
  );
  assert.deepEqual(
    normalizeTransitCategories(null),
    DEFAULT_TRANSIT_CATEGORIES,
  );
});

test('a chip dot is the map colour of its main mode', () => {
  assert.deepEqual(TRANSIT_CATEGORY_SWATCH, {
    bus: TRANSIT_MODE_COLORS.bus,
    tram: TRANSIT_MODE_COLORS.tram,
    metro: TRANSIT_MODE_COLORS.subway,
    rail: TRANSIT_MODE_COLORS.rail,
    ferry: TRANSIT_MODE_COLORS.ferry,
    cable: TRANSIT_MODE_COLORS.aerial_lift,
    other: TRANSIT_MODE_COLORS.unknown,
  });
});

// --- The layer -------------------------------------------------------------

const BOSTON = { lat: 42.3601, lon: -71.0589 };

/** A vehicle record as the proxy emits it, reported now. */
function vehicle(id, routeId, extra = {}) {
  return {
    id,
    lat: BOSTON.lat + (Number(id.replace(/\D/g, '')) || 0) * 0.001,
    lon: BOSTON.lon,
    bearing: null,
    speedMps: null,
    timestamp: Date.now() / 1000,
    timestampSource: 'vehicle',
    routeId,
    tripId: null,
    directionId: null,
    label: id,
    stopId: null,
    status: null,
    occupancy: null,
    ...extra,
  };
}

/**
 * MBTA's fleet, one or more of each category the feed's route ids tell
 * apart, and a gondola its route type places.
 */
const FLEET = () => [
  vehicle('bus1', '1'),
  vehicle('bus2', '39'),
  vehicle('bus3', 'CT2'),
  vehicle('tram4', 'Green-B'),
  vehicle('metro5', 'Red'),
  vehicle('metro6', 'Orange'),
  vehicle('rail7', 'CR-Fairmount'),
  vehicle('ferry8', 'Boat-F1'),
  vehicle('cable9', 'Lift', { routeType: 1300 }),
];

/**
 * A Transit layer over Boston on fake renderer ports, fed by a scripted
 * source; `requests` counts the snapshots it asked for.
 */
function transitLayer(t) {
  _resetSelectionForTest();
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_789_000_000_000,
  });
  t.mock.method(performance, 'now', () => Date.now() - 1_789_000_000_000);
  t.mock.method(console, 'log', () => {});
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: { dataset: {} },
  });
  globalThis.window = new EventTarget();
  const viewer = {
    scene: { canvas: new EventTarget(), globe: {} },
    isDestroyed: () => false,
  };
  const preRenders = new Set();
  const draw = fakeDrawPort();
  const unbind = bindRenderer(viewer, {
    draw,
    query: { isOccluded: () => false },
    frame: {
      on(phase, cb) {
        if (phase !== 'preRender') return () => {};
        preRenders.add(cb);
        return () => preRenders.delete(cb);
      },
      requestRender() {},
    },
    camera: {
      pose: () => ({ lon: BOSTON.lon, lat: BOSTON.lat, height: 4_000 }),
      viewRectangle: () => ({
        west: BOSTON.lon - 0.1,
        south: BOSTON.lat - 0.1,
        east: BOSTON.lon + 0.1,
        north: BOSTON.lat + 0.1,
      }),
      on: () => () => {},
    },
  });
  const input = fakeInput(viewer);
  const requests = [];
  const fleet = { vehicles: FLEET() };
  const source = {
    async requestSnapshot(feedId) {
      requests.push(feedId);
      const vehicles = feedId === 'mbta' ? fleet.vehicles : [];
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          feedId,
          name: feedId,
          fetchedAt: Date.now(),
          feedTimestamp: null,
          version: '2.0',
          entityCount: vehicles.length,
          truncated: false,
          count: vehicles.length,
          vehicles,
        }),
      };
    },
    getHistory: async () => null,
  };
  const noop = () => {};
  const layer = createTransitLayer({
    source,
    services: {
      ground: {
        GROUND_FLOOR_LIFT_M: 1.5,
        coarseFloorCoord: (lat, lon) => ({
          lat: Number(lat.toFixed(3)),
          lon: Number(lon.toFixed(3)),
        }),
        cachedGroundFloor: () => 12,
        neighborFloorM: () => 12,
        warmGroundFloor: noop,
      },
      render: {
        governorRequestRender: noop,
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
      },
      sprites: { spriteDrawOrder },
      picking: { registerPickOwner: noop, unregisterPickOwner: noop },
      overlays: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      credits: {
        registerDynamicCredit: noop,
        transitFeedCredit: (feed) => ({ key: feed.id, html: feed.name }),
      },
    },
  });
  let invalidations = 0;
  layer.init(viewer, { panel: { invalidate: () => (invalidations += 1) } });
  t.after(() => {
    layer.destroy(viewer);
    input.destroy();
    unbind();
    _resetSelectionForTest();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  const state = () => layer.testing._transitStateForTest();
  const parts = () => layer.testing._transitPartsForTest();
  return {
    layer,
    viewer,
    requests,
    fleet,
    invalidations: () => invalidations,
    state,
    /** Poll, then sweep and draw as the app's timers would. */
    async poll() {
      await layer.update();
      this.settle();
    },
    settle() {
      for (let i = 0; i < 3; i += 1) {
        parts().rendering.refreshVisibility();
        t.mock.timers.tick(300);
        for (const cb of [...preRenders]) cb({ frame: 0 });
      }
    },
    /** The vehicle keyed `id` in the MBTA feed. */
    entry: (id) => state()._vehicles.get(`mbta:${id}`),
    /** Whether a vehicle's icon is drawn. */
    drawn(id) {
      const entry = this.entry(id);
      const set = entry.animated ? state()._movingIcons : state()._stillIcons;
      const item = draw.set(set.id)?.items.get(entry.key);
      return item?.show === true;
    },
    drawnIds() {
      return [...state()._vehicles.values()]
        .filter((entry) => this.drawn(entry.key.slice('mbta:'.length)))
        .map((entry) => entry.key.slice('mbta:'.length))
        .sort();
    },
    chips: () => layer.getRowControls().chips,
    toggle(params) {
      return layer.setParams(params);
    },
  };
}

async function enabled(t) {
  const app = transitLayer(t);
  app.layer.enable(app.viewer);
  await app.poll();
  return app;
}

const ALL_IDS = [
  'bus1',
  'bus2',
  'bus3',
  'cable9',
  'ferry8',
  'metro5',
  'metro6',
  'rail7',
  'tram4',
];

test('the row has a chip per category, in order, with its live count and colour dot', async (t) => {
  const app = await enabled(t);
  assert.deepEqual(app.drawnIds(), ALL_IDS, 'every vehicle is drawn');
  const chips = app.chips();
  assert.deepEqual(
    chips.map((chip) => chip.id),
    TRANSIT_CATEGORIES.map((category) => `transit-${category}`),
  );
  assert.deepEqual(
    chips.map((chip) => chip.label),
    ['BUS', 'TRAM', 'METRO', 'RAIL', 'FERRY', 'CABLE', 'OTHER'],
  );
  assert.deepEqual(
    chips.map((chip) => chip.count),
    [3, 1, 2, 1, 1, 1, undefined],
    'Other has no vehicles, so no count',
  );
  for (const [i, chip] of chips.entries()) {
    const category = TRANSIT_CATEGORIES[i];
    assert.equal(chip.active, true);
    assert.equal(chip.state, 'active');
    assert.equal(chip.swatch, TRANSIT_CATEGORY_SWATCH[category]);
    assert.deepEqual(chip.params, { [category]: false });
  }
  assert.equal(chips[0].title, 'Hide Bus');
  assert.equal(app.layer.getStats().count, 9);
});

test('a hidden category’s vehicles are not drawn, labelled, listed or counted, and come back without a refetch', async (t) => {
  const app = await enabled(t);
  const state = app.state();
  const before = app.invalidations();
  assert.equal(app.toggle({ bus: false, metro: false }), true);
  assert.ok(app.invalidations() > before, 'the row is painted again');

  // Gone from the map at once, without waiting for a sweep or a poll.
  assert.deepEqual(app.drawnIds(), ['cable9', 'ferry8', 'rail7', 'tram4']);
  for (const id of ['bus1', 'bus2', 'bus3', 'metro5', 'metro6']) {
    assert.equal(state._visible.has(app.entry(id)), false, id);
    assert.equal(state._moving.has(app.entry(id)), false, id);
  }
  // Detection labels, the analyst's records and the row count leave them out.
  const labelled = app.layer
    .getDetectableObjects({})
    .map((contact) => contact.sourceId)
    .sort();
  assert.deepEqual(labelled, [
    'mbta:cable9',
    'mbta:ferry8',
    'mbta:rail7',
    'mbta:tram4',
  ]);
  assert.deepEqual(
    app.layer
      .getAnalystRecords()
      .map((record) => record.key)
      .sort(),
    labelled,
  );
  const stats = app.layer.getStats();
  assert.equal(stats.count, 4);
  assert.match(stats.coverage, /\b4\b/, 'the feed counts what it shows');

  // A hidden chip offers to show its category, with no count or dot.
  const [bus, , metro, rail] = app.chips();
  assert.equal(bus.active, false);
  assert.equal(bus.state, 'idle');
  assert.equal(bus.title, 'Show Bus');
  assert.deepEqual(bus.params, { bus: true });
  assert.equal(bus.count, undefined);
  assert.equal(bus.swatch, undefined);
  assert.equal(metro.active, false);
  assert.equal(rail.count, 1, 'a shown chip keeps its count');

  // A poll keeps them held and hidden; a new bus arrives hidden.
  app.fleet.vehicles = [...FLEET(), vehicle('bus10', '57')];
  await app.poll();
  assert.equal(app.state()._vehicles.size, 10, 'held, not dropped');
  assert.equal(app.drawn('bus10'), false);
  assert.deepEqual(app.drawnIds(), ['cable9', 'ferry8', 'rail7', 'tram4']);
  assert.equal(app.layer.getStats().count, 4);

  // Shown again: back at once, from what the layer holds.
  const asked = app.requests.length;
  app.toggle({ bus: true, metro: true });
  assert.equal(app.requests.length, asked, 'nothing is fetched again');
  assert.deepEqual(app.drawnIds(), [...ALL_IDS, 'bus10'].sort());
  assert.equal(app.layer.getStats().count, 10);
  assert.equal(app.layer.getAnalystRecords().length, 10);
});

test('the selected vehicle stays drawn while its category is hidden, and hides once let go', async (t) => {
  const app = await enabled(t);
  assert.equal(app.layer.pickById('mbta:ferry8', { center: false }), true);
  app.toggle({ ferry: false });
  assert.equal(app.drawn('ferry8'), true, 'the selected ferry stays');
  assert.equal(app.layer.getStats().count, 9, 'and is counted');
  assert.deepEqual(
    app.layer
      .getAnalystRecords()
      .filter((record) => record.mode === 'ferry')
      .map((record) => record.key),
    ['mbta:ferry8'],
  );
  app.layer.clearSelection();
  app.settle();
  assert.equal(app.drawn('ferry8'), false, 'let go, it hides');
  assert.equal(app.layer.getStats().count, 8);
  // A vehicle of a hidden category is not picked by its id.
  assert.equal(app.layer.pickById('ferry8', { center: false }), false);
  assert.equal(app.state()._selectedKey, null);
  // Nor followed: the camera does not chase a vehicle that is not drawn.
  assert.equal(app.layer.trackById('ferry8'), false);
  assert.equal(app.state()._selectedKey, null);
});

test('toggles set while the layer is off apply when it comes on', async (t) => {
  const app = transitLayer(t);
  app.toggle({ rail: false, cable: false });
  assert.deepEqual(app.layer.getParams(), {
    ...DEFAULT_TRANSIT_CATEGORIES,
    rail: false,
    cable: false,
  });
  app.layer.enable(app.viewer);
  await app.poll();
  assert.equal(app.drawn('rail7'), false);
  assert.equal(app.drawn('cable9'), false);
  assert.equal(app.drawn('bus1'), true);
  assert.equal(app.layer.getStats().count, 7);
});

test('an unknown key or a non-boolean changes nothing', async (t) => {
  const app = await enabled(t);
  const painted = app.invalidations();
  assert.equal(app.toggle({ coach: false, bus: 'no' }), true);
  assert.deepEqual(app.layer.getParams(), DEFAULT_TRANSIT_CATEGORIES);
  assert.equal(app.invalidations(), painted, 'nothing to paint');
  assert.deepEqual(app.drawnIds(), ALL_IDS);
});

test('the chip words follow the language', async (t) => {
  const app = transitLayer(t);
  t.after(() => setLocale('en'));
  await setLocale('de');
  assert.deepEqual(
    app.chips().map((chip) => chip.label),
    [
      'BUSSE',
      'STRASSENBAHNEN',
      'U-BAHN',
      'BAHN',
      'FÄHREN',
      'SEILBAHNEN',
      'SONSTIGE',
    ],
  );
  assert.equal(app.chips()[0].title, 'Busse ausblenden');
});

// --- Share links -------------------------------------------------------------

test('the category toggles travel in both share-link forms, and an older link shows every category', () => {
  // The option keys are the categories, defaulting as the layer does.
  assert.deepEqual(
    Object.fromEntries(
      optionSpecs('transit').map((spec) => [spec.key, spec.defaultValue]),
    ),
    DEFAULT_TRANSIT_CATEGORIES,
  );
  assert.deepEqual(
    SHARE_VIEW_LAYER_OPTION_ABSENT.transit,
    DEFAULT_TRANSIT_CATEGORIES,
  );
  const layerState = createDefaultLayerState();
  layerState.enabledLayerIds = ['transit'];
  Object.assign(layerState.options.transit, { bus: false, ferry: false });
  const wanted = {
    ...DEFAULT_TRANSIT_CATEGORIES,
    bus: false,
    ferry: false,
  };
  // Long form: only the toggles that differ are written.
  const params = encodeLayerStateParams(new URLSearchParams(), layerState);
  assert.deepEqual(
    params
      .get('lo')
      .split('_')
      .filter((option) => option.startsWith('j.')),
    ['j.b.0', 'j.f.0'],
  );
  const long = decodeLayerStateParams(new URLSearchParams(`v=2&${params}`));
  assert.deepEqual(layerOptionsForRestore(long, 'transit'), wanted);
  // Compact form.
  const nowMs = Date.UTC(2026, 10, 30);
  const compact = decodeShareView(encodeShareView({ layerState }), { nowMs });
  assert.equal(compact.ok, true, compact.reason);
  assert.deepEqual(compact.state.layerState.options.transit, wanted);
  // A link that names no toggle, or one written before they existed, opens
  // on the defaults.
  const plain = createDefaultLayerState();
  plain.enabledLayerIds = ['transit'];
  const plainCode = encodeShareView({ layerState: plain });
  assert.deepEqual(
    decodeShareView(plainCode, { nowMs }).state.layerState.options.transit,
    DEFAULT_TRANSIT_CATEGORIES,
  );
  assert.deepEqual(
    (encodeLayerStateParams(new URLSearchParams(), plain).get('lo') ?? '')
      .split('_')
      .filter((option) => option.startsWith('j.')),
    [],
    'a link with every category shown writes no transit option',
  );
  const older = decodeLayerStateParams(new URLSearchParams('v=2&l=j'));
  assert.deepEqual(older.enabledLayerIds, ['transit']);
  assert.deepEqual(
    layerOptionsForRestore(older, 'transit'),
    DEFAULT_TRANSIT_CATEGORIES,
  );
});

test('focusVehicle refuses a vehicle of a hidden category', async (t) => {
  const app = await enabled(t);
  app.toggle({ ferry: false });
  app.settle();
  assert.equal(app.layer.pickById('mbta:ferry8', { center: false }), false);
  const focused = app.layer.focusVehicle('mbta:ferry8');
  app.settle();
  assert.equal(focused, false);
  assert.equal(app.state()._selectedKey, null);
  assert.equal(app.drawn('ferry8'), false);
});

test('a hidden vehicle held through one missed poll is not taken off the feed number', async (t) => {
  const app = await enabled(t);
  app.toggle({ bus: false });
  // The next poll omits bus1; it stays held (MISSED_POLLS_TO_DROP = 2).
  app.fleet.vehicles = FLEET().filter((v) => v.id !== 'bus1');
  await app.poll();
  assert.ok(app.entry('bus1'), 'bus1 still held');
  const stats = app.layer.getStats();
  const drawn = app.drawnIds().length;
  assert.equal(stats.count, 6);
  assert.equal(drawn, 6, 'six icons drawn');
  assert.match(
    stats.coverage,
    /\b6\b/,
    'the feed number matches what is shown',
  );
});

test('hiding an empty category does not move a feed number', async (t) => {
  const app = await enabled(t);
  app.fleet.vehicles = FLEET().filter((v) => v.id !== 'bus1');
  await app.poll();
  assert.ok(app.entry('bus1'), 'bus1 still held');
  const before = app.layer.getStats();
  const drawnBefore = app.drawnIds().length;
  // Nothing in MBTA's fleet is Other: switching it off hides nothing.
  app.toggle({ other: false });
  app.settle();
  const after = app.layer.getStats();
  const drawnAfter = app.drawnIds().length;
  assert.equal(drawnAfter, drawnBefore, 'map unchanged');
  assert.equal(after.coverage, before.coverage, 'feed number unchanged');
});
