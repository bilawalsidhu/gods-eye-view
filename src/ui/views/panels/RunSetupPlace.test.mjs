// src/ui/views/panels/RunSetupPlace.test.mjs — Setup for a workflow placed
// by its own place fields (Directions): no Runs on, From and To typed or
// picked on the globe, the first pick waiting as Setup opens, and a run as
// soon as both are set unless another field was changed first.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import { PLACE_SUGGESTER } from '../../setupPlace.js';
import RunsPanel from './RunsPanel.vue';

const VIEW = {
  key: 'view',
  label: 'This view',
  scope: { kind: 'scene', bounds: { west: 4, south: 51, east: 5, north: 52 }, name: 'This view' },
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await tick();
    await nextTick();
  }
};

function mount(t, { runWhenSet = true, suggestions = {}, find = false } = {}) {
  const registry = createWorkflowRegistry();
  const started = [];
  registry.register({
    workflowId: 'route_here',
    title: 'Route here',
    group: 'monitor',
    appliesTo: { scopes: ['global'] },
    runWhenSet,
    controls: [
      ...(find
        ? [
            {
              param: 'find',
              kind: 'segmented',
              label: 'Show',
              options: [
                { value: 'route', label: 'Route' },
                { value: 'area', label: 'Area within' },
              ],
              default: 'route',
            },
          ]
        : []),
      { param: 'from', kind: 'place', label: 'From', pickOnOpen: true },
      { param: 'to', kind: 'place', label: 'To', ...(find ? { when: { param: 'find', value: 'route' } } : {}) },
      {
        param: 'mode',
        kind: 'select',
        label: 'Travel',
        options: [
          { value: 'car', label: 'Drive' },
          { value: 'foot', label: 'Walk' },
        ],
        default: 'car',
      },
    ],
    live: {
      start: async ({ params, run }) => {
        started.push({ params, scope: run.resolvedInput.scope });
        return { summary: 'routed' };
      },
      stop: () => {},
      panel: { render: () => null },
    },
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  const display = useDisplayStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  // The globe pick as the app answers it: each pick waits for `click`.
  const picks = [];
  let cancels = 0;
  display.connect({
    pickGroundPoint: () =>
      new Promise((resolve) => {
        picks.push(resolve);
      }),
    cancelGroundPick: () => {
      cancels += 1;
      picks.splice(0).forEach((resolve) => resolve(null));
    },
  });
  const asked = [];
  const suggester = {
    enabled: true,
    suggest: async (text) => {
      asked.push(text);
      return suggestions[text] ?? [];
    },
  };
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) })
    .use(pinia)
    .provide(PLACE_SUGGESTER, suggester);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return {
    store,
    started,
    asked,
    picks,
    cancels: () => cancels,
    // The waiting pick lands on the globe.
    click: async (lat, lon) => {
      picks.shift()(lat == null ? null : { lat, lon });
      await settle();
    },
  };
}

const $ = (selector) => document.querySelector(selector);
const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';
const submit = () => $('.run-setup__form').dispatchEvent(new Event('submit', { cancelable: true }));
const field = (param) => $(`[data-param="${param}"] input[type="text"]`);
const type = async (param, value) => {
  const input = field(param);
  input.value = value;
  input.dispatchEvent(new Event('input'));
  // Suggestions are asked for a quarter second after the last key.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await settle();
};

test('a Setup placed by its fields has no Runs on, and its first pick waits as it opens', async (t) => {
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  assert.equal($('[data-param="scope"]'), null);
  assert.equal($('[data-param="buffer_km"]'), null);
  assert.equal($('.run-setup__hint'), null);
  assert.equal(f.picks.length, 1, 'From is picked on the globe at once');
  assert.match(text($('[data-place-picking]')), /Click the globe to place From/);
  assert.equal($('[data-param="from"] [data-place-pick]').getAttribute('aria-pressed'), 'true');
  assert.equal($('.run-setup__run').disabled, true);
  // Its box looks like Setup's other fields, not the browser's white one.
  for (const param of ['from', 'to'])
    assert.ok(field(param).classList.contains('gev-field'), param);
});

test('two clicks on the globe set From and To and run at once', async (t) => {
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  await f.click(39.5296, -119.8138);
  assert.equal(field('from').value, '39.5296° N, 119.8138° W');
  assert.equal(f.picks.length, 1, 'To is picked next');
  await f.click(38.9399, -119.9772);
  await settle();
  assert.equal(f.started.length, 1);
  const [{ params, scope }] = f.started;
  assert.deepEqual(params.from, { label: '39.5296° N, 119.8138° W', lat: 39.5296, lon: -119.8138 });
  assert.equal(params.to.lat, 38.9399);
  assert.equal(params.mode, 'car');
  assert.deepEqual(scope, {
    kind: 'global',
    name: '39.5296° N, 119.8138° W → 38.9399° N, 119.9772° W',
    positions: [
      { lat: 39.5296, lon: -119.8138 },
      { lat: 38.9399, lon: -119.9772 },
    ],
  });
  assert.equal(f.store.setupWorkflowId, null, 'the run takes Setup’s place');
});

test('a Travel changed before both are set waits for Run', async (t) => {
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  f.store.settingsOf(f.store.workflows.find((w) => w.workflowId === 'route_here')).mode = 'foot';
  await settle();
  await f.click(1, 2);
  await f.click(3, 4);
  assert.equal(f.started.length, 0);
  assert.equal($('.run-setup__run').disabled, false);
  submit();
  await settle();
  assert.equal(f.started.length, 1);
  assert.equal(f.started[0].params.mode, 'foot');
});

test('without runWhenSet, both picks wait for Run', async (t) => {
  const f = mount(t, { runWhenSet: false });
  f.store.openSetup('route_here');
  await settle();
  await f.click(1, 2);
  await f.click(3, 4);
  assert.equal(f.started.length, 0);
});

test('a typed place takes a suggestion; one chosen as the last place runs at once', async (t) => {
  const f = mount(t, {
    suggestions: {
      Reno: [{ name: 'Reno', detail: 'Nevada, United States', latitude: 39.53, longitude: -119.81 }],
    },
  });
  f.store.openSetup('route_here');
  await settle();
  await f.click(38.94, -119.98);
  // To's pick waits; typing in To ends it.
  await type('to', 'Reno');
  assert.equal(f.picks.length, 0, 'typing ends the waiting pick');
  const option = $('[data-param="to"] [data-place-suggestion]');
  assert.match(text(option), /Reno/);
  option.dispatchEvent(new Event('mousedown', { cancelable: true }));
  option.click();
  await settle();
  assert.equal(f.started.length, 1);
  assert.deepEqual(f.started[0].params.to, { label: 'Reno', lat: 39.53, lon: -119.81 });
});

test('typed text with no point is looked up on Run; nothing found says so and runs nothing', async (t) => {
  const f = mount(t, {
    runWhenSet: false,
    suggestions: { Tahoe: [{ name: 'South Lake Tahoe', latitude: 38.94, longitude: -119.98 }] },
  });
  f.store.openSetup('route_here');
  await settle();
  await type('from', 'Atlantis');
  await type('to', 'Tahoe');
  submit();
  await settle();
  assert.equal(f.started.length, 0);
  assert.match(text($('.workflow-message')), /No place found for “Atlantis”/);
  await type('from', 'Tahoe');
  submit();
  await settle();
  assert.equal(f.started.length, 1);
  assert.equal(f.started[0].params.from.label, 'South Lake Tahoe');
});

test('Run pressed twice looks a place up once, and text typed meanwhile stays', async (t) => {
  let answer;
  const waiting = new Promise((resolve) => (answer = resolve));
  const f = mount(t, { runWhenSet: false, suggestions: { Tahoe: waiting } });
  f.store.openSetup('route_here');
  await settle();
  await f.click(1, 2);
  await type('to', 'Tahoe');
  f.asked.length = 0;
  submit();
  submit();
  await settle();
  assert.deepEqual(f.asked, ['Tahoe']);
  const input = field('to');
  input.value = 'Reno';
  input.dispatchEvent(new Event('input'));
  answer([{ name: 'South Lake Tahoe', latitude: 38.94, longitude: -119.98 }]);
  await settle();
  assert.equal(field('to').value, 'Reno');
  assert.equal(f.started.length, 0);
});

test('Run with a place left empty asks for it', async (t) => {
  const f = mount(t, { runWhenSet: false });
  f.store.openSetup('route_here');
  await settle();
  await f.click(1, 2);
  $('[data-param="to"] [data-place-pick]').click();
  await settle();
  // The pick button again ends its pick.
  assert.equal(f.cancels() > 0, true);
  assert.equal($('.run-setup__run').disabled, false);
  submit();
  await settle();
  assert.equal(f.started.length, 0);
  assert.match(text($('.workflow-message')), /Set To first/);
});

test('closing Setup ends a waiting pick', async (t) => {
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  assert.equal(f.picks.length, 1);
  $('[data-setup-action="close"]').click();
  await settle();
  assert.equal(f.picks.length, 0);
  assert.equal(f.cancels() > 0, true);
});

test('an Edit of a run with both places set starts no pick', async (t) => {
  const f = mount(t, { runWhenSet: false });
  f.store.openSetup('route_here', {
    params: { from: { label: 'A', lat: 1, lon: 2 }, to: { label: 'B', lat: 3, lon: 4 }, mode: 'car' },
  });
  await settle();
  assert.equal(f.picks.length, 0);
  assert.equal(field('from').value, 'A');
});

test('opened again after a route, Setup starts empty and waits for From, so one new pick does not run with the old To', async (t) => {
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  await f.click(1, 2);
  await f.click(3, 4);
  assert.equal(f.started.length, 1);
  f.store.openSetup('route_here');
  await settle();
  assert.equal(field('from').value, '');
  assert.equal(field('to').value, '');
  assert.equal(f.picks.length, 1, 'From waits for its pick');
  await f.click(5, 6);
  assert.equal(f.started.length, 1, 'To waits for its own');
  assert.equal(f.picks.length, 1);
});

test('on a touch screen the waiting pick asks to pick the place, not to click', async (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  globalThis.matchMedia = (query) => ({ matches: /pointer:\s*coarse/.test(query), media: query });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'matchMedia', had);
    else delete globalThis.matchMedia;
  });
  const f = mount(t);
  f.store.openSetup('route_here');
  await settle();
  const hint = text($('[data-place-picking]'));
  assert.equal(/Pick From on the globe/.test(hint), true, hint);
  assert.equal(/click/i.test(hint), false, hint);
});

test('a choice that hides To ends its pick, and Run needs From alone', async (t) => {
  const f = mount(t, { find: true });
  f.store.openSetup('route_here');
  await settle();
  await f.click(1, 2);
  assert.equal(f.picks.length, 1, 'To waits for its pick');
  f.store.settingsOf(f.store.workflows[0]).to = { label: 'B', lat: 3, lon: 4 };
  const area = [...document.querySelectorAll('[data-param="find"] button')].find((button) => /Area within/.test(button.textContent));
  area.click();
  await settle();
  assert.equal(f.picks.length, 0);
  assert.equal(field('to'), null);
  assert.equal(f.started.length, 0);
  submit();
  await settle();
  assert.equal(f.started.length, 1);
  const [{ params, scope }] = f.started;
  assert.equal(params.find, 'area');
  // The To set before it hid is not the run's.
  assert.equal(params.to ?? null, null);
  assert.equal(scope.positions.length, 1);
  assert.doesNotMatch(scope.name, /→/);
});
