import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog } from '../tools/catalog.js';
import { createWorkflowRegistry } from './registry.js';
import { createRuns, RUN_LIMIT } from './runs.js';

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
};

/** A live workflow whose `keep` the test chooses, and a tool workflow. */
function setup({ keep } = {}) {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => ({ summary: 'on the map' }),
      stop: () => {},
      panel: { name: 'ImageryPanel' },
      ...(keep ? { keep } : {}),
    },
  });
  registry.register({
    workflowId: 'slow_tool',
    tool: 'slow',
    title: 'Slow tool',
    group: 'verify',
    appliesTo: { scopes: ['aoi'] },
    toArgs: () => ({}),
  });
  let id = 0;
  let clock = 1_000;
  const runs = createRuns({
    registry,
    catalog: () =>
      composeCatalog({
        tools: [],
      }),
    now: () => (clock += 10),
    newId: () => `run-${(id += 1)}`,
  });
  return { runs };
}

const startLive = async (runs, scope = AREA) => {
  const run = runs.start({
    workflowId: 'recent_imagery',
    params: { detail: 'auto' },
    scope,
  });
  return runs.done(run.runId);
};

const stored = (runId, createdAt, extra = {}) => ({
  runId,
  workflowId: 'recent_imagery',
  title: 'Recent imagery',
  resolvedInput: { params: { n: runId }, scope: AREA, at: createdAt },
  status: 'succeeded',
  createdAt,
  endedAt: createdAt + 1,
  live: true,
  kept: true,
  ...extra,
});

test('keptRecords leaves out runs still running', async () => {
  const { runs } = setup();
  runs.start({ workflowId: 'slow_tool', params: {}, scope: AREA });
  assert.deepEqual(runs.keptRecords(), []);
});

test('keptRecords writes a map-holding live run as ended with its readout', async () => {
  const { runs } = setup({ keep: () => ({ days: [{ id: 'd1' }] }) });
  const done = await startLive(runs);
  assert.equal(done.liveOn, true);
  const [kept] = runs.keptRecords();
  assert.equal(kept.runId, done.runId);
  assert.equal(kept.status, 'succeeded');
  assert.equal(kept.kept, true);
  assert.equal(kept.liveOn, false);
  assert.equal(kept.artifactsShown, false);
  assert.equal(kept.keptView.days[0].id, 'd1');
});

test('a live run that lets go of the map keeps its readout', async () => {
  let seen = 0;
  const { runs } = setup({
    keep: () => ({ days: [{ id: `d${(seen += 1)}` }] }),
  });
  const first = await startLive(runs);
  const second = await startLive(runs, { ...AREA, name: 'Area 4' });
  assert.equal(runs.get(first.runId).keptView.days[0].id, 'd1');
  runs.stopLive(second.runId);
  assert.equal(runs.get(second.runId).keptView.days[0].id, 'd2');
  assert.equal(runs.get(second.runId).liveOn, false);
  const third = await startLive(runs, { ...AREA, name: 'Area 5' });
  runs.release('recent_imagery');
  assert.notEqual(runs.get(third.runId).keptView, null);
});

test('restore adds kept runs hidden, with their times', () => {
  const { runs } = setup();
  let notified = 0;
  runs.subscribe(() => (notified += 1));
  const ids = runs.restore([
    stored('a', 500, { artifactsShown: true, liveOn: true }),
    stored('b', 700),
  ]);
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(notified, 1);
  const a = runs.get('a');
  assert.equal(a.kept, true);
  assert.equal(a.artifactsShown, false);
  assert.equal(a.liveOn, false);
  assert.equal(a.createdAt, 500);
  assert.deepEqual(
    runs.list().map((r) => r.runId),
    ['b', 'a'],
  );
});

test('restore skips unknown workflows and duplicate ids', () => {
  const { runs } = setup();
  runs.restore([stored('a', 500)]);
  const ids = runs.restore([
    stored('a', 900),
    stored('x', 600, { workflowId: 'nope' }),
    null,
    'text',
    stored('c', 600),
  ]);
  assert.deepEqual(ids, ['c']);
  assert.equal(runs.get('a').createdAt, 500);
  assert.equal(runs.get('x'), null);
});

test('restore keeps the newest 50', () => {
  const { runs } = setup();
  const list = Array.from({ length: 60 }, (_, i) => stored(`r${i}`, 100 + i));
  runs.restore(list);
  assert.equal(runs.list().length, RUN_LIMIT);
  assert.equal(runs.list()[0].runId, 'r59');
  assert.equal(runs.get('r9'), null);
  assert.notEqual(runs.get('r10'), null);
});

test('restore does not drop a same-place run started this visit', async () => {
  const { runs } = setup();
  const now = await startLive(runs);
  runs.restore([
    stored('old', 100, {
      resolvedInput: {
        params: { detail: 'auto' },
        scope: AREA,
        at: 100,
      },
    }),
  ]);
  assert.notEqual(runs.get('old'), null);
  assert.notEqual(runs.get(now.runId), null);
});

test('keptRecords copes with a non-JSON readout', async () => {
  const { runs } = setup({ keep: () => ({ days: [() => {}] }) });
  await startLive(runs);
  const [kept] = runs.keptRecords();
  assert.equal(kept.keptView, null);
  await tick();
});

test('Show on a restored live run draws what the workflow draws from its readout', () => {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => ({}),
      stop() {},
      panel: { name: 'ImageryPanel' },
      artifacts: (view) => [{ kind: 'outline', positions: view.ring }],
    },
  });
  const stored = [];
  const runs = createRuns({
    registry,
    catalog: () => composeCatalog({ tools: [] }),
    artifacts: {
      set: (runId, list) => stored.push([runId, list]),
      show: () => 1,
      hide() {},
      clear() {},
      shown: () => true,
    },
  });
  runs.restore([
    {
      runId: 'k1',
      workflowId: 'recent_imagery',
      title: 'Recent imagery',
      resolvedInput: { params: {}, scope: AREA, at: 1 },
      status: 'succeeded',
      createdAt: 1,
      endedAt: 2,
      live: true,
      keptView: { ring: [{ lat: 1, lon: 2 }] },
    },
  ]);
  runs.showArtifacts('k1');
  assert.deepEqual(stored, [
    ['k1', [{ kind: 'outline', positions: [{ lat: 1, lon: 2 }] }]],
  ]);
});
