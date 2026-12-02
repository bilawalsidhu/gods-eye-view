// The Context card of a mapped installation: its name in the UI language,
// and the name as mapped beside it when that differs.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { normalizeMilitaryInstallations } from '../data/militaryInstallationData.js';
import { setLocale, t as translate } from '../i18n/index.js';
import { createControls } from '../layers/installations/controls.js';
import { useEntityCardStore } from './stores/entityCard.js';
import EntityCard from './views/panels/EntityCard.vue';

const { records } = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'way',
      id: 1,
      center: { lat: 33.9, lon: 44.3 },
      tags: {
        military: 'airfield',
        name: 'قاعدة بلد الجوية',
        'name:en': 'Balad Air Base',
        'name:ru': 'Авиабаза Балад',
      },
    },
    {
      type: 'node',
      id: 2,
      lat: 35.7,
      lon: 51.4,
      tags: { military: 'base', name: 'پادگان' },
    },
  ],
});

function mountCard(t) {
  // The card asks for the weather where the site is; nothing is served here.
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
  const app = createApp(EntityCard).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    cards.connect(null);
    setLocale('en');
  });
  const row = () =>
    [...host.querySelectorAll('.entity-card__fact')].find(
      (fact) =>
        fact.querySelector('dt')?.textContent === translate('Original name'),
    );
  return {
    cards,
    title: () => host.querySelector('.entity-card__title')?.textContent,
    original: () => row()?.querySelector('dd'),
  };
}

test('a site’s card shows its name in the UI language and its original name beside it', async (t) => {
  setLocale('en');
  const card = mountCard(t);
  assert.equal(
    card.cards.select({
      layerId: 'military-installations',
      id: records[0].id,
    }),
    true,
  );
  await nextTick();
  assert.equal(card.title(), 'Balad Air Base');
  assert.equal(card.original()?.textContent.trim(), 'قاعدة بلد الجوية');
  assert.equal(card.original()?.getAttribute('dir'), 'auto');

  // A switch re-labels the open card from the loaded record.
  setLocale('ru');
  card.cards.refresh();
  await nextTick();
  assert.equal(card.title(), 'Авиабаза Балад');
  assert.equal(card.original()?.textContent.trim(), 'قاعدة بلد الجوية');
});

test('the Original name row is left out when the shown name is the original', async (t) => {
  setLocale('en');
  const card = mountCard(t);
  const select = (record) =>
    card.cards.select({ layerId: 'military-installations', id: record.id });
  assert.equal(select(records[0]), true);
  await nextTick();
  assert.ok(card.original(), 'a site named in English shows its original');
  assert.equal(select(records[1]), true);
  await nextTick();
  assert.equal(card.title(), 'پادگان');
  assert.equal(card.original(), undefined);
});
