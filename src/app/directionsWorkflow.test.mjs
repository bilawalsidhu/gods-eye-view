// src/app/directionsWorkflow.test.mjs — Directions as a live workflow: a run
// sets the layer's travel mode and its A and B from Setup's From and To, waits
// for the route and flies to it; a failed route is the run's refusal; Remove,
// Hide or the layer switched off elsewhere take the route off the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCatalog } from '../tools/catalog.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { keptLineOf } from '../workflows/runText.js';
import { runWorkflowAction } from '../voice/workflowActions.js';
import {
  DIRECTIONS_WORKFLOW,
  installDirectionsWorkflow,
} from './directionsWorkflow.js';

const LAYER = 'directions';
const FROM = { label: 'Reno', lat: 39.53, lon: -119.81 };
const TO = { label: 'South Lake Tahoe', lat: 38.94, lon: -119.98 };
const ROUTE = {
  distanceM: 94000,
  durationS: 4800,
  geometry: [
    [FROM.lon, FROM.lat],
    [TO.lon, TO.lat],
  ],
  steps: [
    { index: 0, instruction: 'Head south', distanceM: 94000, durationS: 4800 },
  ],
  mode: 'car',
};

// The Directions layer as the workflow drives it: setParams, placeEndpoint,
// a snapshot and its listeners. `answer` says how a route request ends.
function fakeLayer({
  answer = 'ready',
  geometry = ROUTE.geometry,
  areaWithin,
} = {}) {
  const calls = [];
  const listeners = new Set();
  const state = {
    enabled: false,
    mode: 'car',
    armed: null,
    a: null,
    b: null,
    status: 'idle',
    error: null,
    route: null,
    lastUpdate: null,
    selectedStep: null,
    flightStep: null,
  };
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  let pending = null;
  const layer = {
    calls,
    state,
    // Ends the route request in flight, as the router answers.
    finish(how = answer) {
      if (!pending) return;
      pending = null;
      if (how === 'ready') {
        state.status = 'ready';
        state.route = { ...ROUTE, geometry, mode: state.mode };
      } else {
        state.status = 'error';
        state.error = how;
      }
      notify();
    },
    setParams(params) {
      calls.push(['setParams', params]);
      if (params.clear) {
        Object.assign(state, {
          a: null,
          b: null,
          route: null,
          status: 'idle',
          error: null,
        });
        pending = null;
      }
      if (params.mode) state.mode = params.mode;
      if (params.avoid) state.avoid = params.avoid;
      notify();
      return true;
    },
    placeEndpoint(which, point) {
      calls.push(['placeEndpoint', which, point]);
      state[which] = point;
      if (state.a && state.b && state.enabled) {
        state.status = 'routing';
        pending = true;
      }
      notify();
      return true;
    },
    getSnapshot: () => ({ ...state }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...(areaWithin && { areaWithin }),
  };
  return layer;
}

function fakeManager(layer) {
  const listeners = new Set();
  const toggles = [];
  return {
    toggles,
    layers: new Map([[LAYER, { module: layer }]]),
    isEnabled: (id) => id === LAYER && layer.state.enabled,
    async setEnabled(id, on, { origin = 'programmatic' } = {}) {
      toggles.push([id, on, origin]);
      layer.state.enabled = on;
      if (!on)
        Object.assign(layer.state, {
          a: null,
          b: null,
          route: null,
          status: 'idle',
        });
      for (const listener of [...listeners])
        listener({ type: 'visibility', layerId: id, enabled: on, origin });
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function setup(
  t,
  layerOptions,
  { flyTo = null, openSetup = null, annotations = null, artifacts } = {},
) {
  const layer = fakeLayer(layerOptions);
  const dataManager = fakeManager(layer);
  const registry = createWorkflowRegistry();
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts,
  });
  const hidden = [];
  const views = [];
  const connected = [];
  const framed = [];
  const install = installDirectionsWorkflow({
    workflows: { registry, runs },
    dataManager,
    presentation: { setRowHidden: (id, value) => hidden.push([id, value]) },
    publish: (view) => views.push(view),
    flyTo: flyTo ?? ((frame) => framed.push(frame)),
    openSetup,
    annotations,
    connect: (actions) => {
      connected.push(actions);
      return () => connected.splice(connected.indexOf(actions), 1);
    },
  });
  t.after(() => install?.destroy());
  const start = (mode = 'car', places = { from: FROM, to: TO }, more = {}) =>
    runs.start({
      workflowId: DIRECTIONS_WORKFLOW,
      params: { ...places, mode, ...more },
      scope: { kind: 'global', name: 'Reno → South Lake Tahoe' },
    });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    layer,
    dataManager,
    registry,
    runs,
    hidden,
    views,
    connected,
    framed,
    install,
    start,
    tick,
  };
}

test('Directions is a workflow placed by From and To, with Travel, and its layer row is hidden', (t) => {
  const f = setup(t);
  const def = f.registry.get(DIRECTIONS_WORKFLOW);
  assert.equal(def.placedByFields, true);
  assert.equal(def.runWhenSet, true);
  assert.equal(def.icon, 'directions');
  assert.equal(def.frame, 'place');
  assert.deepEqual(
    def.controls.map((control) => [control.param, control.kind]),
    [
      ['from', 'place'],
      ['to', 'place'],
      ['mode', 'select'],
      ['avoid_motorways', 'toggle'],
      ['avoid_tolls', 'toggle'],
      ['avoid_ferries', 'toggle'],
    ],
  );
  // Avoid is for a drive: its three ticks show only while Travel is Drive,
  // under one heading, unticked to begin with.
  const avoid = def.controls.slice(3);
  assert.equal(avoid[0].heading, 'Avoid (Drive)');
  assert.deepEqual(
    avoid.map((control) => [control.label, control.default, control.when]),
    [
      ['Motorways (interstates)', false, { param: 'mode', value: 'car' }],
      ['Toll roads', false, { param: 'mode', value: 'car' }],
      ['Ferries', false, { param: 'mode', value: 'car' }],
    ],
  );
  assert.equal(def.controls[0].pickOnOpen, true);
  assert.deepEqual(
    def.controls[2].options.map((option) => option.value),
    ['car', 'foot', 'bike'],
  );
  assert.equal(def.controls[2].default, 'car');
  assert.deepEqual(f.hidden, [[LAYER, true]]);
  f.install.destroy();
  assert.equal(f.registry.get(DIRECTIONS_WORKFLOW), undefined);
  assert.deepEqual(f.hidden.at(-1), [LAYER, false]);
});

test('a run turns the layer on, sets Travel, places A and B, waits for the route and flies to it', async (t) => {
  const f = setup(t);
  const run = f.start('foot');
  await f.tick();
  assert.deepEqual(f.dataManager.toggles, [[LAYER, true, 'user']]);
  assert.equal(f.layer.state.mode, 'foot');
  assert.deepEqual(
    f.layer.calls
      .filter(([name]) => name === 'placeEndpoint')
      .map(([, which, point]) => [which, point]),
    [
      ['a', { lat: FROM.lat, lon: FROM.lon }],
      ['b', { lat: TO.lat, lon: TO.lon }],
    ],
  );
  assert.equal(f.runs.get(run.runId).status, 'running');
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  const record = f.runs.get(run.runId);
  assert.equal(record.status, 'succeeded');
  assert.equal(record.liveOn, true);
  assert.match(record.summary, /^94\s?km · 1\s?h\s20\s?min · Walk$/);
  // The camera frames the whole route; FLY stays the person's.
  assert.equal(
    f.layer.calls.some(([, params]) => params?.fly),
    false,
  );
  assert.equal(f.framed.length, 1);
  const [frame] = f.framed;
  assert.ok(Math.abs(frame.lat - (FROM.lat + TO.lat) / 2) < 1e-9);
  assert.ok(Math.abs(frame.lon - (FROM.lon + TO.lon) / 2) < 1e-9);
  assert.ok(
    frame.rangeM > 50_000 && frame.rangeM < 200_000,
    String(frame.rangeM),
  );
  // The run panel's turn list and FLY come from the layer.
  assert.equal(f.views.at(-1).summary, record.summary);
  assert.equal(typeof f.connected.at(-1).setDirectionsParams, 'function');
});

test('a route the router refuses is the run’s refusal, and the layer goes off', async (t) => {
  const f = setup(t);
  const run = f.start();
  await f.tick();
  f.layer.finish('No route found between A and B');
  await f.runs.done(run.runId);
  const record = f.runs.get(run.runId);
  assert.equal(record.status, 'failed');
  assert.equal(record.error.message, 'No route found between A and B');
  assert.equal(f.layer.state.enabled, false);
});

test('Remove takes the route off the map and turns the layer off', async (t) => {
  const f = setup(t);
  const run = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  f.runs.clear(run.runId);
  await f.tick();
  assert.equal(f.layer.state.enabled, false);
  assert.equal(f.layer.state.route, null);
});

test('the layer switched off elsewhere lets the run go', async (t) => {
  const f = setup(t);
  const run = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  await f.dataManager.setEnabled(LAYER, false, { origin: 'voice' });
  assert.equal(f.runs.get(run.runId).liveOn, false);
});

test('the layer switched off elsewhere keeps the run its route, cleared as the layer goes off', async (t) => {
  const f = setup(t);
  const run = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  // The manager's switch-off clears the route before it reports (disable()).
  await f.dataManager.setEnabled(LAYER, false, { origin: 'voice' });
  const { keptView } = f.runs.get(run.runId);
  assert.deepEqual(keptView?.route, ROUTE.geometry);
  assert.equal(keptView.turns.length, 1);
});

test('a route changed after the run succeeded moves its readout on', async (t) => {
  const f = setup(t);
  const run = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  f.runs.keptRecords();
  const before = f.runs.get(run.runId).readoutRev;
  // Travel changed on the layer: it routes again.
  f.layer.state.route = { ...ROUTE, durationS: 6000 };
  f.layer.setParams({});
  assert.notEqual(f.runs.get(run.runId).readoutRev, before);
});

test('a newer run takes the map: the earlier one lets go', async (t) => {
  const f = setup(t);
  const first = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(first.runId);
  const second = f.start('bike');
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(second.runId);
  assert.equal(f.runs.get(first.runId).liveOn, false);
  assert.equal(f.runs.get(second.runId).liveOn, true);
  assert.equal(f.layer.state.mode, 'bike');
  assert.equal(f.layer.state.enabled, true);
});

test('the layer switched on with no run goes off again; asked for by voice it opens Setup', async (t) => {
  let opened = 0;
  const f = setup(t, {}, { openSetup: () => (opened += 1) });
  await f.dataManager.setEnabled(LAYER, true);
  await f.tick();
  assert.equal(f.layer.state.enabled, false, 'a saved state restores nothing');
  assert.equal(opened, 0);
  await f.dataManager.setEnabled(LAYER, true, { origin: 'voice' });
  await f.tick();
  assert.equal(f.layer.state.enabled, false);
  assert.equal(opened, 1);
});

test('a run removed while the layer is still coming on leaves it off', async (t) => {
  const f = setup(t);
  const setEnabled = f.dataManager.setEnabled;
  let cameOn;
  f.dataManager.setEnabled = async (id, on, options) => {
    if (on) await new Promise((resolve) => (cameOn = resolve));
    return setEnabled(id, on, options);
  };
  const run = f.start();
  await f.tick();
  f.runs.clear(run.runId);
  cameOn();
  await f.tick();
  assert.equal(f.layer.state.enabled, false);
});

test('a layer that refuses to turn on is the run’s reason, not a route not found', async (t) => {
  const f = setup(t);
  f.dataManager.setEnabled = async () => false;
  const run = await f.runs.done(f.start().runId);
  assert.equal(run.status, 'failed');
  assert.match(run.error.message, /Directions could not start/);
});

test('a run refused for a missing place takes the route it took over off the map', async (t) => {
  const f = setup(t);
  const first = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(first.runId);
  // Voice asks for directions with no places: the run takes the map, then refuses.
  const second = f.start('car', { from: null, to: null });
  await f.runs.done(second.runId);
  assert.equal(f.runs.get(second.runId).status, 'failed');
  assert.equal(f.layer.state.enabled, false);
  assert.equal(f.layer.state.route, null);
});

test('a long route is framed whole, and a run that fails after it began turns the layer off', async (t) => {
  // A cross-continent drive: the router's full geometry runs past 100,000 points.
  const geometry = Array.from({ length: 200_000 }, (_, i) => [
    -120 + i / 10_000,
    39 + i / 100_000,
  ]);
  const f = setup(t, { geometry });
  const run = f.start();
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  assert.equal(f.runs.get(run.runId).status, 'succeeded');
  assert.equal(f.framed.length, 1);
  const g = setup(
    t,
    {},
    {
      flyTo: () => {
        throw new Error('camera gone');
      },
    },
  );
  const broken = g.start();
  await g.tick();
  g.layer.finish('ready');
  await g.runs.done(broken.runId);
  assert.equal(g.runs.get(broken.runId).status, 'failed');
  assert.equal(g.layer.state.enabled, false);
});

test('a drive avoids what Setup ticks; a walk avoids nothing', async (t) => {
  const f = setup(t);
  const drive = f.start('car', undefined, {
    avoid_tolls: true,
    avoid_ferries: true,
  });
  await f.tick();
  assert.deepEqual(f.layer.state.avoid, ['tolls', 'ferries']);
  f.layer.finish('ready');
  await f.runs.done(drive.runId);
  const walk = f.start('foot', undefined, { avoid_tolls: true });
  await f.tick();
  assert.deepEqual(
    f.layer.state.avoid,
    [],
    'Avoid hidden for a walk is not sent',
  );
  f.layer.finish('ready');
  await f.runs.done(walk.runId);
});

test('keep returns plain data: the route line, its turns, totals and travel', async (t) => {
  const f = setup(t);
  const run = f.start('foot');
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  const live = f.registry.get(DIRECTIONS_WORKFLOW).live;
  const view = structuredClone(live.keep(f.runs.get(run.runId)));
  assert.deepEqual(view.route, ROUTE.geometry);
  assert.equal(view.turns.length, 1);
  assert.equal(view.distanceM, 94000);
  assert.equal(view.durationS, 4800);
  assert.equal(view.travel, 'foot');
  const [track] = live.artifacts(view);
  assert.equal(track.kind, 'track');
  assert.deepEqual(track.positions[0], { lat: FROM.lat, lon: FROM.lon });
});

test('a kept run keeps its readout when the map is let go', async (t) => {
  const f = setup(t);
  const run = f.start('car');
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  const [kept] = f.runs.keptRecords();
  assert.equal(kept.keptView.route.length, 2);
});

test('Show on a restored kept run draws its kept route line', async (t) => {
  const f = setup(t);
  const run = f.start('car');
  await f.tick();
  f.layer.finish('ready');
  await f.runs.done(run.runId);
  const records = f.runs.keptRecords();
  // After a reload: a new registry and runs, the record restored.
  const drawn = [];
  const registry = createWorkflowRegistry();
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [] }),
    artifacts: {
      set: (runId, list) => drawn.push(['set', runId, list]),
      show: () => 1,
      hide() {},
      clear() {},
      shown: () => true,
    },
  });
  const install = installDirectionsWorkflow({
    workflows: { registry, runs },
    dataManager: fakeManager(fakeLayer()),
    publish() {},
    connect: () => () => {},
  });
  t.after(() => install?.destroy());
  runs.restore(records);
  runs.showArtifacts(run.runId);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0][2][0].kind, 'track');
  assert.equal(drawn[0][2][0].positions.length, 2);
});

// The installed workflow as run_workflow starts it, and a place search that
// answers `places` by name once every name in `together` has been asked.
function spoken(h, places, { together = [] } = {}) {
  const asked = [];
  let release;
  const all = new Promise((resolve) => (release = resolve));
  const workflows = {
    registry: h.registry,
    runs: h.runs,
    scopes: () => [],
    start(request) {
      try {
        return { run: h.runs.start(request) };
      } catch (error) {
        return { error };
      }
    },
  };
  const placeSearch = {
    async geocode(name) {
      asked.push(name);
      if (together.every((each) => asked.includes(each))) release();
      await all;
      const hit = places[name];
      return {
        place: hit ? { label: hit.label, lat: hit.lat, lng: hit.lon } : null,
      };
    },
  };
  const say = (params, options = {}) =>
    runWorkflowAction(
      workflows,
      { workflow: 'directions', params },
      { placeSearch, ...options },
    );
  return { asked, say };
}

test('run_workflow starts Directions from two names, looked up together', async (t) => {
  const h = setup(t);
  const { asked, say } = spoken(
    h,
    { Reno: FROM, Tahoe: TO },
    { together: ['Reno', 'Tahoe'] },
  );
  const answer = say({ from: 'Reno', to: ' Tahoe ', mode: 'foot' });
  for (let i = 0; i < 3; i++) await h.tick();
  h.layer.finish();
  const result = await answer;
  assert.equal(result.ok, true, result.say);
  assert.deepEqual(asked, ['Reno', 'Tahoe']);
  assert.equal(result.place, 'Reno → South Lake Tahoe');
  assert.ok(result.summary);
  assert.equal('found' in result, false);
  const { params, scope } = h.runs.list()[0].resolvedInput;
  assert.deepEqual(params.from, FROM);
  assert.deepEqual(params.to, TO);
  assert.equal(params.mode, 'foot');
  // As its Setup starts it.
  assert.deepEqual(scope, {
    kind: 'global',
    name: 'Reno → South Lake Tahoe',
    positions: [
      { lat: FROM.lat, lon: FROM.lon },
      { lat: TO.lat, lon: TO.lon },
    ],
  });
});

test('run_workflow says which end of a route is missing or not found, and starts nothing', async (t) => {
  const h = setup(t);
  const { asked, say } = spoken(h, { Reno: FROM });
  const takesPlace = (result, param) =>
    assert.ok(
      result.takes.some(
        (each) => each.param === param && each.kind === 'place',
      ),
    );
  const one = await say({ from: 'Reno' });
  assert.equal(one.code, 'MISSING_PARAM');
  assert.equal(one.say, 'Directions needs a place for to.');
  takesPlace(one, 'to');
  const none = await say(undefined);
  assert.equal(none.code, 'MISSING_PARAM');
  assert.equal(none.say, 'Directions needs a place for from and to.');
  assert.deepEqual(asked, [], 'nothing looked up while an end is missing');
  const lost = await say({ from: 'Reno', to: 'Atlantis' });
  assert.equal(lost.code, 'PLACE_NOT_FOUND');
  assert.equal(lost.param, 'to');
  assert.equal(lost.say, "I couldn't find Atlantis (to).");
  assert.equal(h.runs.list().length, 0);
  assert.deepEqual(h.dataManager.toggles, []);
});

test('a superseded route lookup starts nothing', async (t) => {
  const h = setup(t);
  const { say } = spoken(
    h,
    { Reno: FROM, Tahoe: TO },
    { together: ['Reno', 'Tahoe'] },
  );
  const controller = new AbortController();
  const answer = say(
    { from: 'Reno', to: 'Tahoe' },
    { signal: controller.signal },
  );
  controller.abort();
  const result = await answer;
  assert.equal(result.code, 'CANCELLED');
  assert.equal(result.cancelled, true);
  assert.equal(h.runs.list().length, 0);
  assert.deepEqual(h.dataManager.toggles, []);
});

test('run_workflow takes a route’s ends as points and looks nothing up', async (t) => {
  const h = setup(t);
  const { asked, say } = spoken(h, {});
  const answer = say({ from: FROM, to: { lat: TO.lat, lon: TO.lon } });
  for (let i = 0; i < 3; i++) await h.tick();
  h.layer.finish();
  assert.equal((await answer).ok, true);
  assert.deepEqual(asked, []);
  assert.equal(
    h.runs.list()[0].resolvedInput.params.to.label,
    '38.9400° N, 119.9800° W',
  );
});

const RING = [
  [-119.83, 39.51],
  [-119.79, 39.51],
  [-119.79, 39.55],
  [-119.83, 39.55],
  [-119.83, 39.51],
];
const RENO = { ...FROM, label: 'Reno, Nevada, United States' };

/** A setup whose layer answers areas, with the overlays its runs draw. */
function areaSetup(t, answer = { ring: RING }, options = {}) {
  const asked = [];
  const drawn = new Map();
  const shown = new Set();
  const f = setup(
    t,
    {
      areaWithin: async (request) => {
        asked.push(request);
        return typeof answer === 'function' ? answer(request) : answer;
      },
    },
    {
      ...options,
      artifacts: {
        set: (runId, list) => drawn.set(runId, list),
        show: (runId) => shown.add(runId),
        hide: (runId) => shown.delete(runId),
        clear: (runId) => (shown.delete(runId), drawn.delete(runId)),
        shown: (runId) => shown.has(runId),
      },
    },
  );
  const area = async (more = {}) => {
    const run = f.start('foot', { from: RENO }, { find: 'area', ...more });
    await f.runs.done(run.runId);
    return f.runs.get(run.runId);
  };
  return { ...f, asked, drawn, shown, area };
}

test('where the layer answers areas, Setup asks for a route or the area within a time', (t) => {
  const { controls } = areaSetup(t).registry.get(DIRECTIONS_WORKFLOW);
  assert.deepEqual(
    controls.map(({ param }) => param),
    [
      'find',
      'from',
      'to',
      'minutes',
      'mode',
      'avoid_motorways',
      'avoid_tolls',
      'avoid_ferries',
    ],
  );
  const [find, , to, minutes] = controls;
  assert.equal(find.default, 'route');
  assert.deepEqual(to.when, { param: 'find', value: 'route' });
  assert.deepEqual(minutes.when, { param: 'find', value: 'area' });
  assert.equal(minutes.default, '15');
});

test('an area run draws one dashed area named for its place, time and travel, with the layer off', async (t) => {
  const f = areaSetup(t);
  const route = f.start();
  await f.tick();
  f.layer.finish();
  await f.runs.done(route.runId);
  const run = await f.area({ avoid_tolls: true });
  assert.equal(run.status, 'succeeded');
  assert.match(run.summary, /km²$/);
  assert.deepEqual(f.asked, [
    {
      mode: 'foot',
      at: { lat: RENO.lat, lon: RENO.lon },
      minutes: 15,
      avoid: [],
    },
  ]);
  // The route it took the map from is gone.
  assert.equal(f.layer.state.enabled, false);
  assert.equal(f.layer.state.route, null);
  const [outline, ...more] = f.drawn.get(run.runId);
  assert.equal(more.length, 0);
  assert.equal(outline.kind, 'outline');
  assert.equal(outline.dashed, true);
  assert.equal(outline.label, 'Reno · 15 min · Walk');
  assert.equal(outline.positions.length, 4);
  assert.equal(f.shown.has(run.runId), true);
  assert.equal(f.framed.length, 2);
  // Another time in its place; an hour reads as one.
  const hour = await f.area({ minutes: '60' });
  assert.equal(f.drawn.get(hour.runId)[0].label, 'Reno · 1 h · Walk');
  assert.equal(f.shown.has(run.runId), false);
});

test('an area run keeps its area over a reload, and draws it once', async (t) => {
  const f = areaSetup(t);
  const run = await f.area();
  const records = JSON.parse(JSON.stringify(f.runs.keptRecords()));
  const after = areaSetup(t, () => assert.fail('asked again'));
  after.runs.restore(records);
  after.runs.showArtifacts(run.runId);
  const drawn = after.drawn.get(run.runId);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].dashed, true);
  assert.equal(drawn[0].positions.length, 4);
  assert.match(keptLineOf(after.runs.get(run.runId)), /for a new result$/);
});

test('an area the router refuses is said in plain words, and nothing is drawn', async (t) => {
  for (const [error, said] of [
    [
      'Routing failed: no road near that place',
      'Routing failed: no road near that place',
    ],
    ['Routing timed out', 'Routing timed out'],
  ]) {
    const f = areaSetup(t, { error });
    const run = await f.area();
    assert.equal(run.status, 'failed');
    assert.equal(run.error.message, said);
    assert.equal(f.drawn.size, 0);
  }
  const f = areaSetup(t);
  const run = f.start('foot', {}, { find: 'area' });
  await f.runs.done(run.runId);
  assert.equal(f.runs.get(run.runId).error.message, 'Set From first.');
});

test('Add to Areas draws the run’s area as a shape of the person’s own', async (t) => {
  const specs = [];
  const f = areaSetup(t, undefined, {
    annotations: {
      annotate: async (list, options) => {
        specs.push([list, options]);
        return { results: list.map(() => ({ ok: true, id: 'a1' })) };
      },
    },
  });
  const run = await f.area();
  const { addDirectionsArea } = f.connected.at(-1);
  assert.equal(await addDirectionsArea(run.runId), true);
  const [[spec], options] = specs[0];
  assert.equal(spec.type, 'area');
  assert.equal(spec.manual, true);
  assert.equal(spec.approximate, true);
  assert.equal(spec.label, 'Reno · 15 min · Walk');
  assert.equal(spec.ring.length, 4);
  // Not a run's overlay: it stays when the run goes.
  assert.equal(options.owner, undefined);
  assert.equal(await addDirectionsArea('none'), false);
});

test('the layer switched on during an area run goes off again', async (t) => {
  const f = areaSetup(t);
  const run = await f.area();
  await f.dataManager.setEnabled(LAYER, true, { origin: 'voice' });
  await f.tick();
  assert.equal(f.layer.state.enabled, false);
  assert.equal(f.runs.get(run.runId).liveOn, true);
});

test('run_workflow asks for the area within a time of one place, without To', async (t) => {
  const h = areaSetup(t);
  const { asked, say } = spoken(h, { Reno: RENO }, { together: ['Reno'] });
  const answer = await say({ find: 'area', from: 'Reno', minutes: '30' });
  assert.equal(answer.ok, true);
  assert.deepEqual(asked, ['Reno']);
  assert.equal(h.asked[0].minutes, 30);
});
