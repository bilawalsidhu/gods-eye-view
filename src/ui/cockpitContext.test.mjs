// src/ui/cockpitContext.test.mjs — the Cockpit Contact card renders what the
// Cockpit controller presents, over happy-dom.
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
import { fromDegrees } from '../geo/index.js';
import { AWARENESS_RADIUS_M } from '../data/militaryAwarenessEngine.js';
import { navigateContext } from './cockpitTrackingController.js';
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

function fixture(t, snapshot = null) {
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
  // The Contact presenter needs only this much of the controller.
  const owner = {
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
      militaryAwarenessLayer: { getContextSnapshot: () => owner.snapshot },
      formatAwarenessLabel: (item) => item?.id ?? '—',
      AWARENESS_RADIUS_M,
    },
    snapshot,
  };
  const text = (selector) => $(selector).textContent.trim();
  return { $, text, owner, signals, layouts };
}

const INFO = {
  layerId: 'flights',
  icao24: 'abc123',
  latitude: 30,
  longitude: -97,
};

const snapshot = (overrides = {}) => ({
  subject: { layerId: 'military', id: 'm1', label: 'RCH123' },
  radiusM: 250_000,
  evaluatedAt: Date.UTC(2026, 9, 31, 12, 34, 56),
  navigation: { canPrevious: false, canNext: true },
  cohorts: [
    {
      id: 'flights',
      label: 'Flights',
      count: 12,
      relationship: 'OBSERVED',
      nearest: [{ id: 'N1', distanceM: 4200 }],
    },
    {
      id: 'military',
      label: 'Military',
      count: null,
      relationship: 'UNKNOWN',
      nearest: [],
    },
  ],
  ...overrides,
});

test('before the controller presents, the card shows the state it starts in', (t) => {
  const { $, text } = fixture(t);
  const card = $('#cockpit-context');
  assert.equal(card.hidden, true);
  assert.equal(card.hasAttribute('data-state'), false);
  assert.equal(text('#cockpit-context-subject'), 'CONTACTS · 250 KM');
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.deepEqual(
    [...document.querySelectorAll('[data-context-cohort] strong')].map(
      (count) => count.textContent,
    ),
    ['—', '—', '—', '—'],
  );
  // No provider is named before a snapshot reports one.
  assert.deepEqual(
    [...document.querySelectorAll('[data-context-cohort] small')].map(
      (source) => source.textContent,
    ),
    ['—', '—', '—', '—'],
  );
  assert.equal(text('#cockpit-context-nearest-label'), 'NO AVAILABLE EXAMPLE');
  assert.equal(
    $('#cockpit-context-nearest-label').hasAttribute('aria-label'),
    false,
  );
  assert.equal($('#cockpit-context-direction').getAttribute('style'), null);
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR',
  );
  assert.equal(text('#cockpit-context-updated'), '--:--:--Z');
  const weather = $('#cockpit-weather-toggle');
  assert.equal(weather.getAttribute('aria-pressed'), 'false');
  assert.equal(weather.getAttribute('aria-label'), 'Cockpit weather effects');
  assert.equal(weather.title, 'Enable cockpit weather effects');
  assert.equal(text('#cockpit-weather-toggle'), 'OFF');
});

test('a snapshot fills the card and keeps classes other code sets', async (t) => {
  const { $, text, owner, layouts } = fixture(t, snapshot());
  const flights = $('[data-context-cohort="flights"]');
  flights.classList.add('voice-highlight');
  updateContext.call(owner, INFO, 0);
  await nextTick();
  const card = $('#cockpit-context');
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, 'uncertain');
  assert.equal(owner.presence.context, true);
  assert.match(
    text('#cockpit-context-subject'),
    /^RCH123 · 250\u00a0KM AIR\/SEA WINDOW$/,
  );
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal(flights.querySelector('strong').textContent, '12');
  assert.equal(flights.classList.contains('unknown'), false);
  assert.equal(flights.classList.contains('voice-highlight'), true);
  const military = $('[data-context-cohort="military"]');
  assert.equal(military.querySelector('strong').textContent, '?');
  assert.equal(military.classList.contains('unknown'), true);
  assert.equal(text('#cockpit-context-nearest-label'), 'FLIGHTS · N1');
  assert.equal(
    $('#cockpit-context-nearest-label').getAttribute('aria-label'),
    'FLIGHTS · N1',
  );
  assert.match(text('#cockpit-context-distance'), /^4\.2/);
  // The tracked aircraft is not the subject: the nose-relative half dashes.
  assert.equal(text('#cockpit-context-bearing'), 'BRG —');
  const direction = $('#cockpit-context-direction');
  assert.equal(direction.style.transform, 'rotate(0deg)');
  assert.equal(direction.classList.contains('unknown'), true);
  assert.equal(direction.classList.contains('material-symbols-outlined'), true);
  assert.equal(
    text('#cockpit-context-uncertainty'),
    '1 INPUT UNKNOWN · NOT AN ALL-CLEAR',
  );
  assert.equal(text('#cockpit-context-updated'), '12:34:56Z');
  assert.equal(layouts.length, 1);
});

test('when the tracked aircraft is the subject, the bearing points at the nearest contact', async (t) => {
  const tracked = { layerId: 'flights', id: 'abc123', label: 'ABC123' };
  const contact = (lon, lat) =>
    snapshot({
      subject: tracked,
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          count: 1,
          relationship: 'OBSERVED',
          nearest: [
            { id: 'N1', distanceM: 96_000, position: fromDegrees(lon, lat) },
          ],
        },
      ],
    });
  const { text, owner } = fixture(t, contact(-96, 30));
  // Due east of a north-facing nose.
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'R 090°');
  // Due north: inside the dead-ahead cone.
  owner.snapshot = contact(-97, 31);
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'AHEAD');
  // Due west of a nose turned to the north-east.
  owner.snapshot = contact(-98, 30);
  updateContext.call(owner, INFO, 45);
  await nextTick();
  assert.equal(text('#cockpit-context-bearing'), 'L 135°');
});

test('each count names the provider its snapshot reports, with its feed state', async (t) => {
  const reported = snapshot();
  reported.cohorts[0].source = 'adsb.lol';
  reported.cohorts[0].sourceStatus = 'fallback';
  reported.cohorts[1].source = 'Plane Finder';
  reported.cohorts.push(
    {
      id: 'ais-live-vessels',
      label: 'AIS vessels',
      source: 'Datalastic',
      sourceStatus: 'stale',
      // Its last snapshot, 6 min before the time it is shown at.
      sourceDataAt: Date.UTC(2026, 9, 31, 12, 28, 56),
      sourceAtMs: Date.UTC(2026, 9, 31, 12, 34, 56),
      count: 3,
      relationship: 'OBSERVED',
      nearest: [],
    },
    {
      id: 'military-installations',
      label: 'Mapped installations',
      source: 'OpenStreetMap',
      sourceStatus: null,
      count: 0,
      relationship: 'MAPPED',
      nearest: [],
    },
  );
  const { $, owner } = fixture(t, reported);
  updateContext.call(owner, INFO, 0);
  await nextTick();
  const source = (id) => $(`[data-context-cohort="${id}"] small`);
  assert.equal(source('flights').textContent, 'adsb.lol · FALLBACK');
  assert.equal(source('military').textContent, 'Plane Finder');
  assert.equal(
    source('ais-live-vessels').textContent,
    '6 min ago · Datalastic',
  );
  assert.equal(source('military-installations').textContent, 'OpenStreetMap');
  // The tile ellipsizes; the full name stays readable on hover.
  assert.equal(source('flights').title, 'adsb.lol · FALLBACK');
});

test('a lost contact holds its readout behind the CONTACT LOST cue', async (t) => {
  const { $, text, owner, layouts } = fixture(t, snapshot());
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
    navigation: { canPrevious: true, canNext: false },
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
  // Navigation follows the lost snapshot; the readout holds.
  assert.deepEqual(readout(), held);
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal($('#cockpit-context-next').disabled, true);
  assert.equal($('[data-context-cohort="flights"] strong').textContent, '12');
  // Layout reruns once on the way in, not every update.
  assert.equal(layouts.length, 2);
});

test('an ordinary flight keeps the Contact card in standby without a snapshot', async (t) => {
  const { $, text, owner, layouts } = fixture(t);
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal($('#cockpit-context').hidden, false);
  assert.equal($('#cockpit-context').dataset.state, 'standby');
  assert.equal($('#cockpit-context-next').disabled, true);

  owner.snapshot = snapshot();
  updateContext.call(owner, INFO, 0);
  syncWeatherToggle.call(owner, true);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal($('#cockpit-context-next').disabled, false);

  owner.snapshot = null;
  updateContext.call(owner, INFO, 0);
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal($('#cockpit-context').hidden, false);
  assert.equal($('#cockpit-context').dataset.state, 'standby');
  assert.equal($('#cockpit-context-next').disabled, true);
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal($('[data-context-cohort="flights"]'), null);
  assert.equal(
    $('#cockpit-weather-toggle').getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(layouts.length, 3);
});

test('the military cockpit keeps its Contact card when the context snapshot is unavailable', async (t) => {
  const { $, owner } = fixture(t);
  const info = { ...INFO, layerId: 'military', icao24: 'm1' };
  updateContext.call(owner, info, 0);
  await nextTick();
  assert.equal($('#cockpit-context').hidden, false);
  assert.equal($('#cockpit-context').dataset.state, 'contact-standby');
  assert.equal(
    $('#cockpit-context-subject').textContent,
    'Contact data unavailable',
  );
  assert.equal($('#cockpit-context-next').style.display, 'none');
  assert.equal($('#cockpit-context-previous').style.display, 'none');
  assert.equal($('[data-context-cohort="military"]'), null);
  assert.ok($('#cockpit-weather-toggle'));

  const next = $('#cockpit-context-next');
  owner.snapshot = snapshot();
  updateContext.call(owner, info, 0);
  await nextTick();
  assert.equal($('#cockpit-context-next'), next);
  assert.equal(next.style.display, '');
  assert.equal(next.disabled, false);
});

test('Nearby airline rows drive explicit Next and Previous and a Live Signals summary', async (t) => {
  const { $, text, owner, signals } = fixture(t);
  let enabled = true;
  let info = INFO;
  let neighborAvailable = true;
  owner.active = true;
  owner.subjectKind = 'aircraft';
  owner.readAircraftInfo = () => info;
  owner._adoptTrackedEntity = () => true;
  owner.services.isLayerEnabled = (id) => id === 'flights' && enabled;
  const other = { icao24: 'other', callsign: 'DAL120', distance: 12_000 };
  const original = {
    icao24: INFO.icao24,
    callsign: 'UAL140',
    distance: 12_000,
  };
  const farther = { icao24: 'farther', callsign: 'DAL250', distance: 253_000 };
  const furthest = {
    icao24: 'furthest',
    callsign: 'DAL260',
    distance: 400_000,
  };
  const getNearby = t.mock.fn((_position, range) => [
    original,
    ...(neighborAvailable ? [other] : []),
    ...(range === Infinity ? [farther, furthest] : []),
  ]);
  const trackById = t.mock.fn((id) => {
    if (id === other.icao24 && !neighborAvailable) return false;
    info = { ...INFO, icao24: id };
    return true;
  });
  owner.services.flightsLayer = { getNearby, trackById };
  updateContext.call(owner, info, 0);
  updateContext.call(owner, info, 0);
  await nextTick();
  assert.equal(getNearby.mock.callCount(), 1);
  assert.equal(getNearby.mock.calls[0].arguments[3].passengerOnly, true);
  assert.equal($('[data-context-cohort="military"]'), null);
  assert.equal($('#cockpit-context-uncertainty'), null);
  assert.match(text('.cockpit-context-airlines'), /DAL120\s*12/);
  assert.match(
    text('.cockpit-context-airlines'),
    /Beyond 250 km\s*DAL250\s*253\s*KM\s*DAL260/,
  );
  assert.ok(
    signals.some(
      ([key, , title]) =>
        key === 'civilian-nearby' && title === 'Airline flights',
    ),
  );
  assert.equal($('#cockpit-context-next').disabled, false);
  assert.equal(navigateContext.call(owner, 1), false);
  const row = $('.cockpit-context-airlines button');
  assert.equal(row.dataset.cockpitFlightId, 'other');
  const pickRow = () =>
    navigateContext.call(owner, 1, {
      origin: 'user',
      flightId: row.dataset.cockpitFlightId,
    });
  neighborAvailable = false;
  assert.equal(pickRow(), false);
  assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), false);
  assert.equal(
    trackById.mock.callCount(),
    2,
    'the layer refuses a target lost since the sample',
  );

  neighborAvailable = true;
  assert.equal(
    navigateContext.call(owner, 1, { origin: 'user', flightId: 'not-listed' }),
    false,
  );
  assert.equal(
    navigateContext.call(owner, 1, { origin: 'user', flightId: 'farther' }),
    true,
  );
  updateContext.call(owner, info, 0);
  await nextTick();
  assert.equal($('#cockpit-context-previous').disabled, false);
  assert.equal(navigateContext.call(owner, -1, { origin: 'user' }), true);
  assert.deepEqual(
    trackById.mock.calls.map(({ arguments: args }) => args[0]),
    ['other', 'other', 'farther', INFO.icao24],
  );

  enabled = false;
  updateContext.call(owner, info, 0);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'standby');
  assert.equal($('.cockpit-context-airlines li'), null);
  assert.equal($('#cockpit-context-next').disabled, true);
});

test('a feed that is off makes the card and Live Signals say the picture is partial', async (t) => {
  // Every input known, so only the feed that is off can make it partial.
  const { $, text, owner } = fixture(
    t,
    snapshot({
      cohorts: [
        {
          id: 'flights',
          label: 'Flights',
          count: 12,
          relationship: 'OBSERVED',
          nearest: [{ id: 'N1', distanceM: 4200 }],
        },
      ],
    }),
  );
  const rebuilt = [];
  owner.updateCockpitSignals = (...args) => rebuilt.push(args);
  owner.services.isLayerEnabled = () => true;
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'current');
  assert.equal(rebuilt.at(-1)[2], null, 'both feeds on: nothing to add');

  owner.services.isLayerEnabled = (layerId) => layerId !== 'military';
  updateContext.call(owner, INFO, 0);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'uncertain');
  assert.equal(
    text('#cockpit-context-uncertainty'),
    'MILITARY FEED OFF · PARTIAL PICTURE',
  );
  assert.deepEqual(rebuilt.at(-1)[2], {
    title: 'MILITARY FEED OFF · PARTIAL PICTURE',
    detail: 'NEARBY AIRCRAFT INCOMPLETE · NOT AN ALL-CLEAR',
  });
});

test('without Contacts, a feed that is off adds a signal until it is back', async (t) => {
  const { owner, signals } = fixture(t, null);
  const dropped = [];
  owner.dropCockpitSignal = (key) => dropped.push(key);
  // Riding a military aircraft with Live Flights off.
  owner.services.isLayerEnabled = (layerId) => layerId === 'military';
  updateContext.call(owner, { ...INFO, layerId: 'military' }, 0);
  assert.equal(signals.at(-2)[2], 'CONTEXT STANDBY');
  assert.deepEqual(signals.at(-1), [
    'feed-status',
    'warning',
    'FLIGHTS FEED OFF · PARTIAL PICTURE',
    'NEARBY AIRCRAFT INCOMPLETE · NOT AN ALL-CLEAR',
  ]);
  owner.services.isLayerEnabled = () => true;
  updateContext.call(owner, { ...INFO, layerId: 'military' }, 0);
  assert.deepEqual(dropped, ['feed-status']);
});

/** The fixture's owner with the real Live Signals presenters. */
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
  return () => published.at(-1).map((row) => row.title);
}

test('Contacts going off clears its contact rows and leaves standby', async (t) => {
  const { owner } = fixture(t, snapshot());
  const rows = withSignals(owner);
  owner.services.isLayerEnabled = () => true;
  updateContext.call(owner, INFO, 0);
  assert.ok(
    owner.signalItems.some((item) => item.key.startsWith('flight:')),
    'Contacts fills the rows',
  );
  assert.ok(owner.signalItems.some((item) => item.key === 'input-status'));
  // Both feeds stay on; only Contacts goes.
  owner.snapshot = null;
  updateContext.call(owner, INFO, 0);
  assert.deepEqual(rows(), ['CONTEXT STANDBY']);
  updateContext.call(owner, INFO, 0);
  assert.deepEqual(rows(), ['CONTEXT STANDBY'], 'standby holds still');
});

test('Contacts going off with a feed off keeps the feed row beside standby', async (t) => {
  const { owner } = fixture(t, snapshot());
  const rows = withSignals(owner);
  owner.services.isLayerEnabled = (layerId) => layerId !== 'military';
  updateContext.call(owner, INFO, 0);
  owner.snapshot = null;
  updateContext.call(owner, INFO, 0);
  assert.deepEqual(rows(), [
    'MILITARY FEED OFF · PARTIAL PICTURE',
    'CONTEXT STANDBY',
  ]);
});

test('standby without Contacts keeps the rows the session already shows', async (t) => {
  const { owner } = fixture(t, null);
  const rows = withSignals(owner);
  owner.services.isLayerEnabled = () => true;
  owner.pushCockpitSignal('track', 'track', 'TRACK ACQUIRED', 'UAL123');
  updateContext.call(owner, INFO, 0);
  assert.deepEqual(rows(), ['CONTEXT STANDBY', 'TRACK ACQUIRED']);
});

test('the weather toggle renders its state and the action it offers', async (t) => {
  const { $, text, owner } = fixture(t);
  syncWeatherToggle.call(owner, true);
  await nextTick();
  const weather = $('#cockpit-weather-toggle');
  assert.equal(weather.getAttribute('aria-pressed'), 'true');
  assert.equal(weather.getAttribute('aria-label'), 'Cockpit weather effects');
  assert.equal(weather.title, 'Disable cockpit weather effects');
  assert.equal(text('#cockpit-weather-toggle'), 'ON');
  assert.equal(owner.contextView.weather, true);
});

test('re-renders keep the collapse the controller presents and leave it the layout', async (t) => {
  const { $, owner } = fixture(t, snapshot());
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
  // The kit's collapse button: a plus while collapsed.
  assert.equal(toggle.textContent.trim(), 'add');
  assert.ok(toggle.classList.contains('ui-collapse-button'));
});

test('the card is labelled in the UI language', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const { $, text, owner } = fixture(t);
  const subject = translate('CONTACTS · 250 KM');
  assert.notEqual(subject, 'CONTACTS · 250 KM');
  assert.equal(text('#cockpit-context-subject'), subject);
  assert.equal(text('#cockpit-weather-toggle'), translate('OFF'));
  syncWeatherToggle.call(owner, true);
  await nextTick();
  assert.equal(text('#cockpit-weather-toggle'), translate('ON'));
  assert.equal(
    $('#cockpit-weather-toggle').getAttribute('aria-label'),
    translate('Cockpit weather effects'),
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

test('the Cockpit Contact heading and CONTACT LOST name a mapped site in the UI language', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const subject = {
    layerId: 'military-installations',
    id: 'osm:way:1',
    label: 'Balad Air Base',
    localNames: { en: 'Balad Air Base', ru: 'Авиабаза Балад' },
  };
  const { text, owner, signals } = fixture(t, snapshot({ subject }));
  updateContext.call(owner, INFO, 0);
  await nextTick();
  const heading = text('#cockpit-context-subject');
  owner.snapshot = { ...snapshot({ subject }), subjectPresent: false };
  updateContext.call(owner, INFO, 0);
  await nextTick();
  const lost = signals.filter((s) => s[0] === 'context-status').at(-1);
  assert.match(heading, /^Авиабаза Балад · /);
  assert.match(lost[2], /Авиабаза Балад/);
});

function airlineOwner(t, positionsKm) {
  const { $, owner } = fixture(t);
  let info = { ...INFO, icao24: Object.keys(positionsKm)[0] };
  owner.active = true;
  owner.subjectKind = 'aircraft';
  owner.readAircraftInfo = () => info;
  owner._adoptTrackedEntity = () => true;
  owner.services.isLayerEnabled = (id) => id === 'flights';
  const getNearby = (_position, range, max) =>
    Object.entries(positionsKm)
      .filter(([id]) => id !== info.icao24)
      .map(([id, x]) => ({
        icao24: id,
        callsign: id.toUpperCase(),
        distance: Math.abs(x - positionsKm[info.icao24]) * 1000,
      }))
      .filter((row) => row.distance <= range)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, max);
  const trackById = (id) => {
    info = { ...INFO, icao24: id };
    return true;
  };
  owner.services.flightsLayer = { getNearby, trackById };
  const refresh = async () => {
    updateContext.call(owner, info, 0);
    await nextTick();
  };
  return { $, owner, refresh, current: () => info.icao24 };
}

test('voice Next with a class or layer filter keeps its filters in the airline state', async (t) => {
  const { owner, refresh, current } = airlineOwner(t, { a: 0, b: 10 });
  await refresh();
  const asked = [];
  owner.services.militaryAwarenessLayer = {
    navigateNext: (options) => (asked.push(options), false),
  };
  const tracked = [];
  const trackById = owner.services.flightsLayer.trackById;
  owner.services.flightsLayer.trackById = (id, options) => (
    tracked.push(options?.origin),
    trackById(id)
  );
  navigateContext.call(owner, 1, { origin: 'voice', aircraftClass: 'heavy' });
  navigateContext.call(owner, 1, { origin: 'voice', targetLayer: 'military' });
  assert.equal(current(), 'a');
  assert.deepEqual(
    asked.map(({ aircraftClass, targetLayer }) => [aircraftClass, targetLayer]),
    [
      ['heavy', undefined],
      [undefined, 'military'],
    ],
  );
  assert.equal(navigateContext.call(owner, 1, { origin: 'voice' }), true);
  assert.deepEqual(tracked, ['voice']);
});

test('airline Previous returns to an eligible prior flight beyond the nearby radius', async (t) => {
  // a is isolated: b, e, f, g are 300+ km away. b sits in a cluster with e, f, g.
  const { $, owner, refresh, current } = airlineOwner(t, {
    a: 0,
    b: 300,
    e: 310,
    f: 320,
    g: 330,
  });
  await refresh();
  assert.equal(
    navigateContext.call(owner, 1, { origin: 'user', flightId: 'b' }),
    true,
  );
  assert.equal(current(), 'b');
  await refresh();
  // a is still loaded, eligible and the last history entry.
  assert.deepEqual(owner.civilianContext.history, ['a']);
  assert.equal(
    $('#cockpit-context-previous').disabled,
    false,
    'Previous disabled although a is loaded and eligible',
  );
  assert.equal(navigateContext.call(owner, -1, { origin: 'user' }), true);
});

test('airline Next reaches an unvisited eligible flight beyond the five shown rows', async (t) => {
  const { $, owner, refresh, current } = airlineOwner(t, {
    f0: 0,
    f1: 10,
    f2: 20,
    f3: 30,
    f4: 40,
    f5: 50,
    f6: 60,
    f7: 200,
  });
  await refresh();
  for (const expected of ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']) {
    assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), true);
    assert.equal(current(), expected);
    await refresh();
  }
  // f7 is 140 km from f6: within 250 km, eligible and unvisited.
  assert.equal(
    $('#cockpit-context-next').disabled,
    false,
    'Next disabled with f7 unvisited within 250 km',
  );
  assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), true);
  assert.equal(current(), 'f7');
});

test('voice Next and Previous step through airline flights as the buttons do', async (t) => {
  const { owner, refresh, current } = airlineOwner(t, { a: 0, b: 10 });
  await refresh();
  assert.equal(navigateContext.call(owner, 1, { origin: 'voice' }), true);
  assert.equal(current(), 'b');
  await refresh();
  assert.equal(navigateContext.call(owner, -1, { origin: 'voice' }), true);
  assert.equal(current(), 'a');
});

test('a military aircraft ridden from Live Flights shows contact standby, not airline flights', async (t) => {
  const { $, owner } = fixture(t);
  owner.services.isLayerEnabled = (id) => id === 'flights';
  owner.services.isMilitaryIcao = (id) => id === 'm1';
  owner.services.flightsLayer = { getNearby: () => [] };
  updateContext.call(owner, { ...INFO, layerId: 'flights', icao24: 'm1' }, 0);
  await nextTick();
  assert.equal($('#cockpit-context').dataset.state, 'contact-standby');
});

test('sparse airline Next reaches the unvisited flight at 700 km', async (t) => {
  const { owner, refresh, current } = airlineOwner(t, {
    a: 0,
    b: 100,
    c: 200,
    d: 300,
    e: 700,
  });
  await refresh();
  for (let i = 0; i < 4; i += 1) {
    navigateContext.call(owner, 1, { origin: 'user' });
    await refresh();
  }
  assert.equal(current(), 'e');
});

test('airline Previous reaches an earlier visit when the last one left the feed', async (t) => {
  const positions = { a: 0, b: 10, c: 20 };
  const { $, owner, refresh, current } = airlineOwner(t, positions);
  await refresh();
  assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), true);
  assert.equal(current(), 'b');
  await refresh();
  assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), true);
  assert.equal(current(), 'c');
  await refresh();
  assert.deepEqual(owner.civilianContext.history, ['a', 'b']);
  // b leaves the loaded catalogue; a stays loaded and eligible.
  delete positions.b;
  owner.civilianContext.checkedAt = -Infinity;
  await refresh();
  assert.ok(owner.civilianContext.eligible.has('a'), 'a is eligible');
  assert.equal(
    $('#cockpit-context-previous').disabled,
    false,
    'Previous disabled although visited flight a is loaded and eligible',
  );
  assert.equal(navigateContext.call(owner, -1, { origin: 'user' }), true);
  assert.equal(current(), 'a');
  assert.deepEqual(owner.civilianContext.history, []);
});

test('airline Previous never offers the flight being ridden', async (t) => {
  const positions = { a: 0, b: 10, c: 20 };
  const { $, owner, refresh, current } = airlineOwner(t, positions);
  const nearby = owner.services.flightsLayer.getNearby;
  owner.services.flightsLayer.getNearby = (...args) => [
    { icao24: current(), callsign: current().toUpperCase(), distance: 0 },
    ...nearby(...args),
  ];
  await refresh();
  assert.equal(navigateContext.call(owner, 1, { origin: 'user' }), true);
  assert.equal(current(), 'b');
  await refresh();
  assert.equal(
    navigateContext.call(owner, 1, { origin: 'user', flightId: 'a' }),
    true,
  );
  assert.equal(current(), 'a');
  await refresh();
  delete positions.b;
  owner.civilianContext.checkedAt = -Infinity;
  await refresh();
  assert.equal($('#cockpit-context-previous').disabled, true);
  assert.equal(navigateContext.call(owner, -1, { origin: 'user' }), false);
  assert.equal(current(), 'a');
});

test('the airline list measures from the height an aircraft with no reported altitude is drawn at', async (t) => {
  const { $, owner } = fixture(t);
  const lat = 30;
  const lon = -97;
  const subject = fromDegrees(lon, lat, 10000);
  const info = {
    ...INFO,
    altitudeM: null,
    renderAltitudeM: 10000,
    position: { x: subject.x, y: subject.y, z: subject.z },
  };
  owner.active = true;
  owner.subjectKind = 'aircraft';
  owner.readAircraftInfo = () => info;
  owner._adoptTrackedEntity = () => true;
  owner.services.isLayerEnabled = (id) => id === 'flights';
  // A: 1 km east at the same height. B: parked directly underneath.
  const drawn = {
    a: fromDegrees(
      lon + 1 / (111.32 * Math.cos((lat * Math.PI) / 180)),
      lat,
      10000,
    ),
    b: fromDegrees(lon, lat, 0),
  };
  const getNearby = (centre, range, max) => {
    return Object.entries(drawn)
      .map(([id, p]) => ({
        icao24: id,
        callsign: id.toUpperCase(),
        distance: Math.hypot(p.x - centre.x, p.y - centre.y, p.z - centre.z),
      }))
      .sort((x, y) => x.distance - y.distance)
      .slice(0, max);
  };
  owner.services.flightsLayer = { getNearby, trackById: () => true };
  updateContext.call(owner, info, 0);
  await nextTick();
  const first = $('.cockpit-context-airlines button')?.dataset.cockpitFlightId;
  assert.equal(first, 'a');
});
