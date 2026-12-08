import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { missionSitePin } from './placeCard.js';
import { usePinnedStore } from './stores/pinned.js';

// Two different launches from the same pad (SLC-40) must have independent pins.
test('missions from the same pad have independent pins', () => {
  setActivePinia(createPinia());
  const pinned = usePinnedStore();
  const pad = { lat: 28.56194, lon: -80.57735, site: 'SLC-40' };
  const a = missionSitePin({ ...pad, id: 'mission-a', title: 'Mission A' });
  const b = missionSitePin({ ...pad, id: 'mission-b', title: 'Mission B' });
  pinned.toggle(a);
  assert.equal(
    pinned.isPinned(b.key),
    false,
    'B must not read as pinned after pinning A',
  );
  pinned.toggle(b);
  const ids = pinned.pins.map((p) => p.identity.place.missionId).sort();
  assert.deepEqual(
    ids,
    ['mission-a', 'mission-b'],
    'toggling B must add B, not remove A',
  );
});
