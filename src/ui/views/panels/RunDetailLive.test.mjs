// src/ui/views/panels/RunDetailLive.test.mjs — a live workflow's run in
// Context ▸ Runs: its own results panel in place of the evidence list, a
// Live tag while it holds the map, and the buttons every run has.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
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
};
const VIEW = {
  key: 'view',
  label: 'This view',
  scope: {
    kind: 'scene',
    bounds: { west: 4, south: 51, east: 5, north: 52 },
    name: 'This view',
  },
};

const StubPanel = {
  name: 'StubPanel',
  props: { run: Object, place: Object },
  render() {
    return h('div', { 'data-stub-panel': this.run.runId }, this.place?.label);
  },
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function mount(t, { start = async () => ({ summary: 'ok' }) } = {}) {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    section: 'imagery',
    appliesTo: { scopes: ['aoi', 'scene'] },
    controls: [
      {
        param: 'detail',
        kind: 'segmented',
        options: [{ value: 'auto' }, { value: '10m' }],
        default: 'auto',
      },
    ],
    live: { start: (context) => start(context), stop() {}, panel: StubPanel },
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const reopened = [];
  const starts = [];
  const spy = {
    ...runs,
    reopen: (runId) => {
      reopened.push(runId);
      return runs.reopen(runId);
    },
    start: (request) => {
      starts.push(request);
      return runs.start(request);
    },
  };
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs: spy, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  const run = runs.start({
    workflowId: 'recent_imagery',
    params: { detail: 'auto' },
    scope: AREA,
  });
  await runs.done(run.runId);
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.select(run.runId);
  await nextTick();
  return { store, runs, run, reopened, starts };
}

const $ = (selector) => document.querySelector(selector);

test('a live run shows its panel, Live, and the same buttons as any run', async (t) => {
  const { run } = await mount(t);
  const panel = $(`[data-stub-panel="${run.runId}"]`);
  assert.equal(Boolean(panel), true, 'the workflow’s own panel shows');
  assert.equal(panel.textContent, 'Area 3');
  assert.equal(Boolean($('.run-detail [data-run-live]')), true);
  assert.equal(Boolean($('[data-run-action="edit"]')), true);
  assert.equal(Boolean($('[data-run-action="clear"]')), true);
  for (const action of ['again', 'overlays'])
    assert.equal(Boolean($(`[data-run-action="${action}"]`)), true, action);
  assert.equal(Boolean($('[data-run-action="setup"]')), false);
});

test('Edit opens Setup on the run’s own place', async (t) => {
  const { store, run, starts } = await mount(t);
  $('[data-run-action="edit"]').click();
  await nextTick();
  assert.equal(store.setupWorkflowId, 'recent_imagery');
  assert.equal(store.scopeOptions[0].key, 'given');
  assert.equal(store.scopeOptions[0].label, 'Area 3');
  assert.equal(store.editingRunId, run.runId);
  $('#workflow-setup-recent_imagery').dispatchEvent(
    new Event('submit', { cancelable: true }),
  );
  await nextTick();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].replaces, run.runId);
  assert.deepEqual(starts[0].scope, AREA);
  assert.equal(store.editingRunId, null);
});

test('selecting a not-live live run reopens it', async (t) => {
  const { store, runs, run, reopened } = await mount(t);
  store.select(null);
  store.select(run.runId);
  assert.deepEqual(reopened, [], 'a run that holds the map is not reopened');
  runs.release('recent_imagery');
  store.select(null);
  store.select(run.runId);
  assert.deepEqual(reopened, [run.runId]);
  await tick();
  assert.equal(runs.get(run.runId).liveOn, true);
});

test('startOn runs at once on a listed place with Setup’s last settings', async (t) => {
  const { store, starts } = await mount(t);
  assert.equal(store.startOn('recent_imagery', 'nowhere'), null);
  assert.equal(store.startWith('no_such_workflow', VIEW.scope), null);
  const { run } = store.startOn('recent_imagery', 'view', { pick: 1 });
  assert.equal(Boolean(run), true);
  const request = starts.at(-1);
  assert.deepEqual(request.scope, VIEW.scope);
  assert.deepEqual(request.params, { detail: 'auto', pick: 1 });
  assert.equal(store.selectedRunId, run.runId, 'Context shows the run');
});

test("a run's head reads like Inspect: All runs and Live on one label line, then the title with Rename as an icon", async (t) => {
  await mount(t);
  const line = $('.run-detail__label-line');
  assert.equal(Boolean(line?.querySelector('[data-run-action="back"]')), true);
  assert.equal(Boolean(line?.querySelector('[data-run-live]')), true);
  assert.equal(Boolean($('.run-detail__status [data-run-live]')), false);
  const rename = $('.run-detail__head-row [data-run-action="rename"]');
  assert.equal(rename.getAttribute('aria-label'), 'Rename this run');
  assert.equal(Boolean(rename.querySelector('.ui-icon')), true);
  assert.equal(rename.textContent.includes('Rename'), false, 'an icon, not a word');
});

test('a Run again that fails says so in the run, keeps the earlier result, and is not tried again on open', async (t) => {
  let refuse = false;
  const { store, runs, run, reopened } = await mount(t, {
    start: async () => (refuse ? { refused: 'No route found' } : { summary: 'ok' }),
  });
  runs.release('recent_imagery');
  const { endedAt } = runs.get(run.runId);
  refuse = true;
  $('[data-run-action="again"]').click();
  await runs.done(run.runId);
  await nextTick();
  const line = $('.run-detail__status');
  assert.equal(line.dataset.status, 'failed');
  assert.match(line.textContent, /Run again failed · No route found/);
  const [kept] = runs.keptRecords();
  assert.equal(kept.status, 'succeeded');
  assert.equal(kept.endedAt, endedAt);
  assert.equal(kept.rerunError, null);
  // A refused rerun would be refused again: opening the run does not retry.
  const before = reopened.length;
  store.select(null);
  store.select(run.runId);
  assert.equal(reopened.length, before);
});
