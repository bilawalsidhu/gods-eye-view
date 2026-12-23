// src/ui/cardHeadIdentity.test.mjs — what a card's head says of an aircraft
// (airline and type, its route with the plane on it) and of a vessel (flag
// state and IMO number, the age of its position, where it is bound), and what
// it says when a record lacks any of them. Over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { setLocale } from '../i18n/index.js';
import { applicationI18n } from './i18n.js';
import { useEntityCardStore } from './stores/entityCard.js';
import EntityCard from './views/panels/EntityCard.vue';

const FLIGHT = {
  id: 'EZY9009',
  icao24: '400001',
  callsign: 'EZY9009',
  aircraftClass: 'airliner',
  operator: 'easyJet',
  typeName: 'Airbus A320',
  lat: 0,
  lon: 10,
  altitudeM: 10_000,
};
const end = (code, name, lon) => ({ code, name, lat: 0, lon });
const ROUTE = {
  routeOrigin: 'AAA',
  routeDestination: 'BBB',
  routeFrom: end('AAA', 'Alpha', 0),
  routeTo: end('BBB', 'Bravo', 40),
};
const SHIP = {
  id: 'EVER GIVEN',
  vesselId: 'ship',
  mmsi: '353136000',
  name: 'EVER GIVEN',
  shipType: '70',
  imo: '9811000',
  destination: 'GB FLX',
  speedKts: 12.1,
  courseDeg: 48,
  length: 400,
  beam: 59,
  lat: 50,
  lon: 0,
};

/** The card of one record of `layerId`; `routeStatus`, where the lookup of
 *  its route stands, for a layer that looks routes up. */
async function show(t, layerId, record, routeStatus) {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('offline')),
  );
  const vessel = layerId === 'ais-live-vessels';
  const layer = {
    id: layerId,
    name: vessel ? 'Live AIS Vessels' : 'Live Flights',
    enabled: true,
    module: vessel
      ? { getContextRecord: () => record }
      : {
          getAnalystRecords: () => [record],
          ...(routeStatus && { getAircraftRouteStatus: () => routeStatus }),
        },
  };
  const dataManager = {
    layers: new Map([[layerId, layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
  };
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  cards.connect({ dataManager: () => dataManager });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(EntityCard).use(pinia).use(applicationI18n());
  app.mount(host);
  t.after(() => {
    app.unmount();
    cards.connect(null);
    setLocale('en');
  });
  cards.select(
    vessel
      ? { layerId, id: `${layerId}:ship`, vesselId: 'ship' }
      : { layerId, id: record.icao24 },
  );
  await nextTick();
  const $ = (selector) => host.querySelector(selector);
  return {
    $,
    cards,
    layer: layer.module,
    text: (selector) =>
      $(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? null,
    details: () =>
      [...host.querySelectorAll('.entity-card__more dt')].map((node) =>
        node.textContent.trim(),
      ),
  };
}
const flight = (t, extra, routeStatus) =>
  show(t, 'flights', { ...FLIGHT, ...extra }, routeStatus);
const ship = (t, extra) => show(t, 'ais-live-vessels', { ...SHIP, ...extra });
const nowSec = () => Math.round(Date.now() / 1000);

test("an aircraft's head names its airline and its type; the class moves to More details", async (t) => {
  const card = await flight(t);
  assert.equal(card.text('.entity-card__subtitle'), 'easyJet · Airbus A320');
  assert.ok(card.details().includes('Aircraft class'));
  assert.ok(!card.details().includes('Aircraft type'));
});

test('without a type the head keeps the class, without an airline the type alone', async (t) => {
  const untyped = await flight(t, { typeName: null });
  assert.equal(untyped.text('.entity-card__subtitle'), 'easyJet · Airliner');
  assert.ok(!untyped.details().includes('Aircraft class'));
  const unnamed = await flight(t, { operator: null });
  assert.equal(unnamed.text('.entity-card__subtitle'), 'Airbus A320');
  const bare = await flight(t, { operator: null, typeName: null });
  assert.equal(bare.text('.entity-card__subtitle'), 'Airliner');
});

test('a known route shows above the buttons with the plane at the share of the way it has flown', async (t) => {
  const card = await flight(t, ROUTE);
  const ends = card.$('.entity-card__route');
  assert.match(card.text('.entity-card__route'), /AAA ?Alpha.*BBB ?Bravo/);
  const line = card.$('.entity-card__route-line');
  assert.equal(line.getAttribute('aria-label'), '25% flown');
  assert.ok(
    Math.abs(line.style.getPropertyValue('--route-share') - 0.25) < 0.001,
  );
  assert.ok(card.$('.entity-card__route-craft'));
  assert.ok(
    ends.compareDocumentPosition(card.$('.entity-card__actions')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(card.$('.entity-card__route--missing'), null);
});

test('the plane stands on the line only when both airports and its own position are known', async (t) => {
  for (const [why, extra] of [
    ['no airport positions', { routeFrom: null, routeTo: null }],
    ['one airport position', { routeTo: null }],
    ['a position in doubt', { positionUnconfirmed: true }],
    ['back where it started', { routeTo: ROUTE.routeFrom }],
  ]) {
    const card = await flight(t, { ...ROUTE, ...extra });
    assert.match(card.text('.entity-card__route'), /AAA.*BBB/, why);
    assert.equal(card.$('.entity-card__route-craft'), null, why);
  }
});

test('a scheduled route that does not fit is marked and carries no plane', async (t) => {
  const card = await flight(t, { routeScheduled: { from: 'AAA', to: 'BBB' } });
  assert.ok(card.$('.entity-card__route--unverified'));
  assert.equal(card.$('.entity-card__route-craft'), null);
  assert.match(card.text('.entity-card__route-note'), /unverified/);
});

test('an aircraft whose lookup found no route says so; an airport vehicle and a simulated contact do not', async (t) => {
  const card = await flight(t, {}, 'missing');
  assert.equal(card.text('.entity-card__route--missing'), 'Route unknown');
  setLocale('ru');
  await nextTick();
  assert.equal(card.text('.entity-card__route--missing'), 'Маршрут неизвестен');
  setLocale('en');
  for (const extra of [
    { aircraftClass: 'vehicle' },
    { trackSource: 'simulated' },
  ]) {
    const other = await flight(t, extra, 'missing');
    assert.equal(other.$('.entity-card__route'), null);
  }
});

test('the route line waits while the lookup runs, and is gone when it failed or never ran', async (t) => {
  const card = await flight(t, {}, 'pending');
  assert.equal(card.text('.entity-card__route--pending'), '…');
  assert.equal(
    card.$('.entity-card__route--pending > *').getAttribute('aria-label'),
    'Loading',
  );
  card.layer.getAircraftRouteStatus = () => 'failed';
  card.cards.refresh();
  await nextTick();
  assert.equal(card.$('.entity-card__route'), null);
  // Out of its feed while the lookup ran: nothing is on its way any more.
  const gone = await flight(t, {}, 'pending');
  gone.layer.getAnalystRecords = () => [];
  gone.cards.refresh();
  await nextTick();
  assert.equal(gone.cards.lost, true);
  assert.equal(gone.$('.entity-card__route'), null);
  // A light aircraft is never looked up, nor is a layer that looks none up.
  const light = await flight(t);
  assert.equal(light.$('.entity-card__route'), null);
  const military = await show(t, 'military-flights', FLIGHT);
  assert.equal(military.text('.entity-card__subtitle')?.length > 0, true);
  assert.equal(military.$('.entity-card__route'), null);
});

test("a vessel's head says its flag state, IMO number, how old its position is and where it is bound", async (t) => {
  const card = await ship(t, { positionEpochSec: nowSec() - 240 });
  assert.equal(card.text('.entity-card__subtitle'), 'Panama · IMO 9811000');
  assert.match(card.text('.entity-card__source-line'), /4 min ago$/);
  assert.equal(card.text('.entity-card__destination strong bdi'), 'GB FLX');
  assert.match(
    card.text('.entity-card__destination'),
    /Destination \(as reported\)$/,
  );
  const details = card.details();
  for (const kept of ['MMSI', 'Size', 'Position time'])
    assert.ok(details.includes(kept), kept);
  for (const shown of ['IMO', 'Destination', 'Flag'])
    assert.ok(!details.includes(shown), shown);
  setLocale('de');
  await nextTick();
  assert.equal(card.text('.entity-card__subtitle'), 'Panama · IMO 9811000');
  assert.match(card.text('.entity-card__destination'), /Ziel/);
});

test('a vessel without an IMO number, a flag, a time or a destination shows none', async (t) => {
  const noImo = await ship(t, { imo: null });
  assert.equal(noImo.text('.entity-card__subtitle'), 'Panama');
  const mistyped = await ship(t, { imo: '9811001' });
  assert.equal(mistyped.text('.entity-card__subtitle'), 'Panama');
  const noFlag = await ship(t, { mmsi: '999136000' });
  assert.equal(noFlag.text('.entity-card__subtitle'), 'IMO 9811000');
  assert.doesNotMatch(noFlag.text('.entity-card__source-line') ?? '', /ago/);
  for (const destination of [null, '', '---']) {
    const nowhere = await ship(t, { destination });
    assert.equal(nowhere.$('.entity-card__destination'), null);
  }
  // No port of departure is made up from what is known.
  assert.equal(noImo.$('.entity-card__route'), null);
});

test('a vessel whose record gives both ports shows them as its route, with no altitude chart', async (t) => {
  const card = await ship(t, { ...ROUTE, lat: 0, lon: 20 });
  assert.match(card.text('.entity-card__route'), /AAA.*BBB/);
  assert.ok(card.$('.entity-card__route-craft'));
  assert.equal(card.$('.route-profile'), null);
  assert.equal(card.$('.entity-card__destination'), null);
});

test('the card asks the layer for the type as well as the route', async (t) => {
  const asked = [];
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  const module = {
    getAnalystRecords: () => [FLIGHT],
    requestType: (id) => asked.push(id),
  };
  cards.connect({
    dataManager: () => ({
      layers: new Map([['flights', { module }]]),
      isEnabled: () => true,
      getAll: () => [],
    }),
  });
  t.after(() => cards.connect(null));
  cards.select({ layerId: 'flights', id: FLIGHT.icao24 });
  assert.deepEqual(asked, [FLIGHT.icao24]);
});
