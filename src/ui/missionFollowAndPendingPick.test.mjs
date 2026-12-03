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

function fixture(t, extraModules = {}) {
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
  const rows = [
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
  ];
  const manager = {
    layers: new Map(rows.map((r) => [r.id, r])),
    isEnabled: (id) => rows.some((r) => r.id === id),
    getAll: () => rows,
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    previews: () => null,
    canFollow: () => true,
    follow(card) {
      cards.following = card.key;
    },
    unfollow() {
      cards.following = null;
    },
    letGo() {
      cards.following = null;
    },
    flyTo() {},
    pick: () => false,
    ask() {},
  });
  cards.publishInspectorRows?.(rows);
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
  roster = {
    count: '2',
    entries: MISSIONS.map((m, index) => ({ id: m.id, index, label: m.title })),
  };
  missions.setEnabled(true);
  missions.publish({ roster, mission: null });
  return { cards, missions, layer };
}

test('Back to a mission resumes the follow of the card it covered', async (t) => {
  const { cards, missions, layer } = fixture(t);
  await settle();
  assert.ok(cards.select({ layerId: 'flights', id: 'ual1' }));
  cards.follow();
  await settle();
  assert.equal(cards.isFollowing(), true, 'aircraft followed');
  layer.selectMissionAt(0); // roster row over the follow (keepFollow)
  await settle();
  assert.equal(missions.mission?.id, 'mission-a');
  assert.equal(cards.isFollowing(), true, 'still followed under the mission');
  cards.open(
    placeIdentity({ name: 'Pad road', lat: 28.5, lon: -80.6, from: 'spot' }),
    { fromCard: true },
  );
  await settle();
  assert.equal(cards.isFollowing(), false, 'ground item released the follow');
  assert.equal(cards.back(), true);
  await settle();
  assert.equal(missions.mission?.id, 'mission-a');
  assert.equal(cards.card?.layerId, 'flights');
  assert.equal(cards.isFollowing(), true, 'Back resumes the follow it left');
});

test('opening a mission over a camera with a pending map pick cancels the pick', async (t) => {
  const calls = [];
  const { cards, missions } = fixture(t, {
    'alpr-cameras': {
      selectById: (id) => {
        calls.push(['selectById', id]);
        return false;
      },
      cancelPendingSelect: (id) => calls.push(['cancel', id]),
    },
  });
  await settle();
  assert.ok(cards.open({ layerId: 'alpr-cameras', id: 'cam1' }));
  await settle();
  assert.deepEqual(calls, [['selectById', 'cam1']], 'pick pending');
  cards.open(
    { layerId: 'rocket-launches', id: 'mission-a' },
    { fromCard: true },
  );
  await settle();
  assert.equal(missions.mission?.id, 'mission-a');
  assert.equal(
    cards.card?.key?.startsWith('alpr-cameras'),
    true,
    'camera card kept under the mission',
  );
  assert.ok(
    calls.some(([name]) => name === 'cancel'),
    'pending camera pick cancelled when the mission takes over',
  );
});
