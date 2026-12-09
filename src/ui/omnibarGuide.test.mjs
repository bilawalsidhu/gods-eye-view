// src/ui/omnibarGuide.test.mjs — the guided walk's callout, rendered by
// startGuide() over happy-dom, and a layer's settings walk, which points at
// the Visual panel for labels and 3D models.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, onMounted } from 'vue';
import { createPinia } from 'pinia';
import CctvPreview from './views/panels/CctvPreview.vue';
import { useCctvStore } from './stores/cctv.js';
import {
  FEATURE_GUIDES,
  layerGuide,
  layerSettingsGuide,
  startGuide,
} from './omnibarGuide.js';
import { CAMERA_SETTINGS_EVENT } from './contextEvents.js';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { t as translate } from '../i18n/index.js';
import { RI_BUTTON_LABELS } from './recentImagery/buttonLabels.js';
import { escapeRegExp } from './omnibarRows.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const $ = (selector) => document.querySelector(selector);
const until = (t, check) => t.waitFor(check, { timeout: 5000 });

// The walk names the Recent Imagery buttons by the buttons' own labels.
const USE_VIEW = translate(RI_BUTTON_LABELS.useView);
const ZOOM_IN = translate(RI_BUTTON_LABELS.zoomIn);
/** A pattern from a template whose ${} parts match literally. */
const said = (strings, ...parts) =>
  new RegExp(String.raw(strings, ...parts.map(escapeRegExp)));

// The walk looks at its step four times a second and moves on 350 ms after
// a press. To check that it stayed, wait out three looks (or its end) rather
// than a fixed time. Call before startGuide().
function walkLooks(t) {
  let looks = 0;
  const every = globalThis.setInterval;
  t.mock.method(globalThis, 'setInterval', (run, ms) =>
    every(() => {
      looks += 1;
      run();
    }, ms),
  );
  return (count = 3) => {
    const enough = looks + count;
    return until(t, () => assert.ok(looks >= enough || !$('.gev-guide')));
  };
}

function fixture(t) {
  document.body.replaceChildren();
  const target = document.body.appendChild(document.createElement('button'));
  const field = document.body.appendChild(document.createElement('input'));
  field.focus();
  t.after(() => $('.gev-guide-close')?.click());
  return { target, field };
}

test('the walk is the last of the body, takes focus and gives it back', async (t) => {
  const { target, field } = fixture(t);
  startGuide([{ targets: () => [target], text: () => 'Press it' }], {
    title: 'Flights',
  });
  await settle();
  const guide = $('.gev-guide');
  assert.equal(document.body.lastElementChild, guide);
  assert.equal(guide.parentElement, document.body);
  assert.ok(guide.classList.contains('visible'));
  const callout = $('.gev-guide-callout');
  assert.equal(document.activeElement, callout);
  assert.equal(callout.getAttribute('role'), 'dialog');
  assert.equal(callout.getAttribute('aria-modal'), 'false');
  assert.equal(callout.getAttribute('tabindex'), '-1');
  assert.equal($('.gev-guide-title').textContent, 'Guide · Flights');
  const close = $('.gev-guide-close');
  assert.equal(close.getAttribute('type'), 'button');
  assert.equal(close.getAttribute('aria-label'), 'End guide');
  assert.equal(close.getAttribute('title'), 'End guide');
  assert.ok(close.classList.contains('ui-close-button'));
  close.focus();
  close.click();
  assert.equal($('.gev-guide'), null);
  assert.equal(document.activeElement, field);
});

test('the status line says each step once, and each step draws new progress', async (t) => {
  const { target } = fixture(t);
  startGuide([
    { targets: () => [target], text: () => 'Press it' },
    { text: () => 'Then this' },
    {
      text: () => 'More?',
      offer: { label: () => 'Show more', steps: () => [] },
    },
  ]);
  const status = $('.gev-guide-status');
  const said = [];
  // One change per step: its text replaced once, never cleared first.
  const observer = new MutationObserver(() => said.push(status.textContent));
  observer.observe(status, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  t.after(() => observer.disconnect());
  await settle();
  const firstDots = [...document.querySelectorAll('.gev-guide-progress li')];
  assert.deepEqual(
    firstDots.map((dot) => dot.getAttribute('class')),
    ['current', null, null],
  );
  const next = $('.gev-guide-next');
  assert.equal(next.textContent, 'Skip step');
  assert.ok(next.classList.contains('quiet'));
  assert.equal($('.gev-guide-hint').hidden, false);
  next.click();
  await settle();
  const secondDots = [...document.querySelectorAll('.gev-guide-progress li')];
  assert.deepEqual(
    secondDots.map((dot) => dot.getAttribute('class')),
    ['done', 'current', null],
  );
  assert.ok(secondDots.every((dot) => !firstDots.includes(dot)));
  assert.equal(next.textContent, 'Next');
  assert.equal(next.classList.contains('quiet'), false);
  assert.equal($('.gev-guide-hint').hidden, true);
  next.click();
  await settle();
  // The closing offer: its two buttons, no Esc hint and no Next.
  assert.equal($('.gev-guide-keys').hidden, true);
  assert.equal(next.hidden, true);
  assert.equal($('.gev-guide-skip').hidden, false);
  assert.equal($('.gev-guide-skip').textContent, 'Not now');
  assert.equal($('.gev-guide-offer').textContent, 'Show more');
  assert.deepEqual(said, [
    '1 / 3: Press it',
    '2 / 3: Then this',
    '3 / 3: More?',
  ]);
  $('.gev-guide-skip').click();
  assert.equal($('.gev-guide'), null);
});

test('a layer options step with live chip counts is said once', async (t) => {
  fixture(t);
  const row = document.body.appendChild(document.createElement('div'));
  row.dataset.layerId = 'flights';
  const controls = row.appendChild(document.createElement('div'));
  controls.className = 'data-toggle-controls';
  const chip = controls.appendChild(document.createElement('button'));
  chip.title = 'Military aircraft';
  chip.textContent = 'Military 37';
  const options = layerSettingsGuide({
    id: 'flights',
    shown: 'Live Flights',
  }).find((step) => /options/.test(step.text?.() || ''));
  const looked = walkLooks(t);
  startGuide([options]);
  const status = $('.gev-guide-status');
  const said = [];
  const observer = new MutationObserver(() => said.push(status.textContent));
  observer.observe(status, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  t.after(() => observer.disconnect());
  await settle();
  for (const count of [38, 39, 41]) {
    chip.textContent = `Military ${count}`;
    // A look is drawn on the next frame: two make sure one saw the count.
    await looked(2);
  }
  assert.deepEqual(said, [
    '1 / 1: Live Flights options. Military 37: Military aircraft',
  ]);
});

test('starting another walk ends the one in progress', async (t) => {
  fixture(t);
  startGuide([{ text: () => 'First' }]);
  startGuide([{ text: () => 'Second' }]);
  await settle();
  assert.equal(document.querySelectorAll('.gev-guide').length, 1);
  assert.equal($('.gev-guide-text').textContent, 'Second');
});

test('a walk started while Vue mounts something else still starts and ends', async (t) => {
  const { target, field } = fixture(t);
  let stop = null;
  const app = createApp({
    setup() {
      onMounted(() => {
        stop = startGuide([
          { targets: () => [target], text: () => 'Press it' },
        ]);
      });
      return () => h('span');
    },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await settle();
  assert.equal(typeof stop, 'function');
  assert.equal(document.activeElement, $('.gev-guide-callout'));
  assert.ok($('.gev-guide').classList.contains('visible'));
  stop();
  assert.equal($('.gev-guide'), null);
  assert.equal(document.activeElement, field);
});

test('each further target of a step gets its own ring after the callout', async (t) => {
  const { target } = fixture(t);
  const more = document.body.appendChild(document.createElement('button'));
  const box = (left) => () => ({
    left,
    top: 20,
    right: left + 30,
    bottom: 50,
    width: 30,
    height: 30,
  });
  target.getBoundingClientRect = box(10);
  more.getBoundingClientRect = box(100);
  let targets = [target, more];
  startGuide([{ targets: () => targets, text: () => 'Press these' }]);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await settle();
  await frame();
  const subs = () => [...document.querySelectorAll('.gev-guide-ring--sub')];
  assert.equal(subs().length, 1);
  const [sub] = subs();
  assert.equal(sub.className, 'gev-guide-ring gev-guide-ring--sub');
  assert.equal(sub.parentElement, $('.gev-guide'));
  assert.equal(sub.previousElementSibling, $('.gev-guide-callout'));
  assert.equal(sub.childElementCount, 0);
  assert.equal(sub.style.opacity, '1');
  assert.equal(sub.style.left, '96px');
  assert.equal(sub.style.width, '38px');
  // A step with fewer targets keeps the ring, faded out.
  targets = [target];
  $('.gev-guide-ring').dispatchEvent(new Event('scroll', { bubbles: true }));
  await frame();
  assert.deepEqual(subs(), [sub]);
  assert.equal(sub.style.opacity, '0');
});

test('with no room beside its target the callout sits below it, or above it near the bottom', async (t) => {
  const { target } = fixture(t);
  const box = {
    left: 300,
    top: 200,
    right: 724,
    bottom: 240,
    width: 424,
    height: 40,
  };
  target.getBoundingClientRect = () => box;
  startGuide([{ targets: () => [target], text: () => 'Press it' }]);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await settle();
  await frame();
  const callout = $('.gev-guide-callout');
  assert.equal(callout.dataset.side, 'below');
  assert.ok(parseFloat(callout.style.top) >= box.bottom);

  Object.assign(box, { top: 700, bottom: 740 });
  $('.gev-guide-ring').dispatchEvent(new Event('scroll', { bubbles: true }));
  await frame();
  assert.equal(callout.dataset.side, 'above');
  assert.ok(parseFloat(callout.style.top) + 120 <= box.top);
});

test('Esc closes the enlarged camera preview before it ends the guide', async (t) => {
  fixture(t);
  const pinia = createPinia();
  const cctv = useCctvStore(pinia);
  cctv.publish({ enabled: true, activeCameraId: 'cam1' });
  cctv.setFrame({ cameraId: 'cam1', src: '/fixture-camera.jpg' });
  const preview = createApp(CctvPreview, { cameraId: 'cam1' }).use(pinia);
  preview.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => preview.unmount());

  startGuide([{ text: () => 'Look' }]);
  await settle();
  $('.cctv-preview__expand').click();
  await settle();
  const close = $('.cctv-popup__close');
  assert.ok(close, 'the real preview opened');
  const esc = (target) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  esc(close);
  await settle();
  assert.equal($('.cctv-popup'), null);
  assert.ok($('.gev-guide'), 'the guide stays open');
  esc($('.gev-guide-callout'));
  await settle();
  assert.equal($('.gev-guide'), null);
});

function visualPanel() {
  document.body.replaceChildren();
  const group = (id) => {
    const wrap = document.body.appendChild(document.createElement('div'));
    wrap.className = 'pp-toggle-group';
    const button = wrap.appendChild(document.createElement('button'));
    button.id = id;
    return wrap;
  };
  return {
    labels: group('detection-toggle'),
    models: group('models3d-toggle'),
  };
}

const targetsOf = (steps) => steps.flatMap((step) => step.targets?.() || []);
const textsOf = (steps) => steps.map((step) => step.text?.() || '').join(' ');

test('an aircraft layer walks to the Visual panel for its labels and 3D models', () => {
  const { labels, models } = visualPanel();
  const steps = layerSettingsGuide({ id: 'flights', shown: 'Live Flights' });
  const targets = targetsOf(steps);
  assert.ok(targets.includes(models), 'the 3D model settings');
  assert.ok(steps.some((step) => /Open Visual/.test(step.text?.() || '')));
  assert.doesNotMatch(textsOf(steps), /Properties/);
  assert.equal(
    targets.includes(labels),
    false,
    'flights draw no overlay labels',
  );
});

test('a label layer walks to the Visual panel for its label settings', () => {
  const { labels, models } = visualPanel();
  const steps = layerSettingsGuide({ id: 'satellites', shown: 'Satellites' });
  const targets = targetsOf(steps);
  assert.ok(targets.includes(labels));
  assert.equal(targets.includes(models), false);
  assert.doesNotMatch(textsOf(steps), /Properties/);
});

test("the cameras' walk ends on Context's Camera settings tab, while a camera card is open", () => {
  visualPanel();
  const shown = [];
  const onShow = () => shown.push('camera-settings');
  document.addEventListener(CAMERA_SETTINGS_EVENT, onShow);
  const step = () =>
    layerSettingsGuide({ id: 'cctv', shown: 'Cameras' }).find((each) =>
      /Camera settings/.test(each.text?.() || ''),
    );
  assert.ok(step(), 'a Camera settings step');
  assert.equal(step().skip(), true, 'skipped with no camera card open');
  const tab = document.body.appendChild(document.createElement('button'));
  tab.id = 'context-tab-camera';
  assert.equal(step().skip(), false);
  assert.deepEqual(step().targets(), [tab]);
  step().prepare();
  assert.deepEqual(shown, ['camera-settings'], 'it shows the tab');
  document.removeEventListener(CAMERA_SETTINGS_EVENT, onShow);
  assert.equal(
    layerSettingsGuide({ id: 'flights', shown: 'Live Flights' }).some((each) =>
      /Camera settings/.test(each.text?.() || ''),
    ),
    false,
  );
});

// The "properties" topic (labels, density, 3D models) runs, and walks to
// where those settings are: the Visual panel's label settings.
test('the properties topic walks to the Visual panel’s label settings without throwing', () => {
  const { labels } = visualPanel();
  const steps = FEATURE_GUIDES.properties();
  assert.ok(steps.length > 0);
  assert.ok(targetsOf(steps).includes(labels), 'the label settings');
  assert.match(textsOf(steps), /Density/);
  assert.doesNotMatch(textsOf(steps), /Properties holds/);
});

/** Context with its Inspect tab and the imagery list, shown in Inspect. */
function contextWithImagery(t) {
  document.body.replaceChildren();
  const add = (tag, id, parent = document.body) => {
    const element = parent.appendChild(document.createElement(tag));
    if (id) element.id = id;
    return element;
  };
  const rail = add('nav');
  rail.className = 'ui-rail ui-rail--right';
  const contextButton = add('button', null, rail);
  contextButton.className = 'ui-rail__item';
  contextButton.dataset.railItem = 'global-context-panel';
  const inspectTab = add('button', 'context-tab-inspect');
  const section = add('section');
  section.className = 'view-context__imagery';
  const body = add('div', 'recent-imagery-panel-body', section);
  const readout = add('section', null, body);
  readout.className = 'recent-imagery-readout';
  readout.dataset.mode = 'image';
  const useView = add('button', null, readout);
  useView.dataset.actionId = 'use-view';
  const zoomIn = add('button', 'ri-zoom-in', readout);
  zoomIn.disabled = true;
  const days = add('section', null, readout);
  days.className = 'ri-strip';
  const rows = add('ul', null, days);
  const slotA = add('div', 'ri-slot-a', readout);
  slotA.dataset.state = 'empty';
  const addDay = () => {
    const card = add('li', null, rows);
    card.className = 'ri-card';
    const tile = add('button', null, card);
    tile.className = 'ri-card-open';
    const chip = add('button', null, card);
    chip.className = 'ri-chip';
    chip.dataset.slot = 'a';
    return { card, tile, chip };
  };
  return {
    contextButton,
    inspectTab,
    section,
    body,
    useView,
    days,
    rows,
    zoomIn,
    slotA,
    addDay,
  };
}

function imageryWalk(enabled = true) {
  return layerGuide(
    { id: 'recent-imagery', shown: 'Recent Imagery' },
    () => enabled,
    { readAltitude: () => 0 },
  );
}

test('the Recent Imagery walk ends on its section in Context: Inspect, Use view, a day', (t) => {
  const { contextButton, inspectTab, section, useView, rows, addDay } =
    contextWithImagery(t);
  const steps = imageryWalk();
  const tail = steps.slice(-5);
  assertSameNode(tail[0].targets()[0], contextButton);
  // Another tab shows (News's list): Inspect brings the section back.
  section.remove();
  assertSameNode(tail[1].targets()[0], inspectTab);
  assert.match(tail[1].text(), /Inspect/);
  assert.equal(tail[1].skip(), false);
  assert.equal(tail[1].done(), false);
  document.body.append(section);
  assert.equal(tail[1].done(), true);
  assert.equal(tail[1].skip(), true, 'already in Inspect');
  assertSameNode(tail[2].targets()[0], useView);
  assert.equal(tail[2].done(), false);
  assert.equal(tail[4].skip(), true);
  addDay();
  assert.equal(tail[2].done(), true);
  assert.equal(tail[3].skip(), true);
  // The days' rows: the strip itself draws no box in Inspect.
  assertSameNode(tail[4].targets()[0], rows);
  assert.equal(tail[4].done(), false);
  // No "fine-tune" offer: its settings are the list itself.
  assert.ok(steps.every((step) => !step.offer));
  assert.ok(
    imageryWalk(false)
      .slice(-4)
      .every((step) => step.skip()),
  );
  // Other layers still end on the settings offer.
  const flights = layerGuide(
    { id: 'flights', shown: 'Live Flights' },
    () => true,
    { readAltitude: () => 1e9 },
  );
  assert.ok(flights.at(-1).offer);
});

test('a layer whose row is in TOOLS walks to TOOLS, with no Data layers search', (t) => {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<nav class="ui-rail--left" id="tmp-rail">
       <button class="ui-rail__item" data-rail-item="data-panel"></button>
       <button class="ui-rail__item" data-rail-item="utilities-panel"></button>
     </nav>
     <section id="utilities-panel" data-panel-id="utilities-panel">
       <div id="tools-imagery-toggles">
         <div data-layer-id="recent-imagery"><button class="data-toggle-btn"></button></div>
       </div>
     </section>`,
  );
  t.after(() => {
    $('#tmp-rail')?.remove();
    $('#utilities-panel')?.remove();
  });
  const steps = imageryWalk(false);
  assertSameNode(
    steps[0].targets()[0],
    $('[data-rail-item="utilities-panel"]'),
  );
  assert.match(steps[0].text(), /Tools/);
  assert.ok(
    steps.every((step) => !/search|Type/.test(step.text?.() ?? '')),
    'TOOLS has no finder',
  );
  assertSameNode(steps[1].targets()[0], $('[data-layer-id="recent-imagery"]'));
  // On a phone the rail is hidden: TOOLS is in the Layers sheet.
  document.body.insertAdjacentHTML(
    'beforeend',
    `<nav id="mobile-tab-bar"><button data-mobile-sheet="layers"></button></nav>`,
  );
  document.body.classList.add('mobile-shell');
  t.after(() => {
    document.body.classList.remove('mobile-shell');
    $('#mobile-tab-bar')?.remove();
  });
  assertSameNode(
    imageryWalk(false)[0].targets()[0],
    $('#mobile-tab-bar [data-mobile-sheet="layers"]'),
  );
});

test('a refused Use view keeps the walk there; Zoom in, then Use view, leads to a day', async (t) => {
  const { useView, zoomIn, addDay } = contextWithImagery(t);
  const steps = imageryWalk();
  const useViewIndex = steps.findIndex((step) =>
    said`${USE_VIEW}`.test(step.text()),
  );
  t.after(() => $('.gev-guide-close')?.click());
  const looked = walkLooks(t);
  startGuide(steps.slice(useViewIndex), { title: 'Recent Imagery' });
  const text = () => $('.gev-guide-text')?.textContent ?? '';
  await settle();
  assert.match(text(), said`${USE_VIEW}`);
  useView.click();
  await looked();
  assert.match(text(), said`${USE_VIEW}`);
  assert.doesNotMatch(text(), /Pick a day/);
  zoomIn.disabled = false;
  await until(t, () =>
    assert.match(text(), said`${ZOOM_IN}, then ${USE_VIEW} again`),
  );
  zoomIn.click();
  await looked();
  assert.match(text(), said`${ZOOM_IN}`);
  useView.click();
  zoomIn.disabled = true;
  addDay();
  await until(t, () => assert.match(text(), /Pick a day/));
});

test('after Zoom in, a search with no day points back at Use view, not the spent Zoom in', async (t) => {
  const { useView, zoomIn, days } = contextWithImagery(t);
  const readout = useView.parentNode;
  const steps = imageryWalk();
  const useViewIndex = steps.findIndex((step) =>
    said`${USE_VIEW}`.test(step.text()),
  );
  t.after(() => $('.gev-guide-close')?.click());
  startGuide(steps.slice(useViewIndex), { title: 'Recent Imagery' });
  const text = () => $('.gev-guide-text')?.textContent ?? '';
  await settle();
  zoomIn.disabled = false;
  await until(t, () =>
    assert.match(text(), said`${ZOOM_IN}, then ${USE_VIEW} again`),
  );
  // Zoomed in, Use view searched again and found nothing.
  zoomIn.disabled = true;
  const state = days.appendChild(document.createElement('div'));
  state.className = 'context-list-card__state';
  state.textContent = 'No imagery';
  readout.dataset.days = '0';
  await until(t, () => assert.match(text(), /No imagery/));
  assert.match(text(), said`Move or zoom the map, then press ${USE_VIEW}`);
  assert.doesNotMatch(text(), said`${ZOOM_IN}`);
  const zoomStep = steps[useViewIndex + 1];
  assert.equal(zoomStep.targets().length, 1);
  assertSameNode(zoomStep.targets()[0], useView);
});

test('paging the day list keeps the day step open', async (t) => {
  const { days, addDay } = contextWithImagery(t);
  addDay();
  const pager = days.appendChild(document.createElement('button'));
  t.after(() => $('.gev-guide-close')?.click());
  const looked = walkLooks(t);
  startGuide(imageryWalk().slice(-1), { title: 'Recent Imagery' });
  await settle();
  pager.click();
  await looked();
  assert.match($('.gev-guide-text')?.textContent ?? '', /Pick a day/);
});

test('with the slots pinned, the day step points at the tile of a day not shown', (t) => {
  const { slotA, addDay } = contextWithImagery(t);
  // The shown day comes first: its chip would hide it.
  const shown = addDay();
  shown.card.classList.add('pinned');
  shown.chip.classList.add('active');
  addDay().chip.disabled = true;
  const { tile } = addDay();
  addDay();
  slotA.dataset.state = 'pinned';
  const day = imageryWalk().at(-1);
  // Outside A / B the tile shows it as A; Inspect hides the chips.
  assertSameNode(day.targets()[0], tile);
});

test('in A / B with both slots pinned, the day step skips the B day’s chips', (t) => {
  const { useView, slotA, addDay } = contextWithImagery(t);
  const readout = useView.parentNode;
  readout.dataset.mode = 'ab';
  const slotB = readout.appendChild(document.createElement('div'));
  slotB.id = 'ri-slot-b';
  slotB.dataset.state = 'pinned';
  slotA.dataset.state = 'pinned';
  // The B day first: its A chip would move it to A and end the comparison.
  const dayB = addDay();
  dayB.card.classList.add('pinned');
  const dayA = addDay();
  dayA.card.classList.add('pinned');
  dayA.chip.classList.add('active');
  const { chip } = addDay();
  assertSameNode(imageryWalk().at(-1).targets()[0], chip);
});

test('with only the shown day to pick, the day step points at the pager, or is done', (t) => {
  const { days, slotA, addDay } = contextWithImagery(t);
  slotA.dataset.state = 'pinned';
  const shown = addDay();
  shown.card.classList.add('pinned');
  shown.chip.classList.add('active');
  addDay().chip.disabled = true;
  const pager = days.appendChild(document.createElement('nav'));
  pager.className = 'context-list-card__pager context-list-card__pager--paged';
  const day = imageryWalk().at(-1);
  assertSameNode(day.targets()[0], pager);
  assert.equal(day.done(), false);
  // One page: nothing else to pick, and the shown day is on the map.
  pager.classList.remove('context-list-card__pager--paged');
  assert.equal(day.done(), true);
});

test('a search that finds no day says why on Use view, and on the day step once its days go', async (t) => {
  const { useView, days, addDay } = contextWithImagery(t);
  const readout = useView.parentNode;
  const steps = imageryWalk();
  const useViewIndex = steps.findIndex((step) =>
    said`${USE_VIEW}`.test(step.text()),
  );
  t.after(() => $('.gev-guide-close')?.click());
  startGuide(steps.slice(useViewIndex), { title: 'Recent Imagery' });
  const text = () => $('.gev-guide-text')?.textContent ?? '';
  await settle();
  assert.doesNotMatch(text(), /No imagery/);
  assert.match(text(), said`Press ${USE_VIEW} to look for images`);
  const status = $('.gev-guide-status');
  const announced = status.textContent;
  // The list's own words for an empty search.
  const state = days.appendChild(document.createElement('div'));
  state.className = 'context-list-card__state';
  state.textContent = 'No imagery';
  readout.dataset.days = '0';
  await until(t, () => assert.match(text(), /No imagery/));
  // The same view would search the same way: move first.
  assert.match(text(), said`Move or zoom the map, then press ${USE_VIEW}`);
  // The callout follows the search; the status line keeps the step's words.
  assert.equal(status.textContent, announced);
  state.remove();
  const { card } = addDay();
  readout.dataset.days = '1';
  await until(t, () => assert.match(text(), /Pick a day/));
  // Every day found empty: the cards go and the list says so.
  card.remove();
  state.textContent = 'Every day is empty here';
  days.appendChild(state);
  readout.dataset.days = '0';
  await until(t, () => assert.match(text(), /Every day is empty here/));
  assert.match(text(), said`Move or zoom the map, then press ${USE_VIEW}`);
  assertSameNode(steps.at(-1).targets()[0], useView);
});
