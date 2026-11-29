// src/ui/cockpitContext.test.mjs — the unified Cockpit Contact card renders
// across aircraft (Contacts on & off), vessel bridge and orbital domains,
// over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { setLocale, t as translate } from '../i18n/index.js';
import {
  publishContextView,
  showContextCard,
  updateContext,
} from './cockpitContext.js';
import {
  NEARBY_TILE_QUERY_CAP,
  rideNearby,
  stepNearby,
  syncNearbyRing,
  toggleNearbyLayerFilter,
} from './cockpitNearby.js';
import { fromDegrees } from '../geo/index.js';
import { createContextState } from './cockpitContextState.js';
import {
  dropCockpitSignal,
  dropContextSnapshotSignals,
  publishCockpitSignals,
  pushCockpitSignal,
  updateCockpitSignals,
} from './cockpitSignals.js';
import { syncWeatherToggle } from './cockpitInstruments.js';
import { setContextCollapsed } from './cockpitLayout.js';
import { useCockpitStore } from './stores/cockpit.js';
import CockpitContext from './views/panels/CockpitContext.vue';
import CockpitSubjectCard from './views/panels/CockpitSubjectCard.vue';
import CockpitView from './views/CockpitView.vue';

function fixture(
  t,
  {
    snapshot = null,
    nearbyFlights = [],
    nearbyMilitary = [],
    nearbyVessels = [],
    nearbySites = [],
    nearbySatellites = [],
  } = {},
) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitContext).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const $ = (selector) => document.querySelector(selector);
  const signals = [];
  const layouts = [];
  const owner = {
    active: true,
    subjectKind: 'aircraft',
    radarRangeNm: 3,
    nearbyRing: null,
    nearbyRadiusIndex: {},
    context: $('#cockpit-context'),
    presence: { context: false },
    contextView: createContextState(),
    contextLayoutStamp: null,
    publishContext: (view) => store.publishContext(view),
    publishContextView,
    publishPresenceView: () => store.publishPresence({ ...owner.presence }),
    showContextCard,
    pushCockpitSignal: (...args) => signals.push(args),
    updateCockpitSignals() {},
    scheduleContextLayout: () => layouts.push(true),
    services: {
      flightsLayer: {
        source: 'adsb.lol',
        getNearby: (_pos, range) =>
          owner.nearbyFlights.filter(
            (f) => (f.distance ?? f.distanceM) <= range,
          ),
      },
      militaryFlightsLayer: {
        source: 'Plane Finder',
        getNearby: (_pos, range) =>
          owner.nearbyMilitary.filter(
            (f) => (f.distance ?? f.distanceM) <= range,
          ),
      },
      aisLiveVesselsLayer: {
        source: 'Datalastic',
        getNearby: (_pos, range) =>
          owner.nearbyVessels.filter(
            (v) => (v.distanceM ?? v.distance) <= range,
          ),
      },
      militaryInstallationsLayer: {
        source: 'OpenStreetMap',
        getNearby: (_pos, range) =>
          owner.nearbySites.filter(
            (s) => (s.distanceM ?? s.distance ?? 0) <= range,
          ),
      },
      satellitesLayer: {
        source: 'CelesTrak',
        getCockpitPosition: () => fromDegrees(-97, 30, 420_000),
        getNearestPositions: () => owner.nearbySatellites,
      },
      militaryAwarenessLayer: { getContextSnapshot: () => owner.snapshot },
      formatAwarenessLabel: (item) => item?.callsign || item?.id || '—',
    },
    snapshot,
    nearbyFlights,
    nearbyMilitary,
    nearbyVessels,
    nearbySites,
    nearbySatellites,
  };
  const text = (selector) => $(selector).textContent.trim();
  return { $, text, owner, signals, layouts };
}

const INFO = {
  layerId: 'flights',
  icao24: 'abc123',
  callsign: 'SWA868',
  latitude: 30,
  longitude: -97,
  altitudeM: 10_000,
  track: 0,
};

const snapshot = (overrides = {}) => ({
  subject: { layerId: 'flights', id: 'abc123', label: 'SWA868' },
  radiusM: 250_000,
  evaluatedAt: Date.UTC(2026, 9, 31, 12, 34, 56),
  navigation: { canPrevious: false, canNext: true },
  cohorts: [
    {
      id: 'flights',
      label: 'Flights',
      source: 'adsb.lol',
      sourceStatus: 'fallback',
      count: 12,
      relationship: 'OBSERVED',
      nearest: [{ id: 'N1', distanceM: 4200 }],
    },
    {
      id: 'military',
      label: 'Military',
      source: 'Plane Finder',
      count: null,
      relationship: 'UNKNOWN',
      nearest: [],
    },
  ],
  ...overrides,
});

function withSignals(owner) {
  const published = [];
  Object.assign(owner, {
    signalItems: [],
    signalSignatures: new Map(),
    publishSignals: (rows) => published.push(rows),
    publishCockpitSignals,
    pushCockpitSignal,
    dropCockpitSignal,
    dropContextSnapshotSignals,
    updateCockpitSignals,
  });
  return () => published.at(-1) || [];
}

test('before the controller presents, the card shows the state it starts in', (t) => {
  const { $, text } = fixture(t);
  const card = $('#cockpit-context');
  assert.equal(card.hidden, true);
  assert.equal(card.hasAttribute('data-state'), false);
  assert.equal(text('#cockpit-context-subject'), '—');
  assert.equal(text('#cockpit-context-position'), '1 / 1');
  assert.equal(text('#cockpit-context-radius'), '—');
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.deepEqual(
    [...document.querySelectorAll('[data-context-cohort] strong')].map(
      (count) => count.textContent,
    ),
    ['—', '—', '—', '—'],
  );
  assert.equal(text('#cockpit-context-nearest-label'), '—');
  assert.equal($('#cockpit-context-direction').getAttribute('style'), null);
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR',
  );
  assert.deepEqual(
    [...document.querySelectorAll('.cockpit-context-uncertainty-line')].map(
      (el) => el.textContent,
    ),
    ['AVAILABLE INPUTS ONLY', 'NOT AN ALL-CLEAR'],
  );
  assert.equal(text('#cockpit-context-updated'), '--:--:--Z');
  const weather = $('#cockpit-weather-toggle');
  assert.equal(weather.getAttribute('aria-pressed'), 'false');
  assert.equal(
    weather.getAttribute('aria-label'),
    'Enable cockpit weather effects',
  );
  assert.equal(weather.title, 'Enable cockpit weather effects');
  assert.equal(text('#cockpit-weather-state'), 'OFF');
});

test('with Contacts OFF, aircraft Contact card is visible with ring pager, direct counts and clickable signals (no CONTEXT STANDBY)', async (t) => {
  const { $, text, owner } = fixture(t, {
    snapshot: null,
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'def456',
        callsign: 'UAL1234',
        distance: 96_000,
        position: fromDegrees(-96, 30, 10_000),
      },
    ],
  });
  const rows = withSignals(owner);
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';

  updateContext.call(owner, INFO, 0);
  await nextTick();

  const card = $('#cockpit-context');
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.domain, 'aircraft');
  assert.equal(card.dataset.state, 'current');
  assert.equal(owner.presence.context, true);
  assert.equal(text('#cockpit-context-subject'), 'SWA868');
  assert.equal(text('#cockpit-context-position'), '1 / 2');
  assert.match(text('#cockpit-context-radius'), /^250\s?km$/i);
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal($('[data-context-cohort="flights"] strong').textContent, '1');
  assert.equal(
    $('[data-context-cohort="ais-live-vessels"] strong').textContent,
    '—',
  );
  assert.equal(
    $('[data-context-cohort="ais-live-vessels"]').classList.contains('off'),
    true,
  );
  assert.equal(text('#cockpit-context-nearest-label'), 'UAL1234');
  assert.equal(text('#cockpit-context-bearing'), 'R 090°');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR',
  );
  assert.deepEqual(
    [...document.querySelectorAll('.cockpit-context-uncertainty-line')].map(
      (el) => el.textContent,
    ),
    ['AVAILABLE INPUTS ONLY', 'NOT AN ALL-CLEAR'],
  );
  assert.equal($('#cockpit-weather-toggle').hidden, false);

  const signalRows = rows();
  assert.equal(
    signalRows.some((r) => r.title === 'CONTEXT STANDBY'),
    false,
    'CONTEXT STANDBY must never appear',
  );
  assert.deepEqual(
    signalRows.map((r) => [r.title, r.target?.layerId, r.target?.id]),
    [
      ['SWA868', 'flights', 'abc123'],
      ['UAL1234', 'flights', 'def456'],
    ],
  );
});

test('with Contacts ON, unknown snapshot cohorts outrank direct counts and show amber ?', async (t) => {
  const { $, text, owner, layouts } = fixture(t, {
    snapshot: snapshot(),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'n1',
        callsign: 'N1',
        distance: 4200,
        position: fromDegrees(-97, 30.04, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm9',
        callsign: 'RCH9',
        distance: 12_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
  });
  const flights = $('[data-context-cohort="flights"]');
  flights.classList.add('voice-highlight');
  updateContext.call(owner, INFO, 0);
  await nextTick();

  const card = $('#cockpit-context');
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, 'uncertain');
  assert.equal(flights.querySelector('strong').textContent, '1');
  assert.equal(flights.classList.contains('voice-highlight'), true);
  assert.equal(flights.title, 'adsb.lol · FALLBACK');

  // Even though nearbyMilitary has 1 item, Contacts reporting count: null outranks it with amber '?'.
  const military = $('[data-context-cohort="military"]');
  assert.equal(military.querySelector('strong').textContent, '?');
  assert.equal(military.classList.contains('unknown'), true);

  assert.equal(text('#cockpit-context-nearest-label'), 'N1');
  assert.equal(text('#cockpit-context-bearing'), 'AHEAD');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    '1 INPUT UNKNOWN · NOT AN ALL-CLEAR',
  );
  assert.equal(text('#cockpit-context-updated'), '12:34:56Z');
  assert.equal(layouts.length, 1);
});

test('bearing points in the ridden aircraft nose frame', async (t) => {
  const make = (lon, lat) => [
    {
      icao24: 'abc123',
      callsign: 'SWA868',
      distance: 0,
      position: fromDegrees(-97, 30, 10_000),
    },
    {
      icao24: 'n1',
      callsign: 'N1',
      distance: 96_000,
      position: fromDegrees(lon, lat, 10_000),
    },
  ];
  const { text, owner } = fixture(t, { nearbyFlights: make(-96, 30) });
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'R 090°');

  owner.nearbyRing = null;
  owner.nearbyFlights = make(-97, 31);
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'AHEAD');

  owner.nearbyRing = null;
  owner.nearbyFlights = make(-98, 30);
  updateContext.call(owner, INFO, 45);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'L 135°');
});

test('an empty ring shows data-state=empty, disables Prev, keeps Next enabled to widen, and disables Next at top rung', async (t) => {
  const { $, text, owner } = fixture(t, { nearbyFlights: [] });
  updateContext.call(owner, INFO, 0);
  await nextTick();

  const card = $('#cockpit-context');
  assert.equal(card.dataset.state, 'empty');
  assert.equal(text('#cockpit-context-position'), '1 / 1');
  assert.match(text('#cockpit-context-nearest-label'), /^NONE IN 250/i);
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.match(text('#cockpit-context-uncertainty'), /^NEXT WIDENS TO 500/i);

  // At top rung (1,000 km), Next is disabled too.
  owner.nearbyRing = null;
  owner.nearbyRadiusIndex.aircraft = 3;
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal($('#cockpit-context-next').disabled, true);
});

test('a lost contact holds its readout behind the CONTACT LOST cue while keeping navigation wired', async (t) => {
  const { $, text, owner, layouts } = fixture(t, {
    snapshot: snapshot(),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'n1',
        callsign: 'N1',
        distance: 4200,
        position: fromDegrees(-97, 30.04, 10_000),
      },
    ],
  });
  updateContext.call(owner, INFO, 0);
  await nextTick();
  const readout = () =>
    [
      '#cockpit-context-nearest-label',
      '#cockpit-context-distance',
      '#cockpit-context-bearing',
      '#cockpit-context-updated',
    ].map(text);
  const held = readout();

  owner.snapshot = snapshot({
    subjectPresent: false,
    cohorts: [{ id: 'flights', label: 'Flights', count: 1, nearest: [] }],
  });
  updateContext.call(owner, INFO, 0);
  updateContext.call(owner, INFO, 0);
  await nextTick();

  assert.equal($('#cockpit-context').dataset.state, 'lost');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'CONTACT LOST · LAST KNOWN READOUT · NOT AN ALL-CLEAR',
  );
  assert.deepEqual(readout(), held);
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal(layouts.length, 2);
});

test('a flight feed that is off makes the card and Live Signals say the picture is partial (Contacts off or on)', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'n1',
        callsign: 'N1',
        distance: 4200,
        position: fromDegrees(-97, 30.04, 10_000),
      },
    ],
  });
  const rows = withSignals(owner);
  owner.services.isLayerEnabled = (layerId) => layerId !== 'military';

  updateContext.call(owner, INFO, 0);
  await nextTick();

  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'MILITARY FEED OFF · PARTIAL PICTURE',
  );
  assert.equal(rows()[0].title, 'MILITARY FEED OFF · PARTIAL PICTURE');
});

test('vessel bridge renders 4 tiles, NM distances, hidden WX toggle, and clickable vessel signal rows', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyVessels: [
      {
        id: 'v1',
        name: 'AURORA',
        distanceM: 0,
        position: fromDegrees(10.0, 54.0, 0),
      },
      {
        id: 'unkeyed:99',
        name: 'GHOST',
        distanceM: 500,
        position: fromDegrees(10.005, 54.0, 0),
      },
      {
        id: 'v2',
        name: 'BOREALIS',
        distanceM: 3704,
        position: fromDegrees(10.03, 54.02, 0),
      },
    ],
  });
  const rows = withSignals(owner);
  owner.subjectKind = 'vessel';
  owner.radarRangeNm = 3;
  const vesselInfo = {
    kind: 'vessel',
    layerId: 'ais-live-vessels',
    id: 'v1',
    name: 'AURORA',
    latitude: 54.0,
    longitude: 10.0,
    track: 0,
    stale: false,
  };
  updateContext.call(owner, vesselInfo, 0);
  await nextTick();

  const card = $('#cockpit-context');
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.domain, 'vessel');
  assert.equal(text('#cockpit-context-subject'), 'AURORA');
  assert.equal(text('#cockpit-context-position'), '1 / 2');
  assert.equal(text('#cockpit-context-radius'), '3 NM');
  assert.equal(text('#cockpit-context-nearest-label'), 'BOREALIS');
  assert.match(text('#cockpit-context-distance'), /NM$/);
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'AIS REPORTS ONLY · NOT AN ALL-CLEAR',
  );
  assert.equal($('#cockpit-weather-toggle').hidden, true);
  assert.equal(document.querySelectorAll('[data-context-cohort]').length, 4);

  // Live Signals lists BOREALIS (skipping unkeyed:99).
  const vesselRows = rows().filter(
    (r) => r.target?.layerId === 'ais-live-vessels',
  );
  assert.equal(vesselRows.length, 1);
  assert.equal(vesselRows[0].title, 'BOREALIS');
  assert.match(vesselRows[0].detail, /^VESSEL · .* · .*NM$/);
});

test('satellite orbit renders 2 tiles (SAT, SITE), km chord distance, GLOBAL top rung and hidden WX toggle', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 1_500_000,
        latitude: 35,
        longitude: -97,
        position: fromDegrees(-97, 35, 400_000),
      },
    ],
  });
  owner.subjectKind = 'satellite';
  const satInfo = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS (ZARYA)',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
    groundTrackDeg: 0,
  };
  updateContext.call(owner, satInfo, null);
  await nextTick();

  const card = $('#cockpit-context');
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.domain, 'satellite');
  assert.equal(text('#cockpit-context-subject'), 'ISS (ZARYA)');
  assert.equal(text('#cockpit-context-position'), '1 / 2');
  assert.equal(text('#cockpit-context-nearest-label'), 'CSS');
  assert.equal(text('#cockpit-context-bearing'), 'AHEAD');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'TLE PROPAGATED · NOT LIVE TRACKING',
  );
  assert.equal($('#cockpit-weather-toggle').hidden, true);
  assert.deepEqual(
    [...document.querySelectorAll('[data-context-cohort]')].map(
      (el) => el.dataset.contextCohort,
    ),
    ['satellites', 'military-installations'],
  );

  // Top rung reads GLOBAL.
  owner.nearbyRing = null;
  owner.nearbyRadiusIndex.satellite = 3;
  updateContext.call(owner, satInfo, null);
  await nextTick();
  assert.equal(text('#cockpit-context-radius'), 'GLOBAL');
});

test('the weather toggle renders its state and the action it offers', async (t) => {
  const { $, text, owner } = fixture(t);
  syncWeatherToggle.call(owner, true);
  await nextTick();
  const weather = $('#cockpit-weather-toggle');
  assert.equal(weather.getAttribute('aria-pressed'), 'true');
  assert.equal(
    weather.getAttribute('aria-label'),
    'Disable cockpit weather effects',
  );
  assert.equal(weather.title, 'Disable cockpit weather effects');
  assert.equal(text('#cockpit-weather-state'), 'ON');
  assert.equal(owner.contextView.weather, true);
});

test('re-renders keep the collapse the controller presents and use left_panel icons', async (t) => {
  const { $, owner } = fixture(t, { snapshot: snapshot() });
  updateContext.call(owner, INFO, 0);
  const card = $('#cockpit-context');
  owner.presence.contextCollapsed = true;
  owner.publishPresenceView();
  card.dataset.layoutMode = 'compact-bottom';
  owner.snapshot = snapshot({ evaluatedAt: Date.UTC(2026, 9, 31, 12, 35) });
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.collapsed, 'true');
  assert.equal(card.dataset.layoutMode, 'compact-bottom');
  const toggle = $('#cockpit-context-toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-label'), 'Expand Contact panel');
  assert.equal(toggle.title, 'Expand contact panel');
  assert.equal(toggle.textContent.trim(), 'left_panel_open');
});

test('the card is labelled in the UI language', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const { $, text, owner } = fixture(t);
  assert.equal(text('#cockpit-weather-state'), translate('OFF'));
  assert.equal(
    text('#cockpit-context-uncertainty'),
    translate('AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR'),
  );
  syncWeatherToggle.call(owner, true);
  await nextTick();
  assert.equal(text('#cockpit-weather-state'), translate('ON'));
  assert.equal(
    $('#cockpit-weather-toggle').getAttribute('aria-label'),
    translate('Disable cockpit weather effects'),
  );
});

test('collapsing the card publishes once per change', async (t) => {
  const { $, owner } = fixture(t);
  let published = 0;
  const publish = owner.publishPresenceView;
  Object.assign(owner, {
    contextCollapsed: false,
    presence: { context: true, contextCollapsed: false },
    publishPresenceView: () => {
      published += 1;
      publish();
    },
  });
  setContextCollapsed.call(owner, true);
  setContextCollapsed.call(owner, true);
  assert.equal(published, 1);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.collapsed, 'true');
  assert.equal(
    $('#cockpit-context-toggle').getAttribute('aria-expanded'),
    'false',
  );
});

// ── Regression tests for Astra 6.2 review findings ───────────────────────────

test('voice aircraftClass filter matches helicopter records via aircraftClassMatches (#1)', async (t) => {
  const tracked = [];
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
        aircraftClass: 'commercial',
      },
      {
        icao24: 'jet1',
        callsign: 'DAL100',
        distance: 15_000,
        position: fromDegrees(-97, 30.1, 10_000),
        aircraftClass: 'commercial',
        typeName: 'Boeing 737',
      },
      {
        icao24: 'heli1',
        callsign: 'MED1',
        distance: 30_000,
        position: fromDegrees(-97, 30.2, 1_500),
        aircraftClass: 'helicopter',
        typeName: 'Airbus H145',
      },
    ],
  });
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => {
    tracked.push(id);
    current = { ...INFO, icao24: id, callsign: id === 'heli1' ? 'MED1' : id };
    return true;
  };

  const ok = stepNearby.call(owner, 1, {
    origin: 'voice',
    aircraftClass: 'helicopter',
  });
  assert.equal(ok, true);
  assert.deepEqual(tracked, ['heli1']);
});

test('disabled layer always renders OFF even when Contacts reports null, and healthy empty 250 km cohort queries wider radius (#2)', async (t) => {
  const { $, owner } = fixture(t, {
    snapshot: snapshot({
      radiusM: 250_000,
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          // Healthy empty at 250 km: count === 0 with relationship UNKNOWN.
          count: 0,
          relationship: 'UNKNOWN',
          nearest: [],
        },
        {
          id: 'military',
          label: 'Military',
          source: 'Plane Finder',
          count: null,
          relationship: 'UNKNOWN',
          nearest: [],
        },
      ],
    }),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'far1',
        callsign: 'UAL9',
        distance: 350_000,
        position: fromDegrees(-94, 30, 10_000),
      },
      {
        icao24: 'far2',
        callsign: 'DAL9',
        distance: 400_000,
        position: fromDegrees(-93.5, 30, 10_000),
      },
    ],
  });
  // Disable military layer while Contacts is on; select 500 km radius.
  owner.services.isLayerEnabled = (id) =>
    id === 'flights' || id === 'military-awareness';
  owner.nearbyRadiusIndex.aircraft = 2; // 500 km
  updateContext.call(owner, INFO, 0);
  await nextTick();

  // Disabled military feed MUST read OFF ('—', .off), never amber '?'.
  const mil = $('[data-context-cohort="military"]');
  assert.equal(mil.querySelector('strong').textContent, '—');
  assert.equal(mil.classList.contains('off'), true);
  assert.equal(mil.classList.contains('unknown'), false);

  // Healthy empty Contacts cohort at 250 km must NOT mask the 2 direct flights at 500 km.
  const flt = $('[data-context-cohort="flights"]');
  assert.equal(flt.querySelector('strong').textContent, '2');
  assert.equal(flt.classList.contains('unknown'), false);
});

test('a single stepNearby press advances the 2-miss counter only once (#3)', async (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'b1',
        callsign: 'UAL1',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
      {
        icao24: 'c1',
        callsign: 'DAL1',
        distance: 20_000,
        position: fromDegrees(-97, 30.2, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => {
    current = { ...INFO, icao24: id, callsign: id.toUpperCase() };
    return true;
  };

  // Initial build: [abc123, b1, c1].
  updateContext.call(owner, current, 0, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 3);

  // c1 temporarily disappears from feed on the next 1 Hz tick when we press Next to ride b1.
  owner.nearbyFlights = owner.nearbyFlights.filter((f) => f.icao24 !== 'c1');
  const ok = stepNearby.call(owner, 1, { origin: 'user', nowMs: 2100 });
  assert.equal(ok, true);
  const c1 = owner.nearbyRing.members.find((m) => m.id === 'c1');
  assert.ok(c1, '1-miss member must survive a single Next press');
  assert.equal(c1.misses, 1);
});

test('a failed ride stays out of the ring across the post-step render so the next press can widen (#4)', async (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'bad1',
        callsign: 'BAD1',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
      {
        icao24: 'far1',
        callsign: 'FAR1',
        distance: 400_000,
        position: fromDegrees(-94, 30, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => {
    if (id === 'bad1') return false;
    current = { ...INFO, icao24: id, callsign: 'FAR1' };
    return true;
  };

  // Initial build at 250 km: [abc123, bad1].
  updateContext.call(owner, current, 0, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // First Next fails on bad1 -> drops bad1; ring is now empty (1/1).
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 2100 }),
    false,
  );
  assert.equal(owner.nearbyRing.members.length, 1);

  // Even after a 1 Hz refresh, bad1 stays suppressed (not immediately re-added).
  updateContext.call(owner, current, 0, { nowMs: 3200 });
  assert.equal(owner.nearbyRing.members.length, 1);

  // Second Next widens from 250 km -> 500 km and rides far1!
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 4300 }),
    true,
  );
  assert.equal(owner.nearbyRadiusIndex.aircraft, 2);
  assert.equal(current.icao24, 'far1');
});

test('refresh resolves anchor A directly by id even if A flew outside the previous window (#5)', (t) => {
  const movedAnchorPos = fromDegrees(-90, 35, 10_000);
  const queriedCenters = [];
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'b1',
        callsign: 'UAL1',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
  });
  owner.services.flightsLayer.getNearby = (center) => {
    queriedCenters.push(center);
    return owner.nearbyFlights;
  };
  owner.services.flightsLayer.findByQuery = (q) =>
    q === 'abc123'
      ? {
          icao24: 'abc123',
          callsign: 'SWA868',
          position: movedAnchorPos,
          latitude: 35,
          longitude: -90,
        }
      : null;

  // Build on abc123, then ride b1.
  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 1000 });
  owner.nearbyRing = { ...owner.nearbyRing, cursor: 1 };
  // Simulate abc123 missing from old nearby list while riding b1.
  owner.nearbyFlights = [
    {
      icao24: 'b1',
      callsign: 'UAL1',
      distance: 10_000,
      position: fromDegrees(-97, 30.1, 10_000),
    },
  ];
  queriedCenters.length = 0;

  syncNearbyRing.call(
    owner,
    'aircraft',
    {
      ...INFO,
      icao24: 'b1',
      callsign: 'UAL1',
      latitude: 30.1,
      longitude: -97,
    },
    { nowMs: 2100 },
  );

  assert.equal(queriedCenters.length, 1);
  assert.deepEqual(queriedCenters[0], movedAnchorPos);
});

test('satellite refresh preserves in-range ring members pushed past the nearest-N cap (#6)', (t) => {
  const anchorPos = fromDegrees(-97, 30, 420_000);
  const keptSatPos = fromDegrees(-97, 35, 420_000); // ~555 km away, well within 2,500 km
  const { owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 600_000,
        latitude: 35,
        longitude: -97,
        position: keptSatPos,
      },
    ],
  });
  owner.subjectKind = 'satellite';
  owner.services.satellitesLayer.getCockpitPosition = () => anchorPos;
  owner.services.satellitesLayer.findByQuery = (q) =>
    String(q) === '48274'
      ? {
          noradId: 48274,
          name: 'CSS',
          position: keptSatPos,
          latitude: 35,
          longitude: -97,
        }
      : null;

  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
  };
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // Now closer satellites flood getNearestPositions so 48274 is not returned by it.
  owner.nearbySatellites = [
    {
      id: 99001,
      label: 'CLOSE1',
      distanceM: 200_000,
      latitude: 31,
      longitude: -97,
      position: fromDegrees(-97, 31, 420_000),
    },
  ];
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 2100 });
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 3200 });
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 4300 });

  const member = owner.nearbyRing.members.find((m) => m.id === '48274');
  assert.ok(
    member,
    'in-range satellite member must be preserved via findByQuery',
  );
  assert.equal(member.misses, 0);
});

test('CONTACT LOST from a different Contacts subject never freezes the ridden aircraft (#7)', async (t) => {
  const { $, text, owner } = fixture(t, {
    snapshot: snapshot({
      subject: { layerId: 'flights', id: 'other999', label: 'OTHER999' },
      subjectPresent: false,
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          count: 1,
          relationship: 'NEARBY',
          nearest: [],
        },
      ],
    }),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'n1',
        callsign: 'N1',
        distance: 5_000,
        position: fromDegrees(-97, 30.05, 10_000),
      },
    ],
  });
  updateContext.call(owner, INFO, 0);
  await nextTick();

  assert.notEqual($('#cockpit-context').dataset.state, 'lost');
  assert.equal(text('#cockpit-context-subject'), 'SWA868');
  assert.equal(text('#cockpit-context-nearest-label'), 'N1');
});

test('bridge tiles apply Contacts feed health so unavailable enabled feeds show amber ? (#8)', async (t) => {
  const { $, text, owner } = fixture(t, {
    snapshot: snapshot({
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          sourceStatus: 'stale',
          count: null,
          relationship: 'UNKNOWN',
          nearest: [],
        },
      ],
    }),
    nearbyVessels: [
      {
        id: 'v1',
        name: 'AURORA',
        distanceM: 0,
        position: fromDegrees(10, 54, 0),
      },
      {
        id: 'v2',
        name: 'BOREALIS',
        distanceM: 2000,
        position: fromDegrees(10.02, 54, 0),
      },
    ],
  });
  owner.subjectKind = 'vessel';
  owner.radarRangeNm = 3;
  owner.services.isLayerEnabled = () => true;
  updateContext.call(
    owner,
    {
      kind: 'vessel',
      layerId: 'ais-live-vessels',
      id: 'v1',
      name: 'AURORA',
      latitude: 54,
      longitude: 10,
      track: 0,
      stale: false,
    },
    0,
  );
  await nextTick();

  const flt = $('[data-context-cohort="flights"]');
  assert.equal(flt.querySelector('strong').textContent, '?');
  assert.equal(flt.classList.contains('unknown'), true);
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    '1 INPUT UNKNOWN · NOT AN ALL-CLEAR',
  );
});

test('direct cohort query failure at 500 km never substitutes a 250 km Contacts count (#9)', async (t) => {
  const { $, owner } = fixture(t, {
    snapshot: snapshot({
      radiusM: 250_000,
      cohorts: [
        {
          id: 'military',
          label: 'Military',
          source: 'Plane Finder',
          count: 7,
          relationship: 'NEARBY',
          nearest: [],
        },
      ],
    }),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
    ],
  });
  owner.nearbyRadiusIndex.aircraft = 2; // 500 km != snapshot's 250 km
  owner.services.militaryFlightsLayer.getNearby = () => {
    throw new Error('layer query failed');
  };
  updateContext.call(owner, INFO, 0);
  await nextTick();

  const mil = $('[data-context-cohort="military"]');
  assert.equal(mil.querySelector('strong').textContent, '?');
  assert.equal(mil.classList.contains('unknown'), true);
});

test('incompatible voice filters are rejected immediately on a vessel bridge and in orbit (#10)', (t) => {
  const { owner } = fixture(t, {
    nearbyVessels: [
      {
        id: 'v1',
        name: 'AURORA',
        distanceM: 0,
        position: fromDegrees(10, 54, 0),
      },
      {
        id: 'v2',
        name: 'BOREALIS',
        distanceM: 1000,
        position: fromDegrees(10.01, 54, 0),
      },
    ],
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 1_000_000,
        latitude: 31,
        longitude: -97,
        position: fromDegrees(-97, 31, 400_000),
      },
    ],
  });
  let selected = 0;
  owner.services.aisLiveVesselsLayer.selectById = () => {
    selected += 1;
    return true;
  };
  owner.rideOrbitalSatellite = () => {
    selected += 1;
    return true;
  };
  owner.subjectKind = 'vessel';
  owner.subjectId = 'v1';
  owner.readVesselInfo = () => ({
    kind: 'vessel',
    id: 'v1',
    name: 'AURORA',
    latitude: 54,
    longitude: 10,
  });
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'voice', aircraftClass: 'helicopter' }),
    false,
  );
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'voice', targetLayer: 'flights' }),
    false,
  );

  owner.subjectKind = 'satellite';
  owner.subjectId = 25544;
  owner.readSatelliteInfo = () => ({
    kind: 'satellite',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
  });
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'voice', aircraftClass: 'fighter' }),
    false,
  );
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'voice', targetLayer: 'military' }),
    false,
  );
  assert.equal(selected, 0);
});

test('clicking the currently ridden flight is a camera-safe no-op that never calls trackById or focusTarget (#11)', (t) => {
  const { owner } = fixture(t);
  let trackCalls = 0;
  let focusCalls = 0;
  owner.readAircraftInfo = () => INFO;
  owner.services.flightsLayer.trackById = () => {
    trackCalls += 1;
    return true;
  };
  owner.services.militaryAwarenessLayer.focusTarget = () => {
    focusCalls += 1;
    return true;
  };

  assert.equal(
    rideNearby.call(owner, 'flights', 'abc123', { origin: 'user' }),
    true,
  );
  assert.equal(trackCalls, 0);
  assert.equal(focusCalls, 0);
});

test('tile counts hitting the 2,000-row query cap render as lower bounds with + (#14)', async (t) => {
  const dense = [
    {
      icao24: 'abc123',
      callsign: 'SWA868',
      distance: 0,
      position: fromDegrees(-97, 30, 10_000),
    },
  ];
  for (let i = 1; i < NEARBY_TILE_QUERY_CAP; i += 1) {
    dense.push({
      icao24: `f${i}`,
      callsign: `FLT${i}`,
      distance: 1000 + i,
      position: fromDegrees(-97, 30.01, 10_000),
    });
  }
  const { $, owner } = fixture(t, { nearbyFlights: dense });
  updateContext.call(owner, INFO, 0);
  await nextTick();

  assert.equal(
    $('[data-context-cohort="flights"] strong').textContent,
    '1,999+',
  );
});

// ── Regression tests for Astra 6.2 Round 2 review findings ───────────────────

test('updateContext enforces the 1-second ring refresh cadence so sub-second ticks never advance misses (R2-#1)', (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'b1',
        callsign: 'UAL1',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
  });

  // Initial build at t = 1000 ms.
  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // b1 drops out of the feed; rapid 250 ms ticks within the same second must NOT count misses.
  owner.nearbyFlights = [owner.nearbyFlights[0]];
  updateContext.call(owner, INFO, 0, { nowMs: 1250 });
  updateContext.call(owner, INFO, 0, { nowMs: 1500 });
  updateContext.call(owner, INFO, 0, { nowMs: 1750 });
  updateContext.call(owner, INFO, 0, { nowMs: 1999 });
  assert.equal(owner.nearbyRing.members.find((m) => m.id === 'b1')?.misses, 0);

  // First refresh at >= 1000 ms advances misses to 1 (member survives).
  updateContext.call(owner, INFO, 0, { nowMs: 2000 });
  assert.equal(owner.nearbyRing.members.find((m) => m.id === 'b1')?.misses, 1);

  // Mid-second tick still must not evict it.
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  assert.equal(owner.nearbyRing.members.find((m) => m.id === 'b1')?.misses, 1);

  // Second 1-second refresh evicts b1.
  updateContext.call(owner, INFO, 0, { nowMs: 3000 });
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === 'b1'),
    undefined,
  );
});

test('rideNearby refuses to ride a retained ring member whose owning layer is disabled (R2-#2)', (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'mil1',
        callsign: 'RCH1',
        distance: 12_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
  });
  let trackCalls = 0;
  let focusCalls = 0;
  let militaryEnabled = true;
  owner.readAircraftInfo = () => INFO;
  owner.services.isLayerEnabled = (id) =>
    id === 'military' ? militaryEnabled : true;
  owner.services.militaryFlightsLayer.isEnabled = () => militaryEnabled;
  owner.services.militaryFlightsLayer.trackById = () => {
    trackCalls += 1;
    return true;
  };
  owner.services.militaryAwarenessLayer.focusTarget = () => {
    focusCalls += 1;
    return true;
  };

  // Build ring while military is enabled.
  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // Disable military; direct rideNearby must return false without calling trackById/focusTarget.
  militaryEnabled = false;
  assert.equal(
    rideNearby.call(owner, 'military', 'mil1', { origin: 'user' }),
    false,
  );
  assert.equal(trackCalls, 0);
  assert.equal(focusCalls, 0);

  // Also verify layer.isEnabled() === false blocks vessel bridge switch even without isLayerEnabled.
  owner.subjectKind = 'vessel';
  owner.subjectId = 'v1';
  owner.services.isLayerEnabled = undefined;
  let vesselSelectCalls = 0;
  owner.services.aisLiveVesselsLayer.isEnabled = () => false;
  owner.services.aisLiveVesselsLayer.selectById = () => {
    vesselSelectCalls += 1;
    return true;
  };
  assert.equal(
    rideNearby.call(owner, 'ais-live-vessels', 'v2', { origin: 'user' }),
    false,
  );
  assert.equal(vesselSelectCalls, 0);
});

test('failed-ride suppression prevents live anchor A from being reinserted on refresh while riding B (R2-#3)', (t) => {
  const anchorPos = fromDegrees(-97, 30, 10_000);
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: anchorPos,
      },
      {
        icao24: 'b1',
        callsign: 'UAL1',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
      {
        icao24: 'far1',
        callsign: 'FAR1',
        distance: 400_000,
        position: fromDegrees(-94, 30, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.findByQuery = (q) =>
    q === 'abc123'
      ? {
          icao24: 'abc123',
          callsign: 'SWA868',
          position: anchorPos,
          latitude: 30,
          longitude: -97,
        }
      : null;
  owner.services.flightsLayer.trackById = (id) => {
    if (id === 'abc123') return false;
    current = {
      ...INFO,
      icao24: id,
      callsign: id.toUpperCase(),
      latitude: id === 'b1' ? 30.1 : 30,
      longitude: id === 'b1' ? -97 : -94,
    };
    return true;
  };

  // Build on abc123, step Next to ride b1.
  updateContext.call(owner, current, 0, { nowMs: 1000 });
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 2100 }),
    true,
  );
  assert.equal(current.icao24, 'b1');

  // Next attempts to return to anchor abc123 -> trackById returns false -> abc123 dropped & suppressed.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 3200 }),
    false,
  );
  assert.deepEqual(
    owner.nearbyRing.members.map((m) => m.id),
    ['b1'],
  );

  // On the next 1 Hz refresh, resolveLiveAnchor must NOT reinsert suppressed abc123.
  updateContext.call(owner, current, 0, { nowMs: 4500 });
  assert.deepEqual(
    owner.nearbyRing.members.map((m) => m.id),
    ['b1'],
  );

  // Next press now widens from 250 km -> 500 km and rides far1.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 5600 }),
    true,
  );
  assert.equal(owner.nearbyRadiusIndex.aircraft, 2);
  assert.equal(current.icao24, 'far1');
});

test('satellite direct lookup respects class visibility and showPoints filters (R2-#4)', (t) => {
  const anchorPos = fromDegrees(-97, 30, 420_000);
  const navSatPos = fromDegrees(-97, 35, 420_000);
  const satParams = {
    showPoints: true,
    classes: { navigation: true, stations: true },
  };
  const { owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'GPS-1',
        satelliteClass: 'navigation',
        distanceM: 600_000,
        latitude: 35,
        longitude: -97,
        position: navSatPos,
      },
    ],
  });
  owner.subjectKind = 'satellite';
  owner.services.satellitesLayer.getCockpitPosition = () => anchorPos;
  owner.services.satellitesLayer.getParams = () => satParams;
  owner.services.satellitesLayer.findByQuery = (q) =>
    String(q) === '48274'
      ? {
          noradId: 48274,
          name: 'GPS-1',
          position: navSatPos,
          latitude: 35,
          longitude: -97,
        }
      : null;

  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
  };
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // User turns off navigation satellites: excluded from getNearestPositions and must NOT be rescued by findByQuery.
  satParams.classes.navigation = false;
  owner.nearbySatellites = [];
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 2100 });
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === '48274')?.misses,
    1,
  );
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 3200 });
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === '48274'),
    undefined,
  );
});

test('capped aircraft and vessel queries re-measure omitted in-range ring members via direct lookup (R2-#5)', (t) => {
  // Aircraft cap (128): kept1 is omitted when 128 closer flights fill the query cap.
  const keptFlightPos = fromDegrees(-97, 30.5, 10_000);
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'kept1',
        callsign: 'KEPT1',
        distance: 55_000,
        position: keptFlightPos,
      },
    ],
  });
  owner.services.flightsLayer.findByQuery = (q) =>
    q === 'kept1'
      ? {
          icao24: 'kept1',
          callsign: 'KEPT1',
          position: keptFlightPos,
          latitude: 30.5,
          longitude: -97,
        }
      : null;

  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  const crowdedFlights = [];
  for (let i = 0; i < 128; i += 1) {
    crowdedFlights.push({
      icao24: `near${i}`,
      callsign: `NEAR${i}`,
      distance: 1000 + i * 10,
      position: fromDegrees(-97, 30.01, 10_000),
    });
  }
  owner.nearbyFlights = crowdedFlights;
  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 2100 });
  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 3200 });
  syncNearbyRing.call(owner, 'aircraft', INFO, { nowMs: 4300 });
  const keptFlight = owner.nearbyRing.members.find((m) => m.id === 'kept1');
  assert.ok(
    keptFlight,
    'in-range aircraft pushed past query cap must be preserved',
  );
  assert.equal(keptFlight.misses, 0);

  // Vessel cap (68): vKept is omitted when 68 closer ships fill the query cap.
  const vAnchorPos = fromDegrees(10, 54, 0);
  const vKeptPos = fromDegrees(10.02, 54, 0); // ~1.3 km (< 3 NM)
  owner.subjectKind = 'vessel';
  owner.radarRangeNm = 3;
  owner.nearbyRing = null;
  owner.nearbyVessels = [
    { id: 'v1', name: 'AURORA', distanceM: 0, position: vAnchorPos },
    { id: 'vKept', name: 'VKEPT', distanceM: 1300, position: vKeptPos },
  ];
  owner.services.aisLiveVesselsLayer.findByQuery = (q) =>
    q === 'vKept'
      ? {
          id: 'vKept',
          name: 'VKEPT',
          position: vKeptPos,
          latitude: 54,
          longitude: 10.02,
        }
      : null;

  const vesselInfo = {
    kind: 'vessel',
    layerId: 'ais-live-vessels',
    id: 'v1',
    name: 'AURORA',
    latitude: 54,
    longitude: 10,
    track: 0,
  };
  syncNearbyRing.call(owner, 'vessel', vesselInfo, { nowMs: 5000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  const crowdedVessels = [];
  for (let i = 0; i < 68; i += 1) {
    crowdedVessels.push({
      id: `vNear${i}`,
      name: `VNEAR${i}`,
      distanceM: 100 + i * 5,
      position: fromDegrees(10.002, 54, 0),
    });
  }
  owner.nearbyVessels = crowdedVessels;
  syncNearbyRing.call(owner, 'vessel', vesselInfo, { nowMs: 6100 });
  syncNearbyRing.call(owner, 'vessel', vesselInfo, { nowMs: 7200 });
  syncNearbyRing.call(owner, 'vessel', vesselInfo, { nowMs: 8300 });
  const keptVessel = owner.nearbyRing.members.find((m) => m.id === 'vKept');
  assert.ok(
    keptVessel,
    'in-range vessel pushed past query cap must be preserved',
  );
  assert.equal(keptVessel.misses, 0);
});

test('direct query failure rejects snapshots missing subject.position or with narrower cohort radius (R2-#6)', async (t) => {
  // Case A: snapshot lacks subject.position -> must NOT reuse military count 5.
  const { $, owner } = fixture(t, {
    snapshot: snapshot({
      subject: { layerId: 'flights', id: 'abc123', label: 'SWA868' }, // no position!
      radiusM: 250_000,
      cohorts: [
        {
          id: 'military',
          label: 'Military',
          source: 'Plane Finder',
          count: 5,
          relationship: 'NEARBY',
          nearest: [],
        },
      ],
    }),
  });
  owner.services.militaryFlightsLayer.getNearby = () => {
    throw new Error('mil query failed');
  };
  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal($('[data-context-cohort="military"] strong').textContent, '?');
  assert.equal(
    $('[data-context-cohort="military"]').classList.contains('unknown'),
    true,
  );

  // Case B: snapshot HAS valid subject.position and 250 km radius, but installations coverage is 100 km.
  owner.snapshot = snapshot({
    subject: {
      layerId: 'flights',
      id: 'abc123',
      label: 'SWA868',
      position: fromDegrees(-97, 30, 10_000),
    },
    radiusM: 250_000,
    cohorts: [
      {
        id: 'military-installations',
        label: 'Sites',
        source: 'OpenStreetMap',
        count: 4,
        relationship: 'NEARBY',
        nearest: [],
      },
    ],
  });
  owner.services.militaryInstallationsLayer.getStats = () => ({
    coverage: { kind: 'subject', radiusM: 100_000 },
  });
  owner.services.militaryInstallationsLayer.getNearby = () => {
    throw new Error('site query failed');
  };
  updateContext.call(owner, INFO, 0, { nowMs: 2100 });
  await nextTick();
  assert.equal(
    $('[data-context-cohort="military-installations"] strong').textContent,
    '?',
  );
  assert.equal(
    $('[data-context-cohort="military-installations"]').classList.contains(
      'unknown',
    ),
    true,
  );
});

test('orbital SITE tile displays amber ? when militaryInstallationsLayer.getNearby throws (R2-#7)', async (t) => {
  const satPos = fromDegrees(-97, 30, 420_000);
  const { $, text, owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 1_200_000,
        latitude: 34,
        longitude: -97,
        position: fromDegrees(-97, 34, 400_000),
      },
    ],
  });
  owner.subjectKind = 'satellite';
  owner.services.isLayerEnabled = () => true;
  owner.orbital = {
    focusFrame: {
      position: satPos,
      nadir: { x: -satPos.x, y: -satPos.y, z: -satPos.z },
    },
    listedSites: new Map([
      [
        's1',
        {
          site: { id: 's1', name: 'BASE 1', position: fromDegrees(-97, 30, 0) },
          seenMs: performance.now(),
        },
      ],
    ]),
  };
  owner.services.satellitesLayer.getCockpitPosition = () => satPos;
  owner.services.militaryInstallationsLayer.getNearby = () => {
    throw new Error('installations query failed');
  };

  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
    groundTrackDeg: 0,
  };
  updateContext.call(owner, iss, null, { nowMs: 1000 });
  await nextTick();

  const siteTile = $('[data-context-cohort="military-installations"]');
  assert.equal(siteTile.querySelector('strong').textContent, '?');
  assert.equal(siteTile.classList.contains('unknown'), true);
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    '1 INPUT UNKNOWN · NOT AN ALL-CLEAR',
  );
});

test('empty bridge ring keeps STALE FEED and unknown-input warnings visible instead of widening hint (R2-#8)', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyVessels: [
      {
        id: 'v1',
        name: 'AURORA',
        distanceM: 0,
        position: fromDegrees(10, 54, 0),
      },
    ],
  });
  owner.subjectKind = 'vessel';
  owner.radarRangeNm = 3;
  const vesselInfo = {
    kind: 'vessel',
    layerId: 'ais-live-vessels',
    id: 'v1',
    name: 'AURORA',
    latitude: 54,
    longitude: 10,
    track: 0,
    stale: true,
  };

  // Case A: empty ring + stale vessel feed -> STALE FEED stays visible, Next can still widen.
  updateContext.call(owner, vesselInfo, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal(text('#cockpit-context-position'), '1 / 1');
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(text('#cockpit-context-uncertainty'), 'STALE FEED');

  // Case B: empty ring + non-stale vessel + unavailable Contacts cohort -> unknown warning stays visible.
  owner.snapshot = snapshot({
    cohorts: [
      {
        id: 'flights',
        label: 'Flights',
        source: 'adsb.lol',
        count: null,
        relationship: 'UNKNOWN',
        nearest: [],
      },
    ],
  });
  updateContext.call(owner, { ...vesselInfo, stale: false }, 0, {
    nowMs: 2100,
  });
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    '1 INPUT UNKNOWN · NOT AN ALL-CLEAR',
  );

  // Case C: empty ring + all feeds healthy -> shows NEXT WIDENS TO 6 NM and data-state=empty.
  owner.snapshot = null;
  updateContext.call(owner, { ...vesselInfo, stale: false }, 0, {
    nowMs: 3200,
  });
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'empty');
  assert.equal(text('#cockpit-context-uncertainty'), 'NEXT WIDENS TO 6 NM');
});

test('direct lookup measuring an existing member beyond 1.1x radius evicts it immediately on that refresh (R2-#9)', (t) => {
  const anchorPos = fromDegrees(-97, 30, 420_000);
  const inRangePos = fromDegrees(-97, 35, 420_000); // ~555 km
  const outOfRangePos = fromDegrees(-97, 65, 420_000); // ~3,800 km > 2,750 km (1.1 * 2,500 km)
  let currentSatPos = inRangePos;
  const { owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 555_000,
        latitude: 35,
        longitude: -97,
        position: inRangePos,
      },
    ],
  });
  owner.subjectKind = 'satellite';
  owner.services.satellitesLayer.getCockpitPosition = () => anchorPos;
  owner.services.satellitesLayer.findByQuery = (q) =>
    String(q) === '48274'
      ? {
          noradId: 48274,
          name: 'CSS',
          position: currentSatPos,
          latitude: currentSatPos === inRangePos ? 35 : 65,
          longitude: -97,
        }
      : null;

  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
  };
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // Satellite moves past 1.1 * 2,500 km; single refresh must evict immediately (not keep at misses: 1).
  currentSatPos = outOfRangePos;
  owner.nearbySatellites = [];
  syncNearbyRing.call(owner, 'satellite', iss, { nowMs: 2100 });
  assert.equal(owner.nearbyRing.members.length, 1);
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === '48274'),
    undefined,
  );
});

test('satellite SAT tile applies + lower-bound marker only when all capped items fall inside radiusM (R2-#10)', async (t) => {
  const farSats = [];
  for (let i = 0; i < NEARBY_TILE_QUERY_CAP; i += 1) {
    farSats.push({
      id: 50000 + i,
      label: `FAR-${i}`,
      distanceM: 3_000_000 + i,
      latitude: 60,
      longitude: -97,
      position: fromDegrees(-97, 60, 420_000),
    });
  }
  const { $, owner } = fixture(t, { nearbySatellites: farSats });
  owner.subjectKind = 'satellite';
  owner.nearbyRadiusIndex.satellite = 0; // 1,000 km rung
  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
    groundTrackDeg: 0,
  };

  // All 2,000 returned items are outside 1,000 km -> exact '0', NEVER '0+'.
  updateContext.call(owner, iss, null, { nowMs: 1000 });
  await nextTick();
  assert.equal($('[data-context-cohort="satellites"] strong').textContent, '0');

  // All 2,000 returned items are inside 1,000 km -> lower-bound '2,000+'.
  owner.nearbySatellites = farSats.map((s) => ({ ...s, distanceM: 500_000 }));
  updateContext.call(owner, iss, null, { nowMs: 2100 });
  await nextTick();
  assert.equal(
    $('[data-context-cohort="satellites"] strong').textContent,
    '2,000+',
  );
});

test('Live Signals input-status names only tiles marked unknown and never a disabled feed (R2-#11)', async (t) => {
  const { owner } = fixture(t, {
    snapshot: snapshot({
      subject: { layerId: 'flights', id: 'abc123', label: 'SWA868' },
      radiusM: 250_000,
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          count: 3,
          relationship: 'NEARBY',
          nearest: [],
        },
        {
          id: 'military',
          label: 'Military',
          source: 'Plane Finder',
          count: null,
          relationship: 'UNKNOWN',
          nearest: [],
        },
      ],
    }),
  });
  const rows = withSignals(owner);
  // Military is disabled (OFF); enabled Flights throws on direct query -> only Flights tile is unknown.
  owner.services.isLayerEnabled = (id) => id !== 'military';
  owner.services.flightsLayer.getNearby = () => {
    throw new Error('flights query failed');
  };

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();

  const statusRow = rows().find((r) => r.title === '1 INPUT UNKNOWN');
  assert.ok(statusRow, 'input-status signal row must be published');
  assert.match(statusRow.detail, /adsb\.lol/);
  assert.doesNotMatch(statusRow.detail, /Plane Finder/);
});

test('hidden satellite anchor stays out of the ring even after eviction (R3-#1)', (t) => {
  const posA = fromDegrees(-97, 30, 420_000);
  const posB = fromDegrees(-96, 31, 420_000);
  let showStarlink = true;
  const { owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 60001,
        label: 'SAT-B',
        distanceM: 120_000,
        latitude: 31,
        longitude: -96,
        position: posB,
        satelliteClass: 'stations',
      },
    ],
  });
  owner.subjectKind = 'satellite';
  let currentPos = posA;
  owner.services.satellitesLayer.getCockpitPosition = () => currentPos;
  owner.services.satellitesLayer.getParams = () => ({
    showPoints: true,
    classes: { starlink: showStarlink, stations: true },
  });
  // Production findByQuery omits satelliteClass.
  owner.services.satellitesLayer.findByQuery = (q) =>
    String(q) === '55555'
      ? {
          noradId: 55555,
          name: 'STARLINK-A',
          position: posA,
          latitude: 30,
          longitude: -97,
        }
      : null;

  const satA = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 55555,
    name: 'STARLINK-A',
    satelliteClass: 'starlink',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
  };
  const satB = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 60001,
    name: 'SAT-B',
    satelliteClass: 'stations',
    latitude: 31,
    longitude: -96,
    altitudeM: 420_000,
  };

  syncNearbyRing.call(owner, 'satellite', satA, { nowMs: 1000 });
  assert.equal(owner.nearbyRing.members.length, 2);

  // Switch to B, hide A's class, and run 3 refreshes -> A evicts on 2nd and never returns on 3rd.
  currentPos = posB;
  showStarlink = false;
  owner.nearbySatellites = [];
  syncNearbyRing.call(owner, 'satellite', satB, { nowMs: 2100 });
  syncNearbyRing.call(owner, 'satellite', satB, { nowMs: 3200 });
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === '55555'),
    undefined,
  );
  syncNearbyRing.call(owner, 'satellite', satB, { nowMs: 4300 });
  assert.equal(
    owner.nearbyRing.members.find((m) => m.id === '55555'),
    undefined,
  );
});

test('satellite showPoints=false yields empty ring and 0 SAT tile count even when getNearestPositions returns rows (R3-#2)', async (t) => {
  const { $, owner } = fixture(t, {
    nearbySatellites: [
      {
        id: 48274,
        label: 'CSS',
        distanceM: 400_000,
        latitude: 31,
        longitude: -96,
        position: fromDegrees(-96, 31, 420_000),
      },
    ],
  });
  owner.subjectKind = 'satellite';
  owner.services.satellitesLayer.getParams = () => ({
    showPoints: false,
    classes: {},
  });
  const iss = {
    kind: 'satellite',
    layerId: 'satellites',
    noradId: 25544,
    name: 'ISS',
    latitude: 30,
    longitude: -97,
    altitudeM: 420_000,
    groundTrackDeg: 0,
  };
  updateContext.call(owner, iss, null, { nowMs: 1000 });
  await nextTick();
  assert.equal(owner.nearbyRing.members.length, 1);
  assert.equal($('[data-context-cohort="satellites"] strong').textContent, '0');
});

test('SITE snapshot fallback ignores current getStats coverage and throwing getStats, showing ? when snapshot lacks captured window (R3-#3)', async (t) => {
  const { $, owner } = fixture(t, {
    snapshot: snapshot({
      subject: {
        layerId: 'flights',
        id: 'abc123',
        label: 'SWA868',
        position: fromDegrees(-97, 30, 10_000),
      },
      radiusM: 250_000,
      cohorts: [
        {
          id: 'military-installations',
          label: 'Sites',
          source: 'OSM',
          count: 4,
          relationship: 'NEARBY',
          nearest: [],
        },
      ],
    }),
  });
  owner.services.militaryInstallationsLayer.getNearby = () => {
    throw new Error('site query failed');
  };
  owner.services.militaryInstallationsLayer.getStats = () => {
    throw new Error('stats failed');
  };

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal(
    $('[data-context-cohort="military-installations"] strong').textContent,
    '?',
  );
});

test('snapshot fallback preserves + lower-bound marker when cohort is truncated or incomplete (R3-#4)', async (t) => {
  const { $, owner } = fixture(t, {
    snapshot: snapshot({
      subject: {
        layerId: 'flights',
        id: 'abc123',
        label: 'SWA868',
        position: fromDegrees(-97, 30, 10_000),
      },
      radiusM: 250_000,
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          count: 20_000,
          truncated: true,
          complete: false,
          relationship: 'NEARBY',
          nearest: [],
        },
      ],
    }),
  });
  owner.services.flightsLayer.getNearby = () => {
    throw new Error('flights query failed');
  };

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal(
    $('[data-context-cohort="flights"] strong').textContent,
    '20,000+',
  );
});

// ── Cockpit UX & Aesthetic Upgrades (HAL-1208+) ──────────────────────────────

test('NEXT IN RANGE is a clickable button with ] keycap and renders a 2nd/3rd quick-hop roster when ring has >2 members', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 18_000,
        position: fromDegrees(-97, 30.16, 10_000),
      },
      {
        icao24: 'f2',
        callsign: 'DAL202',
        distance: 41_000,
        position: fromDegrees(-96.6, 30.2, 10_000),
      },
      {
        icao24: 'f3',
        callsign: 'AAL303',
        distance: 72_000,
        position: fromDegrees(-97.5, 30.4, 10_000),
      },
      {
        icao24: 'f4',
        callsign: 'JBU404',
        distance: 95_000,
        position: fromDegrees(-98, 30, 10_000),
      },
    ],
  });
  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();

  const nearestBtn = $('#cockpit-context-nearest-btn');
  assert.equal(nearestBtn.tagName, 'BUTTON');
  assert.equal(nearestBtn.disabled, false);
  assert.equal(
    nearestBtn.querySelector('.cockpit-context-keycap')?.textContent,
    ']',
  );
  assert.equal(text('#cockpit-context-nearest-label'), 'UAL101');

  const rows = [...document.querySelectorAll('.cockpit-context-roster-row')];
  assert.equal(rows.length, 2, 'shows 2nd and 3rd up-next contacts only');
  assert.deepEqual(
    rows.map((row) => [
      row.dataset.nearbyHopLayer,
      row.dataset.nearbyHopId,
      row.querySelector('.cockpit-context-roster-label').textContent.trim(),
    ]),
    [
      ['flights', 'f2', 'DAL202'],
      ['flights', 'f3', 'AAL303'],
    ],
  );
  assert.ok(
    rows[0].querySelector('.cockpit-context-roster-bearing').textContent.trim()
      .length > 0,
  );
  assert.match(
    rows[0]
      .querySelector('.cockpit-context-roster-distance')
      .textContent.trim(),
    /KM$/i,
  );

  // Clicking a roster row maps directly to rideNearby(layerId, id).
  const tracked = [];
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => {
    tracked.push(id);
    current = { ...INFO, icao24: id, callsign: id === 'f2' ? 'DAL202' : id };
    return true;
  };
  const hopped = rideNearby.call(
    owner,
    rows[0].dataset.nearbyHopLayer,
    rows[0].dataset.nearbyHopId,
    { origin: 'user' },
  );
  assert.equal(hopped, true);
  assert.deepEqual(tracked, ['f2']);
  assert.equal(owner.nearbyRing.cursor, 2);

  // With only 2 ring members, no extra roster is rendered.
  owner.nearbyRing = null;
  owner.nearbyFlights = owner.nearbyFlights.slice(0, 2);
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  await nextTick();
  assert.equal(
    document.querySelectorAll('.cockpit-context-roster-row').length,
    0,
  );
});

test('FLT and MIL cohort tiles toggle aircraft step filtering while AIS, SITE and disabled tiles stay non-filterable', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 12_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH10',
        distance: 25_000,
        position: fromDegrees(-96.8, 30.1, 10_000),
      },
      {
        icao24: 'm2',
        callsign: 'REACH22',
        distance: 50_000,
        position: fromDegrees(-96.5, 30.2, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  const tracked = [];
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.flightsLayer.trackById = (id) => {
    tracked.push(['flights', id]);
    current = { ...INFO, layerId: 'flights', icao24: id, callsign: id };
    return true;
  };
  owner.services.militaryFlightsLayer.trackById = (id) => {
    tracked.push(['military', id]);
    current = { ...INFO, layerId: 'military', icao24: id, callsign: id };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  await nextTick();

  const flt = $('[data-context-cohort="flights"]');
  const mil = $('[data-context-cohort="military"]');
  const ais = $('[data-context-cohort="ais-live-vessels"]');
  const site = $('[data-context-cohort="military-installations"]');

  assert.equal(flt.getAttribute('role'), 'button');
  assert.equal(flt.getAttribute('aria-pressed'), 'false');
  assert.equal(mil.getAttribute('role'), 'button');
  assert.equal(mil.getAttribute('aria-pressed'), 'false');
  assert.equal(ais.getAttribute('role'), 'listitem');
  assert.equal(ais.hasAttribute('aria-pressed'), false);
  assert.equal(site.getAttribute('role'), 'listitem');
  assert.equal(site.hasAttribute('aria-pressed'), false);
  assert.equal(text('#cockpit-context-nearest-label'), 'UAL101');

  // Toggle MIL filter on: Next-in-Range & roster filter to military only.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  assert.equal(mil.getAttribute('aria-pressed'), 'true');
  assert.equal(mil.classList.contains('is-filtered'), true);
  assert.equal(text('#cockpit-context-nearest-label'), 'RCH10');
  assert.deepEqual(
    [...document.querySelectorAll('.cockpit-context-roster-label')].map((el) =>
      el.textContent.trim(),
    ),
    ['REACH22'],
  );

  // Stepping Next honors the active MIL cohort filter without passing targetLayer explicitly.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 1100 }),
    true,
  );
  assert.deepEqual(tracked, [['military', 'm1']]);

  // Cross-domain tiles cannot be toggled.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'ais-live-vessels'), false);
  assert.equal(
    toggleNearbyLayerFilter.call(owner, 'military-installations'),
    false,
  );

  // Clicking MIL again clears the filter back to all aircraft.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  assert.equal(mil.getAttribute('aria-pressed'), 'false');
  assert.equal(owner.nearbyLayerFilter, null);

  // A disabled military layer tile becomes non-filterable.
  owner.services.isLayerEnabled = (id) => id === 'flights';
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  await nextTick();
  assert.equal(mil.classList.contains('off'), true);
  assert.equal(mil.getAttribute('role'), 'listitem');
  assert.equal(mil.hasAttribute('aria-pressed'), false);
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), false);
});

test('CockpitSubjectCard renders rich metadata for aircraft and vessels, hides for minimal aircraft, and supports collapse', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitSubjectCard).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const $ = (sel) => host.querySelector(sel);

  // Minimal aircraft with no rich metadata renders no card.
  store.publishSubject({
    kind: 'aircraft',
    layerId: 'flights',
    callsign: 'N12345',
    operator: null,
    typeName: null,
    typeCode: null,
    registration: null,
    icao24: 'a1b2c3',
    squawk: null,
    origin: null,
    destination: null,
    verticalRateMps: null,
  });
  await nextTick();
  assert.equal($('#cockpit-subject-card'), null);

  // Rich commercial aircraft renders kicker, callsign, operator, ident, route & V/S (no speed/heading/alt).
  store.publishSubject({
    kind: 'aircraft',
    layerId: 'flights',
    callsign: 'DAL412',
    operator: 'Delta Air Lines',
    typeCode: 'B738',
    typeName: 'Boeing 737-800',
    registration: 'N3754A',
    icao24: 'a44912',
    squawk: '2415',
    origin: 'ATL',
    destination: 'LAX',
    verticalRateMps: 5.08, // ~+1,000 FPM
  });
  store.publishPresence({ subjectCardCollapsed: false });
  await nextTick();

  const card = $('#cockpit-subject-card');
  assert.ok(card);
  assert.equal(card.dataset.subjectKind, 'aircraft');
  assert.equal(card.dataset.collapsed, 'false');
  assert.equal(
    $('.cockpit-orbital-kicker').textContent.trim(),
    'AIRCRAFT · B738',
  );
  assert.equal($('.cockpit-orbital-name').textContent.trim(), 'DAL412');
  assert.equal(
    $('.cockpit-orbital-operator').textContent.trim(),
    'Delta Air Lines',
  );
  assert.equal(
    $('.cockpit-orbital-class').textContent.trim(),
    'Boeing 737-800',
  );
  assert.deepEqual(
    [...host.querySelectorAll('.cockpit-orbital-ident-part')].map(
      (el) => el.textContent,
    ),
    ['N3754A', 'A44912', 'SQK 2415'],
  );
  assert.equal($('.cockpit-subject-route').textContent.trim(), 'ATL → LAX');
  assert.equal($('.cockpit-subject-vspeed').textContent.trim(), '+1,000 FPM');

  // Commercial aircraft without ICAO type falls back to AIRCRAFT (never duplicating top-left FIRST PERSON).
  store.publishSubject({
    kind: 'aircraft',
    layerId: 'flights',
    callsign: 'UAL505',
    operator: 'United Airlines',
    icao24: 'a64f01',
  });
  await nextTick();
  assert.equal($('.cockpit-orbital-kicker').textContent.trim(), 'AIRCRAFT');

  // Military aircraft without ICAO type falls back to MILITARY.
  store.publishSubject({
    kind: 'aircraft',
    layerId: 'military',
    callsign: 'RCH41',
    icao24: 'ae1234',
    squawk: '4412',
  });
  await nextTick();
  assert.equal($('.cockpit-orbital-kicker').textContent.trim(), 'MILITARY');

  // Collapse toggle reflects presence.subjectCardCollapsed on aircraft.
  store.publishPresence({ subjectCardCollapsed: true });
  await nextTick();
  assert.equal($('#cockpit-subject-card').dataset.collapsed, 'true');
  assert.equal(
    $('#cockpit-subject-toggle').getAttribute('aria-expanded'),
    'false',
  );

  // Rich vessel renders vessel kicker, badge, ident, destination, nav status & length.
  store.publishPresence({ subjectCardCollapsed: false });
  store.publishSubject({
    kind: 'vessel',
    id: '211000000',
    name: 'NORDIC STAR',
    typeLabel: 'Cargo',
    mmsi: '211000000',
    callsign: 'DBNS',
    destination: 'KIEL',
    navStatus: 'Under way',
    lengthM: 182,
    owner: { countryCode: null, label: 'DE' },
  });
  await nextTick();

  assert.equal($('#cockpit-subject-card').dataset.subjectKind, 'vessel');
  assert.equal(
    $('.cockpit-orbital-kicker').textContent.trim(),
    'VESSEL · Cargo',
  );
  assert.equal($('.cockpit-orbital-owner-badge').textContent.trim(), 'DE');
  assert.equal($('.cockpit-orbital-name').textContent.trim(), 'NORDIC STAR');
  assert.deepEqual(
    [...host.querySelectorAll('.cockpit-orbital-ident-part')].map(
      (el) => el.textContent,
    ),
    ['MMSI 211000000', 'DBNS'],
  );
  assert.equal($('.cockpit-subject-destination').textContent.trim(), 'KIEL');
  assert.equal(
    $('.cockpit-subject-nav-status').textContent.trim(),
    'Under way',
  );
  assert.equal($('.cockpit-subject-length').textContent.trim(), '182 M');
});

test('phone quick-hop strip (#cockpit-mobile-hop) shows only when ring has neighbors and displays next label and distance', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitView).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const $ = (sel) => host.querySelector(sel);

  store.publishPresence({
    active: true,
    context: true,
    subjectKind: 'aircraft',
  });
  store.publishContext({
    ...createContextState(),
    ringCount: 1,
    canPrevious: false,
    canNext: false,
    nearest: { label: 'NONE IN 250 KM', ariaLabel: null },
    distance: { text: '—', ariaLabel: 'Unavailable' },
  });
  await nextTick();
  assert.equal($('#cockpit-mobile-hop').hidden, true);

  store.publishContext({
    ...createContextState(),
    ringCount: 3,
    canPrevious: true,
    canNext: true,
    nearest: { label: 'UAL101', ariaLabel: 'UAL101' },
    distance: { text: '41 KM', ariaLabel: '41 KM' },
  });
  await nextTick();
  const hop = $('#cockpit-mobile-hop');
  assert.equal(hop.hidden, false);
  assert.equal($('#cockpit-mobile-hop-prev').disabled, false);
  assert.equal($('#cockpit-mobile-hop-next').disabled, false);
  assert.equal($('.cockpit-mobile-hop-name').textContent.trim(), 'UAL101');
  assert.equal($('.cockpit-mobile-hop-dist').textContent.trim(), '41 KM');
});

// ── Astra 6.2 Review Regression Tests (HAL-1208+) ───────────────────────────

test('toggling MIL during CONTACT LOST updates tile aria-pressed and NEXT IN RANGE from the retained ring (#1)', async (t) => {
  const { $, text, owner } = fixture(t, {
    snapshot: snapshot({
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          source: 'adsb.lol',
          count: 1,
          relationship: 'OBSERVED',
          nearest: [],
        },
        {
          id: 'military',
          label: 'Military',
          source: 'Plane Finder',
          count: 1,
          relationship: 'OBSERVED',
          nearest: [],
        },
      ],
    }),
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'b1',
        callsign: 'FLT_B',
        distance: 12_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'MIL_M',
        distance: 25_000,
        position: fromDegrees(-96.8, 30.1, 10_000),
      },
    ],
  });
  owner.readAircraftInfo = () => INFO;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal(text('#cockpit-context-nearest-label'), 'FLT_B');

  // Mark ridden contact lost.
  owner.snapshot = snapshot({
    subjectPresent: false,
    cohorts: [
      {
        id: 'flights',
        label: 'Flights',
        source: 'adsb.lol',
        count: 1,
        relationship: 'OBSERVED',
        nearest: [],
      },
      {
        id: 'military',
        label: 'Military',
        source: 'Plane Finder',
        count: 1,
        relationship: 'OBSERVED',
        nearest: [],
      },
    ],
  });
  updateContext.call(owner, INFO, 0, { nowMs: 1500 });
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'lost');
  assert.equal(text('#cockpit-context-nearest-label'), 'FLT_B');

  // Toggle MIL while CONTACT LOST: tile and Next button must reflect MIL_M immediately.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  const milTile = $('[data-context-cohort="military"]');
  assert.equal($('#cockpit-context').dataset.state, 'lost');
  assert.equal(milTile.getAttribute('aria-pressed'), 'true');
  assert.equal(milTile.classList.contains('is-filtered'), true);
  assert.equal(text('#cockpit-context-nearest-label'), 'MIL_M');
  assert.equal($('#cockpit-context-nearest-btn').disabled, false);

  // Ordinary HUD refresh while MIL is selected during CONTACT LOST keeps MIL_M.
  updateContext.call(owner, INFO, 0, { nowMs: 2600 });
  await nextTick();
  assert.equal(milTile.getAttribute('aria-pressed'), 'true');
  assert.equal(text('#cockpit-context-nearest-label'), 'MIL_M');

  // Toggling MIL off restores FLT_B immediately AND stays FLT_B on subsequent HUD ticks.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  assert.equal(milTile.getAttribute('aria-pressed'), 'false');
  assert.equal(text('#cockpit-context-nearest-label'), 'FLT_B');

  updateContext.call(owner, INFO, 0, { nowMs: 3800 });
  await nextTick();
  assert.equal(milTile.getAttribute('aria-pressed'), 'false');
  assert.equal(text('#cockpit-context-nearest-label'), 'FLT_B');
});

test('filtering MIL with 25 closer flights + 1 military contact surfaces that military contact instead of NONE IN 250 KM (#2)', async (t) => {
  const flights = [
    {
      icao24: 'abc123',
      callsign: 'SWA868',
      distance: 0,
      position: fromDegrees(-97, 30, 10_000),
    },
  ];
  for (let i = 1; i <= 25; i += 1) {
    flights.push({
      icao24: `f${i}`,
      callsign: `UAL${i}`,
      distance: i * 5_000,
      position: fromDegrees(-97, 30 + i * 0.04, 10_000),
    });
  }
  const { $, text, owner } = fixture(t, {
    nearbyFlights: flights,
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH99',
        distance: 180_000,
        position: fromDegrees(-95.2, 30, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  const tracked = [];
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.militaryFlightsLayer.trackById = (id) => {
    tracked.push(id);
    current = { ...INFO, layerId: 'military', icao24: id, callsign: 'RCH99' };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal($('[data-context-cohort="military"] strong').textContent, '1');
  assert.equal(owner.nearbyRing.members.length, 25);
  assert.equal(
    owner.nearbyRing.members.some((m) => m.id === 'm1'),
    false,
  );

  // Clicking MIL rebuilds the ring with layerFilter='military' BEFORE the 24-cap.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  assert.equal(text('#cockpit-context-nearest-label'), 'RCH99');
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 1200 }),
    true,
  );
  assert.deepEqual(tracked, ['m1']);
});

test('filtered one-member ring that can widen keeps Next enabled matching ] (#3)', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'far1',
        callsign: 'DAL300',
        distance: 300_000,
        position: fromDegrees(-94, 30, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH10',
        distance: 20_000,
        position: fromDegrees(-97, 30.2, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  const tracked = [];
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.flightsLayer.trackById = (id) => {
    tracked.push(id);
    current = { ...INFO, icao24: id, callsign: 'DAL300' };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  await nextTick();
  // Select FLT: no civilian neighbor inside 250 km, first civilian neighbor is at 300 km.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'flights'), true);
  await nextTick();

  assert.match(text('#cockpit-context-uncertainty'), /^NEXT WIDENS TO 500/i);
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal($('#cockpit-context-nearest-btn').disabled, false);

  // Stepping Next widens from 250 km -> 500 km and rides DAL300.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 1200 }),
    true,
  );
  assert.equal(owner.nearbyRadiusIndex.aircraft, 2);
  assert.deepEqual(tracked, ['far1']);
});

test('failed direct roster hop records 15s suppression and excludes the broken contact across refreshes (#4)', async (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 15_000,
        position: fromDegrees(-97, 30.15, 10_000),
      },
      {
        icao24: 'bad2',
        callsign: 'BROKEN2',
        distance: 30_000,
        position: fromDegrees(-97, 30.3, 10_000),
      },
      {
        icao24: 'f3',
        callsign: 'AAL303',
        distance: 45_000,
        position: fromDegrees(-97, 30.45, 10_000),
      },
    ],
  });
  owner.readAircraftInfo = () => INFO;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => id !== 'bad2';

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();
  assert.equal(
    [...document.querySelectorAll('.cockpit-context-roster-row')].some(
      (btn) => btn.dataset.nearbyHopId === 'bad2',
    ),
    true,
  );

  // Direct roster hop to bad2 fails: bad2 is dropped immediately and suppressed.
  assert.equal(
    rideNearby.call(owner, 'flights', 'bad2', { origin: 'user' }),
    false,
  );
  await nextTick();
  assert.equal(
    owner.nearbyRing.members.some((m) => m.id === 'bad2'),
    false,
  );
  assert.equal(
    [...document.querySelectorAll('.cockpit-context-roster-row')].some(
      (btn) => btn.dataset.nearbyHopId === 'bad2',
    ),
    false,
  );

  // Subsequent 1 Hz refresh keeps bad2 suppressed for 15s.
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  await nextTick();
  assert.equal(
    owner.nearbyRing.members.some((m) => m.id === 'bad2'),
    false,
  );
  assert.equal(
    [...document.querySelectorAll('.cockpit-context-roster-row')].some(
      (btn) => btn.dataset.nearbyHopId === 'bad2',
    ),
    false,
  );
});

test('roster uses ul/li wrapping native buttons without role=listitem and preserves keyboard focus inside Contact on hop (#5)', async (t) => {
  const { $, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 15_000,
        position: fromDegrees(-97, 30.15, 10_000),
      },
      {
        icao24: 'f2',
        callsign: 'DAL202',
        distance: 30_000,
        position: fromDegrees(-97, 30.3, 10_000),
      },
      {
        icao24: 'f3',
        callsign: 'AAL303',
        distance: 45_000,
        position: fromDegrees(-97, 30.45, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.flightsLayer.trackById = (id) => {
    current = { ...INFO, icao24: id, callsign: id === 'f2' ? 'DAL202' : id };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  await nextTick();

  const list = $('#cockpit-context-roster');
  assert.equal(list.tagName, 'UL');
  const items = [...list.children];
  assert.equal(items.length, 2);
  assert.equal(
    items.every((el) => el.tagName === 'LI'),
    true,
  );
  const firstBtn = items[0].querySelector('button.cockpit-context-roster-row');
  assert.ok(firstBtn);
  assert.equal(
    firstBtn.getAttribute('role'),
    null,
    'native button semantics stay intact',
  );

  // Focus the first roster button (DAL202) and hop to it: DAL202 leaves the roster,
  // and focus must stay inside #cockpit-context instead of dropping to BODY.
  firstBtn.focus();
  assert.equal(document.activeElement, firstBtn);
  assert.equal(
    rideNearby.call(owner, 'flights', 'f2', { origin: 'user' }),
    true,
  );
  await nextTick();

  assert.notEqual(document.activeElement, document.body);
  assert.equal($('#cockpit-context').contains(document.activeElement), true);
  assert.equal(document.activeElement.id, 'cockpit-context-nearest-btn');

  // Even when the entire roster unmounts (only 2 members left), focus stays inside #cockpit-context.
  const remainingBtn = $('.cockpit-context-roster-row');
  remainingBtn.focus();
  assert.equal(document.activeElement, remainingBtn);
  owner.nearbyRing = null;
  owner.nearbyFlights = owner.nearbyFlights.slice(0, 2);
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  await nextTick();
  assert.equal($('#cockpit-context-roster'), null);
  assert.notEqual(document.activeElement, document.body);
  assert.equal($('#cockpit-context').contains(document.activeElement), true);
});

test('explicit voice targetLayer overrides active tile filter when stepping to another aircraft cohort', async (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 10_000,
        position: fromDegrees(-97, 30.1, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH18',
        distance: 18_000,
        position: fromDegrees(-96.9, 30.1, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  const tracked = [];
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.militaryFlightsLayer.trackById = (id) => {
    tracked.push(id);
    current = { ...INFO, layerId: 'military', icao24: id, callsign: 'RCH18' };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  assert.equal(toggleNearbyLayerFilter.call(owner, 'flights'), true);
  assert.equal(owner.nearbyRing.layerFilter, 'flights');

  // Explicit "next military" succeeds even while FLT tile filter is active.
  const ok = stepNearby.call(owner, 1, {
    origin: 'voice',
    targetLayer: 'military',
    nowMs: 1200,
  });
  assert.equal(ok, true);
  assert.deepEqual(tracked, ['m1']);
  assert.equal(owner.nearbyLayerFilter, 'flights');
});

test('riding the only in-range MIL contact from a civilian anchor widens on Next to reach a 320 km MIL contact', async (t) => {
  const { $, text, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH10',
        distance: 20_000,
        position: fromDegrees(-97, 30.2, 10_000),
      },
      {
        icao24: 'm2',
        callsign: 'RCH320',
        distance: 320_000,
        position: fromDegrees(-94, 30, 10_000),
      },
    ],
  });
  let current = { ...INFO };
  const tracked = [];
  owner.readAircraftInfo = () => current;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.militaryFlightsLayer.trackById = (id) => {
    tracked.push(id);
    current = {
      ...INFO,
      layerId: 'military',
      icao24: id,
      callsign: id === 'm1' ? 'RCH10' : 'RCH320',
    };
    return true;
  };

  updateContext.call(owner, current, 0, { nowMs: 1000 });
  assert.equal(toggleNearbyLayerFilter.call(owner, 'military'), true);
  await nextTick();
  // Step 1: ride the only in-range MIL contact (m1). Ring retains civilian anchor + m1.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 1200 }),
    true,
  );
  await nextTick();
  assert.deepEqual(tracked, ['m1']);
  assert.equal(owner.nearbyRing.members.length, 2);
  assert.match(text('#cockpit-context-uncertainty'), /^NEXT WIDENS TO 500/i);
  assert.equal($('#cockpit-context-next').disabled, false);

  // Step 2: pressing Next widens from 250 km -> 500 km and rides m2 at 320 km.
  assert.equal(
    stepNearby.call(owner, 1, { origin: 'user', nowMs: 1400 }),
    true,
  );
  assert.equal(owner.nearbyRadiusIndex.aircraft, 2);
  assert.deepEqual(tracked, ['m1', 'm2']);
});

test('failed direct roster hop stays suppressed across FLT/MIL filter toggles within 15s', async (t) => {
  const { owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 15_000,
        position: fromDegrees(-97, 30.15, 10_000),
      },
      {
        icao24: 'bad2',
        callsign: 'BROKEN2',
        distance: 30_000,
        position: fromDegrees(-97, 30.3, 10_000),
      },
    ],
    nearbyMilitary: [
      {
        icao24: 'm1',
        callsign: 'RCH10',
        distance: 40_000,
        position: fromDegrees(-97, 30.4, 10_000),
      },
    ],
  });
  owner.readAircraftInfo = () => INFO;
  owner._adoptTrackedEntity = () => true;
  owner.updateContext = updateContext;
  owner.services.isLayerEnabled = (id) => id === 'flights' || id === 'military';
  owner.services.flightsLayer.trackById = (id) => id !== 'bad2';

  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  assert.equal(
    rideNearby.call(owner, 'flights', 'bad2', { origin: 'user' }),
    false,
  );
  assert.equal(
    owner.nearbyRing.members.some((m) => m.id === 'bad2'),
    false,
  );

  // Toggling FLT rebuilds the ring with layerFilter='flights' without wiping failed-ride suppression.
  assert.equal(toggleNearbyLayerFilter.call(owner, 'flights'), true);
  await nextTick();
  assert.equal(
    owner.nearbyRing.members.some((m) => m.id === 'bad2'),
    false,
    'failed direct hop must remain suppressed across filter toggles within 15s',
  );
});

test('disabling a focused header Next or Prev button restores focus inside Contact', async (t) => {
  const { $, owner } = fixture(t, {
    nearbyFlights: [
      {
        icao24: 'abc123',
        callsign: 'SWA868',
        distance: 0,
        position: fromDegrees(-97, 30, 10_000),
      },
      {
        icao24: 'f1',
        callsign: 'UAL101',
        distance: 15_000,
        position: fromDegrees(-97, 30.15, 10_000),
      },
    ],
  });
  updateContext.call(owner, INFO, 0, { nowMs: 1000 });
  await nextTick();

  // Focus #cockpit-context-previous, then empty the ring (Prev disables while Next stays enabled to widen).
  const prevBtn = $('#cockpit-context-previous');
  prevBtn.focus();
  assert.equal(document.activeElement, prevBtn);
  owner.nearbyRing = null;
  owner.nearbyFlights = owner.nearbyFlights.slice(0, 1);
  updateContext.call(owner, INFO, 0, { nowMs: 2500 });
  await nextTick();
  assert.equal(prevBtn.disabled, true);
  assert.equal($('#cockpit-context').contains(document.activeElement), true);
  assert.equal(document.activeElement.disabled, false);
  assert.equal(document.activeElement.id, 'cockpit-context-nearest-btn');

  // Focus #cockpit-context-next, then reach top rung with empty ring (Next disables -> restores to toggle).
  const nextBtn = $('#cockpit-context-next');
  nextBtn.focus();
  assert.equal(document.activeElement, nextBtn);
  owner.nearbyRing = null;
  owner.nearbyRadiusIndex.aircraft = 3;
  updateContext.call(owner, INFO, 0, { nowMs: 4000 });
  await nextTick();
  assert.equal(nextBtn.disabled, true);
  assert.equal($('#cockpit-context').contains(document.activeElement), true);
  assert.equal(document.activeElement.disabled, false);
  assert.equal(document.activeElement.id, 'cockpit-context-toggle');
});
