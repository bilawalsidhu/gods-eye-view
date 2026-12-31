// src/ui/views/panels/ViewContext.test.mjs — Inspect with nothing selected,
// over happy-dom: across the Inspector's 4 s tick, what shows the same stays
// as it was (no re-render, no layout read), and a changed count or age shows
// exactly as a fresh mount shows it.
import '../../../testSupport/registerDom.mjs';
import { assertSameNode } from '../../../testSupport/domAssert.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia, disposePinia } from 'pinia';
import { readFileSync } from 'node:fs';
import { INSPECTOR_PULSE_MS, useEntityCardStore } from '../../stores/entityCard.js';
import { useSmartLayersStore } from '../../stores/smartLayers.js';
import { createSmartLayersPresenter } from '../../smartLayersPresenter.js';
import { createSmartLayersController } from '../../../smartLayers/controller.js';
import { loadCities } from '../../../data/wikidataCities.js';
import { worldClock } from '../../../time/worldClock.js';
import { resetListCardMemory } from '../../kit/ContextListCard.vue';
import { COUNT_TILE_FIELDS, LAYER_CARD_FIELDS } from '../../keepShown.js';
import ViewContext from './ViewContext.vue';
import ViewWeather from './ViewWeather.vue';
import { poseAt, viewOf } from '../../../testSupport/cameraPoses.mjs';

const HERE = { lat: 30.27, lon: -97.74 };
const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 20, 8, 0, 0);

// The store builds a layer's spatial index on a timer (setTimeout 0, not
// mocked): wait for it, and for the renders after it.
const settle = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};

// An items layer with `n` records around the view centre, last updated `ageMs` ago.
function itemsLayer(id, n, ageMs, extra = {}) {
  const records = Array.from({ length: n }, (_, k) => ({
    id: `${id}-${k}`,
    name: `${id} ${k}`,
    lat: HERE.lat + k * 0.01,
    lon: HERE.lon,
  }));
  const row = {
    id,
    name: id,
    enabled: true,
    stats: { count: n, lastUpdate: Date.now() - ageMs },
  };
  row.module = { getAnalystRecords: () => records, ...extra };
  return row;
}

const SIX = ['flights', 'satellites', 'ais-live-vessels', 'local-firms', 'earthquakes', 'volcanoes'];
const THREE = SIX.slice(0, 3);
const layersOf = (ids, ageMs = 10 * MINUTE) => ids.map((id, i) => itemsLayer(id, i + 1, ageMs));

/** Inspect over the layers `build` makes, at a regional view, its tick under the test's clock. */
function fixture(t, build, { heightM = 40_000, slots } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: START });
  const rows = build();
  resetListCardMemory();
  document.body.replaceChildren();
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  let current = rows;
  const manager = {
    get layers() {
      return new Map(current.map((row) => [row.id, row]));
    },
    isEnabled: (id) => current.some((row) => row.id === id && row.enabled),
    getAll: () => current,
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
  });
  cards.publishInspectorRows(current);
  cards.setView({ center: HERE, heightM });
  cards.setViewContextShown(true, 'test');
  const apps = [];
  // Updates of the view itself, and of every component under it by name.
  const view = { updates: 0, children: {} };
  const mount = (onUpdate) => {
    const host = document.body.appendChild(document.createElement('div'));
    const app = createApp({
      render: () => h(ViewContext, { onVnodeUpdated: onUpdate }, slots),
    }).use(pinia);
    if (onUpdate)
      app.mixin({
        updated() {
          const name = this.$.type.__name;
          view.children[name] = (view.children[name] ?? 0) + 1;
        },
      });
    app.mount(host);
    apps.push(app);
    return host;
  };
  view.host = mount(() => view.updates++);
  t.after(() => {
    for (const app of apps) app.unmount();
    cards.connect(null);
    disposePinia(pinia);
  });
  return {
    cards,
    manager,
    smart: useSmartLayersStore(pinia),
    view,
    remount() {
      apps.pop().unmount();
      view.host = mount();
    },
    // Republish the layers, as the bridge does after a data poll.
    publish(next) {
      current = next;
      cards.publishInspectorRows(next);
    },
    async tick() {
      t.mock.timers.tick(INSPECTOR_PULSE_MS);
      await settle();
    },
    // What a fresh Inspect shows now, from the same state.
    async fresh() {
      const host = mount();
      await settle();
      const html = host.innerHTML;
      apps.pop().unmount();
      host.remove();
      return html;
    },
  };
}

// Counts reads of the count grid's height (a forced layout in a browser).
function spyHeight(host) {
  const grid = host.querySelector('.view-context__tiles--counts');
  assert.ok(grid, 'the count tiles show');
  const spy = { reads: 0 };
  Object.defineProperty(grid, 'offsetHeight', {
    configurable: true,
    get: () => {
      spy.reads += 1;
      return 120;
    },
  });
  return spy;
}

const tileText = (host) =>
  [...host.querySelectorAll('[data-count-layer]')].map((tile) => [
    tile.dataset.countLayer,
    tile.querySelector('strong').textContent,
    tile.querySelector('.view-context__tile-age')?.textContent ?? '',
    tile.title,
  ]);

test('count tiles that show the same across a tick stay: the grid is not measured', async (t) => {
  const scene = fixture(t, () => layersOf(SIX));
  await settle();
  assert.equal(scene.view.host.querySelectorAll('.view-context__tile-page').length, 2, 'two pages of tiles');
  const before = scene.view.host.innerHTML;
  const height = spyHeight(scene.view.host);
  await scene.tick();
  assert.equal(height.reads, 0, 'no layout read for tiles that did not change');
  assert.equal(scene.view.host.innerHTML, before);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('count tiles keep their places when the other layer refreshes', async (t) => {
  const scene = fixture(t, () => [
    itemsLayer('earthquakes', 1, MINUTE),
    itemsLayer('volcanoes', 2, 2 * MINUTE),
  ]);
  await settle();
  const ids = () => tileText(scene.view.host).map(([id]) => id);
  const before = ids();
  assert.deepEqual(before, ['earthquakes', 'volcanoes']);
  scene.publish([itemsLayer('earthquakes', 1, MINUTE), itemsLayer('volcanoes', 3, 0)]);
  await scene.tick();
  assert.deepEqual(ids(), before);
  assert.equal(tileText(scene.view.host)[1][1], '3');
  scene.smart.publish({ enabled: true, autoActiveIds: ['earthquakes'] });
  await nextTick();
  assert.deepEqual(ids(), ['volcanoes', 'earthquakes']);
});

test('a Cameras probe leaves the four manual tiles on page one through confirmation', async (t) => {
  const manual = SIX.slice(0, 4);
  let near = null;
  const { manager, publish, smart, view } = fixture(t, () => [
    ...layersOf(manual),
    { ...itemsLayer('cctv', 1, 0, { hasCamerasNear: () => near }), enabled: false },
  ]);
  const ready = Promise.withResolvers();
  manager.setEnabled = (id, enabled) => {
    publish(manager.getAll().map((row) => row.id === id ? { ...row, enabled } : row));
    return ready.promise;
  };
  const controller = createSmartLayersController({
    manager,
    camera: { pose: () => ({ ...HERE, height: 5_000 }) },
    host: { policy: { limits: { settleMs: 0, longDwellMs: 0 } } },
  });
  const presenter = createSmartLayersPresenter({ controller, store: smart });
  t.after(() => {
    presenter.destroy();
    controller.destroy();
  });
  const ids = () => tileText(view.host).map(([id]) => id);
  assert.deepEqual(ids(), manual);
  await settle();
  assert.equal(manager.isEnabled('cctv'), true);
  assert.equal(view.host.querySelectorAll('.view-context__tile-page').length, 2);
  assert.deepEqual(ids(), manual);
  near = true;
  ready.resolve(true);
  await settle();
  assert.ok(smart.autoIds.has('cctv'));
  assert.deepEqual(ids(), manual);
});

test('a change on another page of tiles does not measure the page shown', async (t) => {
  const scene = fixture(t, () => layersOf(SIX));
  await settle();
  const shown = tileText(scene.view.host).map(([id]) => id);
  assert.ok(!shown.includes('volcanoes'), 'volcanoes are on page two');
  const height = spyHeight(scene.view.host);
  const next = layersOf(SIX);
  next[5] = itemsLayer('volcanoes', 9, 10 * MINUTE);
  scene.publish(next);
  await scene.tick();
  assert.equal(height.reads, 0);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('a changed count shows on the tick as a fresh Inspect shows it', async (t) => {
  const scene = fixture(t, () => layersOf(SIX));
  await settle();
  const before = tileText(scene.view.host);
  const next = layersOf(SIX);
  next[1] = itemsLayer('satellites', 7, 10 * MINUTE);
  scene.publish(next);
  await scene.tick();
  const after = tileText(scene.view.host);
  assert.deepEqual(after[1].slice(0, 2), ['satellites', '7']);
  assert.notDeepEqual(after, before);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('a changed age shows on the tick as a fresh Inspect shows it', async (t) => {
  // 58 s old: four seconds on it reads in minutes.
  const scene = fixture(t, () => layersOf(SIX, 58_000));
  await settle();
  const before = tileText(scene.view.host);
  await scene.tick();
  const after = tileText(scene.view.host);
  assert.notDeepEqual(after.map((tile) => tile[2]), before.map((tile) => tile[2]));
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('one page of tiles is never measured, also when its counts change', async (t) => {
  const scene = fixture(t, () => layersOf(THREE));
  await settle();
  assert.equal(scene.view.host.querySelector('.view-context__tile-pages'), null, 'one page');
  const height = spyHeight(scene.view.host);
  const next = layersOf(THREE);
  next[0] = itemsLayer('flights', 9, 10 * MINUTE);
  scene.publish(next);
  await scene.tick();
  assert.equal(tileText(scene.view.host)[0][1], '9', 'the new count shows');
  assert.equal(height.reads, 0);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('tiles growing from one page to two keep page one at its height, as a fresh Inspect does', async (t) => {
  // Every count grid lays out 120 px tall.
  const proto = HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get() {
      return this.classList?.contains('view-context__tiles--counts') ? 120 : own.get.call(this);
    },
  });
  t.after(() => Object.defineProperty(proto, 'offsetHeight', own));
  // As in a browser, an observed grid reports its first width soon after.
  const { ResizeObserver: Observer } = globalThis;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      queueMicrotask(() => this.callback([{ target, contentRect: { width: 320 } }]));
    }
    unobserve() {}
    disconnect() {}
  };
  t.after(() => {
    globalThis.ResizeObserver = Observer;
  });
  const FOUR = SIX.slice(0, 4);
  const scene = fixture(t, () => layersOf(FOUR));
  await settle();
  assert.equal(scene.view.host.querySelector('.view-context__tile-pages'), null, 'one page');
  const shown = tileText(scene.view.host).map(([id]) => id);
  scene.publish(layersOf(SIX));
  await scene.tick();
  assert.equal(scene.view.host.querySelectorAll('.view-context__tile-page').length, 2, 'two pages');
  assert.deepEqual(tileText(scene.view.host).map(([id]) => id), shown, 'page one shows the same tiles');
  const grid = scene.view.host.querySelector('.view-context__tiles--counts');
  assert.equal(grid.style.minHeight, '120px');
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

// A layer that marks cities lists them past the view: composed again on
// every tick, from the layer's cities.
const CITIES = [
  { id: 'austin', name: 'Austin', lat: 30.27, lon: -97.74 },
  { id: 'waco', name: 'Waco', lat: 31.55, lon: -97.15 },
  { id: 'houston', name: 'Houston', lat: 29.76, lon: -95.37 },
];
const withCities = (rows) =>
  rows.map((row) =>
    row.id === 'volcanoes'
      ? { ...row, module: { ...row.module, getCities: () => CITIES } }
      : row,
  );
const cardText = (host) =>
  [...host.querySelectorAll('.view-context__blocks [data-layer]')].map(
    (card) => [card.dataset.layer, card.getAttribute('aria-label')],
  );

// Two cards: with three or more they start folded, their rows not shown.
const TWO = ['earthquakes', 'volcanoes'];

test('a changed count shows in its card on the tick as a fresh Inspect shows it', async (t) => {
  const scene = fixture(t, () => withCities(layersOf(SIX)));
  await settle();
  const before = cardText(scene.view.host);
  const next = withCities(layersOf(SIX));
  next[4] = itemsLayer('earthquakes', 2, 10 * MINUTE);
  scene.publish(next);
  await scene.tick();
  const after = cardText(scene.view.host);
  assert.notDeepEqual(after, before);
  assert.match(
    after.find(([id]) => id === 'earthquakes')[1],
    /· 2$/,
    'two earthquakes now',
  );
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

// At globe view a card counts the world's total; one older than half an hour
// says how old.
const worldwide = (ids, ageMs) =>
  layersOf(ids).map((row, i) => ({
    ...row,
    stats: {
      ...row.stats,
      worldwideCount: 1000 + i,
      loadedCountArea: null,
      lastUpdate: Date.now() - ageMs,
    },
  }));

test('at globe view, a card whose total ages shows it on the tick as a fresh Inspect does', async (t) => {
  // Two seconds short of half an hour: the tick makes it "Last known".
  const scene = fixture(t, () => worldwide(SIX, 30 * MINUTE - 2_000), {
    heightM: 20_000_000,
  });
  await settle();
  assert.doesNotMatch(scene.view.host.textContent, /Last known 30 min/);
  await scene.tick();
  assert.match(scene.view.host.textContent, /Last known 30 min/);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('layer cards that show the same across a tick stay: no card re-renders', async (t) => {
  const scene = fixture(t, () => withCities(layersOf(TWO)));
  await settle();
  assert.ok(scene.view.host.textContent.includes('Waco'), 'the cities list');
  const before = scene.view.host.innerHTML;
  scene.view.children = {};
  scene.view.updates = 0;
  await scene.tick();
  assert.equal(scene.view.updates, 0, 'Inspect did not render again');
  assert.equal(scene.view.children.LayerCard ?? 0, 0);
  assert.equal(scene.view.host.innerHTML, before);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});


test('a camera leaving the globe reads satellites at once and point fields when it settles', async (t) => {
  const field = t.mock.fn(() => null);
  const nearby = t.mock.fn(() => ({ pending: true }));
  const scene = fixture(t, () => [
    itemsLayer('air-quality', 1, MINUTE, { getValueAt: field }),
    itemsLayer('satellites', 1, MINUTE, { getNearbyRecords: nearby }),
  ], { heightM: 23_000_000 });
  await settle();
  const local = { center: HERE, heightM: 20_000 };
  scene.cards.setView(local, { settled: false });
  await settle();
  assert.equal(field.mock.callCount(), 0);
  assert.ok(nearby.mock.callCount());
  scene.cards.setView(local);
  await settle();
  assert.ok(field.mock.callCount());
});

test('at globe view, cards that show the same across a tick stay', async (t) => {
  const scene = fixture(t, () => worldwide(SIX, 40 * MINUTE), {
    heightM: 20_000_000,
  });
  await settle();
  assert.match(scene.view.host.textContent, /Last known 40 min/);
  const before = scene.view.host.innerHTML;
  scene.view.children = {};
  scene.view.updates = 0;
  await scene.tick();
  assert.equal(scene.view.updates, 0, 'Inspect did not render again');
  assert.equal(scene.view.children.LayerCard ?? 0, 0);
  assert.equal(scene.view.host.innerHTML, before);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});


// A busy view: a reading at the centre, a weather row, a map overlay, a
// layer's own summary and a reading on an items layer, beside the cards.
function busy() {
  const rows = withCities(layersOf(SIX));
  const quakes = rows.find((row) => row.id === 'earthquakes');
  const records = quakes.module.getAnalystRecords();
  quakes.module = {
    ...quakes.module,
    getContextPopulation: () => records,
    getContextSummary: ({ population }) => ({
      headline: `${(population ?? records).length} quakes`,
      bands: [{ label: 'M4+', count: 1 }],
      items: [],
    }),
  };
  const volcanoes = rows.find((row) => row.id === 'volcanoes');
  volcanoes.module = {
    ...volcanoes.module,
    getValueAt: () => ({ value: 'Low', short: 'Low' }),
  };
  const field = (id, value) => ({
    id,
    name: id,
    enabled: true,
    stats: { lastUpdate: Date.now() - 10 * MINUTE },
    module: { getValueAt: () => ({ value }) },
  });
  return [
    ...rows,
    field('ocean-currents', '0.4 m/s'),
    field('wind', '12 km/h'),
    {
      id: 'openseamap',
      name: 'Sea marks',
      enabled: true,
      stats: { lastUpdate: Date.now() - 10 * MINUTE },
      module: {},
    },
  ];
}

test('a busy view across an unchanged tick: nothing renders again, and it shows as a fresh Inspect does', async (t) => {
  const scene = fixture(t, busy);
  await settle();
  const text = scene.view.host.textContent;
  for (const shown of ['0.4 m/s', '12 km/h', 'Sea marks', 'quakes', 'Low'])
    assert.ok(text.includes(shown), `${shown} shows`);
  const before = scene.view.host.innerHTML;
  scene.view.children = {};
  scene.view.updates = 0;
  await scene.tick();
  assert.equal(scene.view.updates, 0, 'Inspect did not render again');
  assert.deepEqual(scene.view.children, {});
  assert.equal(scene.view.host.innerHTML, before);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('a busy view whose readings and counts change shows them as a fresh Inspect does', async (t) => {
  const scene = fixture(t, busy);
  await settle();
  const next = busy().map((row) =>
    row.id === 'ocean-currents'
      ? { ...row, module: { getValueAt: () => ({ value: '0.9 m/s' }) } }
      : row.id === 'earthquakes'
        ? { ...row, stats: { ...row.stats, count: 6, lastUpdate: Date.now() } }
        : row,
  );
  scene.publish(next);
  await scene.tick();
  assert.ok(scene.view.host.textContent.includes('0.9 m/s'));
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

// A kept card shows what it showed: every field read from a card must be
// compared.
test('every layer card field the panel reads is compared', () => {
  const source = readFileSync(
    new URL('./ViewContext.vue', import.meta.url),
    'utf8',
  );
  const read = new Set(
    [...source.matchAll(/(?<![.\w])card\.(\w+)/g)].map((match) => match[1]),
  );
  assert.ok(read.size >= 15, 'the card reads were found');
  for (const field of read)
    assert.ok(LAYER_CARD_FIELDS.includes(field), `${field} is compared`);
});

// A kept tile shows what it showed: every field the count tiles' template
// and caption helper read must be compared.
test('every count tile field the template reads is compared', () => {
  const source = readFileSync(new URL('./ViewContext.vue', import.meta.url), 'utf8');
  const start = source.indexOf('v-for="tile in shownTiles"');
  const block = source.slice(source.lastIndexOf('<component', start), source.indexOf('</component>', start));
  const captionStart = source.indexOf('function countCaptionLead(tile)');
  assert.ok(captionStart >= 0, 'the caption helper was found');
  const caption = source.slice(captionStart, source.indexOf('\n}', captionStart) + 2);
  const read = new Set([...`${block}\n${caption}`.matchAll(/\btile\.(\w+)/g)].map((match) => match[1]));
  assert.ok(read.size >= 8, 'the block was found');
  for (const field of read) assert.ok(COUNT_TILE_FIELDS.includes(field), `${field} is compared`);
});

/** Animation frames the test runs itself: `run()` runs those asked for so far. */
function heldFrames(t) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const hadCancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  let next = 1;
  const asked = new Map();
  globalThis.requestAnimationFrame = (run) => {
    asked.set(next, run);
    return next++;
  };
  globalThis.cancelAnimationFrame = (id) => asked.delete(id);
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'requestAnimationFrame', had);
    else delete globalThis.requestAnimationFrame;
    if (hadCancel) Object.defineProperty(globalThis, 'cancelAnimationFrame', hadCancel);
    else delete globalThis.cancelAnimationFrame;
  });
  return {
    get pending() {
      return asked.size;
    },
    async run() {
      const runs = [...asked.values()];
      asked.clear();
      for (const run of runs) run(0);
      await settle();
    },
  };
}

test('while the camera moves, cards take their new rows on the next frames; once it settles, at once', async (t) => {
  const frames = heldFrames(t);
  const scene = fixture(t, () => withCities(layersOf(SIX)));
  await settle();
  const before = cardText(scene.view.host);
  const quakes = (text) => text.find(([id]) => id === 'earthquakes')[1];
  // A view read while the camera moves, then the layers' new counts.
  scene.cards.setView({ center: HERE, heightM: 40_000 }, { settled: false });
  const next = withCities(layersOf(SIX));
  next[4] = itemsLayer('earthquakes', 2, 10 * MINUTE);
  scene.publish(next);
  await scene.tick();
  assert.equal(quakes(cardText(scene.view.host)), quakes(before), 'the card shows its rows until its turn');
  assert.ok(frames.pending > 0, 'its rows wait for a frame');
  while (frames.pending) await frames.run();
  assert.match(quakes(cardText(scene.view.host)), /· 2$/, 'two earthquakes now');
  // Settled: a change shows on the read itself.
  scene.cards.setView({ center: HERE, heightM: 40_000 });
  const settledNext = withCities(layersOf(SIX));
  settledNext[4] = itemsLayer('earthquakes', 3, 10 * MINUTE);
  scene.publish(settledNext);
  await scene.tick();
  assert.match(quakes(cardText(scene.view.host)), /· 3$/);
  assert.equal(frames.pending, 0);
  assert.equal(scene.view.host.innerHTML, await scene.fresh());
});

test('replay minute updates redraw HeaderClock without re-rendering ViewContext or LayerCard', async (t) => {
  const scene = fixture(t, () => layersOf(SIX));
  t.after(() => worldClock.goLive());
  worldClock.pause();
  worldClock.seek(Date.UTC(2026, 2, 20, 13, 25));
  await settle();
  const header = () => scene.view.host.querySelector('.view-context__region');
  assert.match(header().textContent, /13:25 UTC/);
  scene.view.updates = 0;
  scene.view.children = {};
  worldClock.seek(Date.UTC(2026, 2, 20, 13, 26));
  await settle();
  assert.match(header().textContent, /13:26 UTC/);
  assert.equal(scene.view.updates, 0);
  assert.equal(scene.view.children.LayerCard ?? 0, 0);
});

const cardOrder = (host) =>
  [...host.querySelectorAll('.layer-card[data-layer]')].map((card) => card.dataset.layer);

function distantFlights() {
  const row = itemsLayer('flights', 1, MINUTE);
  row.module.getAnalystRecords()[0].lat += 20;
  return row;
}

test('flights beyond the view keep their place ahead of layers in view', async (t) => {
  const { view } = fixture(t, () => [distantFlights(), ...layersOf(THREE.slice(1))]);
  await settle();
  assert.deepEqual(cardOrder(view.host), THREE);
});

test('a card opened from its tile still leads when Inspect mounts again', async (t) => {
  const { view, remount } = fixture(t, () => layersOf(THREE));
  await settle();
  view.host.querySelector('[data-count-layer="satellites"]').click();
  await nextTick();
  assert.equal(cardOrder(view.host)[0], 'satellites');
  remount();
  await settle();
  assert.equal(cardOrder(view.host)[0], 'satellites');
});

test('Smart Layers cards follow manual layers in arrival order', async (t) => {
  const { smart, view } = fixture(t, () => layersOf(THREE));
  smart.publish({ enabled: true, autoActiveIds: ['satellites'] });
  await settle();
  assert.deepEqual(cardOrder(view.host), ['flights', 'ais-live-vessels', 'satellites']);
  smart.publish({ enabled: true, autoActiveIds: ['satellites', 'flights'] });
  await nextTick();
  assert.deepEqual(cardOrder(view.host), ['ais-live-vessels', 'satellites', 'flights']);
});

test('Smart Layers keeps the Cameras list between earlier and later arrivals', async (t) => {
  const slots = { cameras: () => h('div', { class: 'layer-card', 'data-layer': 'cctv' }) };
  const { smart, view } = fixture(t, () => layersOf([...THREE, 'cctv']), { slots });
  smart.publish({ enabled: true, autoActiveIds: ['satellites', 'cctv'] });
  await settle();
  assert.deepEqual(cardOrder(view.host), ['flights', 'ais-live-vessels', 'satellites', 'cctv']);
  smart.publish({ enabled: true, autoActiveIds: ['satellites', 'cctv', 'flights'] });
  await nextTick();
  assert.deepEqual(cardOrder(view.host), ['ais-live-vessels', 'satellites', 'cctv', 'flights']);
});

test('two manual item layers stay open with two Smart Layers cards', async (t) => {
  const { smart, view } = fixture(t, () => layersOf(SIX.slice(0, 4)));
  smart.publish({ enabled: true, autoActiveIds: SIX.slice(2, 4) });
  await settle();
  const toggles = [...view.host.querySelectorAll('.layer-card[data-layer] .layer-card__toggle')];
  assert.equal(toggles.length, 4);
  for (const toggle of toggles) assert.equal(toggle.getAttribute('aria-expanded'), 'true');
});

test('a layer has its card while enabling and keeps it when ready', async (t) => {
  const loading = {
    ...itemsLayer('flights', 0, 0),
    enabled: false,
    lifecycleState: 'enabling',
    stats: { loading: true },
  };
  const others = layersOf(SIX.slice(1, 5));
  const { view, publish } = fixture(t, () => [loading, ...others]);
  await settle();
  const card = () => view.host.querySelector('.layer-card[data-layer="flights"]');
  const first = card();
  assert.ok(first);
  assert.match(first.textContent, /Loading|…/);
  const firstTile = () => view.host.querySelector('[data-count-layer]');
  assert.equal(firstTile().dataset.countLayer, 'flights');
  assert.equal(firstTile().querySelector('.view-context__tile-on').textContent, 'On');
  assert.equal(firstTile().querySelector('strong').textContent, '—');
  publish([...layersOf(['flights']), ...others]);
  await settle();
  assert.equal(card(), first);
  assert.equal(firstTile().dataset.countLayer, 'flights');
  assert.equal(firstTile().querySelector('strong').textContent, '1');
});

test('a folded card stays folded when only the closest rows are available', async (t) => {
  const { cards, view } = fixture(t, () => {
    const rows = layersOf(SIX.slice(0, 5));
    for (const quake of rows[4].module.getAnalystRecords()) quake.lat += 3;
    return rows;
  });
  cards.setView({
    center: HERE,
    heightM: 40_000,
    rect: { west: HERE.lon - 1, east: HERE.lon + 1, south: HERE.lat - 1, north: HERE.lat + 1 },
  });
  await settle();
  assert.equal(cardOrder(view.host).length, 5);
  const card = view.host.querySelector('.layer-card[data-layer="earthquakes"]');
  assert.match(card.textContent, /None in view/);
  assert.equal(card.querySelector('.layer-card__toggle').getAttribute('aria-expanded'), 'false');
});

test('a small zoom keeps the second page of a layer card', async (t) => {
  const { cards, view } = fixture(t, () => [itemsLayer('earthquakes', 12, MINUTE)], { heightM: 200_000 });
  await settle();
  const range = () => view.host.querySelector('.layer-card [data-list-range]').textContent;
  view.host.querySelector('.layer-card [data-list-next]').click();
  await nextTick();
  assert.equal(range(), '6–10 of 12');
  cards.setView({ center: HERE, heightM: 198_000 });
  await settle();
  assert.equal(range(), '6–10 of 12');
});

test('weather and recent imagery follow the layer cards', async (t) => {
  const { cards, view } = fixture(t, () => layersOf(THREE));
  cards.publishViewImagery({ day: '2026-12-03', resolutionM: 30 });
  await settle();
  const layers = view.host.querySelector('.view-context__cards');
  for (const selector of ['.view-context__weather', '[data-imagery-row]']) {
    const row = view.host.querySelector(selector);
    assert.ok(row, selector);
    assert.ok(layers.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING, selector);
  }
});

test('an idle Overhead range keeps an inert slot at country scale', async (t) => {
  const { view } = fixture(t, () => layersOf(['satellites']), { heightM: 3_000_000 });
  await settle();
  const range = view.host.querySelector('.view-context__radius--idle');
  assert.ok(range);
  assert.ok(range.hasAttribute('inert'));
  assert.equal(range.getAttribute('aria-hidden'), 'true');
});

test('point weather keeps one block while reading and when loaded', async (t) => {
  const host = document.createElement('div');
  const app = createApp({
    data: () => ({ weatherNow: null }),
    render() {
      return h(ViewWeather, { pointWeather: true, weatherNow: this.weatherNow });
    },
  });
  const weather = app.mount(host);
  t.after(() => app.unmount());
  const point = host.querySelector('.view-context__weather-point');
  assert.ok(point);
  assert.ok(point.querySelector('.spot-conditions__weather-wait'));
  weather.weatherNow = { temperature: '18 °C', conditions: 'Clear', facts: [] };
  await nextTick();
  assert.ok(point.querySelector('.spot-conditions__weather-now'));
  assert.equal(host.querySelector('.view-context__weather-point'), point);
});

test('the first render after remount already shows the last place name', async (t) => {
  const center = { lat: 37.77, lon: -122.42 };
  await loadCities(async () => Response.json({
    rows: [['San Francisco', center.lat, center.lon, 800000, 'US', 'Q62']],
  }));
  const { view, cards, remount } = fixture(t, () => []);
  cards.setView({ center, heightM: 40_000 });
  await settle();
  const title = () => view.host.querySelector('.view-context__title--place span').textContent;
  assert.equal(title(), 'Near San Francisco, United States');
  remount();
  assert.equal(title(), 'Near San Francisco, United States');
});

test('the full place name follows the view in both the text and the title', async (t) => {
  const center = { lat: 37.77, lon: -122.42 };
  await loadCities(async () => Response.json({
    rows: [['San Francisco', center.lat, center.lon, 800000, 'US', 'Q62']],
  }));
  const { view, cards } = fixture(t, () => []);
  const name = view.host.querySelector('.view-context__title--place > span');
  cards.setView({ center, heightM: 40_000 });
  await settle();
  assert.equal(name.textContent, 'Near San Francisco, United States');
  assert.equal(name.title, name.textContent);
  cards.setView({ center: HERE, heightM: 40_000 });
  await settle();
  assert.equal(name.textContent, 'This view');
  assert.equal(name.title, name.textContent);
});

test('an enabling item layer without a worldwide summary has an On tile', async (t) => {
  const { view } = fixture(t, () => [{
    ...itemsLayer('earthquakes', 0, 0),
    enabled: false,
    lifecycleState: 'enabling',
    stats: { loading: true },
  }]);
  await settle();
  const tile = view.host.querySelector('[data-count-layer="earthquakes"]');
  assert.ok(tile);
  assert.match(tile.querySelector('.view-context__tile-label').textContent, /Earthquakes/);
  assert.equal(tile.querySelector('.view-context__tile-on').textContent, 'On');
});

test('focus on the Overhead range moves to the cards when the range turns idle', async (t) => {
  const { cards, view } = fixture(t, () => layersOf(['satellites']), { heightM: 500_000 });
  await settle();
  const input = view.host.querySelector('.view-context__radius input');
  input.focus();
  assertSameNode(document.activeElement, input);
  cards.setView({ center: HERE, heightM: 3_000_000 });
  await settle();
  assert.ok(view.host.querySelector('.view-context__radius--idle'));
  assertSameNode(document.activeElement, view.host.querySelector('.view-context__cards'));
});

test('the Cameras and Radio tiles open their lists only once the layer is on', async (t) => {
  const starting = (id) => ({ ...itemsLayer(id, 0, 0), enabled: false, lifecycleState: 'enabling', stats: { loading: true } });
  const slots = { cameras: () => h('div', { 'data-list-card': 'cctv' }, [h('h4', { tabindex: '-1' })]) };
  const { cards, view, publish } = fixture(t, () => [...layersOf(['flights']), starting('cctv'), starting('radio')], { slots });
  await settle();
  const tile = (id) => view.host.querySelector(`[data-count-layer="${id}"]`);
  for (const id of ['cctv', 'radio']) {
    assert.equal(tile(id).tagName, 'DIV', id);
    tile(id).click();
  }
  await nextTick();
  assert.equal(cards.leadLayer, '');
  assert.equal(view.host.querySelector('.layer-card[data-layer="flights"] .layer-card__toggle').getAttribute('aria-expanded'), 'true');
  publish(layersOf(['flights', 'cctv', 'radio']));
  await settle();
  for (const id of ['cctv', 'radio']) assert.equal(tile(id).tagName, 'BUTTON', id);
  tile('cctv').click();
  await nextTick();
  assert.equal(cards.leadLayer, 'cctv');
  assertSameNode(document.activeElement, view.host.querySelector('[data-list-card="cctv"] h4'));
});

test('point readings go with the globe view a rising camera enters', async (t) => {
  const read = t.mock.fn((lat) => ({ value: `reading @${lat}` }));
  const scene = fixture(t, () => [
    itemsLayer('air-quality', 1, MINUTE, { getValueAt: read }),
    { id: 'wind', name: 'Wind', enabled: true, stats: { lastUpdate: Date.now() }, module: { getValueAt: read } },
  ]);
  await settle();
  assert.match(scene.view.host.textContent, /reading @30\.27/);
  const high = { center: { lat: 50, lon: 10 }, heightM: 20_000_000 };
  scene.cards.setView(high, { settled: false });
  await settle();
  assert.match(scene.view.host.textContent, /Globe view/);
  assert.doesNotMatch(scene.view.host.textContent, /reading @/);
  // Back below globe height, still moving: the last settled point's again.
  scene.cards.setView({ center: HERE, heightM: 40_000 }, { settled: false });
  await settle();
  assert.match(scene.view.host.textContent, /reading @30\.27/);
});

test('a follow from globe height keeps every weather layer\'s row until the stop reads it', async (t) => {
  const read = t.mock.fn(() => ({ value: 'read here' }));
  const field = (id) => ({ id, name: id, enabled: true, stats: { lastUpdate: Date.now() }, module: { getValueAt: read } });
  const scene = fixture(t, () => [
    itemsLayer('air-quality', 1, MINUTE, { getValueAt: read }),
    itemsLayer('earthquakes', 1, MINUTE),
    field('wind'),
    field('ocean-currents'),
  ], { heightM: 9_000_000 });
  await settle();
  const rowOf = (id) => scene.view.host.querySelector(`.view-context__weather-layers [data-layer="${id}"]`)?.textContent ?? '';
  // Far from the one station, so Air Quality has no card of its own.
  const there = { center: { lat: 50, lon: 10 }, heightM: 21_000 };
  scene.cards.setView(there, { settled: false });
  await scene.tick();
  assert.match(rowOf('wind'), /Updated/);
  assert.match(rowOf('air-quality'), /None in view/);
  assert.doesNotMatch(rowOf('air-quality'), /…/);
  assert.match(scene.view.host.querySelector('[data-layer="ocean-currents"]')?.textContent ?? '', /Updated/);
  const heading = () => [...scene.view.host.querySelectorAll('h4')].some((h) => /At the centre of the view/.test(h.textContent));
  assert.equal(heading(), false);
  assert.equal(read.mock.callCount(), 0);
  scene.cards.setView(there);
  await settle();
  assert.equal(heading(), true);
  for (const id of ['wind', 'air-quality']) assert.match(rowOf(id), /read here/);
});

const spread = (id) => {
  const row = itemsLayer(id, 1, MINUTE);
  const records = [
    { id: `${id}-here`, name: 'here', lat: HERE.lat, lon: HERE.lon },
    ...Array.from({ length: 500 }, (_, k) => ({ id: `${id}-${k}`, name: `${k}`, lat: -40 + k * 0.01, lon: 20 })),
  ];
  row.stats.count = records.length;
  row.module.getAnalystRecords = () => records;
  return row;
};

test('a mode change while the camera moves shows each card its new count at once', async (t) => {
  heldFrames(t);
  const scene = fixture(t, () => TWO.map(spread), { heightM: 20_000_000 });
  scene.cards.setView(viewOf(poseAt(HERE.lat, HERE.lon, 20_000_000)));
  await settle();
  scene.cards.setView(viewOf(poseAt(HERE.lat, HERE.lon, 20_000)), { settled: false });
  await settle();
  for (const id of TWO) assert.match(cardText(scene.view.host).find((card) => card[0] === id)[1], /In view · 1$/);
});

test('a list left on page two at globe view starts at page one below it', async (t) => {
  const scene = fixture(t, () => [itemsLayer('earthquakes', 40, MINUTE)], { heightM: 20_000_000 });
  await settle();
  const range = () => scene.view.host.querySelector('.view-context__blocks [data-layer="earthquakes"]').textContent.match(/\d+–\d+ of \d+/)?.[0];
  const next = () => [...scene.view.host.querySelectorAll('.view-context__blocks [data-layer="earthquakes"] button')].find((b) => /Next/.test(b.getAttribute('aria-label') ?? b.textContent));
  next().click();
  await settle();
  assert.match(range(), /^6–10/);
  scene.cards.setView({ center: HERE, heightM: 100_000 }, { settled: false });
  await settle();
  assert.match(range(), /^1–5/);
  next().click();
  await settle();
  scene.cards.setView({ center: { lat: 30.3, lon: -97.7 }, heightM: 100_000 }, { settled: false });
  await settle();
  assert.match(range(), /^6–10/, 'kept while following');
});

for (const [from, waits] of [[9_000_000, false], [1_500_000, false], [40_000, true]])
  test(`a follow from ${from / 1000} km ${waits ? 'waits' : 'does not wait'} for the weather here`, async (t) => {
    const scene = fixture(t, () => layersOf(['earthquakes']), { heightM: from });
    await settle();
    scene.cards.setView({ center: { lat: 31, lon: -97 }, heightM: 21_000 }, { settled: false });
    await settle();
    assert.equal(/Reading conditions here/.test(scene.view.host.textContent), waits);
    // From country scale the clock was already waiting for its zone.
    if (from !== 1_500_000) assert.equal(/local time loading/.test(scene.view.host.textContent), waits);
    scene.cards.setView({ center: { lat: 31, lon: -97 }, heightM: 21_000 });
    await settle();
    assert.match(scene.view.host.textContent, /Reading conditions here/);
    assert.match(scene.view.host.textContent, /local time loading/);
  });

test('with no layer on, the Weather tile waits for a stop below globe height', async (t) => {
  const scene = fixture(t, () => [], { heightM: 9_000_000 });
  await settle();
  const tile = () => scene.view.host.querySelector('[data-context-section="weather"]');
  scene.cards.setView({ center: HERE, heightM: 21_000 }, { settled: false });
  await settle();
  assert.equal(Boolean(tile()), false);
  scene.cards.setView({ center: HERE, heightM: 21_000 });
  await settle();
  assert.equal(Boolean(tile()), true);
});
