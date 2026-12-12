import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { createPinia } from 'pinia';
import { createApp, h, nextTick, ref, unref } from 'vue';
import LayerCard from './views/panels/LayerCard.vue';
import FilteredOut from './views/panels/FilteredOut.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { placeIdentity } from './placeCard.js';
import { cardShown } from './cardsShown.js';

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
    // The centre, a number or a ref; and the rows outside the filter, when
    // not ROWS: a function read on every ask.
    lat = 0,
    outside = null,
  } = {},
) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const revealed = [];
  const calls = [];
  let length = ROWS.length;
  let dropped = null;
  const module = {
    getRowControls: () => ({
      slider: { min: 0, value: minimum, valueText: `≥ ${minimum} MW` },
    }),
    getFilteredOutCount: () => (outside ? outside().length : length),
    getFilteredOutNearest: (atLat, atLon) => {
      calls.push([atLat, atLon]);
      return outside
        ? { rows: outside(), total: outside().length }
        : {
            rows: ROWS.slice(0, length).filter((row) => row.key !== dropped),
            total: 9,
          };
    },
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
              lat: unref(lat),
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
    calls,
    shorten() {
      length = 3;
      store.layerRevision++;
    },
    dropKey(key) {
      dropped = key;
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
      assert.deepEqual(
        selected[0][1],
        fromCard
          ? { fromCard: true, viaKey: 'filtered:firms:1' }
          : { fromCard: false },
      );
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

test('Back to a fire opened from Outside the filter draws it past the filter again', () => {
  const pinia = createPinia();
  const store = useEntityCardStore(pinia);
  const key = 'fire-1';
  let revealed = null;
  const module = {
    revealFire: (next) => {
      revealed = next || null;
      return true;
    },
    revealedFireKey: () => revealed,
    // The filtered layer reads the detection only while it is drawn.
    getContextRecord: (id) =>
      revealed === id
        ? {
            id,
            key,
            frp: 42,
            acquiredAt: Date.now() - 3_600_000,
            lat: 30.27,
            lon: -97.74,
          }
        : null,
  };
  const row = { id: 'local-firms', name: 'Fires', enabled: true, module };
  const manager = {
    layers: new Map([['local-firms', row]]),
    isEnabled: (id) => id === 'local-firms',
    getAll: () => [row],
    subscribe: () => () => {},
  };
  store.connect({
    dataManager: () => manager,
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
  });
  try {
    module.revealFire(key);
    assert.equal(store.open({ layerId: 'local-firms', id: key }), true);
    store.open(
      placeIdentity({ name: 'Near', lat: 30.27, lon: -97.74, from: 'spot' }),
      { fromCard: true },
    );
    // The bridge lets the fire go once its card is left.
    module.revealFire(null);
    assert.equal(store.back(), true);
    assert.equal(module.revealedFireKey(), key);
    assert.equal(store.card.identity.id, key);
    assert.equal(store.lost, false);
  } finally {
    store.connect(null);
  }
});

test('a filtered row dropped by a refresh hands focus to the row now in its place', async (t) => {
  // Opened from a card with no #entity-card on the page, as under a
  // standalone mission card.
  const { dropKey } = mount(t, { fromCard: true });
  await nextTick();
  await next();
  const row = rows()[1];
  row.focus();
  assertSameNode(document.activeElement, row);
  dropKey('firms:1');
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await nextTick();
  assert.ok(
    document.activeElement !== document.body,
    'focus must not fall to the page',
  );
  assert.equal(document.activeElement.dataset.rowKey, 'filtered:firms:2');
});

test('a folded card skips ranking excluded fires when the centre changes', async (t) => {
  const lat = ref(0);
  const { calls } = mount(t, {
    listed: [
      { key: 'a', title: 'a', identity: { layerId: 'local-firms', id: 'a' } },
    ],
    collapsed: true,
    lat,
  });
  await nextTick();
  assert.equal(
    document.querySelector('.layer-card__toggle').getAttribute('aria-expanded'),
    'false',
  );
  calls.length = 0;
  for (const v of [1, 2, 3]) {
    lat.value = v;
    await nextTick();
  }

  assert.equal(calls.length, 0, 'folded card should not rank excluded fires');
});

// Detections X and Y keep stable keys; FIRE-<index> is regenerated per FIRMS fetch.
test('the saved focus key of an outside-the-filter row follows the detection, not its snapshot index', async (t) => {
  let outside = [
    { id: 'FIRE-00001', key: 'firms:X', frp: 1, lat: 0, lon: 0, distanceKm: 1 },
    { id: 'FIRE-00002', key: 'firms:Y', frp: 1, lat: 0, lon: 0, distanceKm: 2 },
  ];
  const saved = [];
  const { store, selected } = mount(t, {
    listed: [],
    outside: () => outside,
    onKeyboardSelection: (k) => saved.push(k),
  });
  const opened = () => selected.map(([identity]) => identity.id);
  await nextTick();
  const x = document.querySelector('[data-filtered-row="FIRE-00001"]');
  x.focus();
  x.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.deepEqual(opened(), ['firms:X']);
  // The 10-minute refresh renumbers: Y inherits X's old index.
  outside = [
    { id: 'FIRE-00001', key: 'firms:Y', frp: 1, lat: 0, lon: 0, distanceKm: 2 },
    { id: 'FIRE-00007', key: 'firms:X', frp: 1, lat: 0, lon: 0, distanceKm: 1 },
  ];
  store.layerRevision++;
  await nextTick();
  // ContextView restores focus to the [data-row-key] equal to the saved key, and Enter activates it.
  const target = [...document.querySelectorAll('[data-row-key]')].find(
    (el) => el.dataset.rowKey === saved[0],
  );
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.equal(
    opened().at(-1),
    'firms:X',
    `restored focus reopened ${opened().at(-1)}`,
  );
});

test('the export reads the filtered-out rows on the card’s page', async (t) => {
  mount(t);
  await nextTick();
  await next();
  await nextTick();
  const view = cardShown(t.name);
  assert.equal(view.page, 1);
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.beyond, []);
  assert.deepEqual(
    view.filteredOut.map((row) => row.id),
    ROWS.slice(0, 5).map((row) => row.id),
  );
  await next();
  await nextTick();
  assert.deepEqual(
    cardShown(t.name).filteredOut.map((row) => row.id),
    ROWS.slice(5).map((row) => row.id),
  );
});
