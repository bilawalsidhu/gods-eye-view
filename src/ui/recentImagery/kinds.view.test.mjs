// The run readout with imagery kinds: the switch, pass times, no cloud button.
import '../../testSupport/registerDom.mjs';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryPanel, passTimes } from '../recentImagery.js';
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

const twoPasses = () => ({
  ...candidate('X1', '2026-09-20'),
  cloud: null,
  granules: [
    {
      id: 'g2',
      product: 'X1',
      timeStart: '2026-09-20T17:24:40Z',
      timeEnd: '2026-09-20T17:25:00Z',
      cloud: null,
    },
    {
      id: 'g1',
      product: 'X1',
      timeStart: '2026-09-20T06:00:12Z',
      timeEnd: '2026-09-20T06:00:40Z',
      cloud: null,
    },
    {
      id: 'g3',
      product: 'X1',
      timeStart: '2026-09-20T06:00:50Z',
      timeEnd: '2026-09-20T06:01:10Z',
      cloud: null,
    },
  ],
});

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

test('no switch with one kind', async (t) => {
  const { $ } = await mount(t);
  assert.equal($('.ri-kind'), null);
  assert.ok($('#ri-clouds'), 'optical keeps its cloud button');
});

test('the switch lists the kinds and reports a choice', async (t) => {
  registerTest();
  const { $, layer, catalog } = await mount(t);
  const kinds = $('.ri-kind');
  assert.ok(kinds, 'the switch shows');
  const options = [...kinds.querySelectorAll('button')];
  assert.deepEqual(
    options.map((button) => button.textContent.trim()),
    ['Optical', 'Test kind'],
  );
  assert.equal(options[0].getAttribute('aria-checked'), 'true');
  // It sits above the satellites, first in the list's filter area.
  const satellites = $('.ri-satellites');
  if (satellites)
    assert.ok(
      kinds.compareDocumentPosition(satellites) &
        globalThis.Node.DOCUMENT_POSITION_FOLLOWING,
    );
  options[1].click();
  await settle();
  assert.equal(layer.getParams().kind, 'test');
  assert.deepEqual(catalog.searches.at(-1).request.products, ['X1']);
  assert.equal(
    $('.ri-kind button[aria-checked="true"]').textContent.trim(),
    'Test kind',
  );
});

test('bursts of one pass seconds apart across a minute show one time', () => {
  const at = (id, timeStart) => ({ id, product: 'X1', timeStart, cloud: null });
  const day = (granules) => ({ ...candidate('X1', '2026-09-20'), granules });
  assert.equal(
    passTimes(
      day([
        at('g3', '2026-09-20T17:24:10Z'),
        at('g2', '2026-09-20T06:01:02Z'),
        at('g1', '2026-09-20T06:00:59Z'),
      ]),
    ),
    '06:00Z · 17:24Z',
  );
  // A long pass is one chain of bursts, each a few seconds after the last.
  const start = Date.UTC(2026, 8, 20, 6, 0, 0);
  const chain = Array.from({ length: 200 }, (_, i) =>
    at(`c${i}`, new Date(start + i * 2800).toISOString()),
  );
  assert.equal(passTimes(day(chain)), '06:00Z');
  // Passes more than a few minutes apart stay separate.
  assert.equal(
    passTimes(
      day([at('a', '2026-09-20T06:00:00Z'), at('b', '2026-09-20T06:10:00Z')]),
    ),
    '06:00Z · 06:10Z',
  );
});

test('two passes on one date show both times', async (t) => {
  assert.equal(passTimes(twoPasses()), '06:00Z · 17:24Z');
  assert.equal(passTimes({ granules: [] }), '');
  registerTest();
  const { $, layer, answer } = await mount(t);
  layer.setKind('test');
  await answer([twoPasses()]);
  const card = $('.ri-card[data-key="X1:2026-09-20"]');
  assert.ok(card, 'the test day is listed');
  assert.equal(
    card.querySelector('.ri-card-cloudpct').textContent.trim(),
    '06:00Z · 17:24Z',
  );
  assert.equal(card.querySelector('.ri-card-cloudbar').hidden, true);
  assert.doesNotMatch(
    card.querySelector('.ri-card-cloud').textContent,
    /cloud/,
  );
});

test('no cloud button on a kind without cloud figures', async (t) => {
  registerTest();
  const { $, layer, answer } = await mount(t);
  assert.ok($('#ri-clouds'));
  layer.setKind('test');
  await answer([twoPasses()]);
  assert.equal($('#ri-clouds'), null);
  layer.setKind('optical');
  await answer([candidate('S30', '2026-09-18')]);
  assert.ok($('#ri-clouds'));
});
