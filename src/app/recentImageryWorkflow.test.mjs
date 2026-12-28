// src/app/recentImageryWorkflow.test.mjs — Recent Imagery as a live
// workflow: a run sets the layer's area and settings and turns it on, Remove
// turns it off, and the guard keeps "imagery on the map" and "one live run"
// in step whichever way the layer was switched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { composeCatalog } from '../tools/catalog.js';
import { useRunsStore } from '../ui/stores/runs.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import {
  RECENT_IMAGERY_WORKFLOW,
  installRecentImageryWorkflow,
  keepImageryView,
} from './recentImageryWorkflow.js';

const LAYER = 'recent-imagery';
const VIEW_BOX = { west: 4, south: 51.5, east: 4.6, north: 52 };

function fakeLayer({ box = null, refuse = null } = {}) {
  const calls = [];
  const listeners = new Set();
  const state = {
    box,
    boxError: null,
    alpha: 1,
    showClouds: false,
    params: {
      a: null,
      b: null,
      mode: 0,
      split: 50,
      detail: 'auto',
      maxCloud: 'any',
      satellite: 'any',
      kind: 'optical',
      show: '',
    },
    stashes: {},
  };
  const take = (name, next) => {
    if (refuse) {
      state.boxError = refuse;
      return false;
    }
    state.box = next;
    state.boxError = null;
    return true;
  };
  const quantized = () =>
    state.box
      ? {
          west: Math.round(state.box.west * 1e5),
          south: Math.round(state.box.south * 1e5),
          east: Math.round(state.box.east * 1e5),
          north: Math.round(state.box.north * 1e5),
        }
      : { west: null, south: null, east: null, north: null };
  const layer = {
    calls,
    state,
    setBox: (next) => (calls.push(['setBox', next]), take('setBox', next)),
    boxFromOutline: (outline) => (
      calls.push(['boxFromOutline', outline]),
      take('site', outline)
    ),
    boxFromPinAt: (lon, lat) => (
      calls.push(['boxFromPinAt', lon, lat]),
      take('pin', {
        west: lon - 0.05,
        south: lat - 0.05,
        east: lon + 0.05,
        north: lat + 0.05,
      })
    ),
    useCurrentView: () => (
      calls.push(['useCurrentView']),
      take('view', VIEW_BOX)
    ),
    setParams: (params) => {
      calls.push(['setParams', params]);
      Object.assign(state.params, params);
      return true;
    },
    setAlpha: (value) => {
      calls.push(['setAlpha', value]);
      state.alpha = value;
    },
    setShowClouds: (on) => {
      calls.push(['setShowClouds', on]);
      state.showClouds = on;
    },
    getKindStashes: () => structuredClone(state.stashes),
    restoreKindStashes: (stashes) => {
      calls.push(['restoreKindStashes', stashes]);
      state.stashes = structuredClone(stashes ?? {});
    },
    getParams: () => ({ ...quantized(), ...state.params, viirs: false }),
    getSnapshot: () => ({
      box: state.box,
      boxError: state.boxError,
      alpha: state.alpha,
      showClouds: state.showClouds,
      candidates: state.candidates ?? [],
      searching: state.searching ?? false,
      error: state.error ?? null,
      cloudHiddenDays: state.cloudHiddenDays ?? 0,
      lookback: { days: 30 },
      readout: state.readout ?? '',
      shown: state.shown ?? { a: null, b: null },
      kind: state.params.kind,
      show: state.params.show,
      satellite: state.satellite ?? null,
      maxCloud: state.maxCloud ?? null,
    }),
    // Every day, whatever the satellite and Max cloud filters let through.
    unfilteredCandidates: () => state.all ?? state.candidates ?? [],
    flyToBox: async () => (calls.push(['flyToBox']), 1000),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    change(params) {
      Object.assign(state.params, params);
      for (const listener of listeners) listener(layer.getSnapshot(), 'state');
    },
  };
  return layer;
}

function fakeManager(layer) {
  const listeners = new Set();
  const enabled = new Map();
  const toggles = [];
  const params = [];
  const manager = {
    toggles,
    params,
    // As the real manager: the layer applies them, then the share link and
    // the saved state follow (layerStateCoordinator.js).
    setLayerParams(id, value, { origin = 'programmatic' } = {}) {
      params.push([id, value, origin]);
      return layer.setParams(value);
    },
    layers: new Map([[LAYER, { module: layer }]]),
    isEnabled: (id) => enabled.get(id) === true,
    async setEnabled(id, on, { origin = 'programmatic' } = {}) {
      toggles.push([id, on, origin]);
      enabled.set(id, on);
      for (const listener of [...listeners])
        listener({ type: 'visibility', layerId: id, enabled: on, origin });
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return manager;
}

function setup(t, layerOptions) {
  const layer = fakeLayer(layerOptions);
  const dataManager = fakeManager(layer);
  const registry = createWorkflowRegistry();
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const hidden = [];
  const presentation = {
    setRowHidden: (layerId, value) => hidden.push([layerId, value]),
  };
  const saved = [];
  const spyRuns = {
    ...runs,
    saveViewState: (runId, state) => {
      saved.push(state);
      return runs.saveViewState(runId, state);
    },
  };
  const remove = installRecentImageryWorkflow({
    workflows: { registry, runs: spyRuns },
    dataManager,
    layer,
    presentation,
  });
  t.after(() => remove());
  return { layer, dataManager, registry, runs, hidden, saved, remove };
}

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
const tick = () => new Promise((resolve) => setImmediate(resolve));
const start = (runs, params, scope = AREA) =>
  runs.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: { detail: '10m', maxCloud: '20', ...params },
    scope,
  });

test('Run on a drawn area sets the padded box, params and turns the layer on', async (t) => {
  const { layer, dataManager, runs } = setup(t);
  const run = start(runs);
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', done.error?.message);
  assert.equal(done.liveOn, true);
  assert.equal(done.summary, '', 'no summary: the run head says where');
  const [name, box] = layer.calls.find(([call]) => call === 'setBox');
  assert.equal(name, 'setBox');
  assert.ok(box.west < 4.0 && box.east > 4.3, 'padded on the sides');
  assert.ok(box.south < 51.9 && box.north > 52.0, 'padded at the ends');
  const params = layer.calls.find(([call]) => call === 'setParams')[1];
  assert.equal(params.detail, '10m');
  assert.equal(params.maxCloud, '20');
  assert.deepEqual(dataManager.toggles, [[LAYER, true, 'user']]);
  assert.ok(layer.calls.some(([call]) => call === 'flyToBox'));
});

/** What `tell` says of the run, asked while `signal` may still abort. */
const tell = (registry, run, signal = new AbortController().signal) =>
  registry.get(RECENT_IMAGERY_WORKFLOW).live.tell(run, { signal });

test('the answer to a run waits for its days; the run does not, nor does the next one', async (t) => {
  const { layer, registry, runs } = setup(t);
  layer.state.searching = true;
  const run = start(runs);
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', 'over while its days still load');
  assert.equal(done.summary, '');
  let said;
  const waiting = tell(registry, run).then((line) => (said = line));
  await tick();
  assert.equal(said, undefined, 'waits for the search');
  layer.state.searching = false;
  layer.state.readout = 'Dec 27 · Sentinel-2';
  layer.state.candidates = [
    { day: '2026-12-27', id: 'a' },
    { day: '2026-12-27', id: 'b' },
    { day: '2026-12-25', id: 'c' },
  ];
  layer.change({});
  await waiting;
  assert.equal(said, '2 image days found. On the map: Dec 27 · Sentinel-2.');
  // Advice beside the days is not a failure.
  layer.state.error = 'Zoom in to compare';
  assert.match(await tell(registry, run), /^2 image days found/);

  // The next place, asked while the first still loads, is not refused.
  layer.state.searching = true;
  const late = tell(registry, run);
  const next = start(runs, {}, { ...AREA, name: 'Area 4' });
  assert.equal((await runs.done(next.runId)).status, 'succeeded');
  layer.state.searching = false;
  layer.change({});
  assert.equal(await late, null, 'the days are the next run’s');
});

test('an answer says none were found, that the cloud limit hides them, or what failed; out of time, that they load', async (t) => {
  const { layer, registry, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  assert.equal(
    await tell(registry, run),
    'No image days found in the last 30 days.',
  );
  layer.state.cloudHiddenDays = 4;
  assert.equal(
    await tell(registry, run),
    'No image day is under the cloud limit asked for; 4 cloudier days are hidden.',
  );
  layer.state.error = 'Imagery catalog unavailable';
  assert.equal(
    await tell(registry, run),
    'No image days to show: Imagery catalog unavailable',
  );
  layer.state.searching = true;
  const over = new AbortController();
  const late = tell(registry, run, over.signal);
  over.abort();
  assert.match(await late, /still loading/);
});

test('refused view starts nothing on the map', async (t) => {
  const { dataManager, runs } = setup(t, {
    refuse: 'View is 2,400 km wide · limit 1,000 km',
  });
  const run = start(
    runs,
    {},
    {
      kind: 'scene',
      bounds: { west: -10, south: 40, east: 20, north: 60 },
      name: 'This view',
    },
  );
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'failed');
  assert.match(
    done.error.message,
    /^View is [\d,]+\skm wide · limit 1,000\skm$/,
    'in the page’s language, as the readout says it',
  );
  assert.equal(
    dataManager.toggles.some(([, on]) => on),
    false,
    'the layer is never turned on',
  );
});

test('a pass pick pins its day in IMAGE', async (t) => {
  const { layer, runs } = setup(t);
  const run = start(runs, { pick: { satellite: 'S2C', day: '2026-12-04' } });
  await runs.done(run.runId);
  const params = layer.calls
    .filter(([call]) => call === 'setParams')
    .map(([, value]) => value)
    .reduce((all, next) => ({ ...all, ...next }), {});
  assert.equal(params.a, 'S2:2026-12-04');
  assert.equal(params.mode, 0);
  assert.equal(params.satellite, 'S2C');
});

test('Remove turns the layer off', async (t) => {
  const { dataManager, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  runs.clear(run.runId);
  await tick();
  assert.deepEqual(dataManager.toggles.at(-1), [LAYER, false, 'user']);
  assert.equal(runs.list().length, 0);
});

test('Remove while the imagery is still coming on leaves it off, with no new run', async (t) => {
  const { layer, dataManager, runs } = setup(t);
  const setEnabled = dataManager.setEnabled;
  let cameOn;
  dataManager.setEnabled = async (id, on, options) => {
    if (on) await new Promise((resolve) => (cameOn = resolve));
    return setEnabled(id, on, options);
  };
  const run = start(runs);
  await tick();
  runs.clear(run.runId);
  cameOn();
  await tick();
  await tick();
  assert.equal(dataManager.isEnabled(LAYER), false);
  assert.deepEqual(runs.list(), []);
  assert.equal(
    layer.calls.some(([call]) => call === 'flyToBox'),
    false,
    'the camera stays',
  );
});

test('a layer that refuses to turn on fails the run instead of showing it live', async (t) => {
  const { dataManager, runs } = setup(t);
  dataManager.setEnabled = async () => false;
  const done = await runs.done(start(runs).runId);
  assert.equal(done.status, 'failed');
  assert.match(done.error.message, /Recent imagery could not start/);
});

test('share restore adopts one run and keeps the pins', async (t) => {
  const { layer, dataManager, runs } = setup(t, { box: VIEW_BOX });
  layer.state.params.a = 'S2:2026-12-01';
  await dataManager.setEnabled(LAYER, true, { origin: 'share-restore' });
  const list = runs.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].resolvedInput.scope.name, 'Shared area');
  const done = await runs.done(list[0].runId);
  assert.equal(done.liveOn, true);
  assert.equal(
    layer.calls.some(([call]) => call === 'setParams'),
    false,
  );
  assert.equal(
    layer.calls.some(([call]) => call === 'setBox'),
    false,
  );
  assert.equal(layer.state.params.a, 'S2:2026-12-01');
});

/** A kept Recent imagery run, as `keptRecords` hands it back after a reload. */
const keptRecord = (runId, box, createdAt = 1000) => ({
  runId,
  workflowId: RECENT_IMAGERY_WORKFLOW,
  title: 'Recent imagery',
  name: null,
  placeName: 'Area 3',
  origin: 'ui',
  resolvedInput: {
    params: { detail: 'auto', maxCloud: 'any' },
    scope: { kind: 'scene', bounds: { ...box }, name: 'Area 3' },
    at: createdAt,
  },
  status: 'succeeded',
  createdAt,
  startedAt: createdAt,
  endedAt: createdAt + 1,
  steps: [],
  fallbacks: [],
  evidence: [],
  mapArtifacts: [],
  live: true,
  liveBadge: true,
  viewState: null,
  keptView: { scene: { ...box } },
});

/** Two days the catalog found, as the layer lists them. */
const CANDIDATES = [
  {
    key: 's2:2026-12-10',
    day: '2026-12-10',
    product: 'S2',
    granules: [],
    cloud: { min: 1, max: 2 },
  },
  {
    key: 's2:2026-12-08',
    day: '2026-12-08',
    product: 'S2',
    granules: [],
    cloud: { min: 1, max: 2 },
  },
];

test('a run whose box another action moved keeps its own box and days', async (t) => {
  const { layer, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  const boxA = { ...layer.state.box };
  layer.state.candidates = CANDIDATES;
  layer.change({});
  // find_imagery or the panel's box tool: a new box, the catalog cleared,
  // then the layer's listeners hear of it.
  layer.state.box = { west: 10, south: 10, east: 10.5, north: 10.5 };
  layer.state.candidates = [];
  layer.change({});
  assert.equal(runs.get(run.runId).liveOn, false);
  const kept = runs.keptRecords().find((record) => record.runId === run.runId);
  assert.deepEqual(kept.keptView.scene, boxA);
  assert.equal(kept.keptView.days.length, 2);
});

test('a run whose layer was turned off elsewhere keeps its days', async (t) => {
  const { layer, dataManager, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  layer.state.candidates = CANDIDATES;
  layer.change({});
  // The real layer's disable() clears its catalog before the manager says so.
  layer.state.candidates = [];
  await dataManager.setEnabled(LAYER, false, { origin: 'programmatic' });
  assert.equal(runs.get(run.runId).keptView.days.length, 2);
});

test('a site run is reused on the padded box it kept, not its outline bounds', async (t) => {
  // The layer pads a site's outline box (boxForSite); the link keeps the padded box.
  const padded = { west: 3.9, south: 51.4, east: 4.7, north: 52.1 };
  const { dataManager, runs } = setup(t, { box: padded });
  const record = keptRecord('site', padded, 1000);
  record.resolvedInput.scope = {
    kind: 'entity',
    layer: 'airports',
    id: 'x',
    position: { lat: 51.75, lon: 4.3 },
    name: 'Site',
    bounds: { west: 4, south: 51.5, east: 4.6, north: 52 },
  };
  runs.restore([record]);
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, 'site');
  assert.equal(runs.list().length, 1, 'no second Saved area run');
});

test('a reopened run never keeps the days from before it took the map again', async (t) => {
  const { layer, dataManager, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  layer.state.candidates = CANDIDATES;
  layer.change({});
  await dataManager.setEnabled(LAYER, false, { origin: 'programmatic' });
  assert.equal(runs.get(run.runId).keptView.days.length, 2);
  // Opened again; the catalog has not answered when the layer goes off.
  layer.state.candidates = [];
  runs.reopen(run.runId);
  await runs.done(run.runId);
  await dataManager.setEnabled(LAYER, false, { origin: 'programmatic' });
  assert.notEqual(runs.get(run.runId).keptView?.days?.length, 2);
});

test('days arriving after a run succeeded move its readout on; a picture loading does not', async (t) => {
  const { layer, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  runs.keptRecords();
  const rev = () => runs.get(run.runId).readoutRev;
  const before = rev();
  layer.state.candidates = CANDIDATES.map((day) => ({
    ...day,
    thumbnail: null,
  }));
  layer.change({});
  assert.notEqual(rev(), before, 'days arrived');
  const after = rev();
  layer.state.candidates = CANDIDATES.map((day) => ({
    ...day,
    thumbnail: { status: 'present', objectUrl: 'blob:http://x/1' },
  }));
  layer.change({});
  assert.equal(rev(), after, 'only pictures changed');
  layer.state.shown = { a: CANDIDATES[1].key, b: null };
  layer.change({});
  assert.notEqual(rev(), after, 'another day shown');
});

test('a layer restored after a reload reuses the kept run with the same box', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  runs.restore([
    keptRecord('old', { ...VIEW_BOX, west: VIEW_BOX.west + 1e-7 }, 1000),
    keptRecord('new', VIEW_BOX, 2000),
    keptRecord('elsewhere', { ...VIEW_BOX, west: 9, east: 10 }, 3000),
  ]);
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  assert.equal(runs.list().length, 3);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, 'new');
  const done = await runs.done('new');
  assert.equal(done.liveOn, true);
  assert.equal(done.kept, false);
  assert.equal(
    runs.list().some((record) => record.placeName === 'Saved area'),
    false,
  );
});

test('a kept box off by link rounding (4e-6) is reused, early; 3e-5 off is not', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  runs.restore([
    keptRecord('rounded', { ...VIEW_BOX, south: VIEW_BOX.south + 4e-6 }),
    keptRecord('far', { ...VIEW_BOX, north: VIEW_BOX.north + 3e-5 }, 5000),
  ]);
  await dataManager.setEnabled(LAYER, true, { origin: 'share-restore' });
  assert.equal(runs.list().length, 2);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, 'rounded');
});

test('a kept box off by link rounding (4e-6) is reused, late; 3e-5 off is not', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  await dataManager.setEnabled(LAYER, true, { origin: 'share-restore' });
  const adopted = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  await runs.done(adopted.runId);
  runs.restore([
    keptRecord('far', { ...VIEW_BOX, north: VIEW_BOX.north + 3e-5 }, 5000),
  ]);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW).runId, adopted.runId);
  runs.restore([
    keptRecord('rounded', { ...VIEW_BOX, south: VIEW_BOX.south + 4e-6 }),
  ]);
  assert.equal(runs.get(adopted.runId), null);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, 'rounded');
});

test('a late kept run whose reopen fails leaves the adopted run live', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  const adopted = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  await runs.done(adopted.runId);
  // A kept run the workflow cannot reopen: not live as far as runs know.
  runs.restore([{ ...keptRecord('kept', VIEW_BOX), live: false }]);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, adopted.runId);
  assert.ok(runs.get(adopted.runId));
});

test("a layer restored with no matching kept run adopts 'Saved area' as today", async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  runs.restore([keptRecord('elsewhere', { ...VIEW_BOX, west: 9, east: 10 })]);
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  assert.equal(runs.list().length, 2);
  const live = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  assert.equal(live.resolvedInput.scope.name, 'Saved area');
});

test('an on-screen toggle never takes a kept run', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  runs.restore([keptRecord('kept', VIEW_BOX)]);
  await dataManager.setEnabled(LAYER, true, { origin: 'user' });
  assert.equal(runs.list().length, 2);
  assert.notEqual(runs.liveRun(RECENT_IMAGERY_WORKFLOW).runId, 'kept');
});

test('kept runs that arrive after the layer is adopted replace the untouched adopted run', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  const adopted = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  await runs.done(adopted.runId);
  runs.restore([keptRecord('kept', VIEW_BOX)]);
  assert.equal(runs.get(adopted.runId), null);
  assert.equal(runs.list().length, 1);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId, 'kept');
  assert.equal((await runs.done('kept')).liveOn, true);
});

test('kept runs that arrive late leave an adopted run the person renamed', async (t) => {
  const { dataManager, runs } = setup(t, { box: VIEW_BOX });
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  const adopted = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  await runs.done(adopted.runId);
  runs.rename(adopted.runId, 'Mine');
  runs.restore([keptRecord('kept', VIEW_BOX)]);
  assert.equal(runs.list().length, 2);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW).runId, adopted.runId);
});

test('kept runs that arrive late leave an adopted run whose view changed', async (t) => {
  const { layer, dataManager, runs } = setup(t, { box: VIEW_BOX });
  await dataManager.setEnabled(LAYER, true, { origin: 'local-restore' });
  const adopted = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  await runs.done(adopted.runId);
  layer.change({ kind: 'radar' });
  layer.change({ kind: 'optical', mode: 1 });
  runs.restore([keptRecord('kept', VIEW_BOX)]);
  assert.equal(runs.list().length, 2);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW).runId, adopted.runId);
});

test('enable without a box uses the view', async (t) => {
  const { layer, dataManager, runs } = setup(t);
  await dataManager.setEnabled(LAYER, true, { origin: 'user' });
  assert.equal(
    layer.calls.filter(([call]) => call === 'useCurrentView').length,
    1,
  );
  const [record] = runs.list();
  assert.equal(record.resolvedInput.scope.name, 'This view');
  assert.deepEqual(record.resolvedInput.scope.bounds, VIEW_BOX);
  assert.equal((await runs.done(record.runId)).liveOn, true);
});

test('layer off elsewhere releases the live run', async (t) => {
  const { dataManager, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  await dataManager.setEnabled(LAYER, false, { origin: 'voice' });
  const record = runs.get(run.runId);
  assert.ok(record, 'the run is kept');
  assert.equal(record.liveOn, false);
  assert.equal(runs.liveRun(RECENT_IMAGERY_WORKFLOW), null);
});

test('the guard ignores the enable a run makes', async (t) => {
  const { runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  assert.equal(runs.list().length, 1);
});

test('the switch row is hidden while installed and back after removal', (t) => {
  const { hidden, remove, registry } = setup(t);
  assert.deepEqual(hidden, [[LAYER, true]]);
  assert.ok(registry.get(RECENT_IMAGERY_WORKFLOW));
  remove();
  assert.deepEqual(hidden, [
    [LAYER, true],
    [LAYER, false],
  ]);
  assert.equal(registry.get(RECENT_IMAGERY_WORKFLOW), undefined);
});

test('the view state follows the layer', async (t) => {
  const { layer, runs, saved } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  layer.change({ a: 'S2:2026-12-04', b: 'S2:2026-11-20', mode: 2, split: 40 });
  assert.deepEqual(saved.at(-1), {
    a: 'S2:2026-12-04',
    b: 'S2:2026-11-20',
    mode: 2,
    split: 40,
    satellite: 'any',
    kind: 'optical',
    show: '',
    byKind: {},
    alpha: 1,
    clouds: false,
  });
  assert.deepEqual(runs.get(run.runId).viewState, saved.at(-1));
});

test('a run keeps every kind and reopening puts the other kinds back after the kind on screen', async (t) => {
  const { layer, runs, saved } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  const optical = {
    a: 'S2:2026-12-04',
    b: null,
    mode: 1,
    split: 50,
    satellite: 'any',
    show: '',
  };
  layer.state.stashes = { optical };
  layer.change({ kind: 'radar', show: 'vh', a: 'R1:2026-12-10' });
  assert.equal(saved.at(-1).kind, 'radar');
  assert.equal(saved.at(-1).show, 'vh');
  assert.deepEqual(saved.at(-1).byKind, { optical });
  runs.release(RECENT_IMAGERY_WORKFLOW);
  layer.state.stashes = {};
  layer.calls.length = 0;
  runs.reopen(run.runId);
  await runs.done(run.runId);
  const order = layer.calls
    .map(([call]) => call)
    .filter((call) => call === 'setParams' || call === 'restoreKindStashes');
  assert.deepEqual(order.slice(0, 2), ['setParams', 'restoreKindStashes']);
  const params = layer.calls.find(([call]) => call === 'setParams')[1];
  assert.equal(params.kind, 'radar');
  assert.equal('byKind' in params, false);
  assert.deepEqual(layer.state.stashes, { optical });
});

test('a run keeps Show clouds and reopening it restores them', async (t) => {
  const { layer, runs, saved } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  layer.state.showClouds = true;
  layer.change({ a: 'S2:2026-12-04' });
  assert.equal(saved.at(-1).clouds, true);
  runs.release(RECENT_IMAGERY_WORKFLOW);
  layer.state.showClouds = false;
  layer.calls.length = 0;
  runs.reopen(run.runId);
  await runs.done(run.runId);
  assert.deepEqual(
    layer.calls.filter(([call]) => call === 'setShowClouds'),
    [['setShowClouds', true]],
  );
});

test('a first open starts with clouds hidden', async (t) => {
  const { layer, runs } = setup(t);
  layer.state.showClouds = true;
  const run = start(runs);
  await runs.done(run.runId);
  assert.deepEqual(
    layer.calls.filter(([call]) => call === 'setShowClouds'),
    [['setShowClouds', false]],
  );
});

test('reopening a run restores its view state', async (t) => {
  const { layer, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  layer.change({ a: 'S2:2026-12-04', mode: 1 });
  runs.release(RECENT_IMAGERY_WORKFLOW);
  layer.calls.length = 0;
  runs.reopen(run.runId);
  await runs.done(run.runId);
  const params = layer.calls.find(([call]) => call === 'setParams')[1];
  assert.equal(params.a, 'S2:2026-12-04');
  assert.equal(params.mode, 1);
});

test('a first open drops pins left from another area', async (t) => {
  const { layer, runs } = setup(t);
  layer.state.params.a = 'S2:2026-10-01';
  const run = start(runs);
  await runs.done(run.runId);
  const params = layer.calls.find(([call]) => call === 'setParams')[1];
  assert.equal(params.a, null);
  assert.equal(params.b, null);
});

test('a camera that cannot fly still leaves the run live', async (t) => {
  const { layer, runs } = setup(t);
  layer.flyToBox = async () => {
    throw new TypeError('no camera');
  };
  t.mock.method(console, 'warn', () => {});
  const run = start(runs);
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.liveOn, true);
});

test('a run’s settings go through the layer manager, so the share link carries them', async (t) => {
  const { dataManager, runs } = setup(t);
  const run = start(runs, { pick: { satellite: 'S2C', day: '2026-12-04' } });
  await runs.done(run.runId);
  const sent = dataManager.params
    .filter(([id]) => id === LAYER)
    .map(([, value, origin]) => [value, origin]);
  assert.equal(sent[0][0].detail, '10m');
  assert.equal(sent[0][0].maxCloud, '20');
  assert.equal(sent[0][1], 'user');
  assert.ok(
    sent.some(([value]) => value.a === 'S2:2026-12-04'),
    'the picked day too',
  );
});

// Context ▸ Runs over the same runs: Setup, Edit, entry points, pass Image.
function withStore(t, layerOptions) {
  const installed = setup(t, layerOptions);
  const store = useRunsStore(createPinia());
  const host = {
    runs: installed.runs,
    registry: installed.registry,
    scopes: () => [],
    showImagery: null,
  };
  store.connect(host);
  t.after(() => store.connect(null));
  return { ...installed, store, host };
}
const SITE = {
  ...AREA,
  positions: [
    { lat: 52.0, lon: 5.0 },
    { lat: 52.0, lon: 5.1 },
    { lat: 52.1, lon: 5.1 },
  ],
  name: 'Site',
};
const settled = async () => {
  for (let i = 0; i < 5; i += 1) await tick();
};

test('an entry point while an Edit is open starts a run of its own', async (t) => {
  const { runs, store } = withStore(t);
  const { run: first } = store.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: { detail: '10m' },
    scope: AREA,
  });
  await runs.done(first.runId);
  store.openSetup(RECENT_IMAGERY_WORKFLOW, {
    params: runs.get(first.runId).resolvedInput.params,
    editRunId: first.runId,
  });
  const { run: site } = store.startWith(RECENT_IMAGERY_WORKFLOW, SITE);
  await settled();
  assert.ok(runs.get(first.runId), 'the edited run stays listed');
  assert.notEqual(site.runId, first.runId);
});

test("Setup's Run from an Edit still updates that run in place", async (t) => {
  const { runs, store } = withStore(t);
  const { run: first } = store.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: { detail: '10m' },
    scope: AREA,
  });
  await runs.done(first.runId);
  store.openSetup(RECENT_IMAGERY_WORKFLOW, { editRunId: first.runId });
  const { run } = store.runFromSetup({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: { detail: '30m' },
    scope: AREA,
  });
  await settled();
  assert.equal(runs.get(first.runId), null, 'the edited run is replaced');
  assert.equal(runs.get(run.runId).resolvedInput.params.detail, '30m');
});

test("Edit on a pass's run does not carry its day into later runs", async (t) => {
  const { runs, store } = withStore(t);
  const { run: pass } = store.startWith(RECENT_IMAGERY_WORKFLOW, AREA, {
    pick: { satellite: 'S2B', day: '2026-12-06' },
  });
  await runs.done(pass.runId);
  store.openSetup(RECENT_IMAGERY_WORKFLOW, {
    params: runs.get(pass.runId).resolvedInput.params,
    editRunId: pass.runId,
  });
  store.closeSetup();
  const { run: next } = store.startWith(RECENT_IMAGERY_WORKFLOW, SITE);
  await settled();
  assert.equal(runs.get(next.runId).resolvedInput.params.pick, undefined);
});

test('opening a refused run shows why and leaves the live run on', async (t) => {
  const { runs, store, dataManager } = withStore(t);
  const { run: refused } = store.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: {},
    scope: {
      kind: 'scene',
      bounds: { west: -10, south: 40, east: 20, north: 60 },
      name: 'This view',
    },
  });
  assert.equal((await runs.done(refused.runId)).status, 'failed');
  const { run: good } = store.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: {},
    scope: AREA,
  });
  await runs.done(good.runId);
  store.select(refused.runId);
  await settled();
  assert.equal(store.selectedRunId, refused.runId);
  assert.equal(runs.get(good.runId).liveOn, true);
  assert.equal(dataManager.isEnabled(LAYER), true);
});

test("a pass's Image that starts a run keeps Context on that run", async (t) => {
  const { runs, store, host } = withStore(t);
  // A finished run with a pass to picture, as Imaging passes leaves one.
  const { run: imaged } = store.start({
    workflowId: RECENT_IMAGERY_WORKFLOW,
    params: {},
    scope: AREA,
  });
  await runs.done(imaged.runId);
  let started = null;
  host.showImagery = async () => {
    started = store.startWith(RECENT_IMAGERY_WORKFLOW, SITE, {
      pick: { satellite: 'S2B', day: '2026-12-06' },
    });
    return started?.run ? { run: started.run } : false;
  };
  store.leave();
  assert.equal(await store.showImagery(imaged.runId, 0), true);
  assert.equal(store.shown, true, 'Context stays open');
  assert.equal(store.selectedRunId, started.run.runId);
});

test('a buffered run sets the buffered box, with no padding on top', async (t) => {
  const { layer, runs } = setup(t);
  const done = await runs.done(start(runs, { buffer_km: 2 }).runId);
  assert.equal(done.status, 'succeeded', done.error?.message);
  const [, box] = layer.calls.find(([call]) => call === 'setBox');
  const dLat = 2 / 111.32;
  const dLon = 2 / (111.32 * Math.cos((51.95 * Math.PI) / 180));
  const close = (a, b, what) =>
    assert.ok(Math.abs(a - b) < 0.002, `${what}: ${a} vs ${b}`);
  close(box.west, 4.0 - dLon, 'west');
  close(box.east, 4.3 + dLon, 'east');
  close(box.south, 51.9 - dLat, 'south');
  close(box.north, 52.0 + dLat, 'north');
});

test('a pin buffered by less than its own 15 km box keeps the pin box; a wider buffer takes the disc', async (t) => {
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 51.95, lon: 4.1 }],
    outline: { type: 'Point', coordinates: [4.1, 51.95] },
    name: 'Pin 1',
    drawn: true,
  };
  const { layer, runs } = setup(t);
  const small = await runs.done(start(runs, { buffer_km: 1 }, pin).runId);
  assert.equal(small.status, 'succeeded', small.error?.message);
  assert.deepEqual(
    layer.calls.find(([call]) => call === 'boxFromPinAt' || call === 'setBox'),
    ['boxFromPinAt', 4.1, 51.95],
  );
  layer.calls.length = 0;
  const wide = await runs.done(start(runs, { buffer_km: 10 }, pin).runId);
  assert.equal(wide.status, 'succeeded', wide.error?.message);
  const [call, box] = layer.calls.find(
    ([name]) => name === 'boxFromPinAt' || name === 'setBox',
  );
  assert.equal(call, 'setBox');
  assert.ok(
    Math.abs((box.north - box.south) * 111.32 - 20) < 0.2,
    'the 20 km disc',
  );
});

test('imagery moved to another box while a buffered run is live lets that run and its outline go; the new box gets its own run', async (t) => {
  const layer = fakeLayer();
  const dataManager = fakeManager(layer);
  const registry = createWorkflowRegistry();
  const shown = new Set();
  const artifacts = {
    set: () => {},
    show: (id) => shown.add(id),
    hide: (id) => shown.delete(id),
    shown: (id) => shown.has(id),
    clear: (id) => shown.delete(id),
    remove: (id) => shown.delete(id),
  };
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts,
  });
  const remove = installRecentImageryWorkflow({
    workflows: { registry, runs },
    dataManager,
    layer,
    presentation: {},
  });
  t.after(() => remove());
  const first = await runs.done(start(runs, { buffer_km: 2 }).runId);
  assert.equal(first.status, 'succeeded');
  assert.ok(shown.has(first.runId), 'the buffer drawn dashed');
  layer.change({ a: '2026-01-01' });
  assert.equal(
    runs.get(first.runId).liveOn,
    true,
    'the same box: the run stays',
  );
  // As find_imagery does with the layer on: a new box, no switch.
  layer.setBox({ west: 10, south: 45, east: 10.3, north: 45.2 });
  layer.change({ a: '2026-01-02' });
  assert.equal(shown.has(first.runId), false, 'its outline is gone');
  assert.equal(
    runs.get(first.runId).liveOn,
    false,
    'it no longer holds the imagery',
  );
  const next = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
  assert.ok(next && next.runId !== first.runId, 'the new box has a run');
  assert.deepEqual(next.resolvedInput.scope.bounds, {
    west: 10,
    south: 45,
    east: 10.3,
    north: 45.2,
  });
});

// What the shared layer holds after an earlier run left it on another kind.
const LEFT_OVER = {
  optical: {
    a: 'S2:2026-12-04',
    b: null,
    mode: 2,
    split: 50,
    satellite: 'L9',
    show: '',
  },
};

test('a fresh run starts optical, on the default preset, with no other kinds kept', async (t) => {
  const { layer, runs } = setup(t);
  // What the shared layer holds after an earlier run left it on another kind.
  Object.assign(layer.state.params, { kind: 'radar', show: 'vh' });
  layer.state.stashes = structuredClone(LEFT_OVER);
  const run = start(runs);
  const done = await runs.done(run.runId);
  assert.equal(done.status, 'succeeded', done.error?.message);
  assert.equal(layer.state.params.kind, 'optical');
  assert.equal(layer.state.params.show, '');
  assert.deepEqual(layer.state.stashes, {});
});

test('a run saved before kinds existed reopens optical with no other kinds kept', async (t) => {
  const { layer, runs } = setup(t);
  const run = start(runs);
  await runs.done(run.runId);
  runs.release(RECENT_IMAGERY_WORKFLOW);
  // The record as an older build saved it: no kind, show or byKind.
  runs.saveViewState(run.runId, {
    a: 'S30:2026-12-01',
    b: null,
    mode: 0,
    split: 50,
    satellite: 'any',
    alpha: 1,
    clouds: false,
  });
  Object.assign(layer.state.params, { kind: 'radar', show: 'vh' });
  layer.state.stashes = structuredClone(LEFT_OVER);
  runs.reopen(run.runId);
  await runs.done(run.runId);
  assert.equal(layer.state.params.kind, 'optical');
  assert.equal(layer.state.params.show, '');
  assert.deepEqual(layer.state.stashes, {});
});

test('keep returns plain data: the days, the shown day, the kind and the outline', () => {
  const layer = fakeLayer({ box: VIEW_BOX });
  layer.state.candidates = [
    {
      key: 's2:2026-12-10',
      day: '2026-12-10',
      product: 'S2',
      granules: [{ id: 'g1' }],
      satellites: ['S2B'],
      cloud: { min: 4, max: 12 },
      thumbnail: { status: 'present', objectUrl: 'blob:http://x/1' },
    },
    { key: 's2:2026-12-08', day: '2026-12-08', cloud: null, thumbnail: null },
  ];
  layer.state.shown = { a: 's2:2026-12-10', b: null };
  const registry = createWorkflowRegistry();
  const runs = createRuns({
    registry,
    catalog: () => composeCatalog({ tools: [] }),
  });
  const off = installRecentImageryWorkflow({
    workflows: { registry, runs },
    dataManager: fakeManager(layer),
    layer,
  });
  const live = registry.get(RECENT_IMAGERY_WORKFLOW).live;
  const view = structuredClone(live.keep({}));
  // Each day keeps what the thumbnail request needs, not a blob address.
  assert.deepEqual(view.days[0], {
    id: 's2:2026-12-10',
    date: '2026-12-10',
    cloud: 12,
    candidate: {
      key: 's2:2026-12-10',
      product: 'S2',
      day: '2026-12-10',
      granules: [{ id: 'g1' }],
      cloud: { min: 4, max: 12 },
      satellites: ['S2B'],
    },
  });
  assert.equal(view.days[1].cloud, null);
  assert.equal(JSON.stringify(view).includes('blob:'), false);
  assert.equal(view.shownDayId, 's2:2026-12-10');
  assert.equal(view.kind, 'optical');
  assert.equal(view.preset, '');
  const [outline] = live.artifacts(view);
  assert.equal(outline.kind, 'outline');
  assert.equal(outline.positions.length, 4);
  off();
});

test('a kept view keeps every day, with the satellite and Max cloud the list was filtered by', () => {
  const layer = fakeLayer({ box: VIEW_BOX });
  const b = { ...CANDIDATES[0], satellites: ['S2B'] };
  const a = {
    ...CANDIDATES[1],
    satellites: ['S2A'],
    cloud: { min: 40, max: 60 },
  };
  // The list shows only Sentinel-2B's days under 20 % cloud.
  layer.state.candidates = [b];
  layer.state.all = [b, a];
  layer.state.satellite = 'S2B';
  layer.state.maxCloud = 20;
  const registry = createWorkflowRegistry();
  const runs = createRuns({
    registry,
    catalog: () => composeCatalog({ tools: [] }),
  });
  const off = installRecentImageryWorkflow({
    workflows: { registry, runs },
    dataManager: fakeManager(layer),
    layer,
  });
  const view = registry.get(RECENT_IMAGERY_WORKFLOW).live.keep({});
  assert.deepEqual(
    view.days.map((day) => day.id),
    [b.key, a.key],
  );
  assert.equal(view.satellite, 'S2B');
  assert.equal(view.maxCloud, 20);
  off();
});

test('a kept view falls back to the day shown in slot B', () => {
  const box = { west: 4, south: 51.5, east: 4.6, north: 52 };
  const days = [
    { key: 'day-a', day: '2026-12-10', product: 'S2', granules: [] },
    { key: 'day-b', day: '2026-12-08', product: 'S2', granules: [] },
  ];
  const view = (shown) => keepImageryView({ box, candidates: days, shown });
  assert.equal(view({ a: null, b: 'day-b' }).shownDayId, 'day-b');
  assert.equal(view({ a: 'day-a', b: 'day-b' }).shownDayId, 'day-a');
  assert.equal(view({ a: null, b: null }).shownDayId, null);
});
