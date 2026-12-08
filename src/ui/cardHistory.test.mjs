// src/ui/cardHistory.test.mjs — Back steps through the cards opened from a
// card: a flight's airport, a row on that airport's card, and so on. Each
// Back shows the previous card as it was left (followed, More details open),
// a craft gone from its feed where it was last seen, and a fresh pick starts
// over. Over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { _setAirportsFetchForTest } from '../data/airports.js';

// How many cards Back can step through.
const HISTORY_MAX = 5;

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await turn();
    await nextTick();
  }
};

const SDF = [
  'KSDF',
  'SDF',
  'Louisville Muhammad Ali International Airport',
  38.1744,
  -85.736,
  'large',
  'Louisville',
  'US',
  501,
  3,
];
const MCI = [
  'KMCI',
  'MCI',
  'Kansas City International Airport',
  39.2976,
  -94.7139,
  'large',
  'Kansas City',
  'US',
  1026,
  3,
];

const flightRecord = (id, callsign, extra = {}) => ({
  id,
  callsign,
  lat: 38.7,
  lon: -90,
  altitudeM: 10_000,
  routeOrigin: 'SDF',
  routeDestination: 'MCI',
  routeFrom: { code: 'SDF', name: 'Louisville', lat: 38.1744, lon: -85.736 },
  routeTo: { code: 'MCI', name: 'Kansas City', lat: 39.2976, lon: -94.7139 },
  ...extra,
});
const flight = (record) => ({
  layerId: 'flights',
  id: record.id,
  label: record.callsign,
  lat: record.lat,
  lon: record.lon,
});

/** Context with a Live Flights layer whose camera follows what it is asked to. */
function fixture(t, records) {
  _setAirportsFetchForTest(
    async () =>
      new Response(JSON.stringify({ meta: {}, rows: [SDF, MCI] }), {
        status: 200,
      }),
  );
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  const flights = {
    id: 'flights',
    name: 'Live Flights',
    enabled: true,
    stats: { count: records.length },
    module: { getAnalystRecords: () => records },
  };
  const dataManager = {
    layers: new Map([['flights', flights]]),
    isEnabled: (id) => id === 'flights',
    getAll: () => [flights],
    subscribe: () => () => {},
  };
  const followed = [];
  const flown = [];
  cards.connect({
    creditAirports: () => {},
    dataManager: () => dataManager,
    inspectorRows: () => dataManager.getAll(),
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: (card) => card?.layerId === 'flights',
    // The camera takes the follow, as the shell reports back.
    follow: (card) => {
      followed.push(card.key);
      cards.following = card.key;
    },
    letGo: () => {},
    // The layer selects what it is asked to fly to, as on the globe; that
    // path flies without following.
    pick: () => true,
    flyTo: (card) => flown.push(card.key),
  });
  t.after(() => {
    cards.connect(null);
    chrome.detach(owner);
    app.unmount();
    globalThis.fetch = realFetch;
    _setAirportsFetchForTest(null);
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  return {
    $: (selector) => document.querySelector(selector),
    cards,
    followed,
    flown,
  };
}

function assertBackAboveTitle($) {
  const back = $('.entity-card__back');
  const heading = $('.entity-card__name');
  assert.ok(back === heading.firstElementChild, 'Back leads the card heading');
  assert.ok(back.parentElement === $('.entity-card__title').parentElement);
}

test('flight → airport → Back restores the flight, followed, with its details open', async (t) => {
  const JJP = flightRecord('j1', 'JJP513');
  const { $, cards, followed } = fixture(t, [JJP]);
  cards.select(flight(JJP));
  await settle();
  cards.follow();
  assert.equal(cards.following, 'flights:j1');
  const more = $('.entity-card__more');
  assert.ok(more, 'the flight has More details');
  more.open = true;

  $('.route-profile__end').click();
  await settle();
  assert.equal(cards.card?.key, 'place:airport:KSDF');
  assert.equal(cards.following, null, 'the airport is not followed');
  const back = $('.entity-card__back');
  assert.ok(back, 'the airport card has Back');
  assertBackAboveTitle($);
  // The button names where it goes.
  assert.equal(back.textContent.replace('chevron_left', '').trim(), 'JJP513');
  assert.equal(back.getAttribute('aria-label'), 'Back to JJP513');

  followed.length = 0;
  back.click();
  await settle();
  assert.equal(cards.card?.key, 'flights:j1');
  assert.deepEqual(followed, ['flights:j1'], 'Back follows it again');
  assert.equal(cards.isFollowing(), true);
  assert.equal($('.entity-card__more')?.open, true, 'More details open again');
  assert.equal($('.entity-card__back'), null, 'nothing further back');
});

test('flight → airport → another flight → Back → Back', async (t) => {
  const A = flightRecord('a1', 'JJP513');
  const B = flightRecord('b2', 'UPS2914');
  const { $, cards } = fixture(t, [A, B]);
  cards.select(flight(A));
  await settle();
  $('.route-profile__end').click();
  await settle();
  assert.equal(cards.card?.key, 'place:airport:KSDF');
  // A row on the airport's card opens the other flight.
  assert.equal(cards.open(flight(B), { fromCard: true }), true);
  await settle();
  assert.equal(cards.card?.key, 'flights:b2');
  assertBackAboveTitle($);
  assert.equal(
    $('.entity-card__back')?.getAttribute('aria-label'),
    'Back to Louisville Muhammad Ali International Airport (SDF · KSDF)',
  );

  $('.entity-card__back').click();
  await settle();
  assert.equal(cards.card?.key, 'place:airport:KSDF');
  assert.equal(
    $('.entity-card__back')?.getAttribute('aria-label'),
    'Back to JJP513',
  );
  $('.entity-card__back').click();
  await settle();
  assert.equal(cards.card?.key, 'flights:a1');
  assert.equal($('.entity-card__back'), null);
});

test('Back to the card a row outside the filter opened returns focus to that row', async (t) => {
  const A = flightRecord('a1', 'JJP513');
  const B = flightRecord('b2', 'UPS2914');
  const { $, cards } = fixture(t, [A, B]);
  cards.select(flight(A));
  await settle();
  cards.open(flight(B), { fromCard: true, viaKey: 'filtered:fire-1' });
  await settle();
  $('.entity-card__back').click();
  // The row that opened B, as its card's Outside the filter list draws it.
  const row = document.createElement('button');
  row.dataset.rowKey = 'filtered:fire-1';
  $('#entity-card').append(row);
  await settle();
  assert.equal(cards.card?.key, 'flights:a1');
  assertSameNode(document.activeElement, row);
});

test(`the history keeps the last ${HISTORY_MAX} cards`, async (t) => {
  const records = Array.from({ length: HISTORY_MAX + 3 }, (_, i) =>
    flightRecord(`f${i}`, `TST${i}`),
  );
  const { cards } = fixture(t, records);
  cards.select(flight(records[0]));
  for (const record of records.slice(1))
    assert.equal(cards.open(flight(record), { fromCard: true }), true);
  // Opening the shown card again keeps the history as it is.
  cards.open(flight(records.at(-1)), { fromCard: true });
  await settle();
  const seen = [];
  while (cards.back()) seen.push(cards.card.key);
  assert.deepEqual(
    seen,
    records
      .slice(-HISTORY_MAX - 1, -1)
      .reverse()
      .map((record) => `flights:${record.id}`),
  );
});

test('advancing inside an opened card keeps the card it was opened from', async (t) => {
  const records = ['First', 'Second', 'Third'].map((name, i) =>
    flightRecord(`f${i}`, name),
  );
  const { $, cards } = fixture(t, records);
  cards.select(flight(records[0]));
  assert.equal(cards.open(flight(records[1]), { fromCard: true }), true);
  assert.equal(cards.advance(flight(records[2])), true);
  await settle();

  assertBackAboveTitle($);
  $('.entity-card__back').click();
  await settle();
  assert.equal(cards.card?.key, 'flights:f0');
});

test('Back restores the phone sheet scroll', async (t) => {
  const record = flightRecord('j1', 'JJP513');
  const { $, cards } = fixture(t, [record]);
  document.body.classList.add('mobile-shell');
  t.after(() => document.body.classList.remove('mobile-shell'));
  cards.select(flight(record));
  await settle();

  const sheet = $('#right-context-rail');
  const inner = $('.global-context-panel-inner');
  inner.style.overflowY = 'auto';
  sheet.scrollTop = 120;
  $('.route-profile__end').click();
  await settle();
  assert.equal(cards.card?.key, 'place:airport:KSDF');
  sheet.scrollTop = 0;
  $('.entity-card__back').click();
  await settle();

  assert.equal(sheet.scrollTop, 120);
  assert.equal(inner.scrollTop, 0);
});

test('a fresh pick on the map starts a new history', async (t) => {
  const A = flightRecord('a1', 'JJP513');
  const B = flightRecord('b2', 'UPS2914');
  const { $, cards } = fixture(t, [A, B]);
  cards.select(flight(A));
  await settle();
  $('.route-profile__end').click();
  await settle();
  assert.ok($('.entity-card__back'));
  // A globe click selects; nothing opened it from a card.
  cards.select(flight(B));
  await settle();
  assert.equal($('.entity-card__back'), null);
  assert.equal(cards.back(), false);
});

test('Back to a craft gone from its feed shows where it was last seen', async (t) => {
  const JJP = flightRecord('j1', 'JJP513', { moving: true, speedMps: 230 });
  const records = [JJP];
  const { $, cards, flown } = fixture(t, records);
  cards.select(flight(JJP));
  await settle();
  $('.route-profile__end').click();
  await settle();
  records.length = 0;
  flown.length = 0;
  assert.equal(cards.back(), true);
  await settle();
  assert.equal(cards.card?.key, 'flights:j1');
  assert.equal(cards.lost, true);
  assert.deepEqual(flown, ['flights:j1'], 'flies to where it was');
  assert.match(
    $('.entity-card__source-line')?.textContent ?? '',
    /Last seen 0 min ago near 38\.7000, -90\.0000/,
  );
});
