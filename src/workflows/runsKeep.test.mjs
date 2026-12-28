import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog } from '../tools/catalog.js';
import { createWorkflowRegistry } from './registry.js';
import { createRuns, RUN_LIMIT } from './runs.js';
import { createRunArtifacts } from './artifacts.js';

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
function setup({ keep, start, artifacts, liveArtifacts } = {}) {
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: start ?? (async () => ({ summary: 'on the map' })),
      stop: () => {},
      panel: { name: 'ImageryPanel' },
      ...(keep ? { keep } : {}),
      ...(liveArtifacts ? { artifacts: liveArtifacts } : {}),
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
    artifacts,
  });
  return { runs };
}

/** A promise the test settles. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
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

test('keptRecords leaves out a live run still starting', async () => {
  const gate = deferred();
  const { runs } = setup({
    start: async () => {
      await gate.promise;
      return { summary: '' };
    },
    keep: () => ({ days: [] }),
  });
  const run = runs.start({
    workflowId: 'recent_imagery',
    params: {},
    scope: AREA,
  });
  assert.deepEqual(runs.keptRecords(), [], 'queued');
  await tick();
  assert.equal(runs.get(run.runId).status, 'running');
  assert.deepEqual(runs.keptRecords(), [], 'running');
  gate.resolve();
  await runs.done(run.runId);
  assert.equal(runs.keptRecords().length, 1);
});

test("a live run taking the map over never keeps the last run's readout", async () => {
  let shown = null;
  let gate = null;
  const { runs } = setup({
    start: async ({ params }) => {
      if (gate) await gate.promise;
      shown = `route-${params.n}`;
      return { summary: '' };
    },
    keep: () => (shown ? { route: shown } : null),
  });
  const a = runs.start({
    workflowId: 'recent_imagery',
    params: { n: 'A' },
    scope: AREA,
  });
  await runs.done(a.runId);
  gate = deferred();
  const b = runs.start({
    workflowId: 'recent_imagery',
    params: { n: 'B' },
    scope: { ...AREA, name: 'B' },
  });
  await tick();
  const kept = runs.keptRecords();
  assert.equal(
    kept.some((record) => record.runId === b.runId),
    false,
  );
  assert.equal(
    kept.find((record) => record.runId === a.runId).keptView.route,
    'route-A',
  );
  gate.resolve();
  await runs.done(b.runId);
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

/** A kept live run as restore hands it back, with a route it drew. */
const keptRoute = () => ({
  runId: 'k1',
  workflowId: 'recent_imagery',
  title: 'Recent imagery',
  resolvedInput: { params: {}, scope: AREA, at: 1 },
  status: 'succeeded',
  createdAt: 1,
  endedAt: 2,
  live: true,
  evidence: [],
  fallbacks: [],
  mapArtifacts: [],
  keptView: {
    route: [
      [1, 2],
      [3, 4],
    ],
    turns: ['old turn'],
  },
});

test('a kept live run is drawn again from a narrowed view, shown or hidden', () => {
  let drawn = [];
  const artifacts = createRunArtifacts({
    apply: (artifact) => {
      drawn.push(artifact);
      return () => (drawn = drawn.filter((each) => each !== artifact));
    },
  });
  const { runs } = setup({
    artifacts,
    keep: () => null,
    liveArtifacts: (view) => [{ kind: 'track', positions: view.route }],
  });
  runs.restore([keptRoute()]);
  const routes = () => drawn.map((artifact) => artifact.positions);
  const narrowed = { route: [[1, 2]] };
  assert.equal(runs.redrawKept('k1', narrowed), true);
  assert.deepEqual(routes(), [], 'hidden, it stays hidden');
  runs.showArtifacts('k1');
  assert.deepEqual(routes(), [[[1, 2]]], 'Show draws the narrowed view');
  assert.equal(runs.redrawKept('k1'), true);
  assert.deepEqual(routes(), [keptRoute().keptView.route], 'its own again');
  assert.equal(runs.get('k1').artifactsShown, true);
  assert.equal(runs.redrawKept('none'), false);
});

test('Run again on a shown kept live run takes its kept overlay off the map', async () => {
  let drawn = 0;
  const artifacts = createRunArtifacts({
    apply: () => {
      drawn += 1;
      return () => (drawn -= 1);
    },
  });
  const gate = deferred();
  const { runs } = setup({
    artifacts,
    start: async () => {
      await gate.promise;
      return { summary: '' };
    },
    keep: () => null,
    liveArtifacts: (view) =>
      Array.isArray(view?.route)
        ? [{ kind: 'track', positions: view.route }]
        : [],
  });
  runs.restore([keptRoute()]);
  runs.showArtifacts('k1');
  assert.equal(drawn, 1);
  runs.reopen('k1');
  assert.equal(drawn, 0, 'the kept route goes as the run starts again');
  assert.equal(runs.get('k1').artifactsShown, false);
  gate.resolve();
  await runs.done('k1');
  assert.equal(drawn, 0, 'and does not come back');
  runs.showArtifacts('k1');
  assert.equal(drawn, 0, 'nor on a later Show');
});

test('a refused Run again on a kept live run is its earlier result again, with that time', async () => {
  const { runs } = setup({
    start: async () => ({ refused: 'No route found' }),
    keep: () => null,
  });
  runs.restore([keptRoute()]);
  runs.reopen('k1');
  await runs.done('k1');
  // Never a failed run paired with the earlier route.
  const record = runs.get('k1');
  assert.equal(record.status, 'succeeded');
  assert.equal(record.endedAt, 2);
  assert.equal(record.kept, true);
  assert.deepEqual(record.keptView.route, [
    [1, 2],
    [3, 4],
  ]);
  // Why the rerun failed shows this visit; it is not the kept result.
  assert.equal(record.rerunError.code, 'refused');
  assert.equal(record.rerunError.message, 'No route found');
  const [kept] = runs.keptRecords();
  assert.equal(kept.status, 'succeeded');
  assert.equal(kept.endedAt, 2);
  assert.deepEqual(kept.keptView.turns, ['old turn']);
  assert.equal(kept.rerunError, null);
});

test('a cancelled Run again on a kept live run is its earlier result again, its overlay as it was', async () => {
  let drawn = 0;
  const artifacts = createRunArtifacts({
    apply: () => {
      drawn += 1;
      return () => (drawn -= 1);
    },
  });
  const { runs } = setup({
    artifacts,
    start: () => new Promise(() => {}),
    keep: () => null,
    liveArtifacts: (view) =>
      Array.isArray(view?.route)
        ? [{ kind: 'track', positions: view.route }]
        : [],
  });
  runs.restore([keptRoute()]);
  runs.showArtifacts('k1');
  runs.reopen('k1');
  await tick();
  assert.equal(drawn, 0);
  runs.stopLive('k1');
  const record = await runs.done('k1');
  assert.equal(record.status, 'succeeded');
  assert.equal(record.endedAt, 2);
  assert.deepEqual(record.keptView.turns, ['old turn']);
  assert.equal(record.artifactsShown, true);
  assert.equal(drawn, 1, 'the kept route is drawn again');
  assert.equal(record.rerunError, null, 'the person cancelled it');
  const [kept] = runs.keptRecords();
  assert.equal(kept.status, 'succeeded');
  assert.deepEqual(kept.keptView.turns, ['old turn']);
});

test('a live run reopened while on whose rerun is refused keeps the readout it had', async () => {
  let shown = 'route-A';
  let refuse = false;
  const { runs } = setup({
    start: async () =>
      refuse ? { refused: 'No route found' } : { summary: '' },
    keep: () => (shown ? { route: shown } : null),
  });
  const run = await startLive(runs);
  const endedAt = run.endedAt;
  refuse = true;
  runs.reopen(run.runId);
  shown = null;
  const record = await runs.done(run.runId);
  assert.equal(record.status, 'succeeded');
  assert.equal(record.endedAt, endedAt);
  assert.equal(record.liveOn, false, 'it no longer holds the map');
  assert.equal(record.keptView.route, 'route-A');
});

test('a successful Run again replaces the kept readout and time, and the last rerun error', async () => {
  let shown = 'route-B';
  let refuse = true;
  const { runs } = setup({
    start: async () =>
      refuse ? { refused: 'No route found' } : { summary: '' },
    keep: () => ({ route: shown }),
  });
  runs.restore([keptRoute()]);
  runs.reopen('k1');
  await runs.done('k1');
  assert.equal(runs.get('k1').rerunError.code, 'refused');
  refuse = false;
  runs.reopen('k1');
  const record = await runs.done('k1');
  assert.equal(record.rerunError, null);
  assert.equal(record.status, 'succeeded');
  assert.notEqual(record.endedAt, 2);
  assert.equal(record.kept, false);
  const [kept] = runs.keptRecords();
  assert.equal(kept.keptView.route, 'route-B');
  assert.notEqual(kept.endedAt, 2);
});

test('readoutChanged moves the holding run on when its readout changes, not when it reads the same', async () => {
  let days = [];
  const { runs } = setup({ keep: () => ({ days: [...days] }) });
  const done = await startLive(runs);
  runs.keptRecords();
  const rev = () => runs.get(done.runId).readoutRev;
  const before = rev();
  runs.readoutChanged(done.runId);
  assert.equal(rev(), before, 'the readout the host last read');
  days = ['d1', 'd2'];
  runs.readoutChanged(done.runId);
  assert.notEqual(rev(), before, 'days arrived');
  const after = rev();
  runs.readoutChanged(done.runId);
  assert.equal(rev(), after, 'nothing new');
  runs.stopLive(done.runId);
  days = ['d3'];
  runs.readoutChanged(done.runId);
  assert.equal(rev(), after, 'a run off the map reads nothing');
});
