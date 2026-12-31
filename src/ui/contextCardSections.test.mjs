// A host's own section on an item's Context card: it shows under the card's
// actions with the item it is on, and goes when the host removes it.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, defineComponent, h, markRaw, nextTick } from 'vue';
import { normalizeMilitaryInstallations } from '../data/militaryInstallationData.js';
import { createControls } from '../layers/installations/controls.js';
import { addContextCardSection, showContextList } from './contextCard.js';
import { describePlace, placeIdentity } from './placeCard.js';
import { useEntityCardStore } from './stores/entityCard.js';
import EntityCard from './views/panels/EntityCard.vue';

const { records } = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'node',
      id: 7,
      lat: 33.9,
      lon: 44.3,
      tags: { military: 'base', name: 'Camp North' },
    },
  ],
});

function mountCard(t, props = {}) {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('offline')),
  );
  const state = {
    enabled: true,
    records,
    recordById: new Map(records.map((record) => [record.id, record])),
  };
  const module = createControls({ state, services: {}, parts: {} }).methods;
  const layer = {
    id: 'military-installations',
    name: 'Mapped Installations',
    enabled: true,
    module,
  };
  const manager = {
    layers: new Map([[layer.id, layer]]),
    isEnabled: () => true,
  };
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  cards.connect({ dataManager: () => manager });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(EntityCard, props).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    cards.connect(null);
  });
  return {
    host,
    cards,
    select: () =>
      cards.select({ layerId: 'military-installations', id: records[0].id }),
  };
}

const seen = [];
const Section = defineComponent({
  props: { item: { type: Object, required: true } },
  setup(props) {
    return () => {
      seen.push(props.item);
      return h(
        'p',
        { class: 'host-section' },
        `${props.item.layerId} · ${props.item.label}`,
      );
    };
  },
});

test('a host section shows on an item’s card with the item, under its actions, until removed', async (t) => {
  seen.length = 0;
  const remove = addContextCardSection(Section);
  t.after(remove);
  const { host, select } = mountCard(t);
  select();
  await nextTick();
  const section = host.querySelector('.host-section');
  assert.ok(section, 'the section is on the card');
  assert.equal(section.textContent, 'military-installations · Camp North');
  const item = seen.at(-1);
  assert.equal(item.layerId, 'military-installations');
  assert.equal(item.id, records[0].id);
  assert.equal(item.lat, 33.9);
  assert.equal(item.lon, 44.3);
  const actions = host.querySelector('.entity-card__actions');
  assert.ok(actions, 'the card has its actions');
  assert.ok(
    actions.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING,
    'after the actions',
  );
  remove();
  await nextTick();
  assert.equal(host.querySelector('.host-section'), null, 'gone once removed');
});

test('a host section placed at the head shows under the name, above the figures and the actions', async (t) => {
  t.after(addContextCardSection(Section, { place: 'head' }));
  const { host, cards, select } = mountCard(t);
  select();
  await nextTick();
  cards.card = markRaw({ ...cards.card, warnings: ['A warning'] });
  await nextTick();
  const order = [
    '.entity-card__head',
    '.entity-card__warning',
    '.host-section',
    '.entity-card__tiles',
    '.entity-card__actions',
  ].map((selector) => {
    const element = host.querySelector(selector);
    assert.ok(element, selector);
    return element;
  });
  for (const [i, element] of order.slice(1).entries())
    assert.ok(
      order[i].compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      `${element.className} is after ${order[i].className}`,
    );
  assert.equal(host.querySelectorAll('.host-section').length, 1);
});

test('a card embedded in a list shows no host section, at either place', async (t) => {
  t.after(addContextCardSection(Section, { place: 'head' }));
  t.after(addContextCardSection(Section));
  const { host, select } = mountCard(t, { embedded: true });
  select();
  await nextTick();
  assert.ok(host.querySelector('.entity-card__head'), 'the card is there');
  assert.equal(host.querySelectorAll('.host-section').length, 0);
});

test('only a component can be added, at a known place; removing twice is harmless', () => {
  assert.throws(() => addContextCardSection(null), TypeError);
  assert.throws(() => addContextCardSection('p'), TypeError);
  assert.throws(
    () => addContextCardSection(Section, { place: 'top' }),
    TypeError,
  );
  const remove = addContextCardSection(Section);
  remove();
  remove();
});

test('a position the card withholds does not reach a host section', async (t) => {
  seen.length = 0;
  t.after(addContextCardSection(Section));
  const { cards, select } = mountCard(t);
  select();
  await nextTick();
  assert.equal(seen.at(-1).lat, 33.9, 'a position the card shows is given');
  // A position the feed no longer confirms: the card withholds it.
  cards.card = markRaw({ ...cards.card, positionUnconfirmed: true });
  await nextTick();
  assert.equal(cards.locationWithheld, true);
  assert.equal(seen.at(-1).lat, null);
  assert.equal(seen.at(-1).lon, null);
  // A position the card blurs to a cell.
  cards.card = markRaw({
    ...cards.card,
    positionUnconfirmed: false,
    obscured: true,
  });
  await nextTick();
  assert.equal(cards.locationWithheld, false);
  assert.equal(seen.at(-1).lat, null);
  assert.equal(seen.at(-1).lon, null);
});

test('a host section gets the name the card shows', async (t) => {
  seen.length = 0;
  t.after(addContextCardSection(Section));
  const { host, cards } = mountCard(t);
  cards.card = markRaw(
    describePlace(placeIdentity({ name: '', lat: 1.5, lon: 2.5 })),
  );
  await nextTick();
  const head = host.querySelector('.entity-card__name')?.textContent ?? '';
  assert.ok(head.includes('Picked spot'), 'the card shows Picked spot');
  assert.equal(seen.at(-1).label, 'Picked spot');
});

test('a host shows a list in Context through the view event the lists answer', () => {
  const seen = [];
  const hear = (event) => seen.push(event.detail);
  globalThis.addEventListener('gev:context-show-view', hear);
  try {
    showContextList('news');
  } finally {
    globalThis.removeEventListener('gev:context-show-view', hear);
  }
  assert.deepEqual(seen, [{ list: 'news' }]);
});
