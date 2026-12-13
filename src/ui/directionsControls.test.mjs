// TOOLS ▸ Directions is a pressed switch like Draw; its settings are a card
// at the top of Context ▸ Inspect while it is on. Both answer through the
// display store.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useDisplayStore } from './stores/display.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import { directionsCardView } from './directionsCard.js';
import DirectionsControls from './views/panels/DirectionsControls.vue';
import DirectionsCard from './views/panels/DirectionsCard.vue';

const A = { lat: 37.7955, lon: -122.3937 };
const B = { lat: 37.8077, lon: -122.475 };
const route = {
  distanceM: 9400,
  durationS: 1260,
  steps: [
    { index: 0, instruction: 'Head north', distanceM: 300, durationS: 40 },
    {
      index: 1,
      instruction: 'Turn left onto Bay Street',
      distanceM: 9100,
      durationS: 1220,
    },
    {
      index: 2,
      instruction: 'Arrive at your destination',
      distanceM: 0,
      durationS: 0,
    },
  ],
};
const state = (patch) => ({
  enabled: true,
  mode: 'car',
  armed: null,
  a: null,
  b: null,
  status: 'idle',
  error: null,
  route: null,
  lastUpdate: null,
  selectedStep: null,
  flightStep: null,
  ...patch,
});

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useDisplayStore(pinia);
  const app = createApp({
    render: () => [h(DirectionsControls), h(DirectionsCard)],
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const calls = [];
  store.connect(
    new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args) =>
            calls.push([name, ...args]),
      },
    ),
  );
  return { store, calls };
}
const $ = (selector) => document.querySelector(selector);
const text = (selector) => $(selector)?.textContent.replace(/\s+/g, ' ').trim();

test('the TOOLS row is a pressed switch; turning it on opens Inspect', async (t) => {
  const { store, calls } = mount(t);
  assert.equal($('#directions-toggle'), null, 'no tool, no switch');
  store.publishDirections(null);
  await nextTick();
  const toggle = $('#directions-toggle');
  assert.ok(toggle, 'off: the switch is drawn');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(text('#directions-toggle'), 'directions Directions');
  assert.equal(
    toggle.dataset.toolLayer,
    'directions',
    'voice finds the layer here',
  );
  assert.equal(toggle.dataset.layerName, 'Directions');
  const shown = [];
  const onShow = (event) => shown.push(event.detail);
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, onShow);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, onShow),
  );
  toggle.click();
  assert.deepEqual(calls, [['toggleDirections']]);
  assert.deepEqual(shown, [{ inspect: true, reveal: true }]);
  store.publishDirections(directionsCardView(state({ armed: 'a' })));
  await nextTick();
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(toggle.classList.contains('active'));
  toggle.click();
  assert.equal(calls.length, 2, 'turning it off asks again');
  assert.equal(shown.length, 1, 'turning it off leaves Context alone');
});

test('the card shows only while Directions is on', async (t) => {
  const { store } = mount(t);
  assert.equal($('[data-directions-card]'), null);
  store.publishDirections(directionsCardView(state({ armed: 'a' })));
  await nextTick();
  assert.ok($('[data-directions-card]'));
  assert.equal(
    text('[data-directions-card] .view-context__label'),
    'Directions',
  );
  store.publishDirections(directionsCardView(state({ enabled: false })));
  await nextTick();
  assert.equal($('[data-directions-card]'), null);
});

test('before A: the modes, the waiting start, SET B and the hint', async (t) => {
  const { store, calls } = mount(t);
  store.publishDirections(directionsCardView(state({ armed: 'a' })));
  await nextTick();
  const modes = [...document.querySelectorAll('[data-directions-mode]')];
  assert.deepEqual(
    modes.map((button) => [
      button.dataset.directionsMode,
      button.getAttribute('aria-label'),
      button.getAttribute('aria-pressed') ??
        button.getAttribute('aria-checked'),
    ]),
    [
      ['car', 'Drive', 'true'],
      ['foot', 'Walk', 'false'],
      ['bike', 'Bike', 'false'],
    ],
  );
  assert.equal($('[data-directions-swap]').disabled, true);
  assert.equal(
    text('[data-directions-end="a"] .directions-card__name'),
    'Start',
  );
  assert.equal(text('[data-directions-end="a"] button'), 'CLICK THE GLOBE');
  assert.equal(
    $('[data-directions-end="a"] button').getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(
    text('[data-directions-end="b"] .directions-card__name'),
    'Destination',
  );
  assert.equal(text('[data-directions-end="b"] button'), 'SET B');
  assert.equal(
    text('.directions-card__hint'),
    'Click the globe to place the start · OSM routing',
  );
  assert.equal($('.directions-card__steps'), null);
  assert.equal($('[data-directions-fly]'), null, 'FLY waits for a route');
  modes[1].click();
  $('[data-directions-end="b"] button').click();
  assert.deepEqual(calls, [
    ['setDirectionsParams', { mode: 'foot' }],
    ['setDirectionsParams', { arm: 'b' }],
  ]);
});

test('with a route: coordinates, MOVE, the summary, numbered turns, FLY and CLEAR', async (t) => {
  const { store, calls } = mount(t);
  store.publishDirections(directionsCardView(state({ a: A, b: B, route })));
  await nextTick();
  assert.equal(
    text('[data-directions-end="a"] .directions-card__name'),
    '37.7955° N, 122.3937° W',
  );
  assert.equal(text('[data-directions-end="a"] button'), 'MOVE');
  assert.equal(text('[data-directions-end="b"] button'), 'MOVE');
  assert.equal(
    text('.directions-card__summary').replace(/ /g, ' '),
    '9.4 km · 21 min · Drive',
  );
  assert.equal($('.directions-card__hint'), null);
  const steps = [...document.querySelectorAll('.directions-card__steps li')];
  assert.deepEqual(
    steps.map((li) => li.textContent.replace(/\s+/g, ' ').trim()),
    ['Head north', 'Turn left onto Bay Street', 'Arrive at your destination'],
  );
  assert.equal($('.directions-card__steps').tagName, 'OL');
  steps[1].querySelector('button').click();
  $('[data-directions-swap]').click();
  $('[data-directions-fly]').click();
  $('[data-directions-clear]').click();
  assert.deepEqual(calls, [
    ['setDirectionsParams', { step: 1 }],
    ['setDirectionsParams', { swap: true }],
    ['setDirectionsParams', { fly: true }],
    ['setDirectionsParams', { clear: true }],
  ]);
});

test('a failed route is said in place of the hint', async (t) => {
  const { store } = mount(t);
  store.publishDirections(
    directionsCardView(
      state({
        a: A,
        b: B,
        status: 'error',
        error: 'Routing unavailable (HTTP 502)',
      }),
    ),
  );
  await nextTick();
  assert.equal(
    text('.directions-card__status'),
    'Routing unavailable (HTTP 502)',
  );
  assert.ok($('.directions-card__status').classList.contains('is-error'));
  assert.equal($('.directions-card__hint'), null);
});

test('placed coordinates read left to right inside a right-to-left page', async (t) => {
  const { store } = mount(t);
  store.publishDirections(directionsCardView(state({ a: A, armed: 'b' })));
  await nextTick();
  const placed = $('[data-directions-end="a"] .directions-card__name bdi');
  assert.ok(placed, 'the coordinates are isolated');
  assert.equal(placed.getAttribute('dir'), 'ltr');
  assert.equal(placed.textContent, '37.7955° N, 122.3937° W');
  assert.equal(
    $('[data-directions-end="b"] .directions-card__name bdi'),
    null,
    'a name that is not placed keeps the page direction',
  );
});

test('the picked turn is pressed for assistive technology too', async (t) => {
  const { store } = mount(t);
  store.publishDirections(
    directionsCardView(state({ a: A, b: B, route, selectedStep: 1 })),
  );
  await nextTick();
  const buttons = [...document.querySelectorAll('.directions-card__step')];
  assert.deepEqual(
    buttons.map((button) => button.getAttribute('aria-pressed')),
    ['false', 'true', 'false'],
  );
});

test('a long route scrolls inside its own box and follows the flight', async (t) => {
  const { store } = mount(t);
  const scrolled = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function () {
    scrolled.push(this);
  };
  t.after(() => {
    Element.prototype.scrollIntoView = original;
  });
  store.publishDirections(directionsCardView(state({ a: A, b: B, route })));
  await nextTick();
  await nextTick();
  assert.ok($('.directions-card__steps').classList.contains('ui-scroll'));
  scrolled.length = 0;
  store.publishDirections(
    directionsCardView(state({ a: A, b: B, route, flightStep: 2 })),
  );
  await nextTick();
  const third = document.querySelectorAll('.directions-card__step')[2];
  assert.equal(scrolled.length, 1, 'the current turn is brought into view');
  assert.ok(scrolled[0] === third);
  store.publishDirections(
    directionsCardView(
      state({ a: A, b: B, route, flightStep: 2, mode: 'car' }),
    ),
  );
  await nextTick();
  assert.equal(scrolled.length, 1, 'the same turn again scrolls nothing');
});

test('turning Directions on brings the card into view, once', async (t) => {
  const { store } = mount(t);
  const scrolled = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function () {
    scrolled.push(this);
  };
  t.after(() => {
    Element.prototype.scrollIntoView = original;
  });
  store.publishDirections(null);
  await nextTick();
  store.publishDirections(directionsCardView(state({ armed: 'a' })));
  await nextTick();
  await nextTick();
  const card = $('[data-directions-card]');
  assert.equal(scrolled.length, 1);
  assert.ok(scrolled[0] === card);
  store.publishDirections(directionsCardView(state({ a: A, armed: 'b' })));
  await nextTick();
  await nextTick();
  assert.equal(scrolled.length, 1, 'later changes leave the scroll alone');
});

test('Escape while an end waits for the globe cancels only that', async (t) => {
  const { store, calls } = mount(t);
  store.publishDirections(directionsCardView(state({ a: A, armed: 'b' })));
  await nextTick();
  const card = $('[data-directions-card]');
  assert.ok(card.hasAttribute('data-owns-escape'), 'Context leaves the key be');
  const outside = [];
  const onKey = (event) => outside.push(event.key);
  document.addEventListener('keydown', onKey);
  t.after(() => document.removeEventListener('keydown', onKey));
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  $('[data-directions-end="b"] button').dispatchEvent(event);
  assert.deepEqual(calls, [['setDirectionsParams', { arm: null }]]);
  assert.ok(event.defaultPrevented);
  assert.deepEqual(outside, [], 'the panel and the layer do not see it again');
  store.publishDirections(directionsCardView(state({ a: A })));
  await nextTick();
  assert.equal(
    card.hasAttribute('data-owns-escape'),
    false,
    'not armed: Escape is Context’s',
  );
});
