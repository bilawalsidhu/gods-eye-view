import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryPanel } from './recentImagery.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  BOX,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  response,
  settle,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';

// Issue #2468: a page restored with a day pinned in slot A (a reload, or a
// share link carrying `a`) mounts the readout with that slot filled. Its
// first paint reaches `drawnInstead()` through `slotsView()`, which must not
// throw: it used to read `pickedDisplay` before its `const` was initialized,
// and startup failed with "Cannot access 'pickedDisplay' before
// initialization".

const S18 = 'S30:2026-09-18';

/** The list's skeleton from views/ContextView.vue: a body in Context's list. */
function fakeDocument() {
  document.body.textContent = '';
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1200,
  });
  const list = document.createElement('div');
  list.id = 'context-list-recent-imagery';
  const body = document.createElement('div');
  body.id = 'recent-imagery-panel-body';
  list.append(body);
  document.body.appendChild(list);
  return { list, body };
}

/** The real layer, with fakes for everything it injects; no readout yet. */
function layerFixture(t) {
  const dom = fakeDocument();
  const thumbnails = fakeThumbnails();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setSources({ viirs: true });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(fakeController());
  let active = false;
  const tool = {
    start() {
      active = true;
      layer.setToolActive(true);
    },
    cancel() {
      active = false;
      layer.setToolActive(false);
    },
    isActive: () => active,
  };
  /** Mount the readout over the layer as it stands now. */
  const mount = () => {
    readout = createRecentImageryPanel({
      container: dom.body,
      onPresence: () => {},
      layer,
      viewer,
      tool,
      createSplit: (options) => ({
        options,
        value: options.initialValue,
        setValue(next) {
          this.value = next;
        },
        destroy() {},
      }),
      fetchImpl: async () => response(),
      createObjectUrl: () => 'blob:export',
      revokeObjectUrl: () => {},
    });
    return readout;
  };
  t.after(() => {
    readout?.destroy();
    layer.destroy();
    dom.list.remove();
    resetListCardMemory();
  });
  return { layer, catalog, thumbnails, mount };
}

test('the readout mounts over a layer whose slot A already holds a pinned day (#2468)', async (t) => {
  const f = layerFixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast();
  await settle();
  f.thumbnails.setStatus(S18, 'present');
  assert.equal(f.layer.setAssignment('a', S18), true, 'A pins the day');
  await settle();
  assert.equal(f.layer.getSnapshot().pins.a.key, S18);

  let readout;
  assert.doesNotThrow(() => {
    readout = f.mount();
  }, 'the first paint reads the pinned slot');
  const value = readout.root.querySelector('#ri-slot-a .ri-slot-value');
  assert.ok(value, 'slot A has its row');
  assert.match(value.textContent, /Sep\s*18/, 'the row names the pinned day');
});
