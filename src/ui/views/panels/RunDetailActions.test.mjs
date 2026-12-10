// src/ui/views/panels/RunDetailActions.test.mjs — a run's actions as icons
// with captions beside its title (Run again, Edit, Hide/Show, Remove; Cancel
// while it runs), and `live.mapToggle: false` taking Hide/Show away.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog } from '../../../tools/catalog.js';
import { t as tr } from '../../../i18n/index.js';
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
  scope: { kind: 'scene', bounds: { west: 4, south: 51, east: 5, north: 52 }, name: 'This view' },
};
const Stub = { name: 'Stub', props: { run: Object, place: Object }, render: () => h('div') };

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const order = () => $$('.run-detail__head-row [data-run-action]').map((el) => el.dataset.runAction);

/** One finished run of a live workflow, its card open. `start` may hold the run. */
async function mount(t, { mapToggle, hold = false } = {}) {
  const registry = createWorkflowRegistry();
  const state = { hold };
  let release = () => {};
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    section: 'imagery',
    appliesTo: { scopes: ['aoi', 'scene'] },
    live: {
      start: () =>
        state.hold ? new Promise((resolve) => (release = () => resolve({ summary: 'ok' }))) : Promise.resolve({ summary: 'ok' }),
      stop() {},
      panel: Stub,
      ...(mapToggle === undefined ? {} : { mapToggle }),
    },
  });
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [VIEW] });
  t.after(() => store.connect(null));
  const run = runs.start({ workflowId: 'recent_imagery', params: {}, scope: AREA });
  if (!state.hold) await runs.done(run.runId);
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  store.select(run.runId);
  await nextTick();
  return { store, runs, run, state, release: () => release() };
}

test('a finished run shows Run again, Edit and Remove as icons with captions beside the title', async (t) => {
  await mount(t);
  assert.equal(Boolean($('.run-detail__buttons')), false, 'no row of its own below the title');
  assert.deepEqual(order(), ['rename', 'again', 'edit', 'overlays', 'clear']);
  const captions = { again: 'Run again', edit: 'Edit', clear: 'Remove' };
  for (const [action, word] of Object.entries(captions)) {
    const button = $(`.run-detail__head-row [data-run-action="${action}"]`);
    assert.equal(button.querySelectorAll('.material-symbols-outlined').length, 1, `${action} icon`);
    assert.equal(text(button.querySelector('.run-detail__caption')), tr(word));
  }
});

test("an active run shows Cancel in Run again's place", async (t) => {
  const h = await mount(t, { hold: true });
  assert.equal(h.runs.get(h.run.runId).status === 'running' || h.runs.get(h.run.runId).status === 'queued', true);
  assert.deepEqual(order(), ['rename', 'cancel', 'edit', 'overlays', 'clear']);
  assert.equal(text($('[data-run-action="cancel"] .run-detail__caption')), tr('Cancel'));
  assert.equal($('[data-run-action="cancel"] .material-symbols-outlined').textContent, 'close');
  assert.equal(Boolean($('[data-run-action="again"]')), false);
});

test('Hide/Show shows for a run with overlays and is hidden when live.mapToggle is false', async (t) => {
  await mount(t);
  const toggle = $('[data-run-action="overlays"]');
  assert.equal(text(toggle.querySelector('.run-detail__caption')), tr('Hide'));
  assert.equal(toggle.getAttribute('aria-label'), 'Hide on map');
  assert.equal(toggle.querySelector('.material-symbols-outlined').textContent, 'visibility');
  toggle.click();
  await nextTick();
  const shown = $('[data-run-action="overlays"]');
  assert.equal(text(shown.querySelector('.run-detail__caption')), tr('Show'));
  assert.equal(shown.querySelector('.material-symbols-outlined').textContent, 'visibility_off');
});

test('a workflow with live.mapToggle false has no Hide/Show action', async (t) => {
  await mount(t, { mapToggle: false });
  assert.deepEqual(order(), ['rename', 'again', 'edit', 'clear']);
  await mount(t, { mapToggle: true });
  assert.equal(order().includes('overlays'), true);
});

test('a busy workflow disables Run again but keeps its caption', async (t) => {
  const h = await mount(t);
  assert.equal($('[data-run-action="again"]').disabled, false);
  h.state.hold = true;
  h.runs.start({ workflowId: 'recent_imagery', params: {}, scope: VIEW.scope });
  h.store.select(h.run.runId);
  await nextTick();
  const again = $('[data-run-action="again"]');
  assert.equal(again.disabled, true);
  assert.equal(text(again.querySelector('.run-detail__caption')), tr('Run again'));
});
