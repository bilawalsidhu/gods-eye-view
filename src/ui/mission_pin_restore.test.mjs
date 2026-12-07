import test from 'node:test';
import assert from 'node:assert/strict';
import { missionSitePin, placeIdentity } from './placeCard.js';
import {
  MISSIONS,
  entries,
  fixture,
  settle,
} from '../testSupport/missionContext.mjs';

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
