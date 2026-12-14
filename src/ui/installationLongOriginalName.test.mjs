// A mapped name longer than the 80-character fact limit: no Original name
// row when it is the card title, and the whole name in the row's tooltip
// when it is not.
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

const LONG = 'ب'.repeat(83) + 'TAILEND'; // 90 characters
const { records } = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'node',
      id: 1,
      lat: 33.9,
      lon: 44.3,
      tags: { military: 'base', name: LONG },
    },
    {
      type: 'node',
      id: 2,
      lat: 33.95,
      lon: 44.35,
      tags: { military: 'base', name: LONG, 'name:en': 'Long Base' },
    },
  ],
});

function mountCard(t) {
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
  return {
    select: (record) =>
      cards.select({ layerId: 'military-installations', id: record.id }),
    title: () => host.querySelector('.entity-card__title')?.textContent,
    original: () =>
      [...host.querySelectorAll('.entity-card__fact')]
        .find(
          (fact) =>
            fact.querySelector('dt')?.textContent ===
            translate('Original name'),
        )
        ?.querySelector('dd'),
  };
}

test('a long original name is not repeated under an identical title', async (t) => {
  setLocale('en');
  const card = mountCard(t);
  assert.equal(card.select(records[0]), true);
  await nextTick();
  assert.equal(card.title(), LONG);
  assert.equal(card.original()?.textContent ?? null, null);
});

test('a long original name keeps its whole text in the tooltip', async (t) => {
  setLocale('en');
  const card = mountCard(t);
  assert.equal(card.select(records[1]), true);
  await nextTick();
  assert.equal(card.title(), 'Long Base');
  assert.ok(card.original(), 'the row is shown when the names differ');
  assert.equal(card.original()?.getAttribute('title'), LONG);
  assert.equal(
    card.original()?.querySelector('bdi')?.textContent,
    `${LONG.slice(0, 77)}…`,
  );
  assert.equal(card.original()?.hasAttribute('dir'), false);
});
