// A satellite's card: the ground view under it frames the swath at a little
// under half its width, true to scale, with Esri's place names round it, a
// faint swath outline and a credit naming every source; the hero keeps its own height;
// the orbit class and inclination are tiles of their own. Over happy-dom;
// the stylesheet is checked where layout matters.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import {
  GROUND_VIEW_WIDTH_PX,
  GROUND_ZOOM,
  SWATH_SHARE,
  TRACK_ARROW_AHEAD_PX,
  groundFrame,
  groundTrackPaths,
} from './satelliteSwath.js';
import {
  ESRI_IMAGERY_PLACES_CARD_CREDIT,
  ESRI_IMAGERY_PLACES_CREDIT,
  ESRI_PLACES_TILES,
} from '../maps/attribution.js';
import SatelliteGroundView from './views/panels/SatelliteGroundView.vue';
import { setCardImagery, tileBlock } from './mapTiles.js';
import EntityPreview from './views/panels/EntityPreview.vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const css = withoutComments(
  fs.readFileSync(new URL('./styles/entity-card.css', import.meta.url), 'utf8'),
);
const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`))?.[1];
};
const turn = () => new Promise((resolve) => setImmediate(resolve));
const METRES_PER_PIXEL_Z0 = 156_543.03;

test('the swath takes 40 to 50% of the width, from a narrow sensor to a wide one, anywhere', () => {
  for (const width of [280, GROUND_VIEW_WIDTH_PX, 420])
    for (const lat of [0, 30, -45, 60, 75])
      for (const swathKm of [5, 13, 60, 185, 290, 700, 1000, 2330, 3000]) {
        const frame = groundFrame(lat, swathKm, width);
        const share = frame.swathPx / width;
        const at = `${swathKm} km at ${lat}° in ${width} px`;
        // Far north or south the map stretches a very wide swath past what
        // the widest zoom can frame; it then takes more of the view.
        if (frame.zoom === GROUND_ZOOM.min && share > 0.5)
          assert.ok(Math.abs(lat) >= 70 && swathKm >= 3000, `${at}: ${share}`);
        else assert.ok(share >= 0.4 && share <= 0.5, `${at}: ${share}`);
        assert.ok(Number.isInteger(frame.zoom), at);
        assert.ok(
          frame.zoom >= GROUND_ZOOM.min && frame.zoom <= GROUND_ZOOM.max,
          at,
        );
        // The scaled 3 by 3 block reaches past both edges.
        assert.ok(256 * frame.scale >= width / 2, `${at}: ${frame.scale}`);
        // Tiles are never shrunk below half or stretched past twice.
        assert.ok(
          frame.scale > 0.5 && frame.scale <= 2,
          `${at}: ${frame.scale}`,
        );
      }
  assert.equal(SWATH_SHARE, 0.45);
});

test('ground framing uses the local approximate swath width and keeps the tiles covered', () => {
  for (const [lat, swathKm] of [
    [0, 290],
    [52, 185],
    [-70, 2330],
    [10, 11000],
  ]) {
    const frame = groundFrame(lat, swathKm, 360);
    const metresPerPixel =
      (METRES_PER_PIXEL_Z0 * Math.cos((lat * Math.PI) / 180)) /
      2 ** frame.zoom /
      frame.scale;
    assert.ok(
      Math.abs((frame.swathPx * metresPerPixel) / 1000 - swathKm) < 1e-6,
      `${swathKm} km at ${lat}°`,
    );
  }
  // Wider swaths stand further back.
  const zooms = [5, 50, 500, 3000].map((km) => groundFrame(20, km).zoom);
  assert.deepEqual(
    zooms,
    [...zooms].sort((a, b) => b - a),
  );
  // A swath too wide for the widest zoom still fills the view with tiles.
  const huge = groundFrame(0, 11000, 360);
  assert.equal(huge.zoom, GROUND_ZOOM.min);
  assert.ok(256 * huge.scale >= 180);
  // Before layout the usual width is used; no swath, no frame.
  assert.deepEqual(groundFrame(10, 290, 0), groundFrame(10, 290));
  assert.equal(groundFrame(10, 0), null);
  assert.equal(groundFrame(Number.NaN, 290), null);
});

function mount(t, props, shown = null) {
  const realFetch = globalThis.fetch;
  // The cities pack stays off the network.
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const live = shown || props;
  const app = createApp({ render: () => h(SatelliteGroundView, { ...live }) });
  app.mount(host);
  t.after(() => {
    app.unmount();
    globalThis.fetch = realFetch;
  });
  return (selector) => [...host.querySelectorAll(selector)];
}

test('the high-latitude swath follows the geographic radius through the tile projection', async (t) => {
  const lat = 75;
  const lon = 179;
  const swathKm = 2000;
  const $$ = mount(t, { lat, lon, active: true, swathKm });
  await turn();
  await nextTick();

  const path = $$('.satellite-ground__swath-edge')[0];
  assert.ok(path, 'a projected outline is drawn rather than a screen circle');
  assert.ok(
    path.closest('.satellite-ground__scale'),
    'the outline shares the tiles’ scale',
  );
  const { zoom } = groundFrame(lat, swathKm);
  const toTileY = (degrees) => {
    const phi = (degrees * Math.PI) / 180;
    return (1 - Math.asinh(Math.tan(phi)) / Math.PI) * 128 * 2 ** zoom;
  };
  const radiusDeg = (swathKm / 2 / 6371) * (180 / Math.PI);
  const offsets = [
    ...path.getAttribute('d').matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g),
  ].map(([, x, y]) => [Number(x), Number(y)]);
  const ys = offsets.map(([, y]) => y);
  assert.ok(
    Math.abs(Math.min(...ys) - (toTileY(lat + radiusDeg) - toTileY(lat))) <
      0.002,
  );
  assert.ok(
    Math.abs(Math.max(...ys) - (toTileY(lat - radiusDeg) - toTileY(lat))) <
      0.002,
  );
  assert.ok(
    Math.abs(Math.min(...ys)) > 1.7 * Math.max(...ys),
    'the north edge stretches more',
  );
  assert.ok(
    offsets.every(([x]) => Math.abs(x) < (2 ** zoom * 256) / 4),
    'no seam at the dateline',
  );
});

test('a footprint including a pole fills to the map limit without closing its visible outline', async (t) => {
  const $$ = mount(t, { lat: 83, lon: -20, active: true, swathKm: 2200 });
  await turn();
  await nextTick();
  const edge = $$('.satellite-ground__swath-edge')[0]?.getAttribute('d');
  const fill = $$('.satellite-ground__swath-fill')[0]?.getAttribute('d');
  assert.equal(
    edge.match(/M/g).length,
    2,
    'the outline crosses the wrapped tile seam',
  );
  assert.doesNotMatch(edge, /Z/, 'no artificial stroke across the pole cap');
  assert.equal(
    fill.match(/Z/g).length,
    2,
    'the fill closes each copy at the tile limit',
  );
});

test('the view draws the framed zoom and scale, with place names over the imagery and a short credit', async (t) => {
  const $$ = mount(t, { lat: 48.85, lon: 2.35, active: true, swathKm: 290 });
  await turn();
  await nextTick();
  const frame = groundFrame(48.85, 290);
  const tiles = $$(
    '.satellite-ground__tile:not(.satellite-ground__tile--labels)',
  );
  const labels = $$('.satellite-ground__tile--labels');
  assert.equal(tiles.length, 9);
  assert.equal(labels.length, 9);
  for (const img of tiles)
    assert.match(
      img.getAttribute('src'),
      new RegExp(`World_Imagery/MapServer/tile/${frame.zoom}/`),
    );
  for (const img of labels)
    assert.ok(
      img
        .getAttribute('src')
        .startsWith(ESRI_PLACES_TILES.split('{z}')[0] + frame.zoom + '/'),
    );
  const images = $$('.satellite-ground__tile');
  assert.ok(
    images.indexOf(labels[0]) > images.indexOf(tiles.at(-1)),
    'names drawn over the imagery',
  );
  const [scale] = $$('.satellite-ground__scale');
  assert.equal(scale.style.transform, `scale(${frame.scale})`);
  const [swath] = $$('.satellite-ground__swath');
  assert.equal(swath.closest('.satellite-ground__scale'), scale);
  assert.ok(
    swath.querySelector('.satellite-ground__swath-edge').getAttribute('d'),
  );
  const [credit] = $$('.satellite-ground__credit');
  const summary = credit.querySelector('summary');
  assert.equal(summary.textContent, ESRI_IMAGERY_PLACES_CARD_CREDIT);
  for (const source of [
    'Vantor',
    'Earthstar Geographics',
    'HERE',
    'Garmin',
    '© OpenStreetMap contributors',
  ])
    assert.ok(
      summary.textContent.includes(source),
      `${source} is credited on screen`,
    );
  assert.equal(credit.open, false);
  summary.click();
  assert.equal(credit.open, true);
  assert.equal(
    credit.querySelector('small').textContent,
    ESRI_IMAGERY_PLACES_CREDIT,
  );
  assert.equal(
    credit.closest('[aria-hidden="true"]'),
    null,
    'the picture is hidden from screen readers, its credit is not',
  );
});

test('resizing an active preview reframes the existing still and its swath', async (t) => {
  let notify;
  let observed;
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      notify = callback;
    }
    observe(element) {
      observed = element;
    }
    disconnect() {
      observed = null;
    }
  };
  t.after(() => {
    globalThis.ResizeObserver = previous;
  });
  const props = reactive({ lat: 20, lon: 30, active: true, swathKm: 290 });
  const $$ = mount(t, props);
  await turn();
  const [root] = $$('.satellite-ground');
  const [label] = $$('.satellite-ground__label strong');
  const where = label.textContent;
  assert.ok(observed === root);
  // A small move has not triggered a new still.
  props.lat = 20.01;
  await nextTick();
  notify([{ target: root, contentRect: { width: 480 } }]);
  await nextTick();
  const frame = groundFrame(20, 290, 480);
  assert.ok($$('.satellite-ground__scale .satellite-ground__swath-edge')[0]);
  assert.equal(
    $$('.satellite-ground__scale')[0].style.transform,
    `scale(${frame.scale})`,
  );
  assert.match(
    $$('.satellite-ground__tile')[0].getAttribute('src'),
    new RegExp(`/tile/${frame.zoom}/`),
  );
  assert.equal(label.textContent, where);
  props.active = false;
  await nextTick();
  assert.ok(!observed);
});

test('a swath known only after the still was taken reframes it; a changing swath redraws the outline', async (t) => {
  const props = reactive({
    lat: -33.87,
    lon: 151.21,
    active: true,
    swathKm: null,
  });
  const $$ = mount(t, props);
  await turn();
  await nextTick();
  assert.equal($$('.satellite-ground__swath').length, 0);
  assert.equal($$('.satellite-ground__point').length, 1);
  props.swathKm = 760;
  await nextTick();
  await turn();
  await nextTick();
  const frame = groundFrame(-33.87, 760);
  const [edge] = $$('.satellite-ground__swath-edge');
  const before = edge.getAttribute('d');
  assert.match(
    $$('.satellite-ground__tile')[0].getAttribute('src'),
    new RegExp(`/tile/${frame.zoom}/`),
  );
  // The footprint grows at the same zoom.
  props.swathKm = 780;
  await nextTick();
  const bottom = (d) =>
    Math.max(
      ...[...d.matchAll(/[ML]-?[\d.]+ (-?[\d.]+)/g)].map(([, y]) => Number(y)),
    );
  assert.ok(bottom(edge.getAttribute('d')) > bottom(before));
  assert.match(
    $$('.satellite-ground__tile')[0].getAttribute('src'),
    new RegExp(`/tile/${frame.zoom}/`),
  );
});

test('the swath is a faint hairline outline with a faint fill and no crosshair', () => {
  const edge = rule('.satellite-ground__swath-edge');
  const fill = rule('.satellite-ground__swath-fill');
  assert.match(edge, /stroke-width:\s*1px/);
  const stroke = edge.match(/stroke:\s*rgba\(54, 220, 255, ([\d.]+)\)/);
  assert.ok(Number(stroke?.[1]) >= 0.25 && Number(stroke?.[1]) <= 0.35);
  assert.ok(
    Number(fill.match(/fill:\s*rgba\(54, 220, 255, ([\d.]+)\)/)?.[1]) <= 0.08,
  );
  assert.doesNotMatch(edge, /box-shadow|filter/);
  assert.doesNotMatch(css, /\.satellite-ground__swath::(before|after)/);
  assert.equal(rule('.satellite-ground__point')?.includes('50%'), true);
});

test('the satellite hero has a height of its own that layout cannot shrink', () => {
  const hero = rule(".entity-hero[data-hero='satellite']");
  assert.ok(hero, 'its own rule');
  assert.match(hero, /\bheight:\s*\d+px/);
  assert.match(hero, /\bmin-height:\s*\d+px/);
  assert.match(hero, /\bflex:\s*none/);
  assert.match(hero, /\bmargin-bottom:/);
  // It comes after the shared hero height rule, so it wins.
  assert.ok(
    css.indexOf(".entity-hero[data-hero='satellite'] {") >
      css.indexOf('.entity-hero:is('),
  );
});

test('a satellite card shows inclination as a tile and orbit class in More details', async (t) => {
  await mountSatelliteCard(t, { label: 'OLI', swathKm: 185 });
  const tiles = [
    ...document.querySelectorAll('#entity-card .entity-card__tile'),
  ].map((tile) => [
    tile.querySelector('span').textContent,
    tile.querySelector('strong').textContent,
  ]);
  assert.ok(tiles.length <= 3, 'three tiles, each on one line');
  assert.deepEqual(tiles.at(-1), ['Inclination', '98.2°']);
  assert.equal(
    tiles.some(([label]) => label === 'Orbit'),
    false,
    'the orbit class is not a tile',
  );
  const facts = [
    ...document.querySelectorAll(
      '#entity-card .entity-card__more .entity-card__fact',
    ),
  ].map((fact) => [
    fact.querySelector('dt').textContent,
    fact.querySelector('dd').textContent,
  ]);
  assert.ok(
    facts.some(([label, value]) => label === 'Orbit' && value === 'LEO'),
    'Orbit · LEO under More details',
  );
  assert.equal(
    document.querySelector('#entity-card .entity-hero')?.dataset.hero,
    'satellite',
  );
});

test('the still names the sea below with one centre point and no HUD', async (t) => {
  const $$ = mount(t, { lat: 15, lon: 88, active: true, swathKm: 300 });
  await turn();
  await nextTick();
  assert.match(
    $$('.satellite-ground__label strong')[0].textContent,
    /Bay of Bengal/,
  );
  assert.equal($$('.satellite-ground__point').length, 1);
  assert.equal(
    $$('.preview-hud, .satellite-ground__rings, .is-drifting').length,
    0,
  );
});

async function mountSatelliteCard(t, sensor) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  const record = {
    noradId: '39084',
    name: 'LANDSAT 8',
    lat: 48.85,
    lon: 2.35,
    altitudeM: 705_000,
    speedMps: 7500,
  };
  const layer = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    module: {
      getAnalystRecords: () => [record],
      describeSatellite: () => ({
        orbitClass: 'LEO',
        inclinationDeg: 98.2,
        ...(sensor && { sensor }),
      }),
    },
  };
  const dataManager = {
    layers: new Map([[layer.id, layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => dataManager,
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
    ask() {},
  });
  t.after(() => {
    cards.connect(null);
    chrome.detach(owner);
    app.unmount();
    globalThis.fetch = realFetch;
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  cards.select({ layerId: 'satellites', id: '39084' }, { follow: false });
  await nextTick();
  await turn();
  await nextTick();
}

/** Reduced motion as the page reports it, with its change listeners. */
test('a satellite card has a static ground map and no Play button', async (t) => {
  await mountSatelliteCard(t);
  assert.ok(document.querySelector('#entity-card .satellite-ground__point'));
  assert.equal(
    document.querySelector('#entity-card .entity-card__preview-play'),
    null,
  );
});

test('the ground view is taken again as the satellite moves on, at most every 30 s', async (t) => {
  const shown = reactive({ lat: 10, lon: 20, active: true, swathKm: 100 });
  const $$ = mount(t, null, shown);
  await turn();
  await nextTick();
  const where = () => $$('.satellite-ground__label strong')[0]?.textContent;
  assert.match(where(), /10\.00°N 20\.00°E/);
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
  });
  // A few km on: the still holds.
  shown.lat = 10.05;
  await turn();
  await nextTick();
  assert.match(where(), /10\.00°N/);
  // Far on, but within 30 s of the last still: it still holds.
  shown.lat = 12;
  await turn();
  await nextTick();
  assert.match(where(), /10\.00°N/);
  // Far on, after 30 s: a new still at the craft's new ground.
  Date.now = () => realNow() + 31_000;
  shown.lat = 12.5;
  await turn();
  await nextTick();
  await turn();
  await nextTick();
  assert.match(where(), /12\.50°N 20\.00°E/);
  Date.now = () => realNow() + 62_000;
  Object.assign(shown, { lat: 0, lon: 179, swathKm: 1000 });
  await turn();
  await nextTick();
  assert.match(where(), /179\.00°E/);
  Date.now = () => realNow() + 93_000;
  shown.lon = -179;
  await turn();
  await nextTick();
  assert.match(
    where(),
    /179\.00°E/,
    '222 km across the dateline is within the 250 km threshold',
  );
});

test('a hidden satellite card keeps its still and discards a pending retake', async (t) => {
  const card = reactive({
    key: 'satellites:39084',
    layerId: 'satellites',
    kind: 'satellite',
    lat: 10,
    lon: 20,
  });
  const pending = Promise.withResolvers();
  let lookups = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++lookups === 2) return pending.promise;
    return new Response(null, { status: 503 });
  });
  const start = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => start + elapsed);
  let visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  t.after(() => delete document.visibilityState);
  const setVisible = async (visible) => {
    visibility = visible ? 'visible' : 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await nextTick();
  };
  const host = document.createElement('div');
  const app = createApp({
    render: () => h(EntityPreview, { card, swathKm: 100 }),
  }).use(createPinia());
  app.mount(host);
  t.after(() => app.unmount());
  await turn();
  const tiles = () => [...host.querySelectorAll('.satellite-ground__tile')];
  const caption = () =>
    host.querySelector('.satellite-ground__label strong').textContent;
  const first = tiles();
  const original = first.map((img) => img.src);
  assert.equal(first.length, 18);
  assert.match(caption(), /10\.00°N 20\.00°E/);
  elapsed = 31_000;
  card.lat = 12.5;
  await nextTick();
  assert.equal(lookups, 2, 'a visible satellite retakes even while paused');
  await setVisible(false);
  pending.resolve(new Response(null, { status: 503 }));
  await turn();
  elapsed = 62_000;
  card.lat = 15;
  await turn();
  assert.equal(lookups, 2, 'no hidden retake');
  assert.match(caption(), /10\.00°N 20\.00°E/);
  assert.deepEqual(
    tiles().map((img) => img.src),
    original,
  );
  assert.ok(tiles().every((img, i) => img === first[i]));
  await setVisible(true);
  await turn();
  assert.match(caption(), /15\.00°N 20\.00°E/);
  assert.notDeepEqual(
    tiles().map((img) => img.src),
    original,
  );
  assert.equal(
    host.querySelector('.satellite-ground__credit summary').textContent,
    ESRI_IMAGERY_PLACES_CARD_CREDIT,
  );
});

test('over the poles the ground view draws no imagery and no swath on clamped tiles', async (t) => {
  const $$ = mount(t, { lat: 89, lon: 10, active: true, swathKm: 185 });
  await turn();
  await nextTick();
  assert.equal($$('.satellite-ground__tile').length, 0);
  assert.equal(
    $$('.satellite-ground__swath, .satellite-ground__point').length,
    0,
  );
  assert.match($$('.satellite-ground__label')[0].textContent, /89\.00°N/);
});

test('the ground view draws the imagery the map sources name, with no Esri names unless named', async (t) => {
  t.after(
    setCardImagery({
      tiles: 'https://imagery.example/{z}/{y}/{x}',
      credit: 'Example imagery',
      creditFull: 'Example imagery, in full',
    }),
  );
  const view = mount(t, { lat: 48.85, lon: 2.35, active: true, swathKm: 290 });
  await turn();
  await nextTick();
  const frame = groundFrame(48.85, 290);
  const tiles = view('.satellite-ground__tile');
  assert.equal(tiles.length, 9);
  for (const img of tiles)
    assert.ok(
      img
        .getAttribute('src')
        .startsWith(`https://imagery.example/${frame.zoom}/`),
    );
  assert.equal(view('.satellite-ground__tile--labels').length, 0);
  const [credit] = view('.satellite-ground__credit');
  assert.equal(credit.querySelector('summary').textContent, 'Example imagery');
  assert.equal(
    credit.querySelector('small').textContent,
    'Example imagery, in full',
  );
});

test('with no imagery named, the ground view shows only its label', async (t) => {
  t.after(setCardImagery(null));
  const view = mount(t, { lat: 48.85, lon: 2.35, active: true, swathKm: 290 });
  await turn();
  await nextTick();
  assert.equal(view('.satellite-ground__tile').length, 0);
  assert.equal(view('.satellite-ground__credit').length, 0);
  assert.equal(view('.satellite-ground__point').length, 0);
  assert.equal(view('.satellite-ground__swath').length, 0);
  assert.equal(view('.satellite-ground__label').length, 1);
});

test('on a phone, a ground view with no imagery keeps its label visible', async (t) => {
  const style = document.createElement('style');
  // happy-dom only matches these selectors when they are on one line.
  style.textContent = withoutComments(
    fs.readFileSync(
      new URL('./styles/mobile-shell.css', import.meta.url),
      'utf8',
    ),
  ).replace(/\s+/g, ' ');
  document.head.append(style);
  document.body.classList.add('mobile-shell');
  t.after(() => {
    style.remove();
    document.body.classList.remove('mobile-shell');
  });

  for (const [imagery, shown] of [
    [undefined, false],
    [null, true],
  ]) {
    await t.test(imagery === null ? 'no imagery' : 'Esri', async (t) => {
      t.after(setCardImagery(imagery));
      const view = mount(t, {
        lat: 48.85,
        lon: 2.35,
        active: true,
        swathKm: 290,
      });
      const card = document.createElement('div');
      card.id = 'entity-card';
      const hero = document.createElement('div');
      hero.className = 'entity-hero';
      document.body.append(card);
      card.append(hero);
      hero.append(view('.satellite-ground')[0].parentElement);
      await turn();
      await nextTick();
      const [label] = view('.satellite-ground__label');
      assert.equal(getComputedStyle(label).display !== 'none', shown);
    });
  }
});

test("the ground view draws the map sources' tiles and place names from their own addresses", async (t) => {
  const tiles = 'https://imagery.example/{z}/{y}/{x}';
  const labels = 'https://names.example/{z}/{y}/{x}.png';
  t.after(
    setCardImagery({
      tiles,
      labels,
      credit: 'Example imagery',
      labelsCredit: 'Example imagery · Example names',
    }),
  );
  const view = mount(t, { lat: 48.85, lon: 2.35, active: true, swathKm: 290 });
  await turn();
  await nextTick();
  const { zoom } = groundFrame(48.85, 290);
  for (const [selector, template] of [
    ['.satellite-ground__tile:not(.satellite-ground__tile--labels)', tiles],
    ['.satellite-ground__tile--labels', labels],
  ]) {
    assert.deepEqual(
      view(selector).map((img) => img.getAttribute('src')),
      tileBlock(48.85, 2.35, zoom, template).map(({ src }) => src),
    );
  }
  assert.equal(
    view('.satellite-ground__credit summary')[0].textContent,
    'Example imagery · Example names',
  );
});

/** A ground track heading north-east over `lon` at `atMs`, a point a minute. */
function trackThrough(
  lat,
  lon,
  atMs,
  { noradId = '25544', minutes = 20 } = {},
) {
  const points = [];
  for (let m = -minutes; m <= minutes; m++)
    points.push({
      latitude: lat + m * 0.5,
      longitude: lon + m * 3,
      atMs: atMs + m * 60_000,
    });
  return { noradId, atMs, points };
}

const coordinates = (d) =>
  [...d.matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)].map(([, op, x, y]) => [
    op,
    Number(x),
    Number(y),
  ]);

test('the ground track passes through the dot, runs on across the antimeridian and points the way it flies', () => {
  const atMs = Date.UTC(2026, 11, 5, 12);
  const { points } = trackThrough(10, 178, atMs);
  const paths = groundTrackPaths(points, atMs, 6, { scale: 1.5 });
  const line = coordinates(paths.path);
  assert.equal(line.length, points.length);
  assert.equal(line.filter(([op]) => op === 'M').length, 1, 'one run');
  // Through the dot: the point at the instant is the view's centre.
  const centre = line[20];
  assert.deepEqual(centre.slice(1), [0, 0]);
  assert.deepEqual(paths.centre, { latitude: 10, longitude: 178 });
  // Past 180°E it carries on east rather than jumping across the map.
  for (let i = 1; i < line.length; i++)
    assert.ok(line[i][1] > line[i - 1][1], `east at ${i}`);
  assert.ok(line.at(-1)[1] < (2 ** 6 * 256) / 2, 'never spans the map');
  // The arrow sits ahead of the dot (north-east, so up and right on the
  // map), at its distance on screen whatever the scale.
  const arrow = coordinates(paths.arrow);
  const [, tipX, tipY] = arrow[1];
  assert.ok(tipX > 0 && tipY < 0, 'ahead, the way it flies');
  assert.ok(
    Math.abs(Math.hypot(tipX, tipY) * 1.5 - TRACK_ARROW_AHEAD_PX) < 0.05,
  );
  // A gap in time breaks the line.
  const gapped = points.filter((_, i) => i !== 25);
  assert.equal(
    coordinates(groundTrackPaths(gapped, atMs, 6).path).filter(
      ([op]) => op === 'M',
    ).length,
    2,
  );
  assert.equal(groundTrackPaths(points.slice(0, 1), atMs, 6), null);
});

test('the ground view draws the satellite’s own ground track for the instant it shows, and never another’s', async (t) => {
  const atMs = Date.UTC(2026, 11, 5, 12);
  const tracks = {
    25544: trackThrough(20, 30, atMs, { noradId: '25544' }),
    20580: trackThrough(-10, -60, atMs + 5_000, { noradId: '20580' }),
  };
  const asked = [];
  const props = reactive({
    lat: 20,
    lon: 30,
    active: true,
    swathKm: 290,
    noradId: '25544',
    groundTrack: () => {
      asked.push(props.noradId);
      return tracks[props.noradId];
    },
  });
  const $$ = mount(t, props);
  await turn();
  await nextTick();
  const [svg] = $$('.satellite-ground__track');
  assert.ok(svg, 'the track is drawn');
  assert.ok(svg.closest('.satellite-ground__scale'), 'at the tiles’ scale');
  assert.equal(svg.dataset.noradId, '25544');
  assert.equal(Number(svg.dataset.atMs), atMs);
  assert.ok($$('.satellite-ground__track-line')[0].getAttribute('d'));
  assert.ok($$('.satellite-ground__track-arrow')[0].getAttribute('d'));
  assert.equal($$('.satellite-ground__swath').length, 1, 'with the swath');

  // A new pick: its own track at once, for its own instant.
  props.noradId = '20580';
  props.lat = -10;
  props.lon = -60;
  await nextTick();
  await turn();
  await nextTick();
  const [next] = $$('.satellite-ground__track');
  assert.equal(next.dataset.noradId, '20580');
  assert.equal(Number(next.dataset.atMs), atMs + 5_000);
  assert.ok(asked.includes('20580'));

  // A track handed over for another satellite is never drawn.
  tracks['99999'] = { ...tracks['25544'] };
  props.noradId = '99999';
  await nextTick();
  await turn();
  await nextTick();
  assert.equal($$('.satellite-ground__track').length, 0);
});

test('a scrub that jumps the satellite takes a new still and track at once', async (t) => {
  const atMs = Date.UTC(2026, 11, 5, 12);
  let track = trackThrough(20, 30, atMs);
  const props = reactive({
    lat: 20,
    lon: 30,
    active: true,
    swathKm: 290,
    noradId: '25544',
    groundTrack: () => track,
  });
  const $$ = mount(t, props);
  await turn();
  await nextTick();
  assert.equal(Number($$('.satellite-ground__track')[0].dataset.atMs), atMs);
  // Scrubbed half an orbit on: thousands of kilometres in no time.
  track = trackThrough(-40, 150, atMs + 2_700_000);
  props.lat = -40;
  props.lon = 150;
  await nextTick();
  await turn();
  await nextTick();
  assert.equal(
    Number($$('.satellite-ground__track')[0].dataset.atMs),
    atMs + 2_700_000,
  );
});
