// The satellite Context card and its offline world ground track.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import { groundTrackPaths, swathPath } from './satelliteSwath.js';
import { worldClock } from '../time/worldClock.js';
import SatelliteGroundView from './views/panels/SatelliteGroundView.vue';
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
function mount(t, props) {
  const realFetch = globalThis.fetch;
  // Natural Earth comes from the local bundle.
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(SatelliteGroundView, { ...props }) });
  app.mount(host);
  t.after(() => {
    app.unmount();
    globalThis.fetch = realFetch;
  });
  return (selector) => [...host.querySelectorAll(selector)];
}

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

test('the world map names the sea beneath the satellite', async (t) => {
  const $$ = mount(t, { lat: 15, lon: 88, active: true, swathKm: 300 });
  await turn();
  await nextTick();
  assert.match($$('.satellite-ground__label')[0].textContent, /Bay of Bengal/);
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

test('a satellite card has a static ground map and no Play button', async (t) => {
  await mountSatelliteCard(t);
  assert.ok(document.querySelector('#entity-card .satellite-ground__point'));
  assert.equal(
    document.querySelector('#entity-card .entity-card__preview-play'),
    null,
  );
});

test('the entire world is drawn offline, with a live point and geographic swath up to the poles', async (t) => {
  const props = reactive({ lat: 89, lon: 179, active: true, swathKm: 1850 });
  const $$ = mount(t, props);
  await turn();
  await nextTick();
  assert.equal($$('img').length, 0);
  assert.equal(
    $$('.satellite-ground__map')[0].getAttribute('viewBox'),
    '-180 -90 360 180',
  );
  assert.ok(
    $$('.satellite-ground__land')[0].getAttribute('d').split('Z').length > 100,
  );
  assert.equal($$('.satellite-ground__credit')[0].textContent, 'Natural Earth');
  assert.equal(
    $$('.satellite-ground__point')[0].parentNode.getAttribute('transform'),
    'translate(179 -89)',
  );
  const swath = $$('.satellite-ground__swath')[0];
  assert.equal(swath.getAttribute('d'), swathPath(89, 179, 1850));
  assertNoSeamStroke(swath.getAttribute('d'));
  props.swathKm = 0;
  await nextTick();
  assert.equal($$('.satellite-ground__swath').length, 0);
  assert.equal($$('.satellite-ground__point').length, 1);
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

function assertNoSeamStroke(path) {
  const points = coordinates(path);
  for (let i = 1; i < points.length; i++) {
    const [op, lon] = points[i];
    if (op === 'L')
      assert.ok(
        Math.abs(lon - points[i - 1][1]) <= 180,
        'no stroke across the world',
      );
  }
}

test('a swath centred exactly at either pole runs around every longitude', () => {
  for (const lat of [-90, 90]) {
    const path = swathPath(lat, 16, 300);
    const points = coordinates(path);
    assert.ok(points.some(([, lon]) => lon === -180));
    assert.ok(points.some(([, lon]) => lon === 180));
    assert.ok(new Set(points.map(([, lon]) => lon)).size >= 96);
    assert.ok(points.every(([, , y]) => Math.abs(Math.abs(y) - 88.65) < 0.01));
    assertNoSeamStroke(path);
  }
});

test('past and future tracks split at both edges and leave propagation gaps open', () => {
  for (const sign of [-1, 1]) {
    const { points } = trackThrough(10, 178, 0);
    for (const p of points) p.longitude *= sign;
    const paths = groundTrackPaths(points, 0);
    const past = coordinates(paths.past);
    const future = coordinates(paths.future);
    assert.deepEqual(past.at(-1).slice(1), [178 * sign, -10]);
    assert.deepEqual(future[0], ['M', 178 * sign, -10]);
    assert.deepEqual(future[1].slice(0, 2), ['L', 180 * sign]);
    assert.deepEqual(future[2], ['M', -180 * sign, future[1][2]]);
    assertNoSeamStroke(paths.past);
    assertNoSeamStroke(paths.future);
    assert.equal(
      coordinates(paths.arrows).filter(([op]) => op === 'M').length,
      2,
    );
    const gapped = groundTrackPaths(
      points.filter((_, i) => i !== 25),
      0,
    );
    assert.equal(
      coordinates(gapped.future).filter(([op]) => op === 'M').length,
      3,
    );
    assert.equal(groundTrackPaths(points.slice(0, 1), 0), null);
  }
});

test('a cursor between older samples interpolates across the short side of the date line', () => {
  const track = [
    { latitude: 0, longitude: 179, atMs: 10 },
    { latitude: 2, longitude: -179, atMs: 20 },
  ];
  const paths = groundTrackPaths(track, 15);
  assert.deepEqual(paths.centre, { lat: 1, lon: -180 });
  assertNoSeamStroke(paths.future);
  assertNoSeamStroke(paths.past);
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
  assert.ok(
    svg.closest('.satellite-ground__map'),
    'in the world map coordinates',
  );
  assert.equal(svg.dataset.noradId, '25544');
  assert.equal(Number(svg.dataset.atMs), atMs);
  assert.ok($$('.satellite-ground__future')[0].getAttribute('d'));
  assert.ok($$('.satellite-ground__arrows')[0].getAttribute('d'));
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

test('a clock seek refreshes at identical coordinates, and a hidden map suspends sampling', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => worldClock.goLive());
  const at = Date.UTC(2026, 11, 5, 12);
  worldClock.seek(at);
  const props = reactive({
    active: true,
    noradId: '25544',
    lat: 10,
    lon: 20,
    groundTrack: () => trackThrough(10, 20, worldClock.now()),
  });
  const $$ = mount(t, props);
  const epoch = () => Number($$('.satellite-ground__track')[0].dataset.atMs);
  assert.equal(epoch(), at);
  worldClock.seek(at + 5);
  await nextTick();
  assert.equal(epoch(), at + 5);
  props.active = false;
  await nextTick();
  worldClock.seek(at + 10);
  t.mock.timers.tick(2000);
  await nextTick();
  assert.equal(epoch(), at + 5);
  props.active = true;
  await nextTick();
  assert.equal(epoch(), at + 10);
});
