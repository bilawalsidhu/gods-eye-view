// The run readout for a frames kind: one card an hour, counted in hours.
import '../../testSupport/registerDom.mjs';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryPanel, startHereTitle } from '../recentImagery.js';
import { resetListCardMemory } from '../kit/ContextListCard.vue';
import { createRecentImageryLayer } from '../../layers/recentImagery/index.js';
import { frameCandidates } from '../../layers/recentImagery/model.js';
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

function registerWeather() {
  registerRecentImageryExtensions({
    products: {
      GX: {
        label: 'GX',
        name: 'Weather test',
        source: 'weather',
        sensor: 'Test imager',
        resolutionM: 1000,
        gibsLayer: 'TEST_GEO_LAYER',
        maxLevel: 7,
        format: 'png',
        cmrCollection: null,
        overview: true,
        kind: 'weather',
        cloud: false,
        linkLetter: 'W',
        credit: 'Test credit',
        frames: { stepMinutes: 10, hours: 6, latencyMinutes: 30 },
      },
    },
    kindLabels: { weather: 'Weather' },
  });
}

const hours = () => frameCandidates('GX', '2026-09-21T15:00:00Z');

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

test('an hour card names its hour and its date, and the heading counts hours', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  const card = $('.ri-card[data-key="GX:2026-09-21T14"]');
  assert.ok(card, 'the newest hour is listed');
  assert.equal(
    card.querySelector('.ri-card-date').textContent.trim(),
    '14:00Z',
  );
  assert.equal(
    card.querySelector('.ri-card-cloudpct').textContent.trim(),
    'Sep 21',
  );
  assert.match($('.ri-days-head').textContent, /Hours · 6/);
});

test('a frames kind with nothing in the box says no hours', async (t) => {
  registerWeather();
  const { body, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer([]);
  assert.match(body.textContent, /No hours to show for this box/);
  assert.doesNotMatch(body.textContent, /No days to show/);
});

test('START HERE on an hour says it is the newest hour', () => {
  registerWeather();
  assert.equal(
    startHereTitle({ key: 'GX:2026-09-21T14', reason: 'overview' }),
    'Newest hour with a picture for this box',
  );
  assert.equal(
    startHereTitle({ key: 'VIIRS:2026-09-21', reason: 'overview' }),
    'Newest daily overview for this box',
  );
});

test('an optical run still counts days', async (t) => {
  registerWeather();
  const { $, answer } = await mount(t);
  await answer([
    candidate('S30', '2026-09-18'),
    candidate('L30', '2026-09-18'),
  ]);
  assert.match($('.ri-days-head').textContent, /Days · 1/);
});
