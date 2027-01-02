import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createEnrichmentQueue } from '../../layers/flights/enrichmentQueue.js';
import { ENRICH_DISPATCH_GAP_MS } from '../../layers/flights/policy.js';
import { useEntityCardStore } from './entityCard.js';

/** A flights layer that records the lookups a card asks of it, or `requests`
 *  them its own way. */
function setup(requests = {}) {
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
    ...requests,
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
  assert.deepEqual([...new Set(asked.map(([kind]) => kind))].sort(), [
    'photo',
    'route',
    'type',
  ]);
  assert.ok(asked.every(([, id]) => id === 'aa0001'));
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

for (const [when, waiting] of [
  ['an idle queue', []],
  ['a busy queue', ['a', 'b', 'c']],
])
  test(`a card's route is looked up first, then its type, then its photo, from ${when}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const sent = [];
    const lifetime = new AbortController();
    const queue = createEnrichmentQueue({
      source: () => ({
        getEnrichment: async ({ id }) => {
          sent.push(id);
          return { found: false };
        },
      }),
      signal: () => lifetime.signal,
    });
    const ask = (id, priority) => queue.enqueue(id, { id }, () => {}, priority);
    for (const id of waiting) ask(id, false);
    const { store } = setup({
      requestRoute: () => ask('route', true),
      requestType: () => ask('type', true),
      requestPhoto: () => ask('photo', true),
    });
    t.after(() => {
      store.clear();
      lifetime.abort();
    });
    store.select({ layerId: 'flights', id: 'aa0001' });
    const settle = () => new Promise((done) => setImmediate(done));
    await settle();
    for (let i = 0; i < 6; i += 1) {
      t.mock.timers.tick(ENRICH_DISPATCH_GAP_MS);
      await settle();
    }
    assert.deepEqual(sent, [
      ...waiting.slice(0, 1),
      'route',
      'type',
      'photo',
      ...waiting.slice(1),
    ]);
  });
