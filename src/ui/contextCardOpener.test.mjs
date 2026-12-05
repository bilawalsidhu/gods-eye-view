// The opener an assistant action uses to show a card: a pick made after the
// action was asked, a mission included, makes its late card stale.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createContextCardOpener } from './stores/entityCard.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';

test('a mission opened after an action was asked keeps the late card from opening', () => {
  const pinia = createPinia();
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  const opener = createContextCardOpener(pinia);
  const since = opener.generation();
  missions.publish({ roster: null, mission: { id: 'm1' } });
  assert.equal(opener.show({ layerId: 'flights', id: 'a1' }, { since }), false);
  assert.notEqual(opener.generation(), since);
});
