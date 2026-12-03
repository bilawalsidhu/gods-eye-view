import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import { missionSitePin, placeIdentity } from './placeCard.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';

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
  };
  missions.connect(layer);
  const setRoster = (entries) => {
    roster = { count: String(entries.length), entries };
    missions.publish({ roster, mission: view(selected) });
  };
  return { cards, missions, layer, calls, setRoster };
}
const entries = (n = 2) =>
  MISSIONS.slice(0, n).map((m, index) => ({ id: m.id, index, label: m.title }));

test('opening a mission pin with Space Missions on and no mission selected keeps that mission', async (t) => {
  const { cards, missions, calls, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  await settle();
  cards.open(missionSitePin(MISSIONS[0]).identity, { fromPin: true });
  await settle();
  assert.equal(
    missions.mission?.id,
    'mission-a',
    `calls: ${JSON.stringify(calls)}`,
  );
});

test('reopening the selected mission own pin keeps the mission', async (t) => {
  const { cards, missions, layer, calls, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  cards.open(missionSitePin(MISSIONS[0]).identity, { fromPin: true });
  await settle();
  assert.equal(
    missions.mission?.id,
    'mission-a',
    `calls: ${JSON.stringify(calls)}`,
  );
});

test('opening pin B while mission A is selected opens B', async (t) => {
  const { cards, missions, layer, calls, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  cards.open(missionSitePin(MISSIONS[1]).identity, { fromPin: true });
  await settle();
  assert.equal(
    missions.mission?.id,
    'mission-b',
    `calls: ${JSON.stringify(calls)}`,
  );
});

test('a roster republish does not reopen a mission the user closed', async (t) => {
  const { cards, missions, layer, calls, setRoster } = fixture(t);
  cards.open(missionSitePin(MISSIONS[0]).identity, { fromPin: true });
  await settle();
  missions.setEnabled(true);
  setRoster(entries(1));
  await settle();
  assert.equal(
    missions.mission?.id,
    'mission-a',
    'restored once the layer is on',
  );
  layer.deselectMission();
  await settle();
  assert.equal(
    cards.card?.place?.missionId,
    'mission-a',
    'pinned place still selected',
  );
  setRoster(entries(1).map((e) => ({ ...e, label: 'RESCHEDULED' })));
  await settle();
  const sameLength = missions.mission?.id ?? null;
  setRoster(entries(2));
  await settle();
  assert.equal(
    missions.mission,
    null,
    `same-length republish reopened: ${sameLength}; calls: ${JSON.stringify(calls)}`,
  );
});

test("a mission opened from another mission's Nearby list has Back to the first", async (t) => {
  const { missions, cards, layer, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  const scroller = document.querySelector('.global-context-panel-inner');
  assert.ok(scroller);
  scroller.scrollTop = 120;
  cards.open(
    { layerId: 'rocket-launches', id: 'mission-b' },
    { fromCard: true },
  );
  await settle();
  assert.equal(missions.mission.id, 'mission-b');
  assert.equal(cards.backTo?.key, 'rocket-launches:mission-b');
  const back = document.querySelector(
    '#space-mission-panel [data-missions-back]',
  );
  assert.match(back.textContent, /Mission A/);
  back.click();
  await settle();
  assert.equal(missions.mission.id, 'mission-a');
  assert.equal(scroller.scrollTop, 120);
});

for (const covered of [false, true]) {
  test(
    covered
      ? 'Back to a mission restores the card it covered'
      : 'Back to a roster mission leaves no card under it',
    async (t) => {
      const { missions, cards, layer, setRoster } = fixture(t);
      missions.setEnabled(true);
      setRoster(entries());
      if (covered) {
        cards.select(
          placeIdentity({ name: 'Cape', lat: 28.4, lon: -80.6, from: 'spot' }),
        );
        await settle();
      }
      const under = cards.card?.key;
      layer.selectMissionAt(0);
      await settle();
      cards.open(
        placeIdentity({
          name: 'Pad road',
          lat: 28.5,
          lon: -80.6,
          from: 'spot',
        }),
        { fromCard: true },
      );
      await settle();
      assert.equal(missions.mission, null);
      assert.ok(cards.card);
      assert.equal(cards.back(), true);
      await settle();
      assert.equal(missions.mission?.id, 'mission-a');
      assert.equal(cards.card?.key, under);
      layer.deselectMission();
      await settle();
      assert.equal(cards.card?.key, under);
    },
  );
}

test('a mission picked on the globe while a pin waits for the roster stays selected', async (t) => {
  const { missions, cards, layer, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries().slice(1));
  await settle();
  cards.open(missionSitePin(MISSIONS[0]).identity, { fromPin: true });
  await settle();
  layer.selectMissionAt(1);
  await settle();
  setRoster(entries());
  await settle();
  assert.equal(missions.mission?.id, 'mission-b');
});
