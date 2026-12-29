// src/ui/views/panels/RunsKeptLines.test.mjs — the lines that say which runs
// came back from the last visit: under the runs count while any kept run is
// hidden, in a kept run's detail (worded for what Run again finds), and the
// host's own note with its action.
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
  drawn: true,
};
const WORKFLOWS = ['recent_imagery', 'satellite_passes', 'satellite_pass', 'live_cameras', 'directions', 'fires_nearby'];
const Stub = { name: 'Stub', props: { run: Object, place: Object }, render: () => h('div') };

async function mount(t) {
  const starts = [];
  const sets = [];
  const registry = createWorkflowRegistry();
  for (const workflowId of WORKFLOWS) {
    registry.register({
      workflowId,
      title: workflowId,
      group: 'monitor',
      frame: 'place',
      appliesTo: { scopes: ['aoi', 'scene'] },
      live: { start: async () => (starts.push(workflowId), {}), stop() {}, panel: Stub },
    });
  }
  // Overlays as a set the test reads: shown until hidden.
  const shown = new Set();
  const artifacts = { set: (id, list) => sets.push([id, list]), show: (id) => (shown.add(id), 1), hide: (id) => shown.delete(id), shown: (id) => shown.has(id), clear: (id) => shown.delete(id) };
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }), artifacts });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [], frameRun() {} });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  // One finished run to copy, so each kept run is a plain record.
  const first = store.start({ workflowId: 'recent_imagery', params: {}, scope: AREA }).run;
  await runs.done(first.runId);
  const [base] = runs.keptRecords();
  store.clearAll();
  store.select(null);
  const keep = (workflowId, runId = `kept-${workflowId}`) => {
    runs.restore([{ ...base, runId, workflowId, createdAt: Date.now() - 3_600_000 }]);
    return runId;
  };
  return { store, runs, keep, starts, sets };
}

const $ = (selector) => document.querySelector(selector);
const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';

test('the last-visit line shows while a kept run is hidden, and goes when all are shown', async (t) => {
  const h = await mount(t);
  const id = h.keep('recent_imagery');
  await nextTick();
  assert.equal(text($('[data-runs-kept]')), 'From your last visit · hidden until you open one');
  assert.equal($(`[data-list-key="${id}"] .workflow-runs__row`).classList.contains('workflow-runs__row--kept'), true, 'dimmed');
  h.store.toggleOnMap(id);
  await nextTick();
  assert.equal($('[data-runs-kept]'), null);
  assert.equal($(`[data-list-key="${id}"] .workflow-runs__row`).classList.contains('workflow-runs__row--kept'), false);
});

const KEPT_LINES = [
  ['recent_imagery', 'Kept from your last visit · Run again for new days'],
  ['satellite_passes', 'Kept from your last visit · Run again for new passes'],
  ['satellite_pass', 'Kept from your last visit · Run again for new passes'],
  ['live_cameras', 'Kept from your last visit · Run again for new cameras'],
  ['directions', 'Kept from your last visit · Run again for a new route'],
  ['fires_nearby', 'Kept from your last visit · Run again for a new result'],
];
for (const [workflowId, line] of KEPT_LINES) {
  test(`a kept ${workflowId} run reads '${line}'`, async (t) => {
    const h = await mount(t);
    h.store.select(h.keep(workflowId));
    await nextTick();
    assert.equal(text($('[data-run-kept]')), line);
  });
}

test('the kept line sits under the place line and above the action buttons', async (t) => {
  const h = await mount(t);
  h.store.select(h.keep('recent_imagery'));
  await nextTick();
  const kept = $('[data-run-kept]');
  const actions = $('.run-detail__actions');
  assert.ok(kept && actions);
  assert.ok(kept.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING, 'kept line comes first');
  const place = $('[data-run-place]');
  if (place) assert.ok(place.compareDocumentPosition(kept) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the place line');
});

test('the Show on map of a kept live run is on while its kept result is shown, off once hidden', async (t) => {
  const h = await mount(t);
  const id = h.keep('recent_imagery');
  h.store.select(id);
  await nextTick();
  assert.equal(h.runs.get(id).artifactsShown, true);
  assert.equal($('[data-run-action="overlays"]').getAttribute('aria-pressed'), 'true');
  h.store.toggleOnMap(id);
  await nextTick();
  assert.equal($('[data-run-action="overlays"]').getAttribute('aria-pressed'), 'false');
});

test('a run that is not kept has no kept line', async (t) => {
  const h = await mount(t);
  const run = h.store.start({ workflowId: 'directions', params: {}, scope: AREA }).run;
  await h.runs.done(run.runId);
  await nextTick();
  assert.equal($('[data-run-kept]'), null);
  assert.equal($('[data-runs-kept]'), null);
});

test('a kept live run has no LIVE badge, once opened and shown on the map', async (t) => {
  const h = await mount(t);
  const id = h.keep('recent_imagery');
  h.store.select(id);
  await nextTick();
  assert.equal(h.runs.get(id).artifactsShown, true, 'it shows on the map');
  assert.equal($('.run-detail [data-run-live]'), null);
  assert.ok(text($('[data-run-when]')).length > 0, 'its date and time stay');
});

test('the host note shows its text and runs its action', async (t) => {
  const h = await mount(t);
  h.keep('recent_imagery');
  let ran = 0;
  h.store.hostNote = { text: 'Kept in this browser · ', action: { label: 'Sign in to keep them on your account', run: () => ran++ } };
  await nextTick();
  assert.match(text($('[data-runs-note]')), /^Kept in this browser · Sign in to keep them on your account$/);
  $('[data-runs-note] [data-runs-note-action]').click();
  assert.equal(ran, 1);
  h.store.hostNote = { text: 'Only text' };
  await nextTick();
  assert.equal($('[data-runs-note-action]'), null);
});

test('the host note shows when no run came back, with no run count or Remove', async (t) => {
  const h = await mount(t);
  assert.equal(h.runs.list().length, 0);
  let ran = 0;
  h.store.hostNote = { text: 'Your saved runs could not be restored. ', action: { label: 'Try again', run: () => ran++ } };
  await nextTick();
  assert.match(text($('[data-runs-note]')), /^Your saved runs could not be restored\. Try again$/);
  assert.equal($('[data-runs-summary]'), null);
  assert.equal($('[data-runs-action="remove"]'), null);
  $('[data-runs-note] [data-runs-note-action]').click();
  assert.equal(ran, 1);
});

test('opening a hidden kept tool run draws its artifacts, as Show does', async (t) => {
  const h = await mount(t);
  const id = h.keep('satellite_passes');
  h.store.select(id);
  await nextTick();
  assert.equal(h.runs.get(id).artifactsShown, true);
  assert.equal(h.sets.some(([runId]) => runId === id), true, 'its artifacts were handed over');
});

test('opening a kept live run draws its kept view and never starts or searches', async (t) => {
  const h = await mount(t);
  const id = h.keep('directions');
  const before = h.starts.length;
  h.store.select(id);
  await nextTick();
  assert.equal(h.runs.get(id).artifactsShown, true);
  assert.equal(h.runs.get(id).liveOn, false);
  assert.equal(h.starts.length, before, 'live.start was not called');
});

test('the last-visit line goes after the last hidden kept run is opened', async (t) => {
  const h = await mount(t);
  const a = h.keep('recent_imagery', 'kept-a');
  const b = h.keep('directions', 'kept-b');
  await nextTick();
  h.store.select(a);
  h.store.select(null);
  await nextTick();
  assert.ok($('[data-runs-kept]'), 'one is still hidden');
  h.store.select(b);
  h.store.select(null);
  await nextTick();
  assert.equal($('[data-runs-kept]'), null);
});
