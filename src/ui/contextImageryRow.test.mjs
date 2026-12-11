// src/ui/contextImageryRow.test.mjs — Context's Recent Imagery row over
// happy-dom: the camera, the Context bridge and the real layer, initialised
// on its first enable, with its catalog answered by hand.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { resetContextLists } from './contextLists.js';
import {
  fakeLayerManager,
  PRESENCE_DELAY_MS,
} from '../testSupport/fakeLayerManager.mjs';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useLayerCountsStore } from './stores/layerCounts.js';
import { createLayerCounts } from './layerCounts.js';
import { installEntityContext } from './entityContextBridge.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { contextSearchOpen, contextSearchText } from './contextSearch.js';
import { useDisplayStore } from './stores/display.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import { createRecentImageryPanel } from './recentImagery.js';
import { displayDay } from '../layers/recentImagery/display.js';
import { composeCatalog } from '../tools/catalog.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { useRunsStore } from './stores/runs.js';
import { installRecentImageryWorkflow } from '../app/recentImageryWorkflow.js';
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
function imageryLayer(clock) {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => clock.now,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  return { layer, catalog };
}

/**
 * Context mounted with the bridge, a camera the test points, and Recent
 * Imagery; with `workflow`, as the app installs it: a run per way in.
 */
function fixture(
  t,
  { startOpen = true, clock = { now: NOW }, workflow = false } = {},
) {
  resetListCardMemory();
  resetContextLists();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const { layer, catalog } = imageryLayer(clock);
  const row = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: false,
    stats: {},
    module: layer,
  };
  const viewer = { scene: { requestRender() {} } };
  const { manager, announce, switched } = fakeLayerManager(t, [row], {
    viewer,
  });
  layer.attachDataManager({ adoptLayerParams: () => true });

  const app = createApp(ContextView).use(pinia);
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
  layer.attachMapStackController(fakeController());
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
  if (workflow) {
    const registry = createWorkflowRegistry();
    const runs = createRuns({
      registry,
      catalog: composeCatalog({ tools: [] }),
    });
    const store = useRunsStore(pinia);
    store.connect({
      runs,
      registry,
      scopes: () => [
        {
          key: 'view',
          label: 'This view',
          scope: { kind: 'scene', bounds: { ...rect }, name: 'This view' },
        },
      ],
    });
    const remove = installRecentImageryWorkflow({
      workflows: { registry, runs },
      dataManager: manager,
      layer,
    });
    t.after(() => {
      remove();
      store.connect(null);
    });
  }

  const setCamera = (next, height = CITY_M) => {
    rect = next;
    pose = {
      lat: (next.south + next.north) / 2,
      lon: (next.west + next.east) / 2,
      height,
    };
  };
  const fire = (event) => cameraListeners.get(event)();
  const flush = async () => {
    await nextTick();
    await turn();
    await nextTick();
  };
  const point = async (next, height = CITY_M) => {
    setCamera(next, height);
    fire('moveEnd');
    await flush();
  };
  const answer = async (candidates) => {
    catalog.resolveLast(candidates);
    await turn();
    await nextTick();
    await nextTick();
  };
  return {
    pinia,
    flush,
    frame: async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, PRESENCE_DELAY_MS * 2),
      );
      await flush();
    },
    setCamera,
    fire,
    announce,
    clock,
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
      await flush();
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
  assert.equal(
    row.querySelector('.view-context__pointer-date').textContent,
    displayDay('2026-12-01'),
  );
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
  // Country framing over a box about 1,150 km wide (past the 1,000 km limit): no read either.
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

test('a tap turns Recent Imagery on with its box on the view, and the row goes', async (t) => {
  const f = fixture(t);
  f.layer.setBox(shift(AUSTIN, 1));
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  f.imageryRow().click();
  await turn();
  await nextTick();
  assert.deepEqual(f.switched, [
    { id: 'recent-imagery', enabled: true, origin: 'user' },
  ]);
  assert.equal(
    f.row.initialized,
    true,
    'the first enable initialised the layer',
  );
  assert.equal(f.layer.getSnapshot().boxError, null);
  assert.equal(f.layer.getSnapshot().enabled, true);
  assert.deepEqual(f.layer.getSnapshot().box, AUSTIN, 'the box is the view');
  assert.equal(f.imageryRow(), null, 'the layer is on: no row');
  // The layer runs its own search for the box; Context reads no more.
  const reads = f.catalog.searches.length;
  assert.equal(reads, 2, 'one Context read and one layer search');
  assert.deepEqual(f.catalog.searches[1].request.box, AUSTIN);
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

test('with the 10 m and 30 m sources off there is no read and no row, and a shown row goes', async (t) => {
  await t.test('both off before settling', async (t) => {
    const f = fixture(t);
    f.layer.setSources({ s2: false, hls: false, viirs: true });
    await f.point(AUSTIN);
    assert.equal(f.catalog.searches.length, 0);
    assert.equal(f.imageryRow(), null);
  });
  await t.test(
    'HLS off reads Sentinel-2 alone; both off removes the row',
    async (t) => {
      const f = fixture(t);
      await f.point(AUSTIN);
      await f.answer(CLEAR_DAYS);
      assert.ok(f.imageryRow());
      f.layer.setSources({ hls: false });
      f.announce({ type: 'params', layerId: 'recent-imagery' });
      await f.flush();
      assert.equal(
        f.catalog.searches.length,
        2,
        'the sources changed: read again',
      );
      const { request } = f.catalog.searches[1];
      assert.equal(request.s2, true);
      assert.equal(request.nasa, false);
      await f.answer([candidate('S2', '2026-12-02', 3)]);
      assert.match(f.imageryRow().textContent, /clear 10\sm on Dec\s2/);
      f.layer.setSources({ s2: false });
      f.announce({ type: 'params', layerId: 'recent-imagery' });
      await f.flush();
      assert.equal(f.imageryRow(), null);
      assert.equal(f.catalog.searches.length, 2);
    },
  );
});

test('the row names the 10 m day START HERE opens on', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  assert.equal(f.catalog.searches[0].request.s2, true, 'Earth Search is asked');
  await f.answer([...CLEAR_DAYS, candidate('S2', '2026-11-29', 2)]);
  assert.match(
    f.imageryRow().textContent,
    /Recent imagery · clear 10\sm on Nov\s29/,
  );
});

test('the row goes while the camera moves and returns when it settles', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  f.fire('moveStart');
  await f.flush();
  f.setCamera(shift(AUSTIN, 1));
  assert.equal(f.imageryRow(), null);
  assert.equal(f.cards.viewImagery, null);
  await f.point(AUSTIN);
  assert.ok(f.imageryRow());
  assert.equal(f.catalog.searches.length, 1);
});

test('camera motion withdrawing a focused row keeps focus in Context', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  f.imageryRow().focus();
  f.fire('moveStart');
  await f.flush();
  assert.equal(f.imageryRow(), null);
  assert.notEqual(document.activeElement, document.body);
  assert.ok(
    document
      .querySelector('#global-context-panel')
      .contains(document.activeElement),
  );
});

test('Enter on the row hands focus to the imagery in its run, not the body', async (t) => {
  const f = fixture(t, { workflow: true });
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  const row = f.imageryRow();
  row.focus();
  assert.equal(document.activeElement, row);
  // Enter on a native button dispatches a click.
  row.click();
  await f.flush();
  assert.notEqual(document.activeElement, document.body);
  await f.frame();
  assert.equal(f.layer.getSnapshot().enabled, true);
  assert.equal(f.imageryRow(), null);
  assert.notEqual(document.activeElement, document.body);
  assert.ok(document.activeElement.isConnected);
  assert.ok(
    document.activeElement.closest('[data-context-section="recent-imagery"]'),
  );
});

test('Enter on the row lands on the focused day, where arrow keys walk the days', async (t) => {
  const f = fixture(t, { workflow: true });
  // The readout in its body, as the layer panel mounts it, updated when the
  // layer invalidates it.
  let readout = null;
  const init = f.layer.init;
  f.layer.init = (viewer, options) =>
    init(viewer, {
      ...options,
      panel: { invalidate: () => readout?.update() },
    });
  readout = createRecentImageryPanel({
    container: document.getElementById('recent-imagery-panel-body'),
    layer: f.layer,
    createSplit: () => ({ setValue() {}, destroy() {} }),
    fetchImpl: async () => new Response(''),
    requestRender: () => {},
    onPresence: () => {},
  });
  t.after(() => readout.destroy?.());
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  const row = f.imageryRow();
  row.focus();
  row.click();
  await f.flush();
  await f.frame();
  // The layer's own search for the box answers after the section shows.
  await f.answer(CLEAR_DAYS);
  await f.flush();
  const section = document.querySelector(
    '[data-context-section="recent-imagery"]',
  );
  const active = document.activeElement;
  assert.ok(active.matches('.ri-card-open'), 'focus is on a day');
  assert.ok(section.contains(active));
  const snapshot = f.layer.getSnapshot();
  const card = active.closest('.ri-card');
  assert.equal(card.dataset.key, snapshot.candidates[snapshot.focusIndex].key);
  const days = snapshot.candidates.map((day) => day.key);
  const at = days.indexOf(card.dataset.key);
  const step = at > 0 ? -1 : 1;
  active.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: step < 0 ? 'ArrowUp' : 'ArrowDown',
      bubbles: true,
      cancelable: true,
    }),
  );
  await f.flush();
  assert.equal(
    document.activeElement.closest('.ri-card')?.dataset.key,
    days[at + step],
    'the arrow key moved to the next day',
  );
});

test('after a clock seek the cached day is not offered', async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  assert.match(f.imageryRow().textContent, /Dec\s1/);
  f.clock.now = new Date('2026-06-15T12:00:00Z');
  await f.point({ west: 2.15, south: 48.7, east: 2.55, north: 49 });
  const reads = f.catalog.searches.length;
  await f.point(AUSTIN);
  assert.equal(f.imageryRow(), null);
  assert.equal(f.catalog.searches.length, reads + 1);
  assert.equal(f.catalog.searches.at(-1).request.now, f.clock.now);
});

test('no read and no row while the layer is not offered', async (t) => {
  for (const change of [
    { stats: { keyRequired: true } },
    { stats: { sourceUnavailable: true } },
    { stats: { transportStatus: 'auth-failed' } },
    { showInTogglePanel: false },
  ]) {
    await t.test(JSON.stringify(change), async (t) => {
      const f = fixture(t);
      Object.assign(f.row, change);
      await f.point(AUSTIN);
      assert.equal(f.catalog.searches.length, 0);
      assert.equal(f.imageryRow(), null);
    });
  }
});

test('a Context search hides the row and stops the read', async (t) => {
  const f = fixture(t);
  t.after(() => {
    contextSearchOpen.value = false;
    contextSearchText.value = '';
  });
  await f.point(AUSTIN);
  assert.equal(f.catalog.searches.length, 1);
  contextSearchOpen.value = true;
  contextSearchText.value = 'x';
  await f.flush();
  assert.ok(f.catalog.searches[0].request.signal.aborted);
  assert.equal(f.imageryRow(), null);
  contextSearchText.value = '';
  await f.flush();
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  contextSearchText.value = 'x';
  await f.flush();
  assert.equal(f.imageryRow(), null);
  assert.equal(f.cards.viewImagery, null);
});

test("the row's tap stays quiet when the layer cannot turn on or refuses the view", async (t) => {
  const f = fixture(t);
  await f.point(AUSTIN);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
  const enable = f.manager.setEnabled;
  const refused = t.mock.fn(async () => {
    throw new Error('refused');
  });
  f.manager.setEnabled = refused;
  await f.cards.openViewImagery();
  assert.equal(f.layer.getSnapshot().enabled, false);
  assert.equal(refused.mock.callCount(), 1);
  assert.ok(!f.row.initialized, 'the layer was never initialised');
  assert.deepEqual(
    f.layer.getSnapshot().box,
    AUSTIN,
    'the view became the box before the enable failed',
  );
  assert.equal(f.layer.getSnapshot().boxError, null);
  const unchanged = t.mock.fn(async () => true);
  f.manager.setEnabled = unchanged;
  await f.cards.openViewImagery();
  assert.equal(f.layer.getSnapshot().enabled, false);
  assert.equal(unchanged.mock.callCount(), 1);
  assert.deepEqual(f.layer.getSnapshot().box, AUSTIN);
  f.manager.setEnabled = enable;
  f.setCamera({ west: -104, south: 27, east: -92, north: 34 });
  await f.cards.openViewImagery();
  assert.deepEqual(
    f.layer.getSnapshot().box,
    AUSTIN,
    'a refused view keeps the box',
  );
  assert.deepEqual(f.switched, []);
  assert.equal(f.layer.getSnapshot().enabled, false);
});

test('on a phone, leaving the Context sheet aborts the read and coming back reads the view', async (t) => {
  const f = fixture(t);
  const display = useDisplayStore(f.pinia);
  t.after(() => display.publishPhoneShell(null));
  display.publishPhoneShell({ enabled: true, sheet: 'context' });
  await f.flush();
  await f.point(AUSTIN);
  assert.equal(f.catalog.searches.length, 1);
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await f.flush();
  assert.ok(f.catalog.searches[0].request.signal.aborted);
  assert.equal(f.imageryRow(), null);
  display.publishPhoneShell({ enabled: true, sheet: 'context' });
  await f.flush();
  assert.equal(f.catalog.searches.length, 2);
  await f.answer(CLEAR_DAYS);
  assert.ok(f.imageryRow());
});
