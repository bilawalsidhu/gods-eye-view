// Context ▸ Runs: analysis runs (src/workflows/) as a tab of their own.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { usePinnedStore } from './stores/pinned.js';
import { useRunsStore } from './stores/runs.js';
import { resetContextLists } from './contextLists.js';
import { composeCatalog, defineTool } from '../tools/catalog.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { createRuns } from '../workflows/runs.js';

const settle = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};

function fixture(t) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });
  resetContextLists();
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  const cards = useEntityCardStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const reveals = [];
  const owner = chrome.connect({ reveal: (id) => reveals.push(id) });
  const manager = {
    layers: new Map(),
    isEnabled: () => false,
    getAll: () => [],
    subscribe: () => () => {},
  };
  cards.connect({
    dataManager: () => manager,
    regionalBrief: async () => null,
    previews: () => null,
    canFollow: () => false,
    follow() {},
    flyTo() {},
    ask() {},
  });
  const pending = [];
  const tool = defineTool({
    name: 'find_cctv_cameras',
    title: 'Public cameras in an area',
    description: 'Cameras.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: () => new Promise((resolve) => pending.push(resolve)),
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'live_cameras',
    tool: 'find_cctv_cameras',
    title: 'Live cameras here',
    group: 'verify',
    appliesTo: { scopes: ['scene', 'entity'] },
  });
  const drawn = [];
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [tool] }),
    artifacts: createRunArtifacts({
      apply: (artifact) => {
        drawn.push(artifact);
        return () => drawn.splice(drawn.indexOf(artifact), 1);
      },
    }),
  });
  const flown = [];
  const opened = [];
  const store = useRunsStore(pinia);
  store.connect({
    runs,
    registry,
    flyTo: (at) => flown.push(at),
    open: (target) => opened.push(target),
  });
  t.after(() => {
    store.connect(null);
    cards.connect(null);
    chrome.detach(owner);
    app.unmount();
    resetContextLists();
    globalThis.fetch = realFetch;
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  const $ = (selector) => document.querySelector(selector);
  const tabs = () =>
    [
      ...document.querySelectorAll(
        '#context-body > [role="tablist"] [role="tab"]',
      ),
    ].map((tab) => tab.id);
  const selected = () =>
    document.querySelector(
      '#context-body > [role="tablist"] [aria-selected="true"]',
    )?.id;
  return {
    $,
    tabs,
    selected,
    store,
    pinia,
    pending,
    drawn,
    flown,
    opened,
    reveals,
  };
}

const view = {
  kind: 'scene',
  name: 'This view',
  bounds: { west: -98, south: 30, east: -97, north: 31 },
};

const answer = {
  summary: '1 public camera in this view.',
  data: {
    evidence: [
      {
        label: 'Congress at 6th',
        detail: 'Austin',
        at: { lat: 30.27, lon: -97.74 },
        open: { layerId: 'cctv', id: 'austin-1' },
      },
    ],
    fallbacks: [
      {
        text: 'Showing the nearest {returned} of {total} cameras.',
        values: { returned: 1, total: 4 },
      },
    ],
    artifacts: [
      {
        kind: 'marker',
        position: { lat: 30.27, lon: -97.74 },
        label: 'Congress at 6th',
      },
    ],
  },
};

test('the Runs tab appears with the first run, and a start shows that run in Context', async (t) => {
  const f = fixture(t);
  await settle();
  assert.deepEqual(f.tabs(), [], 'one tab: no tab row');
  const { run } = f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  assert.deepEqual(f.tabs(), ['context-tab-inspect', 'context-tab-runs']);
  assert.equal(f.selected(), 'context-tab-runs');
  assert.equal(f.$('#context-tab-runs').textContent.trim(), 'Runs · 1');
  assert.deepEqual(
    f.reveals,
    ['global-context-panel'],
    'the phone sheet opens',
  );
  assert.equal(f.$('.run-detail').dataset.run, run.runId);
  assert.equal(f.$('.run-detail__status').textContent.trim(), 'Running');
  f.pending[0](answer);
  await settle();
  assert.equal(
    f.$('.run-detail__status').textContent.trim(),
    '1 public camera in this view.',
  );
  assert.equal(
    f.$('.run-detail__note').textContent.trim(),
    'Showing the nearest 1 of 4 cameras.',
  );
  assert.equal(f.drawn.length, 1, 'its marker is on the map');
});

test('evidence flies the camera and opens its item; the overlay toggle hides and shows the markers', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.pending[0](answer);
  await settle();
  f.$('[data-run-action="fly"]').click();
  f.$('[data-run-action="open"]').click();
  assert.deepEqual(f.flown, [{ lat: 30.27, lon: -97.74 }]);
  assert.deepEqual(f.opened, [{ layerId: 'cctv', id: 'austin-1' }]);
  const toggle = f.$('[data-run-action="overlays"]');
  assert.equal(toggle.textContent.trim(), 'Hide on map');
  toggle.click();
  await settle();
  assert.equal(f.drawn.length, 0);
  assert.equal(
    f.$('[data-run-action="overlays"]').textContent.trim(),
    'Show on map',
  );
  f.$('[data-run-action="overlays"]').click();
  await settle();
  assert.equal(f.drawn.length, 1);
});

test('Inspect leaves Runs, the tab brings it back, and removing the last run takes the tab away', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.pending[0](answer);
  await settle();
  f.$('#context-tab-inspect').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-inspect');
  assert.equal(f.$('.run-detail'), null);
  f.$('#context-tab-runs').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  assert.ok(f.$('.run-detail'), 'the run picked before is still open');
  f.$('[data-run-action="clear"]').click();
  await settle();
  assert.deepEqual(f.tabs(), []);
  assert.equal(f.drawn.length, 0, 'its marker went with it');
});

test('a pick that shows Inspect leaves Runs', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  usePinnedStore(f.pinia).show('inspect');
  await settle();
  assert.equal(f.selected(), 'context-tab-inspect');
});

test('a running run can be cancelled from its detail', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.$('[data-run-action="cancel"]').click();
  await settle();
  assert.equal(f.$('.run-detail__status').textContent.trim(), 'Cancelled');
  assert.equal(f.$('[data-run-action="cancel"]'), null);
});
