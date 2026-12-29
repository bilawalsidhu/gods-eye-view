// Context ▸ Areas: drawn shapes and imported features as a tab of their
// own, beside Runs (src/ui/areaList.js, stores/areas.js).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import ContextView from './views/ContextView.vue';
import { useAreasStore } from './stores/areas.js';
import { useDisplayStore } from './stores/display.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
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
  const imaged = [];
  const store = useRunsStore(pinia);
  store.connect({
    runs,
    registry,
    flyTo: (at) => flown.push(at),
    framePath: (runId, index) => ({ lat: 30.5, lon: -97.5, rangeM: index + 1 }),
    showImagery: async (runId, index) => imaged.push(index) > 0,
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
    imaged,
    reveals,
    display: useDisplayStore(pinia),
    areas: useAreasStore(pinia),
  };
}

const view = {
  kind: 'scene',
  name: 'This view',
  bounds: { west: -98, south: 30, east: -97, north: 31 },
};
const mark = (id) => ({
  id,
  kind: 'area',
  title: id,
  color: 'primary',
  hidden: false,
  summary: { areaM2: 1000, centre: { lat: 1, lon: 2 } },
  // As Draw publishes a row (drawMarks.js presentDrawMarks).
  name: id,
  labels: {},
  actions: [],
});
const feature = (index) => ({
  id: `import:import-1:${index}`,
  index,
  kind: 'point',
  geometry: { type: 'Point', coordinates: [index, 0] },
  source: { importId: 'import-1', name: 'a.geojson' },
  properties: {},
});
const publishDraw = (f, marks) => f.display.publishDraw({ marks });
const publishImport = (f, features) =>
  f.display.publishGeoImport({
    rows: [],
    hint: '',
    files: features.length
      ? [
          {
            id: 'import-1',
            name: 'a.geojson',
            color: '#39d0ff',
            visible: true,
            count: features.length,
            features,
          },
        ]
      : [],
  });

test('the Areas tab shows while there are areas, or while Draw is on', async (t) => {
  const f = fixture(t);
  await settle();
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const runsOnly = ['context-tab-inspect', 'context-tab-runs'];
  const withAreas = [
    'context-tab-inspect',
    'context-tab-areas',
    'context-tab-runs',
  ];
  assert.deepEqual(f.tabs(), runsOnly);
  publishDraw(f, []);
  await settle();
  assert.deepEqual(
    f.tabs(),
    runsOnly,
    'Draw there but off, nothing drawn: no tab',
  );
  f.display.publishDraw({ active: true, marks: [] });
  await settle();
  assert.deepEqual(
    f.tabs(),
    withAreas,
    'Draw on: the tab is there for the new shape',
  );
  f.display.publishDraw({ active: false, marks: [mark('anno-1')] });
  await settle();
  assert.deepEqual(f.tabs(), withAreas, 'a shape keeps it');
  publishDraw(f, []);
  await settle();
  assert.deepEqual(f.tabs(), runsOnly, 'the last shape gone, it goes');
  publishImport(f, [feature(0)]);
  await settle();
  assert.deepEqual(f.tabs(), withAreas, 'an imported file keeps it');
  publishImport(f, []);
  await settle();
  assert.deepEqual(f.tabs(), runsOnly);
});

test('a file with nothing to list (a ground overlay only) keeps the tab, so it can be hidden or removed', async (t) => {
  const f = fixture(t);
  f.display.publishGeoImport({
    rows: [],
    hint: '',
    files: [
      {
        id: 'import-1',
        name: 'overlay.kmz',
        color: '#39d0ff',
        visible: true,
        count: 0,
        features: [],
      },
    ],
  });
  await settle();
  assert.ok(f.tabs().includes('context-tab-areas'));
  assert.equal(f.$('#context-tab-areas').textContent.trim(), 'Areas');
});

test('its label carries the count', async (t) => {
  const f = fixture(t);
  f.display.publishDraw({ active: true, marks: [] });
  await settle();
  assert.equal(f.$('#context-tab-areas').textContent.trim(), 'Areas');
  publishDraw(f, [mark('anno-1'), mark('anno-2')]);
  publishImport(f, [feature(0)]);
  await settle();
  assert.equal(f.$('#context-tab-areas').textContent.trim(), 'Areas · 3');
});

test('Areas and Runs leave each other', async (t) => {
  const f = fixture(t);
  publishDraw(f, [mark('anno-1')]);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  f.$('#context-tab-areas').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-areas');
  assert.equal(f.store.shown, false);
  assert.equal(f.areas.shown, true);
  assert.ok(f.$('.areas-panel'), 'the Areas panel shows');
  f.$('#context-tab-runs').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  assert.equal(f.areas.shown, false);
  f.$('#context-tab-areas').click();
  await settle();
  f.$('#context-tab-inspect').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-inspect');
  assert.equal(f.areas.shown, false);
});

test('arrow keys reach it', async (t) => {
  const f = fixture(t);
  publishDraw(f, [mark('anno-1')]);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const key = async (name) => {
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true }),
    );
    await settle();
  };
  f.$('#context-tab-inspect').focus();
  f.$('#context-tab-inspect').click();
  await settle();
  await key('ArrowRight');
  assert.equal(f.selected(), 'context-tab-areas');
  assert.equal(document.activeElement.id, 'context-tab-areas');
  await key('ArrowRight');
  assert.equal(f.selected(), 'context-tab-runs');
  await key('ArrowLeft');
  assert.equal(f.selected(), 'context-tab-areas');
});

test('focus returns to the tab strip when the tab goes', async (t) => {
  const f = fixture(t);
  publishDraw(f, [mark('anno-1')]);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.$('#context-tab-areas').click();
  await settle();
  f.$('#context-tab-areas').focus();
  f.display.draw = null;
  await settle();
  assert.equal(f.$('#context-tab-areas'), null);
  assert.ok(
    ['context-tab-inspect', 'context-tab-runs'].includes(
      document.activeElement.id,
    ),
    `focus is on ${document.activeElement.id}`,
  );
});

test('an area opened from the map brings Context forward on Areas, over Runs', async (t) => {
  const f = fixture(t);
  publishDraw(f, [mark('anno-1')]);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  const before = f.reveals.length;
  f.areas.openArea('drawn:anno-1');
  await settle();
  assert.equal(f.selected(), 'context-tab-areas');
  assert.equal(f.store.shown, false);
  assert.equal(f.reveals.length, before + 1, 'the phone sheet opens');
});

test("a host's attention shows as a dot on the Areas tab, said in its name", async (t) => {
  const f = fixture(t);
  publishDraw(f, [mark('anno-1')]);
  await settle();
  assert.equal(f.$('#context-tab-areas .context-tab__dot'), null);
  f.areas.setAttention(true);
  await settle();
  const tab = f.$('#context-tab-areas');
  assert.ok(tab.querySelector('.context-tab__dot'));
  assert.equal(
    tab.querySelector('.context-tab__dot').getAttribute('aria-hidden'),
    'true',
  );
  assert.equal(tab.getAttribute('aria-label'), 'Areas · 1, with something new');
  f.areas.setAttention(false);
  await settle();
  assert.equal(f.$('#context-tab-areas .context-tab__dot'), null);
  assert.equal(f.$('#context-tab-areas').getAttribute('aria-label'), null);
});

test('the Areas dot stays visible in a forced-colours (contrast) theme', () => {
  const css = readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /@media \(forced-colors: active\)\s*\{[^}]*\.context-tab__dot\s*\{[^}]*background:\s*CanvasText/,
  );
});
