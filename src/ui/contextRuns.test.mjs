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

// `openImpl`: what the host answers an Open with (tracking the item).
function fixture(t, openImpl = null) {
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
  // A pass search lays its results out as a pass list, as Imaging passes does.
  registry.register({
    workflowId: 'passes_here',
    tool: 'find_cctv_cameras',
    title: 'Passes here',
    group: 'verify',
    appliesTo: { scopes: ['scene', 'entity'] },
    collect: (result) => ({
      evidence: result?.data?.evidence ?? [],
      artifacts: [],
      layout: 'passList',
    }),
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
    open: (target) => (
      opened.push(target),
      openImpl ? openImpl(target) : undefined
    ),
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
    cards,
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
  assert.equal(
    toggle.querySelector('.run-detail__caption').textContent.trim(),
    'Hide',
  );
  toggle.click();
  await settle();
  assert.equal(f.drawn.length, 0);
  assert.equal(
    f.$('[data-run-action="overlays"] .run-detail__caption').textContent.trim(),
    'Show',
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

test('a host note brings the Runs tab with no run, and it goes with the note', async (t) => {
  const f = fixture(t);
  await settle();
  assert.deepEqual(f.tabs(), []);
  f.store.hostNote = { text: 'Your saved runs could not be restored.' };
  await settle();
  assert.deepEqual(f.tabs(), ['context-tab-inspect', 'context-tab-runs']);
  f.$('#context-tab-runs').click();
  await settle();
  assert.equal(
    f.$('[data-runs-note]').textContent.trim(),
    'Your saved runs could not be restored.',
  );
  f.store.hostNote = null;
  await settle();
  assert.deepEqual(f.tabs(), []);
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

test('evidence in sections reads under a heading each, and Path draws that item’s track with the overlays', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const track = [
    { lat: 30.0, lon: -98.2 },
    { lat: 30.5, lon: -97.5 },
    { lat: 31.0, lon: -96.8 },
  ];
  f.pending[0]({
    summary:
      '2 satellites pass over in the next 24 h; 1 passed in the last 24 h',
    data: {
      evidence: [
        {
          section: 'upcoming',
          label: 'SENTINEL-2A',
          detail: 'Peak 62°',
          track,
        },
        { section: 'upcoming', label: 'LANDSAT 9', detail: 'Peak 40°' },
        { section: 'recent', label: 'SENTINEL-2B', detail: 'Peak 55°', track },
      ],
      artifacts: [],
    },
  });
  await settle();
  const headings = [...document.querySelectorAll('.run-detail__section')].map(
    (h) => h.textContent.trim(),
  );
  assert.deepEqual(headings, ['Coming up · 2', 'Recent · 1']);
  const lists = [...document.querySelectorAll('.run-detail__evidence')];
  assert.deepEqual(
    lists.map((list) => list.querySelectorAll('.run-detail__item').length),
    [2, 1],
  );
  const paths = () => [
    ...document.querySelectorAll('[data-run-action="path"]'),
  ];
  assert.equal(paths().length, 2, 'only items with a track have Path');
  assert.equal(f.drawn.length, 0);
  paths()[0].click();
  await settle();
  assert.equal(f.drawn.length, 1);
  assert.equal(f.drawn[0].kind, 'track');
  assert.deepEqual(
    f.flown,
    [{ lat: 30.5, lon: -97.5, rangeM: 1 }],
    'the camera frames the place with the path',
  );
  assert.deepEqual(f.drawn[0].positions, track);
  assert.equal(paths()[0].getAttribute('aria-pressed'), 'true');
  assert.equal(paths()[1].getAttribute('aria-pressed'), 'false');
  paths()[0].click();
  await settle();
  assert.equal(f.drawn.length, 0, 'pressing it again takes the path away');
  assert.equal(f.flown.length, 1, 'and leaves the camera where it is');
  assert.equal(paths()[0].getAttribute('aria-pressed'), 'false');
});

test('a pass row counts down to its start, shows what is left while it lasts, then its age', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  f.pending[0]({
    summary: 'Passes.',
    data: {
      evidence: [
        {
          section: 'upcoming',
          label: 'SENTINEL-2A',
          time: iso(now - 60_000),
          window: { from: iso(now - 60_000), to: iso(now + 600_000) },
        },
        {
          section: 'recent',
          label: 'LANDSAT 9',
          time: iso(now - 3 * 3_600_000),
          window: {
            from: iso(now - 3 * 3_600_000 - 30_000),
            to: iso(now - 3 * 3_600_000),
          },
        },
      ],
      artifacts: [],
    },
  });
  await settle();
  // The next-pass card on top counts down too; the rows follow it.
  const card = document.querySelector('[data-run-next-pass]');
  assert.match(card.textContent, /Up now · (9|10):\d\d left/);
  const counts = [
    ...document.querySelectorAll('.run-detail__countdown'),
  ].filter((el) => !el.closest('[data-run-next-pass]'));
  assert.match(counts[0].textContent, /^Up now · (9|10):\d\d left$/);
  assert.ok(counts[0].classList.contains('run-detail__countdown--now'));
  assert.equal(counts[1].textContent, '3 h ago');
  assert.equal(
    counts[1].classList.contains('run-detail__countdown--now'),
    false,
  );
});

test('a past pass with an open archive offers Image, which shows that day in Recent Imagery', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.pending[0]({
    summary: 'Passes.',
    data: {
      evidence: [
        { section: 'recent', label: 'ICEYE-X37' },
        {
          section: 'recent',
          label: 'SENTINEL-2B',
          imagery: { satellite: 'S2B', day: '2026-12-06' },
        },
      ],
      artifacts: [],
    },
  });
  await settle();
  const buttons = [...document.querySelectorAll('[data-run-action="imagery"]')];
  assert.equal(buttons.length, 1, 'only the pass with an archive has Image');
  assert.match(buttons[0].title, /SENTINEL-2B took on 2026-12-06/);
  buttons[0].click();
  await settle();
  assert.deepEqual(f.imaged, [1], 'the store asks the host for that item');
  assert.equal(
    f.selected(),
    'context-tab-inspect',
    'Context turns to Inspect, where Recent Imagery lists its days',
  );
});

test('Open on a pass turns Context to the satellite’s card, which leads back to the run', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'passes_here', scope: view });
  await settle();
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  f.pending[0]({
    summary: 'Passes.',
    data: {
      evidence: [
        {
          section: 'upcoming',
          label: 'METOP-B',
          time: iso(now + 600_000),
          window: { from: iso(now + 600_000), to: iso(now + 1_200_000) },
          open: { layerId: 'satellites', id: '38771' },
          pass: {
            peak: iso(now + 900_000),
            set: iso(now + 1_200_000),
            maxDeg: 64,
            riseDir: 'N',
            setDir: 'S',
          },
        },
      ],
      artifacts: [],
    },
  });
  await settle();
  const runId = f.store.selectedRunId;
  assert.ok(runId, 'the run’s detail shows');
  f.$('[data-run-passes] [data-run-action="open"]').click();
  await settle();
  assert.deepEqual(f.opened, [{ layerId: 'satellites', id: '38771' }]);
  assert.equal(f.selected(), 'context-tab-inspect', 'Context turns to Inspect');
  // The app opens the satellite's card as it follows it.
  f.cards.select({
    layerId: 'satellites',
    id: '38771',
    record: { id: '38771', name: 'METOP-B' },
  });
  await settle();
  const back = f.$('[data-entity-action="back-to-run"]');
  assert.ok(back, 'the satellite’s card offers the way back');
  assert.equal(
    back.textContent.trim(),
    'chevron_leftBack to the run',
    'the arrow glyph, then the words',
  );
  back.click();
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  assert.equal(f.store.selectedRunId, runId, 'on the same run’s detail');
  // Another item's card does not offer it.
  f.cards.select({
    layerId: 'satellites',
    id: '25544',
    record: { id: '25544', name: 'ISS' },
  });
  await settle();
  assert.equal(f.$('[data-entity-action="back-to-run"]'), null);
});

test('Open on a camera in a run keeps Context on the run', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  f.pending[0](answer);
  await settle();
  f.$('[data-run-action="open"]').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
});

test('a constellation’s passes fold under its name until it is opened, and Path still draws the right one', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const track = [
    { lat: 30.0, lon: -98.2 },
    { lat: 31.0, lon: -96.8 },
  ];
  f.pending[0]({
    summary: 'Passes.',
    data: {
      evidence: [
        { section: 'upcoming', label: 'CSG-3', group: 'COSMO-SkyMed', track },
        { section: 'upcoming', label: 'CSG-1', group: 'COSMO-SkyMed', track },
        { section: 'upcoming', label: 'ICEYE-X65', group: 'ICEYE', track },
        { section: 'upcoming', label: 'NONAME-1' },
      ],
      artifacts: [],
    },
  });
  await settle();
  const labels = () =>
    [...document.querySelectorAll('.run-detail__item .run-detail__label')].map(
      (node) => node.textContent.trim(),
    );
  const toggles = () => [
    ...document.querySelectorAll('[data-run-action="group"]'),
  ];
  // Only a constellation with two or more passes folds.
  assert.equal(toggles().length, 1);
  assert.match(toggles()[0].textContent, /COSMO-SkyMed\s*2 satellites/);
  assert.equal(toggles()[0].getAttribute('aria-expanded'), 'false');
  assert.deepEqual(labels(), ['CSG-3', 'ICEYE-X65', 'NONAME-1']);
  assert.equal(
    document.querySelector('.run-detail__section').textContent.trim(),
    'Coming up · 4',
    'the section still counts every satellite',
  );
  // Every pass is a row of its own, at one edge: the toggle ends the first
  // pass's line rather than heading the constellation on a row above it.
  const rows = () => [
    ...document.querySelectorAll('.run-detail__evidence > li'),
  ];
  assert.ok(rows().every((row) => row.matches('.run-detail__item')));
  assert.equal(
    toggles()[0]
      .closest('.run-detail__item')
      .querySelector('.run-detail__label')
      .textContent.trim(),
    'CSG-3',
  );
  toggles()[0].click();
  await settle();
  assert.equal(toggles()[0].getAttribute('aria-expanded'), 'true');
  assert.deepEqual(labels(), ['CSG-3', 'CSG-1', 'ICEYE-X65', 'NONAME-1']);
  assert.ok(rows().every((row) => row.matches('.run-detail__item')));
  // The opened pass is marked with its constellation where the toggle is.
  assert.deepEqual(
    [...document.querySelectorAll('.run-detail__cluster-tag')].map((tag) => [
      tag.closest('.run-detail__item').querySelector('.run-detail__label')
        .textContent,
      tag.textContent,
    ]),
    [['CSG-1', 'COSMO-SkyMed']],
  );
  // The second COSMO-SkyMed pass's Path draws its own item.
  const paths = [...document.querySelectorAll('[data-run-action="path"]')];
  paths[1].click();
  await settle();
  assert.equal(f.drawn.length, 1);
  assert.equal(paths[1].getAttribute('aria-pressed'), 'true');
  toggles()[0].click();
  await settle();
  assert.deepEqual(labels(), ['CSG-3', 'ICEYE-X65', 'NONAME-1']);
});

test('Path is pressed only while its path is on the map, and draws it again after Hide on map', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'live_cameras', scope: view });
  await settle();
  const track = [
    { lat: 30.2, lon: -97.8 },
    { lat: 30.4, lon: -97.6 },
  ];
  f.pending[0]({
    ...answer,
    data: {
      ...answer.data,
      evidence: [{ ...answer.data.evidence[0], track }],
    },
  });
  await settle();
  const path = () => f.$('[data-run-action="path"]');
  const tracks = () => f.drawn.filter((artifact) => artifact.kind === 'track');
  assert.equal(path().getAttribute('aria-pressed'), 'false');
  path().click();
  await settle();
  assert.equal(path().getAttribute('aria-pressed'), 'true');
  assert.equal(tracks().length, 1);
  f.$('[data-run-action="overlays"]').click();
  await settle();
  assert.equal(tracks().length, 0);
  assert.equal(
    path().getAttribute('aria-pressed'),
    'false',
    'a hidden path is not pressed',
  );
  path().click();
  await settle();
  assert.equal(tracks().length, 1, 'Path draws it again');
  assert.equal(path().getAttribute('aria-pressed'), 'true');
});

// An Imaging passes run: a row per satellite, each in a group.
const iso = (ms) => new Date(ms).toISOString();
function imaging(now, label, norad, riseMin, groups, section = 'upcoming') {
  const from = now + riseMin * 60_000;
  return {
    section,
    label,
    time: iso(from),
    window: { from: iso(from), to: iso(from + 300_000) },
    open: { layerId: 'satellites', id: String(norad) },
    groups,
    track: [
      { lat: 30.0, lon: -98.2 },
      { lat: 31.0, lon: -96.8 },
    ],
    pass: {
      peak: iso(from + 150_000),
      set: iso(from + 300_000),
      maxDeg: 64,
      riseDir: 'N',
      setDir: 'S',
      passes: 1,
    },
  };
}
async function imagingRun(f, evidence) {
  f.store.start({ workflowId: 'passes_here', scope: view });
  await settle();
  const now = Date.now();
  f.pending.at(-1)({
    summary: 'Passes.',
    data: {
      evidence: evidence(now),
      artifacts: [],
      window: {
        from: iso(now - 86_400_000),
        now: iso(now),
        to: iso(now + 86_400_000),
      },
    },
  });
  await settle();
  return f.store.selectedRunId;
}
const G = (c) => ({ constellation: c, operator: c, type: 'SAR' });

test('Escape on a focused Group by option closes only the menu, not the run detail', async (t) => {
  const f = fixture(t);
  const runId = await imagingRun(f, (now) => [
    imaging(now, 'A-1', 1001, 10, G('Alpha')),
    imaging(now, 'B-1', 1002, 20, G('Beta')),
  ]);
  assert.ok(runId);
  f.$('[data-run-group-by]').click();
  await settle();
  const option = f.$('[data-run-group-menu] [role="menuitemradio"]');
  assert.ok(option, 'the menu is open');
  option.focus();
  option.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
  assert.equal(f.$('[data-run-group-menu]'), null, 'the menu shuts');
  assert.equal(f.store.selectedRunId, runId, 'the same run stays selected');
  assert.ok(f.$('.run-detail'), 'its detail still shows');
});

test('Back to the run returns to the pass that was opened, matching the path on the map', async (t) => {
  const f = fixture(t);
  const runId = await imagingRun(f, (now) => [
    imaging(now, 'A-1', 1001, 10, G('Alpha')),
    imaging(now, 'B-1', 1002, 20, G('Beta')),
  ]);
  f.$('[data-run-pass-row="1"]').click();
  await settle();
  assert.match(f.$('[data-run-pass-label]').textContent, /B-1/);
  f.$('[data-run-passes] [data-run-action="open"]').click();
  await settle();
  assert.deepEqual(f.opened.at(-1), { layerId: 'satellites', id: '1002' });
  f.cards.select({
    layerId: 'satellites',
    id: '1002',
    record: { id: '1002', name: 'B-1' },
  });
  await settle();
  f.$('[data-entity-action="back-to-run"]').click();
  await settle();
  assert.equal(f.store.selectedRunId, runId);
  assert.deepEqual(
    f.drawn.map((a) => a.label),
    ['B-1'],
    'B-1’s path is still on the map',
  );
  assert.match(
    f.$('[data-run-pass-label]').textContent,
    /B-1/,
    'the card shows the opened pass again',
  );
  assert.equal(
    f.$('[data-run-action="path"]').getAttribute('aria-pressed'),
    'true',
    'its Path is pressed',
  );
});

// A pass to Open: METOP-B in ten minutes.
const passAnswer = () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  return {
    summary: 'Passes.',
    data: {
      evidence: [
        {
          section: 'upcoming',
          label: 'METOP-B',
          time: iso(now + 600_000),
          window: { from: iso(now + 600_000), to: iso(now + 1_200_000) },
          open: { layerId: 'satellites', id: '38771' },
          pass: {
            peak: iso(now + 900_000),
            set: iso(now + 1_200_000),
            maxDeg: 64,
            riseDir: 'N',
            setDir: 'S',
          },
        },
      ],
      artifacts: [],
    },
  };
};

test('an Open whose tracking fails keeps Context on the run', async (t) => {
  const f = fixture(t, async () => ({
    ok: false,
    error: 'Nothing matched "38771" (disabled layers skipped: satellites)',
  }));
  // Another satellite's card was open before.
  f.cards.select({
    layerId: 'satellites',
    id: '25544',
    record: { id: '25544', name: 'ISS' },
  });
  await settle();
  f.store.start({ workflowId: 'passes_here', scope: view });
  await settle();
  f.pending[0](passAnswer());
  await settle();
  const runId = f.store.selectedRunId;
  f.store.reveal(runId);
  await settle();
  f.$('[data-run-passes] [data-run-action="open"]').click();
  await settle();
  assert.equal(
    f.selected(),
    'context-tab-runs',
    'the satellite could not be followed: the run stays in view',
  );
  assert.equal(
    f.store.openedFromRun('satellites', '38771'),
    null,
    'no way back recorded for a card that never opened',
  );
});

test('a successful Open still turns Context to Inspect with the way back', async (t) => {
  const f = fixture(t, async () => ({ ok: true }));
  f.store.start({ workflowId: 'passes_here', scope: view });
  await settle();
  f.pending[0](passAnswer());
  await settle();
  f.$('[data-run-passes] [data-run-action="open"]').click();
  f.cards.select({
    layerId: 'satellites',
    id: '38771',
    record: { id: '38771', name: 'METOP-B' },
  });
  await settle();
  assert.equal(f.selected(), 'context-tab-inspect');
  assert.ok(f.$('[data-entity-action="back-to-run"]'));
});

test('Back to the run with another workflow’s Setup pending shows the run', async (t) => {
  const f = fixture(t);
  f.store.start({ workflowId: 'passes_here', scope: view });
  await settle();
  f.pending[0](passAnswer());
  await settle();
  const runId = f.store.selectedRunId;
  f.$('[data-run-passes] [data-run-action="open"]').click();
  await settle();
  f.cards.select({
    layerId: 'satellites',
    id: '38771',
    record: { id: '38771', name: 'METOP-B' },
  });
  await settle();
  f.store.openSetup('live_cameras');
  await settle();
  document.getElementById('context-tab-inspect').click();
  await settle();
  f.$('[data-entity-action="back-to-run"]').click();
  await settle();
  assert.equal(f.selected(), 'context-tab-runs');
  assert.equal(f.store.selectedRunId, runId);
  assert.ok(
    f.$('[data-run-passes]'),
    'the run’s pass list shows, not the other workflow’s Setup',
  );
});

test('Back to the run by keyboard leaves focus inside the restored run', async (t) => {
  const f = fixture(t);
  await imagingRun(f, (now) => [imaging(now, 'A-1', 1001, 10, G('Alpha'))]);
  f.$('[data-run-passes] [data-run-action="open"]').click();
  await settle();
  f.cards.select({
    layerId: 'satellites',
    id: '1001',
    record: { id: '1001', name: 'A-1' },
  });
  await settle();
  const back = f.$('[data-entity-action="back-to-run"]');
  back.focus();
  back.click();
  await settle();
  assert.notEqual(
    document.activeElement,
    document.body,
    'focus is not dropped to the page',
  );
  assert.ok(
    document.activeElement?.closest?.('.run-detail'),
    'focus is inside the run detail',
  );
});
