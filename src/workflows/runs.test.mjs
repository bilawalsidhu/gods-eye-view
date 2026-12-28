import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, defineTool, ToolError } from '../tools/catalog.js';
import { createWorkflowRegistry } from './registry.js';
import { createRunArtifacts } from './artifacts.js';
import { runStatusText } from './runText.js';
import { createRuns, RUN_TIME_LIMIT_MS, RunError } from './runs.js';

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

test('a workflow that picks its tool per run calls the one its params name', async () => {
  const tool = (name) =>
    defineTool({
      name,
      title: name,
      description: `Answers as ${name}.`,
      inputSchema: { type: 'object', additionalProperties: true },
      run: (args) => ({
        summary: `${name}: ${args.satellite ?? 'all'}`,
        data: {},
      }),
    });
  const catalog = composeCatalog({ tools: [tool('every'), tool('named')] });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'passes',
    tool: 'every',
    toolFor: (params) => (params.satellite ? 'named' : undefined),
    title: 'Passes',
    group: 'monitor',
    appliesTo: { scopes: ['entity'] },
  });
  let id = 0;
  const runs = createRuns({
    registry,
    catalog,
    now: () => 1_700_000_000_000,
    newId: () => `run-${(id += 1)}`,
  });
  const named = runs.start({
    workflowId: 'passes',
    params: { satellite: 'Sentinel-2' },
    scope: entity,
  });
  const done = await runs.done(named.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.equal(done.summary, 'named: Sentinel-2');
  const every = runs.start({ workflowId: 'passes', params: {}, scope: entity });
  assert.equal((await runs.done(every.runId)).summary, 'every: all');
});

test('a toolFor that throws fails its run, and the next run still starts', async () => {
  const catalog = composeCatalog({
    tools: [
      defineTool({
        name: 'every',
        title: 'every',
        description: 'Answers as every.',
        inputSchema: { type: 'object', additionalProperties: true },
        run: () => ({ summary: 'every', data: {} }),
      }),
    ],
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'passes',
    tool: 'every',
    // Throws when a run comes without a satellite.
    toolFor: (params) => (params.satellite.trim() ? 'every' : undefined),
    title: 'Passes',
    group: 'monitor',
    appliesTo: { scopes: ['entity'] },
  });
  let id = 0;
  const runs = createRuns({
    registry,
    catalog,
    now: () => 1_700_000_000_000,
    newId: () => `run-${(id += 1)}`,
  });
  const first = runs.start({ workflowId: 'passes', params: {}, scope: entity });
  const ended = await Promise.race([
    runs.done(first.runId),
    new Promise((resolve) => setTimeout(() => resolve(null), 300)),
  ]);
  assert.equal(ended?.status, 'failed');
  const second = runs.start({
    workflowId: 'passes',
    params: { satellite: 'ISS' },
    scope: entity,
  });
  assert.equal((await runs.done(second.runId)).status, 'succeeded');
});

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

test('a path with its in-view points carries that stretch and its times for a host to mark', async () => {
  const h = setup();
  const run = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  const track = [
    { lat: 30, lon: -98 },
    { lat: 30.5, lon: -97.5 },
    { lat: 31, lon: -97 },
    { lat: 31.5, lon: -96.5 },
  ];
  const window = { from: '2026-12-12T21:30:00Z', to: '2026-12-12T21:41:00Z' };
  h.calls[0].resolve({
    ...answer,
    data: {
      ...answer.data,
      evidence: [
        { label: 'Pass A', track, trackView: [1, 2], window },
        { label: 'Pass B', track, window },
        { label: 'Pass C', track, trackView: [2, 9], window },
        {
          label: 'Pass D',
          track,
          trackView: [1, 2],
          window,
          pass: { before: true, after: false },
        },
        {
          label: 'Pass E',
          track,
          trackView: [1, 2],
          window,
          pass: { before: false, after: true },
        },
      ],
    },
  });
  await h.runs.done(run.runId);
  const shownTrack = () => [...h.drawn].find((a) => a.kind === 'track');
  h.runs.showPath(run.runId, 0);
  assert.deepEqual(shownTrack().inView, {
    positions: track.slice(1, 3),
    from: window.from,
    to: window.to,
  });
  h.runs.showPath(run.runId, 1);
  assert.equal('inView' in shownTrack(), false, 'none without the points');
  h.runs.showPath(run.runId, 2);
  assert.equal('inView' in shownTrack(), false, 'none past the track’s end');
  const stretch = {
    positions: track.slice(1, 3),
    from: window.from,
    to: window.to,
  };
  h.runs.showPath(run.runId, 3);
  assert.deepEqual(shownTrack().inView, { ...stretch, before: true });
  h.runs.showPath(run.runId, 4);
  assert.deepEqual(shownTrack().inView, { ...stretch, after: true });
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

// ---- live workflows ------------------------------------------------------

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
  kind: 'scene',
  bounds: { west: 4, south: 51, east: 5, north: 52 },
  name: 'This view',
};

/** A live workflow whose starts the test settles by hand. */
function liveSetup() {
  const starts = [];
  const stops = [];
  let catalogLoads = 0;
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi', 'scene', 'entity'] },
    live: {
      start: (input) =>
        new Promise((resolve, reject) => {
          starts.push({ ...input, resolve, reject });
        }),
      stop: (run) => {
        stops.push(run);
      },
      panel: { name: 'ImageryPanel' },
    },
  });
  const runs = createRuns({
    registry,
    catalog: () => {
      catalogLoads += 1;
      return composeCatalog({ tools: [] });
    },
  });
  const begin = (scope = AREA, extra = {}) =>
    runs.start({
      workflowId: 'recent_imagery',
      params: { detail: 'auto' },
      scope,
      ...extra,
    });
  return { runs, starts, stops, begin, loads: () => catalogLoads };
}

test('a live run calls start with its place and succeeds live', async () => {
  const { runs, starts, begin, loads } = liveSetup();
  const queued = begin();
  assert.equal(queued.live, true);
  assert.equal(
    queued.liveBadge,
    true,
    'reads LIVE unless its workflow says not',
  );
  await tick();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].place.kind, 'shape');
  assert.equal(starts[0].place.label, 'Area 3');
  assert.deepEqual(starts[0].params, { detail: 'auto' });
  assert.equal(starts[0].run.runId, queued.runId);
  starts[0].resolve({ summary: 'Recent imagery over Area 3' });
  const done = await runs.done(queued.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.live, true);
  assert.equal(done.liveOn, true);
  assert.equal(done.summary, 'Recent imagery over Area 3');
  assert.equal(done.toolSummary, null);
  assert.equal(runs.liveRun('recent_imagery').runId, queued.runId);
  assert.equal(loads(), 0);
});

test('a live run may tell chat more than its card says', async () => {
  const { runs, starts, begin } = liveSetup();
  const { runId } = begin();
  await tick();
  starts[0].resolve({ summary: '', toolSummary: '3 image days found.' });
  const done = await runs.done(runId);
  assert.equal(done.summary, '');
  assert.equal(done.toolSummary, '3 image days found.');
});

test('live start refusal fails the run and keeps no live run', async () => {
  const { runs, starts, begin } = liveSetup();
  const run = begin(VIEW);
  await tick();
  starts[0].resolve({ refused: 'View is 1,400 km wide' });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.deepEqual(done.error, {
    code: 'refused',
    message: 'View is 1,400 km wide',
  });
  assert.equal(done.liveOn, false);
  assert.equal(runs.liveRun('recent_imagery'), null);
});

test('a thrown live start fails as internal', async () => {
  const { runs, starts, begin } = liveSetup();
  const run = begin();
  await tick();
  starts[0].reject(new Error('boom'));
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.equal(done.error.code, 'internal');
  assert.equal(runs.liveRun('recent_imagery'), null);
});

test('a live run past its time limit is stopped, off the map, and says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { runs, starts, stops, begin } = liveSetup();
  const run = begin();
  await tick();
  t.mock.timers.tick(RUN_TIME_LIMIT_MS - 1);
  assert.equal(runs.get(run.runId).status, 'running');
  t.mock.timers.tick(1);
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.equal(done.error.code, 'timeout');
  assert.match(done.error.message, /longer than 10 minutes and was stopped/);
  assert.equal(starts[0].signal.aborted, true);
  assert.equal(stops.length, 1);
  assert.equal(runs.liveRun('recent_imagery'), null);
  // A late answer changes nothing, and the workflow can run again.
  starts[0].resolve({ summary: 'late' });
  await tick();
  assert.equal(runs.get(run.runId).status, 'failed');
  const again = begin();
  await tick();
  starts[1].resolve({ summary: 'in time' });
  assert.equal((await runs.done(again.runId)).status, 'succeeded');
  t.mock.timers.tick(RUN_TIME_LIMIT_MS);
  assert.equal(runs.get(again.runId).status, 'succeeded', 'its timer is gone');
});

test('a tool run past its workflow’s own time limit is stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { runs, registry, calls } = setup();
  registry.replace({ ...registry.get('traffic_cctv'), timeLimitMs: 90_000 });
  const run = runs.start({ workflowId: 'traffic_cctv', scope: entity });
  await tick();
  t.mock.timers.tick(90_000);
  const done = await runs.done(run.runId);
  assert.equal(done.error.code, 'timeout');
  assert.match(done.error.message, /longer than 1\.5 minutes/);
  assert.equal(calls[0].signal.aborted, true);
});

test('an item of a layer the workflow does not name is refused before it runs', () => {
  const { runs } = setup();
  assert.throws(
    () =>
      runs.start({
        workflowId: 'traffic_cctv',
        scope: { ...entity, layer: 'fires' },
      }),
    /does not start from an item of fires/,
  );
});

test('a second live run takes over without stop', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const first = begin(AREA);
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  const second = begin(VIEW);
  await tick();
  starts[1].resolve({});
  await runs.done(second.runId);
  assert.equal(runs.get(first.runId).liveOn, false);
  assert.equal(runs.get(second.runId).liveOn, true);
  assert.equal(runs.liveRun('recent_imagery').runId, second.runId);
  assert.equal(stops.length, 0);
});

test('clear calls stop once for the live run only', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const first = begin(AREA);
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  const second = begin(VIEW);
  await tick();
  starts[1].resolve({});
  await runs.done(second.runId);
  runs.clear(first.runId);
  assert.equal(stops.length, 0);
  runs.clear(second.runId);
  assert.equal(stops.length, 1);
  assert.equal(stops[0].runId, second.runId);
  assert.equal(runs.liveRun('recent_imagery'), null);
});

test('clearing a pending live run stops it once', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const run = begin();
  await tick();
  assert.equal(runs.liveRun('recent_imagery').runId, run.runId);
  runs.clear(run.runId);
  assert.equal(stops.length, 1);
  assert.equal(starts[0].signal.aborted, true);
  starts[0].resolve({});
  await tick();
  assert.equal(runs.get(run.runId), null);
  assert.equal(runs.liveRun('recent_imagery'), null);
  assert.equal(stops.length, 1);
});

test('reopen starts a live run again with its view state', async () => {
  const { runs, starts, begin } = liveSetup();
  const run = begin();
  await tick();
  starts[0].resolve({});
  await runs.done(run.runId);
  runs.saveViewState(run.runId, { a: 'S2:2026-12-04', mode: 0 });
  assert.equal(runs.release('recent_imagery'), true);
  assert.equal(runs.get(run.runId).liveOn, false);
  const reopened = runs.reopen(run.runId);
  assert.equal(reopened.runId, run.runId);
  assert.equal(reopened.status, 'running');
  await tick();
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1].run.viewState, { a: 'S2:2026-12-04', mode: 0 });
  starts[1].resolve({});
  await runs.done(run.runId);
  assert.equal(runs.get(run.runId).liveOn, true);
  assert.equal(runs.liveRun('recent_imagery').runId, run.runId);
});

test('release marks the live run off without stop', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const run = begin();
  await tick();
  starts[0].resolve({});
  await runs.done(run.runId);
  assert.equal(runs.release('recent_imagery'), true);
  assert.equal(runs.get(run.runId).liveOn, false);
  assert.equal(runs.liveRun('recent_imagery'), null);
  assert.equal(runs.release('recent_imagery'), false);
  assert.equal(stops.length, 0);
});

test('replaces forgets the old run without stop', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const first = begin(AREA);
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  const second = begin(VIEW, { replaces: first.runId });
  assert.equal(runs.get(first.runId), null);
  await tick();
  starts[1].resolve({});
  await runs.done(second.runId);
  assert.equal(runs.list().length, 1);
  assert.equal(stops.length, 0);
});

test('a run updated in place keeps the name the person gave it', async () => {
  const { runs, starts, begin } = liveSetup();
  const first = begin(AREA);
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  runs.rename(first.runId, 'Harbour watch');
  const second = begin(VIEW, { replaces: first.runId });
  assert.equal(runs.get(second.runId).name, 'Harbour watch');
});

test('busy applies only while a live start is pending', async () => {
  const { runs, starts, begin } = liveSetup();
  const first = begin(AREA);
  assert.throws(
    () => begin(VIEW),
    (error) => error instanceof RunError && error.code === 'busy',
  );
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  const second = begin(VIEW);
  assert.equal(second.status, 'queued');
});

// ---- names ----------------------------------------------------------------

test('a run keeps its place name; rename gives it the person’s own, empty text the default again', async () => {
  const { runs, begin } = liveSetup();
  const run = begin({ ...AREA, markId: 'mark-3' });
  assert.equal(run.name, null);
  assert.equal(run.placeName, 'Area 3');
  assert.equal(
    runs.rename(run.runId, '  Rotterdam port  ').name,
    'Rotterdam port',
  );
  assert.equal(runs.get(run.runId).name, 'Rotterdam port');
  assert.equal(runs.rename(run.runId, '   ').name, null);
  assert.equal(runs.rename('nope', 'x'), null);
});

test('a drawn shape renamed renames the place of every run on it', async () => {
  const { runs, begin, starts } = liveSetup();
  const first = begin({ ...AREA, markId: 'mark-3' });
  await tick();
  starts[0].resolve({});
  await runs.done(first.runId);
  const other = begin(VIEW);
  assert.equal(runs.renamePlace('mark-3', 'Harbour'), 1);
  assert.equal(runs.get(first.runId).placeName, 'Harbour');
  assert.equal(runs.get(other.runId).placeName, 'This view');
  // Unchanged: nothing published, nothing counted.
  let published = 0;
  runs.subscribe(() => (published += 1));
  assert.equal(runs.renamePlace('mark-3', 'Harbour'), 0);
  assert.equal(published, 0);
});

test('stopLive takes a live run off the map and keeps it listed', async () => {
  const { runs, starts, stops, begin } = liveSetup();
  const run = begin();
  await tick();
  starts[0].resolve({});
  await runs.done(run.runId);
  assert.equal(runs.stopLive(run.runId), true);
  assert.equal(stops.length, 1);
  assert.equal(runs.get(run.runId).liveOn, false);
  assert.equal(runs.liveRun('recent_imagery'), null);
  assert.equal(runs.stopLive(run.runId), false);
  assert.equal(runs.list().length, 1);
});

test('a run keeps the layout its workflow gives, null otherwise', async () => {
  const h = setup();
  h.registry.register({
    workflowId: 'traffic_cctv_list',
    tool: 'verify_traffic_with_cctv',
    title: 'Traffic → camera list',
    group: 'verify',
    appliesTo: { layers: ['traffic'], scopes: ['entity', 'aoi'] },
    toArgs: (params, scope) => ({
      lat: scope.position.lat,
      lon: scope.position.lon,
    }),
    collect: (result) => ({ summary: result.summary, layout: 'passList' }),
  });
  const listed = h.runs.start({
    workflowId: 'traffic_cctv_list',
    scope: entity,
  });
  const plain = h.runs.start({ workflowId: 'traffic_cctv', scope: entity });
  assert.equal(listed.layout, null, 'nothing to lay out before it ends');
  await tick();
  for (const call of h.calls) call.resolve(answer);
  assert.equal((await h.runs.done(listed.runId)).layout, 'passList');
  assert.equal((await h.runs.done(plain.runId)).layout, null);
});

const KM_PER_DEG = 111.32;
/** A drawn square `side` km wide at (lat, lon), as `drawnScopeOf` gives it. */
function squareArea(lat, lon, side, name = 'Lake') {
  const dLat = side / 2 / KM_PER_DEG;
  const dLon = side / 2 / (KM_PER_DEG * Math.cos((lat * Math.PI) / 180));
  const ring = [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
    [lon - dLon, lat - dLat],
  ];
  return {
    kind: 'aoi',
    geometry: 'polygon',
    positions: ring.slice(0, -1).map(([x, y]) => ({ lat: y, lon: x })),
    outline: { type: 'Polygon', coordinates: [ring] },
    name,
  };
}
const LINE = {
  kind: 'aoi',
  geometry: 'line',
  positions: [
    { lat: 39, lon: -120 },
    { lat: 39, lon: -119.9 },
  ],
  name: 'Road',
};

/** An area workflow whose tool answers at once, keeping the scopes it got. */
function areaSetup() {
  const seen = [];
  const tool = defineTool({
    name: 'count_area',
    title: 'Count',
    description: 'Counts in an area.',
    inputSchema: {
      type: 'object',
      properties: { n: { type: 'number' } },
      additionalProperties: false,
    },
    run: () => ({ summary: 'counted', data: {} }),
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'count_area',
    tool: 'count_area',
    title: 'Count',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'] },
    toArgs: (params, scope) => {
      seen.push(scope);
      return { n: 1 };
    },
  });
  const drawn = [];
  const artifacts = createRunArtifacts({
    apply: (artifact) => {
      drawn.push(artifact);
      return () => drawn.splice(drawn.indexOf(artifact), 1);
    },
  });
  let id = 0;
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [tool] }),
    artifacts,
    newId: () => `run-${(id += 1)}`,
  });
  const begin = (scope, params = {}) =>
    runs.start({ workflowId: 'count_area', params, scope });
  return { runs, seen, drawn, begin };
}

test('a tool run gets the buffered scope and keeps the original', async () => {
  const h = areaSetup();
  const lake = squareArea(39, -120, 10);
  const run = h.begin(lake, { buffer_km: 2 });
  const done = await h.runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  const got = h.seen[0];
  assert.equal(got.buffer.km, 2);
  assert.deepEqual(got.buffer.original, lake.outline);
  assert.ok(got.positions.length > 4, 'the rounded corners have points');
  const ring = got.outline.coordinates[0];
  assert.deepEqual(
    got.positions,
    ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
  );
  assert.deepEqual(
    done.resolvedInput.scope,
    lake,
    'the run keeps the original',
  );
  assert.equal(done.resolvedInput.params.buffer_km, 2);
});

test("a live run's place is the buffered shape", async () => {
  const { starts, begin } = liveSetup();
  const lake = squareArea(39, -120, 10);
  begin(lake, { params: { buffer_km: 3 } });
  await tick();
  await tick();
  assert.equal(starts.length, 1);
  const { place } = starts[0];
  assert.equal(place.kind, 'shape');
  const dLat = (5 + 3) / KM_PER_DEG;
  assert.ok(Math.abs(place.bbox.north - (39 + dLat)) < 0.01, 'grown north');
  assert.ok(Math.abs(place.bbox.south - (39 - dLat)) < 0.01, 'grown south');
});

test('a buffer that leaves nothing fails the run', async () => {
  const h = areaSetup();
  const run = h.begin(squareArea(39, -120, 6), { buffer_km: -5 });
  const done = await h.runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.deepEqual(done.error, {
    code: 'refused',
    message: 'A −5 km buffer leaves nothing of this area',
    text: 'A {km} km buffer leaves nothing of this area',
    values: { km: -5 },
  });
  assert.equal(h.seen.length, 0);
});

test('an outline too detailed for a buffer fails the run saying so', async () => {
  const h = areaSetup();
  const pairs = Array.from({ length: 30_000 }, (_, i) => [
    i / 30_000,
    i % 2 ? 1 : 0.1,
  ]);
  const run = h.begin(
    {
      kind: 'aoi',
      geometry: 'polygon',
      positions: pairs.map(([lon, lat]) => ({ lat, lon })),
    },
    { buffer_km: 1 },
  );
  const done = await h.runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.equal(done.error.code, 'refused');
  assert.equal(
    done.error.message,
    'This shape has too many points for a buffer. Simplify it, or run it without one.',
  );
  assert.equal(runStatusText(done), done.error.message);
  // A line has no area to run on without its buffer.
  const line = h.begin(
    {
      kind: 'aoi',
      geometry: 'line',
      positions: Array.from({ length: 70_000 }, (_, i) => ({
        lat: i % 2 ? 1 : 0.1,
        lon: i / 70_000,
      })),
    },
    { buffer_km: 1 },
  );
  assert.equal(
    (await h.runs.done(line.runId)).error.message,
    'This shape has too many points for a buffer. Simplify it first.',
  );
  assert.equal(h.seen.length, 0);
});

test('running again with the same buffer replaces the first run', async () => {
  const h = areaSetup();
  const lake = squareArea(39, -120, 10);
  const first = h.begin(lake, { buffer_km: 2 });
  await h.runs.done(first.runId);
  const again = h.begin(lake, { buffer_km: 2 });
  await h.runs.done(again.runId);
  assert.deepEqual(
    h.runs.list().map((r) => r.runId),
    [again.runId],
  );
  const wider = h.begin(lake, { buffer_km: 4 });
  await h.runs.done(wider.runId);
  assert.equal(h.runs.list().length, 2, 'another buffer is another run');
});

test('a buffer out of range, off the half-kilometre step or shrinking a line is refused', () => {
  const h = areaSetup();
  const lake = squareArea(39, -120, 10);
  for (const km of [60, -6, 0.3, Number.NaN, '2'])
    assert.throws(
      () => h.begin(lake, { buffer_km: km }),
      (error) => error instanceof RunError && error.code === 'invalid_request',
      String(km),
    );
  assert.throws(
    () => h.begin(LINE, { buffer_km: -1 }),
    (error) => error instanceof RunError && error.code === 'invalid_request',
  );
});

test("a pin's buffer grows it into a disc the run works on", async () => {
  const h = areaSetup();
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 39, lon: -120 }],
    outline: { type: 'Point', coordinates: [-120, 39] },
    name: 'Pin 1',
  };
  const run = h.begin(pin, { buffer_km: 1 });
  const done = await h.runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(h.seen[0].geometry, 'polygon');
  assert.ok(h.seen[0].positions.length > 20, 'a round disc');
  assert.deepEqual(done.resolvedInput.scope, pin, 'the run keeps the pin');
  assert.throws(
    () => h.begin(pin, { buffer_km: -1 }),
    (error) => error instanceof RunError && error.code === 'invalid_request',
  );
});

test('a buffer on the view is dropped, and 0 changes nothing', async () => {
  const h = areaSetup();
  const view = {
    kind: 'scene',
    bounds: { west: 4, south: 51, east: 5, north: 52 },
    name: 'This view',
  };
  const onView = h.begin(view, { buffer_km: 2 });
  const doneView = await h.runs.done(onView.runId);
  assert.equal(doneView.status, 'succeeded');
  assert.equal('buffer_km' in doneView.resolvedInput.params, false);
  assert.deepEqual(h.seen[0], view);
  const lake = squareArea(39, -120, 10);
  const zero = h.begin(lake, { buffer_km: 0 });
  await h.runs.done(zero.runId);
  assert.deepEqual(h.seen[1], lake);
  assert.equal(h.seen[1].buffer, undefined);
});

test('a buffered run draws its buffer dashed, a run without one draws none', async () => {
  const h = areaSetup();
  const lake = squareArea(39, -120, 10);
  const run = h.begin(lake, { buffer_km: 2 });
  const done = await h.runs.done(run.runId);
  const [first] = done.mapArtifacts;
  assert.equal(first.kind, 'outline');
  assert.equal(first.dashed, true);
  assert.ok(first.positions.length > 4);
  assert.equal(h.drawn.length, 1, 'shown on the map');
  const plain = h.begin(squareArea(40, -120, 10), {});
  const plainDone = await h.runs.done(plain.runId);
  assert.equal(plainDone.mapArtifacts.length, 0);
});

test("a live run's buffer is drawn dashed too", async () => {
  const drawn = [];
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => ({ summary: 'on' }),
      stop: () => {},
      panel: { name: 'ImageryPanel' },
    },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts: createRunArtifacts({
      apply: (artifact) => {
        drawn.push(artifact);
        return () => drawn.splice(drawn.indexOf(artifact), 1);
      },
    }),
  });
  const run = runs.start({
    workflowId: 'recent_imagery',
    params: { buffer_km: 1 },
    scope: squareArea(39, -120, 10),
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].dashed, true);
  runs.clear(run.runId);
  assert.equal(drawn.length, 0, 'clearing the run removes it');
});

/** A live workflow with a buffer that draws on `drawn`, for the map tests. */
function liveBufferSetup() {
  const drawn = [];
  const layer = { on: false };
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'recent_imagery',
    title: 'Recent imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => ((layer.on = true), { summary: 'on' }),
      stop: () => {
        layer.on = false;
      },
      panel: { name: 'ImageryPanel' },
    },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts: createRunArtifacts({
      apply: (artifact) => {
        drawn.push(artifact);
        return () => drawn.splice(drawn.indexOf(artifact), 1);
      },
    }),
  });
  const begin = (lat, km = 1, side = 10) =>
    runs.start({
      workflowId: 'recent_imagery',
      params: { buffer_km: km },
      scope: squareArea(lat, -120, side),
    });
  return { runs, drawn, layer, begin };
}

test("a buffer that leaves nothing does not leave the last run's imagery on with no run holding it", async () => {
  const h = liveBufferSetup();
  const first = h.begin(39);
  await h.runs.done(first.runId);
  assert.equal(h.layer.on, true);
  const empty = h.begin(41, -5, 6);
  assert.equal((await h.runs.done(empty.runId)).status, 'failed');
  assert.equal(h.layer.on, false, 'the imagery goes off with its run');
  assert.equal(h.runs.liveRun('recent_imagery'), null);
  assert.equal(h.drawn.length, 0, 'and so does its outline');
  assert.equal(h.runs.get(first.runId).liveOn, false);
});

test("a live run's buffer leaves the map with the run: Hide on map, a newer run, the layer off", async () => {
  const hidden = liveBufferSetup();
  const one = hidden.begin(39);
  await hidden.runs.done(one.runId);
  assert.equal(hidden.drawn.length, 1);
  hidden.runs.stopLive(one.runId);
  assert.equal(hidden.drawn.length, 0, 'Hide on map takes it off');
  assert.equal(hidden.runs.get(one.runId).artifactsShown, false);
  hidden.runs.reopen(one.runId);
  await hidden.runs.done(one.runId);
  assert.equal(hidden.drawn.length, 1, 'opened again, it shows again');

  const newer = liveBufferSetup();
  const first = newer.begin(39);
  await newer.runs.done(first.runId);
  const second = newer.begin(41);
  await newer.runs.done(second.runId);
  assert.equal(newer.drawn.length, 1, 'only the run that holds the map');
  assert.equal(newer.runs.get(first.runId).artifactsShown, false);

  const off = liveBufferSetup();
  const only = off.begin(39);
  await off.runs.done(only.runId);
  off.runs.release('recent_imagery');
  assert.equal(off.drawn.length, 0, 'the layer turned off takes it off');
});

test('a workflow with the default arguments never hands buffer_km to its tool', async () => {
  const seen = [];
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'plain',
    tool: 'plain_tool',
    title: 'Plain',
    group: 'detect',
    appliesTo: { scopes: ['aoi'] },
    controls: [{ param: 'limit', kind: 'number', default: 5 }],
  });
  const tool = defineTool({
    name: 'plain_tool',
    title: 'Plain',
    description: 'Plain.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
      additionalProperties: false,
    },
    run: async (args) => (seen.push(args), { summary: 'ok', data: {} }),
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [tool] }),
  });
  const run = runs.start({
    workflowId: 'plain',
    params: { limit: 5, buffer_km: 2 },
    scope: squareArea(39, -120, 10),
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', done.error?.message);
  assert.deepEqual(seen, [{ limit: 5 }]);
});

test('the layer turned off while Run again restarts a buffered live run takes its outline off', async () => {
  const drawn = [];
  let gate = null;
  let starts = 0;
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'imagery',
    title: 'Imagery',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'] },
    live: {
      start: async () => {
        starts += 1;
        if (gate) await gate;
        return { summary: 'on' };
      },
      stop: () => {},
      panel: { name: 'P' },
    },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts: createRunArtifacts({
      apply: (artifact) => (
        drawn.push(artifact),
        () => drawn.splice(drawn.indexOf(artifact), 1)
      ),
    }),
  });
  const d = 5 / 111.32;
  const ring = [
    [-120 - d, 39 - d],
    [-120 + d, 39 - d],
    [-120 + d, 39 + d],
    [-120 - d, 39 + d],
    [-120 - d, 39 - d],
  ];
  const scope = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    outline: { type: 'Polygon', coordinates: [ring] },
    name: 'A',
  };
  const run = runs.start({
    workflowId: 'imagery',
    params: { buffer_km: 1 },
    scope,
  });
  await runs.done(run.runId);
  assert.equal(drawn.length, 1, 'the dashed outline');
  let open;
  gate = new Promise((resolve) => (open = resolve));
  runs.reopen(run.runId);
  for (let i = 0; i < 3; i += 1) await tick();
  assert.equal(starts, 2, 'the restart is under way');
  assert.equal(runs.release('imagery'), true);
  open();
  for (let i = 0; i < 3; i += 1) await tick();
  assert.equal(drawn.length, 0, 'the outline left with the imagery');
  assert.equal(runs.get(run.runId).artifactsShown, false);
});
