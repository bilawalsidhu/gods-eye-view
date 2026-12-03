import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import LayerCard from './views/panels/LayerCard.vue';
import FilteredOut from './views/panels/FilteredOut.vue';
import { useEntityCardStore } from './stores/entityCard.js';

const ROWS = Array.from({ length: 7 }, (_, at) => ({
  id: `FIRE-0000${at}`,
  frp: at + 0.5,
  key: `firms:${at}`,
  lat: at / 100,
  lon: 0,
  distanceKm: at + 1,
}));

function mount(
  t,
  {
    minimum = 10,
    fromCard = false,
    reveal = true,
    listed = null,
    collapsed = false,
    onKeyboardSelection,
  } = {},
) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const revealed = [];
  let length = ROWS.length;
  const module = {
    getRowControls: () => ({
      slider: { min: 0, value: minimum, valueText: `≥ ${minimum} MW` },
    }),
    getFilteredOutCount: () => length,
    getFilteredOutNearest: () => ({ rows: ROWS.slice(0, length), total: 9 }),
    revealFire: (key) => (revealed.push(key), reveal),
  };
  const store = useEntityCardStore(pinia);
  store.connect({
    dataManager: () => ({
      layers: new Map([['local-firms', { module }]]),
      isEnabled: () => true,
      getAll: () => [],
      subscribe: () => () => {},
    }),
  });
  const selected = [];
  store.open = (identity, options) => (
    selected.push([identity, options]),
    true
  );
  const defaultRows = ROWS.slice(0, 5).map((row) => ({
    key: row.id,
    title: row.id,
    identity: { layerId: 'local-firms', id: row.id },
  }));
  const app = createApp({
    render: () =>
      h(
        LayerCard,
        {
          memoryId: t.name,
          layerId: 'local-firms',
          name: 'Fires',
          rows: listed ?? defaultRows,
          collapsed,
        },
        {
          after: (page) =>
            h(FilteredOut, {
              ...page,
              layerId: 'local-firms',
              lat: 0,
              lon: 0,
              fromCard,
              onKeyboardSelection,
            }),
        },
      ),
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return {
    store,
    revealed,
    selected,
    shorten() {
      length = 3;
      store.layerRevision++;
    },
  };
}

const rows = () => [...document.querySelectorAll('[data-filtered-row]')];
const range = () => document.querySelector('[data-list-range]')?.textContent;
async function next() {
  document.querySelector('[data-list-next]').click();
  await nextTick();
}

test('what the filter leaves out pages on with the card, five rows a page', async (t) => {
  mount(t);
  await nextTick();
  assert.equal(document.querySelectorAll('[data-row-key]').length, 5);
  assert.equal(document.querySelector('.filtered-out'), null);
  await next();
  assert.deepEqual(
    rows().map((row) => row.dataset.filteredRow),
    ROWS.slice(0, 5).map((row) => row.id),
  );
  assert.match(
    document.querySelector('.filtered-out [role="separator"]').textContent,
    /Outside the filter · ≥ 10 MW/,
  );
  assert.equal(range(), '6–10 of 12');
  await next();
  assert.equal(rows().length, 2);
  assert.equal(range(), '11–12 of 12');
  assert.equal(
    document.querySelector('[data-list-next]').getAttribute('aria-disabled'),
    'true',
  );
});

test('a shorter outside list brings the card back to its last page', async (t) => {
  const { shorten } = mount(t);
  await nextTick();
  await next();
  await next();
  shorten();
  await nextTick();
  assert.equal(range(), '6–8 of 8');
  assert.equal(rows().length, 3);
  assert.equal(
    document.querySelector('[data-list-next]').getAttribute('aria-disabled'),
    'true',
  );
});

for (const fromCard of [true, false]) {
  for (const reveal of [true, false]) {
    test(`a filtered row opens its ${reveal ? 'fire' : 'spot'} from ${fromCard ? 'a card' : 'Inspect'}`, async (t) => {
      const { revealed, selected } = mount(t, { fromCard, reveal });
      await nextTick();
      await next();
      rows()[1].click();
      assert.deepEqual(revealed, ['firms:1']);
      if (reveal)
        assert.deepEqual(selected[0][0], {
          layerId: 'local-firms',
          id: 'firms:1',
        });
      else assert.equal(selected[0][0].lat, ROWS[1].lat);
      assert.deepEqual(selected[0][1], { fromCard });
    });
  }
}

test('with no filter set the list does not show', async (t) => {
  mount(t, { minimum: 0 });
  await nextTick();
  assert.equal(document.querySelector('.filtered-out'), null);
  assert.equal(range(), undefined);
});

test('a keyboard activation of a filtered row hands focus back to Inspect', async (t) => {
  const selections = [];
  mount(t, { onKeyboardSelection: (key) => selections.push(key) });
  await nextTick();
  await next();
  const row = rows()[0];
  row.focus();
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.deepEqual(selections, ['filtered:firms:0']);
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.deepEqual(selections, ['filtered:firms:0']);
});

test('a folded card with only filtered-out rows hides them and keeps its fold toggle', async (t) => {
  mount(t, { listed: [], collapsed: true });
  await nextTick();
  assert.equal(rows().length, 0);
  assert.equal(range(), undefined);
  const toggle = document.querySelector('.layer-card__toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  await nextTick();
  assert.equal(rows().length, 5);
  assert.equal(range(), '1–5 of 7');
  toggle.click();
  await nextTick();
  assert.equal(rows().length, 0);
});

test('a keyboard activation of a filtered row on a card moves focus to the new card', async (t) => {
  const onKeyboardSelection = t.mock.fn();
  const { store } = mount(t, { fromCard: true, onKeyboardSelection });
  store.open = () => {
    store.card = { key: 'fire:opened' };
    return true;
  };
  const card = document.body.appendChild(document.createElement('section'));
  card.id = 'entity-card';
  const title = card.appendChild(document.createElement('h2'));
  title.className = 'entity-card__title';
  t.after(() => card.remove());
  await nextTick();
  await next();
  const row = rows()[0];
  row.focus();
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  await nextTick();
  assert.ok(document.activeElement === row);
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  assert.ok(document.activeElement === title);
  assert.equal(onKeyboardSelection.mock.callCount(), 0);
});
