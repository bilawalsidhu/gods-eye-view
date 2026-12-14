// src/ui/views/panels/RunDetailActions.test.mjs — a run's actions as icons
// with captions on a line of their own under its name (Run again, Edit,
// Hide/Show, Remove; Cancel while it runs), and
// `live.mapToggle: false` taking Hide/Show away.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('a finished run shows Run again, Edit and Remove as icons with captions under the name', async (t) => {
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

test('the name and its pencil share one box, the place line and the actions under it; renaming, the field takes its place', async (t) => {
  await mount(t);
  const row = $('.run-detail__head-row');
  assert.deepEqual(
    [...row.children].map((el) => el.className.split(' ')[0]),
    ['run-detail__name', 'run-detail__place', 'run-detail__actions'],
  );
  assert.ok($('.run-detail__name .run-detail__title'));
  assert.ok($('.run-detail__name [data-run-action="rename"]'));
  $('[data-run-action="rename"]').click();
  await nextTick();
  assert.deepEqual(
    [...row.children].map((el) => el.className.split(' ')[0]),
    ['run-detail__rename', 'run-detail__place', 'run-detail__actions'],
  );
});

// A layout engine is not available here, so the rules that keep the title
// readable in Context's 290px card are checked as written; the browser check
// measured them with the longest shipped captions (es, de, ru).
test('the actions take a line of their own under the name, sharing its width', () => {
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  const rule = (selector) => {
    const at = css.indexOf(`\n${selector} {`);
    assert.notEqual(at, -1, selector);
    return css.slice(at, css.indexOf('}', at));
  };
  assert.match(rule('.run-detail__head-row'), /flex-wrap: wrap;/);
  assert.match(rule('.run-detail__name'), /flex: 1 1 10rem;/);
  assert.match(rule('.run-detail__name'), /min-width: 0;/);
  assert.doesNotMatch(rule('.run-detail__actions'), /flex: none;/);
  assert.match(rule('.run-detail__actions'), /flex: 1 0 100%;/);
  assert.match(rule('.run-detail__actions'), /justify-content: space-between;/);
  assert.match(rule('.run-detail__action'), /flex: 1 1 0;/);
  // The field takes the name's size, so the actions stay put when it closes.
  assert.match(rule('.run-detail__rename'), /flex: 1 1 10rem;/);
  assert.doesNotMatch(rule('.run-detail__caption'), /nowrap/);
});

test('the head’s time has a class of its own, so an evidence item’s time line keeps its look', () => {
  const vue = readFileSync(new URL('./RunDetail.vue', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  assert.match(vue, /<span class="run-detail__ran" data-run-when>/);
  assert.match(css, /\n\.run-detail__ran \{[^}]*font-size: 9px;/);
  assert.doesNotMatch(css, /\n\.run-detail__when \{[^}]*font-size: 9px;/, 'the list time line is not the head’s 9px capitals');
});

test('in right-to-left text the Steps chevron points the reading way, and down when open', () => {
  const css = readFileSync(new URL('../../styles/rtl.css', import.meta.url), 'utf8');
  assert.match(css, /html\[dir='rtl'\] \.run-detail__steps-open \.ui-icon \{\s*transform: scaleX\(-1\);/);
  assert.match(css, /html\[dir='rtl'\] \.run-detail__steps-row\[open\] \.run-detail__steps-open \{\s*transform: rotate\(-90deg\);/);
});
