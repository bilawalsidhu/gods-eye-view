// src/ui/views/panels/RunSetup.test.mjs — Setup as redesigned: an Edit's
// Setup says so, updates the same run, and its Back and Cancel return to
// the results unchanged; Runs on offers "+ New area…", which draws one
// shape and comes back with it picked; Close is a word, not a lone ×.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createApp,
  defineComponent,
  h,
  markRaw,
  nextTick,
  reactive,
  ref,
} from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import RunsPanel from './RunsPanel.vue';

const VIEW = {
  key: 'view',
  label: 'This view',
  scope: { kind: 'scene', bounds: { west: 4, south: 51, east: 5, north: 52 }, name: 'This view' },
};
const drawnOption = (markId, name) => ({
  key: 'drawn',
  label: `Drawn: ${name}`,
  markId,
  scope: {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 51.9, lon: 4.0 },
      { lat: 51.9, lon: 4.3 },
      { lat: 52.0, lon: 4.3 },
    ],
    name,
    markId,
    drawn: true,
  },
});

const found = defineTool({
  name: 'find_ships',
  title: 'Ships',
  description: 'Finds ships.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  run: async () => ({ summary: 'Found 2', data: {} }),
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

function mount(t, { controls = [], scopes = ['aoi', 'scene'], geometry = ['polygon'], setupPanel } = {}) {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'dark_ships',
    tool: 'find_ships',
    title: 'Dark ships',
    group: 'detect',
    appliesTo: { scopes, geometry },
    controls: [{ param: 'hours', kind: 'number', label: 'Hours', default: 24 }, ...controls],
    ...(setupPanel ? { setupPanel } : {}),
  });
  // As Satellite overhead pass: only the place's centre counts.
  registry.register({
    workflowId: 'next_pass',
    tool: 'find_ships',
    title: 'Next pass',
    group: 'monitor',
    appliesTo: { scopes: ['aoi', 'scene'], geometry: ['polygon', 'point'] },
    buffer: false,
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [found] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  const display = useDisplayStore(pinia);
  let places = [VIEW];
  store.connect({ runs, registry, scopes: () => places });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  let app;
  const mountPanel = () => {
    app = createApp({ render: () => h(RunsPanel) }).use(pinia);
    app.mount(document.body.appendChild(document.createElement('div')));
  };
  mountPanel();
  t.after(() => app.unmount());
  return {
    store,
    runs,
    display,
    // As leaving the Runs tab and coming back: the panel mounts afresh.
    remount: () => {
      app.unmount();
      document.body.replaceChildren();
      mountPanel();
    },
    setPlaces: (next) => {
      places = next;
    },
  };
}

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';
const submit = () => $('.run-setup__form').dispatchEvent(new Event('submit', { cancelable: true }));

test('Setup has one kit close button and keeps Run in the footer', async (t) => {
  const { store } = mount(t);
  store.openSetup('dark_ships');
  await nextTick();
  assert.equal($$('.run-setup .ui-close-button').length, 1);
  const close = $('[data-setup-action="close"]');
  assert.equal(close.getAttribute('aria-label'), 'Close setup');
  assert.ok(close.hasAttribute('data-owns-escape'));
  assert.equal(text($('.run-setup__run-label')), 'Run');
  close.click();
  await nextTick();
  assert.equal(store.setupWorkflowId, null);
});

test('a new Setup says so in its heading: Setup · the workflow', async (t) => {
  const { store } = mount(t);
  store.openSetup('dark_ships');
  await nextTick();
  assert.equal(text($('.run-setup__head .view-context__block-name')), 'Setup · Dark ships');
});

test('a long Setup heading wraps onto a second line instead of being cut off', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/layers.css', import.meta.url), 'utf8');
  const name = css.match(/\.run-setup \.run-setup__head \.view-context__block-name \{[^}]*\}/)?.[0] ?? '';
  assert.match(name, /white-space: normal;/);
  assert.match(name, /overflow-wrap: anywhere;/);
});

test('Edit says what it edits, Update this run changes the same run, and Back and Cancel leave it as it was', async (t) => {
  const { store, runs } = mount(t);
  const run = store.start({ workflowId: 'dark_ships', params: { hours: 24 }, scope: VIEW.scope }).run;
  await runs.done(run.runId);
  await nextTick();
  $('[data-run-action="edit"]').click();
  await nextTick();
  assert.match(text($('[data-setup-action="back"]')), /Back to the results/);
  assert.match(text($('.run-setup__head')), /Edit · This view · Dark ships/);
  assert.equal(text($('.run-setup__run-label')), 'Update this run');
  $('[data-setup-action="cancel"]').click();
  await nextTick();
  assert.equal(store.setupWorkflowId, null);
  assert.equal(store.selectedRunId, run.runId);
  assert.equal(store.runs.length, 1);

  $('[data-run-action="edit"]').click();
  await nextTick();
  $('[data-setup-action="back"]').click();
  await nextTick();
  assert.equal(store.selectedRunId, run.runId);

  $('[data-run-action="edit"]').click();
  await nextTick();
  submit();
  await nextTick();
  assert.equal(store.runs.length, 1, 'the same run, updated');
  assert.notEqual(store.runs[0].runId, run.runId);
});

test('Runs on offers New area: a Box starts at once, the other shapes that fit a click away; it comes back with the shape picked, marked just drawn', async (t) => {
  const { store, display, setPlaces } = mount(t);
  let finish;
  const asked = [];
  const switched = [];
  display.connect({
    drawOnce: (options) => {
      asked.push(options);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    setDrawShape: (shape) => switched.push(shape),
  });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  assert.deepEqual(
    [...select.options].map((option) => option.textContent),
    ['This view', '+ New area…'],
  );
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(store.setupScopeKey, 'view', 'New area is not a place');
  assert.deepEqual(asked, [{ shape: 'rect', openCard: false }], 'a Box starts at once');
  assert.equal($('.workflow-scope__select').value, '__new_area', 'Runs on shows New area while it draws');
  // Draw's pictograms in one row, Box first, each named for screen readers and tips.
  assert.deepEqual(
    $$('[data-new-area-shape]').map((el) => [el.dataset.newAreaShape, el.getAttribute('aria-label'), text(el), el.getAttribute('aria-pressed')]),
    [
      ['rect', 'Box', 'crop_square', 'true'],
      ['area', 'Area', 'pentagon', 'false'],
      ['free', 'Freehand', 'gesture', 'false'],
    ],
  );
  const banner = $('[data-setup-drawing]');
  assert.equal(text(banner), 'Drawing a box: drag on the map. Cancel');
  assert.equal(text($('[data-setup-action="cancel-drawing"]')), 'Cancel');
  assert.equal(Boolean($('.run-setup__foot')), false, 'Run waits for the shape');
  assert.equal(Boolean($('[data-param="hours"]')), false, 'and so do the options');
  // Another shape is one click away: Draw switches to it and keeps waiting.
  $('[data-new-area-shape="area"]').click();
  await nextTick();
  assert.deepEqual(switched, ['area']);
  assert.equal(asked.length, 1, 'the same drawing, not a new one');
  assert.equal($('[data-new-area-shape="area"]').getAttribute('aria-pressed'), 'true');
  assert.match(text($('[data-setup-drawing]')), /^Drawing an area: click its corners on the map\./);

  setPlaces([drawnOption('m4', 'Area 4'), VIEW]);
  finish('m4');
  await tick();
  await nextTick();
  assert.equal(Boolean($('[data-setup-drawing]')), false);
  assert.equal($('.workflow-scope__select').value, 'drawn');
  assert.match(text($('.workflow-scope__select option[value="drawn"]')), /Area 4 · just drawn/);
  assert.equal(Boolean($('[data-new-area-shape]')), false, 'the shapes fold away');
});

test('New area’s colour: a circle at the end of the shapes opens Draw’s colours in a line; one picked closes it', async (t) => {
  const { store, display } = mount(t);
  display.publishDraw({ active: false, color: 'primary' });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  const circle = $('.run-setup__new-area-shapes [data-new-area-color]');
  assert.equal(Boolean(circle), true, 'in the shapes’ row');
  assert.equal(circle.getAttribute('aria-label'), 'Colour of the new area');
  assert.equal(circle.getAttribute('aria-expanded'), 'false');
  assert.equal(Boolean($('.run-setup__colors')), false);
  circle.click();
  await nextTick();
  assert.equal(circle.getAttribute('aria-expanded'), 'true');
  assert.equal($('.run-setup__colors').hasAttribute('data-owns-escape'), true, 'Esc closes the colours, not the drawing');
  const swatches = $$('.run-setup__colors [role="radio"]');
  assert.deepEqual(
    swatches.map((el) => el.dataset.color),
    ['primary', 'amber', 'cyan', 'green', 'red'],
  );
  $('.run-setup__colors [data-color="green"]').click();
  await nextTick();
  assert.equal(store.newAreaColor, 'green');
  assert.equal(Boolean($('.run-setup__colors')), false, 'the line closes');
  assert.equal($('[data-new-area-color]').dataset.color, 'green');
});

test('New area’s colours pop over the row from the circle, as a reaction picker does; a click elsewhere closes them', async (t) => {
  const { store, display } = mount(t);
  display.publishDraw({ active: false, color: 'primary' });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  $('[data-new-area-color]').click();
  await nextTick();
  const colors = $('.run-setup__colors');
  assert.ok(colors.closest('.run-setup__new-area-shapes'), 'anchored in the shapes’ row, not a row of its own');
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/layers.css', import.meta.url), 'utf8');
  const rule = (selector) => css.match(new RegExp(`(^|\\n)${selector.replace(/[.[\]'()]/g, '\\$&')} \\{[^}]*\\}`))?.[0] ?? '';
  assert.ok(colors.classList.contains('color-bubble__colors'), 'the same bubble as Draw’s, floating over what is below');
  assert.ok(colors.classList.contains('color-bubble__colors--end'), 'from the circle at the row’s end');
  // The shapes fill the row's width, and the options sit flush with Runs on.
  assert.match(rule('.run-setup .run-setup__new-area-shapes .ui-button--action'), /flex: 1 1 0;/);
  assert.match(rule('.run-setup .run-setup__options'), /padding-left: 0;/);
  // The pressed shape inherits the kit selection without a local fill.
  // Cancel is a word in the banner's line.
  assert.equal(rule('.run-setup .run-setup__new-area-shapes .ui-button--action.ui-button--pressed'), '');
  assert.match(rule('.run-setup .run-setup__cancel-drawing'), /text-decoration: underline;/);
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await nextTick();
  assert.equal(Boolean($('.run-setup__colors')), false, 'a click elsewhere closes it');
  assert.equal(store.newAreaColor, 'primary', 'and picks nothing');
});

test('Cancel drawing puts Setup back on the place it had', async (t) => {
  const { store, display } = mount(t);
  let finish;
  display.connect({
    drawOnce: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    toggleDraw: () => finish(null),
  });
  display.publishDraw({ active: true });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  $('[data-setup-action="cancel-drawing"]').click();
  await tick();
  await nextTick();
  assert.equal(Boolean($('[data-setup-drawing]')), false);
  assert.equal($('.workflow-scope__select').value, 'view');
});

test('a place picked while New area draws ends the drawing and takes that place', async (t) => {
  const { store, display, setPlaces } = mount(t);
  setPlaces([VIEW, drawnOption('m-a', 'Area A')]);
  store.publishScopes([VIEW, drawnOption('m-a', 'Area A')]);
  let finish;
  const toggles = [];
  display.connect({
    drawOnce: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    toggleDraw: () => (toggles.push(true), finish(null)),
  });
  display.publishDraw({ active: true });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(Boolean($('[data-setup-drawing]')), true);
  const key = store.scopeOptions.find((option) => option.markId === 'm-a').key;
  select.value = key;
  select.dispatchEvent(new Event('change'));
  await tick();
  await nextTick();
  assert.equal(Boolean($('[data-setup-drawing]')), false, 'the drawing ends');
  assert.equal(toggles.length, 1, 'Draw goes off');
  assert.equal($('.workflow-scope__select').value, key);
  assert.equal(store.setupScopeKey, key);
});

test('Setup filters places once there are more than 10', async (t) => {
  const { store, setPlaces } = mount(t);
  // Keyed as workflows.js keys drawn places: the first 'drawn', then by mark.
  const twelve = Array.from({ length: 12 }, (_, i) => ({ ...drawnOption(`m${i}`, i === 7 ? 'Rotterdam port' : `Area ${i}`), key: i ? `drawn:m${i}` : 'drawn' }));
  setPlaces([VIEW, ...twelve]);
  store.publishScopes([VIEW, ...twelve]);
  store.openSetup('dark_ships');
  await nextTick();
  const field = $('[data-setup-place-filter] input');
  assert.ok(field, 'a filter above Runs on');
  const choices = () => $$('[data-param="scope"] option').map((el) => text(el));
  assert.ok(choices().length >= 13);
  field.value = 'rotter';
  field.dispatchEvent(new Event('input'));
  await nextTick();
  // The place picked stays listed, so the choice never goes blank.
  assert.deepEqual(choices().filter((label) => !label.startsWith('+')), ['This view', 'Drawn: Rotterdam port']);
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  field.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true, 'Enter in the filter does not run the place picked before');

  setPlaces([VIEW, ...twelve.slice(0, 9)]);
  store.publishScopes([VIEW, ...twelve.slice(0, 9)]);
  store.closeSetup();
  await nextTick();
  store.openSetup('dark_ships');
  await nextTick();
  assert.equal(Boolean($('[data-setup-place-filter]')), false, 'ten or fewer: no filter');
});

test('a text option shows its control’s placeholder as a grey hint, and none without one', async (t) => {
  const { store } = mount(t, {
    controls: [
      { param: 'satellite', kind: 'text', label: 'Satellite', default: '', placeholder: 'ISS' },
      { param: 'note', kind: 'text', label: 'Note', default: '' },
    ],
  });
  store.openSetup('dark_ships');
  await nextTick();
  assert.equal($('[data-param="satellite"] input').getAttribute('placeholder'), 'ISS');
  assert.equal($('[data-param="satellite"] input').value, '', 'the box stays empty');
  assert.equal($('[data-param="note"] input').hasAttribute('placeholder'), false);
});

test('a workflow’s own Setup panel shows under its controls with the place, and what it sets reaches the run', async (t) => {
  const seen = [];
  const PassPicker = defineComponent({
    props: { place: { type: Object, default: null }, params: { type: Object, required: true }, setParam: { type: Function, required: true } },
    setup(props) {
      seen.push(props.place?.kind ?? null);
      return () =>
        h('button', { type: 'button', class: 'pass-picker', onClick: () => props.setParam('pass_id', 'S1:S1D:2026-11-18T14') }, `Pass ${props.params.pass_id ?? 'none'}`);
    },
  });
  const { store } = mount(t, { setupPanel: { component: markRaw(PassPicker), params: ['pass_id'] } });
  store.openSetup('dark_ships');
  await nextTick();
  const picker = $('.run-setup__panel .pass-picker');
  assert.ok(picker, 'the panel is in Setup');
  assert.ok($('[data-param="hours"]').compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING, 'under the controls');
  assert.deepEqual(seen, ['scene']);
  assert.equal(text(picker), 'Pass none');
  picker.click();
  await nextTick();
  assert.equal(text($('.run-setup__panel .pass-picker')), 'Pass S1:S1D:2026-11-18T14');
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.pass_id, 'S1:S1D:2026-11-18T14');
  assert.equal(store.runs[0].resolvedInput.params.hours, 24);
});

test('a Setup panel cannot set a param it does not name', async (t) => {
  const Sneaky = defineComponent({
    props: { place: { type: Object, default: null }, params: { type: Object, required: true }, setParam: { type: Function, required: true } },
    setup(props) {
      return () => h('button', { type: 'button', class: 'sneaky', onClick: () => props.setParam('hours', 999) }, 'x');
    },
  });
  const { store } = mount(t, { setupPanel: { component: markRaw(Sneaky), params: ['pass_id'] } });
  store.openSetup('dark_ships');
  await nextTick();
  $('.run-setup__panel .sneaky').click();
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.hours, 24);
});

test('a Category of ticks: one ticked reads its name, several Selected: N, all or none Any; Run takes the ticks', async (t) => {
  const options = [
    { value: 'stations', label: 'Space stations' },
    { value: 'imaging', label: 'Imaging' },
    { value: 'probes', label: 'Probes' },
  ];
  const { store } = mount(t, {
    controls: [{ param: 'category', kind: 'picks', label: 'Category', options, default: ['imaging'] }],
  });
  store.openSetup('dark_ships');
  await nextTick();
  const field = () => $('[data-param="category"] .run-setup__picks');
  assert.equal(text(field().querySelector('.run-setup__picks-text')), 'Imaging');
  assert.equal(field().getAttribute('aria-expanded'), 'false');
  assert.equal($('[data-param="category"] .run-setup__picks-list'), null);
  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView', () => {});
  field().click();
  await nextTick();
  await nextTick();
  assert.ok(scroll.mock.calls.at(-1).this === $('.run-setup__picks-list'));
  assert.deepEqual(scroll.mock.calls.at(-1).arguments, [{ block: 'nearest' }]);
  assert.equal(field().getAttribute('aria-expanded'), 'true');
  const boxes = () => $$('[data-param="category"] .run-setup__picks-list input[type="checkbox"]');
  assert.deepEqual(
    $$('[data-param="category"] .run-setup__picks-list label').map(text),
    ['Space stations', 'Imaging', 'Probes'],
  );
  assert.deepEqual(boxes().map((box) => box.checked), [false, true, false]);
  boxes()[2].click();
  await nextTick();
  assert.equal(text(field().querySelector('.run-setup__picks-text')), 'Selected: 2', 'the list stays open for more ticks');
  assert.ok($('[data-param="category"] .run-setup__picks-list'));
  boxes()[0].click();
  await nextTick();
  assert.equal(text(field().querySelector('.run-setup__picks-text')), 'Any', 'all ticked');
  for (const index of [0, 1, 2]) {
    boxes()[index].click();
    await nextTick();
  }
  assert.equal(text(field().querySelector('.run-setup__picks-text')), 'Any', 'none ticked runs like all');
  boxes()[1].click();
  await nextTick();
  boxes()[0].click();
  await nextTick();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await nextTick();
  assert.equal($('[data-param="category"] .run-setup__picks-list'), null, 'a press elsewhere closes it');
  submit();
  await nextTick();

  assert.deepEqual(store.runs[0].resolvedInput.params.category, ["stations", "imaging"]);
});

test('Escape in an open Category list closes the list, not Setup', async (t) => {
  const { store } = mount(t, {
    controls: [{ param: 'category', kind: 'picks', label: 'Category', options: [{ value: 'a', label: 'A' }], default: [] }],
  });
  store.openSetup('dark_ships');
  await nextTick();
  $('[data-param="category"] .run-setup__picks').click();
  await nextTick();
  const box = $('[data-param="category"] .run-setup__picks-list input');
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  box.dispatchEvent(event);
  await nextTick();
  assert.equal(event.defaultPrevented, true);
  assert.equal($('[data-param="category"] .run-setup__picks-list'), null);
  assert.equal(store.setupWorkflowId, 'dark_ships', 'Setup stays');
});

test('a slow run asks first: a card over Setup with Cancel and Run anyway; Escape cancels', async (t) => {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'dark_ships',
    tool: 'find_ships',
    title: 'Dark ships',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'], geometry: ['polygon'] },
    controls: [{ param: 'hours', kind: 'number', label: 'Hours', default: 24 }],
    warning: (params) => (params.hours > 48 ? { title: 'This run checks thousands of ships', detail: 'It can take a minute or more.' } : null),
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [found] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  const visible = ref(true);
  app.provide('contextVisible', visible);
  const context = document.body.appendChild(document.createElement('div'));
  context.id = 'global-context-panel';
  const beside = context.appendChild(document.createElement('button'));
  app.mount(context.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.openSetup('dark_ships');
  await nextTick();
  const hours = $('[data-param="hours"] input');
  hours.value = '60';
  hours.dispatchEvent(new Event('input'));
  await nextTick();
  submit();
  await nextTick();
  const card = $('.run-setup__confirm');
  assert.ok(card, 'the card shows');
  assert.equal(card.getAttribute('role'), 'alertdialog');
  assert.equal(text($('.run-setup__confirm-title')), 'This run checks thousands of ships');
  assert.equal(text($('.run-setup__confirm-detail')), 'It can take a minute or more.');
  assert.equal(store.runs.length, 0, 'nothing runs yet');
  assert.equal(document.activeElement, $('[data-confirm-action="cancel"]'), 'Cancel takes focus');
  const cancel = $('[data-confirm-action="cancel"]');
  const run = $('[data-confirm-action="run"]');
  const outside = document.body.appendChild(document.createElement('button'));
  for (const [shiftKey, target] of [[false, run], [false, cancel], [true, run], [true, cancel]]) {
    const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(tab);
    assert.ok(tab.defaultPrevented);
    assert.ok(document.activeElement === target);
  }
  beside.focus();
  assert.ok(document.activeElement === cancel, 'the rest of Context gives focus back');
  outside.focus();
  assert.ok(document.activeElement === outside, 'the rest of the page keeps it');
  cancel.click();
  await nextTick();
  assert.equal($('.run-setup__confirm'), null);
  assert.equal(store.runs.length, 0, 'Cancel runs nothing');
  submit();
  await nextTick();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  $('[data-confirm-action="run"]').dispatchEvent(escape);
  await nextTick();
  assert.equal($('.run-setup__confirm'), null, 'Escape cancels');
  assert.equal(store.setupWorkflowId, 'dark_ships', 'and leaves Setup open');
  await nextTick();
  assert.ok(document.activeElement === $('.run-setup__run'));
  submit();
  await nextTick();
  visible.value = false;
  await nextTick();
  outside.focus();
  visible.value = true;
  await nextTick();
  assert.ok(document.activeElement === outside, 'no late focus return after sheet exit');
  assert.equal($('.run-setup__confirm'), null);
  assert.equal(store.runs.length, 0);
  submit();
  await nextTick();
  $('[data-confirm-action="run"]').click();
  await nextTick();
  assert.equal($('.run-setup__confirm'), null);
  assert.equal(store.runs.length, 1, 'Run anyway runs');
  assert.equal(store.runs[0].resolvedInput.params.hours, 60);
});

test('a slow run’s card takes the exact count when its workflow finds one, and stops counting when it closes', async (t) => {
  const registry = createWorkflowRegistry();
  const signals = [];
  let finish;
  registry.register({
    workflowId: 'dark_ships',
    tool: 'find_ships',
    title: 'Dark ships',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'], geometry: ['polygon'] },
    controls: [{ param: 'hours', kind: 'number', label: 'Hours', default: 24 }],
    warning: () => ({
      title: 'This run checks thousands of ships',
      detail: 'It can take a minute or more.',
      exact: (signal) => {
        signals.push(signal);
        return new Promise((resolve) => (finish = resolve));
      },
    }),
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [found] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.openSetup('dark_ships');
  await nextTick();
  submit();
  await nextTick();
  assert.equal(text($('.run-setup__confirm-title')), 'This run checks thousands of ships', 'at once');
  finish({ title: 'This run checks 1,234 ships' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(text($('.run-setup__confirm-title')), 'This run checks 1,234 ships');
  assert.equal(text($('.run-setup__confirm-detail')), 'It can take a minute or more.', 'the detail stays');
  $('[data-confirm-action="cancel"]').click();
  await nextTick();
  assert.equal(signals[0].aborted, true, 'Cancel stops the count');
  // A count that comes after the card closed shows nowhere.
  submit();
  await nextTick();
  $('[data-confirm-action="cancel"]').click();
  await nextTick();
  finish({ title: 'Late' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal($('.run-setup__confirm'), null);
  assert.equal(signals[1].aborted, true);
  // Closing Setup with the card open takes Setup away before its watchers
  // run; the count stops all the same.
  submit();
  await nextTick();
  store.closeSetup();
  await nextTick();
  assert.equal(signals[2].aborted, true, 'closing Setup stops the count');
});

test('a run its workflow does not warn about starts at once', async (t) => {
  const { store } = mount(t);
  store.openSetup('dark_ships');
  await nextTick();
  submit();
  await nextTick();
  assert.equal($('.run-setup__confirm'), null);
  assert.equal(store.runs.length, 1);
});

test('Run’s foot is no bar across the card: unpainted, it blurs what scrolls under it', async () => {
  // The panel is see-through glass over the globe, so no solid paint
  // matches the card: a painted foot showed as a dark bar above Run.
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/layers.css', import.meta.url), 'utf8');
  const foot = css.match(/(^|\n)\.run-setup__foot \{[^}]*\}/)?.[0] ?? '';
  assert.doesNotMatch(foot, /background(-color)?:\s*(?!none)/);
  assert.match(foot, /backdrop-filter: blur\(/);
});

test('Setup opened on a place lists the places as they are now, and Run takes it', async (t) => {
  const { store, setPlaces } = mount(t);
  // An in-place language switch: same key, the live label is new.
  setPlaces([{ ...VIEW, label: 'Cette vue', scope: { ...VIEW.scope, name: 'Cette vue' } }]);
  assert.equal(store.openSetupOn('dark_ships', 'view'), true);
  await nextTick();
  assert.equal(text($('.workflow-scope__select option')), 'Cette vue');
  submit();
  await nextTick();
  assert.equal(store.runs.length, 1, 'Run starts on the view');
});

test('Setup opened on a place lists a view that arrived after connect', async (t) => {
  const { store, setPlaces } = mount(t);
  store.publishScopes([]);
  setPlaces([VIEW]);
  assert.equal(store.openSetupOn('dark_ships', 'view'), true);
  await nextTick();
  assert.equal($('[data-workflow-action="run"]').disabled, false);
});

test('Setup opened on a place ends a New area still drawing', async (t) => {
  const { store, display, setPlaces } = mount(t);
  let finish;
  display.connect({ drawOnce: () => new Promise((resolve) => { finish = resolve; }) });
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  $('[data-new-area-shape="area"]').click();
  await nextTick();
  // Context ▸ Inspect, then the row opens Setup on This view.
  assert.equal(store.openSetupOn('dark_ships', 'view'), true);
  await nextTick();
  assert.equal(Boolean($('[data-setup-drawing]')), false, 'no drawing prompt');
  assert.equal(Boolean($('.run-setup__form')), true, 'the form on This view');
  setPlaces([drawnOption('m4', 'Area 4'), VIEW]);
  finish('m4');
  await tick();
  await nextTick();
  assert.equal(store.setupScopeKey, 'view', 'a late shape does not take over');
});

const placeOf = (key, name, geometry, positions) => ({
  key,
  label: name,
  markId: `m-${key}`,
  scope: { kind: 'aoi', geometry, positions, name, markId: `m-${key}`, drawn: true },
});
const AREA_A = placeOf('a', 'Area A', 'polygon', drawnOption('x', 'A').scope.positions);
const AREA_B = placeOf('b', 'Area B', 'polygon', drawnOption('x', 'B').scope.positions);
const LINE = placeOf('l', 'Line 1', 'line', [
  { lat: 51.9, lon: 4.0 },
  { lat: 52.0, lon: 4.3 },
]);
const PIN = placeOf('p', 'Pin 1', 'point', [{ lat: 51.9, lon: 4.0 }]);
const bufferRow = () => $('[data-param="buffer_km"]');
const bufferSlider = () => $('[data-param="buffer_km"] input[type="range"]');
const bufferValue = () => text($('[data-param="buffer_km"] .data-toggle-slider-value'));
const bufferTicks = () => $$('[data-param="buffer_km"] .data-toggle-slider-tick').map(text);
async function pick(store, key) {
  store.setupScopeKey = key;
  await nextTick();
}
/** Slide the Buffer to its stop at `index`. */
async function slideBuffer(index) {
  const input = bufferSlider();
  input.value = String(index);
  input.dispatchEvent(new Event('input'));
  await nextTick();
}
/** A drawn square `side` km wide near Rotterdam. */
function squarePlace(key, name, side) {
  const dLat = side / 2 / 111.32;
  const dLon = side / 2 / (111.32 * Math.cos((52 * Math.PI) / 180));
  return placeOf(key, name, 'polygon', [
    { lat: 52 - dLat, lon: 4 - dLon },
    { lat: 52 - dLat, lon: 4 + dLon },
    { lat: 52 + dLat, lon: 4 + dLon },
    { lat: 52 + dLat, lon: 4 - dLon },
  ]);
}
const LAKE = squarePlace('lake', 'Lake', 16);
const POND = squarePlace('pond', 'Pond', 3);

test('shows Buffer for a drawn area, a line and a point, not for the view', async (t) => {
  const { store, setPlaces } = mount(t, { geometry: ['polygon', 'line', 'point'] });
  setPlaces([VIEW, AREA_A, LINE, PIN]);
  store.publishScopes([VIEW, AREA_A, LINE, PIN]);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  await pick(store, 'a');
  assert.ok(bufferSlider(), 'a drawn area has a Buffer');
  assert.equal(bufferRow().dataset.controlKind, 'slider', 'the Data Layers slider row');
  assert.match(text($('[data-param="buffer_km"] .data-toggle-slider-label')), /^Buffer$/);
  assert.equal(bufferValue(), 'None', 'no buffer until one is set');
  await pick(store, 'l');
  assert.ok(bufferSlider(), 'a line has a Buffer');
  await pick(store, 'p');
  assert.ok(bufferSlider(), 'a point has a Buffer');
  await pick(store, 'view');
  assert.equal(bufferSlider(), null, 'the view has none');
});

test('Buffer is hidden for Satellite overhead pass', async (t) => {
  const { store, setPlaces } = mount(t);
  setPlaces([VIEW, AREA_A]);
  store.publishScopes([VIEW, AREA_A]);
  store.openSetup('next_pass', { scopeKey: 'a' });
  await nextTick();
  await pick(store, 'a');
  assert.equal(bufferSlider(), null);
});

test('an area’s Buffer steps −5 … +50 km through None, the value on the right', async (t) => {
  const { store, setPlaces } = mount(t);
  setPlaces([VIEW, LAKE]);
  store.publishScopes([VIEW, LAKE]);
  store.openSetup('dark_ships', { scopeKey: 'lake' });
  await nextTick();
  await pick(store, 'lake');
  assert.equal(bufferSlider().min, '0');
  assert.equal(bufferSlider().max, '9', 'ten stops');
  assert.equal(bufferSlider().value, '3', 'None');
  assert.deepEqual(bufferTicks(), ['−5', 'None', '+5', '+50 km']);
  await slideBuffer(5);
  assert.equal(bufferValue(), '+2 km');
  await slideBuffer(0);
  assert.equal(bufferValue(), '−5 km');
});

test('a small area keeps every stop, and a shrink that leaves nothing fails its run', async (t) => {
  const { store, runs, setPlaces } = mount(t);
  setPlaces([VIEW, POND]);
  store.publishScopes([VIEW, POND]);
  store.openSetup('dark_ships', { scopeKey: 'pond' });
  await nextTick();
  await pick(store, 'pond');
  assert.equal(bufferSlider().max, '9', 'ten stops');
  assert.deepEqual(bufferTicks(), ['−5', 'None', '+5', '+50 km']);
  await slideBuffer(0);
  assert.equal(bufferValue(), '−5 km');
  submit();
  await nextTick();
  await runs.done(store.runs[0].runId).catch(() => {});
  assert.equal(runs.get(store.runs[0].runId).status, 'failed');
  assert.match(runs.get(store.runs[0].runId).error.message, /−5 km buffer leaves nothing/);
});

test('a line and a point have no None and start at +1 km', async (t) => {
  const { store, setPlaces } = mount(t, { geometry: ['polygon', 'line', 'point'] });
  setPlaces([VIEW, LINE, PIN]);
  store.publishScopes([VIEW, LINE, PIN]);
  store.openSetup('dark_ships', { scopeKey: 'l' });
  await nextTick();
  for (const key of ['l', 'p']) {
    await pick(store, key);
    assert.equal(bufferValue(), '+1 km', key);
    assert.equal(bufferSlider().max, '6', `${key}: seven stops`);
    assert.deepEqual(bufferTicks(), ['+0.5', '+5', '+50 km'], key);
  }
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.buffer_km, 1, 'a point runs on +1 km');
});

test('Buffer resets when the place changes, and a given place brings its own', async (t) => {
  const { store, setPlaces } = mount(t);
  setPlaces([VIEW, AREA_A, AREA_B]);
  store.publishScopes([VIEW, AREA_A, AREA_B]);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  await pick(store, 'a');
  await slideBuffer(5);
  assert.equal(bufferValue(), '+2 km');
  await pick(store, 'b');
  assert.equal(bufferValue(), 'None', 'a new place starts with no buffer');
  store.openSetup('dark_ships', { place: { label: 'Lake Tahoe', scope: AREA_A.scope, bufferKm: 2 } });
  await nextTick();
  assert.equal(bufferValue(), '+2 km', 'a given place brings its own buffer');
});

/** A Setup panel showing `pass_id` that sets it to `value` when pressed. */
function passPanel(param, value) {
  return {
    component: markRaw(
      defineComponent({
        props: { place: { type: Object, default: null }, params: { type: Object, required: true }, setParam: { type: Function, required: true } },
        setup(props) {
          return () =>
            h('button', { type: 'button', class: 'pass-picker', onClick: () => props.setParam(param, value) }, `Pass ${props.params.pass_id ?? 'none'}`);
        },
      }),
    ),
    params: [param],
  };
}
const passShown = () => text($('.run-setup__panel .pass-picker'));

test('Edit of a run keeps what its Setup panel picked, and Update this run sends it', async (t) => {
  const { store, runs } = mount(t, { setupPanel: passPanel('pass_id', 'P1') });
  const run = store.start({ workflowId: 'dark_ships', params: { hours: 5, pass_id: 'P2' }, scope: VIEW.scope }).run;
  await runs.done(run.runId);
  await nextTick();
  $('[data-run-action="edit"]').click();
  await nextTick();
  assert.equal(passShown(), 'Pass P2');
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.pass_id, 'P2');
});

test('a Setup panel’s pick belongs to its place: another place starts without it, and runs started outside Setup never get it', async (t) => {
  const { store, runs, setPlaces } = mount(t, { setupPanel: passPanel('pass_id', 'P1') });
  setPlaces([VIEW, AREA_A, AREA_B]);
  store.publishScopes([VIEW, AREA_A, AREA_B]);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  $('.run-setup__panel .pass-picker').click();
  await nextTick();
  assert.equal(passShown(), 'Pass P1');
  await pick(store, 'b');
  assert.equal(passShown(), 'Pass none', 'a new place starts with no pick');
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.pass_id, undefined);
  await runs.done(store.runs[0].runId);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  assert.equal(passShown(), 'Pass P1', 'back on its place, the pick is there');
  const started = store.startOn('dark_ships', 'a');
  assert.equal(started.run.resolvedInput.params.pass_id, undefined, 'startOn passes no pick');
});

test('an object a Setup panel sets reaches the run as a plain copyable value', async (t) => {
  const pass = { id: 'P', when: { ms: 1 } };
  const { store } = mount(t, { setupPanel: passPanel('pass', pass) });
  store.openSetup('dark_ships');
  await nextTick();
  $('.run-setup__panel .pass-picker').click();
  await nextTick();
  submit();
  await nextTick();
  const sent = store.runs[0].resolvedInput.params.pass;
  assert.deepEqual(sent, pass);
  assert.doesNotThrow(() => structuredClone(sent));
});

test('a reactive row a Setup panel sets, nested in an object, reaches the run as plain values', async (t) => {
  const row = reactive({ id: 'P', when: { ms: 1 } });
  const { store } = mount(t, { setupPanel: passPanel('pass', { selected: row, list: [row] }) });
  store.openSetup('dark_ships');
  await nextTick();
  $('.run-setup__panel .pass-picker').click();
  await nextTick();
  submit();
  await nextTick();
  const sent = store.runs[0]?.resolvedInput.params.pass;
  assert.deepEqual(sent, { selected: { id: 'P', when: { ms: 1 } }, list: [{ id: 'P', when: { ms: 1 } }] });
  assert.doesNotThrow(() => structuredClone(sent));
});

test('a Setup panel param named like an Object property is sent only once the panel sets it', async (t) => {
  const { store } = mount(t, { setupPanel: passPanel('constructor', 'P1') });
  store.openSetup('dark_ships');
  await nextTick();
  submit();
  await nextTick();
  assert.ok(store.runs[0], 'the run starts');
  assert.equal(Object.hasOwn(store.runs[0].resolvedInput.params, 'constructor'), false);
});

test('a typed half kilometre shows on the slider and runs as given', async (t) => {
  const { store } = mount(t);
  store.openSetup('dark_ships', { place: { label: 'Lake Tahoe', scope: LAKE.scope, bufferKm: 2.5 } });
  await nextTick();
  assert.equal(bufferValue(), '+2.5 km');
  assert.equal(bufferSlider().max, '10', 'its own stop among the ten');
  submit();
  await nextTick();
  assert.equal(store.runs[0].resolvedInput.params.buffer_km, 2.5);
});

test('Run sends the Buffer, and None sends none', async (t) => {
  const { store, runs, setPlaces } = mount(t);
  setPlaces([VIEW, AREA_A]);
  store.publishScopes([VIEW, AREA_A]);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  await pick(store, 'a');
  submit();
  await nextTick();
  assert.equal('buffer_km' in store.runs[0].resolvedInput.params, false);
  await runs.done(store.runs[0].runId);
  store.openSetup('dark_ships', { scopeKey: 'a' });
  await nextTick();
  await slideBuffer(5);
  submit();
  await nextTick();
  const last = store.runs.find((run) => run.resolvedInput.params.buffer_km === 2);
  assert.ok(last, 'a run with +2 km');
  assert.equal(last.resolvedInput.params.hours, 24);
});

test('a given buffer out of its limits does not run', async (t) => {
  const { store } = mount(t);
  store.openSetup('dark_ships', { place: { label: 'Lake Tahoe', scope: LAKE.scope, bufferKm: 80 } });
  await nextTick();
  submit();
  await nextTick();
  assert.equal(store.runs.length, 0);
  assert.match(text($('.workflow-message')), /Buffer.*-5.*50 km/);
});

test('Edit of a pin run with no buffer shows None and keeps it so; a fresh pin still starts at +1 km', async (t) => {
  const { store, runs, setPlaces } = mount(t, { geometry: ['polygon', 'point'] });
  setPlaces([VIEW, PIN]);
  store.publishScopes([VIEW, PIN]);
  const run = store.start({ workflowId: 'dark_ships', params: { hours: 24 }, scope: PIN.scope, origin: 'chat' }).run;
  await runs.done(run.runId);
  store.editRun(run.runId);
  await nextTick();
  assert.equal(bufferValue(), 'None', 'the run’s own buffer: none');
  submit();
  await nextTick();
  const updated = store.runs.find((item) => item.runId !== run.runId);
  assert.ok(updated, 'Update starts the edited run again');
  assert.equal('buffer_km' in updated.resolvedInput.params, false, 'Update adds no buffer');
  await runs.done(updated.runId);
  store.closeSetup();
  store.openSetup('dark_ships', { scopeKey: 'p' });
  await nextTick();
  assert.equal(bufferValue(), '+1 km', 'a pin picked afresh starts at +1 km');
  assert.equal(bufferTicks()[0], '+0.5', 'and has no None');
});

test('a control for unbuffered runs only (Live cameras’ point radius) hides while a Buffer is set', async (t) => {
  const radius = { param: 'radiusKm', kind: 'number', label: 'Radius around a point (km)', default: 2, unbuffered: true };
  const { store, setPlaces } = mount(t, { controls: [radius], geometry: ['polygon', 'point'] });
  setPlaces([VIEW, AREA_A, PIN]);
  store.publishScopes([VIEW, AREA_A, PIN]);
  store.openSetup('dark_ships', { scopeKey: 'p' });
  await nextTick();
  await pick(store, 'p');
  assert.equal(bufferValue(), '+1 km');
  assert.equal(Boolean($('[data-param="radiusKm"]')), false, 'a buffered pin: the buffer is the radius');
  await pick(store, 'a');
  assert.equal(bufferValue(), 'None');
  assert.ok($('[data-param="radiusKm"]'), 'no buffer: the radius shows');
  await pick(store, 'view');
  assert.ok($('[data-param="radiusKm"]'), 'the view takes no buffer');
});

test('the Buffer chosen in an open Setup stays when the Runs tab is left and opened again', async (t) => {
  const { store, setPlaces, remount } = mount(t);
  setPlaces([VIEW, LAKE, POND]);
  store.publishScopes([VIEW, LAKE, POND]);
  store.openSetup('dark_ships', { scopeKey: 'lake' });
  await nextTick();
  await pick(store, 'lake');
  await slideBuffer(6);
  assert.equal(bufferValue(), '+5 km');
  remount();
  await nextTick();
  assert.equal(bufferValue(), '+5 km', 'the same Setup, the same Buffer');
  await pick(store, 'pond');
  assert.equal(bufferValue(), 'None', 'another place starts afresh');
  store.closeSetup();
  store.openSetup('dark_ships', { scopeKey: 'lake' });
  await nextTick();
  await pick(store, 'lake');
  assert.equal(bufferValue(), 'None', 'Setup opened again starts afresh');
});

test('while the slow-run card is open the form behind it is inert, so focus and Escape stay with the card', async (t) => {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'dark_ships',
    tool: 'find_ships',
    title: 'Dark ships',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'], geometry: ['polygon'] },
    controls: [{ param: 'hours', kind: 'number', label: 'Hours', default: 60 }],
    warning: () => ({ title: 'Slow', detail: 'It can take a minute or more.' }),
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [found] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.openSetup('dark_ships');
  await nextTick();
  const behind = () => [$('.run-setup__fields'), $('.run-setup__foot')];
  assert.deepEqual(behind().map((node) => node.hasAttribute('inert')), [false, false]);
  submit();
  await nextTick();
  assert.ok($('.run-setup__confirm'));
  assert.deepEqual(behind().map((node) => node.hasAttribute('inert')), [true, true]);
  $('[data-confirm-action="cancel"]').click();
  await nextTick();
  await nextTick();
  assert.deepEqual(behind().map((node) => node.hasAttribute('inert')), [false, false]);
  assert.equal(Boolean(document.activeElement?.closest?.('.run-setup__run')), true, 'focus goes back to Run');
});

test('tabbing out of an open Category list closes it; moving within it keeps it open', async (t) => {
  const options = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ];
  const { store } = mount(t, {
    controls: [
      { param: 'category', kind: 'picks', label: 'Category', options, default: [] },
      { param: 'name', kind: 'text', label: 'Name', default: '' },
    ],
  });
  store.openSetup('dark_ships');
  await nextTick();
  const field = () => $('[data-param="category"] .run-setup__picks');
  field().click();
  await nextTick();
  const [first, second] = $$('[data-param="category"] .run-setup__picks-list input');
  first.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: second }));
  await nextTick();
  assert.equal(Boolean($('[data-param="category"] .run-setup__picks-list')), true, 'still open within the list');
  second.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: $('[data-param="name"] input') }));
  await nextTick();
  assert.equal(Boolean($('[data-param="category"] .run-setup__picks-list')), false, 'closed once focus leaves');
  assert.equal(field().getAttribute('aria-expanded'), 'false');
});

test('with more than one area, Runs on offers Select area…, which picks one in Areas', async (t) => {
  const { store, display, setPlaces } = mount(t);
  const { useAreasStore } = await import('../../stores/areas.js');
  const areas = useAreasStore();
  store.openSetup('dark_ships');
  await nextTick();
  const labels = () => [...$('.workflow-scope__select').options].map((option) => option.textContent);
  assert.equal(labels().includes('Select area…'), false, 'not with no area');
  display.publishDraw({ active: false, marks: [{ id: 'a1', kind: 'area' }, { id: 'a2', kind: 'area' }] });
  setPlaces([VIEW, drawnOption('a2', 'Area 2'), { ...drawnOption('a1', 'Area 1'), key: 'drawn:a1' }]);
  store.publishScopes([VIEW, drawnOption('a2', 'Area 2'), { ...drawnOption('a1', 'Area 1'), key: 'drawn:a1' }]);
  await nextTick();
  assert.deepEqual(labels(), ['This view', 'Drawn: Area 2', 'Drawn: Area 1', 'Select area…', '+ New area…']);
  const select = $('.workflow-scope__select');
  select.value = '__select_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.deepEqual(areas.picking, { workflowId: 'dark_ships', editRunId: null, label: 'Dark ships' });
  assert.equal(store.shown, false, 'Context goes to Areas');
  assert.equal(store.setupWorkflowId, 'dark_ships', 'Setup waits for the pick');
  assert.equal(store.setupScopeKey, 'view', 'Select area is not a place');
});

test('Select area… picked while New area draws ends that drawing', async (t) => {
  const { store, display, setPlaces } = mount(t);
  display.connect({ drawOnce: () => new Promise(() => {}) });
  display.publishDraw({ active: false, marks: [{ id: 'a1', kind: 'area' }, { id: 'a2', kind: 'area' }] });
  const places = [VIEW, drawnOption('a1', 'Area 1'), drawnOption('a2', 'Area 2')];
  setPlaces(places);
  store.publishScopes(places);
  store.openSetup('dark_ships');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.ok(store.drawing, 'New area draws a Box');
  select.value = '__select_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(store.drawing, null, 'the drawing ends, so it cannot replace the area picked');
});

test('New area calls the marker shape a Point, in its name and while it draws', async (t) => {
  const { store, display } = mount(t);
  display.connect({ drawOnce: () => new Promise(() => {}), setDrawShape() {} });
  store.openSetup('next_pass');
  await nextTick();
  const select = $('.workflow-scope__select');
  select.value = '__new_area';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  const point = $('[data-new-area-shape="pin"]');
  assert.ok(point, 'a place that is a point may be drawn as one');
  assert.equal(point.getAttribute('aria-label'), 'Point');
  point.click();
  await nextTick();
  assert.match(text($('[data-setup-drawing]')), /^Drawing a point: click where it goes\./);
});

test('a heading names a group of ticks, and goes with them when they hide', async (t) => {
  const { store } = mount(t, {
    controls: [
      { param: 'drive', kind: 'toggle', label: 'Drive', default: true },
      {
        param: 'avoid_tolls',
        kind: 'toggle',
        label: 'Toll roads',
        default: false,
        heading: 'Avoid (Drive)',
        when: { param: 'drive', value: true },
      },
      { param: 'avoid_ferries', kind: 'toggle', label: 'Ferries', default: false, when: { param: 'drive', value: true } },
    ],
  });
  store.openSetup('dark_ships');
  await nextTick();
  const heading = $('.run-setup__heading');
  assert.equal(text(heading), 'Avoid (Drive)');
  // Above the first of its ticks, the ticks after it under it.
  assert.equal(heading.nextElementSibling.dataset.param, 'avoid_tolls');
  assert.equal($$('.run-setup__heading').length, 1);
  $('[data-param="drive"] .ui-switch').click();
  await nextTick();
  assert.equal($('.run-setup__heading'), null);
  assert.equal($('[data-param="avoid_tolls"]'), null);
});

test('a workflow that takes areas and no view runs on This view as its rectangle', async (t) => {
  const { store } = mount(t, { scopes: ['aoi'] });
  store.openSetup('dark_ships', { scopeKey: 'view' });
  await nextTick();
  submit();
  await tick();
  assert.equal(store.runs.length, 1, text($('.run-setup')));
  const { scope } = store.runs[0].resolvedInput;
  assert.equal(scope.geometry, 'polygon');
  assert.equal(scope.name, 'This view');
  assert.deepEqual(scope.outline.coordinates[0], [[4, 51], [4, 52], [5, 52], [5, 51], [4, 51]]);
});
