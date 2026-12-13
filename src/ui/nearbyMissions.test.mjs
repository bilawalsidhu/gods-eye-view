// src/ui/nearbyMissions.test.mjs — with Space Missions on and nothing
// picked, Context's Inspect view lists the missions by launch time, a page
// at a time, and a mission's card takes Inspect's place, over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { StyleManager } from './applicationShell.js';
import { installEntityContext } from './entityContextBridge.js';
import { applicationPinia } from './vueRuntime.js';
import { createLifecycle as createMissionLifecycle } from '../layers/launches/lifecycle.js';
import { satelliteParamsForSpaceMissions } from '../layers/launches/policyHelpers.js';
import { createSelection as createMissionSelection } from '../layers/launches/selection.js';
import { bindRenderer } from '../render/rendererOf.js';
import { followedOf, stopFollowing } from '../data/followed.js';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { turns, until } from '../testSupport/until.mjs';
import { toLonLatH } from '../geo/ellipsoid.js';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { usePinnedStore } from './stores/pinned.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import {
  contextListsActive,
  resetContextLists,
  showContextList,
} from './contextLists.js';
import { cardShown } from './cardsShown.js';
import {
  closeContextSearch,
  contextSearchOpen,
  contextSearchText,
} from './contextSearch.js';
import {
  CONTEXT_MISSIONS_EVENT,
  CONTEXT_NEARBY_EVENT,
  CONTEXT_SHOW_VIEW_EVENT,
} from './contextEvents.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { missionSitePin } from './placeCard.js';

const HOUR = 3_600_000;
const HERE = { lat: 30.27, lon: -97.74 };

// The selected mission as the launches layer presents it.
const missionView = (entry) => ({
  id: entry.id,
  scrollRequest: 1,
  lat: 28.56,
  lon: -80.58,
  title: entry.label,
  provider: entry.provider,
  status: 'Go for Launch',
  site: null,
  time: null,
  when: null,
  orbit: 'LEO',
  ascent: 'ESTIMATED',
  distance: null,
  speed: null,
  speedTitle: null,
  payloads: [],
  payloadsMore: null,
  stages: [],
  replay: {
    available: false,
    active: false,
    paused: false,
    toggleText: 'Ⅱ',
    toggleLabel: 'Pause replay',
    transportLabel: null,
    speed: '1',
    speedText: '1×',
    speedProgress: '20%',
  },
});

// Roster entries in the roster's own order (not by time), each `hours` from
// now; `providers` names each one's provider, SpaceX by default.
function rosterOf(hours, providers = []) {
  const now = Date.now();
  return {
    count: `${hours.length} / 30D`,
    entries: hours.map((h, index) => ({
      index,
      id: `m${h}`,
      color: 'rgb(1, 2, 3)',
      label: `MISSION ${h}`,
      ariaLabel: `Select MISSION ${h}`,
      provider: providers[index] ?? 'SpaceX',
      date: new Date(now + h * HOUR).toISOString().slice(0, 10),
      launchAt: now + h * HOUR,
    })),
    empty: 'NONE IN WINDOW',
  };
}

const layerRow = (id, name, records) => {
  const row = {
    id,
    name,
    enabled: true,
    records,
    stats: { count: records.length, lastUpdate: Date.now() },
  };
  row.module = { getAnalystRecords: () => row.records };
  return row;
};

function fixture(t, { pinia = createPinia() } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  resetListCardMemory();
  // Each test starts with no places or views pinned by an earlier one.
  globalThis.localStorage?.removeItem('gev.pinnedPlaces');
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(ContextView).use(pinia);
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const missions = useSpaceMissionsStore(pinia);
  let owner = null;
  t.after(() => {
    cards.connect(null);
    if (owner) chrome.detach(owner);
    app.unmount();
    resetContextLists();
    closeContextSearch();
    contextSearchText.value = '';
    globalThis.fetch = realFetch;
  });
  app.mount(host);
  owner = chrome.connect({
    toggle: (id) =>
      chrome.publish(owner, id, { collapsed: !chrome.panels[id]?.collapsed }),
  });
  // A flight close by, so there is something to pick; Satellites and the
  // launches layer are on, as Space Missions turns them on.
  const rows = [
    layerRow('flights', 'Live Flights', [
      {
        id: 'near01',
        icao24: 'near01',
        callsign: 'NEAR01',
        lat: 30.31,
        lon: -97.74,
        altitudeM: 2500,
      },
    ]),
    layerRow('satellites', 'Satellites', [
      { id: 'sat1', name: 'SAT ONE', lat: 30.3, lon: -97.7 },
    ]),
    layerRow('rocket-launches', 'Space Missions (30d)', [
      { id: 'pad1', name: 'PAD LAUNCH', lat: 30.28, lon: -97.75 },
    ]),
  ];
  const manager = {
    layers: new Map(rows.map((row) => [row.id, row])),
    isEnabled: (id) => rows.some((row) => row.id === id && row.enabled),
    getAll: () => rows,
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
  });
  cards.publishInspectorRows(rows);
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  cards.setView({ center: HERE, heightM: 40_000 });
  // The launches layer's panel commands, publishing as the layer does.
  const selected = [];
  const previews = [];
  let roster = null;
  missions.connect({
    selectMissionAt(index) {
      selected.push(index);
      missions.publish({ roster, mission: missionView(roster.entries[index]) });
    },
    deselectMission: () => missions.publish({ roster, mission: null }),
    rosterReset: () => previews.push(['reset']),
    rosterPointerEnter: (index) => previews.push(['pointer-enter', index]),
    rosterPointerLeave: () => previews.push(['pointer-leave']),
    rosterFocus: (index) => previews.push(['focus', index]),
    rosterBlur: (next) => previews.push(['blur', next]),
  });
  const missionsWith = async (next) => {
    roster = next;
    missions.setEnabled(true);
    missions.publish({ roster, mission: missions.mission });
    await settle();
  };
  const missionsOn = (hours, providers) =>
    missionsWith(rosterOf(hours, providers));
  // A mission picked on the globe: the layer selects it and its reveal
  // asks Context for Inspect (applicationShell's showMissions).
  const globePick = async (id) => {
    missions.publish({
      roster,
      mission: missionView(roster.entries.find((entry) => entry.id === id)),
    });
    document.dispatchEvent(
      new CustomEvent(CONTEXT_MISSIONS_EVENT, {
        detail: { keepFollow: false },
      }),
    );
    await settle();
  };
  const $ = (selector) => document.querySelector(selector);
  return {
    $,
    cards,
    manager,
    missions,
    missionsOn,
    missionsWith,
    globePick,
    selected,
    previews,
    pinia,
  };
}

const settle = async () => {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  // With three or more layers on, layer cards start folded: open them, as
  // a tap on each head does, to reach their rows.
  for (const toggle of document.querySelectorAll(
    '.layer-card__toggle[aria-expanded="false"]',
  ))
    toggle.click();
  await nextTick();
};
const LIST = '.nearby-missions';
const rowButtons = () => [...document.querySelectorAll(`${LIST} li button`)];
const rowNames = () =>
  rowButtons().map(
    (button) => button.querySelector('.nearby-lists__name').textContent,
  );
// The range label: its text, or the chosen option's.
const range = () => {
  const label = document.querySelector(`${LIST} [data-list-range]`);
  return label?.textContent;
};
const escKey = (target) => {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
};
const focusIs = (element) => document.activeElement === element;
// Seven missions, in no time order: three upcoming, four past.
const SEVEN = [-48, 24, -1, 240, 3, -120, -480];
// Twelve, for three pages of five.
const TWELVE = [1, 2, 3, 4, 5, 6, -1, -2, -3, -4, -5, -6];

test('the list shows only while Missions is on and nothing is picked, at every zoom', async (t) => {
  const { $, cards, missionsOn } = fixture(t);
  await settle();
  assert.equal($(LIST), null, 'Missions off: no list');
  await missionsOn(SEVEN);
  assert.ok($(LIST), 'Missions on, nothing picked');
  assert.equal(
    $(LIST).getAttribute('aria-labelledby'),
    $(`${LIST} h4`).id,
    'its own heading, at the level of Nearby’s',
  );
  $('[data-row-layer="flights"][data-row-key="flights:near01"]').click();
  await settle();
  assert.equal(cards.card?.identity.id, 'near01');
  assert.equal($(LIST), null, 'a pick replaces it');
  cards.clear();
  await settle();
  assert.ok($(LIST), 'back once the pick goes');
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await settle();
  assert.ok($(LIST), 'and at globe view: missions are not near anything');
});

test('the header is a layer block’s: feed dot, mark, name and the count', async (t) => {
  const { $, missionsOn } = fixture(t);
  await missionsOn(SEVEN);
  const head = $(`${LIST} h4.view-context__block-head`);
  assert.ok(head.querySelector('.view-context__dot--nominal'));
  assert.ok(head.querySelector('.entity-mark'));
  assert.equal(
    head.querySelector('.view-context__block-name').textContent,
    'Space Missions',
  );
  assert.equal(head.querySelector('strong').textContent, '7');
});

test('the bar splits the missions by provider: the leading three, then Other', async (t) => {
  const { $, missionsOn } = fixture(t);
  const providers = [
    'SpaceX',
    'CASC',
    'SpaceX',
    'Rocket Lab',
    'ULA',
    'SpaceX',
    'CASC',
    'Arianespace',
  ];
  await missionsOn([1, 2, 3, 4, -1, -2, -3, -4], providers);
  const bar = $(`${LIST} .view-context__bar`);
  assert.equal(bar.getAttribute('aria-hidden'), 'true', 'the legend says it');
  assert.equal(bar.querySelectorAll('span').length, 4);
  const legend = [
    ...document.querySelectorAll(`${LIST} .view-context__bar-key span`),
  ].map((part) => part.textContent);
  assert.deepEqual(legend, ['SpaceX 3', 'CASC 2', 'Rocket Lab 1', 'Other 2']);
  const sum = legend.reduce(
    (total, text) => total + Number(text.split(' ').at(-1)),
    0,
  );
  assert.equal(sum, 8, 'the legend adds up to the count');
});

test('launches are ordered across the page boundary, scheduled before recent', async (t) => {
  const { $, missionsOn } = fixture(t);
  await missionsOn(TWELVE);
  assert.deepEqual(rowNames(), [
    'MISSION 1',
    'MISSION 2',
    'MISSION 3',
    'MISSION 4',
    'MISSION 5',
  ]);
  $(`${LIST} [data-list-next]`).click();
  await settle();
  assert.deepEqual(rowNames(), [
    'MISSION 6',
    'MISSION -1',
    'MISSION -2',
    'MISSION -3',
    'MISSION -4',
  ]);
});

test('the list reports its page and fold for the assistant’s export', async (t) => {
  const { $, missionsOn } = fixture(t);
  await missionsOn(TWELVE);
  $(`${LIST} [data-list-next]`).click();
  await settle();
  const second = cardShown('space-missions');
  assert.equal(second.page, 1);
  assert.equal(second.pages, 3);
  assert.equal(second.folded, false);
  assert.deepEqual(
    second.rows.map((entry) => entry.label),
    ['MISSION 6', 'MISSION -1', 'MISSION -2', 'MISSION -3', 'MISSION -4'],
  );
  // settle() would unfold it again: one tick only.
  $(`${LIST} .layer-card__toggle`).click();
  await nextTick();
  const folded = cardShown('space-missions');
  assert.equal(folded.folded, true);
  assert.deepEqual(folded.rows, []);
});

test('the Context search narrows the list; the count, the bar and the pager count the matches', async (t) => {
  const { $, cards, missionsOn } = fixture(t);
  const providers = TWELVE.map((_, i) => (i % 3 === 0 ? 'CASC' : 'SpaceX'));
  await missionsOn(TWELVE, providers);
  $(`${LIST} [data-list-next]`).click();
  await settle();
  contextSearchOpen.value = true;
  contextSearchText.value = 'casc';
  await settle();
  assert.equal($(`${LIST} h4 strong`).textContent, '4');
  assert.deepEqual(
    [...document.querySelectorAll(`${LIST} .view-context__bar-key span`)].map(
      (part) => part.textContent,
    ),
    ['CASC 4'],
  );
  assert.equal(rowNames().length, 4, 'a new search starts at page one');
  assert.equal(range(), '1–4 of 4');
  assert.equal($(`${LIST} [data-list-next]`), null);
  contextSearchText.value = 'mission -';
  await settle();
  assert.equal(range(), '1–5 of 6');
  contextSearchText.value = 'zzzz';
  await settle();
  assert.equal(rowButtons().length, 0);
  assert.equal(
    $(`${LIST} .context-list-card__state`).textContent,
    'Nothing matches “zzzz”.',
  );
  assert.equal($(`${LIST} h4 strong`).textContent, '0');
  cards.setView({ center: HERE, heightM: 20_000_000 });
  contextSearchText.value = 'casc';
  await settle();
  assert.equal(rowNames().length, 4);
  assert.ok(!$('.view-context__empty[role="status"]'));
});

test('payload and mission names match both the roster and the Inspect search', async (t) => {
  const { $, missionsWith } = fixture(t);
  const roster = rosterOf([-1, -2]);
  Object.assign(roster.entries[0], {
    name: 'Falcon 9 | Test Payload',
    label: 'FALCON 9',
    missionName: 'Transporter 17',
  });
  await missionsWith(roster);
  contextSearchOpen.value = true;
  for (const query of ['test payload', 'transporter']) {
    contextSearchText.value = query;
    await settle();
    assert.deepEqual(rowNames(), ['FALCON 9']);
    assert.ok(!$('.view-context__empty[role="status"]'));
  }
});

test('with Missions on, the Satellites it loads keep their tile and block; the launches layer has none until Missions is off', async (t) => {
  const { $, missions, missionsOn, cards, manager } = fixture(t);
  const satellites = manager.layers.get('satellites');
  satellites.enabled = false;
  satellites.module.getParams = () => satelliteParamsForSpaceMissions(null);
  cards.publishInspectorRows(manager.getAll());
  await settle();
  const shown = () => ({
    satellitesTile: Boolean(
      $(':is(.view-context__tile, .layer-card)[data-layer="satellites"]'),
    ),
    launchesTile: Boolean(
      $(':is(.view-context__tile, .layer-card)[data-layer="rocket-launches"]'),
    ),
    missionsTile: Boolean(
      $(':is(.view-context__tile, .layer-card)[data-layer="space-missions"]'),
    ),
    launchesGroup: Boolean(
      $('.nearby-lists__layer[data-layer="rocket-launches"]'),
    ),
  });
  assert.deepEqual(shown(), {
    satellitesTile: false,
    launchesTile: true,
    missionsTile: false,
    launchesGroup: true,
  });
  await missionsOn(SEVEN);
  satellites.enabled = true;
  cards.publishInspectorRows(manager.getAll());
  await settle();
  assert.deepEqual(shown(), {
    satellitesTile: true,
    launchesTile: false,
    missionsTile: false,
    launchesGroup: false,
  });
  assert.ok(
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"]'),
    'other layers stay',
  );
  assert.equal(
    $('[data-count-layer="satellites"] .view-context__tile-on')?.dataset.on,
    'true',
  );
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await settle();
  assert.ok($('.view-context__block[data-layer="satellites"]'));
  assert.equal($('.view-context__block[data-layer="rocket-launches"]'), null);
  assert.ok($('.view-context__block[data-layer="flights"]'));
  cards.setView({ center: HERE, heightM: 40_000 });
  await settle();
  $('[data-row-key="flights:near01"]').click();
  await settle();
  assert.equal(cards.card?.identity.id, 'near01');
  assert.ok($('#entity-card .nearby-lists__layer[data-layer="satellites"]'));
  cards.clear();
  cards.setView({ center: HERE, heightM: 18_000_000 });
  missions.setEnabled(false);
  await settle();
  assert.ok(
    $('.view-context__block[data-layer="satellites"]'),
    'back when off',
  );
  assert.ok($('.view-context__block[data-layer="rocket-launches"]'));
});

test('showContextList for Space Missions is no list; a Context reveal brings Inspect and the list', async (t) => {
  const { $, missionsOn, pinia, cards } = fixture(t);
  await missionsOn(SEVEN);
  showContextList('space-missions');
  await settle();
  assert.equal(contextListsActive.value, false, 'not a list of the list tab');
  // On Pinned with a pick open, the reveal (voice, a direct turn-on, the
  // first-run start) brings Inspect with the pick kept, as any layer turned
  // on does; the list shows once the pick is let go.
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  $('.nearby-lists__row--nearest button').click();
  await settle();
  $('#context-tab-pinned').click();
  await settle();
  assert.equal($(LIST), null);
  document.dispatchEvent(new CustomEvent(CONTEXT_MISSIONS_EVENT));
  await settle();
  assert.equal($('#context-tab-inspect').getAttribute('aria-selected'), 'true');
  assert.equal(cards.card?.title, 'NEAR01', 'the pick stays');
  assert.ok($('#entity-card'), 'its card shows');
  assert.equal($(LIST), null);
  $('#entity-card .entity-card__close').click();
  await settle();
  assert.equal(cards.card, null);
  assert.ok($(LIST), 'the list shows');
});

test('opening Missions keeps a followed aircraft, train or ISS and Back restores its card', async (t) => {
  const pinia = applicationPinia();
  const { $, cards, missions, missionsOn } = fixture(t, { pinia });
  await missionsOn(SEVEN);

  const viewer = {};
  const { port, emit } = fakeCameraPort();
  let followTarget = null;
  const cameraMoves = [];
  const camera = {
    ...port,
    get followed() {
      return followTarget;
    },
    follow(target) {
      followTarget = target;
      emit('followChanged');
    },
    flyTo: () => cameraMoves.push('fly'),
    release: () => cameraMoves.push('release'),
  };
  const unbind = bindRenderer(viewer, {
    camera,
    canvas: { clientWidth: 1200, clientHeight: 800 },
    input: { on: () => () => {}, isPointerFree: () => true },
  });

  const flight = layerRow('flights', 'Live Flights', [
    { id: 'near01', icao24: 'near01', callsign: 'NEAR01', ...HERE },
  ]);
  const rail = layerRow('rail', 'Rail', [
    { id: 'rail:fixture:train01', name: 'Train 01', ...HERE },
  ]);
  const satellites = layerRow('satellites', 'Satellites', [
    { id: 'ISS', noradId: '25544', name: 'ISS', ...HERE, altitudeM: 416000 },
  ]);
  const releaseCalls = [];
  for (const row of [flight, satellites]) {
    row.module.stopTracking = ({ origin }) => {
      releaseCalls.push([row.id, origin]);
      stopFollowing(viewer);
    };
  }
  const layers = new Map(
    [flight, rail, satellites].map((row) => [row.id, row]),
  );
  const subscribers = new Set();
  let enabled = false;
  const manager = {
    layers,
    getAll: () => [...layers.values()],
    isEnabled: (id) => (id === 'rocket-launches' ? enabled : layers.has(id)),
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
  };
  const weatherTimers = new Set();
  const weather = Promise.withResolvers();
  let weatherSignal;
  const disconnect = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => manager,
    spotWeather: (_lat, _lon, { signal }) => {
      weatherSignal = signal;
      return weather.promise;
    },
    inspector: {
      counts: { update() {}, note() {}, stop() {} },
      weatherClock: {
        setTimeout(callback) {
          weatherTimers.add(callback);
          return callback;
        },
        clearTimeout(callback) {
          weatherTimers.delete(callback);
        },
      },
    },
  });
  emit('moveEnd');
  const roster = missions.roster;
  const missionLayer = {
    ...missions.layer,
    subscribePanel(listener) {
      listener({ roster, mission: null });
      return () => {};
    },
  };
  const shell = {
    services: { rocketLaunchesLayer: missionLayer },
    setPanelCollapsed() {},
    revealPanel() {},
  };
  StyleManager.prototype._initSpaceMissionsPanel.call(shell);
  shell._spaceMissionsControls.connect(manager);
  t.after(() => {
    shell._spaceMissionsControls.destroy();
    disconnect();
    unbind();
  });

  const noop = () => {};
  const missionContext = {
    state: { _viewer: viewer, _enabled: true, _lifecycleToken: 1 },
    services: {
      render: {},
      geometry: { getKeyholeGeometry: () => ({ radius: 350 }) },
    },
    parts: {
      rendering: { showMissions: noop, selectLaunchEntity: noop },
      orbitRendering: { syncMissionOrbitPrimitiveVisibility: noop },
      ingestion: { captureSatelliteDependency: noop },
    },
  };
  missionContext.parts.selection = createMissionSelection(missionContext);
  const missionEntry = createMissionLifecycle(missionContext).methods;
  async function revealMissions() {
    await missionEntry._enableBody();
    enabled = true;
    for (const listener of subscribers)
      listener({
        type: 'visibility',
        layerId: 'rocket-launches',
        enabled,
        origin: 'user',
      });
    await settle();
  }

  for (const [layerId, id] of [
    ['flights', 'near01'],
    ['rail', 'rail:fixture:train01'],
    ['satellites', '25544'],
  ]) {
    missionLayer.deselectMission();
    assert.ok(cards.select({ layerId, id }, { follow: false }));
    const selected = cards.card;
    const target = { key: selected.key };
    camera.follow(target);
    await settle();
    assert.ok(cards.isFollowing());
    $('#entity-card .entity-card__close').focus();
    const priorReleaseCount = releaseCalls.length;

    await revealMissions();
    assert.equal(followedOf(viewer), target, layerId);
    assert.equal(cards.card.key, selected.key, layerId);
    assert.ok(cards.isFollowing(), layerId);
    assert.equal($('#entity-card'), null, layerId);
    assert.ok($(LIST), layerId);
    assert.ok(
      cards.readViewContextShown(),
      'the roster keeps Inspector active',
    );
    const back = $('[data-missions-back]');
    assert.equal(back, document.activeElement, layerId);

    if (layerId === 'flights') {
      const timer = weatherTimers.values().next().value;
      assert.equal(typeof timer, 'function', 'the roster schedules weather');
      weatherTimers.delete(timer);
      timer();
      assert.ok(weatherSignal && !weatherSignal.aborted);
    }

    if (layerId === 'satellites') {
      rowButtons()[0].click();
      await settle();
      // The mission's card stands alone in Inspect, with Back to the ISS in
      // its own header.
      assert.ok($('#context-tab-view > #space-mission-panel'));
      assert.equal($(LIST), null);
      assert.equal($('#entity-card'), null);
      const cardBack = $(
        '#space-mission-panel .entity-card__back[data-missions-back]',
      );
      assert.ok(cardBack, 'ISS can return from the mission’s card');
      assert.equal(
        cardBack.querySelector('.entity-card__back-name').textContent,
        selected.title,
      );
      assert.equal(
        document.querySelectorAll('[data-missions-back]').length,
        1,
        'one Back',
      );
      assert.equal(followedOf(viewer), target);
      cardBack.click();
    } else back.click();
    await settle();
    if (layerId === 'satellites')
      assert.equal(
        missions.mission,
        null,
        'Back lets the mission go with the list',
      );
    assert.equal(
      $('#entity-card .entity-card__title').textContent,
      selected.title,
      layerId,
    );
    assert.equal(
      $('#entity-card .entity-card__close'),
      document.activeElement,
      layerId,
    );
    assert.equal(followedOf(viewer), target, layerId);
    assert.equal(releaseCalls.length, priorReleaseCount, layerId);
    assert.equal($(LIST), null, layerId);
    assert.equal(cards.readViewContextShown(), false, 'Back closes Inspector');
    if (layerId === 'flights') {
      assert.equal(weatherSignal.aborted, true, 'Back cancels pending weather');
      weather.resolve({ weather: { temperatureC: 21 } });
      await settle();
      assert.equal(cards.viewWeather?.reading ?? null, null);
    }

    $('#entity-card .entity-card__close').click();
    await settle();
    assert.equal(
      followedOf(viewer),
      null,
      `${layerId} can explicitly stop following`,
    );
  }
  assert.deepEqual(cameraMoves, []);
  assert.deepEqual(releaseCalls, [
    ['flights', 'user'],
    ['satellites', 'user'],
  ]);

  // The free camera still gets the standard opening flight.
  await missionEntry._enableBody();
  assert.equal(cameraMoves[0], 'fly');
});

test('a row opens its mission’s card in Inspect’s place; its close returns to the same page', async (t) => {
  const { $, cards, missionsOn, missionsWith, selected } = fixture(t);
  await missionsOn(TWELVE);
  $(`${LIST} [data-list-next]`).click();
  await settle();
  const originalPage = rowButtons().map((button) => button.dataset.listKey);
  const row = rowButtons()[2];
  assert.equal(row.dataset.listKey, 'm-2');
  const scroller = row.closest('.global-context-panel-inner');
  scroller.scrollTop = 125;
  row.focus();
  row.click();
  await settle();
  assert.equal(scroller.scrollTop, 0);
  assert.deepEqual(selected, [7], 'selected through the layer’s own command');
  const card = $('#context-tab-view > #space-mission-panel');
  assert.equal(card.hidden, false, 'its card, standing alone in Inspect');
  assert.equal($(LIST), null, 'in place of the list');
  assert.equal($('.view-context'), null, 'and of the rest of Inspect');
  assert.equal($('#entity-card'), null);
  assert.equal(
    card.querySelector('[data-mission-title]').textContent,
    'MISSION -2',
  );
  assert.ok(card.querySelector('dl.mission-card__rows'), 'its fact rows');
  // Nothing was open underneath: a close and no Back.
  assert.equal(card.querySelector('[data-missions-back]'), null);
  const close = card.querySelector('.entity-card__head [data-missions-close]');
  assert.equal(close.getAttribute('aria-label'), 'Close card');
  assert.equal(document.activeElement, close, 'focus goes with the card');
  // A catalogue update reschedules this mission while its card is open.
  const updated = rosterOf(TWELVE);
  const rescheduled = updated.entries.find((entry) => entry.id === 'm-2');
  rescheduled.launchAt = Date.now() + 60_000;
  await missionsWith(updated);
  close.click();
  await settle();
  assert.equal($('#space-mission-panel'), null);
  assert.ok($(LIST), 'the list is back');
  assert.equal(range(), '6–10 of 12', 'the same page');
  // The rescheduled mission left this page, so focus stays on the list.
  await until(() => document.activeElement?.closest(LIST));
  cards.setView({ center: HERE, heightM: 40_000, manualInputCount: 1 });
  await settle();
  assert.notDeepEqual(
    rowButtons().map((button) => button.dataset.listKey),
    originalPage,
    'a deliberate move allows the revised launch order',
  );
});

test('Esc in a mission’s card returns to the list; Esc on the list lets nothing go', async (t) => {
  const { $, missions, missionsOn } = fixture(t);
  await missionsOn(SEVEN);
  rowButtons()[0].focus();
  rowButtons()[0].click();
  await settle();
  const close = $('#space-mission-panel [data-missions-close]');
  const event = escKey(close);
  await settle();
  assert.equal(event.defaultPrevented, true);
  assert.equal(missions.mission, null);
  assert.ok($(LIST), 'the list is back');
  assert.equal(document.activeElement?.dataset?.listKey, 'm3');
  const again = escKey(rowButtons()[0]);
  await settle();
  assert.equal(again.defaultPrevented, false, 'nothing to let go');
  assert.ok($(LIST));
});

test('a mission picked on the globe shows its card in Inspect, over a pick, with Back to it', async (t) => {
  const { $, cards, missions, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  $('.nearby-lists__row--nearest button').click();
  await settle();
  assert.ok(cards.card, 'a flight is picked');
  await globePick('m24');
  assert.equal(cards.card?.title, 'NEAR01', 'the pick stays underneath');
  const card = $('#context-tab-view > #space-mission-panel');
  assert.equal(card.hidden, false);
  assert.equal($('#entity-card'), null);
  assert.equal($('.view-context'), null);
  assert.equal($('[data-mission-title]').textContent, 'MISSION 24');
  const back = card.querySelector(
    '.entity-card__head .entity-card__back[data-missions-back]',
  );
  assert.equal(back.getAttribute('aria-label'), 'Back to NEAR01');
  // Esc on the card's Back lets the mission go, focus on the pick's close.
  back.focus();
  const esc = escKey(back);
  await settle();
  assert.equal(esc.defaultPrevented, true);
  assert.equal(missions.mission, null);
  assert.ok(
    document.activeElement?.matches('#entity-card .entity-card__close'),
    'focus stays in Context',
  );
  await globePick('m24');
  const backAgain = $(
    '#space-mission-panel .entity-card__back[data-missions-back]',
  );
  backAgain.click();
  await settle();
  assert.equal(missions.mission, null);
  assert.equal($('#space-mission-panel'), null);
  assert.equal($('#entity-card .entity-card__title').textContent, 'NEAR01');
});

test('the mission’s pin saves one entry for it at its launch site, and opening it frames the pad during replay', async (t) => {
  const { $, cards, manager, missions, missionsOn, globePick, pinia } =
    fixture(t);
  const pins = usePinnedStore(pinia);
  const viewer = {};
  const { port } = fakeCameraPort();
  const flights = [];
  const unbind = bindRenderer(viewer, {
    camera: {
      ...port,
      flyTo: (pose) => flights.push(pose),
      flyToBounds: ({ center }) => flights.push(toLonLatH(center)),
    },
    input: { on: () => () => {}, isPointerFree: () => true },
  });
  const disconnect = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => manager,
  });
  t.after(() => {
    disconnect();
    unbind();
  });
  await missionsOn(SEVEN);
  const replayPose = {
    ...HERE,
    height: 50_000,
    heading: 1,
    pitch: -0.7,
    roll: 0,
  };
  cards.setView({ center: HERE, heightM: replayPose.height, pose: replayPose });
  await settle();
  const headerPin = () => $('.view-context__pin');
  const missionPin = () => $('[data-mission-pin]');
  assert.equal(headerPin().getAttribute('aria-label'), 'Pin this view');
  await globePick('m24');
  const selected = { ...missions.mission, site: 'SLC-40' };
  missions.publish({
    roster: missions.roster,
    mission: { ...selected, replay: { ...selected.replay, active: true } },
  });
  await settle();
  // The mission's card stands alone: its Pin is the only pin control.
  assert.equal(headerPin(), null);
  assert.equal(document.querySelectorAll('[data-mission-pin]').length, 1);
  missionPin().click();
  await settle();
  assert.equal(pins.pins.length, 1);
  assert.equal(pins.pins[0].kind, 'place');
  assert.equal(pins.pins[0].title, 'MISSION 24');
  assert.equal(pins.pins[0].identity.place.layer, 'rocket-launches');
  assert.equal(pins.pins[0].identity.place.missionId, 'm24');
  assert.equal(missionPin().getAttribute('aria-pressed'), 'true');

  // The camera moves again while the selected replay is in orbit.
  const orbit = { lat: 1.5, lon: -36, height: 400_000 };
  cards.setView({ center: orbit, heightM: orbit.height, pose: orbit });
  await settle();
  assert.equal(missionPin().getAttribute('aria-pressed'), 'true');
  assert.equal(pins.pins.length, 1);
  pins.show('pinned');
  await settle();
  $('.pinned-grid__open').click();
  await settle();
  assert.equal(cards.card?.title, 'MISSION 24');
  assert.equal(flights.length, 1);
  assert.ok(Math.abs(flights[0].lat - selected.lat) < 1e-6);
  assert.ok(Math.abs(flights[0].lon - selected.lon) < 1e-6);
});

test('with a mission set aside by the Inspect overview, the heading pin saves the view', async (t) => {
  const { $, cards, missions, missionsOn, globePick, pinia } = fixture(t);
  cards.setView({
    center: HERE,
    heightM: 40_000,
    pose: { ...HERE, height: 40_000 },
  });
  await missionsOn(SEVEN);
  await globePick('m24');
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  const pin = $('.view-context__pin');
  assert.equal(pin.getAttribute('aria-label'), 'Pin this view');
  pin.click();
  await settle();
  const { pins } = usePinnedStore(pinia);
  assert.equal(pins.length, 1);
  assert.equal(pins[0].kind, 'view');
  assert.equal(
    pins.some((entry) => entry.identity?.place?.missionId === 'm24'),
    false,
  );
});

test('the list goes when Missions turns off, its card too', async (t) => {
  const { $, missions, missionsOn } = fixture(t);
  await missionsOn(SEVEN);
  rowButtons()[0].click();
  await settle();
  assert.ok($('#space-mission-panel'));
  missions.setEnabled(false);
  await settle();
  assert.equal($('#space-mission-panel'), null);
  assert.equal($(LIST), null);
});

test('the minute clock runs only while the list has missions', async (t) => {
  const live = new Set();
  const { setInterval: set, clearInterval: clear } = globalThis;
  globalThis.setInterval = (fn, ms, ...rest) => {
    const id = set(fn, ms, ...rest);
    if (ms === 60_000) live.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    live.delete(id);
    return clear(id);
  };
  t.after(() => {
    globalThis.setInterval = set;
    globalThis.clearInterval = clear;
  });
  const { $, cards, missions, missionsOn } = fixture(t);
  await settle();
  assert.equal(live.size, 0, 'Missions off');
  await missionsOn(SEVEN);
  assert.equal(live.size, 1, 'listing');
  $('.nearby-lists__row--nearest button').click();
  await settle();
  assert.equal(live.size, 0, 'a pick hides the list');
  cards.clear();
  await settle();
  assert.equal(live.size, 1);
  missions.setEnabled(false);
  await settle();
  assert.equal(live.size, 0, 'Missions turned off');
});

test('hovering or focusing a row previews its mission on the globe, as the roster did', async (t) => {
  const { missionsOn, previews } = fixture(t);
  await missionsOn(SEVEN);
  const [first, second] = rowButtons();
  // MISSION 3 is the roster's fifth entry, MISSION 24 its second.
  first.dispatchEvent(new MouseEvent('mouseenter'));
  first.dispatchEvent(new MouseEvent('mousemove'));
  first.dispatchEvent(new MouseEvent('mouseleave'));
  first.focus();
  second.focus();
  assert.deepEqual(previews, [
    ['pointer-enter', 4],
    ['pointer-leave'],
    ['focus', 4],
    ['blur', 1],
    ['focus', 1],
  ]);
  // A changed roster: the row under a still pointer takes the preview back
  // on its next movement, once.
  previews.length = 0;
  await missionsOn([...SEVEN, 500]);
  const row = rowButtons()[0];
  row.dispatchEvent(new MouseEvent('mousemove'));
  row.dispatchEvent(new MouseEvent('mousemove'));
  assert.deepEqual(
    previews.filter(([name]) => name === 'pointer-enter'),
    [['pointer-enter', 4]],
  );
});

test('closing Context releases an outstanding mission preview', async (t) => {
  const { missionsOn, previews } = fixture(t);
  await missionsOn(SEVEN);
  rowButtons()[0].dispatchEvent(new MouseEvent('mouseenter'));
  document.querySelector('#global-context-panel .panel-collapse-btn').click();
  await settle();
  assert.equal(document.querySelector('.nearby-missions'), null);
  assert.deepEqual(previews.slice(-2), [['pointer-enter', 4], ['reset']]);
});

test('the overlay QA script’s mission selector finds the first row', async (t) => {
  const { $, missionsOn } = fixture(t);
  await missionsOn(SEVEN);
  const script = readFileSync(
    new URL('../../scripts/qa-overlay-baseline.mjs', import.meta.url),
    'utf8',
  );
  const body = script.slice(script.indexOf('async function prepareMission'));
  const selector = body.match(/querySelector\('([^']+)'\)/)[1];
  assert.ok(rowButtons()[0], 'the list has a first row');
  assert.ok($(selector) === rowButtons()[0], selector);
});

test('a roster refresh keeps the preview of a row that keeps focus', async (t) => {
  const { missionsOn, previews } = fixture(t);
  await missionsOn(SEVEN);
  const row = rowButtons()[0];
  const key = row.dataset.listKey;
  row.focus();
  previews.length = 0;
  await missionsOn([...SEVEN, 500]);
  const kept = rowButtons().find((button) => button.dataset.listKey === key);
  assert.ok(kept === document.activeElement, 'the row keeps focus');
  const focuses = previews.filter(([name]) => name === 'focus');
  assert.equal(focuses.length, 1);
});

test("a mission opened from an item's Nearby row takes focus and gives it back to the row", async (t) => {
  const { $, missions, manager, missionsOn } = fixture(t);
  manager.layers.get('rocket-launches').records = [
    { id: 'm24', name: 'MISSION 24', lat: 30.28, lon: -97.75 },
  ];
  await missionsOn(SEVEN);
  $('[data-row-layer="flights"]').click();
  await settle();
  const row = $(
    '#entity-card [data-row-key][data-row-layer="rocket-launches"]',
  );
  const key = row.dataset.rowKey;
  row.focus();
  row.click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  assert.ok(
    document.activeElement.matches(
      '[data-missions-back], [data-missions-close]',
    ),
  );
  document.activeElement.click();
  await settle();
  await until(
    () =>
      missions.mission === null &&
      document.activeElement.dataset.rowKey === key,
  );
});

test("the Context search narrows a mission card's fact rows and names the mission", async (t) => {
  const { $, missions, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  $('[data-row-layer="flights"]').click();
  await settle();
  await globePick('m24');
  missions.publish({
    roster: missions.roster,
    mission: {
      ...missions.mission,
      payloads: [
        { name: 'Sat A', type: 'Comms' },
        { name: 'Sat B', type: 'Imaging' },
      ],
      stages: [{ name: 'Stage one' }],
    },
  });
  contextSearchOpen.value = true;
  contextSearchText.value = 'imaging';
  await nextTick();
  assert.deepEqual(
    [
      ...document.querySelectorAll(
        '#space-mission-panel dl.mission-card__rows > div',
      ),
    ].map((row) => row.textContent),
    ['PAYLOADSat B · Imaging'],
  );
  assert.equal(
    $('.context-search__input').placeholder,
    'Search MISSION 24 and nearby',
  );
});

test('a nearby item opened from a standalone mission has Back to the mission', async (t) => {
  const { $, cards, missions, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  await globePick('m24');
  missions.publish({
    roster: missions.roster,
    mission: { ...missions.mission, ...HERE },
  });
  await settle();
  $(
    '#space-mission-panel [data-row-key]:not([data-row-layer="rocket-launches"])',
  ).click();
  await settle();
  assert.equal(missions.mission, null);
  assert.equal(cards.backTo?.title, 'MISSION 24');
  const back = $('#entity-card .entity-card__back');
  assert.equal(back.getAttribute('aria-label'), 'Back to MISSION 24');
  back.focus();
  back.click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  assert.ok($('#space-mission-panel').contains(document.activeElement));
});

// Move the shown mission onto HERE, so its Nearby lists the items there.
const missionAtHere = (missions, extra = {}) =>
  missions.publish({
    roster: missions.roster,
    mission: { ...missions.mission, ...HERE, ...extra },
  });

test('Back to a mission whose layer is off keeps the current card', async (t) => {
  const { $, cards, missions, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  await globePick('m24');
  missionAtHere(missions);
  await settle();
  $(
    '#space-mission-panel [data-row-key]:not([data-row-layer="rocket-launches"])',
  ).click();
  await settle();
  assert.equal(cards.backTo?.title, 'MISSION 24');
  const flightKey = cards.card?.key;
  assert.ok(flightKey);
  // Missions goes off: the real layer ignores selectMissionAt once disabled.
  const layer = missions.layer;
  const select = layer.selectMissionAt;
  layer.selectMissionAt = (index) => {
    if (missions.enabled) select(index);
  };
  missions.setEnabled(false);
  missions.publish({ roster: missions.roster, mission: null });
  await settle();
  const ok = cards.back();
  await settle();
  assert.equal(ok, false, 'Back to a mission whose layer is off fails');
  assert.equal(
    cards.card?.key,
    flightKey,
    'a failed Back keeps the current card',
  );
  assert.equal(missions.mission ?? null, null, 'no mission is shown');
});

test("a mission opened from a card's Nearby keeps the follow", async (t) => {
  const { $, missions, manager, missionsOn } = fixture(t);
  manager.layers.get('rocket-launches').records = [
    { id: 'm24', name: 'MISSION 24', lat: 30.28, lon: -97.75 },
  ];
  await missionsOn(SEVEN);
  $('[data-row-layer="flights"]').click();
  await settle();
  const asked = [];
  const select = missions.layer.selectMissionAt;
  missions.layer.selectMissionAt = (index, options) => {
    asked.push(options);
    return select(index, options);
  };
  $('#entity-card [data-row-key][data-row-layer="rocket-launches"]').click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  assert.deepEqual(asked, [{ keepFollow: true }]);
});

test("Back from a mission opened from a card's Nearby restores its More details and scroll", async (t) => {
  const { $, cards, missions, manager, missionsOn } = fixture(t);
  manager.layers.get('rocket-launches').records = [
    { id: 'm24', name: 'MISSION 24', lat: 30.28, lon: -97.75 },
  ];
  await missionsOn(SEVEN);
  $('[data-row-layer="flights"]').click();
  await settle();
  const more = $('#entity-card .entity-card__more');
  const scroller = $('#entity-card').closest('.global-context-panel-inner');
  assert.ok(more, 'the flight card has More details');
  more.open = true;
  scroller.scrollTop = 140;
  const saved = {
    moreOpen: Boolean($('#entity-card .entity-card__more')?.open),
    scrollTop: scroller.scrollTop,
  };
  $('#entity-card [data-row-key][data-row-layer="rocket-launches"]').click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  $('#space-mission-panel [data-missions-back]').click();
  await settle();
  await until(
    () =>
      $('#entity-card .entity-card__more')?.open &&
      $('#entity-card')?.closest('.global-context-panel-inner')?.scrollTop ===
        saved.scrollTop,
  );
  const after = {
    moreOpen: Boolean($('#entity-card .entity-card__more')?.open),
    scrollTop: $('#entity-card')?.closest('.global-context-panel-inner')
      ?.scrollTop,
  };
  assert.equal(cards.card?.title, 'NEAR01');
  const restored = $('#entity-card .entity-card__more');
  assert.ok(restored, 'More details is back');
  assert.equal(restored.open, true, 'and open');
  assert.deepEqual(after, saved, 'Back restores More details and scroll');
});

test("a mission picked from the list over another takes focus, and its close does not return to the first mission's row", async (t) => {
  const { $, missions, missionsOn } = fixture(t);
  await missionsOn(SEVEN);
  const a = rowButtons().find((button) => button.dataset.listKey === 'm24');
  a.focus();
  a.click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await settle();
  const b = rowButtons().find((button) => button.dataset.listKey === 'm3');
  assert.ok(b, 'the list shows over the first mission');
  b.focus();
  b.click();
  await settle();
  await until(() => document.activeElement?.closest?.('#space-mission-panel'));
  assert.equal(missions.mission?.id, 'm3');
  assert.ok(
    document.activeElement?.closest?.('#space-mission-panel'),
    "focus enters the second mission's card",
  );
  const close = $('#space-mission-panel [data-missions-close]');
  close.focus();
  close.click();
  await nextTick();
  await until(() => document.activeElement?.dataset?.listKey);
  assert.equal(
    document.activeElement?.dataset?.listKey,
    'm3',
    'closing the second mission returns focus to the row it was opened from',
  );
});

test('a station picked on the globe over a standalone mission shows the Inspect lists', async (t) => {
  const { $, cards, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  $('.nearby-lists__row--nearest button').click();
  await settle();
  assert.ok(cards.card);
  await globePick('m24');
  assert.ok(cards.card, 'the flight card stays under the mission');
  document.dispatchEvent(
    new CustomEvent('gev:radio-selected', { detail: { stationId: 'x' } }),
  );
  await settle();
  assert.ok(
    $('.view-context'),
    'the Inspect lists (Radio, Cameras) show after the station pick',
  );
});

test('an implicit Nearby request over a standalone mission shows the Inspect lists', async (t) => {
  const { $, missionsOn, globePick } = fixture(t);
  await missionsOn(SEVEN);
  $('.nearby-lists__row--nearest button').click();
  await settle();
  await globePick('m24');
  document.dispatchEvent(new CustomEvent(CONTEXT_NEARBY_EVENT));
  await settle();
  assert.ok(
    $('.view-context'),
    'the Inspect lists show after the assistant opens a nearby panel',
  );
});

test("Esc in a mission opened from another mission's Nearby returns to the first", async (t) => {
  const { $, missions, manager, missionsOn } = fixture(t);
  manager.layers.get('rocket-launches').records = [
    { id: 'm3', name: 'MISSION 3', lat: 30.28, lon: -97.75 },
  ];
  await missionsOn(SEVEN);
  const rosterRow = rowButtons().find((b) => b.dataset.listKey === 'm24');
  rosterRow.focus();
  rosterRow.click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  missionAtHere(missions);
  await settle();
  const row = $(
    '#space-mission-panel [data-row-key][data-row-layer="rocket-launches"]',
  );
  row.focus();
  row.click();
  await settle();
  assert.equal(missions.mission?.id, 'm3');
  assert.ok(
    document.activeElement?.closest?.('#space-mission-panel'),
    'focus lands on the new mission card',
  );
  escKey(document.activeElement);
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  assert.ok(
    document.activeElement?.closest?.('#space-mission-panel'),
    'focus stays in the mission card',
  );
});

test('a pinned launch site leaves its own mission out of Nearby', async (t) => {
  const { $, cards, missions, manager, missionsOn } = fixture(t);
  manager.layers.get('rocket-launches').records = [
    { id: 'm24', name: 'MISSION 24', lat: HERE.lat, lon: HERE.lon },
    { id: 'm3', name: 'MISSION 3', lat: HERE.lat, lon: HERE.lon },
  ];
  await missionsOn(SEVEN);
  const pin = missionSitePin({ id: 'm24', title: 'MISSION 24', ...HERE });
  cards.open(pin.identity, { fromPin: true });
  await settle();
  const close = $('#space-mission-panel [data-missions-close]');
  if (close) close.click();
  else missions.layer.deselectMission();
  await settle();
  const keys = [
    ...document.querySelectorAll(
      '#entity-card [data-row-layer="rocket-launches"]',
    ),
  ].map((button) => button.dataset.rowKey);
  assert.ok(
    !keys.some((key) => key.endsWith(':m24')),
    'the pinned mission is not in its own Nearby',
  );
  assert.ok(
    keys.some((key) => key.endsWith(':m3')),
    'another mission at the same pad stays',
  );
});

test('a pinned mission opened from the keyboard takes focus into its card', async (t) => {
  const { $, manager, missions, missionsOn, globePick, pinia } = fixture(t);
  const pins = usePinnedStore(pinia);
  const viewer = {};
  const { port } = fakeCameraPort();
  const unbind = bindRenderer(viewer, {
    camera: { ...port, flyTo() {}, flyToBounds() {} },
    input: { on: () => () => {}, isPointerFree: () => true },
  });
  const disconnect = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => manager,
  });
  t.after(() => {
    disconnect();
    unbind();
  });
  await missionsOn(SEVEN);
  await globePick('m24');
  $('[data-mission-pin]').click();
  await settle();
  assert.equal(pins.pins.length, 1);
  $('#space-mission-panel [data-missions-close]').click();
  await settle();
  await until(() => missions.mission === null);
  pins.show('pinned');
  await settle();
  const tile = $('.pinned-grid__open');
  tile.focus();
  assert.equal(document.activeElement, tile);
  // A keyboard activation: a click with no pointer detail.
  tile.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await settle();
  await until(() => document.activeElement?.closest?.('#space-mission-panel'));
  assert.equal(missions.mission?.id, 'm24');
  assert.ok(
    document.activeElement?.closest?.('#space-mission-panel'),
    'focus moves into the mission card',
  );
});

test('focus the user moved after a mission closed stays where it is', async (t) => {
  const { $, missions, missionsOn, missionsWith } = fixture(t);
  await missionsOn(TWELVE);
  $(`${LIST} [data-list-next]`).click();
  await settle();
  const row = rowButtons()[2];
  assert.equal(row.dataset.listKey, 'm-2');
  row.focus();
  row.click();
  await settle();
  const close = $('#space-mission-panel [data-missions-close]');
  assert.equal(document.activeElement, close);
  // The roster drops the row's mission while its card is open.
  const updated = rosterOf(TWELVE);
  const gone = updated.entries.find((e) => e.id === row.dataset.listKey);
  gone.launchAt = Date.now() + 60_000;
  await missionsWith(updated);
  // ContextView looks for the row again every 16 ms for up to 10 frames:
  // those frames run on mock time.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  close.click();
  await nextTick();
  // Focus lands on the list first, the row having moved off the page.
  await until(() => {
    const active = document.activeElement;
    return (
      active &&
      active !== document.body &&
      active.isConnected &&
      !active.closest('#space-mission-panel')
    );
  });
  // The user moves on during the wait, e.g. to the pager.
  const chosen = $(`${LIST} [data-list-prev]`) ?? $(`${LIST} [data-list-next]`);
  assert.ok(chosen, 'a pager control');
  chosen.focus();
  assert.equal(document.activeElement, chosen);
  for (let frame = 0; frame < 16; frame += 1) {
    t.mock.timers.tick(16);
    await turns(1);
  }
  assert.equal(missions.mission, null);
  const active = document.activeElement;
  assert.ok(active === chosen, 'focus stays on the control the user chose');
});
