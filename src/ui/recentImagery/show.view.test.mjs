// The run's SHOW row and its "What am I seeing" notes.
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

const RAMP = [
  [-1, '#2b6cb0'],
  [0, '#f7f7f7'],
  [1, '#1a9641'],
];

function register() {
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
        id: 'true',
        label: 'True colour',
        kinds: ['optical'],
        products: ['S2', 'S30', 'L30'],
        notes: 'True colour notes.',
        default: true,
        recipe: { type: 'tile' },
      },
      {
        id: 'ndvi',
        label: 'NDVI',
        kinds: ['optical'],
        products: ['S2'],
        notes: 'NDVI notes.',
        unavailable: 'NDVI needs a Sentinel-2 10 m day.',
        recipe: { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp: RAMP },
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
        id: 'vh',
        label: 'VH',
        kinds: ['test'],
        products: ['X1'],
        notes: 'VH notes.',
        recipe: { type: 'channels', expr: { grey: 'g' } },
      },
    ],
  });
}

async function mount(t, days = [candidate('S30', '2026-09-18')]) {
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
  catalog.resolveLast(days);
  await settle();
  const answer = async (next) => {
    catalog.resolveLast(next);
    await settle();
  };
  const $ = (selector) => body.querySelector(selector);
  const chips = () =>
    [...body.querySelectorAll('#ri-show button')].map((button) => ({
      text: button.textContent.trim(),
      disabled: button.disabled,
      checked: button.getAttribute('aria-checked') === 'true',
      title: button.title,
    }));
  const notes = () => $('#ri-details [data-card-id="seeing"]');
  return { layer, catalog, $, chips, notes, answer };
}

test('no displays registered: no SHOW row and no notes card', async (t) => {
  const { $, notes, layer } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  assert.equal($('#ri-show'), null);
  assert.equal(notes(), null);
});

test('a preset the picked day cannot make is disabled with its reason', async (t) => {
  register();
  const { chips, layer } = await mount(t);
  layer.setParams({ a: 'S30:2026-09-18' });
  await settle();
  assert.deepEqual(chips(), [
    { text: 'True colour', disabled: false, checked: true, title: '' },
    {
      text: 'NDVI',
      disabled: true,
      checked: false,
      title: 'NDVI needs a Sentinel-2 10 m day.',
    },
  ]);
});

test('the notes follow the chosen preset and carry its colour key', async (t) => {
  register();
  const { $, notes, layer } = await mount(t, [candidate('S2', '2026-09-18')]);
  layer.setParams({ a: 'S2:2026-09-18' });
  await settle();
  assert.match(notes().textContent, /What am I seeing/);
  assert.match(notes().textContent, /True colour notes\./);
  assert.equal(notes().querySelector('.rail-card-ramp')?.hidden ?? true, true);
  [...$('#ri-show').querySelectorAll('button')]
    .find((button) => button.textContent.trim() === 'NDVI')
    .click();
  await settle();
  assert.equal(layer.getParams().show, 'ndvi');
  assert.match(notes().textContent, /NDVI notes\./);
  const ramp = notes().querySelector('.rail-card-ramp');
  assert.ok(ramp && !ramp.hidden, 'the colour key shows');
  // Back to the default stores no preset, so links stay short.
  [...$('#ri-show').querySelectorAll('button')]
    .find((button) => button.textContent.trim() === 'True colour')
    .click();
  await settle();
  assert.equal(layer.getParams().show, '');
});

test('choosing a preset is kept per kind', async (t) => {
  register();
  const { chips, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([{ ...candidate('X1', '2026-09-20'), cloud: null }]);
  layer.setShow('vh');
  assert.equal(layer.getParams().show, 'vh');
  assert.deepEqual(
    chips().map((chip) => [chip.text, chip.checked]),
    [
      ['VV', false],
      ['VH', true],
    ],
  );
  layer.setKind('optical');
  await answer([candidate('S30', '2026-09-18')]);
  assert.equal(layer.getParams().show, '');
  layer.setKind('test');
  assert.equal(layer.getParams().show, 'vh');
});

test('before/after: the side that cannot make the preset says it shows true colour', async (t) => {
  register();
  const { $, layer } = await mount(t, [
    candidate('S2', '2026-09-18'),
    candidate('S30', '2026-09-16'),
  ]);
  layer.setParams({
    mode: 2,
    a: 'S2:2026-09-18',
    b: 'S30:2026-09-16',
    show: 'ndvi',
  });
  await settle();
  const text = (slot) => $(`#ri-slot-${slot} .ri-slot-value`).textContent;
  assert.doesNotMatch(text('a'), /true colour/);
  assert.match(text('b'), / · true colour/);
});
