// A pinned view opened over a mission's card keeps that mission's Back
// history: returning from the view, the mission still goes Back to the one
// it was opened from (over happy-dom).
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

const missionAtHere = (missions, extra = {}) =>
  missions.publish({
    roster: missions.roster,
    mission: { ...missions.mission, ...HERE, ...extra },
  });

test("a pinned view opened over mission B keeps B's Back to A", async (t) => {
  const { $, cards, manager, missions, missionsOn, pinia } = fixture(t);
  const pins = usePinnedStore(pinia);
  cards.setView({
    center: HERE,
    heightM: 40_000,
    pose: { ...HERE, height: 40_000 },
  });
  manager.layers.get('rocket-launches').records = [
    { id: 'm3', name: 'MISSION 3', lat: 30.28, lon: -97.75 },
  ];
  await missionsOn(SEVEN);
  await settle();
  $('.view-context__pin').click();
  await settle();
  assert.equal(pins.pins.length, 1);
  const rosterRow = rowButtons().find((b) => b.dataset.listKey === 'm24');
  rosterRow.click();
  await settle();
  assert.equal(missions.mission?.id, 'm24');
  missionAtHere(missions);
  await settle();
  $(
    '#space-mission-panel [data-row-key][data-row-layer="rocket-launches"]',
  ).click();
  await settle();
  assert.equal(missions.mission?.id, 'm3');
  assert.equal(
    cards.backTo?.title,
    'MISSION 24',
    'B offers Back to A before the pinned view',
  );
  pins.show('pinned');
  await settle();
  $('.pinned-grid__open').click();
  await settle();
  const aside = $('#context-tab-view > [data-missions-back]');
  assert.ok(aside, 'the overview offers Back to B');
  aside.click();
  await settle();
  assert.equal(missions.mission?.id, 'm3');
  assert.equal(
    cards.backTo?.title,
    'MISSION 24',
    'after the pinned view, B still offers Back to A',
  );
  escKey(document.activeElement ?? document.body);
  await settle();
  assert.equal(missions.mission?.id, 'm24', 'Escape returns to A');
});
