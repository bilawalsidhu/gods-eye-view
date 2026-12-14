import test from 'node:test';
import assert from 'node:assert/strict';
import { placeIdentity } from './placeCard.js';
import { entries, fixture, settle } from '../testSupport/missionContext.mjs';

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
