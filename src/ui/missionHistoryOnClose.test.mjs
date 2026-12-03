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
  };
  missions.connect(layer);
  const setRoster = (entries) => {
    roster = { count: String(entries.length), entries };
    missions.publish({ roster, mission: view(selected) });
  };
  return { cards, missions, layer, setRoster };
}
const entries = (n = 2) =>
  MISSIONS.slice(0, n).map((m, index) => ({ id: m.id, index, label: m.title }));

test('a direct roster visit to B does not inherit Back to A', async (t) => {
  const { missions, cards, layer, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  cards.open(
    { layerId: 'rocket-launches', id: 'mission-b' },
    { fromCard: true },
  );
  await settle();
  assert.match(
    document.querySelector('#space-mission-panel [data-missions-back]')
      ?.textContent ?? '',
    /Mission A/,
  );
  document.querySelector('#space-mission-panel [data-missions-close]').click();
  await settle();
  assert.equal(missions.mission, null);
  layer.selectMissionAt(1); // the roster row's own command
  await settle();
  const back = document.querySelector(
    '#space-mission-panel [data-missions-back]',
  );
  assert.equal(
    back?.textContent ?? null,
    null,
    'no Back to A on a direct roster visit',
  );
});

test('closing a hopped mission keeps the underlying card Back', async (t) => {
  const { missions, cards, setRoster } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  cards.select(
    placeIdentity({ name: 'Cape', lat: 28.4, lon: -80.6, from: 'spot' }),
  );
  await settle();
  cards.open(
    placeIdentity({ name: 'Pad road', lat: 28.5, lon: -80.6, from: 'spot' }),
    { fromCard: true },
  );
  await settle();
  const padKey = cards.card.key;
  assert.match(
    document.querySelector('#entity-card .entity-card__back')?.textContent ??
      '',
    /Cape/,
  );
  cards.open(
    { layerId: 'rocket-launches', id: 'mission-a' },
    { fromCard: true },
  );
  await settle();
  assert.equal(missions.mission?.id, 'mission-a');
  cards.open(
    { layerId: 'rocket-launches', id: 'mission-b' },
    { fromCard: true },
  );
  await settle();
  assert.equal(missions.mission?.id, 'mission-b');
  document.querySelector('#space-mission-panel [data-missions-close]').click();
  await settle();
  assert.equal(missions.mission, null);
  assert.equal(cards.card?.key, padKey);
  assert.ok(
    document.querySelector('#entity-card .entity-card__back'),
    'Pad road keeps Back to Cape',
  );
});
