// EXPORT downloads what the map shows: the SHOW preset's GIBS layer, or the
// day's picture redrawn by its channel recipe.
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
  response,
  settle,
} from '../../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

const X1_DAY = 'X1:2026-09-20';

function register(waterLayer = 'TEST_WATER_LAYER') {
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
    displays: [
      {
        id: 'ndvi',
        label: 'NDVI',
        kinds: ['optical'],
        products: ['S2'],
        notes: 'NDVI notes.',
        recipe: {
          type: 'bands',
          op: 'nd',
          bands: ['nir', 'red'],
          ramp: [
            [-1, '#2b6cb0'],
            [1, '#1a9641'],
          ],
        },
      },
      {
        id: 'vv',
        label: 'VV',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VV notes.',
        default: true,
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
      {
        id: 'ratio',
        label: 'Ratio',
        kinds: ['test'],
        products: ['X1'],
        notes: 'Ratio notes.',
        recipe: { type: 'channels', expr: { ratio: ['r', 'g'] } },
      },
      {
        id: 'nasa',
        label: 'NASA colour',
        kinds: ['test'],
        products: ['X1'],
        notes: 'NASA notes.',
        recipe: { type: 'tile' },
      },
      {
        id: 'water',
        label: 'Water',
        kinds: ['test'],
        products: ['X1'],
        notes: 'Water notes.',
        recipe: { type: 'layer', gibsLayer: waterLayer },
      },
    ],
  });
}

async function mount(t, { recolour } = {}) {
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
  const served = { name: 'served' };
  const fetches = [];
  const recoloured = [];
  const downloads = [];
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(fakeController());
  readout = createRecentImageryPanel({
    container: body,
    layer,
    viewer,
    placeControls: false,
    onPresence: () => {},
    fetchImpl: async (url) => {
      fetches.push(url);
      return response({ blob: served });
    },
    recolour: async (blob, expr) => {
      recoloured.push({ blob, expr });
      if (recolour) return recolour(blob, expr);
      return { name: 'recoloured', expr };
    },
    createObjectUrl: (blob) => {
      downloads.push(blob);
      return 'blob:export';
    },
    revokeObjectUrl: () => {},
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
  const click = globalThis.HTMLAnchorElement.prototype.click;
  globalThis.HTMLAnchorElement.prototype.click = () => {};
  t.after(() => {
    globalThis.HTMLAnchorElement.prototype.click = click;
  });
  return { layer, readout, answer, served, fetches, recoloured, downloads };
}

/** Switch to the test kind and show its day in A. */
async function showRadarDay(f, show) {
  f.layer.setKind('test');
  await f.answer([{ ...candidate('X1', '2026-09-20'), cloud: null }]);
  f.layer.setParams({ a: X1_DAY, ...(show !== undefined && { show }) });
  await settle();
}

test('EXPORT of the default channel preset downloads the redrawn picture', async (t) => {
  register();
  const f = await mount(t);
  await showRadarDay(f);
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches.at(-1), /LAYERS=TEST_LAYER&/);
  assert.deepEqual(f.recoloured, [{ blob: f.served, expr: { grey: 'r' } }]);
  assert.deepEqual(f.downloads, [{ name: 'recoloured', expr: { grey: 'r' } }]);
});

test('EXPORT follows the chosen channel preset', async (t) => {
  register();
  const f = await mount(t);
  await showRadarDay(f, 'ratio');
  assert.equal(await f.readout.exportImage('a'), true);
  assert.deepEqual(
    f.recoloured.map((call) => call.expr),
    [{ ratio: ['r', 'g'] }],
  );
  assert.equal(f.downloads.at(-1).name, 'recoloured');
});

test('EXPORT of a layer preset asks Worldview for that layer, as served', async (t) => {
  register();
  const f = await mount(t);
  await showRadarDay(f, 'water');
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches.at(-1), /LAYERS=TEST_WATER_LAYER&/);
  assert.match(f.fetches.at(-1), /TIME=2026-09-20/);
  assert.deepEqual(f.recoloured, []);
  assert.equal(f.downloads.at(-1), f.served);
});

test("EXPORT of a layer preset with a layer per product asks for the day's own", async (t) => {
  register({ X1: 'X1_OWN_WATER' });
  const f = await mount(t);
  await showRadarDay(f, 'water');
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches.at(-1), /LAYERS=X1_OWN_WATER&/);
  assert.equal(f.downloads.at(-1), f.served);
});

test('EXPORT of a tile preset downloads the day as served', async (t) => {
  register();
  const f = await mount(t);
  await showRadarDay(f, 'nasa');
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches.at(-1), /LAYERS=TEST_LAYER&/);
  assert.deepEqual(f.recoloured, []);
  assert.equal(f.downloads.at(-1), f.served);
});

test('EXPORT of a day the preset cannot make downloads its own tile', async (t) => {
  register();
  const f = await mount(t);
  f.layer.setParams({ a: 'S30:2026-09-18', show: 'ndvi' });
  await settle();
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(
    f.fetches.at(-1),
    /LAYERS=HLS_S30_Nadir_BRDF_Adjusted_Reflectance&/,
  );
  assert.deepEqual(f.recoloured, []);
  assert.equal(f.downloads.at(-1), f.served);
});

test('a failed redraw fails the export rather than download another picture', async (t) => {
  register();
  const f = await mount(t, {
    recolour: async () => {
      throw new Error('no OffscreenCanvas');
    },
  });
  await showRadarDay(f);
  assert.equal(await f.readout.exportImage('a'), false);
  assert.deepEqual(f.downloads, []);
  assert.equal(
    document.querySelector('#ri-notice-text')?.textContent,
    'Export failed · no OffscreenCanvas',
  );
});
