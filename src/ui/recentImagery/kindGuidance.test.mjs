// A registered kind's list gives no optical guidance: no Sentinel-2
// narrow-the-box row and no "Sources off" for an empty answer.
import '../../testSupport/registerDom.mjs';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryPanel } from '../recentImagery.js';
import { resetListCardMemory } from '../kit/ContextListCard.vue';
import { createRecentImageryLayer } from '../../layers/recentImagery/index.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../../layers/recentImagery/extensions.js';
import {
  BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from '../../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

function registerTest() {
  registerRecentImageryExtensions({
    products: {
      X1: {
        label: 'X1 TEST',
        name: 'Test one',
        source: 'xone',
        sensor: 'Test sensor',
        resolutionM: 30,
        gibsLayer: 'TEST_LAYER',
        maxLevel: 12,
        format: 'png',
        cmrCollection: 'C1-TEST',
        kind: 'test',
        cloud: false,
        linkLetter: 'X',
        credit: 'Test credit',
      },
    },
    kindLabels: { test: 'Test kind' },
  });
}

async function mount(t) {
  document.body.textContent = '';
  const list = document.createElement('div');
  list.id = 'context-list-recent-imagery';
  const body = document.createElement('div');
  list.append(body);
  document.body.append(list);
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, {});
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(fakeController());
  readout = createRecentImageryPanel({
    container: body,
    layer,
    viewer,
    placeControls: false,
    onPresence: () => {},
  });
  t.after(() => {
    readout.destroy();
    layer.destroy();
    list.remove();
    resetListCardMemory();
  });
  layer.enable();
  layer.setBox(BOX);
  catalog.resolveLast([candidate('S30', '2026-09-18')]);
  await settle();
  const answer = async (days) => {
    catalog.resolveLast(days);
    await settle();
  };
  return {
    layer,
    catalog,
    body,
    answer,
    $: (selector) => body.querySelector(selector),
  };
}

test('a registered kind shows no optical guidance', async (t) => {
  registerTest();
  const { $, layer, catalog } = await mount(t);
  layer.setBox({ west: 0, south: 0, east: 3, north: 3 });
  catalog.resolveLast([candidate('S30', '2026-09-18')]);
  await settle();
  layer.setKind('test');
  await settle();
  catalog.resolveLast([{ ...candidate('X1', '2026-09-20'), cloud: null }]);
  await settle();
  assert.equal($('.ri-narrow-row')?.textContent ?? null, null);
  // Every optical source off, then an empty answer for the registered kind.
  layer.setSources({ s2: false, hls: false, viirs: false });
  await settle();
  layer.setBox({ west: 0, south: 0, east: 2, north: 2 });
  await settle();
  catalog.resolveLast([]);
  await settle();
  assert.doesNotMatch(document.body.textContent, /Sources off/);
  assert.match(document.body.textContent, /No imagery/);
});
