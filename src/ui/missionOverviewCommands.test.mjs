import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import { placeIdentity } from './placeCard.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { createGevActionRunner } from '../voice/gevActions.js';
import {
  fakeVoiceViewer,
  withVisibilityIntent,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';

installVoiceWindow();
const MISSIONS = [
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
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await nextTick();
    await new Promise((r) => setImmediate(r));
  }
};

function fixture(t) {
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
  const manager = {
    layers: new Map(),
    isEnabled: () => false,
    getAll: () => [],
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
    pick: () => false,
    letGo() {},
    ask() {},
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  t.after(() => {
    cards.connect(null);
    chrome.detach(owner);
    app.unmount();
    globalThis.fetch = realFetch;
  });
  const missions = useSpaceMissionsStore(pinia);
  let roster = null;
  let selected = null;
  const view = (m) =>
    m && {
      ...m,
      scrollRequest: 1,
      replay: { available: false, active: false },
      payloads: [],
      stages: [],
      facts: [],
    };
  const layer = {
    selectMissionAt(index) {
      selected = MISSIONS[index];
      missions.publish({ roster, mission: view(selected) });
    },
    deselectMission() {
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
  const setRoster = (entries) => {
    roster = { count: String(entries.length), entries };
    missions.publish({ roster, mission: view(selected) });
  };
  const runner = createGevActionRunner({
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
  return { cards, missions, layer, setRoster, runner };
}
const entries = (n = 2) =>
  MISSIONS.slice(0, n).map((m, index) => ({
    id: m.id,
    index,
    label: m.title,
    ariaLabel: m.title,
    provider: 'SpaceX',
    color: '#fff',
  }));
const $ = (s) => document.querySelector(s);

test('explicit mission roster over an unfollowed place card', async (t) => {
  const { missions, cards, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  cards.select(
    placeIdentity({ name: 'Cape', lat: 28.4, lon: -80.6, from: 'spot' }),
  );
  await settle();
  assert.ok($('#entity-card'), 'precondition: place card shown');
  const result = await runner('set_panel_open', {
    panelId: 'space-missions-panel',
    open: true,
  });
  await settle();
  assert.equal(result.ok, true, `tool reports success: ${result.say}`);
  assert.ok($('.nearby-missions'), 'roster visible after a success reply');
});

test('explicit mission roster over a standalone mission card', async (t) => {
  const { missions, layer, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  const result = await runner('set_panel_open', {
    panelId: 'space-missions-panel',
    open: true,
  });
  await settle();
  assert.equal(result.ok, true, `tool reports success: ${result.say}`);
  assert.ok($('.nearby-missions'), 'roster visible after a success reply');
});

test('nearby over standalone mission: success reply means Nearby is visible', async (t) => {
  const { missions, layer, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  assert.ok(
    $('#space-mission-panel'),
    'precondition: standalone mission shown',
  );
  const result = await runner('set_context_mode', { mode: 'nearby' });
  await settle();
  assert.equal(result.ok, true, 'tool reports success');
  assert.equal(
    Boolean($('#space-mission-panel')),
    false,
    'mission card no longer covers Nearby',
  );
});
