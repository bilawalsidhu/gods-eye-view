// src/ui/views/panels/WorkflowsSection.test.mjs — TOOLS ▸ Workflows: the
// registered workflows by group, run on the place chosen under "Runs on".
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { CORE_WORKFLOWS } from '../../../workflows/coreWorkflows.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { useRunsStore } from '../../stores/runs.js';
import WorkflowsSection from './WorkflowsSection.vue';

const SELECTED = {
  key: 'selected',
  label: 'Selected: Congress at 6th',
  scope: {
    kind: 'entity',
    layer: 'cctv',
    id: 'austin-1',
    position: { lat: 30.27, lon: -97.74 },
    name: 'Congress at 6th',
  },
};
const VIEW = {
  key: 'view',
  label: 'This view',
  scope: {
    kind: 'scene',
    bounds: { west: -98, south: 30, east: -97, north: 31 },
    name: 'This view',
  },
};

const waiting = (name) =>
  defineTool({
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: () => new Promise(() => {}),
  });

function mount(t, { scopes = [SELECTED, VIEW] } = {}) {
  globalThis.localStorage.removeItem('gevWorkflowsOpen');
  document.body.replaceChildren();
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  registry.register({
    workflowId: 'dark_ships',
    tool: 'find_cctv_cameras',
    title: 'Dark ships',
    group: 'detect',
    appliesTo: { scopes: ['aoi'], geometry: ['polygon'] },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({
      tools: [waiting('find_cctv_cameras'), waiting('next_satellite_pass')],
    }),
  });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => scopes });
  const app = createApp(WorkflowsSection).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.connect(null);
    globalThis.localStorage.removeItem('gevWorkflowsOpen');
  });
  return { store, runs };
}

const $ = (selector) => document.querySelector(selector);
const button = (workflowId, action) =>
  $(`[data-workflow="${workflowId}"] [data-workflow-action="${action}"]`);
async function open() {
  $('#workflow-toggle').click();
  await nextTick();
}

test('Workflows opens on demand, remembers it, and lists workflows by group', async (t) => {
  mount(t);
  assert.equal($('#workflow-body').style.display, 'none');
  assert.equal($('#workflow-group').classList.contains('workflow-section--open'), false);
  await open();
  assert.equal($('#workflow-body').style.display, '');
  // The left panel refits on a class change, not on v-show's style.
  assert.equal($('#workflow-group').classList.contains('workflow-section--open'), true);
  assert.equal($('#workflow-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(globalThis.localStorage.getItem('gevWorkflowsOpen'), '1');
  assert.deepEqual(
    [...document.querySelectorAll('.workflow-group')].map((g) => g.dataset.group),
    ['verify', 'detect', 'monitor'],
  );
  assert.deepEqual(
    [...document.querySelectorAll('.workflow-row__name')].map((n) => n.textContent),
    ['Live cameras here', 'Dark ships', 'Next satellite pass'],
  );
  assert.deepEqual(
    [...document.querySelectorAll('.workflow-scope__select option')].map((o) => o.textContent),
    ['Selected: Congress at 6th', 'This view'],
  );
});

test('Run starts the workflow on the chosen place with its defaults and shows it in Context', async (t) => {
  const { store, runs } = mount(t);
  await open();
  button('live_cameras', 'run').click();
  await nextTick();
  const [run] = runs.list();
  assert.equal(run.workflowId, 'live_cameras');
  assert.equal(run.origin, 'ui');
  assert.deepEqual(run.resolvedInput.params, { radiusKm: 2, limit: 25 });
  assert.equal(run.resolvedInput.scope.id, 'austin-1');
  assert.equal(store.shown, true);
  assert.equal(store.selectedRunId, run.runId);
  assert.equal(button('live_cameras', 'run').disabled, true, 'one run at a time');
  assert.equal(button('live_cameras', 'run').textContent.trim(), 'Running');
});

test('Setup runs with the values entered, held to each control\'s limits', async (t) => {
  const { runs } = mount(t);
  await open();
  const select = $('.workflow-scope__select');
  select.value = 'view';
  select.dispatchEvent(new Event('change'));
  button('live_cameras', 'setup').click();
  await nextTick();
  const radius = $('#workflow-setup-live_cameras [data-param="radiusKm"] input');
  assert.equal(radius.value, '2');
  radius.value = '500';
  radius.dispatchEvent(new Event('input'));
  await nextTick();
  $('#workflow-setup-live_cameras').dispatchEvent(new Event('submit', { cancelable: true }));
  await nextTick();
  const [run] = runs.list();
  assert.equal(run.resolvedInput.params.radiusKm, 50);
  assert.equal(run.resolvedInput.scope.kind, 'scene');
});

test('values entered in Setup stay, and the row’s Run uses them too', async (t) => {
  const { runs } = mount(t);
  await open();
  button('live_cameras', 'setup').click();
  await nextTick();
  const radius = $('#workflow-setup-live_cameras [data-param="radiusKm"] input');
  radius.value = '7';
  radius.dispatchEvent(new Event('input'));
  button('live_cameras', 'setup').click();
  await nextTick();
  button('live_cameras', 'setup').click();
  await nextTick();
  assert.equal(
    $('#workflow-setup-live_cameras [data-param="radiusKm"] input').value,
    '7',
    'closing Setup keeps what was entered',
  );
  button('live_cameras', 'run').click();
  await nextTick();
  const [run] = runs.list();
  assert.equal(run.resolvedInput.params.radiusKm, 7);
});

test('Next satellite pass offers the Satellites layer’s categories, with the ISS as the name', async (t) => {
  const { runs } = mount(t);
  await open();
  button('satellite_pass', 'setup').click();
  await nextTick();
  const form = $('#workflow-setup-satellite_pass');
  assert.deepEqual(
    [...form.querySelectorAll('[data-param="category"] option')].map((o) => o.value),
    ['any', 'stations', 'imaging', 'telecom', 'probes', 'starlink'],
  );
  assert.equal(form.querySelector('[data-param="satellite"] input').value, 'ISS');
  button('satellite_pass', 'run').click();
  await nextTick();
  const [run] = runs.list();
  assert.equal(run.resolvedInput.params.category, 'any');
  assert.equal(run.resolvedInput.params.satellite, 'ISS');
});

test('a workflow that does not fit the chosen place says so and does not run', async (t) => {
  const { runs } = mount(t);
  await open();
  button('dark_ships', 'run').click();
  await nextTick();
  assert.equal(runs.list().length, 0);
  assert.equal(
    $('.workflow-message').textContent,
    'Dark ships cannot run on Selected: Congress at 6th.',
  );
});

test('with nowhere to run, the section says how to get a place and Run is off', async (t) => {
  mount(t, { scopes: [] });
  await open();
  assert.equal($('.workflow-scope'), null);
  assert.match($('.workflow-hint').textContent, /draw a shape/);
  assert.equal(button('live_cameras', 'run').disabled, true);
});

test('the places follow the store: mounted before workflows connect, the list fills when they do and changes without reopening', async (t) => {
  globalThis.localStorage.setItem('gevWorkflowsOpen', '1');
  document.body.replaceChildren();
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [waiting('find_cctv_cameras')] }),
  });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  const app = createApp(WorkflowsSection).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.connect(null);
    globalThis.localStorage.removeItem('gevWorkflowsOpen');
  });
  assert.equal($('.workflow-scope'), null);
  let now = [VIEW];
  store.connect({ runs, registry, scopes: () => now });
  await nextTick();
  const labels = () =>
    [...document.querySelectorAll('.workflow-scope__select option')].map(
      (o) => o.textContent,
    );
  assert.deepEqual(labels(), ['This view']);
  assert.equal(button('live_cameras', 'run').disabled, false);
  now = [SELECTED, VIEW];
  store.publishScopes(now);
  await nextTick();
  assert.deepEqual(labels(), ['Selected: Congress at 6th', 'This view']);
  // The place already chosen stays chosen.
  assert.equal($('.workflow-scope__select').value, 'view');
  button('live_cameras', 'run').click();
  await nextTick();
  assert.equal(runs.list()[0].resolvedInput.scope.kind, 'scene');
});

test('Run refuses when the place the list shows is gone, rather than run somewhere else', async (t) => {
  let now = [SELECTED, VIEW];
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [waiting('find_cctv_cameras')] }),
  });
  globalThis.localStorage.setItem('gevWorkflowsOpen', '1');
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => now });
  const app = createApp(WorkflowsSection).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    store.connect(null);
    globalThis.localStorage.removeItem('gevWorkflowsOpen');
  });
  await nextTick();
  // Another item was picked; the list has not caught up yet.
  now = [
    { ...SELECTED, label: 'Selected: Lamar at 5th', scope: { ...SELECTED.scope, id: 'austin-2' } },
    VIEW,
  ];
  button('live_cameras', 'run').click();
  await nextTick();
  assert.equal(runs.list().length, 0);
  assert.equal(
    $('.workflow-message').textContent,
    'Live cameras here cannot run on Selected: Congress at 6th.',
  );
});

test('an emptied number field runs with the control’s default, and a toggle is a kit checkbox', async (t) => {
  const { runs } = mount(t);
  await open();
  button('satellite_pass', 'setup').click();
  await nextTick();
  const hours = $('#workflow-setup-satellite_pass [data-param="hours"] input');
  hours.value = '';
  hours.dispatchEvent(new Event('input'));
  const visible = $('#workflow-setup-satellite_pass .ui-checkbox[data-param="visibleOnly"] input');
  visible.checked = true;
  visible.dispatchEvent(new Event('change'));
  await nextTick();
  $('#workflow-setup-satellite_pass').dispatchEvent(new Event('submit', { cancelable: true }));
  await nextTick();
  const [run] = runs.list();
  assert.equal(run.resolvedInput.params.hours, 24);
  assert.equal(run.resolvedInput.params.visibleOnly, true);
});

test('a moving item is not where Next satellite pass runs', async (t) => {
  const ship = {
    key: 'selected',
    label: 'Selected: Ever Given',
    scope: { kind: 'entity', layer: 'ais-live-vessels', id: '353136000', position: { lat: 30, lon: 32.5 }, name: 'Ever Given', moving: true },
  };
  const { runs } = mount(t, { scopes: [ship, VIEW] });
  await open();
  button('satellite_pass', 'run').click();
  await nextTick();
  assert.equal(runs.list().length, 0);
  assert.equal(
    $('.workflow-message').textContent,
    'Next satellite pass cannot run on Selected: Ever Given.',
  );
});
