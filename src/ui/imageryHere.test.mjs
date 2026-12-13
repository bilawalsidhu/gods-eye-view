// "Recent imagery here" on a site's card: the site's box in Recent Imagery,
// the layer turned on as the person's action, and the camera over the site.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  fakeCatalog,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';
import {
  offersImageryHere,
  showImageryHere,
  showPassImagery,
} from './imageryHere.js';
import { styleFixture } from '../testSupport/styleFixture.mjs';

const SITE = { west: -97.8, south: 30.2, east: -97.6, north: 30.4, at: null };
const fireCard = { layerId: 'fire-perimeters', outline: SITE };

/** The real layer behind a data manager that turns it on as the app does. */
function imagery(t, { on = false } = {}) {
  const timers = manualTimers();
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  const flights = [];
  const viewer = {
    camera: { flyTo: (options) => flights.push(options) },
    scene: { requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  layer.init(viewer);
  let enabled = on;
  if (on) layer.enable();
  const turnedOn = [];
  const dataManager = {
    layers: new Map([['recent-imagery', { module: layer }]]),
    isEnabled: (id) => id === 'recent-imagery' && enabled,
    async setEnabled(id, value, { origin }) {
      turnedOn.push([id, value, origin]);
      enabled = value;
      layer.enable();
    },
  };
  t.after(() => layer.destroy());
  return { layer, catalog, dataManager, turnedOn, flights };
}

test('the site box is chosen, the layer turned on by the person and the camera flown over it', async (t) => {
  const f = imagery(t);
  assert.equal(await showImageryHere(fireCard, f.dataManager), true);
  assert.deepEqual(f.turnedOn, [['recent-imagery', true, 'user']]);
  const { box } = f.layer.getSnapshot();
  assert.ok(Math.abs(box.west - -97.815) < 1e-9, `west ${box.west}`);
  assert.ok(Math.abs(box.north - 30.415) < 1e-9, `north ${box.north}`);
  // Chosen before the enable: one search, of the site's box.
  assert.equal(f.catalog.searches.length, 1);
  assert.equal(f.flights.length, 1, 'the camera flies over the site');
});

test('with the layer already on, the site box replaces the last', async (t) => {
  const f = imagery(t, { on: true });
  f.layer.setBox({ west: 10, south: 10, east: 10.1, north: 10.1 });
  await showImageryHere(fireCard, f.dataManager);
  assert.deepEqual(f.turnedOn, []);
  assert.ok(Math.abs(f.layer.getSnapshot().box.west - -97.815) < 1e-9);
});

test('a site the layer refuses still turns it on, where the refusal shows', async (t) => {
  const f = imagery(t);
  const polar = { ...fireCard, outline: { ...SITE, south: 86, north: 86.1 } };
  assert.equal(await showImageryHere(polar, f.dataManager), false);
  assert.match(f.layer.getSnapshot().boxError, /^Imagery stops at/);
  assert.equal(f.flights.length, 0, 'no flight to a refused box');
  assert.deepEqual(f.turnedOn, [['recent-imagery', true, 'user']]);
});

test('offered only on an outlined site with Recent Imagery available', (t) => {
  const { layer } = imagery(t);
  const row = { id: 'recent-imagery', stats: {} };
  for (const layerId of [
    'fire-perimeters',
    'military-installations',
    'local-datacenters',
    'local-dams',
    'drone-airspace',
  ])
    assert.equal(
      offersImageryHere({ layerId, outline: SITE }, layer, row),
      true,
      layerId,
    );
  assert.equal(
    offersImageryHere({ ...fireCard, outline: null }, layer, row),
    false,
  );
  assert.equal(
    offersImageryHere({ layerId: 'gnss-integrity', outline: SITE }, layer, row),
    false,
    'not a site layer',
  );
  assert.equal(
    offersImageryHere(fireCard, null, row),
    false,
    'not in this build',
  );
  assert.equal(offersImageryHere(fireCard, layer, null), false, 'no row');
  assert.equal(
    offersImageryHere(fireCard, layer, {
      id: 'recent-imagery',
      stats: { sourceUnavailable: true },
    }),
    false,
    'source unavailable',
  );
  assert.equal(offersImageryHere(null, layer, row), false);
});

test('the button’s label wraps onto a second line rather than run past the card', (t) => {
  const css = styleFixture(
    t,
    ['kit', 'entity-card'],
    `<div id="entity-card"><div class="entity-card__actions"><button class="ui-button entity-card__action entity-card__action--imagery">Aktuelle Bilddaten hier · Brandfläche 15. Juli 2025</button></div></div>`,
  );
  const button = css('.entity-card__action--imagery');
  assert.equal(button.whiteSpace, 'normal');
  assert.equal(button.height, 'auto');
  assert.ok(parseFloat(button.minHeight) > 0, 'one line high at least');
});

test('a past pass’s picture: the place’s box, that satellite and its day pinned in IMAGE mode', async (t) => {
  const f = imagery(t);
  const place = {
    bounds: { west: 30.5, south: 50.44, east: 30.53, north: 50.46 },
  };
  assert.equal(
    await showPassImagery(
      place,
      { satellite: 'S2B', day: '2026-09-20' },
      f.dataManager,
    ),
    true,
  );
  const params = f.layer.getParams();
  assert.equal(params.a, 'S2:2026-09-20', 'Sentinel-2 at 10 m on a small box');
  assert.equal(params.mode, 0);
  assert.equal(params.satellite, 'S2B');
  assert.equal(params.detail, 'auto', 'Detail stays where it lists the day');
  assert.deepEqual(f.turnedOn, [['recent-imagery', true, 'user']]);
  assert.equal(f.flights.length, 1);
});

test('Landsat and NOAA-21 widen Detail to list their day; a point is a pin box', async (t) => {
  const f = imagery(t, { on: true });
  f.layer.setParams({ detail: '10m' });
  await showPassImagery(
    { lat: 30.3, lon: -97.7 },
    { satellite: 'L9', day: '2026-09-19' },
    f.dataManager,
  );
  assert.equal(f.layer.getParams().a, 'L30:2026-09-19');
  assert.equal(f.layer.getParams().detail, '30m');
  await showPassImagery(
    { lat: 30.3, lon: -97.7 },
    { satellite: 'N21', day: '2026-09-18' },
    f.dataManager,
  );
  assert.equal(f.layer.getParams().a, 'VIIRS:2026-09-18');
  assert.equal(f.layer.getParams().detail, '250m');
  assert.equal(f.layer.getParams().satellite, 'N21');
  assert.deepEqual(f.turnedOn, [], 'a layer already on stays as it is');
});

test('a Sentinel-2 day over a box past 200 km comes from HLS; nothing else is asked', async (t) => {
  const f = imagery(t);
  const wide = { bounds: { west: 30, south: 50, east: 33.5, north: 52 } };
  await showPassImagery(
    wide,
    { satellite: 'S2C', day: '2026-09-17' },
    f.dataManager,
  );
  assert.equal(f.layer.getParams().a, 'S30:2026-09-17');
  for (const pick of [
    { satellite: 'S1A', day: '2026-09-17' },
    { satellite: 'S2B', day: '17 Sep' },
    null,
  ])
    assert.equal(await showPassImagery(wide, pick, f.dataManager), false);
});

test('with the workflow installed, Recent imagery here opens Setup on the site and runs nothing until Run', async (t) => {
  const { createPinia } = await import('pinia');
  const { composeCatalog } = await import('../tools/catalog.js');
  const { createWorkflowRegistry } = await import('../workflows/registry.js');
  const { createRuns } = await import('../workflows/runs.js');
  const { useRunsStore } = await import('./stores/runs.js');
  const { openImagerySetup, IMAGERY_WORKFLOW } =
    await import('./imageryHere.js');
  const store = useRunsStore(createPinia());
  assert.equal(
    openImagerySetup(store, 'selected'),
    null,
    'no workflow: no Setup',
  );
  const registry = createWorkflowRegistry();
  const places = [];
  registry.register({
    workflowId: IMAGERY_WORKFLOW,
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['entity', 'scene'] },
    live: {
      start: async ({ place }) => (places.push(place), { summary: 'ok' }),
      stop() {},
      panel: {},
    },
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const site = {
    kind: 'entity',
    layer: 'fire-perimeters',
    id: 'f1',
    position: { lat: 30.3, lon: -97.7 },
    name: 'Fire 1',
    bounds: { west: -97.8, south: 30.2, east: -97.6, north: 30.4 },
  };
  store.connect({
    runs,
    registry,
    scopes: () => [{ key: 'selected', label: 'Selected: Fire 1', scope: site }],
  });
  t.after(() => store.connect(null));
  assert.equal(
    openImagerySetup(store, 'nowhere'),
    null,
    'no such place: no Setup',
  );
  assert.equal(openImagerySetup(store, 'selected'), true);
  assert.equal(store.setupWorkflowId, IMAGERY_WORKFLOW);
  assert.equal(store.setupScopeKey, 'selected');
  assert.equal(runs.list().length, 0, 'nothing runs before Run');
  assert.equal(places.length, 0);
});
