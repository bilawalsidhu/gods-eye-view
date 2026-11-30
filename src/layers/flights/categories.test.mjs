import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FLIGHT_CATEGORIES,
  createCategories,
  matchesFlightFilter,
  normalizeFlightCategories,
  normalizeFlightFilter,
} from './categories.js';
import { createFlightSnapshotRenderer } from './snapshotRenderer.js';
import { createMotion } from './motion.js';
import { createFlightState } from './state.js';
import { createEnrichment } from './enrichment.js';
import { createQueries } from './queries.js';
import { createTracking } from './tracking.js';
import {
  createDefaultLayerState,
  decodeLayerStateParams,
  encodeLayerStateParams,
} from '../../data/layerState.js';
import { decodeShareView, encodeShareView } from '../../share/viewCodec.js';
import { setLocale, t } from '../../i18n/index.js';
import { coverageText } from '../../ui/libraryBrowser.js';

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

/** A flights layer's snapshot path over fixture icons, with its categories. */
function harness() {
  const iconIds = new Set();
  const updates = [];
  let invalidations = 0;
  const groundFloor = stub({
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
  });
  const services = stub({
    geoid: { geoidHeight: () => 0 },
    camera: stub(),
    focus: stub(),
    groundFloor,
    meshFloor: stub(),
    groundSnap: stub({ createGroundSnap: () => stub() }),
    placement: null,
  });
  const flightState = createFlightState({
    services,
    source: { label: 'Fixture aircraft' },
  });
  flightState._viewer = {};
  flightState._panel = { invalidate: () => (invalidations += 1) };
  flightState._icons = {
    show: true,
    has: (id) => iconIds.has(id),
    ids: () => [...iconIds],
    get count() {
      return iconIds.size;
    },
  };
  const parts = {
    rendering: stub({ _modelOwnsVisual: () => false }),
    icons: stub({
      _addIcon: (id) => iconIds.add(id),
      _forgetContact: (id) => {
        iconIds.delete(id);
        flightState.records.forget(id);
      },
    }),
    tracking: stub({ _militaryLayerSuppresses: () => false }),
  };
  parts.motion = createMotion({ flightState, services, parts, layer: {} });
  const layer = {
    update: (viewer) => {
      updates.push(viewer);
      return Promise.resolve();
    },
  };
  parts.categories = createCategories({ flightState, parts, layer });
  const apply = createFlightSnapshotRenderer({
    flightState,
    records: flightState.records,
    militaryRegistry: stub({ isMilitaryIcao: () => false }),
    groundFloor,
    rendering: parts.rendering,
    tracking: parts.tracking,
    motion: parts.motion,
    icons: parts.icons,
    enrichment: stub(),
    queries: stub({ _likelyLanded: () => false }),
    categories: parts.categories,
  });
  const contact = (id, fields) => ({
    id,
    reference: id,
    longitude: -115,
    latitude: 36,
    callsign: `C${id}`,
    baroAltitudeM: 9_000,
    onGround: false,
    speedMps: 220,
    courseDeg: 90,
    positionTimeMs: Date.now() - 5_000,
    ...fields,
  });
  return {
    flightState,
    iconIds,
    updates,
    parts,
    categories: parts.categories,
    invalidations: () => invalidations,
    apply(rows) {
      return apply(
        {
          observedAtMs: Date.now(),
          complete: true,
          records: rows.map(([id, fields]) => contact(id, fields)),
        },
        null,
      );
    },
  };
}

/** One contact of each category. */
const FLEET = [
  ['a10001', { typeCode: 'A320' }],
  ['a10002', { typeCode: 'B77W' }],
  ['b10001', { typeCode: 'AT76' }],
  ['c10001', { typeCode: 'C56X' }],
  ['d10001', { typeCode: 'C172' }],
  ['d10002', { typeCode: 'BALL' }],
  ['e10001', { typeCode: 'EC35' }],
  [
    'f10001',
    { typeCode: 'ZVEH', onGround: true, speedMps: 5, callsign: 'FIRE1' },
  ],
  ['f10002', { callsign: 'TXLU03', onGround: true, speedMps: 0 }],
  ['f10003', { callsign: 'ADSTEST', onGround: true, speedMps: 0 }],
  ['0a0001', { typeCode: 'ZZZZ' }],
  ['0a0002', {}],
];

test('category toggles normalise like any layer option', () => {
  assert.deepEqual(normalizeFlightCategories({}), DEFAULT_FLIGHT_CATEGORIES);
  assert.deepEqual(
    normalizeFlightCategories({ ground: false, other: 'no', bogus: false }),
    { ...DEFAULT_FLIGHT_CATEGORIES, ground: false },
  );
  const current = { ...DEFAULT_FLIGHT_CATEGORIES, light: false };
  assert.deepEqual(normalizeFlightCategories({ ground: false }, current), {
    ...current,
    ground: false,
  });
});

test('each contact counts in its category, and every category draws by default', () => {
  const h = harness();
  h.apply(FLEET);
  assert.equal(h.iconIds.size, FLEET.length);
  assert.deepEqual(Object.fromEntries(h.flightState._categoryCounts), {
    airliners: 3,
    regional: 1,
    bizjets: 1,
    light: 1,
    helicopters: 1,
    ground: 3,
    other: 2,
  });
  // Transmitters keep their finer class, a station; test transmitters theirs.
  assert.equal(h.flightState.records.data.get('f10002').klass, 'station');
  assert.equal(
    h.flightState.records.data.get('f10003').klass,
    'testtransmitter',
  );
  // An unlisted type is unknown; no type and no category, the default airliner.
  assert.equal(h.flightState.records.data.get('0a0001').klass, 'unknown');
  assert.equal(h.flightState.records.data.get('0a0002').klass, 'airliner');
  assert.ok(h.invalidations() > 0, 'the row paints the counts');
});

test('a hidden category goes at once and stays away; showing it polls again', () => {
  const h = harness();
  h.apply(FLEET);
  // The ZZZZ contact's type was looked up while drawn.
  const looked = h.flightState.records.data.get('0a0001');
  looked.typeCode = 'C172';
  looked.typeLookedUp = true;
  looked.klass = 'light';
  h.flightState._trackedIcao = 'a10002';
  h.categories.setCategories({ airliners: false, light: false });
  // The tracked widebody stays; the other airliner and light aircraft go.
  assert.equal(h.iconIds.has('a10001'), false);
  assert.equal(h.iconIds.has('a10002'), true);
  assert.equal(h.iconIds.has('d10001'), false);
  assert.equal(h.iconIds.has('0a0001'), false);
  assert.equal(h.flightState.records.data.has('a10001'), false);
  assert.equal(h.flightState.feed._count, h.iconIds.size);
  assert.equal(h.updates.length, 0, 'hiding asks for nothing');
  // The next poll draws none of them, but still counts them.
  h.apply(FLEET);
  assert.equal(h.iconIds.has('a10001'), false);
  assert.equal(h.iconIds.has('d10001'), false);
  assert.equal(h.flightState._categoryCounts.get('airliners'), 3);
  // The looked-up type was kept: it is still a light aircraft, still hidden.
  assert.equal(h.iconIds.has('0a0001'), false);
  assert.equal(h.flightState.records.airframes.get('0a0001')?.typeCode, 'C172');
  // A contact a share link is about to track is drawn whatever its category.
  h.flightState._pendingTrackingRestore = { id: 'a10001' };
  h.apply(FLEET);
  assert.equal(h.iconIds.has('a10001'), true);
  h.flightState._pendingTrackingRestore = null;
  // Shown again: the next poll is brought forward and draws them.
  h.categories.setCategories({ light: true });
  assert.equal(h.updates.length, 1);
  h.apply(FLEET);
  assert.equal(h.iconIds.has('d10001'), true);
  assert.equal(h.iconIds.has('0a0001'), true);
  assert.equal(h.flightState.records.data.get('0a0001').klass, 'light');
  // Setting what is already set does nothing.
  h.categories.setCategories({ light: true, bogus: false });
  assert.equal(h.updates.length, 1);
});

test('the row has a Show/Hide chip per category, keyed and counted while shown', () => {
  const h = harness();
  h.apply(FLEET);
  h.categories.setCategories({ ground: false });
  const { chips } = h.categories.rowControls();
  assert.deepEqual(
    chips.map((chip) => chip.id),
    [
      'flights-airliners',
      'flights-regional',
      'flights-bizjets',
      'flights-light',
      'flights-helicopters',
      'flights-ground',
      'flights-other',
    ],
  );
  assert.deepEqual(
    chips.map((chip) => chip.label),
    [
      'AIRLINERS',
      'REGIONAL',
      'BUSINESS',
      'LIGHT',
      'HELICOPTERS',
      'GROUND',
      'OTHER',
    ],
  );
  const airliners = chips[0];
  assert.equal(airliners.label, 'AIRLINERS');
  assert.equal(airliners.title, 'Hide Airliners');
  assert.equal(airliners.active, true);
  assert.deepEqual(airliners.params, { airliners: false });
  assert.equal(airliners.count, 3);
  assert.ok(airliners.swatch);
  const ground = chips[5];
  assert.equal(ground.title, 'Show Ground');
  assert.equal(ground.active, false);
  assert.deepEqual(ground.params, { ground: true });
  assert.equal(Object.hasOwn(ground, 'count'), false);
  assert.equal(Object.hasOwn(ground, 'swatch'), false);
});

test('the Regional chip has its own words, apart from the library coverage "Regional"', () => {
  const h = harness();
  const regional = () =>
    h.categories
      .rowControls()
      .chips.find((chip) => chip.id === 'flights-regional');
  try {
    for (const [locale, chip, coverage] of [
      ['ru', 'РЕГИОНАЛЬНЫЕ', 'Регионально'],
      ['uk', 'РЕГІОНАЛЬНІ', 'Регіонально'],
    ]) {
      setLocale(locale);
      assert.equal(regional().label, chip, locale);
      assert.equal(coverageText({ coverage: {} }), coverage, locale);
    }
  } finally {
    setLocale('en');
  }
  assert.equal(regional().label, 'REGIONAL');
  assert.equal(regional().title, 'Hide Regional');
});

test('every chip reads as a plural category name in its own context, apart from other uses of its word', () => {
  const h = harness();
  const labels = () =>
    h.categories.rowControls().chips.map((chip) => chip.label);
  try {
    setLocale('ru');
    assert.deepEqual(labels(), [
      'АВИАЛАЙНЕРЫ',
      'РЕГИОНАЛЬНЫЕ',
      'БИЗНЕС',
      'ЛЁГКИЕ',
      'ВЕРТОЛЁТЫ',
      'НАЗЕМНЫЕ',
      'ПРОЧИЕ',
    ]);
    // The same English elsewhere keeps its own words.
    assert.equal(t('Light', { context: 'earthquake' }), 'Лёгкое');
    assert.equal(t('Other'), 'Другое');
    setLocale('fr');
    assert.equal(labels()[1], 'RÉGIONAUX');
  } finally {
    setLocale('en');
  }
  assert.deepEqual(labels(), [
    'AIRLINERS',
    'REGIONAL',
    'BUSINESS',
    'LIGHT',
    'HELICOPTERS',
    'GROUND',
    'OTHER',
  ]);
});

test('the airline and type filter normalises codes and keeps what a request leaves out', () => {
  assert.deepEqual(normalizeFlightFilter({}), { airlines: [], types: [] });
  assert.deepEqual(
    normalizeFlightFilter({ airlines: [' dal', 'DAL', 'ual'], types: ['a320'] }),
    { airlines: ['DAL', 'UAL'], types: ['A320'] },
  );
  const current = { airlines: ['DAL'], types: ['B738'] };
  // Left out, or malformed: kept. An empty list: dropped.
  assert.deepEqual(normalizeFlightFilter({ types: [] }, current), {
    airlines: ['DAL'],
    types: [],
  });
  assert.deepEqual(
    normalizeFlightFilter({ airlines: ['DELTA'], types: 42 }, current),
    current,
  );
  // The saved form: codes joined by '-', '' for none.
  assert.deepEqual(
    normalizeFlightFilter({ airlines: 'dal-UAL', types: '' }, current),
    { airlines: ['DAL', 'UAL'], types: [] },
  );
  // More than twenty different codes change nothing; repeats count once.
  const many = Array.from(
    { length: 21 },
    (_, index) => `A${String.fromCharCode(65 + index)}A`,
  );
  assert.deepEqual(normalizeFlightFilter({ airlines: many }, current), current);
  assert.deepEqual(
    normalizeFlightFilter({ airlines: Array(30).fill('ual') }, current)
      .airlines,
    ['UAL'],
  );
  assert.deepEqual(
    normalizeFlightFilter({ airlines: [42] }, current).airlines,
    ['DAL'],
  );
});

test('an airline matches its callsigns with a flight number; a type its designator', () => {
  const delta = { airlines: ['DAL'], types: [] };
  assert.equal(matchesFlightFilter({ callsign: 'DAL1234' }, delta), true);
  assert.equal(matchesFlightFilter({ callsign: ' dal12 ' }, delta), true);
  assert.equal(matchesFlightFilter({ callsign: 'DALX' }, delta), false);
  assert.equal(matchesFlightFilter({ callsign: 'UAL1' }, delta), false);
  assert.equal(matchesFlightFilter({ callsign: null }, delta), false);
  const a320 = { airlines: [], types: ['A320'] };
  assert.equal(matchesFlightFilter({ typeCode: 'a320' }, a320), true);
  assert.equal(matchesFlightFilter({ typeCode: 'A321' }, a320), false);
  assert.equal(matchesFlightFilter({}, a320), false);
  const both = { airlines: ['DAL'], types: ['A320'] };
  assert.equal(
    matchesFlightFilter({ callsign: 'DAL1', typeCode: 'A320' }, both),
    true,
  );
  assert.equal(
    matchesFlightFilter({ callsign: 'DAL1', typeCode: 'B712' }, both),
    false,
  );
  assert.equal(matchesFlightFilter({}, { airlines: [], types: [] }), true);
});

test('an airline filter hides the rest at once; clearing it polls again and draws them', async () => {
  const h = harness();
  const fleet = [
    ['a10001', { typeCode: 'A320', callsign: 'DAL101' }],
    ['a10002', { typeCode: 'B738', callsign: 'DAL202' }],
    ['a10003', { typeCode: 'A320', callsign: 'UAL303' }],
    ['e10001', { typeCode: 'EC35', callsign: 'N135HM' }],
  ];
  h.apply(fleet);
  assert.equal(h.iconIds.size, 4);
  h.flightState._trackedIcao = 'e10001';
  h.categories.setCategories({ airlines: ['dal'] });
  assert.deepEqual([...h.iconIds].sort(), ['a10001', 'a10002', 'e10001']);
  assert.equal(h.flightState.feed._count, 3, 'the tracked contact stays');
  assert.equal(h.updates.length, 0, 'narrowing asks for nothing');
  h.flightState._trackedIcao = null;
  // Narrowed by type as well: only Delta's A320.
  h.categories.setCategories({ types: ['A320'] });
  h.apply(fleet);
  assert.deepEqual([...h.iconIds], ['a10001']);
  // The category tallies still count every contact, drawn or not.
  assert.equal(h.flightState._categoryCounts.get('airliners'), 3);
  // The row names the filter and offers to clear it.
  const row = h.categories.rowControls();
  assert.equal(row.info, 'Only DAL, A320');
  const clear = row.chips.at(-1);
  assert.equal(clear.id, 'flights-filter-clear');
  assert.equal(clear.label, 'ALL AIRLINES AND TYPES');
  assert.deepEqual(clear.params, { airlines: [], types: [] });
  // Cleared: the next poll comes forward and draws them all.
  h.categories.setCategories(clear.params);
  assert.equal(h.updates.length, 1);
  await h.categories.refilled();
  h.apply(fleet);
  assert.equal(h.iconIds.size, 4);
  assert.deepEqual(h.categories.rowControls().chips.length, 7);
  assert.equal(h.categories.rowControls().info, undefined);
  // Adding an airline widens the filter; narrowing to one of two does not.
  h.categories.setCategories({ airlines: ['DAL'] });
  assert.equal(h.updates.length, 1);
  h.categories.setCategories({ airlines: ['DAL', 'UAL'] });
  assert.equal(h.updates.length, 2);
  h.categories.setCategories({ airlines: ['UAL'] });
  assert.equal(h.updates.length, 2);
});

test('category toggles survive both share-link forms; older links show every category', () => {
  const state = createDefaultLayerState();
  state.enabledLayerIds = ['flights'];
  Object.assign(state.options.flights, {
    airliners: false,
    ground: false,
  });
  // The long form.
  const params = new URLSearchParams('v=2');
  encodeLayerStateParams(params, state);
  // Only the hidden categories are written.
  const flightOptions = params
    .get('lo')
    .split('_')
    .filter((entry) => /^f\.[abghlor]\./.test(entry));
  assert.deepEqual(flightOptions, ['f.a.0', 'f.g.0']);
  const decoded = decodeLayerStateParams(params);
  assert.equal(decoded.options.flights.airliners, false);
  assert.equal(decoded.options.flights.ground, false);
  assert.equal(decoded.options.flights.light, true);
  // The compact form.
  const hash = encodeShareView({ layerState: state });
  const result = decodeShareView(hash, { nowMs: Date.now() });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(
    {
      airliners: result.state.layerState.options.flights.airliners,
      ground: result.state.layerState.options.flights.ground,
      other: result.state.layerState.options.flights.other,
    },
    { airliners: false, ground: false, other: true },
  );
  // A link written before the categories existed hides none.
  const before = decodeLayerStateParams(
    new URLSearchParams('v=2&l=f&lo=f.m.a'),
  );
  for (const key of Object.keys(DEFAULT_FLIGHT_CATEGORIES))
    assert.equal(before.options.flights[key], true, key);
  const defaults = createDefaultLayerState();
  defaults.enabledLayerIds = ['flights'];
  const plain = decodeShareView(encodeShareView({ layerState: defaults }), {
    nowMs: Date.now(),
  });
  for (const key of Object.keys(DEFAULT_FLIGHT_CATEGORIES))
    assert.equal(plain.state.layerState.options.flights[key], true, key);
});

test('a looked-up type keeps a transmitter a station and sends a hidden class away', async () => {
  const answers = {
    342351: { found: true, typeCode: 'ZVEH' },
    a0f1bb: { found: true, typeCode: 'C172' },
  };
  const flightState = createFlightState({
    services: stub({
      groundSnap: { createGroundSnap: () => stub() },
      geoid: {},
      groundFloor: {},
    }),
    source: { getEnrichment: async ({ id }) => answers[id] },
  });
  const restyled = [];
  const hidden = [];
  const parts = {
    icons: stub({ _applyIconPresentation: (id) => restyled.push(id) }),
    rendering: stub(),
    categories: {
      reclassified: (id, meta) => {
        if (meta.klass !== 'light') return true;
        hidden.push(id);
        return false;
      },
    },
  };
  const enrichment = createEnrichment({
    flightState,
    services: {
      militaryRegistry: { isMilitaryIcao: () => false },
      aircraftPresentation: { isTr3b: () => false },
    },
    parts,
  });
  flightState.records.data.set('342351', {
    callsign: 'TXLU13',
    klass: 'station',
    transmitter: true,
  });
  flightState.records.data.set('a0f1bb', { klass: 'unknown' });
  enrichment._requestTypeEnrichment('342351', true);
  enrichment._requestTypeEnrichment('a0f1bb', true);
  // Lookups leave one per dispatch gap (ENRICH_DISPATCH_GAP_MS).
  await new Promise((done) => setTimeout(done, 300));
  const transmitter = flightState.records.data.get('342351');
  assert.equal(transmitter.typeCode, 'ZVEH');
  assert.equal(transmitter.klass, 'station');
  assert.equal(flightState.records.data.get('a0f1bb').klass, 'light');
  assert.deepEqual(hidden, ['a0f1bb']);
  assert.deepEqual(restyled, []);
  flightState.lifetime.abort();
});

test('a contact released from tracking in a hidden category goes at once', () => {
  const h = harness();
  h.flightState._trackedIcao = 'a10001';
  h.categories.setCategories({ airliners: false });
  h.apply([['a10001', { typeCode: 'B738' }]]);
  h.flightState.feed._count = h.iconIds.size;
  assert.equal(h.iconIds.has('a10001'), true, 'the tracked one is drawn');
  h.flightState._trackedIcao = null;
  assert.equal(h.categories.refilter('a10001'), true);
  assert.equal(h.iconIds.has('a10001'), false);
  assert.equal(h.flightState.feed._count, 0);
});

/** The tracking module over a harness's layer, with no-op app services. */
function trackingOf(h) {
  const services = stub(
    Object.fromEntries(
      [
        'context',
        'aircraftPresentation',
        'trails',
        'geoid',
        'groundFloor',
        'focus',
        'militaryRegistry',
        'readout',
        'camera',
        'picking',
      ].map((name) => [name, stub()]),
    ),
  );
  return createTracking({
    flightState: h.flightState,
    services,
    parts: h.parts,
    layer: {},
  });
}

test('clearing tracking sends a contact of a hidden category away at once', () => {
  const h = harness();
  const tracking = trackingOf(h);
  h.flightState._trackedIcao = 'a10001';
  h.categories.setCategories({ airliners: false });
  h.apply([['a10001', { typeCode: 'B738' }]]);
  assert.equal(h.iconIds.has('a10001'), true, 'the tracked one is drawn');
  tracking._clearTracking(true, { origin: 'user' });
  assert.equal(h.flightState._trackedIcao, null);
  assert.equal(h.iconIds.has('a10001'), false);
});

test('cancelling a share restore sends its target of a hidden category away', () => {
  const h = harness();
  const tracking = trackingOf(h);
  h.flightState._pendingTrackingRestore = {
    id: 'a10001',
    generation: h.flightState._trackingIntentGeneration,
    origin: 'share',
  };
  h.categories.setCategories({ airliners: false });
  h.apply([['a10001', { typeCode: 'B738' }]]);
  assert.equal(h.iconIds.has('a10001'), true, 'the share target is drawn');
  tracking._cancelPendingTrackingRestore();
  assert.equal(h.flightState._pendingTrackingRestore, null);
  assert.equal(h.iconIds.has('a10001'), false);
});

test('a share target is drawn through the destination refresh in a hidden category', () => {
  const h = harness();
  h.flightState._restoreCandidate = 'a10001';
  h.categories.setCategories({ airliners: false });
  h.apply([['a10001', { typeCode: 'B738' }]]);
  assert.equal(h.iconIds.has('a10001'), true);
  h.flightState._restoreCandidate = null;
  h.categories.refilter('a10001');
  assert.equal(h.iconIds.has('a10001'), false);
});

test('a share target replaced by another goes when its category is hidden', () => {
  const h = harness();
  const queries = createQueries({
    flightState: h.flightState,
    services: stub(),
    parts: { categories: h.categories, testing: stub() },
  }).methods;
  queries.prepareTrackingRestoreTarget('a10001');
  h.categories.setCategories({ airliners: false });
  h.apply([['a10001', { typeCode: 'B738' }]]);
  assert.equal(h.iconIds.has('a10001'), true);
  queries.prepareTrackingRestoreTarget('A10001');
  assert.equal(h.iconIds.has('a10001'), true, 'the same target stays');
  queries.prepareTrackingRestoreTarget('a10002');
  assert.equal(h.iconIds.has('a10001'), false, 'the replaced target goes');
});

test('a category shown again while following the clock reloads the time shown', () => {
  const h = harness();
  let reloads = 0;
  h.flightState.timeline = { active: () => true, reload: () => reloads++ };
  h.apply([['d10001', { typeCode: 'C172' }]]);
  h.categories.setCategories({ light: false });
  h.categories.setCategories({ light: true });
  assert.equal(reloads, 1);
  assert.equal(h.updates.length, 0, 'the live poll is not asked');
});

test('a category refresh repaints the row when it settles', async () => {
  const h = harness();
  h.apply([['d10001', { typeCode: 'C172' }]]);
  h.categories.setCategories({ light: false });
  h.categories.setCategories({ light: true });
  const painted = h.invalidations();
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(h.updates.length, 1);
  assert.equal(h.invalidations(), painted + 1);
});

test('a selected contact, not followed, stays drawn when its category is hidden', () => {
  const h = harness();
  h.apply([
    ['a10001', { typeCode: 'B738' }],
    ['a10002', { typeCode: 'A320' }],
  ]);
  // Select it as a click does (selected, not followed: pickById).
  const queries = createQueries({
    flightState: h.flightState,
    services: stub(),
    parts: {
      categories: h.categories,
      testing: stub(),
      tracking: stub({
        _trackFlight: (id, { follow }) => {
          assert.equal(follow, false, 'a click selects without following');
          h.flightState._trackedIcao = id;
        },
      }),
    },
  }).methods;
  assert.equal(queries.pickById('a10001'), true);
  h.categories.setCategories({ airliners: false });
  assert.equal(h.iconIds.has('a10001'), true, 'the selected one stays');
  assert.equal(h.iconIds.has('a10002'), false, 'the other airliner goes');
  h.apply([
    ['a10001', { typeCode: 'B738' }],
    ['a10002', { typeCode: 'A320' }],
  ]);
  assert.equal(h.iconIds.has('a10001'), true, 'and through the next poll');
  assert.equal(h.iconIds.has('a10002'), false);
});
