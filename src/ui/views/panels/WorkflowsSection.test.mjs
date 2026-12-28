// src/ui/views/panels/WorkflowsSection.test.mjs — TOOLS ▸ Workflows: one row
// per registered workflow; a row opens its Setup in Context ▸ Runs
// (RunSetup), which runs it on the place chosen under "Runs on".
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { CORE_WORKFLOWS } from '../../../workflows/coreWorkflows.js';
import { readFileSync } from 'node:fs';
import { createWorkflowRegistry, WORKFLOW_SECTIONS } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { useRunsStore } from '../../stores/runs.js';
import WorkflowsSection from './WorkflowsSection.vue';
import RunSetup from './RunSetup.vue';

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

const DRAWN = {
  key: 'drawn',
  label: 'Drawn: Yard',
  detail: '26.8 ha · perimeter 2.1 km',
  markId: 'a1',
  scope: {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 10, lon: 20 },
      { lat: 12, lon: 20 },
      { lat: 12, lon: 24 },
    ],
    name: 'Yard',
    drawn: true,
  },
};

function registryWith(extra = []) {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  for (const def of extra) registry.register(def);
  return registry;
}
const DARK_SHIPS = {
  workflowId: 'dark_ships',
  tool: 'find_cctv_cameras',
  title: 'Dark ships',
  group: 'detect',
  appliesTo: { scopes: ['aoi'], geometry: ['polygon'] },
  needs: 'Draw an area at sea first.',
};

// TOOLS' section and Context's Setup, as the two panels show them.
function mountBoth(t, pinia) {
  document.body.replaceChildren();
  const app = createApp({
    render: () => [
      h(WorkflowsSection, { section: 'imagery', heading: 'Satellites & imagery' }),
      h(WorkflowsSection, { section: 'cameras', heading: 'Cameras' }),
      h(WorkflowsSection),
      h(RunSetup),
    ],
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
}

function mount(t, { scopes = [SELECTED, VIEW], extra = [] } = {}) {
  const registry = registryWith([DARK_SHIPS, ...extra]);
  const runs = createRuns({
    registry,
    catalog: composeCatalog({
      tools: [waiting('find_cctv_cameras'), waiting('next_satellite_pass')],
    }),
  });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => scopes });
  mountBoth(t, pinia);
  t.after(() => store.connect(null));
  return { store, runs };
}

const $ = (selector) => document.querySelector(selector);
const row = (workflowId) => $(`.workflow-row[data-workflow="${workflowId}"]`);
const setup = (workflowId) => $(`#workflow-setup-${workflowId}`);
const field = (workflowId, param) => $(`#workflow-setup-${workflowId} [data-param="${param}"] input`);
async function choose(workflowId) {
  row(workflowId).click();
  await nextTick();
}
async function run(workflowId) {
  setup(workflowId).dispatchEvent(new Event('submit', { cancelable: true }));
  await nextTick();
}

test('a section lists its rows; a row shows its Setup in Context and stays pressed while it shows', async (t) => {
  const { store } = mount(t);
  assert.deepEqual(
    [...document.querySelectorAll('.workflow-row .pp-label')].map((n) => n.textContent),
    ['Imaging passes', 'Satellite overhead pass', 'Live cameras here', 'Dark ships'],
  );
  assert.equal(document.querySelector('.run-setup'), null, 'no Setup until a row is pressed');
  await choose('live_cameras');
  assert.equal($('.run-setup').dataset.workflow, 'live_cameras');
  assert.equal(row('live_cameras').getAttribute('aria-pressed'), 'true');
  assert.equal(row('satellite_pass').getAttribute('aria-pressed'), 'false');
  assert.equal(store.shown, true, 'Context comes forward on Runs');
  assert.deepEqual(
    [...document.querySelectorAll('.workflow-scope__select option')].map((o) => o.textContent),
    ['Selected: Congress at 6th', 'This view', '+ New area…'],
  );
  const runButton = $('.run-setup__foot [data-workflow-action="run"]');
  assert.equal(runButton.getAttribute('type'), 'submit');
  assert.equal(runButton.closest('form'), setup('live_cameras'), 'Run is the form\'s own button, at its foot');
  await choose('satellite_pass');
  assert.equal($('.run-setup').dataset.workflow, 'satellite_pass', 'another row swaps the Setup');
  await choose('satellite_pass');
  assert.equal($('.run-setup'), null, 'the pressed row closes it');
  await choose('live_cameras');
  $('[data-setup-action="close"]').click();
  await nextTick();
  assert.equal($('.run-setup'), null);
  assert.equal(row('live_cameras').getAttribute('aria-pressed'), 'false');
});

test('every workflow row ends with › to say it opens something, after its Running mark', async (t) => {
  mount(t);
  const rows = [...document.querySelectorAll('.workflow-row')];
  assert.equal(rows.length, 4);
  for (const each of rows) {
    const last = each.lastElementChild;
    assert.ok(last.classList.contains('workflow-row__open'), each.dataset.workflow);
    assert.equal(last.textContent, 'chevron_right');
    assert.equal(last.getAttribute('aria-hidden'), 'true');
  }
});

test('Run starts the workflow on the chosen place with its defaults and shows it in Context', async (t) => {
  const { store, runs } = mount(t);
  await choose('live_cameras');
  await run('live_cameras');
  const [started] = runs.list();
  assert.equal(started.workflowId, 'live_cameras');
  assert.equal(started.origin, 'ui');
  assert.deepEqual(started.resolvedInput.params, { radiusKm: 2, limit: 25 });
  assert.equal(started.resolvedInput.scope.id, 'austin-1');
  assert.equal(store.shown, true);
  assert.equal(store.selectedRunId, started.runId);
  assert.equal($('.run-setup'), null, 'the run\'s detail takes the Setup\'s place');
  assert.equal(row('live_cameras').querySelector('.workflow-row__state').textContent, 'Running');
  await choose('live_cameras');
  const busy = $('.run-setup__foot [data-workflow-action="run"]');
  assert.equal(busy.disabled, true, 'one run at a time');
  assert.match(busy.textContent, /Running$/, 'the icon, then Running');
});

test('Setup runs with the values entered, held to each control\'s limits', async (t) => {
  const { runs } = mount(t);
  await choose('live_cameras');
  const select = $('.workflow-scope__select');
  select.value = 'view';
  select.dispatchEvent(new Event('change'));
  const radius = field('live_cameras', 'radiusKm');
  assert.equal(radius.value, '2');
  radius.value = '500';
  radius.dispatchEvent(new Event('input'));
  await nextTick();
  await run('live_cameras');
  const [started] = runs.list();
  assert.equal(started.resolvedInput.params.radiusKm, 50);
  assert.equal(started.resolvedInput.scope.kind, 'scene');
});

test('values entered in Setup stay when it closes and opens again', async (t) => {
  const { runs } = mount(t);
  await choose('live_cameras');
  const radius = field('live_cameras', 'radiusKm');
  radius.value = '7';
  radius.dispatchEvent(new Event('input'));
  await choose('live_cameras');
  await choose('live_cameras');
  assert.equal(field('live_cameras', 'radiusKm').value, '7', 'closing Setup keeps what was entered');
  await run('live_cameras');
  assert.equal(runs.list()[0].resolvedInput.params.radiusKm, 7);
});

test('Satellite overhead pass ticks the Satellites layer’s categories, Imaging at first, with an empty name box', async (t) => {
  const { runs } = mount(t);
  await choose('satellite_pass');
  const form = setup('satellite_pass');
  const field = form.querySelector('[data-param="category"] .run-setup__picks');
  assert.equal(
    field.querySelector('.run-setup__picks-text').textContent.trim(),
    'Imaging',
  );
  field.click();
  await nextTick();
  assert.deepEqual(
    [...form.querySelectorAll('[data-param="category"] .run-setup__pick')].map(
      (pick) => pick.dataset.value,
    ),
    [
      'stations',
      'imaging',
      'nav',
      'telecom',
      'probes',
      'classified',
      'starlink',
    ],
  );
  const name = form.querySelector('[data-param="satellite"] input');
  assert.equal(name.value, '');
  assert.equal(name.hasAttribute('placeholder'), false);
  await run('satellite_pass');
  const [started] = runs.list();
  assert.deepEqual(started.resolvedInput.params.category, ['imaging']);
  assert.equal(started.resolvedInput.params.satellite, '');
});

test('Imaging passes asks for a lowest peak only when Show all is ticked', async (t) => {
  mount(t);
  await choose('satellite_passes');
  const form = setup('satellite_passes');
  const peak = () => Boolean(form.querySelector('[data-param="minElevationDeg"]'));
  assert.equal(form.querySelector('[data-param="show"]'), null, 'no Show dropdown');
  const all = form.querySelector('[data-param="showAll"] input[type="checkbox"]');
  assert.equal(all.checked, false);
  assert.equal(peak(), false, 'each sensor’s field decides what can image the place');
  all.checked = true;
  all.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(peak(), true);
});

test('a workflow that does not fit the chosen place says so and does not run', async (t) => {
  const { runs } = mount(t);
  await choose('dark_ships');
  // Setup opens on the view, which it can run on; the item is picked by hand.
  const select = setup('dark_ships').querySelector('[data-param="scope"] select');
  assert.equal(select.value, 'view');
  select.value = 'selected';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  await run('dark_ships');
  assert.equal(runs.list().length, 0);
  assert.equal($('.workflow-message').textContent, 'Dark ships cannot run on Selected: Congress at 6th. Draw an area at sea first.');
});

test('a place that fits, picked after the refusal, is where the open Setup runs', async (t) => {
  const registry = registryWith();
  registry.register({ ...DARK_SHIPS, workflowId: 'burned', title: 'Burned', appliesTo: { scopes: ['entity'], layers: ['fire-perimeters'] }, needs: 'Select a fire outline on the map first.' });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [waiting('find_cctv_cameras')] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  let now = [VIEW];
  store.connect({ runs, registry, scopes: () => now });
  mountBoth(t, pinia);
  t.after(() => store.connect(null));
  await choose('burned');
  await run('burned');
  assert.equal($('.workflow-message').textContent, 'Burned cannot run on This view. Select a fire outline on the map first.');
  // An item it cannot run on changes nothing.
  now = [SELECTED, VIEW];
  store.publishScopes(now);
  await nextTick();
  assert.equal(store.setupScopeKey, 'view');
  now = [{ key: 'selected', label: 'Selected: Example Fire', scope: { kind: 'entity', layer: 'fire-perimeters', id: 'f1', position: { lat: 30.5, lon: -97.5 }, name: 'Example Fire' } }, VIEW];
  store.publishScopes(now);
  await nextTick();
  assert.equal(store.setupScopeKey, 'selected');
  assert.equal($('.workflow-message'), null);
  await run('burned');
  assert.equal(runs.list()[0].resolvedInput.scope.id, 'f1');
});

test('with nowhere to run, Setup says how to get a place and Run is off', async (t) => {
  mount(t, { scopes: [] });
  await choose('live_cameras');
  assert.equal($('[data-param="scope"]'), null);
  assert.match($('.run-setup__hint').textContent, /draw a shape/);
  assert.equal($('.run-setup__foot [data-workflow-action="run"]').disabled, true);
  assert.equal(Boolean($('[data-new-area-shape="rect"]')), true, 'New area’s shapes show at once');
});

test('the places follow the store: mounted before workflows connect, the list fills when they do and changes without reopening', async (t) => {
  const registry = registryWith();
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [waiting('find_cctv_cameras')] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  mountBoth(t, pinia);
  t.after(() => store.connect(null));
  assert.equal($('.workflow-row'), null, 'no workflows yet, no rows');
  let now = [VIEW];
  store.connect({ runs, registry, scopes: () => now });
  await nextTick();
  await choose('live_cameras');
  const labels = () => [...document.querySelectorAll('.workflow-scope__select option')].map((o) => o.textContent);
  assert.deepEqual(labels(), ['This view', '+ New area…']);
  now = [SELECTED, VIEW];
  store.publishScopes(now);
  await nextTick();
  assert.deepEqual(labels(), ['Selected: Congress at 6th', 'This view', '+ New area…']);
  assert.equal($('.workflow-scope__select').value, 'view', 'the place already chosen stays chosen');
  await run('live_cameras');
  assert.equal(runs.list()[0].resolvedInput.scope.kind, 'scene');
});

test('Run refuses when the place the list shows is gone, rather than run somewhere else', async (t) => {
  let now = [SELECTED, VIEW];
  const registry = registryWith();
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [waiting('find_cctv_cameras')] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => now });
  mountBoth(t, pinia);
  t.after(() => store.connect(null));
  await choose('live_cameras');
  // Another item was picked; the list has not caught up yet.
  now = [{ ...SELECTED, label: 'Selected: Lamar at 5th', scope: { ...SELECTED.scope, id: 'austin-2' } }, VIEW];
  await run('live_cameras');
  assert.equal(runs.list().length, 0);
  assert.equal($('.workflow-message').textContent, 'Live cameras here cannot run on Selected: Congress at 6th.');
});

test('an emptied number field runs with the control’s default, and a toggle is a kit checkbox', async (t) => {
  const { runs } = mount(t);
  await choose('satellite_pass');
  const hours = field('satellite_pass', 'hours');
  hours.value = '';
  hours.dispatchEvent(new Event('input'));
  const visible = $('#workflow-setup-satellite_pass .ui-checkbox[data-param="visibleOnly"] input');
  visible.checked = true;
  visible.dispatchEvent(new Event('change'));
  await nextTick();
  await run('satellite_pass');
  const [started] = runs.list();
  assert.equal(started.resolvedInput.params.hours, 24);
  assert.equal(started.resolvedInput.params.visibleOnly, true);
});

test('a moving item is not where Satellite overhead pass runs', async (t) => {
  const ship = {
    key: 'selected',
    label: 'Selected: Ever Given',
    scope: { kind: 'entity', layer: 'ais-live-vessels', id: '353136000', position: { lat: 30, lon: 32.5 }, name: 'Ever Given', moving: true },
  };
  const { store, runs } = mount(t, { scopes: [ship, VIEW] });
  await choose('satellite_pass');
  assert.equal(store.setupScopeKey, 'view', 'Setup opens on the view instead');
  store.setupScopeKey = 'selected';
  await nextTick();
  await run('satellite_pass');
  assert.equal(runs.list().length, 0);
  assert.equal($('.workflow-message').textContent, 'Satellite overhead pass cannot run on Selected: Ever Given.');
});

test('a drawn shape’s card opens Setup on that shape, with its size under the place', async (t) => {
  const { store, runs } = mount(t, { scopes: [SELECTED, DRAWN, VIEW] });
  assert.deepEqual(
    store.workflowsForMark('a1').map((def) => def.workflowId),
    ['live_cameras', 'satellite_passes', 'satellite_pass', 'dark_ships'],
  );
  assert.deepEqual(store.workflowsForMark('gone'), []);
  store.openSetup('dark_ships', { markId: 'a1' });
  await nextTick();
  assert.equal($('.workflow-scope__select').value, 'drawn');
  assert.equal($('.run-setup__place-detail').textContent, '26.8 ha · perimeter 2.1 km');
  await run('dark_ships');
  assert.equal(runs.list()[0].resolvedInput.scope.name, 'Yard');
});

// Recent Imagery's settings as Setup controls: the Data Layers rows' chips,
// segmented switch and stepped slider.
const IMAGERY = {
  workflowId: 'imagery_here',
  tool: 'find_cctv_cameras',
  title: 'Imagery here',
  group: 'detect',
  appliesTo: { scopes: ['scene', 'entity'] },
  controls: [
    {
      param: 'satellites',
      kind: 'chips',
      label: 'Satellites',
      options: [{ value: 's2', label: 'S2' }, { value: 'l8', label: 'L8' }, { value: 's1', label: 'S1' }],
      default: ['s2', 's1'],
    },
    {
      param: 'detail',
      kind: 'segmented',
      label: 'Detail',
      options: [{ value: '10m', label: '10 m' }, { value: '30m', label: '30 m' }, { value: '250m', label: '250 m' }],
      default: '30m',
    },
    {
      param: 'maxCloud',
      kind: 'slider',
      label: 'Max cloud',
      options: [{ value: 'any', label: 'Any' }, { value: '80', label: '80' }, { value: '50', label: '50' }, { value: '20', label: '20' }],
      default: 'any',
    },
  ],
};

test('chips, segmented and slider controls wear the Data Layers rows’ look and run with what they show', async (t) => {
  const { runs, store } = mount(t, { extra: [IMAGERY] });
  await choose('imagery_here');
  const form = setup('imagery_here');
  const chips = form.querySelector('[data-param="satellites"]');
  assert.equal(chips.dataset.controlKind, 'chips');
  assert.ok(chips.classList.contains('data-toggle-controls'), 'the rows’ wrapping container, never a sideways scroll');
  const group = chips.querySelector('[role="group"]');
  assert.equal(document.getElementById(group.getAttribute('aria-labelledby')).textContent, 'Satellites');
  const pressed = () => [...chips.querySelectorAll('.data-toggle-chip')].map((chip) => `${chip.textContent}:${chip.getAttribute('aria-pressed')}`);
  assert.deepEqual(pressed(), ['S2:true', 'L8:false', 'S1:true']);
  chips.querySelector('[data-chip-id="l8"]').click();
  chips.querySelector('[data-chip-id="s2"]').click();
  await nextTick();
  assert.deepEqual(pressed(), ['S2:false', 'L8:true', 'S1:true']);

  const detail = form.querySelector('[data-param="detail"]');
  assert.equal(detail.querySelector('.gev-segment.active').textContent, '30 m');
  detail.querySelector('[data-chip-id="10m"]').click();
  await nextTick();
  assert.equal(detail.querySelector('.gev-segment.active').textContent, '10 m');

  const cloud = form.querySelector('[data-param="maxCloud"]');
  const slider = cloud.querySelector('input[type="range"]');
  assert.deepEqual([slider.min, slider.max, slider.value], ['0', '3', '0']);
  assert.equal(cloud.querySelector('.data-toggle-slider-value').textContent, 'Any');
  assert.deepEqual([...cloud.querySelectorAll('.data-toggle-slider-tick')].map((tick) => tick.textContent), ['Any', '80', '50', '20']);
  slider.value = '2';
  slider.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(cloud.querySelector('.data-toggle-slider-value').textContent, '50');

  await run('imagery_here');
  assert.deepEqual(runs.list()[0].resolvedInput.params, { satellites: ['l8', 's1'], detail: '10m', maxCloud: '50' });
  assert.deepEqual(IMAGERY.controls[0].default, ['s2', 's1'], 'a default list is never changed in place');
  assert.deepEqual(store.settingsOf({ workflowId: 'imagery_here' }).satellites, ['l8', 's1'], 'Setup keeps what was picked');
});

test('a chips value from elsewhere runs as its options, in their order', async (t) => {
  const { runs, store } = mount(t, { extra: [IMAGERY] });
  store.openSetup('imagery_here', { params: { satellites: ['s1', 'gone', 's2'], detail: 'gone' } });
  await nextTick();
  await run('imagery_here');
  const { params } = runs.list()[0].resolvedInput;
  assert.deepEqual(params.satellites, ['s2', 's1']);
  assert.equal(params.detail, '30m', 'a choice that is not an option runs as the default');
});

test('Setup opened on a place the app does not list shows it first, runs on it, and drops it on close', async (t) => {
  const { runs, store } = mount(t);
  const shared = {
    kind: 'scene',
    bounds: { west: 10, south: 50, east: 11, north: 51 },
    name: 'Shared area',
  };
  store.openSetup('live_cameras', {
    place: { label: 'Shared area', scope: shared },
  });
  await nextTick();
  const places = () =>
    [...document.querySelectorAll('.workflow-scope__select option')].map(
      (o) => o.textContent,
    );
  assert.deepEqual(places(), [
    'Shared area',
    'Selected: Congress at 6th',
    'This view',
    '+ New area…',
  ]);
  assert.equal($('.workflow-scope__select').value, 'given');
  await run('live_cameras');
  assert.deepEqual(runs.list()[0].resolvedInput.scope.bounds, shared.bounds);
  assert.deepEqual(
    store.scopeOptions.map((option) => option.key),
    ['selected', 'view'],
    'the run took Setup’s place, and the given place went with it',
  );
  store.openSetup('live_cameras', {
    place: { label: 'Shared area', scope: shared },
  });
  store.closeSetup();
  assert.equal(
    store.setupScopes().some((option) => option.key === 'given'),
    false,
  );
});

test('Setup’s given place is Setup’s own: a typed run does not take it, and the same Setup opened again keeps it', async (t) => {
  const { store } = mount(t);
  const shared = {
    kind: 'scene',
    bounds: { west: 10, south: 50, east: 11, north: 51 },
    name: 'Shared area',
  };
  store.openSetup('live_cameras', {
    place: { label: 'Shared area', scope: shared },
  });
  await nextTick();
  const keys = (list) => list.map((option) => option.key);
  // The omnibar picks the first place that fits from scopes(): the selection.
  assert.deepEqual(keys(store.scopes()), ['selected', 'view']);
  assert.deepEqual(keys(store.setupScopes()), ['given', 'selected', 'view']);
  // Context turned to another tab, then the same TOOLS row again.
  store.leave();
  store.toggleSetup('live_cameras');
  await nextTick();
  assert.equal($('.workflow-scope__select').value, 'given');
  assert.deepEqual(keys(store.scopeOptions), ['given', 'selected', 'view']);
  // Another workflow's Setup does not inherit it.
  store.openSetup('satellite_pass');
  await nextTick();
  assert.deepEqual(keys(store.scopeOptions), ['selected', 'view']);
});

test('every section a workflow may name has its place in the panel, in that order', () => {
  const view = readFileSync(new URL('../LayerPanelsView.vue', import.meta.url), 'utf8');
  const placed = [...view.matchAll(/<WorkflowsSection section="(\w+)"/g)].map(([, name]) => name);
  assert.deepEqual(placed, [...WORKFLOW_SECTIONS]);
});

test('a workflow lists only under the section it names', async (t) => {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    section: 'imagery',
    appliesTo: { scopes: ['scene'] },
    live: { start: async () => ({}), stop() {}, panel: { name: 'Stub' } },
  });
  registry.register({ ...DARK_SHIPS, workflowId: 'plain' });
  registry.register({ ...DARK_SHIPS, workflowId: 'kept', inTools: false });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({
    render: () => [
      h('div', { id: 'workflows-home' }, [h(WorkflowsSection)]),
      h('div', { id: 'imagery-home' }, [h(WorkflowsSection, { section: 'imagery' })]),
      h('div', { id: 'cameras-home' }, [h(WorkflowsSection, { section: 'cameras', heading: 'Cameras' })]),
      h('div', { id: 'heat-home' }, [h(WorkflowsSection, { section: 'heat', heading: 'Fire & heat' })]),
    ],
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  assert.equal(Boolean($('#workflows-home [data-workflow="recent_imagery"]')), false);
  assert.equal(Boolean($('#workflows-home [data-workflow="plain"]')), true);
  assert.equal(Boolean($('#workflows-home [data-workflow="kept"]')), false, 'nothing here can start it');
  assert.equal($('#workflows-home .tools-heading').textContent, 'Workflows');
  assert.equal($('#cameras-home .tools-heading').textContent, 'Cameras');
  assert.equal($('#cameras-home section').getAttribute('aria-label'), 'Cameras');
  assert.equal(Boolean($('#cameras-home [data-workflow="live_cameras"]')), true);
  assert.equal($('#heat-home').children.length, 0, 'no heading over an empty section');
  const imageryRow = $('#imagery-home [data-workflow="recent_imagery"]');
  assert.equal(Boolean(imageryRow), true);
  assert.equal(Boolean($('#imagery-home .tools-heading')), false);
  assert.equal(Boolean($('#imagery-home [data-workflow="live_cameras"]')), false);
  imageryRow.click();
  await nextTick();
  assert.equal(store.setupWorkflowId, 'recent_imagery');
});

const TRAFFIC_CAMERAS = {
  workflowId: 'traffic_cameras',
  tool: 'find_cctv_cameras',
  title: 'Traffic cameras',
  group: 'verify',
  appliesTo: { scopes: ['entity'], layers: ['traffic'] },
};

test('the workflows for the selected item: those its place fits, a layer’s own only on its items, none without an item', (t) => {
  const road = {
    key: 'selected',
    label: 'Selected: I-35',
    scope: { kind: 'entity', layer: 'traffic', id: 'seg-9', position: { lat: 30.3, lon: -97.7 }, name: 'I-35' },
  };
  const ship = {
    key: 'selected',
    label: 'Selected: Ever Given',
    scope: { kind: 'entity', layer: 'ais-live-vessels', id: '353136000', position: { lat: 30, lon: 32.5 }, name: 'Ever Given', moving: true },
  };
  const scopes = [SELECTED, DRAWN, VIEW];
  const { store } = mount(t, { scopes, extra: [TRAFFIC_CAMERAS] });
  const ids = () => store.workflowsForSelected().map((def) => def.workflowId);
  assert.ok(ids().includes('live_cameras'));
  assert.equal(ids().includes('traffic_cameras'), false, 'not another layer’s');
  assert.equal(ids().includes('dark_ships'), false, 'not an area’s');
  scopes.splice(0, scopes.length, road, VIEW);
  assert.ok(ids().includes('traffic_cameras'));
  scopes.splice(0, scopes.length, ship, VIEW);
  assert.deepEqual(ids(), ['live_cameras'], 'a moving item is no observer');
  scopes.splice(0, scopes.length, DRAWN, VIEW);
  assert.deepEqual(store.workflowsForSelected(), []);
});

test('Setup opened on the selected item runs on it, even when it was picked after Setup last listed the places', async (t) => {
  const scopes = [VIEW];
  const { store, runs } = mount(t, { scopes });
  store.openSetup('live_cameras', { scopeKey: 'view' });
  await nextTick();
  scopes.unshift(SELECTED);
  store.openSetup('live_cameras', { scopeKey: 'selected' });
  await nextTick();
  assert.equal($('.workflow-scope__select').value, 'selected');
  await run('live_cameras');
  assert.equal(runs.list()[0].resolvedInput.scope.id, 'austin-1');
});
