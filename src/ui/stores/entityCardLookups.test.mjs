import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { useEntityCardStore } from './entityCard.js';

/** A flights layer that records the lookups a card asks of it. */
function setup() {
  const asked = [];
  let photo = null;
  let status = null;
  const module = {
    getAnalystRecords: () => [
      { id: 'DAL1', icao24: 'aa0001', callsign: 'DAL1', lat: 34, lon: -118 },
    ],
    requestRoute: (id) => asked.push(['route', id]),
    requestType: (id) => asked.push(['type', id]),
    requestPhoto: (id) => {
      asked.push(['photo', id]);
      status = 'pending';
    },
    getAircraftPhoto: () => photo,
    getAircraftPhotoStatus: () => status,
  };
  const dataManager = {
    isEnabled: () => true,
    layers: new Map([['flights', { module, name: 'Live Flights' }]]),
    getAll: () => [],
  };
  const shell = {
    dataManager: () => dataManager,
    openPanel() {},
    flyTo() {},
    onScreen: () => true,
    canFollow: () => false,
  };
  const store = useEntityCardStore(createPinia());
  store.connect(shell);
  return {
    store,
    asked,
    answer(found) {
      photo = found;
      status = found ? 'found' : 'missing';
    },
  };
}

test('an aircraft card asks for its route, type and photo when it opens, and shows where the photo stands', (t) => {
  const { store, asked, answer } = setup();
  t.after(() => store.clear());
  assert.equal(store.select({ layerId: 'flights', id: 'aa0001' }), true);
  assert.deepEqual(asked, [
    ['type', 'aa0001'],
    ['route', 'aa0001'],
    ['photo', 'aa0001'],
  ]);
  store.refresh();
  assert.equal(store.card.photoStatus, 'pending');
  assert.equal(store.card.photo, null);
  answer(null);
  store.refresh();
  assert.equal(store.card.photoStatus, 'missing');
  answer({
    src: 'https://t.plnspttrs.net/1.jpg',
    link: 'https://www.planespotters.net/photo/1',
    photographer: 'Jan Seler',
  });
  store.refresh();
  assert.equal(store.card.photoStatus, 'found');
  assert.equal(store.card.photo.photographer, 'Jan Seler');
});
