// src/testSupport/missionContext.mjs — ContextView mounted over happy-dom
// with a fake launches layer of two missions, for the mission card tests.
import './registerDom.mjs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from '../ui/views/ContextView.vue';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { usePanelChromeStore } from '../ui/stores/panelChrome.js';
import { useSpaceMissionsStore } from '../ui/stores/spaceMissions.js';
import { resetListCardMemory } from '../ui/kit/ContextListCard.vue';
import { createGevActionRunner } from '../voice/gevActions.js';
import { fakeVoiceViewer, withVisibilityIntent } from './voiceRunnerFakes.mjs';

export const MISSIONS = [
  {
    id: 'mission-a',
    title: 'Mission A',
    lat: 28.56,
    lon: -80.58,
    site: 'SLC-40',
  },
  {
    id: 'mission-b',
    title: 'Mission B',
    lat: 34.63,
    lon: -120.61,
    site: 'SLC-4E',
  },
];

export const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await nextTick();
    await new Promise((r) => setImmediate(r));
  }
};

const layerRow = (id, name, records, extra = {}) => {
  const row = {
    id,
    name,
    enabled: true,
    records,
    stats: { count: records.length, lastUpdate: Date.now() },
  };
  row.module = { getAnalystRecords: () => row.records, ...extra };
  return row;
};

// The first `n` missions as roster entries.
export const entries = (n = 2) =>
  MISSIONS.slice(0, n).map((m, index) => ({
    id: m.id,
    index,
    label: m.title,
    ariaLabel: m.title,
    provider: 'SpaceX',
    color: '#fff',
  }));

// With `layers`, an aircraft and an ALPR camera near the first pad are on
// and the aircraft can be followed; `extraModules` adds commands to a layer's
// module by layer id. With `voice`, `runner` runs assistant tools.
export function fixture(
  t,
  { layers = false, extraModules = {}, voice = false } = {},
) {
  resetListCardMemory();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  app.mount(host);
  const owner = chrome.connect({});
  const rows = layers
    ? [
        layerRow('flights', 'Live Flights', [
          {
            id: 'ual1',
            icao24: 'ual1',
            callsign: 'UAL1',
            lat: 28.6,
            lon: -80.6,
            altitudeM: 9000,
          },
        ]),
        layerRow(
          'alpr-cameras',
          'Mapped ALPR',
          [{ id: 'cam1', name: 'Cam 1', lat: 28.45, lon: -80.6 }],
          extraModules['alpr-cameras'],
        ),
      ]
    : [];
  const manager = {
    layers: new Map(rows.map((r) => [r.id, r])),
    isEnabled: (id) => rows.some((r) => r.id === id),
    getAll: () => rows,
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    previews: () => null,
    canFollow: () => layers,
    follow(card) {
      if (layers) cards.following = card.key;
    },
    unfollow() {
      if (layers) cards.following = null;
    },
    letGo() {
      if (layers) cards.following = null;
    },
    flyTo() {},
    pick: () => false,
    ask() {},
  });
  if (layers) cards.publishInspectorRows(rows);
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  t.after(() => {
    cards.connect(null);
    chrome.detach(owner);
    app.unmount();
    globalThis.fetch = realFetch;
  });
  const missions = useSpaceMissionsStore(pinia);
  const calls = [];
  let roster = null;
  let selected = null;
  let scrollRequest = 0;
  const view = (m) =>
    m && {
      ...m,
      scrollRequest,
      replay: { available: false, active: false },
      payloads: [],
      stages: [],
      facts: [],
    };
  const layer = {
    selectMissionAt(index) {
      calls.push(['select', index]);
      scrollRequest++;
      selected = MISSIONS[index];
      missions.publish({ roster, mission: view(selected) });
    },
    deselectMission() {
      calls.push(['deselect']);
      selected = null;
      missions.publish({ roster, mission: null });
    },
    holdEntryFlight() {},
    focusSelectedLaunchSite() {},
    startSelectedReplay() {},
    toggleReplayPause() {},
    cancelReplay() {},
    setReplaySpeed() {},
    rosterReset() {},
    rosterPointerEnter() {},
    rosterPointerLeave() {},
    rosterFocus() {},
    rosterBlur() {},
  };
  missions.connect(layer);
  const setRoster = (next) => {
    roster = { count: String(next.length), entries: next };
    missions.publish({ roster, mission: view(selected) });
  };
  const runner = voice ? voiceRunner() : null;
  return { cards, missions, layer, calls, setRoster, runner };
}

function voiceRunner() {
  return createGevActionRunner({
    viewer: (() => {
      const canvas = { addEventListener() {}, removeEventListener() {} };
      return fakeVoiceViewer({ canvas, scene: { canvas } });
    })(),
    styleManager: {
      getContextModeState: () => ({ mode: null, active: false }),
      getCockpitState: () => ({ active: false }),
      setPanelCollapsed() {},
      revealPanel() {},
      async setContextMode(mode) {
        return { ok: true, mode };
      },
    },
    dataManager: withVisibilityIntent({
      layers: new Map([
        [
          'rocket-launches',
          { module: { id: 'rocket-launches', name: 'Space Missions' } },
        ],
      ]),
      getAll: () => [
        { id: 'rocket-launches', name: 'Space Missions', enabled: true },
      ],
      isEnabled: (id) => id === 'rocket-launches',
      isEffectivelyEnabled: (id) => id === 'rocket-launches',
      async setEnabled() {
        return true;
      },
    }),
  });
}
