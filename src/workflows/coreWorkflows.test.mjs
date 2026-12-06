import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../tools/index.js';
import { createWorkflowRegistry } from './registry.js';
import { createRuns } from './runs.js';
import { CORE_WORKFLOWS, scopeBox, scopePoint } from './coreWorkflows.js';

const cameras = [
  {
    id: 'austin-1',
    name: 'Congress at 6th',
    city: 'Austin',
    provider: 'City of Austin',
    lat: 30.2685,
    lon: -97.7425,
  },
  {
    id: 'austin-2',
    name: 'Lamar at 5th',
    city: 'Austin',
    provider: 'City of Austin',
    lat: 30.2695,
    lon: -97.7535,
  },
  { id: 'far', name: 'Elsewhere', city: 'Oslo', lat: 59.9, lon: 10.7 },
];

// Element sets published for 1 January 2024.
const TLE = `ISS (ZARYA)
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
`;

function setup({ trimmedPacks = [] } = {}) {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      cctv: {
        async getCatalog() {
          return { sources: cameras, trimmedPacks };
        },
      },
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text: TLE };
        },
      },
      clock: { now: () => Date.UTC(2024, 0, 1, 12) },
    },
  });
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  return createRuns({ registry, catalog });
}

const austin = { lat: 30.2672, lon: -97.7431 };

test('the point and box of each scope kind', () => {
  const polygon = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 10, lon: 20 },
      { lat: 12, lon: 20 },
      { lat: 12, lon: 24 },
    ],
  };
  assert.deepEqual(scopeBox(polygon), {
    west: 20,
    south: 10,
    east: 24,
    north: 12,
  });
  assert.deepEqual(scopePoint(polygon), { lat: 11, lon: 22 });
  const across = {
    kind: 'aoi',
    geometry: 'line',
    positions: [
      { lat: 0, lon: 179 },
      { lat: 1, lon: -179 },
    ],
  };
  assert.deepEqual(scopeBox(across), {
    west: 179,
    south: 0,
    east: -179,
    north: 1,
  });
  assert.equal(scopePoint(across).lon, 180);
  const scene = {
    kind: 'scene',
    bounds: { west: -98, south: 30, east: -97, north: 31 },
  };
  assert.deepEqual(scopePoint(scene), { lat: 30.5, lon: -97.5 });
  assert.equal(
    scopeBox({ kind: 'aoi', geometry: 'point', positions: [austin] }),
    null,
  );
  assert.deepEqual(
    scopePoint({ kind: 'entity', layer: 'cctv', id: 'x', position: austin }),
    austin,
  );
});

test('live cameras around an entity: nearest first, a marker each, Open on its camera', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'live_cameras',
    params: { radiusKm: 3 },
    scope: { kind: 'entity', layer: 'traffic', id: 'jam-1', position: austin },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(
    done.evidence.map((e) => [e.label, e.detail, e.open.id]),
    [
      ['Congress at 6th', 'Austin · City of Austin', 'austin-1'],
      ['Lamar at 5th', 'Austin · City of Austin', 'austin-2'],
    ],
  );
  assert.deepEqual(done.evidence[0].at, { lat: 30.2685, lon: -97.7425 });
  assert.equal(done.mapArtifacts.length, 2);
  assert.deepEqual(done.fallbacks, []);
});

test('live cameras in a drawn shape search its box, and an empty answer says the catalog covers selected regions', async () => {
  const runs = setup();
  const empty = runs.start({
    workflowId: 'live_cameras',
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
  const done = await runs.done(empty.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.evidence.length, 0);
  assert.match(done.fallbacks[0].text, /covers selected regions/);
});

test('live cameras note a limit and a trimmed regional pack', async () => {
  const runs = setup({
    trimmedPacks: [
      {
        pack: 'texas',
        served: 10,
        available: 40,
        region: { west: -100, south: 29, east: -96, north: 32 },
      },
    ],
  });
  const run = runs.start({
    workflowId: 'live_cameras',
    params: { limit: 1 },
    scope: {
      kind: 'scene',
      bounds: { west: -98, south: 30, east: -97, north: 31 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.evidence.length, 1);
  assert.deepEqual(
    done.fallbacks.map((f) => [f.text, f.values]),
    [
      [
        'Showing the nearest {returned} of {total} cameras.',
        { returned: 1, total: 2 },
      ],
      [
        '{pack} serves {served} of its {available} cameras.',
        { pack: 'texas', served: 10, available: 40 },
      ],
    ],
  );
});

test('an entity with no position fails the run with a message to show', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'live_cameras',
    scope: { kind: 'entity', layer: 'news', id: 'story-1' },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.equal(done.error.code, 'invalid_arguments');
  assert.match(done.error.message, /no position/);
});

test('the next pass over a drawn point: the satellite, rise, peak and set, and no second pin on the drawing', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { satellite: ' ISS ', minElevationDeg: 10 },
    scope: {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 40.7, lon: -74 }],
      name: 'Spot',
      drawn: true,
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const [satellite, rises, highest, sets] = done.evidence;
  assert.equal(satellite.label, 'ISS (ZARYA)');
  assert.deepEqual(satellite.open, { layerId: 'satellites', id: '25544' });
  assert.equal(rises.label.text, 'Rises');
  assert.match(rises.detail.values.direction.text, /^[NESW]{1,3}$/);
  assert.ok(Date.parse(rises.time) < Date.parse(highest.time));
  assert.ok(Date.parse(highest.time) < Date.parse(sets.time));
  assert.deepEqual(highest.at, { lat: 40.7, lon: -74 });
  assert.deepEqual(done.mapArtifacts, []);
});

test('a typed place gets a pin with its name, the view an unnamed one, a selected item none', async () => {
  const runs = setup();
  const pinsFor = async (scope) => {
    const run = runs.start({ workflowId: 'satellite_pass', scope });
    const done = await runs.done(run.runId);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    return done.mapArtifacts.map(({ kind, label }) => ({ kind, label }));
  };
  const kyiv = { lat: 50.45, lon: 30.52 };
  assert.deepEqual(
    await pinsFor({
      kind: 'aoi',
      geometry: 'point',
      positions: [kyiv],
      name: 'Kyiv',
    }),
    [{ kind: 'marker', label: 'Kyiv' }],
  );
  assert.deepEqual(
    await pinsFor({
      kind: 'scene',
      bounds: { west: 30, south: 50, east: 31, north: 51 },
    }),
    [{ kind: 'marker', label: undefined }],
  );
  assert.deepEqual(
    await pinsFor({
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: kyiv,
    }),
    [],
  );
});

test('a run with no settings is for the ISS; an emptied name with Any category is refused', async () => {
  const runs = setup();
  const scope = { kind: 'aoi', geometry: 'point', positions: [austin] };
  const bare = await runs.done(
    runs.start({ workflowId: 'satellite_pass', scope }).runId,
  );
  assert.equal(bare.status, 'succeeded', JSON.stringify(bare.error));
  assert.equal(bare.evidence[0].label, 'ISS (ZARYA)');
  const emptied = await runs.done(
    runs.start({
      workflowId: 'satellite_pass',
      params: { category: 'any', satellite: ' ' },
      scope,
    }).runId,
  );
  assert.equal(emptied.status, 'failed');
  assert.deepEqual(emptied.error, {
    code: 'invalid_arguments',
    message: 'Give a satellite name or pick a category.',
  });
});

test('no pass in the window is a note, not a failure', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { minElevationDeg: 80, hours: 1 },
    scope: {
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: { lat: 0, lon: 0 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.fallbacks.at(-1), {
    text: 'No pass above {deg}° in the next {hours} hours.',
    values: { deg: 80, hours: 1 },
  });
  assert.equal(done.evidence.length, 1, 'the satellite row only');
});

test('with only visible passes asked for, none to see says so, not "no pass"', async () => {
  const runs = setup();
  const run = runs.start({
    workflowId: 'satellite_pass',
    params: { minElevationDeg: 80, hours: 1, visibleOnly: true },
    scope: {
      kind: 'entity',
      layer: 'cctv',
      id: 'c',
      position: { lat: 0, lon: 0 },
    },
  });
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.fallbacks.at(-1), {
    text: 'No visible pass above {deg}° in the next {hours} hours.',
    values: { deg: 80, hours: 1 },
  });
  assert.deepEqual(done.summary, {
    text: 'No visible pass in the next {hours} hours',
    values: { hours: 1 },
  });
});

test('Next satellite pass does not start from a moving item', () => {
  const runs = setup();
  assert.throws(
    () =>
      runs.start({
        workflowId: 'satellite_pass',
        scope: {
          kind: 'entity',
          layer: 'satellites',
          id: '25544',
          position: { lat: -40, lon: 150 },
          moving: true,
        },
      }),
    { code: 'invalid_scope' },
  );
});
