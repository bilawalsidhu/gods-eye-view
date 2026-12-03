import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import { resetContextLists } from './contextLists.js';
import { closeContextSearch, contextSearchText } from './contextSearch.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';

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
  let roster = null;
  missions.connect({
    selectMissionAt(index) {
      missions.publish({ roster, mission: missionView(roster.entries[index]) });
    },
    deselectMission: () => missions.publish({ roster, mission: null }),
    rosterReset() {},
    rosterPointerEnter() {},
    rosterPointerLeave() {},
    rosterFocus() {},
    rosterBlur() {},
  });
  const missionsWith = async (next) => {
    roster = next;
    missions.setEnabled(true);
    missions.publish({ roster, mission: missions.mission });
    await settle();
  };
  const missionsOn = (hours, providers) =>
    missionsWith(rosterOf(hours, providers));
  const $ = (selector) => document.querySelector(selector);
  return {
    $,
    manager,
    missions,
    missionsOn,
    missionsWith,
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
// Seven missions, in no time order: three upcoming, four past.
const SEVEN = [-48, 24, -1, 240, 3, -120, -480];
// Twelve, for three pages of five.
const TWELVE = [1, 2, 3, 4, 5, 6, -1, -2, -3, -4, -5, -6];

test('opening a mission from another mission’s Nearby moves focus into the new card', async (t) => {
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
  missions.publish({
    roster: missions.roster,
    mission: { ...missions.mission, ...HERE },
  });
  await settle();
  const row = $(
    '#space-mission-panel [data-row-key][data-row-layer="rocket-launches"]',
  );
  assert.ok(row, 'B listed in A Nearby');
  row.focus();
  assert.equal(document.activeElement, row);
  row.click();
  await settle();
  assert.equal(missions.mission?.id, 'm3');
  const active = document.activeElement;
  assert.ok(
    active?.closest?.('#space-mission-panel'),
    'focus lands on the new mission card',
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
  close.click();
  await nextTick();
  await new Promise((r) => setTimeout(r, 20));
  // The user moves on during the wait, e.g. to the pager.
  const chosen = $(`${LIST} [data-list-prev]`) ?? $(`${LIST} [data-list-next]`);
  assert.ok(chosen, 'a pager control');
  chosen.focus();
  assert.equal(document.activeElement, chosen);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(missions.mission, null);
  const active = document.activeElement;
  assert.ok(active === chosen, 'focus stays on the control the user chose');
});
