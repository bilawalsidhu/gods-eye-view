// src/ui/contextImageryRow.test.mjs — Context's Recent Imagery row over
// happy-dom: the camera, the Context bridge and the real layer, with its
// catalog answered by hand.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { resetContextLists } from './contextLists.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useLayerCountsStore } from './stores/layerCounts.js';
import { createLayerCounts } from './layerCounts.js';
import { installEntityContext } from './entityContextBridge.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
} from '../layers/recentImagery/testDoubles.mjs';

const NOW = new Date('2026-12-03T12:00:00Z');
// Austin at city framing (about 40 km across), and the whole globe.
const AUSTIN = { west: -97.95, south: 30.1, east: -97.55, north: 30.45 };
const CITY_M = 30_000;
const WHOLE_GLOBE = { west: -180, south: -90, east: 180, north: 90 };
const CLEAR_DAYS = [
  candidate('VIIRS', '2026-12-03'),
  candidate('L30', '2026-12-02', 70),
  candidate('S30', '2026-12-01', 4),
];
const CLOUDY_DAYS = [
  candidate('VIIRS', '2026-12-03'),
  candidate('L30', '2026-12-02', 70),
];
const turn = () => new Promise((resolve) => setImmediate(resolve));
const shift = (rect, dLon) => ({
  ...rect,
  west: rect.west + dLon,
  east: rect.east + dLon,
});

/** The real Recent Imagery layer on a fake catalog, off. */
function imageryLayer() {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  const viewer = { camera: {}, scene: { requestRender() {} } };
  bindFakeCesiumCamera(viewer);
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  return { layer, catalog };
}

/** Context mounted with the bridge, a camera the test points, and Recent Imagery. */
function fixture(t, { startOpen = true } = {}) {
  resetListCardMemory();
  resetContextLists();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const { layer, catalog } = imageryLayer();
  const row = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: false,
    stats: {},
    module: layer,
  };
  const rows = [row];
  const listeners = new Set();
  const switched = [];
  const manager = {
    layers: new Map(rows.map((entry) => [entry.id, entry])),
    isEnabled: (id) => Boolean(rows.find((entry) => entry.id === id)?.enabled),
    getAll: () => rows.slice(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async setEnabled(id, enabled, { origin = 'programmatic' } = {}) {
      switched.push({ id, enabled, origin });
      const entry = rows.find((candidate) => candidate.id === id);
      entry.enabled = Boolean(enabled);
      if (enabled) entry.module.enable();
      else entry.module.disable();
      for (const listener of listeners)
        listener({ type: 'visibility', layerId: id, enabled, origin });
      return true;
    },
  };
  layer.attachDataManager({ adoptLayerParams: () => true });

  const app = createApp(ContextView).use(pinia);
  const viewer = { scene: {} };
  const input = fakeInput(viewer);
  const cameraListeners = new Map();
  let pose = { lat: 0, lon: 0, height: 20_000_000 };
  let rect = WHOLE_GLOBE;
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => pose,
      viewRectangle: () => rect,
      on(event, listener) {
        cameraListeners.set(event, listener);
        return () => cameraListeners.delete(event);
      },
    },
  });
  const counts = useLayerCountsStore(pinia);
  let owner = null;
  let dispose = () => {};
  t.after(() => {
    dispose();
    unbind();
    input.destroy();
    if (owner) chrome.detach(owner);
    app.unmount();
    resetListCardMemory();
    resetContextLists();
    globalThis.fetch = realFetch;
  });
  app.mount(host);
  owner = chrome.connect({});
  dispose = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => manager,
    inspector: {
      counts: createLayerCounts({
        getCounts: async () => ({ counts: {} }),
        readState: () => counts.state,
        writeState: counts.publish,
        readShown: cards.readViewContextShown,
      }),
    },
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: !startOpen });
  chrome.publish(owner, 'data-panel', { collapsed: true });

  /** Settle the camera over `next` at `height` metres. */
  const point = async (next, height = CITY_M) => {
    rect = next;
    pose = {
      lat: (next.south + next.north) / 2,
      lon: (next.west + next.east) / 2,
      height,
    };
    cameraListeners.get('moveEnd')();
    await nextTick();
    await turn();
    await nextTick();
  };
  const answer = async (candidates) => {
    catalog.resolveLast(candidates);
    await turn();
    await nextTick();
    await nextTick();
  };
  return {
    cards,
    layer,
    catalog,
    row,
    manager,
    switched,
    point,
    answer,
    imageryRow: () => document.querySelector('[data-imagery-row]'),
    open: async () => {
      chrome.publish(owner, 'global-context-panel', { collapsed: false });
      await nextTick();
      await turn();
      await nextTick();
    },
    close: async () => {
      chrome.publish(owner, 'global-context-panel', { collapsed: true });
      await nextTick();
      await turn();
    },
  };
}

test('a clear day at city framing with the layer off shows one row, a keyboard button', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  assert.equal(f.catalog.searches.length, 1, 'one catalog read');
  assert.equal(f.imageryRow(), null, 'nothing while the read is out');
  await f.answer(CLEAR_DAYS);
  const row = f.imageryRow();
  assert.ok(row, 'the row shows');
  assert.match(row.textContent, /Recent imagery · clear 30\sm on Dec\s1/);
  assert.equal(row.tagName, 'BUTTON', 'reached and pressed by keyboard');
  assert.equal(row.closest('#global-context-panel') !== null, true);
  // The view's box, not the layer's: the read changed nothing on the layer.
  assert.equal(f.layer.getSnapshot().box, null);
  assert.deepEqual(f.switched, []);
});

test('no clear day or a view past the layer limit shows nothing, and says nothing', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLOUDY_DAYS);
  assert.equal(f.imageryRow(), null);
  assert.doesNotMatch(
    document.body.textContent,
    /imagery|unavailable/i,
    'no row and no "unavailable" text',
  );
  // Globe scale: no read at all.
  await f.point(WHOLE_GLOBE, 20_000_000);
  // Country framing over a 1,300 km box: no read either.
  await f.point({ west: -104, south: 27, east: -92, north: 34 }, 1_500_000);
  assert.equal(f.catalog.searches.length, 1);
  assert.equal(f.imageryRow(), null);
});

test('no catalog read while Context is closed', async (t) => {
  const f = fixture(t, { startOpen: false });
  await f.point(AUSTIN);
  await f.point(shift(AUSTIN, 1));
  assert.equal(f.catalog.searches.length, 0);
  await f.open();
  assert.equal(f.catalog.searches.length, 1, 'opening Context reads the view');
  await f.close();
  assert.equal(
    f.catalog.searches[0].request.signal.aborted,
    true,
    'closing Context aborts the read',
  );
});

test('one read per quantized view; a new view aborts the read in flight', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.point(shift(AUSTIN, 0.004));
  assert.equal(f.catalog.searches.length, 1, 'a small pan keeps its read');
  const first = f.catalog.searches[0].request;
  await f.point(shift(AUSTIN, 1));
  assert.equal(first.signal.aborted, true);
  assert.equal(f.catalog.searches.length, 2);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  // Back over Austin: read again (its read was aborted), then cached.
  await f.point(AUSTIN);
  await f.answer(CLOUDY_DAYS);
  await f.point(shift(AUSTIN, 1));
  assert.ok(f.imageryRow(), 'the cached answer shows at once');
  await f.point(AUSTIN);
  assert.equal(f.catalog.searches.length, 3);
});

test('a tap turns Recent Imagery on with its box on the view, and the row goes', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  f.imageryRow().click();
  await turn();
  await nextTick();
  assert.deepEqual(f.switched, [
    { id: 'recent-imagery', enabled: true, origin: 'user' },
  ]);
  assert.equal(f.layer.getSnapshot().enabled, true);
  assert.deepEqual(f.layer.getSnapshot().box, AUSTIN, 'the box is the view');
  assert.equal(f.imageryRow(), null, 'the layer is on: no row');
  // The layer runs its own search for the box; Context reads no more.
  const reads = f.catalog.searches.length;
  await f.point(shift(AUSTIN, 1));
  assert.equal(f.catalog.searches.length, reads);
  assert.equal(f.imageryRow(), null);
});

test('opening Context or zooming never turns the layer on', async (t) => {
  const f = fixture(t, { startOpen: false });
  await f.open();
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  await f.point(AUSTIN, 6_000);
  await f.point(AUSTIN, 200_000);
  await f.point(WHOLE_GLOBE, 20_000_000);
  assert.equal(f.imageryRow(), null, 'no row at globe scale');
  await f.close();
  await f.open();
  await f.point(AUSTIN);
  assert.deepEqual(f.switched, [], 'nothing turned the layer on');
  assert.equal(f.row.enabled, false);
  assert.equal(f.layer.getSnapshot().enabled, false);
});

test('the row hides when the layer is turned on elsewhere, and returns when it is off', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  await f.manager.setEnabled('recent-imagery', true, { origin: 'user' });
  await nextTick();
  await nextTick();
  assert.equal(f.imageryRow(), null);
  await f.manager.setEnabled('recent-imagery', false, { origin: 'user' });
  await nextTick();
  await nextTick();
  assert.ok(f.imageryRow(), 'back from the cache');
  assert.equal(f.layer.getSnapshot().enabled, false);
});
