// Pure Rail layer decisions: category toggles from share links, train keys,
// report aging and the selected-train card. The copy builder stays free of i18n (tools import
// policy.js); the browser hands it t(), so a fake t() shows which words go
// through translation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RAIL_CATEGORY_VISIBILITY,
  RAIL_CARD_MAX_LINES,
  RAIL_CATEGORY_COLORS,
  RAIL_LIVE_POSITION_SOURCES,
  buildRailSelectionCopy,
  createRailSelectedOverlayEntry,
  formatRailRouteLabel,
  isDrawnRailPositionSource,
  isLiveRailPositionSource,
  normalizeRailCategories,
  railTrainKey,
} from './policy.js';
import {
  VEHICLE_MAX_FIX_AGE_MS,
  isStaleVehicleFix,
  vehicleFixAgeMs,
  vehicleReportTimeMs,
} from '../../data/transitPolicy.js';
import {
  RAIL_CATEGORIES,
  RAIL_POSITION_SOURCES,
} from '../../data/railFeeds.js';
import {
  createDefaultLayerState,
  decodeLayerStateParams,
  layerOptionsForRestore,
  optionSpecs,
} from '../../data/layerState.js';
import {
  SHARE_VIEW_LAYER_OPTION_ABSENT,
  decodeShareView,
} from '../../share/viewCodec.js';

const NOW = 1_794_000_000_000;
const feed = { name: 'MBTA', region: 'Boston, MA' };

/** A t() that marks every string it translates and fills placeholders. */
function fakeT() {
  const calls = [];
  const t = (text, values) => {
    calls.push({ text, values });
    const filled = String(text).replace(/\{(\w+)\}/g, (match, key) =>
      values && key in values ? String(values[key]) : match,
    );
    return `T(${filled})`;
  };
  return { t, calls };
}

const stampedTrain = Object.freeze({
  id: '1712',
  label: 'Train 1712',
  routeId: 'CR-Worcester',
  category: 'local',
  mode: 'rail',
  lat: 42.35,
  lon: -71.2,
  bearing: 90,
  speedMps: 20,
  timestamp: (NOW - 30_000) / 1000,
  timestampSource: 'vehicle',
  status: 'IN_TRANSIT_TO',
  stopId: 'place-sstat',
});

const unstampedTrain = Object.freeze({
  id: '77',
  label: '77',
  routeId: null,
  category: 'local',
  mode: 'rail',
  lat: 42.36,
  lon: -71.06,
});

test('formatRailRouteLabel decodes Digitraffic Finland GTFS route keys while leaving other feeds untouched', () => {
  assert.equal(formatRailRouteLabel('LPV_HKI_A_HL_10'), 'A');
  assert.equal(formatRailRouteLabel('KE_HKI_K_HL_10'), 'K');
  assert.equal(formatRailRouteLabel('OL_HKI_30_S_10'), 'S 30');
  assert.equal(formatRailRouteLabel('TPE_HKI_948_IC_10'), 'IC 948');
  assert.equal(formatRailRouteLabel('ICE 702'), 'ICE 702');
  assert.equal(formatRailRouteLabel('CR-Lowell'), 'CR-Lowell');
  assert.equal(formatRailRouteLabel('NE_CORRIDOR'), 'NE_CORRIDOR');
});

test('every category is on by default', () => {
  assert.deepEqual(Object.keys(DEFAULT_RAIL_CATEGORY_VISIBILITY), [
    ...RAIL_CATEGORIES,
  ]);
  assert.ok(
    Object.values(DEFAULT_RAIL_CATEGORY_VISIBILITY).every((on) => on === true),
  );
  assert.deepEqual(
    normalizeRailCategories({}),
    DEFAULT_RAIL_CATEGORY_VISIBILITY,
  );
  assert.deepEqual(
    normalizeRailCategories(null),
    DEFAULT_RAIL_CATEGORY_VISIBILITY,
  );
});

test('category toggles apply booleans and ignore anything else', () => {
  const current = {
    local: false,
    regional: true,
    national: true,
    international: true,
  };
  assert.deepEqual(
    normalizeRailCategories(
      {
        // The urban category is the Transit layer's now: ignored.
        transit: false,
        local: 'true',
        regional: 0,
        national: null,
        international: true,
        bus: false,
      },
      current,
    ),
    {
      local: false,
      regional: true,
      national: true,
      international: true,
    },
  );
});

test('a share link can switch a hidden category back on', () => {
  const allOff = Object.fromEntries(RAIL_CATEGORIES.map((key) => [key, false]));
  assert.deepEqual(normalizeRailCategories({ regional: true }, allOff), {
    ...allOff,
    regional: true,
  });
});

// Links written while Rail had an urban category (`t`, now Transit's), with
// it and Regional hidden: the long form and the compact code.
const URBAN_RAIL_LONG_LINK = 'v=2&l=02&lo=f.e.1_02.t.0_02.r.0_k.o.n';
const URBAN_RAIL_SHARE_CODE = 'AVIFAAAAAEBaBiY6ACY2AIk';

test('a share link that hides the old urban rail category still opens', () => {
  assert.deepEqual(
    optionSpecs('rail').map((spec) => spec.key),
    RAIL_CATEGORIES,
  );
  assert.ok(!optionSpecs('rail').some((spec) => spec.token === 't'));
  assert.deepEqual(
    SHARE_VIEW_LAYER_OPTION_ABSENT.rail,
    DEFAULT_RAIL_CATEGORY_VISIBILITY,
  );
  const wanted = { ...DEFAULT_RAIL_CATEGORY_VISIBILITY, regional: false };
  const long = decodeLayerStateParams(
    new URLSearchParams(URBAN_RAIL_LONG_LINK),
  );
  assert.ok(long, 'the long form decodes');
  assert.deepEqual(long.enabledLayerIds, ['rail']);
  assert.deepEqual(layerOptionsForRestore(long, 'rail'), wanted);
  const compact = decodeShareView(URBAN_RAIL_SHARE_CODE, {
    nowMs: Date.UTC(2026, 11, 1),
  });
  assert.equal(compact.ok, true, compact.reason);
  assert.deepEqual(compact.state.layerState.enabledLayerIds, ['rail']);
  assert.deepEqual(compact.state.layerState.options.rail, wanted);
  // The default state carries no urban toggle either.
  assert.equal('transit' in createDefaultLayerState().options.rail, false);
});

test('train keys are namespaced so they never collide with Transit keys', () => {
  assert.equal(railTrainKey('mbta-rail', '1712'), 'rail:mbta-rail:1712');
  assert.notEqual(
    railTrainKey('mbta-rail', '1712'),
    railTrainKey('mbta-rail', '1713'),
  );
  assert.notEqual(
    railTrainKey('mta-lirr', '7'),
    railTrainKey('mta-metro-north', '7'),
  );
});

test('a stamped report is aged from its own time', () => {
  assert.equal(vehicleFixAgeMs(stampedTrain, NOW), 30_000);
  // The fetch time does not override the train's own stamp.
  assert.equal(vehicleFixAgeMs(stampedTrain, NOW, NOW - 1_000), 30_000);
  assert.equal(vehicleReportTimeMs(stampedTrain, NOW - 1_000), NOW - 30_000);
});

test('a stamp ahead of now ages to zero, never below', () => {
  assert.equal(vehicleFixAgeMs({ timestamp: (NOW + 5_000) / 1000 }, NOW), 0);
});

test('an unstamped report is aged from the snapshot fetch time', () => {
  assert.equal(vehicleFixAgeMs(unstampedTrain, NOW, NOW - 45_000), 45_000);
  assert.equal(vehicleReportTimeMs(unstampedTrain, NOW - 45_000), NOW - 45_000);
  // Zero and negative stamps count as no stamp.
  assert.equal(vehicleFixAgeMs({ timestamp: 0 }, NOW, NOW - 2_000), 2_000);
  assert.equal(vehicleFixAgeMs({ timestamp: -1 }, NOW, NOW - 2_000), 2_000);
  // With neither a stamp nor a fetch time there is nothing to age from.
  assert.equal(vehicleFixAgeMs(unstampedTrain, NOW), 0);
});

test('a report is stale only past the ten-minute limit', () => {
  assert.equal(VEHICLE_MAX_FIX_AGE_MS, 10 * 60_000);
  const at = (ageMs) => ({ timestamp: (NOW - ageMs) / 1000 });
  assert.equal(isStaleVehicleFix(at(VEHICLE_MAX_FIX_AGE_MS), NOW), false);
  assert.equal(
    isStaleVehicleFix(at(VEHICLE_MAX_FIX_AGE_MS + 1_000), NOW),
    true,
  );
});

test('an unstamped report from an old snapshot is stale, not live', () => {
  const oldFetch = NOW - VEHICLE_MAX_FIX_AGE_MS - 1;
  assert.equal(isStaleVehicleFix(unstampedTrain, NOW, oldFetch), true);
  assert.equal(isStaleVehicleFix(unstampedTrain, NOW, NOW - 60_000), false);
});

test('the card for a train with its own timestamp', () => {
  const { t, calls } = fakeT();
  const copy = buildRailSelectionCopy(feed, stampedTrain, NOW, NOW, null, t);
  assert.equal(copy.title, '🚆 T(Route CR-Worcester)');
  assert.deepEqual(copy.details, [
    'T(Local rail) · MBTA · Boston, MA',
    'T(Reported 30 s ago)',
    'T(reported 72 km/h) · T(reported hdg 90°)',
    'T(Last report: next stop place-sstat)',
    'T(Vehicle 1712) · Train 1712',
  ]);
  // Operator names and regions are data, never sent through t().
  assert.ok(calls.every(({ text }) => !text.includes('MBTA')));
});

test('the card for an unstamped train says the time is the feed’s', () => {
  const { t } = fakeT();
  const copy = buildRailSelectionCopy(
    feed,
    unstampedTrain,
    NOW,
    NOW - 120_000,
    null,
    t,
  );
  assert.equal(copy.title, '🚆 T(Vehicle 77)');
  assert.deepEqual(copy.details, [
    'T(Local rail) · MBTA · Boston, MA',
    'T(T(Reported 2 min ago) (feed time))',
    'T(Vehicle 77)',
  ]);
});

test('a header-stamped report is feed time even with a timestamp', () => {
  const { t } = fakeT();
  const copy = buildRailSelectionCopy(
    feed,
    { ...stampedTrain, timestampSource: 'header' },
    NOW,
    NOW,
    null,
    t,
  );
  assert.equal(copy.details[1], 'T(T(Reported 30 s ago) (feed time))');
});

test('every train reads as a train: metro and trams are Transit’s', () => {
  const { t } = fakeT();
  const note = 'T(Shown at street level · depth not in the feed)';
  for (const mode of ['rail', 'tram', 'metro']) {
    const copy = buildRailSelectionCopy(
      feed,
      { ...unstampedTrain, mode },
      NOW,
      NOW,
      null,
      t,
    );
    assert.equal(copy.details.includes(note), false, mode);
    assert.equal(copy.details[0], 'T(Local rail) · MBTA · Boston, MA', mode);
  }
  // An unknown category names the train once.
  const urban = buildRailSelectionCopy(
    feed,
    { ...stampedTrain, category: 'transit' },
    NOW,
    NOW,
    null,
    t,
  );
  assert.equal(urban.details[0], 'T(Train) · MBTA · Boston, MA');
});

test('playback state adds the motion word and the display delay', () => {
  const { t, calls } = fakeT();
  const entry = {
    sample: {
      latestReportAgeMs: 5_000,
      actualDelayMs: 42_400,
      phase: 'playing',
      motion: 'stopped',
    },
  };
  const copy = buildRailSelectionCopy(feed, stampedTrain, NOW, NOW, entry, t);
  assert.equal(copy.details[1], 'T(Stopped)');
  assert.deepEqual(calls.find(({ text }) => text === 'Stopped').values, {
    context: 'vehicle motion',
  });
  assert.equal(copy.details[2], 'T(Reported 5 s ago) · T(shown 42 s behind)');

  const moving = buildRailSelectionCopy(
    feed,
    stampedTrain,
    NOW,
    NOW,
    { sample: { ...entry.sample, motion: 'moving' } },
    t,
  );
  assert.equal(moving.details[1], 'T(Moving)');
});

test('without a t() the card reads in plain English', () => {
  const copy = buildRailSelectionCopy(feed, stampedTrain, NOW, NOW);
  assert.equal(copy.title, '🚆 Route CR-Worcester');
  assert.equal(copy.details[0], 'Local rail · MBTA · Boston, MA');
  assert.equal(copy.details[1], 'Reported 30 s ago');
});

test('the selected card is accented in the category colour', () => {
  const copy = { title: 'Route 550', details: ['Local rail'] };
  const position = () => ({ x: 1, y: 2, z: 3 });
  for (const category of RAIL_CATEGORIES) {
    const card = createRailSelectedOverlayEntry(
      'rail:capmetro-rail:101',
      position,
      copy,
      category,
    );
    assert.equal(card.accent, RAIL_CATEGORY_COLORS[category], category);
  }
  const card = createRailSelectedOverlayEntry(
    'rail:capmetro-rail:101',
    position,
    copy,
    'bus',
  );
  assert.equal(card.accent, RAIL_CATEGORY_COLORS.local);
  assert.equal(card.id, 'rail:capmetro-rail:101');
  assert.equal(card.position, position);
  assert.equal(card.title, 'Route 550');
  assert.deepEqual(card.details, ['Local rail']);
  assert.equal(card.selected, true);
});

test('no card without a key or a position', () => {
  const copy = { title: '', details: [] };
  assert.equal(
    createRailSelectedOverlayEntry('', () => null, copy),
    null,
  );
  assert.equal(createRailSelectedOverlayEntry('rail:a:1', null, copy), null);
});

/** Two stops as the schedule pack's tripStops() lists them. */
const tripStopsNearYonkers = Object.freeze([
  Object.freeze({
    stopId: 'riv',
    name: 'Riverdale',
    lat: 40.9,
    lon: -73.91,
    state: 'passed',
    expectedArrival: '14:23',
    expectedDeparture: '14:24',
    arrivalDelaySec: 180,
    departureDelaySec: 180,
    relative: 'T+3',
  }),
  Object.freeze({
    stopId: 'yon',
    name: 'Yonkers',
    lat: 40.93,
    lon: -73.9,
    state: 'next',
    atStop: false,
    expectedArrival: '14:32',
    expectedDeparture: '14:33',
    arrivalDelaySec: 200,
    departureDelaySec: 200,
    relative: 'T−4',
  }),
]);

test('with the trip’s stops the card names the next and previous stops', () => {
  const { t } = fakeT();
  const copy = buildRailSelectionCopy(feed, stampedTrain, NOW, NOW, null, t, {
    stops: tripStopsNearYonkers,
    headsign: 'Poughkeepsie',
  });
  assert.equal(copy.title, '🚆 T(Route CR-Worcester) · T(To Poughkeepsie)');
  assert.deepEqual(copy.details, [
    'T(Local rail) · MBTA · Boston, MA',
    'T(Next Yonkers 14:32 T−4) T((+3 min late))',
    'T(Prev Riverdale 14:24 T+3)',
    'T(Reported 30 s ago)',
    'T(reported 72 km/h) · T(reported hdg 90°)',
    'T(Vehicle 1712) · Train 1712',
  ]);
  // The feed's bare stop id is not repeated beside the stop names.
  assert.ok(copy.details.every((line) => !line.includes('place-sstat')));
});

test('an on-time next stop has no lateness, and English reads plainly', () => {
  const onTime = tripStopsNearYonkers.map((stop) => ({
    ...stop,
    arrivalDelaySec: 20,
  }));
  const copy = buildRailSelectionCopy(
    feed,
    stampedTrain,
    NOW,
    NOW,
    null,
    undefined,
    {
      stops: onTime,
    },
  );
  assert.equal(copy.details[1], 'Next Yonkers 14:32 T−4');
  assert.equal(copy.details[2], 'Prev Riverdale 14:24 T+3');
});

test('the card never grows past six lines', () => {
  const { t } = fakeT();
  const entry = {
    sample: {
      latestReportAgeMs: 5_000,
      actualDelayMs: 30_000,
      phase: 'playing',
      motion: 'moving',
    },
  };
  const busy = { ...stampedTrain, positionSource: 'gps' };
  const copy = buildRailSelectionCopy(feed, busy, NOW, NOW, entry, t, {
    stops: tripStopsNearYonkers,
  });
  assert.equal(copy.details.length, RAIL_CARD_MAX_LINES);
  // What stays: who, motion, next, previous, report age and the vehicle;
  // the reported speed gives way first.
  assert.deepEqual(copy.details, [
    'T(Local rail) · MBTA · Boston, MA',
    'T(Moving) · T(Live GPS)',
    'T(Next Yonkers 14:32 T−4) T((+3 min late))',
    'T(Prev Riverdale 14:24 T+3)',
    'T(Reported 5 s ago) · T(shown 30 s behind)',
    'T(Vehicle 1712) · Train 1712',
  ]);
  // Without stops a full card also stays within the limit.
  const noStops = buildRailSelectionCopy(feed, busy, NOW, NOW, entry, t);
  assert.ok(noStops.details.length <= RAIL_CARD_MAX_LINES);
});

test('the card says where the position comes from', () => {
  const { t } = fakeT();
  const words = {
    gps: 'T(Live GPS)',
    event: 'T(Estimated from station reports)',
  };
  for (const [positionSource, word] of Object.entries(words)) {
    const copy = buildRailSelectionCopy(
      feed,
      { ...stampedTrain, positionSource },
      NOW,
      NOW,
      null,
      t,
    );
    // No playback state: the source stands on its own line.
    assert.equal(copy.details[1], word, positionSource);
  }
  // A source the layer does not draw is never named as one.
  const unknown = buildRailSelectionCopy(
    feed,
    { ...stampedTrain, positionSource: 'psychic' },
    NOW,
    NOW,
    null,
    t,
  );
  assert.equal(unknown.details[1], 'T(Reported 30 s ago)');
  // A train a server placed from its timetable reports nothing: its card
  // says so where the report age goes, and names no live source.
  const placed = buildRailSelectionCopy(
    feed,
    { ...stampedTrain, positionSource: 'schedule' },
    NOW,
    NOW,
    null,
    t,
  );
  assert.equal(placed.details[1], 'T(Timetable position)');
  assert.ok(!placed.details.some((line) => /Reported|Live GPS/.test(line)));
});

test('live positions are GPS and station reports; a server timetable placement is drawn too', () => {
  assert.deepEqual([...RAIL_LIVE_POSITION_SOURCES], ['gps', 'event']);
  assert.deepEqual([...RAIL_POSITION_SOURCES], ['gps', 'event', 'schedule']);
  for (const source of ['gps', 'event', undefined, null])
    assert.equal(isLiveRailPositionSource(source), true, String(source));
  for (const source of ['schedule', 'psychic', ''])
    assert.equal(isLiveRailPositionSource(source), false, source);
  for (const source of ['gps', 'event', 'schedule', undefined, null])
    assert.equal(isDrawnRailPositionSource(source), true, String(source));
  for (const source of ['psychic', ''])
    assert.equal(isDrawnRailPositionSource(source), false, source);
});

test('without a route the title prefers the headsign, then the label', () => {
  const { t } = fakeT();
  const lirr = { ...stampedTrain, routeId: null, id: '7259', label: '7259' };
  assert.equal(
    buildRailSelectionCopy(feed, lirr, NOW, NOW, null, t).title,
    '🚆 T(Vehicle 7259)',
  );
  assert.equal(
    buildRailSelectionCopy(
      feed,
      { ...lirr, label: 'Train 2715' },
      NOW,
      NOW,
      null,
      t,
    ).title,
    '🚆 Train 2715',
  );
  assert.equal(
    buildRailSelectionCopy(
      feed,
      { ...lirr, headsign: 'Ronkonkoma' },
      NOW,
      NOW,
      null,
      t,
    ).title,
    '🚆 T(To Ronkonkoma)',
  );
  assert.equal(
    buildRailSelectionCopy(feed, lirr, NOW, NOW, null, t, {
      headsign: 'Babylon',
      stops: [],
    }).title,
    '🚆 T(To Babylon)',
  );
  assert.equal(
    buildRailSelectionCopy(feed, { ...lirr, label: null }, NOW, NOW, null, t)
      .title,
    '🚆 T(Vehicle 7259)',
  );
});

test('the card names a platform stop by its station', () => {
  const stops = tripStopsNearYonkers.map((stop) => ({
    ...stop,
    name: `${stop.name} Platform 2`,
    parentName: `${stop.name} Station`,
  }));
  const copy = buildRailSelectionCopy(
    feed,
    stampedTrain,
    NOW,
    NOW,
    null,
    undefined,
    {
      stops,
    },
  );
  assert.equal(copy.details[1], 'Next Yonkers Station 14:32 T−4 (+3 min late)');
  assert.equal(copy.details[2], 'Prev Riverdale Station 14:24 T+3');
});
