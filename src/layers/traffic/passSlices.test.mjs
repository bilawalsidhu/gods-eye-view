import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlices } from './slices.js';
import { createIngestion } from './ingestion.js';
import { createState } from './state.js';
import { createModel } from './model.js';
import { createFlow } from './flow.js';
import { surfaceViewer } from '../../testSupport/fakeSceneSurface.mjs';
import { findQuery } from '../../render/rendererOf.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import '../../render/cesium/camera.js';

/** A clock that moves only when it is read, `step` ms a read. */
function steppedClock(t, step) {
  let now = 0;
  t.mock.method(performance, 'now', () => (now += step));
  return { set: (value) => (step = value) };
}

/** Counts the turns the page gets: each timer that fires is one. */
function countedTurns(t) {
  const turns = { count: 0, onTurn: null };
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) =>
    real(
      () => {
        turns.count++;
        turns.onTurn?.();
        callback(...args);
      },
      ms ? Math.min(ms, 1) : 0,
    ),
  );
  return turns;
}

test('work under the budget gives no turn; past it, one a slice', async (t) => {
  const clock = steppedClock(t, 0);
  const turns = countedTurns(t);
  const slices = createSlices(4);
  for (let i = 0; i < 100; i++) if (slices.spent()) await slices.turn();
  assert.equal(turns.count, 0);
  clock.set(1);
  let taken = 0;
  for (let i = 0; i < 100; i++)
    if (slices.spent()) {
      taken++;
      await slices.turn();
    }
  assert.ok(taken >= 10, `took ${taken} turns`);
  assert.equal(turns.count, taken);
});

const line = (i) => ({
  type: 'primary',
  oneway: 1,
  coordinates: [
    [-105 + i * 1e-5, 39.74],
    [-105 + i * 1e-5, 39.741],
  ],
});

/** A road load whose one tile holds `count` records, or whose `publish` sends its own. */
function load(count, { onParse, applied, publish }) {
  const records = Array.from({ length: count }, (_, i) => line(i));
  const state = createState({ services: {} });
  Object.assign(state, {
    _enabled: true,
    _roadMode: 'tomtom',
    _liveMode: true,
    _flowStatusKnown: true,
  });
  const context = {
    state,
    services: { ground: { cachedGroundFloor: () => 10 } },
    parts: {
      viewport: {
        clampBounds: (b) => b,
        getBoundsCenter: () => ({ lat: 39.74, lon: -105 }),
      },
      flow: {
        warmFlow: async () => [],
        deriveTrafficFlowError: () => null,
        applyFlowThenRender: async (roads, ...rest) => {
          applied.push({ roads: roads.slice(), label: rest[3] });
          return true;
        },
      },
    },
    source: {
      async requestRoads(box, { onTile }) {
        const data = {
          roads: records,
          roadSource: 'TomTom',
          roadMode: 'tomtom',
          partial: false,
          replace: true,
        };
        if (publish) publish(onTile, data);
        else onTile(data);
        return { ok: true, json: async () => data };
      },
    },
  };
  context.parts.model = createModel(context);
  state._parseRoads = (data, ...rest) => {
    onParse?.(data.roads.length);
    return context.parts.model.parseRoads(data, ...rest);
  };
  const ingestion = createIngestion(context);
  const box = { south: 39.7, north: 39.75, west: -105.02, east: -104.97 };
  return {
    state,
    records,
    ingestion,
    start: () => ingestion.loadRoadsForBounds(box, 3000),
  };
}

test('a hidden page is not sliced', (t) => {
  steppedClock(t, 5);
  const real = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() =>
    real
      ? Object.defineProperty(globalThis, 'document', real)
      : delete globalThis.document,
  );
  const document = { visibilityState: 'hidden' };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: document,
  });
  const slices = createSlices(4);
  for (let i = 0; i < 10; i++) assert.equal(slices.spent(), false);
  document.visibilityState = 'visible';
  slices.spent();
  assert.equal(slices.spent(), true);
});

test('a big tile is parsed over several turns, in order and whole', async (t) => {
  steppedClock(t, 5);
  const turns = countedTurns(t);
  const parsed = [];
  const applied = [];
  const pass = load(1000, { onParse: (n) => parsed.push(n), applied });
  await pass.start();
  assert.ok(turns.count >= 2, `${turns.count} turns`);
  assert.ok(Math.max(...parsed) < 1000, 'no single parse takes the whole tile');
  assert.equal(applied.at(-1).label, 'Loaded major');
  assert.deepEqual(
    applied.at(-1).roads.map((r) => r.coords[0]),
    pass.records.map((r) => r.coordinates[0]),
  );
});

test('a pass the view has left stops parsing at its next turn', async (t) => {
  steppedClock(t, 5);
  const turns = countedTurns(t);
  let parsed = 0;
  const applied = [];
  const pass = load(5000, { onParse: (n) => (parsed += n), applied });
  turns.onTurn = () => {
    if (!parsed || pass.state._loadGeneration > 1) return;
    pass.state._loadGeneration++;
    pass.ingestion.cancelActiveFetch();
  };
  await pass.start();
  assert.ok(parsed > 0 && parsed < 5000, `parsed ${parsed} of 5000`);
  assert.deepEqual(applied, []);
});

test('small tiles waiting in a row share one budget', async (t) => {
  steppedClock(t, 1);
  const turns = countedTurns(t);
  const applied = [];
  const pass = load(100, {
    applied,
    publish(onTile, data) {
      for (const record of data.roads)
        onTile({ ...data, roads: [record], replace: false });
    },
  });
  await pass.start();
  assert.ok(turns.count >= 3, `${turns.count} turns`);
  assert.deepEqual(
    applied.at(-1).roads.map((r) => r.coords[0]),
    pass.records.map((r) => r.coordinates[0]),
  );
});

test('a tile a waiting snapshot replaces is not parsed', async () => {
  let parsed = 0;
  const applied = [];
  const pass = load(100, {
    onParse: (n) => (parsed += n),
    applied,
    publish(onTile, data) {
      onTile({ ...data, replace: false });
      onTile(data);
      onTile(data);
    },
  });
  await pass.start();
  assert.equal(parsed, 100);
  assert.equal(applied.at(-1).roads.length, 100);
});

/** The selection step over `count` roads, of which every other is on screen. */
function selection(count) {
  const state = createState({ services: {} });
  const onScreen = (point) =>
    Math.round((toLonLatH(point).lon + 105) / 1e-5) % 2 === 0;
  const viewer = surfaceViewer({
    globe: { show: true, tilesLoaded: true, getHeight: () => 10 },
    canvas: { clientWidth: 800, clientHeight: 600 },
  });
  findQuery(viewer).project = (point) => ({
    x: onScreen(point) ? 400 : 5000,
    y: 300,
  });
  Object.assign(state, {
    _enabled: true,
    _liveMode: false,
    _loadGeneration: 1,
    _roadSource: 'OpenStreetMap',
    _viewer: viewer,
    _viewHeightEstimate: 10,
    _activeFetchAbort: new AbortController(),
    _flowStatusPromise: Promise.resolve(),
    _warmFlowGeneration: 1,
    _warmFlow: Promise.resolve([]),
  });
  const pass = { state, selected: [], choosing: false };
  const context = {
    state,
    services: {
      credits: { registerDynamicCredit() {} },
      ground: { cachedGroundFloor: () => 10 },
    },
    parts: {
      rendering: {
        visibleRoadsForAltitude: (roads) => {
          pass.choosing = true;
          return roads;
        },
        renderRoadsForAltitude() {},
      },
    },
    source: {},
  };
  context.parts.model = createModel(context);
  context.parts.model.allocateRoadDotBudgets = (roads) => {
    pass.selected.push(roads.map((road) => road.key));
    return roads.map(() => 0);
  };
  const roads = context.parts.model.parseRoads({
    roads: Array.from({ length: count }, (_, i) => line(i)),
  });
  const flow = createFlow(context);
  pass.run = () => flow.applyFlowThenRender(roads, {}, 1, 1000, 'Loaded full');
  return pass;
}

test('choosing among many roads takes several turns and chooses the same roads', async (t) => {
  const whole = selection(600);
  await whole.run();
  steppedClock(t, 1);
  const turns = countedTurns(t);
  const sliced = selection(600);
  await sliced.run();
  assert.ok(turns.count >= 10, `${turns.count} turns`);
  assert.equal(sliced.selected.length, 1);
  assert.equal(sliced.selected[0].length, 300);
  assert.deepEqual(sliced.selected, whole.selected);
});

for (const step of ['placing', 'choosing'])
  test(`a newer pass ends the ${step} at its next turn`, async (t) => {
    steppedClock(t, 1);
    const turns = countedTurns(t);
    const pass = selection(600);
    let ended = 0;
    turns.onTurn = () => {
      // The first turn is the pass's own start.
      if (ended || turns.count < 3 || pass.choosing !== (step === 'choosing'))
        return;
      ended = turns.count;
      pass.state._loadGeneration++;
    };
    assert.equal(await pass.run(), false);
    assert.ok(ended);
    assert.equal(turns.count, ended);
    assert.deepEqual(pass.selected, []);
  });
