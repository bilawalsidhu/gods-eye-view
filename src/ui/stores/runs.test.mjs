// src/ui/stores/runs.test.mjs — the Runs store's own actions: a run's
// name, Clear all, opening a run from the list, Run again and Hide on map
// for both kinds of run, Back to the results, and New area through Draw.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../tools/catalog.js';
import { createWorkflowRegistry } from '../../workflows/registry.js';
import { createRuns } from '../../workflows/runs.js';
import { useDisplayStore } from './display.js';
import { useRunsStore } from './runs.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

const AREA = {
  kind: 'aoi',
  geometry: 'polygon',
  positions: [
    { lat: 51.9, lon: 4.0 },
    { lat: 51.9, lon: 4.3 },
    { lat: 52.0, lon: 4.3 },
  ],
  name: 'Area 3',
  markId: 'm3',
  drawn: true,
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

const answered = defineTool({
  name: 'find_things',
  title: 'Find things',
  description: 'Finds things.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  run: async () => ({
    summary: 'Found 1',
    data: {
      evidence: [],
      artifacts: [
        { kind: 'marker', position: { lat: 51.9, lon: 4.1 }, label: 'x' },
      ],
    },
  }),
});

function setup() {
  const starts = [];
  const stops = [];
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    frame: 'place',
    appliesTo: { scopes: ['aoi', 'scene'], geometry: ['polygon'] },
    live: {
      start: (input) => {
        starts.push(input);
        return Promise.resolve({});
      },
      stop: (run) => stops.push(run.runId),
      panel: { name: 'Stub' },
    },
  });
  registry.register({
    workflowId: 'things',
    tool: 'find_things',
    title: 'Things',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'] },
  });
  const drawn = [];
  const artifacts = {
    set() {},
    show: () => (drawn.push('show'), 1),
    hide: () => drawn.push('hide'),
    shown: () => drawn.at(-1) === 'show',
    clear() {},
  };
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [answered] }),
    artifacts,
  });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  const display = useDisplayStore(pinia);
  let places = [VIEW];
  const framed = [];
  store.connect({
    runs,
    registry,
    scopes: () => places,
    frameRun: (runId) => framed.push(runId),
  });
  return {
    store,
    runs,
    display,
    starts,
    stops,
    drawn,
    framed,
    setPlaces: (next) => {
      places = next;
    },
  };
}

test('rename gives a run the person’s name; Clear all removes every run and takes live ones off the map', async () => {
  const { store, runs, stops } = setup();
  const live = store.start({
    workflowId: 'recent_imagery',
    params: {},
    scope: AREA,
  }).run;
  await runs.done(live.runId);
  const tool = store.start({
    workflowId: 'things',
    params: {},
    scope: VIEW.scope,
  }).run;
  await runs.done(tool.runId);
  store.rename(tool.runId, 'Port watch');
  assert.equal(runs.get(tool.runId).name, 'Port watch');
  assert.equal(store.clearAll(), 2);
  assert.equal(store.runs.length, 0);
  assert.deepEqual(stops, [live.runId]);
});

test('a run opened from the list shows its detail and frames the camera; selected elsewhere it does not', async () => {
  const { store, runs, framed } = setup();
  const run = store.start({
    workflowId: 'things',
    params: {},
    scope: VIEW.scope,
  }).run;
  await runs.done(run.runId);
  store.select(null);
  store.openRun(run.runId);
  assert.equal(store.selectedRunId, run.runId);
  assert.deepEqual(framed, [run.runId]);
  store.select(run.runId);
  assert.deepEqual(framed, [run.runId]);
});

test('Run again: a tool run runs anew, a live run searches its place again; Hide on map works for both', async () => {
  const { store, runs, starts, stops, drawn } = setup();
  const live = store.start({
    workflowId: 'recent_imagery',
    params: {},
    scope: AREA,
  }).run;
  await runs.done(live.runId);
  assert.equal(runs.get(live.runId).liveOn, true);
  store.toggleOnMap(live.runId);
  assert.deepEqual(stops, [live.runId]);
  assert.equal(runs.get(live.runId).liveOn, false);
  store.toggleOnMap(live.runId);
  await runs.done(live.runId);
  assert.equal(runs.get(live.runId).liveOn, true);
  assert.equal(starts.length, 2);
  store.runAgain(live.runId);
  await runs.done(live.runId);
  assert.equal(starts.length, 3, 'searched again');
  assert.equal(store.runs.length, 1, 'the same run, not a new one');

  const tool = store.start({
    workflowId: 'things',
    params: {},
    scope: VIEW.scope,
  }).run;
  await runs.done(tool.runId);
  assert.equal(runs.get(tool.runId).artifactsShown, true);
  store.toggleOnMap(tool.runId);
  assert.equal(runs.get(tool.runId).artifactsShown, false);
  assert.equal(drawn.at(-1), 'hide');
  const again = store.runAgain(tool.runId);
  assert.ok(again.run);
  await runs.done(again.run.runId);
  assert.equal(store.selectedRunId, again.run.runId);
});

test('Edit opens Setup on the run; Back to the results shows that run as it was, not run again', async () => {
  const { store, runs, starts } = setup();
  const live = store.start({
    workflowId: 'recent_imagery',
    params: {},
    scope: AREA,
  }).run;
  await runs.done(live.runId);
  store.editRun(live.runId);
  assert.equal(store.setupWorkflowId, 'recent_imagery');
  assert.equal(store.editingRunId, live.runId);
  assert.equal(store.setupScopeKey, 'given');
  store.backToResults();
  assert.equal(store.setupWorkflowId, null);
  assert.equal(store.selectedRunId, live.runId);
  assert.equal(starts.length, 1);
});

test('Setup opens on a place the workflow can run on, unless one is named', () => {
  const { store, setPlaces } = setup();
  const ship = {
    key: 'selected',
    label: 'Selected: Ever Given',
    scope: { kind: 'entity', layer: 'ais-live-vessels', id: '1' },
  };
  setPlaces([ship, VIEW]);
  store.openSetup('things');
  assert.equal(store.setupScopeKey, 'view');
  store.openSetup('things', { scopeKey: 'selected' });
  assert.equal(store.setupScopeKey, 'selected');
  // Nothing fits: Setup stays where it was and says why on Run.
  setPlaces([ship]);
  store.openSetup('things');
  assert.equal(store.setupScopeKey, 'selected');
});

test('New area offers the shapes the workflow can run on, with Draw’s own icons and names', () => {
  const { store } = setup();
  const shapes = (id) =>
    store.newAreaShapes(store.workflows.find((def) => def.workflowId === id));
  assert.deepEqual(
    shapes('recent_imagery').map((s) => s.shape),
    ['rect', 'area', 'free'],
  );
  assert.deepEqual(
    shapes('things').map((s) => [s.shape, s.icon, s.label]),
    [
      ['rect', 'crop_square', 'Box'],
      ['area', 'pentagon', 'Area'],
      ['free', 'gesture', 'Freehand'],
      ['line', 'timeline', 'Line'],
      ['pin', 'location_on', 'Point'],
    ],
  );
});

test('New area draws one shape and comes back to Setup with it picked; Esc goes back to the place before', async () => {
  const { store, display, setPlaces } = setup();
  const asked = [];
  let finish;
  display.connect({
    drawOnce: (options) => {
      asked.push(options);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  store.openSetup('things');
  // Setup's select shows the first place.
  store.setupScopeKey = 'view';
  const revealed = store.revealRevision;
  const drawing = store.drawNewArea('rect');
  assert.deepEqual(store.drawing, { workflowId: 'things', shape: 'rect' });
  assert.deepEqual(asked, [{ shape: 'rect', openCard: false }]);
  setPlaces([
    {
      key: 'drawn',
      label: 'Drawn: Area 4',
      markId: 'm4',
      scope: { ...AREA, markId: 'm4', name: 'Area 4' },
    },
    VIEW,
  ]);
  finish('m4');
  await drawing;
  assert.equal(store.drawing, null);
  assert.equal(store.setupWorkflowId, 'things');
  assert.equal(store.setupScopeKey, 'drawn');
  assert.equal(store.justDrawnMarkId, 'm4');
  // A phone's first tap on the map closes the Context sheet: Setup opens it again.
  assert.equal(store.revealRevision, revealed + 1, 'Setup shows again');

  const again = store.drawNewArea('area');
  finish(null);
  await again;
  assert.equal(store.setupScopeKey, 'drawn', 'Esc: the place before');
  assert.equal(store.drawing, null);
  assert.equal(
    store.revealRevision,
    revealed + 2,
    'Setup shows again after Esc too',
  );
});

test('New area draws in the colour picked for it, without changing Draw’s own', async () => {
  const { store, display } = setup();
  const asked = [];
  display.connect({
    drawOnce: (options) => {
      asked.push(options);
      return Promise.resolve(null);
    },
  });
  display.publishDraw({ active: false, color: 'cyan' });
  store.openSetup('things');
  assert.equal(store.newAreaColor, 'cyan', 'Draw’s colour until one is picked');
  await store.drawNewArea('rect');
  store.setNewAreaColor('red');
  assert.equal(store.newAreaColor, 'red');
  await store.drawNewArea('area');
  assert.deepEqual(asked, [
    { shape: 'rect', openCard: false },
    { shape: 'area', color: 'red', openCard: false },
  ]);
});

test('Cancel drawing switches Draw off; Setup closing while drawing does too', async () => {
  const { store, display } = setup();
  let active = false;
  let finish;
  display.connect({
    drawOnce: () => {
      active = true;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    toggleDraw: () => {
      active = !active;
      if (!active) finish(null);
    },
  });
  display.publishDraw({ active: false });
  store.openSetup('things');
  const drawing = store.drawNewArea('rect');
  display.publishDraw({ active: true });
  store.cancelDrawing();
  await drawing;
  assert.equal(active, false);
  assert.equal(store.drawing, null);
  const second = store.drawNewArea('rect');
  store.closeSetup();
  await second;
  assert.equal(active, false);
  assert.equal(store.setupWorkflowId, null);
  await tick();
});

test('Setup on a place for a workflow that is not installed keeps a New area being drawn', async () => {
  const { store, display } = setup();
  display.connect({ drawOnce: () => new Promise(() => {}), toggleDraw() {} });
  display.publishDraw({ active: false });
  store.openSetup('things');
  store.drawNewArea('rect');
  assert.ok(store.drawing);
  assert.equal(store.openSetupOn('not_installed', 'view'), null);
  assert.ok(store.drawing, 'the drawing goes on');
  assert.equal(store.setupWorkflowId, 'things');
});

test('the buffer is not kept as a session setting', async () => {
  const { store, runs } = setup();
  const run = store.start({
    workflowId: 'things',
    params: { buffer_km: 5 },
    scope: AREA,
  }).run;
  await runs.done(run.runId);
  const def = store.workflows.find((item) => item.workflowId === 'things');
  assert.equal('buffer_km' in store.settingsOf(def), false);
  store.openSetup('things', { params: run.resolvedInput.params });
  assert.equal(
    'buffer_km' in store.settingsOf(def),
    false,
    'Set up again keeps it out too',
  );
});

test('Edit shows the run’s own buffer', async () => {
  const { store, runs } = setup();
  const run = store.start({
    workflowId: 'things',
    params: { buffer_km: 2 },
    scope: AREA,
  }).run;
  await runs.done(run.runId);
  store.editRun(run.runId);
  const given = store.scopeOptions.find((option) => option.key === 'given');
  assert.equal(given.bufferKm, 2);
  assert.equal(given.geometry, 'polygon', 'Setup knows the place is an area');
  store.closeSetup();
  store.openSetup('things', { place: { label: 'Area 3', scope: AREA } });
  assert.equal(
    store.scopeOptions.find((option) => option.key === 'given').bufferKm,
    null,
    'none given: Setup starts the shape at its own default',
  );
});

test('each listed place carries its own name, for a host matching typed names', () => {
  const { store, setPlaces } = setup();
  setPlaces([
    {
      key: 'drawn',
      label: 'Drawn: London',
      markId: 'ldn',
      scope: { ...AREA, name: 'London' },
    },
    VIEW,
  ]);
  store.publishScopes([
    {
      key: 'drawn',
      label: 'Drawn: London',
      markId: 'ldn',
      scope: { ...AREA, name: 'London' },
    },
    VIEW,
  ]);
  const listed = store.scopeOptions.find((option) => option.markId === 'ldn');
  assert.equal(listed.name, 'London');
});
