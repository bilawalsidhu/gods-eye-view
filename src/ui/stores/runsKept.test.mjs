// src/ui/stores/runsKept.test.mjs — runs restored after a reload open as
// they were left: no search of their own, their map content drawn on the
// first Show, Run again starting a fresh run, and a gone area not breaking.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../tools/catalog.js';
import { createWorkflowRegistry } from '../../workflows/registry.js';
import { createRuns } from '../../workflows/runs.js';
import { createRunArtifacts } from '../../workflows/artifacts.js';
import { runAreaId, areaRuns } from '../areaList.js';
import { useRunsStore } from './runs.js';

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
const MARKER = {
  kind: 'marker',
  position: { lat: 51.9, lon: 4.1 },
  label: 'x',
};

const finder = defineTool({
  name: 'find_things',
  title: 'Find things',
  description: 'Finds things.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  run: async () => ({
    summary: 'Found 1',
    data: { evidence: [], artifacts: [MARKER] },
  }),
});

function setup() {
  const starts = [];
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
      stop: () => {},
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
  const artifacts = createRunArtifacts({
    apply: (artifact) => {
      drawn.push(artifact);
      return () => {};
    },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [finder] }),
    artifacts,
  });
  const store = useRunsStore(createPinia());
  store.connect({ runs, registry, scopes: () => [VIEW], frameRun: () => {} });
  return { store, runs, starts, drawn };
}

const stored = (runId, workflowId, extra = {}) => ({
  runId,
  workflowId,
  title: workflowId,
  resolvedInput: { params: {}, scope: AREA, at: 1000 },
  status: 'succeeded',
  createdAt: 1000,
  endedAt: 1001,
  mapArtifacts: [],
  evidence: [],
  ...extra,
});

test('selecting a kept live run does not start it', () => {
  const { store, runs, starts } = setup();
  runs.restore([
    stored('k1', 'recent_imagery', { live: true, keptView: { rows: [] } }),
  ]);
  store.select('k1');
  assert.equal(starts.length, 0);
  assert.equal(runs.get('k1').status, 'succeeded');
  assert.equal(store.selectedRunId, 'k1');
});

test('Show on a kept live run does not start it', () => {
  const { store, runs, starts } = setup();
  runs.restore([stored('k1', 'recent_imagery', { live: true })]);
  store.toggleOnMap('k1');
  assert.equal(starts.length, 0);
});

test('Show on a kept tool run draws its artifacts', () => {
  const { store, runs, drawn } = setup();
  runs.restore([stored('k2', 'things', { mapArtifacts: [MARKER] })]);
  assert.equal(drawn.length, 0);
  store.toggleOnMap('k2');
  assert.deepEqual(drawn, [MARKER]);
  assert.equal(runs.get('k2').artifactsShown, true);
  store.toggleOnMap('k2');
  assert.equal(runs.get('k2').artifactsShown, false);
  store.toggleOnMap('k2');
  assert.equal(runs.get('k2').artifactsShown, true);
});

test('Run again on a kept run starts a fresh, unkept run', async () => {
  const { store, runs } = setup();
  runs.restore([stored('k2', 'things', { mapArtifacts: [MARKER] })]);
  const { run } = store.runAgain('k2');
  assert.ok(run);
  assert.notEqual(run.runId, 'k2');
  assert.equal(run.kept, false);
  await runs.done(run.runId);
  assert.equal(runs.get(run.runId).kept, false);
});

test('Run again on a kept live run is no longer kept', async () => {
  const { store, runs, starts } = setup();
  runs.restore([stored('k1', 'recent_imagery', { live: true })]);
  store.runAgain('k1');
  await runs.done('k1');
  assert.equal(starts.length, 1);
  assert.equal(runs.get('k1').kept, false);
});

test('a kept run whose area is gone has no area link and does not crash', () => {
  const { store, runs } = setup();
  const gone = { ...AREA, areaId: 'drawn:anno-99', markId: 'anno-99' };
  runs.restore([
    stored('k3', 'things', {
      resolvedInput: { params: {}, scope: gone, at: 1000 },
    }),
  ]);
  const record = runs.get('k3');
  assert.doesNotThrow(() => {
    store.select('k3');
    runAreaId(record);
    areaRuns('drawn:anno-1', [record]);
    store.runAgain('k3');
  });
  assert.deepEqual(areaRuns('drawn:anno-1', [record]), []);
});
