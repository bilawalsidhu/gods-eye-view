import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, defineTool, ToolError } from '../tools/catalog.js';
import { createWorkflowRegistry } from './registry.js';
import { createRunArtifacts } from './artifacts.js';
import { createRuns, RunError } from './runs.js';

/** A tool whose calls the test answers by hand, one at a time. */
function cameraTool() {
  const calls = [];
  const tool = defineTool({
    name: 'verify_traffic_with_cctv',
    title: 'Cameras near traffic',
    description: 'Finds live cameras near a point.',
    inputSchema: {
      type: 'object',
      properties: {
        lat: { type: 'number' },
        lon: { type: 'number' },
        radiusM: { type: 'number' },
      },
      required: ['lat', 'lon'],
      additionalProperties: false,
    },
    run: (args, { signal }) =>
      new Promise((resolve, reject) => {
        calls.push({ args, signal, resolve, reject });
      }),
  });
  return { tool, calls };
}

const answer = {
  summary: '2 cameras within 500 m',
  data: {
    cameras: 2,
    evidence: [
      { label: 'Cam 4', at: { lat: 30.27, lon: -97.74 }, source: 'TxDOT' },
      { label: 'Cam 9', at: { lat: 30.26, lon: -97.75 }, source: 'TxDOT' },
    ],
    fallbacks: ['Street View not used: no live feed'],
    steps: [{ label: 'Searched cameras', status: 'succeeded' }],
    artifacts: [
      { kind: 'marker', position: { lat: 30.27, lon: -97.74 }, label: 'Cam 4' },
    ],
  },
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup({ limit, loadCatalog } = {}) {
  const { tool, calls } = cameraTool();
  const catalog = composeCatalog({ tools: [tool] });
  let catalogCalls = 0;
  const counted = {
    get: (name) => catalog.get(name),
    call: (...args) => {
      catalogCalls += 1;
      return catalog.call(...args);
    },
  };
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'traffic_cctv',
    tool: 'verify_traffic_with_cctv',
    title: 'Traffic → live cameras',
    group: 'verify',
    appliesTo: { layers: ['traffic'], scopes: ['entity', 'aoi'] },
    controls: [{ param: 'radiusM', kind: 'number', default: 500 }],
    toArgs: (params, scope) => ({
      lat: scope.position?.lat ?? scope.positions[0].lat,
      lon: scope.position?.lon ?? scope.positions[0].lon,
      ...params,
    }),
  });
  const drawn = new Set();
  const artifacts = createRunArtifacts({
    apply: (artifact) => {
      drawn.add(artifact);
      return () => drawn.delete(artifact);
    },
  });
  let id = 0;
  const runs = createRuns({
    registry,
    catalog: loadCatalog ? () => loadCatalog(counted) : counted,
    artifacts,
    now: () => 1_700_000_000_000,
    newId: () => `run-${(id += 1)}`,
    ...(limit ? { limit } : {}),
  });
  return {
    runs,
    registry,
    calls,
    drawn,
    artifacts,
    catalogCalls: () => catalogCalls,
  };
}

const entity = {
  kind: 'entity',
  layer: 'traffic',
  id: 'incident-7',
  position: { lat: 30.27, lon: -97.74 },
};

test('a run calls its tool with the frozen scope and records what it found', async () => {
  const h = setup();
  const seen = [];
  h.runs.subscribe((list) => seen.push(list[0]?.status));
  const params = { radiusM: 500 };
  const scope = structuredClone(entity);
  const started = h.runs.start({
    workflowId: 'traffic_cctv',
    params,
    scope,
    origin: 'omnibar',
  });
  assert.equal(started.status, 'queued');
  assert.equal(started.origin, 'omnibar');
  params.radiusM = 9000;
  scope.position.lat = 0;
  assert.equal(Object.isFrozen(started.resolvedInput.scope.position), true);
  assert.equal(started.resolvedInput.scope.position.lat, 30.27);
  await tick();
  assert.equal(h.runs.get(started.runId).status, 'running');
  assert.deepEqual(h.calls[0].args, { lat: 30.27, lon: -97.74, radiusM: 500 });
  h.calls[0].resolve(answer);
  const run = await h.runs.done(started.runId);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.summary, '2 cameras within 500 m');
  assert.deepEqual(
    run.evidence.map((e) => e.label),
    ['Cam 4', 'Cam 9'],
  );
  assert.deepEqual(run.fallbacks, ['Street View not used: no live feed']);
  assert.deepEqual(
    run.steps.map((s) => [s.label.text ?? s.label, s.status]),
    [
      ['Traffic → live cameras', 'succeeded'],
      ['Searched cameras', 'succeeded'],
    ],
  );
  assert.equal(run.mapArtifacts.length, 1);
  assert.equal(h.drawn.size, 1, 'its overlays are drawn when it succeeds');
  assert.equal(Object.isFrozen(run.evidence[0].at), true);
  assert.deepEqual(seen, ['queued', 'running', 'succeeded']);
});

test('the same requestId gives the same run and calls the tool once', async () => {
  const h = setup();
  const request = {
    workflowId: 'traffic_cctv',
    scope: entity,
    requestId: 'click-1',
  };
  const first = h.runs.start(request);
  const again = h.runs.start(request);
  assert.equal(again.runId, first.runId);
  await tick();
  assert.equal(h.calls.length, 1);
  h.calls[0].resolve(answer);
  await h.runs.done(first.runId);
  assert.equal(h.runs.start(request).runId, first.runId, 'also once it ended');
  assert.equal(h.runs.list().length, 1);
});

test('a workflow runs one at a time', async () => {
  const h = setup();
  const first = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  assert.throws(
    () => h.runs.start({ workflowId: 'traffic_cctv', scope: entity }),
    (error) =>
      error instanceof RunError &&
      error.code === 'busy' &&
      error.runId === first.runId,
  );
  await tick();
  h.calls[0].resolve(answer);
  await h.runs.done(first.runId);
  const second = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  assert.notEqual(second.runId, first.runId);
});

test('a bad request is refused before anything runs', () => {
  const h = setup();
  const refused = (request, code) =>
    assert.throws(
      () => h.runs.start(request),
      (error) => error instanceof RunError && error.code === code,
    );
  refused({ workflowId: 'nope', scope: entity }, 'unknown_workflow');
  refused(
    { workflowId: 'traffic_cctv', scope: { kind: 'global' } },
    'invalid_scope',
  );
  refused(
    {
      workflowId: 'traffic_cctv',
      scope: { ...entity, position: { lat: 120, lon: 0 } },
    },
    'invalid_scope',
  );
  refused(
    {
      workflowId: 'traffic_cctv',
      scope: {
        kind: 'aoi',
        geometry: 'polygon',
        positions: [{ lat: 1, lon: 2 }],
      },
    },
    'invalid_scope',
  );
  refused(
    { workflowId: 'traffic_cctv', scope: entity, origin: 'email' },
    'invalid_request',
  );
  refused(
    { workflowId: 'traffic_cctv', scope: entity, params: { fn: () => 1 } },
    'invalid_request',
  );
  assert.equal(h.runs.list().length, 0);
});

test('params that cannot be copied keep the copy error as the cause', () => {
  const h = setup();
  assert.throws(
    () =>
      h.runs.start({
        workflowId: 'traffic_cctv',
        scope: entity,
        params: { fn: () => 1 },
      }),
    (error) =>
      error instanceof RunError &&
      error.code === 'invalid_request' &&
      error.cause?.name === 'DataCloneError',
  );
  assert.equal('cause' in new RunError('busy', 'x'), false);
});

test('a failing tool fails the run with a message fit to show', async () => {
  const h = setup();
  const a = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  h.calls[0].reject(new ToolError('retry_later', 'Camera feed is busy'));
  const failed = await h.runs.done(a.runId);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.error, {
    code: 'retry_later',
    message: 'Camera feed is busy',
  });
  assert.equal(failed.steps[0].status, 'failed');

  const b = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  h.calls[1].reject(new Error('TypeError at x.js:12 secret detail'));
  const broken = await h.runs.done(b.runId);
  assert.equal(broken.error.code, 'internal');
  assert.doesNotMatch(broken.error.message, /secret detail/);

  const c = h.runs.start({
    workflowId: 'traffic_cctv',
    scope: entity,
    params: { radiusM: 'far' },
  });
  const invalid = await h.runs.done(c.runId);
  assert.equal(invalid.error.code, 'invalid_arguments');
});

test('a workflow whose tool is not in the catalog fails as unsupported', async () => {
  const h = setup();
  h.registry.register({
    workflowId: 'site_check',
    tool: 'site_check',
    title: 'Site check',
    group: 'detect',
    appliesTo: { scopes: ['aoi'] },
  });
  const run = h.runs.start({
    workflowId: 'site_check',
    scope: {
      kind: 'aoi',
      geometry: 'polygon',
      positions: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 1, lon: 1 },
      ],
    },
  });
  const ended = await h.runs.done(run.runId);
  assert.equal(ended.status, 'failed');
  assert.equal(ended.error.code, 'unsupported');
});

test('cancel aborts the tool, removes the overlays and ignores a late answer', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  h.artifacts.set(run.runId, answer.data.artifacts);
  h.artifacts.show(run.runId);
  assert.equal(h.runs.cancel(run.runId), true);
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.runs.get(run.runId).status, 'cancelled');
  assert.equal(h.drawn.size, 0);
  h.calls[0].resolve(answer);
  const ended = await h.runs.done(run.runId);
  assert.equal(ended.status, 'cancelled');
  assert.equal(ended.evidence.length, 0);
  assert.equal(h.drawn.size, 0);
  assert.equal(
    h.runs.cancel(run.runId),
    false,
    'an ended run is not cancelled again',
  );
});

test('reopening a run shows its stored evidence and overlays with no new calls', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  h.calls[0].resolve(answer);
  await h.runs.done(run.runId);
  const calls = h.catalogCalls();
  h.runs.hideArtifacts(run.runId);
  assert.equal(h.drawn.size, 0);
  assert.equal(h.runs.showArtifacts(run.runId), 1);
  assert.equal(h.drawn.size, 1);
  assert.equal(h.runs.get(run.runId).evidence.length, 2);
  assert.equal(h.catalogCalls(), calls);
  assert.equal(h.calls.length, 1);
});

test('clearing a run forgets it and removes its overlays', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  h.calls[0].resolve(answer);
  await h.runs.done(run.runId);
  assert.equal(h.runs.clear(run.runId), true);
  assert.equal(h.runs.get(run.runId), null);
  assert.equal(h.drawn.size, 0);
  assert.equal(h.runs.list().length, 0);
});

test('the list is newest first, and the oldest ended runs go past the limit', async () => {
  const h = setup({ limit: 2 });
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    const run = h.runs.start({
      workflowId: 'traffic_cctv',
      params: { radiusM: 100 * (i + 1) },
      scope: entity,
    });
    ids.push(run.runId);
    await tick();
    h.calls[i].resolve(answer);
    await h.runs.done(run.runId);
  }
  assert.deepEqual(
    h.runs.list().map((run) => run.runId),
    [ids[2], ids[1]],
  );
  assert.equal(h.artifacts.has(ids[0]), false, 'its overlays went with it');
  assert.equal(h.drawn.size, 2);
});

test('running again with the same settings and place replaces the earlier run and its marks', async () => {
  const h = setup();
  const runOnce = async (params, i) => {
    const run = h.runs.start({
      workflowId: 'traffic_cctv',
      params,
      scope: entity,
    });
    await tick();
    h.calls[i].resolve(answer);
    await h.runs.done(run.runId);
    return run.runId;
  };
  const first = await runOnce({ radiusM: 500 }, 0);
  const again = await runOnce({ radiusM: 500 }, 1);
  assert.deepEqual(
    h.runs.list().map((run) => run.runId),
    [again],
  );
  assert.equal(h.artifacts.has(first), false);
  assert.equal(h.drawn.size, 1, 'one set of marks, not two stacked');
  const wider = await runOnce({ radiusM: 900 }, 2);
  assert.deepEqual(
    h.runs.list().map((run) => run.runId),
    [wider, again],
    'other settings are another run',
  );
});

test('a catalog loaded on demand is loaded once', async () => {
  let loads = 0;
  const h = setup({
    loadCatalog: async (catalog) => {
      loads += 1;
      await tick();
      return catalog;
    },
  });
  const a = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  await tick();
  h.calls[0].resolve(answer);
  await h.runs.done(a.runId);
  const b = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  await tick();
  h.calls[1].resolve(answer);
  assert.equal((await h.runs.done(b.runId)).status, 'succeeded');
  assert.equal(loads, 1);
});

test('a catalog that fails to load fails the run, and the next run tries again', async () => {
  let loads = 0;
  const h = setup({
    loadCatalog: async (catalog) => {
      loads += 1;
      if (loads === 1) throw new Error('chunk failed');
      return catalog;
    },
  });
  const a = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  const failed = await h.runs.done(a.runId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'unavailable');
  const b = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  await tick();
  h.calls[0].resolve(answer);
  assert.equal((await h.runs.done(b.runId)).status, 'succeeded');
});

test('a row with a path shows it with the run’s overlays, one at a time, and hides it again', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  const track = [
    { lat: 30, lon: -98 },
    { lat: 31, lon: -97 },
  ];
  h.calls[0].resolve({
    ...answer,
    data: {
      ...answer.data,
      evidence: [
        { label: 'Pass A', track, band: [[...track, track[0]]] },
        { label: 'Pass B', track: [...track].reverse() },
        { label: 'No path' },
      ],
    },
  });
  await h.runs.done(run.runId);
  const kinds = () => [...h.drawn].map((artifact) => artifact.kind).sort();
  assert.deepEqual(kinds(), ['marker']);
  assert.equal(h.runs.showPath(run.runId, 0), true);
  assert.deepEqual(kinds(), ['marker', 'track']);
  assert.equal([...h.drawn].find((a) => a.kind === 'track').label, 'Pass A');
  assert.equal(
    [...h.drawn].find((a) => a.kind === 'track').band.length,
    1,
    'its band rides with the path',
  );
  assert.equal(h.runs.get(run.runId).pathShown, 0);
  assert.equal(
    h.runs.showPath(run.runId, 1),
    true,
    'another row swaps the path',
  );
  assert.deepEqual(kinds(), ['marker', 'track']);
  assert.equal([...h.drawn].find((a) => a.kind === 'track').label, 'Pass B');
  assert.equal(
    'band' in [...h.drawn].find((a) => a.kind === 'track'),
    false,
    'a path with no band draws none',
  );
  assert.equal(h.runs.showPath(run.runId, 1), false, 'the shown one hides it');
  assert.deepEqual(kinds(), ['marker']);
  assert.equal(h.runs.get(run.runId).pathShown, null);
  assert.equal(
    h.runs.showPath(run.runId, 2),
    false,
    'a row with no path draws nothing',
  );
  h.runs.clear(run.runId);
  assert.equal(h.drawn.size, 0, 'clearing the run removes its path too');
});

test('Path draws the row’s path again after the run was hidden from the map', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  const track = [
    { lat: 30, lon: -98 },
    { lat: 31, lon: -97 },
  ];
  h.calls[0].resolve({
    ...answer,
    data: { ...answer.data, evidence: [{ label: 'Pass A', track }] },
  });
  await h.runs.done(run.runId);
  const kinds = () => [...h.drawn].map((artifact) => artifact.kind).sort();
  assert.equal(h.runs.showPath(run.runId, 0), true);
  h.runs.hideArtifacts(run.runId);
  assert.deepEqual(kinds(), [], 'Hide on map takes the path off too');
  assert.equal(
    h.runs.showPath(run.runId, 0),
    true,
    'Path on the same row draws it again, not hides it',
  );
  assert.deepEqual(kinds(), ['marker', 'track']);
  assert.equal(h.runs.get(run.runId).pathShown, 0);
  assert.equal(h.runs.get(run.runId).artifactsShown, true);
  assert.equal(h.runs.showPath(run.runId, 0), false, 'and then hides it');
  assert.deepEqual(kinds(), ['marker']);
});
