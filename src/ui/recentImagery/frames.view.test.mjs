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
    satellites: {
      GZ1: {
        name: 'Geo-1',
        mission: 'Geo',
        norad: 99001,
        family: 'geo',
        code: 'z1',
      },
    },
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
        satellites: ['GZ1'],
        frames: { stepMinutes: 10, hours: 6, latencyMinutes: 30 },
      },
    },
    displays: [
      {
        id: 'geo',
        label: 'Colour',
        kinds: ['weather'],
        products: ['GX'],
        default: true,
        recipe: { type: 'tile' },
        notes: 'The picture as published.',
      },
    ],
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
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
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
    timers,
    renderer,
    thumbnails,
    $: (selector) => body.querySelector(selector),
  };
}

test('an hour card names its hour in UTC and the heading says the last hours', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  const card = $('.ri-card[data-key="GX:2026-09-21T14"]');
  assert.ok(card, 'the newest hour is listed');
  assert.equal(
    card.querySelector('.ri-card-date').textContent.trim(),
    '14:00 UTC',
  );
  assert.equal(card.querySelector('.ri-card-cloudpct').textContent.trim(), '');
  // The time alone: the satellite is named once, above the cards.
  assert.equal(card.querySelector('.ri-card-sensor').textContent.trim(), '');
  assert.match($('.ri-days-head').textContent, /Last 6 hours · today/);
  assert.equal(
    $('.ri-satellites .run-setup__picks-text').textContent.trim(),
    'Geo-1',
    'the satellite dropdown names it',
  );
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

const steps = ($) => [...$('.ri-time-strip').querySelectorAll('.ri-time-step')];
/** Fire only the armed timers of `ms` (play's step), leaving the rest. */
function fire(timers, ms) {
  for (const [id, entry] of [...timers.pending])
    if (entry.ms === ms) {
      timers.pending.delete(id);
      entry.fn();
    }
}

test('the strip has a step every 10 minutes, a short tick each hour and none for a day it does not reach', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  const all = steps($);
  // At 15:00 with 30 minutes' latency, 14:30 is the last step published.
  assert.equal(all.length, 34);
  assert.equal(all.filter((s) => s.dataset.tick === 'hour').length, 6);
  assert.equal(all.filter((s) => s.dataset.tick === 'day').length, 0);
  assert.equal(all[0].getAttribute('title'), '09:00 UTC');
  assert.equal(all.at(-1).getAttribute('title'), '14:30 UTC');
  assert.match($('.ri-time-head').textContent, /Every 10 min · 09:00 → 14:30/);
});

test('across midnight the strip marks the day with a long tick', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer(frameCandidates('GX', '2026-09-22T02:00:00Z'));
  const days = steps($).filter((s) => s.dataset.tick === 'day');
  assert.equal(days.length, 1);
  assert.equal(days[0].getAttribute('title'), '00:00 UTC');
  assert.equal(steps($).filter((s) => s.dataset.tick === 'hour').length, 5);
});

test('a step opens its hour and draws its minute', async (t) => {
  registerWeather();
  const { $, layer, answer, renderer, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  for (const hour of hours()) thumbnails.probe(hour.key, 'present');
  await settle();
  const target = steps($).find((s) => s.getAttribute('title') === '12:20 UTC');
  target.click();
  await settle();
  assert.equal(layer.getSnapshot().shown.a, 'GX:2026-09-21T12');
  assert.equal(renderer.drawn.a.key, 'GX:2026-09-21T12');
  assert.equal(renderer.drawn.a.minute, 20);
  assert.equal($('.ri-time-strip').getAttribute('aria-valuetext'), '12:20 UTC');
  assert.ok(target.classList.contains('is-current'));
  // The image row and SHOW name the picture by its time, not only its day.
  assert.match(
    $('#ri-slot-a .ri-slot-value').textContent,
    /^Sep 21 12:20 UTC · /,
  );
  assert.equal($('.ri-show-day').textContent.trim(), 'Weather test hour');
});

test('play steps once a second past the hour and stops when the kind changes', async (t) => {
  registerWeather();
  const { $, layer, answer, renderer, timers, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  for (const hour of hours()) thumbnails.probe(hour.key, 'present');
  await settle();
  steps($)
    .find((s) => s.getAttribute('title') === '12:50 UTC')
    .click();
  await settle();
  $('.ri-time-play').click();
  await settle();
  assert.equal(layer.getSnapshot().playing, true);
  // The label says Pause; no aria-pressed, so it is not read as "Pause, pressed".
  assert.match($('.ri-time-play').textContent, /Pause/);
  assert.equal($('.ri-time-play').hasAttribute('aria-pressed'), false);
  fire(timers, 1000);
  await settle();
  assert.equal(renderer.drawn.a.key, 'GX:2026-09-21T13');
  assert.equal(renderer.drawn.a.minute, 0);
  layer.setKind('optical');
  await settle();
  assert.equal(layer.getSnapshot().playing, false);
  assert.equal(
    [...timers.pending.values()].filter((e) => e.ms === 1000).length,
    0,
  );
});

test('a day kind has no strip', async (t) => {
  registerWeather();
  const { $ } = await mount(t);
  assert.equal($('.ri-time-strip'), null);
});

test('the hours heading names the UTC days in the short format across midnight', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer(frameCandidates('GX', '2026-09-22T02:00:00Z'));
  assert.match(
    $('.ri-days-head').textContent,
    /Last 6 hours · Sep 21 – Sep 22/,
  );
});

test('the hours heading counts the hours searched, not the cards shown', async (t) => {
  registerWeather();
  const { $, layer, answer, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  thumbnails.probe('GX:2026-09-21T12', 'empty');
  await settle();
  assert.match($('.ri-days-head').textContent, /Last 6 hours · today/);
});

test('daily cards of a kind that also has frames are counted as days', async (t) => {
  registerWeather();
  const { $, layer, answer } = await mount(t);
  layer.setKind('weather');
  await answer([
    { ...candidate('S30', '2026-09-18'), product: 'GX', key: 'GX:2026-09-18' },
  ]);
  assert.doesNotMatch($('.ri-days-head').textContent, /hours/);
});

test('the time slider always has a value: the open step, else the newest', async (t) => {
  registerWeather();
  const { $, layer, answer, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  const strip = () => $('.ri-time-strip');
  assert.equal(
    strip().getAttribute('aria-valuetext'),
    '14:30 UTC',
    'pending: the newest',
  );
  assert.equal(strip().getAttribute('aria-valuenow'), '33');
  for (const c of hours()) thumbnails.probe(c.key, 'present');
  await settle();
  assert.equal(
    strip().getAttribute('aria-valuetext'),
    '14:00 UTC',
    'START HERE’s',
  );
  layer.clearPreview();
  await settle();
  assert.notEqual(strip().getAttribute('aria-valuetext'), null);
});

test('a click on a step leaves focus on the slider, so the keys go on from it', async (t) => {
  registerWeather();
  const { $, layer, answer, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours());
  for (const c of hours()) thumbnails.probe(c.key, 'present');
  await settle();
  // A press focuses the step button in a browser; the test DOM does not.
  steps($)[5].focus();
  steps($)[5].click();
  await settle();
  assert.equal(document.activeElement, $('.ri-time-strip'));
});
