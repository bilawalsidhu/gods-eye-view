// run_workflow: a workflow started by voice or typed chat on a named place, a
// spot or here, answered with the run's summary once it ends.
import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineKey } from '../workflows/placeScope.js';
import { composeCatalog, defineTool, ToolError } from '../tools/catalog.js';
import { createDefaultPlaceSearch } from '../search/defaults.js';
import { CITY_POIS } from '../cityPois.js';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { runWorkflowAction } from './workflowActions.js';

const VIEW = {
  key: 'view',
  label: 'This view',
  scope: {
    kind: 'scene',
    bounds: { west: 0, south: 0, east: 1, north: 1 },
    name: 'This view',
  },
};

function setup({ scopes = [VIEW], answer } = {}) {
  const calls = [];
  const tool = defineTool({
    name: 'find_cctv_cameras',
    title: 'Cameras',
    description: 'Cameras.',
    inputSchema: { type: 'object', additionalProperties: true },
    run: (args) => {
      calls.push(args);
      return answer ? answer(args) : new Promise(() => {});
    },
  });
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'live_cameras',
    tool: 'find_cctv_cameras',
    title: 'Live cameras here',
    phrases: ['live cameras', 'cameras'],
    group: 'verify',
    appliesTo: { scopes: ['entity', 'aoi', 'scene'] },
    controls: [{ param: 'limit', kind: 'number', default: 25 }],
    toArgs: (params, scope) => ({ ...params, scope }),
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [tool] }),
  });
  const workflows = {
    registry,
    runs,
    scopes: () => scopes,
    start(request) {
      try {
        return { run: runs.start(request) };
      } catch (error) {
        return { error };
      }
    },
  };
  return { workflows, runs, calls };
}

const austin = {
  lat: 30.27,
  lng: -97.74,
  label: 'Austin, Texas',
  viewport: {
    southwest: { lat: 30.1, lng: -97.94 },
    northeast: { lat: 30.52, lng: -97.56 },
  },
};
const placeSearch = (place) => ({
  asked: [],
  async geocode(query) {
    this.asked.push(query);
    return { place };
  },
});

test('a named place is looked up and searched as its area; the answer is the run summary', async () => {
  const { workflows, runs, calls } = setup({
    answer: () => ({ summary: '2 cameras in Austin.', data: {} }),
  });
  const search = placeSearch(austin);
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'live cameras', place: 'Austin' },
    { placeSearch: search },
  );
  assert.deepEqual(search.asked, ['Austin']);
  assert.equal(result.ok, true);
  assert.equal(result.workflow, 'live_cameras');
  assert.equal(result.say, '2 cameras in Austin.');
  assert.equal(result.place, 'Austin, Texas');
  const [run] = runs.list();
  assert.equal(run.origin, 'voice');
  assert.deepEqual(run.resolvedInput.params, { limit: 25 });
  assert.equal(calls[0].scope.geometry, 'polygon');
  assert.equal(calls[0].scope.positions.length, 4);
});

test('a spot said as coordinates is a point; without a place it runs here, or on the one asked for', async () => {
  const view = {
    kind: 'scene',
    bounds: { west: 0, south: 0, east: 1, north: 1 },
    name: 'This view',
  };
  const drawn = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 0 },
      { lat: 1, lon: 1 },
    ],
    name: 'Depot',
  };
  const { workflows, calls } = setup({
    scopes: [
      { key: 'drawn', label: 'Drawn: Depot', scope: drawn },
      { key: 'view', label: 'This view', scope: view },
    ],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  // The place search answers coordinates itself, exactly, with a small box.
  const spot = {
    lat: 50.45,
    lng: 30.52,
    label: '50.45, 30.52',
    types: ['coordinate'],
    exact: true,
    viewport: {
      southwest: { lat: 50.4, lng: 30.47 },
      northeast: { lat: 50.5, lng: 30.57 },
    },
  };
  await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', place: '50.45, 30.52' },
    { placeSearch: placeSearch(spot) },
  );
  assert.deepEqual(calls[0].scope.positions, [{ lat: 50.45, lon: 30.52 }]);
  const options = { placeSearch: placeSearch(null) };
  await runWorkflowAction(workflows, { workflow: 'cameras' }, options);
  assert.equal(calls[1].scope.name, 'Depot', 'here: the best place first');
  await runWorkflowAction(
    workflows,
    { workflow: 'cameras', where: 'view' },
    options,
  );
  assert.equal(calls[2].scope.kind, 'scene');
  const none = await runWorkflowAction(
    workflows,
    { workflow: 'cameras', where: 'selected' },
    options,
  );
  assert.equal(none.ok, false);
  assert.equal(none.code, 'NO_PLACE');
  assert.equal(none.say, 'Nothing with a position is selected.');
});

test('a spot named for a workflow that needs an area says so, and nothing runs', async () => {
  const { workflows, runs } = setup();
  workflows.registry.register({
    workflowId: 'count_ships',
    tool: 'find_cctv_cameras',
    title: 'Count ships',
    group: 'detect',
    appliesTo: { scopes: ['aoi'], geometry: ['polygon'] },
  });
  const pier = {
    lat: 33.74,
    lng: -118.27,
    label: 'Pier 400',
    exact: true,
    types: ['point_of_interest'],
  };
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'count ships', place: 'Pier 400' },
    { placeSearch: placeSearch(pier) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'WRONG_PLACE');
  assert.equal(
    result.say,
    'Count ships needs an area, and Pier 400 is a single spot. Draw an area around it, or name a city or region.',
  );
  assert.equal(runs.list().length, 0);
});

test('a workflow that says what place it needs says so after a refusal', async () => {
  const { workflows, runs } = setup();
  workflows.registry.register({
    workflowId: 'burned',
    tool: 'find_cctv_cameras',
    title: 'Burned',
    group: 'detect',
    appliesTo: { scopes: ['entity'], layers: ['fire-perimeters'] },
    needs: 'Select a fire outline on the map first.',
  });
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'burned', place: 'Pier 400' },
    {
      placeSearch: placeSearch({
        lat: 33.74,
        lng: -118.27,
        label: 'Pier 400',
        exact: true,
        types: ['point_of_interest'],
      }),
    },
  );
  assert.equal(result.code, 'WRONG_PLACE');
  assert.equal(
    result.say,
    'Burned cannot run on Pier 400. Select a fire outline on the map first.',
  );
  assert.equal(runs.list().length, 0);
});

test('a live workflow’s own summary is what chat says', async () => {
  const { workflows } = setup();
  workflows.registry.register({
    workflowId: 'heat_scan',
    title: 'Heat scan',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'] },
    live: {
      start: async () => ({ summary: '3 hot spots in 12 passes' }),
      stop: () => {},
      panel: { name: 'Stub' },
    },
  });
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'heat scan' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(result.say, '3 hot spots in 12 passes');
  assert.equal(result.summary, '3 hot spots in 12 passes');
  assert.equal('found' in result, false, 'a live run counts nothing itself');
});

test('a tool run says how many it found, none included', async () => {
  for (const evidence of [[{ id: 'a' }, { id: 'b' }], []]) {
    const { workflows } = setup({
      answer: () => ({ summary: 'Searched.', data: { evidence } }),
    });
    const result = await runWorkflowAction(
      workflows,
      { workflow: 'cameras' },
      { placeSearch: placeSearch(null) },
    );
    assert.equal(result.found, evidence.length);
  }
});

test('"the selected" is a drawn shape whose card is open', async () => {
  const yard = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 0 },
      { lat: 1, lon: 1 },
    ],
    name: 'Yard',
  };
  const { workflows, calls } = setup({
    scopes: [
      { key: 'drawn', label: 'Drawn: Yard', selected: true, scope: yard },
    ],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  const said = await runWorkflowAction(
    workflows,
    { workflow: 'cameras', where: 'selected' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(said.ok, true);
  assert.equal(calls[0].scope.name, 'Yard');
});

test('"drawn" is the drawn shape whose card is open, else the newest; with none drawn it says so', async () => {
  const shape = (name) => ({
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 0 },
      { lat: 1, lon: 1 },
    ],
    name,
  });
  const view = {
    kind: 'scene',
    bounds: { west: 0, south: 0, east: 1, north: 1 },
    name: 'This view',
  };
  // As runScopes lists them: the open card's shape first, then newest first.
  const picked = setup({
    scopes: [
      { key: 'drawn:old', markId: 'old', selected: true, scope: shape('Yard') },
      { key: 'drawn', markId: 'new', scope: shape('Depot') },
      { key: 'view', scope: view },
    ],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  const options = { placeSearch: placeSearch(null) };
  await runWorkflowAction(
    picked.workflows,
    { workflow: 'cameras', where: 'drawn' },
    options,
  );
  assert.equal(picked.calls[0].scope.name, 'Yard', 'the open card wins');
  const newest = setup({
    scopes: [
      { key: 'drawn', markId: 'new', scope: shape('Depot') },
      { key: 'drawn:old', markId: 'old', scope: shape('Yard') },
      { key: 'view', scope: view },
    ],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  await runWorkflowAction(
    newest.workflows,
    { workflow: 'cameras', where: 'drawn' },
    options,
  );
  assert.equal(newest.calls[0].scope.name, 'Depot', 'else the newest');
  const none = setup({
    scopes: [{ key: 'view', scope: view }],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  const said = await runWorkflowAction(
    none.workflows,
    { workflow: 'cameras', where: 'drawn' },
    options,
  );
  assert.equal(said.code, 'NO_PLACE');
  assert.equal(said.say, 'Draw or select a shape first.');
});

test('a live workflow may tell chat more than its card, and has the last word when time runs out', async () => {
  const { workflows } = setup();
  let tell;
  workflows.registry.register({
    workflowId: 'heat_scan',
    title: 'Heat scan',
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'] },
    live: {
      start: async () => ({ summary: '' }),
      stop: () => {},
      tell: (run, options) => tell(run, options),
      panel: { name: 'Stub' },
    },
  });
  const ask = () =>
    runWorkflowAction(
      workflows,
      { workflow: 'heat scan' },
      { placeSearch: placeSearch(null), waitMs: 20 },
    );
  tell = async (run) => `Found by ${run.workflowId}.`;
  const found = await ask();
  assert.equal(found.say, 'Found by heat_scan.');
  assert.equal(workflows.runs.get(found.runId).summary, '');

  tell = (run, { signal }) =>
    new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve('Still loading.'));
    });
  assert.equal((await ask()).say, 'Still loading.');
  tell = () => new Promise(() => {});
  assert.equal((await ask()).say, 'Heat scan finished.');
  tell = async () => {
    throw new Error('no');
  };
  assert.equal((await ask()).say, 'Heat scan finished.');
});

test('a run longer than the answer may wait is said to be running, not failed, and goes on', async () => {
  let finish;
  const { workflows } = setup({
    answer: () => new Promise((resolve) => (finish = resolve)),
  });
  const said = await runWorkflowAction(
    workflows,
    { workflow: 'cameras', where: 'view' },
    { placeSearch: placeSearch(null), waitMs: 20 },
  );
  assert.equal(said.ok, true);
  assert.equal(said.status, 'running');
  assert.match(said.say, /still running; its result will show in Context/);
  assert.match(said.next, /do not start it again/);
  assert.equal(workflows.runs.get(said.runId).status, 'running');
  finish({ summary: '2 cameras.', data: {} });
  const ended = await workflows.runs.done(said.runId);
  assert.notEqual(ended.status, 'running');
});

test('a place the search matched only in part, and that is something else, is not run on', async () => {
  const church = {
    lat: 53.548,
    lng: 9.979,
    name: 'Church of St. Michael',
    label: 'Church of St. Michael, Neustadt, Hamburg, Germany',
    partial_match: true,
  };
  const { workflows, calls } = setup({
    answer: () => ({ summary: '2 cameras.', data: {} }),
  });
  const missed = await runWorkflowAction(
    workflows,
    { workflow: 'cameras', place: 'Port of Hamburg' },
    { placeSearch: placeSearch(church) },
  );
  assert.equal(missed.code, 'PLACE_NOT_FOUND');
  assert.equal(
    missed.say,
    "I couldn't find Port of Hamburg. The search found only Church of St. Michael, Neustadt, Hamburg, Germany.",
  );
  assert.equal(calls.length, 0);
  // A misspelt name still finds its place.
  const near = await runWorkflowAction(
    workflows,
    { workflow: 'cameras', place: 'Austen' },
    { placeSearch: placeSearch({ ...austin, partial_match: true }) },
  );
  assert.equal(near.place, 'Austin, Texas');
});

test('an unknown workflow names the ones there are; an unknown place, a busy workflow and a failed run say so', async () => {
  const pending = setup();
  const unknown = await runWorkflowAction(
    pending.workflows,
    { workflow: 'dark ships' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(unknown.code, 'UNKNOWN_WORKFLOW');
  assert.deepEqual(unknown.workflows, ['live_cameras']);
  const nowhere = await runWorkflowAction(
    pending.workflows,
    { workflow: 'cameras', place: 'Atlantis' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(nowhere.code, 'PLACE_NOT_FOUND');
  // The first run never answers; a turn that moves on stops waiting.
  const controller = new AbortController();
  const waiting = runWorkflowAction(
    pending.workflows,
    { workflow: 'cameras', where: 'view' },
    { placeSearch: placeSearch(null), signal: controller.signal },
  );
  const busy = await runWorkflowAction(
    pending.workflows,
    { workflow: 'cameras', where: 'view' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(busy.code, 'BUSY');
  controller.abort();
  const left = await waiting;
  assert.equal(left.ok, true);
  assert.equal(left.status, 'running');
  assert.match(left.say, /still running/);
  const failing = setup({
    answer: () => {
      throw new ToolError('unavailable', 'The camera catalog is unavailable.');
    },
  });
  const failed = await runWorkflowAction(
    failing.workflows,
    { workflow: 'cameras', where: 'view' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.say, 'The camera catalog is unavailable.');
  assert.equal(
    (await runWorkflowAction(null, { workflow: 'cameras' }, {})).code,
    'UNAVAILABLE',
  );
});

function coreWorkflows(scopes = []) {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  const started = [];
  return {
    started,
    registry,
    scopes: () => scopes,
    start(request) {
      started.push(request);
      return { run: { runId: `r${started.length}` } };
    },
    runs: {
      done: async () => ({
        status: 'succeeded',
        toolSummary: 'ok',
        evidence: [],
      }),
      get: () => null,
    },
  };
}

test('a bundled city is searched as the city, not as a point at its first landmark', async () => {
  let fetched = 0;
  const search = createDefaultPlaceSearch({
    presets: CITY_POIS,
    resolveApiKey: () => '',
    fetchImpl: async () => {
      fetched += 1;
      throw new Error('offline');
    },
    endpoints: { photon: null, nominatim: 'https://invalid.example/' },
  });
  const workflows = coreWorkflows();
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'live cameras', place: 'Austin' },
    { placeSearch: search },
  );
  assert.equal(result.ok, true);
  assert.equal(fetched, 0, 'the bundled city answers');
  const { scope } = workflows.started[0];
  assert.equal(scope.geometry, 'polygon');
  assert.ok(CORE_WORKFLOWS[0].toArgs({ limit: 25 }, scope).area.bbox);
});

test('here, a workflow skips a place it does not take: a moving item is no observer', async () => {
  const iss = {
    key: 'selected',
    label: 'Selected: ISS',
    scope: {
      kind: 'entity',
      layer: 'satellites',
      id: '25544',
      position: { lat: -40, lon: 150 },
      name: 'ISS',
      moving: true,
    },
  };
  const workflows = coreWorkflows([iss, VIEW]);
  await runWorkflowAction(
    workflows,
    { workflow: 'next satellite pass' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(workflows.started[0].scope.kind, 'scene');
  await runWorkflowAction(
    workflows,
    { workflow: 'live cameras' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(workflows.started[1].scope.id, '25544', 'cameras near it do');
});

const RESOLVED = {
  key: 'drawn',
  label: 'Lake Tahoe',
  markId: 'm7',
  scope: {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 39.0, lon: -120.1 },
      { lat: 39.0, lon: -120.0 },
      { lat: 39.1, lon: -120.0 },
    ],
    name: 'Lake Tahoe',
    markId: 'm7',
    areaId: 'drawn:m7',
    resolvedAreaId: 'osm:r42',
    drawn: true,
  },
};

test('runs on the area resolve_area drew, with the buffer asked for', async () => {
  const workflows = coreWorkflows([VIEW, RESOLVED]);
  const result = await runWorkflowAction(
    workflows,
    {
      workflow: 'live_cameras',
      areaId: 'osm:r42',
      buffer_km: 2,
      place: 'Reno',
    },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(result.ok, true);
  assert.equal(
    workflows.started[0].scope,
    RESOLVED.scope,
    'the area drawn, not a place search',
  );
  assert.equal(workflows.started[0].params.buffer_km, 2);
  const byMark = coreWorkflows([VIEW, RESOLVED]);
  await runWorkflowAction(
    byMark,
    { workflow: 'live_cameras', areaId: 'drawn:m7' },
    {},
  );
  assert.equal(
    byMark.started[0].scope,
    RESOLVED.scope,
    'a drawn area’s own id works too',
  );
  assert.equal('buffer_km' in byMark.started[0].params, false);
});

test('an area resolve_area drew runs over every part it resolved, not the drawing', async () => {
  // 30 islands in a row, 0.1° apart: the drawing keeps the 24 largest.
  const island = (i) => [
    [
      [120 + i * 0.2, 10],
      [120.1 + i * 0.2, 10],
      [120.1 + i * 0.2, 10.1 + i * 0.001],
      [120 + i * 0.2, 10.1],
      [120 + i * 0.2, 10],
    ],
  ];
  const geometry = Array.from({ length: 30 }, (_, i) => island(i));
  const drawn = {
    ...RESOLVED,
    scope: {
      ...RESOLVED.scope,
      outline: { type: 'MultiPolygon', coordinates: geometry.slice(6) },
    },
  };
  const workflows = coreWorkflows([VIEW, drawn]);
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', areaId: 'osm:r42' },
    { areaOf: (id) => (id === 'osm:r42' ? { geometry } : null) },
  );
  assert.equal(result.ok, true);
  const { scope } = workflows.started[0];
  assert.equal(scope.outline.type, 'MultiPolygon');
  assert.equal(scope.outline.coordinates.length, 30, 'no island dropped');
  const lons = scope.positions.map(({ lon }) => lon);
  assert.ok(Math.min(...lons) <= 120.0001, 'the first island is in');
  assert.ok(Math.max(...lons) > 125.89, 'the last island is in');
  assert.equal(outlineKey(scope), outlineKey(drawn.scope), 'not modified');
  assert.equal(scope.resolvedAreaId, 'osm:r42');
  assert.equal(scope.markId, 'm7', 'Areas still finds the run by its mark');
  const gone = coreWorkflows([VIEW, drawn]);
  await runWorkflowAction(
    gone,
    { workflow: 'live_cameras', areaId: 'osm:r42' },
    { areaOf: () => null },
  );
  assert.equal(
    gone.started[0].scope,
    drawn.scope,
    'with the area gone from the store (a reload), the drawing it left',
  );
});

test('a place found by name runs on its boundary, not on the box around it', async () => {
  // Hamburg's box reaches its island in the North Sea.
  const hamburg = {
    lat: 53.55,
    lng: 10,
    label: 'Hamburg, Germany',
    types: ['locality', 'political'],
    viewport: {
      southwest: { lat: 53.4, lng: 8.42 },
      northeast: { lat: 53.96, lng: 10.33 },
    },
  };
  const square = (west, south, east, north) => [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
  const city = {
    geometry: [
      square(9.73, 53.4, 10.33, 53.74),
      square(8.42, 53.9, 8.55, 53.96),
    ],
    bbox: [8.42, 53.4, 10.33, 53.96],
    approximate: false,
  };
  const run = async (record, appliesTo = {}) => {
    const workflows = setup().workflows;
    workflows.registry.register({
      workflowId: 'count_area',
      tool: 'find_cctv_cameras',
      title: 'Count',
      group: 'verify',
      appliesTo: { scopes: ['aoi'], geometry: ['polygon'], ...appliesTo },
      toArgs: (params, scope) => ({ scope }),
    });
    const asked = [];
    const result = await runWorkflowAction(
      workflows,
      { workflow: 'count_area', place: 'Hamburg' },
      {
        placeSearch: placeSearch(hamburg),
        findArea: async (ask) => {
          asked.push(ask);
          if (record instanceof Error) throw record;
          return record;
        },
        waitMs: 0,
      },
    );
    return {
      result,
      asked,
      scope: workflows.runs.list()[0].resolvedInput.scope,
    };
  };
  const found = await run(city);
  assert.deepEqual(found.asked, [{ query: 'Hamburg, Germany', level: 'city' }]);
  assert.equal(found.scope.outline.type, 'MultiPolygon');
  assert.equal(found.scope.name, 'Hamburg, Germany');
  assert.equal(found.scope.resolvedAreaId, undefined, 'nothing is on the map');
  assert.equal(found.result.note, undefined);
  // A source's boundary may cross itself, which a count refuses.
  const crossed = structuredClone(city);
  crossed.geometry[0][0].splice(2, 1, [10.33, 53.76], [10.35, 53.74]);
  const { outline } = (await run(crossed)).scope;
  assert.deepEqual(outline.coordinates[0][0][2], [10.33, 53.74]);
  // No boundary, a rough circle, a larger unit of the name, one elsewhere: the box, and said so.
  for (const record of [
    null,
    new Error('down'),
    { ...city, approximate: true },
    { ...city, bbox: [5, 50, 15, 56] },
    { ...city, bbox: [-1, 50, 1, 51] },
  ]) {
    const { scope, result } = await run(record);
    assert.equal(scope.outline, undefined);
    assert.equal(scope.positions.length, 4);
    assert.match(result.say, /^The boundary of Hamburg was not found/);
  }
  // Ships lie off a port city: the workflow asks for the box.
  const boxed = await run(city, { placeBox: true });
  assert.deepEqual(boxed.asked, []);
  assert.equal(boxed.scope.outline, undefined);
  assert.equal(boxed.result.note, undefined);
});

test('an unknown area is refused', async () => {
  const workflows = coreWorkflows([VIEW, RESOLVED]);
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', areaId: 'osm:r1' },
    {},
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'AREA_NOT_FOUND');
  assert.equal(result.say, 'That area is not on the map: draw it first.');
  assert.equal(workflows.started.length, 0);
});

test('buffer_km is dropped for a workflow without buffers, or the view', async () => {
  const pass = coreWorkflows([VIEW, RESOLVED]);
  await runWorkflowAction(
    pass,
    { workflow: 'satellite_pass', areaId: 'osm:r42', buffer_km: 3 },
    {},
  );
  assert.equal(pass.started[0].workflowId, 'satellite_pass');
  assert.equal('buffer_km' in pass.started[0].params, false);
  const view = coreWorkflows([VIEW]);
  await runWorkflowAction(
    view,
    { workflow: 'live_cameras', where: 'view', buffer_km: 3 },
    {},
  );
  assert.equal('buffer_km' in view.started[0].params, false);
});

test('typed chat runs say chat; voice runs say voice', async () => {
  const chat = coreWorkflows([VIEW, RESOLVED]);
  await runWorkflowAction(
    chat,
    { workflow: 'live_cameras', areaId: 'osm:r42' },
    { origin: 'chat' },
  );
  assert.equal(chat.started[0].origin, 'chat');
  const voice = coreWorkflows([VIEW, RESOLVED]);
  await runWorkflowAction(
    voice,
    { workflow: 'live_cameras', areaId: 'osm:r42' },
    {},
  );
  assert.equal(voice.started[0].origin, 'voice');
});

test('a buffer the run refuses says why, for the model to say', async () => {
  const { workflows } = setup({ scopes: [VIEW, RESOLVED] });
  const off = await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', areaId: 'osm:r42', buffer_km: 0.3 },
    {},
  );
  assert.equal(off.ok, false);
  assert.equal(off.code, 'INVALID_BUFFER');
  assert.match(off.say, /0\.5 km/);
  const far = await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', areaId: 'osm:r42', buffer_km: 80 },
    {},
  );
  assert.equal(far.code, 'INVALID_BUFFER');
  assert.match(far.say, /-5 to 50 km/);
});

test('an ISS phrase asks for the ISS; another name for the workflow keeps its Setup start', async () => {
  const workflows = coreWorkflows([VIEW]);
  await runWorkflowAction(
    workflows,
    { workflow: 'next ISS pass' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(workflows.started[0].params.satellite, 'ISS');
  assert.deepEqual(workflows.started[0].params.category, ['stations']);
  await runWorkflowAction(
    workflows,
    { workflow: 'satellite pass' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(workflows.started[1].params.satellite, '');
  assert.deepEqual(workflows.started[1].params.category, ['imaging']);
});

test('a satellite said is the run’s satellite, over the phrase’s own, on a workflow that takes one', async () => {
  const workflows = coreWorkflows([VIEW]);
  for (const [workflow, satellite] of [
    ['satellite_pass', 'Landsat 9'],
    ['satellite_passes', 'Sentinel-2B'],
    ['next ISS pass', 'Tiangong'],
  ])
    await runWorkflowAction(
      workflows,
      { workflow, satellite: ` ${satellite} ` },
      { placeSearch: placeSearch(null) },
    );
  assert.deepEqual(
    workflows.started.map((request) => [
      request.workflowId,
      request.params.satellite,
    ]),
    [
      ['satellite_pass', 'Landsat 9'],
      ['satellite_passes', 'Sentinel-2B'],
      ['satellite_pass', 'Tiangong'],
    ],
  );
  // An empty one keeps the workflow's own start.
  await runWorkflowAction(
    workflows,
    { workflow: 'satellite_pass', satellite: '  ' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(workflows.started[3].params.satellite, '');
});

test('a satellite said for a workflow that takes none is refused before the place is looked up', async () => {
  const { workflows, calls } = setup();
  const search = placeSearch(austin);
  const answer = await runWorkflowAction(
    workflows,
    { workflow: 'live_cameras', place: 'Austin', satellite: 'Landsat 9' },
    { placeSearch: search },
  );
  assert.equal(answer.ok, false);
  assert.equal(answer.code, 'NO_SATELLITE');
  assert.match(answer.say, /does not take a satellite/);
  assert.deepEqual(search.asked, []);
  assert.deepEqual(calls, []);
});

test('a place named like one of your areas is that area: "London" or "London area" before the map', async () => {
  const shape = (name) => ({
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 51, lon: 0 },
      { lat: 52, lon: 0 },
      { lat: 52, lon: 1 },
    ],
    name,
  });
  const yours = setup({
    scopes: [
      { key: 'drawn', markId: 'home', scope: shape('Docks') },
      { key: 'drawn:ldn', markId: 'ldn', scope: shape('London') },
      VIEW,
    ],
    answer: () => ({ summary: 'No cameras found.', data: {} }),
  });
  const search = placeSearch(austin);
  for (const place of ['London', 'london area', 'the London area']) {
    await runWorkflowAction(
      yours.workflows,
      { workflow: 'cameras', place },
      { placeSearch: search },
    );
    assert.equal(yours.calls.at(-1).scope.name, 'London', place);
  }
  assert.deepEqual(search.asked, [], 'never looked up on the map');
  // Drawn-area words sent as the place are the drawn shape too.
  for (const place of ['my area', 'the drawn area', 'this shape']) {
    await runWorkflowAction(
      yours.workflows,
      { workflow: 'cameras', place },
      { placeSearch: search },
    );
    assert.equal(yours.calls.at(-1).scope.name, 'Docks', place);
  }
  assert.deepEqual(search.asked, [], 'drawn words are never looked up');
  // No area named Austin: looked up on the map.
  await runWorkflowAction(
    yours.workflows,
    { workflow: 'cameras', place: 'Austin' },
    { placeSearch: search },
  );
  assert.deepEqual(search.asked, ['Austin']);
});

// A workflow with one control of each kind a caller may set.
function tuned() {
  const made = setup({ answer: () => ({ summary: 'Searched.', data: {} }) });
  const options = [{ value: 'a' }, { value: 'b' }];
  made.workflows.registry.register({
    workflowId: 'survey',
    tool: 'find_cctv_cameras',
    title: 'Survey',
    phrases: ['long survey'],
    phraseParams: { 'long survey': { hours: 72, tags: ['a', 'b'] } },
    group: 'detect',
    appliesTo: { scopes: ['aoi', 'scene'] },
    controls: [
      { param: 'hours', kind: 'number', min: 1, max: 72, default: 24 },
      { param: 'wide', kind: 'toggle', default: false },
      { param: 'mode', kind: 'select', options, default: 'a' },
      { param: 'tags', kind: 'chips', options, default: ['a'] },
      { param: 'note', kind: 'text', default: '' },
      { param: 'since', kind: 'date' },
    ],
  });
  return made;
}
const SURVEY_TAKES = [
  { param: 'hours', kind: 'number', min: 1, max: 72 },
  { param: 'wide', kind: 'toggle' },
  { param: 'mode', kind: 'select', options: ['a', 'b'] },
  { param: 'tags', kind: 'chips', options: ['a', 'b'] },
  { param: 'note', kind: 'text' },
  { param: 'since', kind: 'date' },
];

test('params set the workflow’s own controls, over its defaults and the phrase’s', async () => {
  const { workflows, runs } = tuned();
  const params = {
    hours: 72,
    wide: true,
    mode: 'b',
    tags: ['b', 'a'],
    note: 'x',
    since: '2026-02-01',
  };
  const search = placeSearch(austin);
  const all = await runWorkflowAction(
    workflows,
    { workflow: 'survey', params },
    { placeSearch: search },
  );
  assert.equal(all.ok, true);
  assert.deepEqual(runs.list()[0].resolvedInput.params, {
    ...params,
    tags: ['a', 'b'],
  });
  await runWorkflowAction(
    workflows,
    { workflow: 'long survey', params: { hours: 1 } },
    { placeSearch: search },
  );
  assert.deepEqual(runs.list()[0].resolvedInput.params, {
    hours: 1,
    wide: false,
    mode: 'a',
    tags: ['a', 'b'],
    note: '',
  });
});

test('a param the workflow does not take, or a value it does not, is refused with what it takes', async () => {
  for (const [params, code, say] of [
    [{ colour: 'red' }, 'UNKNOWN_PARAM', /^Survey does not take colour\./],
    [{ constructor: 1 }, 'UNKNOWN_PARAM', /does not take constructor/],
    [{ buffer_km: 2 }, 'UNKNOWN_PARAM', /does not take buffer_km/],
    [{ hours: 73 }, 'INVALID_PARAM', /^Survey: hours must be from 1 to 72\.$/],
    [{ hours: 0 }, 'INVALID_PARAM', /hours must be from 1 to 72/],
    [{ hours: '24' }, 'INVALID_PARAM', /hours must be a number/],
    [{ hours: 2, mode: 'c' }, 'INVALID_PARAM', /mode must be one of a, b/],
    [['hours'], 'INVALID_PARAM', /params must be/],
    ['hours=2', 'INVALID_PARAM', /params must be/],
  ]) {
    const { workflows, runs, calls } = tuned();
    const search = placeSearch(austin);
    const refused = await runWorkflowAction(
      workflows,
      { workflow: 'survey', place: 'Austin', params },
      { placeSearch: search },
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.code, code, JSON.stringify(params));
    assert.match(refused.say, say);
    assert.deepEqual(refused.takes, SURVEY_TAKES);
    assert.deepEqual(search.asked, [], 'refused before the place is looked up');
    assert.equal(runs.list().length, 0);
    assert.deepEqual(calls, []);
  }
});

test('satellite and buffer_km win over the same thing in params', async () => {
  const workflows = coreWorkflows([VIEW, RESOLVED]);
  await runWorkflowAction(
    workflows,
    {
      workflow: 'next ISS pass',
      satellite: 'Tiangong',
      params: { satellite: 'Landsat 9', hours: 48 },
    },
    {},
  );
  assert.equal(workflows.started[0].params.satellite, 'Tiangong');
  assert.equal(workflows.started[0].params.hours, 48);
  await runWorkflowAction(
    workflows,
    {
      workflow: 'live_cameras',
      areaId: 'osm:r42',
      buffer_km: 2,
      params: { limit: 5 },
    },
    {},
  );
  assert.equal(workflows.started[1].params.limit, 5);
  assert.equal(workflows.started[1].params.buffer_km, 2);
});

test('a workflow that also runs on a place still runs with a place control left empty', async () => {
  const { workflows, runs } = setup({
    answer: () => ({ summary: 'Searched.', data: {} }),
  });
  workflows.registry.register({
    workflowId: 'compare',
    tool: 'find_cctv_cameras',
    title: 'Compare',
    group: 'detect',
    appliesTo: { scopes: ['scene'] },
    controls: [{ param: 'other', kind: 'place' }],
  });
  const result = await runWorkflowAction(
    workflows,
    { workflow: 'compare' },
    { placeSearch: placeSearch(null) },
  );
  assert.equal(result.ok, true);
  assert.equal(runs.list()[0].resolvedInput.params.other, null);
});

/** A workflow of lines that reads the names of its own things. */
function reads(fromWords, { scopes = [VIEW], ...more } = {}) {
  const { workflows, runs } = setup({ scopes });
  const started = [];
  workflows.registry.register({
    workflowId: 'river_watch',
    title: 'River watch',
    group: 'monitor',
    appliesTo: { scopes: ['aoi'], geometry: ['line'] },
    live: {
      start: async ({ place, params }) => {
        started.push({ place, params });
        return { summary: '3 boats' };
      },
      stop: () => {},
      panel: { name: 'Stub' },
    },
    fromWords,
    ...more,
  });
  return { workflows, runs, started };
}
const RIVER = {
  kind: 'aoi',
  geometry: 'line',
  positions: [
    { lat: 0, lon: 0 },
    { lat: 1, lon: 1 },
  ],
  name: 'Elbe',
};
const ask = (workflows, args, place = austin) =>
  runWorkflowAction(
    workflows,
    { workflow: 'river_watch', ...args },
    { placeSearch: placeSearch(place) },
  );

test('a workflow with names of its own runs on what it reads in the words, and the answer says what', async () => {
  const heard = [];
  const { workflows, started } = reads(
    async ({ said, params, scopeOf, scopes }) => {
      heard.push([
        said,
        params,
        (await scopeOf())?.name,
        (await scopeOf('Reno'))?.name,
        scopes.length,
      ]);
      return {
        scope: RIVER,
        params: { depth: 4 },
        note: 'The Elbe near Austin.',
      };
    },
  );
  const result = await ask(workflows, { place: 'the Elbe' });
  assert.deepEqual(heard, [
    ['the Elbe', {}, 'Austin, Texas', 'Austin, Texas', 1],
  ]);
  assert.equal(result.ok, true, result.say);
  assert.equal(result.place, 'Elbe');
  assert.equal(result.note, 'The Elbe near Austin.');
  assert.equal(result.say, 'The Elbe near Austin. 3 boats');
  assert.equal(result.summary, '3 boats');
  assert.deepEqual(started[0].params, { depth: 4 });
});

test('several things it may mean come back to choose from, none as a reason; neither starts a run', async () => {
  const candidates = [
    { id: 'r1', name: 'Elbe' },
    { id: 'r2', name: 'White Elbe' },
  ];
  const several = reads(async () => ({ candidates, say: 'Two rivers.' }));
  const which = await ask(several.workflows, { place: 'Elbe' });
  assert.equal(which.ok, false);
  assert.equal(which.code, 'NEEDS_CLARIFICATION');
  assert.equal(which.needsClarification, true);
  assert.equal(which.say, 'Two rivers.');
  assert.deepEqual(which.candidates, candidates);
  assert.match(which.then, /place set to that candidate id/);
  const none = reads(async () => ({ refused: 'No river is called Styx.' }));
  const refused = await ask(none.workflows, { place: 'Styx' });
  assert.equal(refused.ok, false);
  assert.equal(refused.say, 'No river is called Styx.');
  const broken = reads(async () => {
    throw new Error('HTTP 503');
  });
  const failed = await ask(broken.workflows, { place: 'Elbe' });
  assert.equal(failed.code, 'LOOKUP_FAILED');
  assert.equal(failed.say, 'River watch could not look that up. Try again.');
  for (const each of [several, none, broken])
    assert.equal(each.runs.list().length, 0);
});

test('words it leaves alone go by the usual rules', async () => {
  const drawn = { key: 'drawn', markId: 'm1', scope: RIVER };
  const heard = [];
  const { workflows, started } = reads(
    async ({ said, where }) => {
      heard.push([said, where]);
      return null;
    },
    { scopes: [drawn, VIEW] },
  );
  const result = await ask(workflows, { place: 'my area' });
  assert.deepEqual(heard, [['', 'drawn']], 'the drawn shape is no name');
  assert.equal(result.say, '3 boats');
  assert.equal('note' in result, false);
  assert.equal(started.length, 1);
  const place = await ask(workflows, { place: 'Austin' });
  assert.equal(place.code, 'WRONG_PLACE');
});

test('an area or a place given beside the words is told apart from the words', async () => {
  const heard = [];
  const { workflows } = reads(
    async ({ scopeOf }) => {
      heard.push((await scopeOf(''))?.name ?? null);
      return { refused: 'No.' };
    },
    { scopes: [VIEW, RESOLVED] },
  );
  await ask(workflows, { place: 'Elbe' });
  await ask(workflows, { place: 'Elbe', where: 'here' });
  await ask(workflows, { place: 'Elbe', where: 'view' });
  await ask(workflows, { place: 'Elbe', areaId: 'osm:r42' });
  assert.deepEqual(heard, [null, null, 'This view', RESOLVED.scope.name]);
});

test('a param the Setup panel describes is set by name and checked as a control is; the rest are not taken', async () => {
  const { workflows, started } = reads(async () => null, {
    scopes: [{ key: 'drawn', markId: 'm1', scope: RIVER }],
    setupPanel: {
      component: { name: 'Pick' },
      params: ['day', 'pick'],
      inputs: [{ param: 'day', kind: 'number', min: 1, whole: true }],
    },
  });
  assert.equal((await ask(workflows, { params: { day: 3 } })).ok, true);
  assert.deepEqual(started[0].params, { day: 3 });
  const half = await ask(workflows, { params: { day: 1.5 } });
  assert.equal(half.code, 'INVALID_PARAM');
  assert.match(half.say, /day must be a whole number/);
  assert.deepEqual(half.takes, [
    { param: 'day', kind: 'number', min: 1, whole: true },
  ]);
  const own = await ask(workflows, { params: { pick: 'x' } });
  assert.equal(own.code, 'UNKNOWN_PARAM');
});

test('a workflow of areas runs on a spot or a line grown by the buffer asked for, and on the view', async () => {
  const area = (scopes) => {
    const made = setup({ scopes });
    const started = [];
    made.workflows.registry.register({
      workflowId: 'survey_area',
      title: 'Survey',
      group: 'detect',
      appliesTo: { scopes: ['aoi'], geometry: ['polygon'] },
      live: {
        start: async ({ place }) => {
          started.push(place);
          return { summary: 'Surveyed' };
        },
        stop: () => {},
        panel: { name: 'Stub' },
      },
    });
    const run = (args, place) =>
      runWorkflowAction(
        made.workflows,
        { workflow: 'survey_area', ...args },
        { placeSearch: placeSearch(place) },
      );
    return { run, started };
  };
  const plant = {
    lat: 50,
    lng: 10,
    label: 'Plant',
    exact: true,
    types: ['point_of_interest'],
  };
  const { run, started } = area([VIEW]);
  assert.equal((await run({ place: 'Plant' }, plant)).code, 'WRONG_PLACE');
  const grown = await run({ place: 'Plant', buffer_km: 2 }, plant);
  assert.equal(grown.ok, true, grown.say);
  assert.equal(grown.place, 'Plant');
  const { bbox, outline } = started[0];
  assert.equal(outline.type, 'Polygon');
  assert.ok(Math.abs((bbox.north - bbox.south) * 111.2 - 4) < 0.1);
  const wide = await run({ place: 'Plant', buffer_km: 80 }, plant);
  assert.equal(wide.code, 'INVALID_BUFFER');
  // A track too detailed to grow is refused, not thrown.
  const track = {
    kind: 'aoi',
    geometry: 'line',
    name: 'Track',
    markId: 'track-1',
    positions: Array.from({ length: 70_000 }, (_, i) => ({
      lat: i % 2 ? 1 : 0.1,
      lon: i / 70_000,
    })),
  };
  const lines = area([{ key: 'drawn:track-1', label: 'Track', scope: track }]);
  const fine = await lines.run({ areaId: 'track-1', buffer_km: 1 });
  assert.equal(fine.code, 'INVALID_BUFFER');
  assert.match(fine.say, /too many points/);
  // Here, with nothing selected or drawn: the ground in view.
  assert.equal((await run({})).ok, true);
  assert.deepEqual(started[1].bbox, { west: 0, south: 0, east: 1, north: 1 });
  assert.equal((await run({ where: 'view' })).ok, true);
  // Something selected that it cannot run on is not quietly the view.
  const ship = {
    key: 'selected',
    scope: { kind: 'entity', layer: 'ships', id: '1', name: 'Ship' },
  };
  assert.equal((await area([ship, VIEW]).run({})).code, 'NO_PLACE');
  // The whole globe is no area.
  const globe = {
    ...VIEW,
    scope: {
      ...VIEW.scope,
      bounds: { west: -180, south: -90, east: 180, north: 90 },
    },
  };
  assert.equal((await area([globe]).run({})).code, 'NO_PLACE');
});
