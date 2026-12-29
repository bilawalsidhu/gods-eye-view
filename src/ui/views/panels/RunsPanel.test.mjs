// src/ui/views/panels/RunsPanel.test.mjs — Context ▸ Runs as redesigned:
// the list counts its runs and has a trash icon (tick boxes, then Select
// all / Deselect all and the trash icon, which asks first), each row reads the
// run's name and one line about it, a row opens the run and frames it; one
// run has "‹ All runs", Rename, Run again with Edit, Hide on
// map and Remove below, its settings in words, and a passes run's next pass.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { outlineKey } from '../../../workflows/placeScope.js';
import { createApp, h, nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import RunsPanel from './RunsPanel.vue';

const AREA = {
  kind: 'aoi',
  geometry: 'polygon',
  positions: [
    { lat: 51.9, lon: 4.0 },
    { lat: 51.9, lon: 4.3 },
    { lat: 52.0, lon: 4.3 },
  ],
  name: 'Area 3',
  drawn: true,
};
const VIEW = { kind: 'scene', bounds: { west: 4, south: 51, east: 5, north: 52 }, name: 'This view' };

const soon = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const passes = defineTool({
  name: 'list_passes',
  title: 'Passes',
  description: 'Lists passes.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  run: async () => ({
    summary: '2 passes',
    data: {
      evidence: [
        { section: 'upcoming', label: 'SENTINEL-2C', time: soon(72), window: { from: soon(72), to: soon(80) }, detail: 'in its swath · sun 34°' },
        { section: 'upcoming', label: 'LANDSAT 9', time: soon(200), window: { from: soon(200), to: soon(210) }, detail: 'swath' },
      ],
      artifacts: [{ kind: 'marker', position: { lat: 51.9, lon: 4.1 }, label: 'x' }],
      fallbacks: [
        { text: 'Orbits come from an older copy of the satellite catalog.', tone: 'warning' },
        { text: '3 satellites have no sensor data and are left out.' },
      ],
    },
  }),
});

const StubPanel = { name: 'StubPanel', props: { run: Object, place: Object }, render: () => h('div', { 'data-stub-panel': '' }) };

async function mount(t, { refused = false, scopes = () => [], now } = {}) {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    frame: 'place',
    appliesTo: { scopes: ['aoi', 'scene'] },
    live: {
      start: async ({ place }) => (refused && place.kind === 'view' ? { refused: 'View is 4,773 km wide · limit 1,000 km' } : {}),
      stop() {},
      panel: StubPanel,
    },
  });
  registry.register({
    workflowId: 'satellite_passes',
    tool: 'list_passes',
    title: 'Imaging passes',
    group: 'detect',
    frame: 'orbit',
    appliesTo: { scopes: ['aoi', 'scene'] },
    controls: [
      { param: 'category', kind: 'select', options: [{ value: 'imaging', label: 'Imaging' }], default: 'imaging' },
      { param: 'hoursAhead', kind: 'number', label: 'Hours ahead', default: 24 },
    ],
  });
  // Overlays as a set the test reads: shown until hidden.
  const shown = new Set();
  const artifacts = { set() {}, show: (id) => (shown.add(id), 1), hide: (id) => shown.delete(id), shown: (id) => shown.has(id), clear: (id) => shown.delete(id) };
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [passes] }), artifacts, ...(now ? { now } : {}) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  const framed = [];
  store.connect({ runs, registry, scopes, frameRun: (runId) => framed.push(runId) });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const visible = ref(true);
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.provide('contextVisible', visible);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { store, runs, framed, pinia, visible };
}

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';

async function twoRuns(t, options) {
  const h = await mount(t, options);
  const imagery = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: AREA }).run;
  await h.runs.done(imagery.runId);
  const passRun = h.store.start({ workflowId: 'satellite_passes', params: { category: 'imaging', hoursAhead: 24 }, scope: AREA }).run;
  await h.runs.done(passRun.runId);
  h.store.select(null);
  await nextTick();
  return { ...h, imagery, passRun };
}

test('each row reads the run’s name and one line: the next pass, a refusal’s reason, or when it ran', async (t) => {
  const h = await twoRuns(t, { refused: true });
  const refused = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: VIEW }).run;
  await h.runs.done(refused.runId);
  h.store.select(null);
  await nextTick();
  const row = (runId) => $(`[data-list-key="${runId}"]`);
  assert.match(text(row(h.passRun.runId)), /Area 3 · Imaging passes/);
  assert.match(text(row(h.passRun.runId).querySelector('[data-run-line]')), /^Next pass in /);
  assert.match(text(row(refused.runId)), /This view · Recent imagery/);
  assert.equal(text(row(refused.runId).querySelector('[data-run-line]')), 'View is 4,773 km wide · limit 1,000 km');
  assert.equal(Boolean(row(h.imagery.runId).querySelector('[data-run-live]')), false, 'a newer run holds the map');
  assert.ok(text(row(h.imagery.runId).querySelector('[data-run-line]')).length > 0, 'its time');
});

test('the Runs tab names itself once: no second Runs head over the list, and no fold', async (t) => {
  await twoRuns(t);
  const head = $('.workflow-runs .context-list-card__head');
  assert.equal(head.classList.contains('context-list-card__head--hidden'), true, 'kept for screen readers only');
  assert.equal(Boolean($('.workflow-runs .layer-card__toggle')), false, 'nothing to fold');
  assert.equal($$('.workflow-runs [data-list-key]').length, 2, 'the rows show');
});

test('the list counts its runs and has Remove as a trash icon, as Areas’ Remove', async (t) => {
  await twoRuns(t);
  assert.equal(text($('[data-runs-summary]')), '2 runs');
  const remove = $('[data-runs-action="remove"]');
  assert.equal(remove.getAttribute('aria-label'), 'Remove');
  assert.equal(text(remove.querySelector('.material-symbols-outlined')), 'delete', 'an icon, not a word');
  assert.equal(remove.classList.contains('ui-button--action'), true, 'the kit action button');
  assert.equal(remove.classList.contains('run-detail__action--danger'), false, 'it removes nothing yet');
  assert.equal(Boolean($('[data-runs-action="clear-all"]')), false, 'no Clear all');
});

test('Remove: each row gets a tick box, a row click ticks it, and Remove asks before it removes the ticked runs', async (t) => {
  const h = await twoRuns(t);
  $('[data-runs-action="remove"]').click();
  await nextTick();
  assert.equal(text($('[data-runs-selected]')), '0 of 2 selected');
  assert.equal($$('[data-run-tick]').length, 2, 'a tick box on every row');
  assert.equal($$('.workflow-runs__status').length, 0, 'in place of the status ticks');
  const actions = $$('[data-runs-selecting] .ui-button--action').map((b) => b.getAttribute('aria-label') || text(b));
  assert.deepEqual(actions, ['Select all', 'Remove', 'Cancel']);
  assert.equal(text($('[data-runs-action="remove-ticked"] .material-symbols-outlined')), 'delete', 'Remove ticked is the trash icon');
  assert.equal(Boolean($('[data-runs-action="remove-all"]')), false, 'no Remove all');
  assert.equal($('[data-runs-action="remove-ticked"]').disabled, true, 'nothing ticked yet');

  $(`[data-list-key="${h.passRun.runId}"] [data-run-open]`).click();
  await nextTick();
  assert.equal(h.store.selectedRunId, null, 'a row click ticks, it does not open');
  assert.deepEqual(h.framed, []);
  assert.equal($(`[data-list-key="${h.passRun.runId}"] [data-run-tick]`).checked, true);
  assert.equal(text($('[data-runs-selected]')), '1 of 2 selected');

  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  assert.match(text($('[data-runs-ask]')), /^Remove 1 run\?/);
  assert.match(text($('[data-runs-ask]')), /Drawn areas stay\./);
  assert.equal(Boolean($('[data-runs-action="select-all"]')), false, 'the question replaces the three buttons');
  assert.ok(document.activeElement === $('[data-runs-action="keep"]'));
  const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  $('[data-runs-action="confirm-remove"]').dispatchEvent(esc);
  assert.ok(esc.defaultPrevented);
  await nextTick();
  assert.ok(document.activeElement === $('[data-runs-action="remove-ticked"]'));
  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  h.visible.value = false;
  await nextTick();
  h.visible.value = true;
  await nextTick();
  assert.ok(!$('[data-runs-action="keep"]'), 'the question stays closed after leaving Context');
  assert.equal($('[data-runs-action="remove-ticked"]').disabled, false);
  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  $('[data-runs-action="keep"]').click();
  await nextTick();
  assert.ok(document.activeElement === $('[data-runs-action="remove-ticked"]'));
  await nextTick();
  assert.equal(Boolean($('[data-runs-ask]')), false);
  assert.equal(h.store.runs.length, 2);

  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  $('[data-runs-action="confirm-remove"]').click();
  await nextTick();
  assert.deepEqual(h.store.runs.map((run) => run.runId), [h.imagery.runId]);
  assert.equal(Boolean($('[data-runs-selecting]')), false, 'Remove mode ends');
  assert.equal(text($('[data-runs-summary]')), '1 run');
});

test('Select all ticks every run and turns into Deselect all; the trash icon then asks before it removes them all; Cancel leaves Remove mode', async (t) => {
  const h = await twoRuns(t);
  $('[data-runs-action="remove"]').click();
  await nextTick();
  $('[data-runs-action="cancel"]').click();
  await nextTick();
  assert.equal(Boolean($('[data-runs-selecting]')), false);
  assert.equal($$('[data-run-tick]').length, 0);
  assert.equal($$('.workflow-runs__status').length, 2, 'the status ticks are back');

  $('[data-runs-action="remove"]').click();
  await nextTick();
  $('[data-runs-action="select-all"]').click();
  await nextTick();
  assert.equal($$('[data-run-tick]').filter((box) => box.checked).length, 2, 'every row ticked');
  assert.equal(text($('[data-runs-action="select-all"]')), 'Deselect all');
  assert.equal(text($('[data-runs-selected]')), '2 of 2 selected');
  $('[data-runs-action="select-all"]').click();
  await nextTick();
  assert.equal($$('[data-run-tick]').filter((box) => box.checked).length, 0, 'Deselect all clears them');
  assert.equal(text($('[data-runs-action="select-all"]')), 'Select all');
  $('[data-runs-action="select-all"]').click();
  await nextTick();
  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  assert.match(text($('[data-runs-ask]')), /^Remove 2 runs\?/);
  assert.match(text($('[data-runs-ask]')), /Drawn areas stay\./);
  $('[data-runs-action="confirm-remove"]').click();
  await nextTick();
  assert.equal(h.store.runs.length, 0);
});

test('a row opens its run and frames the camera; “‹ All runs” goes back, and no lone × shows', async (t) => {
  const h = await twoRuns(t);
  $(`[data-list-key="${h.passRun.runId}"] [data-run-open]`).click();
  await nextTick();
  assert.equal(h.store.selectedRunId, h.passRun.runId);
  assert.deepEqual(h.framed, [h.passRun.runId]);
  assert.equal(Boolean($('.workflow-runs .context-list-card__close')), false);
  const back = $('[data-run-action="back"]');
  assert.match(text(back), /All runs/);
  assert.equal(back.querySelector('.material-symbols-outlined')?.textContent.trim(), 'chevron_left', 'a Material Symbol, not a text arrow');
  assert.equal(text(back).includes('‹'), false);
  back.click();
  await nextTick();
  assert.equal(h.store.selectedRunId, null);
});

test('one run: Run again, Edit, map visibility and Remove under its name; its settings in words; the next pass', async (t) => {
  const h = await twoRuns(t);
  h.store.select(h.passRun.runId);
  await nextTick();
  assert.match(text($('.run-detail__title')), /Area 3 · Imaging passes/);
  assert.equal(Boolean($('.run-detail__scope')), false, 'settings fold into the Steps row');
  const again = $('.run-detail__actions [data-run-action="again"]');
  assert.equal(Boolean(again), true);
  assert.deepEqual(
    $$('.run-detail__actions [data-run-action]').map((el) => el.dataset.runAction),
    ['again', 'edit', 'overlays', 'clear'],
  );
  // The toggle keeps its accessible name when the map changes.
  assert.equal(text($('[data-run-action="overlays"]')), 'ON');
  assert.equal($('[data-run-action="overlays"]').getAttribute('aria-label'), 'Show on map');
  // Remove keeps the regular action style.
  assert.equal($('[data-run-action="clear"]').classList.contains('run-detail__action--danger'), false);
  const card = $('[data-run-next-pass]');
  assert.match(text(card), /Next pass/);
  assert.match(text(card), /SENTINEL-2C/);
  assert.match(text(card), /in 1 h 1\d min|in 1:1\d:\d\d|in 1 h/);
  $('[data-run-action="overlays"]').click();
  await nextTick();
  assert.equal(text($('[data-run-action="overlays"]')), 'OFF');
  assert.equal($('[data-run-action="overlays"]').getAttribute('aria-label'), 'Show on map');
});

test('a live run has the same buttons: Hide on map lets go of the map, Show on map takes it again', async (t) => {
  const h = await mount(t);
  const run = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: AREA }).run;
  await h.runs.done(run.runId);
  await nextTick();
  assert.equal(Boolean($('[data-stub-panel]')), true);
  assert.deepEqual(
    $$('.run-detail__actions [data-run-action]').map((el) => el.dataset.runAction),
    ['again', 'edit', 'overlays', 'clear'],
  );
  $('[data-run-action="overlays"]').click();
  await nextTick();
  assert.equal(h.runs.get(run.runId).liveOn, false);
  assert.equal(text($('[data-run-action="overlays"]')), 'OFF');
  $('[data-run-action="overlays"]').click();
  await h.runs.done(run.runId);
  await nextTick();
  assert.equal(h.runs.get(run.runId).liveOn, true);
});

test('Rename: the field holds the name, Enter keeps the new one, Esc leaves it as it was', async (t) => {
  const h = await twoRuns(t);
  h.store.select(h.passRun.runId);
  await nextTick();
  $('[data-run-action="rename"]').click();
  await nextTick();
  const field = $('.run-detail__rename input');
  assert.equal(field.value, 'Area 3 · Imaging passes');
  field.value = 'Port watch';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  assert.equal(h.runs.get(h.passRun.runId).name, 'Port watch');
  assert.match(text($('.run-detail__title')), /Port watch/);
  $('[data-run-action="rename"]').click();
  await nextTick();
  const again = $('.run-detail__rename input');
  again.value = 'Nope';
  again.dispatchEvent(new Event('input'));
  again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  assert.equal(h.runs.get(h.passRun.runId).name, 'Port watch');
  assert.equal(Boolean($('.run-detail__rename input')), false);
});

test('Rename: Enter that ends an IME composition leaves the field open', async (t) => {
  const h = await twoRuns(t);
  h.store.select(h.passRun.runId);
  await nextTick();
  $('[data-run-action="rename"]').click();
  await nextTick();
  const field = $('.run-detail__rename input');
  field.value = 'Port';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  await nextTick();
  assert.equal(Boolean($('.run-detail__rename input')), true);
  assert.equal(h.runs.get(h.passRun.runId).name, null);
});

test('one run: a warning stays on top; when it ran, its settings, its notes and its steps fold into the Steps row at the foot', async (t) => {
  const h = await twoRuns(t);
  h.store.select(h.passRun.runId);
  await nextTick();
  const detail = $('.run-detail');
  const warnings = $$('[data-run-warnings] .run-detail__note').map(text);
  assert.deepEqual(warnings, ['Orbits come from an older copy of the satellite catalog.']);
  const about = $('[data-run-about]');
  assert.equal(about.tagName, 'DETAILS');
  assert.equal(about.open, false, 'closed by default');
  assert.equal(detail.lastElementChild === about, true, 'at the foot');
  assert.equal(text(about.querySelector('summary .run-detail__steps-title')), 'Steps');
  assert.equal(Boolean(about.querySelector('summary .run-detail__steps-open')), true, 'the open box at its right');
  assert.match(text(about), /Ran .* · Area 3/);
  assert.match(text(about), /Settings Imaging, Hours ahead 24/);
  assert.deepEqual($$('[data-run-about] .run-detail__notes .run-detail__note').map(text), ['3 satellites have no sensor data and are left out.']);
  assert.equal(about.querySelector('.run-detail__steps')?.tagName, 'OL', 'the steps listed inside, not folded again');
  assert.equal($$('.run-detail > .run-detail__notes').length, 0, 'no notes above the answer but the warnings');
  // A live run has no notes, but its time and settings fold the same way.
  h.store.select(h.imagery.runId);
  await nextTick();
  assert.equal(text($('[data-run-about] .run-detail__steps-title')), 'Steps');
  assert.match(text($('[data-run-about]')), /Ran .* · Area 3/);
});

// An imported file's feature, and a run made on it (its scope names the area).
const EUROMAX = {
  id: 'import:i1:0',
  index: 0,
  kind: 'polygon',
  geometry: { type: 'Polygon', coordinates: [[[4.0, 51.9], [4.1, 51.9], [4.1, 52.0], [4.0, 51.9]]] },
  source: { importId: 'i1', name: 'ports.geojson' },
  properties: { name: 'Euromax terminal' },
};
const PORTS = { id: 'i1', name: 'ports.geojson', color: '#ff8a3d', visible: true, count: 1, features: [EUROMAX] };
const ON_EUROMAX = { ...AREA, name: 'Euromax terminal', drawn: false, areaId: 'import:i1:0' };

async function withAreaRun(t) {
  const h = await twoRuns(t);
  const display = useDisplayStore(h.pinia);
  display.publishGeoImport({ rows: [], hint: '', files: [PORTS] });
  const onArea = h.store.start({ workflowId: 'satellite_passes', params: { category: 'imaging', hoursAhead: 24 }, scope: ON_EUROMAX }).run;
  await h.runs.done(onArea.runId);
  h.store.select(null);
  await nextTick();
  return { ...h, display, onArea, areas: useAreasStore(h.pinia) };
}
const search = async (value) => {
  const field = $('[data-runs-search] input');
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await nextTick();
};

test('Runs search finds areas above runs', async (t) => {
  const h = await withAreaRun(t);
  await search('euromax');
  const areaRows = $$('[data-runs-area]');
  assert.equal(areaRows.length, 1);
  assert.match(text(areaRows[0]), /Euromax terminal/);
  assert.match(text($('[data-runs-areas]')), /Areas · 1/);
  const rows = $$('.workflow-runs [data-list-key]');
  assert.deepEqual(rows.map((row) => row.dataset.listKey), [h.onArea.runId]);
  assert.ok(areaRows[0].compareDocumentPosition(rows[0]) & Node.DOCUMENT_POSITION_FOLLOWING, 'areas come first');
  areaRows[0].click();
  await nextTick();
  assert.equal(h.areas.openId, 'import:i1:0');
  await search('nothing like it');
  assert.equal($$('[data-runs-area]').length, 0);
  assert.match(text($('.workflow-runs')), /No matching runs/);
});

test('a run’s place opens its area', async (t) => {
  const h = await withAreaRun(t);
  const link = $(`[data-list-key="${h.onArea.runId}"] .run-place-link`);
  assert.equal(text(link), 'Euromax terminal');
  assert.equal(link.style.getPropertyValue('--area-color'), '#ff8a3d');
  link.click();
  await nextTick();
  assert.equal(h.areas.openId, 'import:i1:0');
  assert.equal(h.store.selectedRunId, null, 'the row’s own open does not run');
  assert.deepEqual(h.framed, []);
  $(`[data-list-key="${h.onArea.runId}"] [data-run-open]`).click();
  await nextTick();
  assert.equal(h.store.selectedRunId, h.onArea.runId);
});

test('a removed area’s run shows its place as plain text', async (t) => {
  const h = await withAreaRun(t);
  h.display.publishGeoImport({ rows: [], hint: '', files: [] });
  await nextTick();
  const row = $(`[data-list-key="${h.onArea.runId}"]`);
  assert.equal(Boolean(row.querySelector('.run-place-link')), false);
  assert.match(text(row), /Euromax terminal · Imaging passes/);
});

test('Select all during a search ticks only the runs it shows, and Remove removes only those', async (t) => {
  const h = await twoRuns(t);
  await search('passes');
  assert.deepEqual(
    $$('.workflow-runs [data-list-key]').map((row) => row.dataset.listKey),
    [h.passRun.runId],
  );
  $('[data-runs-action="remove"]').click();
  await nextTick();
  $('[data-runs-action="select-all"]').click();
  await nextTick();
  assert.equal(text($('[data-runs-action="select-all"]')), 'Deselect all');
  assert.equal(text($('[data-runs-selected]')), '1 of 1 selected');
  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  assert.match(text($('[data-runs-ask]')), /^Remove 1 run\?/);
  $('[data-runs-action="confirm-remove"]').click();
  await nextTick();
  assert.deepEqual(
    h.store.runs.map((run) => run.runId),
    [h.imagery.runId],
    'the run the search hid stays',
  );
});

test('Select all is disabled when the search matches no run', async (t) => {
  await twoRuns(t);
  $('[data-runs-action="remove"]').click();
  await nextTick();
  await search('nothing like it');
  assert.equal($('[data-runs-action="select-all"]').disabled, true);
});

test('changing the ticks while Remove asks closes the question, so it never removes runs no longer ticked', async (t) => {
  const h = await twoRuns(t);
  $('[data-runs-action="remove"]').click();
  await nextTick();
  $(`[data-list-key="${h.passRun.runId}"] [data-run-open]`).click();
  await nextTick();
  $('[data-runs-action="remove-ticked"]').click();
  await nextTick();
  assert.match(text($('[data-runs-ask]')), /^Remove 1 run\?/);
  const tick = (runId) => $(`[data-list-key="${runId}"] [data-run-tick]`);
  assert.ok(tick(h.imagery.runId), 'the ticks stay while it asks');
  tick(h.passRun.runId).click();
  tick(h.imagery.runId).click();
  await nextTick();
  assert.equal(Boolean($('[data-runs-ask]')), false, 'the question about the old ticks is gone');
  assert.equal(h.store.runs.length, 2, 'nothing removed');
});

test('Setup moved to another place drops the old place’s Run anyway', async (t) => {
  const viewPlace = { key: 'view', label: 'This view', scope: VIEW };
  const selectedPlace = {
    key: 'selected',
    label: 'Selected: Congress at 6th',
    scope: { kind: 'entity', layer: 'cctv', id: 'austin-1', position: { lat: 30.27, lon: -97.74 }, name: 'Congress at 6th' },
  };
  const ships = defineTool({
    name: 'find_ships',
    title: 'Ships',
    description: 'Finds ships.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: async () => ({ summary: 'Found 2', data: {} }),
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'slow',
    tool: 'find_ships',
    title: 'Slow',
    group: 'detect',
    appliesTo: { scopes: ['entity', 'scene'] },
    warning: () => ({ title: 'Slow', detail: 'It can take a minute or more.' }),
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [ships] }) });
  const store = useRunsStore(createPinia());
  let places = [viewPlace];
  store.connect({ runs, registry, scopes: () => places });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(store.$pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.openSetup('slow', { scopeKey: 'view' });
  await nextTick();
  $('.run-setup__form').dispatchEvent(new Event('submit', { cancelable: true }));
  await nextTick();
  assert.ok($('.run-setup__confirm'), 'Run anyway shows');
  places = [selectedPlace, viewPlace];
  assert.equal(store.openSetupOn('slow', 'selected'), true);
  await nextTick();
  await nextTick();
  const pending = Boolean($('.run-setup__confirm'));
  if (pending) $('[data-confirm-action="cancel"]').click();
  await nextTick();
  assert.equal($('.workflow-scope__select').value, 'selected');
  assert.equal(pending, false, 'the old place’s Run anyway goes');
  assert.equal(store.runs.length, 0);
});

test('one run: when it ran on the back line, LIVE before it only for its first 15 minutes, and where and how big under its name', async (t) => {
  const h = await mount(t);
  const run = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: VIEW }).run;
  await h.runs.done(run.runId);
  h.store.select(run.runId);
  await nextTick();
  const when = $('.run-detail__label-line [data-run-when]');
  assert.ok(when, 'on the line of ‹ All runs');
  assert.equal(Boolean(when.querySelector('[data-run-live]')), true, 'fresh: LIVE');
  assert.match(text(when), /^Live · \S/);
  assert.match(text($('[data-run-place]')), /^51\.50, 4\.50 · \d+ × 111 km$/);
  // No summary: nothing shown, but the live region stays and says "Done".
  const spoken = $('.run-detail__status');
  assert.ok(spoken?.classList.contains('run-detail__status--spoken'), 'no visible status line');
  assert.equal(spoken.getAttribute('aria-live'), 'polite');
  assert.equal(spoken.textContent.trim(), 'Done', 'a screen reader still hears the run finish');
  const passRun = h.store.start({ workflowId: 'satellite_passes', params: { category: 'imaging', hoursAhead: 24 }, scope: VIEW }).run;
  await h.runs.done(passRun.runId);
  h.store.select(passRun.runId);
  await nextTick();
  assert.equal(text($('.run-detail__status')), '2 passes', 'a summary still shows');
});

test('a live run that ran over 15 minutes ago keeps the map but reads only its time', async (t) => {
  const h = await mount(t, { now: () => Date.now() - 16 * 60_000 });
  const run = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: VIEW }).run;
  await h.runs.done(run.runId);
  assert.equal(Boolean(h.runs.get(run.runId).liveOn), true, 'still holds the map');
  h.store.select(null);
  await nextTick();
  assert.equal(Boolean($(`[data-list-key="${run.runId}"] [data-run-live]`)), false, 'no LIVE on its row');
  h.store.select(run.runId);
  await nextTick();
  assert.equal(Boolean($('[data-run-when] [data-run-live]')), false, 'no LIVE in its head');
  assert.ok(text($('[data-run-when]')).length > 0, 'its time stays');
});

test('a run whose drawn area changed says "Area modified, Run again", on its row too, and runs again on the area as it is now, in its place', async (t) => {
  const ring = (dx) => [[4.0 + dx, 51.9], [4.3 + dx, 51.9], [4.3 + dx, 52.0], [4.0 + dx, 51.9]];
  const shape = (dx) => ({
    ...AREA,
    positions: ring(dx).slice(0, 3).map(([lon, lat]) => ({ lat, lon })),
    markId: 'm1',
    areaId: 'drawn:m1',
    outline: { type: 'Polygon', coordinates: [ring(dx)] },
  });
  let current = shape(0);
  const options = () => [{ key: 'drawn', label: 'Drawn: Area 3', markId: 'm1', scope: current }];
  const h = await mount(t, { scopes: options });
  h.store.publishScopes(options());
  const params = { category: 'imaging', hoursAhead: 24 };
  const run = h.store.start({ workflowId: 'satellite_passes', params, scope: current }).run;
  await h.runs.done(run.runId);
  h.store.select(run.runId);
  await nextTick();
  assert.equal(Boolean($('[data-run-action="again-area"]')), false, 'the area is as it ran');

  current = shape(0.1);
  h.store.publishScopes(options());
  await nextTick();
  const flag = $('[data-run-action="again-area"]');
  assert.match(text(flag), /Area modified, Run again$/);
  h.store.select(null);
  await nextTick();
  const line = $(`[data-list-key="${run.runId}"] [data-run-line]`);
  assert.equal(text(line), 'Area modified, Run again');
  assert.equal(line.dataset.modified, 'true');

  h.store.select(run.runId);
  await nextTick();
  $('[data-run-action="again-area"]').click();
  await nextTick();
  assert.equal(h.runs.get(run.runId), null, 'the old run is replaced');
  const again = h.runs.list().find((r) => r.workflowId === 'satellite_passes');
  assert.deepEqual(again.resolvedInput.scope.outline, current.outline, 'on the area as it is now');
  assert.deepEqual(again.resolvedInput.params, params, 'with the same settings');
  await h.runs.done(again.runId);
  await nextTick();
  assert.equal(Boolean($('[data-run-action="again-area"]')), false, 'no flag on the new run');

  // A shape that is removed or hidden is not "modified".
  h.store.publishScopes([]);
  await nextTick();
  assert.equal(h.store.areaModified(again), false);
});

// A drawn area m1 and its options; `move(dx)` moves it as a reshape would.
function movableArea() {
  const ring = (dx) => [[4.0 + dx, 51.9], [4.3 + dx, 51.9], [4.3 + dx, 52.0], [4.0 + dx, 51.9]];
  const shape = (dx) => ({
    ...AREA,
    positions: ring(dx).slice(0, 3).map(([lon, lat]) => ({ lat, lon })),
    markId: 'm1',
    areaId: 'drawn:m1',
    outline: { type: 'Polygon', coordinates: [ring(dx)] },
  });
  const area = { current: shape(0), shape };
  area.options = () => [{ key: 'drawn', label: 'Drawn: Area 3', markId: 'm1', scope: area.current }];
  return area;
}

test('a row’s "Area modified, Run again" is its own button: pressing it runs again on the area as it is now, and does not open the old run', async (t) => {
  const area = movableArea();
  const h = await mount(t, { scopes: area.options });
  h.store.publishScopes(area.options());
  const params = { category: 'imaging', hoursAhead: 24 };
  const run = h.store.start({ workflowId: 'satellite_passes', params, scope: area.current }).run;
  await h.runs.done(run.runId);
  h.store.select(null);
  await nextTick();
  const row = () => $(`[data-list-key="${run.runId}"]`);
  assert.equal(row().querySelector('[data-run-action="again-area"]'), null, 'the area is as it ran');

  area.current = area.shape(0.1);
  h.store.publishScopes(area.options());
  await nextTick();
  const again = row().querySelector('[data-run-action="again-area"]');
  assert.ok(again, 'a button on the row');
  assert.equal(again.closest('[data-run-open]'), null, 'not inside the button that opens the run');
  assert.equal(again.tagName, 'BUTTON');
  assert.equal(text(again), 'Area modified, Run again');
  again.click();
  await nextTick();
  assert.equal(h.runs.get(run.runId), null, 'the old run is replaced');
  const fresh = h.runs.list().find((r) => r.workflowId === 'satellite_passes');
  assert.equal(h.store.selectedRunId, fresh.runId, 'the new run opens, as Run again on the card does');
  assert.deepEqual(fresh.resolvedInput.scope.outline, area.current.outline, 'on the area as it is now');
  assert.deepEqual(fresh.resolvedInput.params, params, 'with the same settings');
});

test('Show on a hidden live run whose area changed takes the map again as the same run, on the area it ran on', async (t) => {
  const area = movableArea();
  const h = await mount(t, { scopes: area.options });
  h.store.publishScopes(area.options());
  const run = h.store.start({ workflowId: 'recent_imagery', params: {}, scope: area.current }).run;
  await h.runs.done(run.runId);
  h.store.toggleOnMap(run.runId);
  assert.equal(h.runs.get(run.runId).liveOn, false, 'hidden');
  area.current = area.shape(0.1);
  h.store.publishScopes(area.options());
  assert.equal(h.store.areaModified(h.runs.get(run.runId)), true);
  h.store.toggleOnMap(run.runId);
  await h.runs.done(run.runId).catch(() => {});
  await nextTick();
  assert.ok(h.runs.get(run.runId), 'the same run is kept');
  assert.equal(h.runs.get(run.runId).liveOn, true, 'and holds the map again');
  assert.deepEqual(h.runs.get(run.runId).resolvedInput.scope.outline, area.shape(0).outline, 'on the area it ran on');
});

test('a run over the full outline of an area is not "Area modified" because the map draws a simpler one', async (t) => {
  const area = movableArea();
  const h = await mount(t, { scopes: area.options });
  h.store.publishScopes(area.options());
  // As run_workflow gives an area it found: every point, the drawing fewer.
  const full = {
    ...area.current,
    outline: { type: 'Polygon', coordinates: [[[4.0, 51.9], [4.15, 51.899], [4.3, 51.9], [4.3, 52.0], [4.0, 51.9]]] },
    drawnKey: outlineKey(area.current),
  };
  const { run } = h.store.start({ workflowId: 'satellite_passes', params: { category: 'imaging', hoursAhead: 24 }, scope: full });
  await h.runs.done(run.runId);
  await nextTick();
  assert.equal(h.store.areaModified(h.runs.get(run.runId)), false);
  assert.equal(Boolean($('[data-run-action="again-area"]')), false);
  area.current = area.shape(0.1);
  h.store.publishScopes(area.options());
  assert.equal(h.store.areaModified(h.runs.get(run.runId)), true, 'moved since, it is');
});
