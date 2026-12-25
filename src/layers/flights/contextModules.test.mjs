import test from 'node:test';
import assert from 'node:assert/strict';
import * as placed from './placed.js';
import * as historyWrites from './historyWrites.js';
import {
  liftGroundedHistory,
  standHistoryAt,
} from '../../data/timelineHistory.js';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';
import { clone } from '../../geo/vector.js';
import {
  loadFleetModelSet,
  resetFleetModelSet,
} from '../../data/fleetModels.js';
import { createFlightState as createFlightsState } from './state.js';
import { createFlightState as createMilitaryState } from '../military/state.js';
import { createMotion as flightsMotion } from './motion.js';
import { createMotion as militaryMotion } from '../military/motion.js';
import { createLifecycle as flightsLifecycle } from './lifecycle.js';
import { createLifecycle as militaryLifecycle } from '../military/lifecycle.js';
import { createRendering as flightsRendering } from './rendering.js';
import { createRendering as militaryRendering } from '../military/rendering.js';
import { createIcons as flightsIcons } from './icons.js';
import { createIcons as militaryIcons } from '../military/icons.js';
import { createEnrichment } from './enrichment.js';
import { createFlightSnapshotRenderer } from './snapshotRenderer.js';
import { createMilitarySnapshotRenderer } from '../military/snapshotRenderer.js';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import * as flightsPolicy from './policy.js';
import * as militaryPolicy from '../military/policy.js';

// The Flights and Military parts take the modules and factories they call
// from their context: where aircraft are placed (`placed`), the edits made to
// a contact's history (`historyWrites`), and the model and icon set factories
// (`createAircraftModels`, `createAircraftIcons`). Each defaults to the
// layer's own.

const FLOOR_M = 100;
const LIFT_M = 1;

/** Whether two ECEF points are within a micrometre, component for component. */
function assertNear(actual, expected) {
  for (const axis of ['x', 'y', 'z'])
    assert.ok(Math.abs(actual[axis] - expected[axis]) < 1e-6, axis);
}

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

function services() {
  const names = [
    'picking',
    'sprites',
    'aircraftPresentation',
    'camera',
    'militaryRegistry',
    'labels',
    'readout',
    'context',
    'render',
    'recession',
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, stub()])),
    focus: stub(),
    groundSnap: { createGroundSnap: () => ({ clear() {}, forget() {} }) },
    meshFloor: { MAX_SAMPLE_DIST_KM: 15, sampleMeshFloorCells() {} },
    trails: { createTrail: () => ({}) },
    geoid: { ensureGeoidReady: async () => {}, geoidHeight: () => 0 },
    groundFloor: {
      cachedGroundFloor: () => FLOOR_M,
      floorAltitudeM: (altitude) => altitude,
      GROUND_FLOOR_LIFT_M: LIFT_M,
    },
  };
}

/** A contact parked under the floor, with one fix drawn where it was. */
function parkedContact(flightState) {
  flightState.records.data.set('abc123', {
    onGround: true,
    rawLat: 39,
    rawLon: -77,
    renderAltitudeM: 50,
  });
  const history = [{ position: fromDegrees(-77, 39, 50) }];
  flightState._positionHistory.set('abc123', history);
  flightState._icons ??= new Map();
  return history;
}

/**
 * The icon part, on a contact icon set, with the real motion it plans from,
 * all built from one context.
 */
function iconParts(layer, flightState, svc, extra = {}) {
  flightState._icons = createContactIcons();
  const parts = {
    rendering: stub({
      _modelOwnsVisual: () => false,
      _groundSampleExclusions: () => ({ sets: [] }),
    }),
    tracking: stub(),
  };
  const context = { flightState, services: svc, parts, layer: {}, ...extra };
  parts.motion = layer.createMotion(context);
  parts.icons = layer.createIcons(context);
  return { icons: parts.icons, set: flightState._icons, parts, context };
}

/** Show `id` held at its fix in the contact set. */
function hold(set, id) {
  const position = fromDegrees(-77, 39, 3000);
  set.put(
    {
      id,
      pos: { x: position.x, y: position.y, z: position.z },
      motion: { kind: 'hold', courseDeg: 0 },
      course: 0,
      size: [20, 20],
      scale: 1,
      show: true,
      focus: 1,
      meta: { id },
    },
    { expiresAt: Infinity },
  );
}

const motionParts = () => ({
  icons: stub(),
  rendering: stub({ _modelOwnsVisual: () => false }),
});

const layers = [
  {
    name: 'Flights',
    createState: createFlightsState,
    createMotion: flightsMotion,
    createLifecycle: flightsLifecycle,
    createRendering: flightsRendering,
    createIcons: flightsIcons,
    createSnapshotRenderer: createFlightSnapshotRenderer,
    policy: flightsPolicy,
    setPrefix: 'flights',
    layerId: 'flights',
  },
  {
    name: 'Military',
    createState: createMilitaryState,
    createMotion: militaryMotion,
    createLifecycle: militaryLifecycle,
    createRendering: militaryRendering,
    createIcons: militaryIcons,
    createSnapshotRenderer: createMilitarySnapshotRenderer,
    policy: militaryPolicy,
    setPrefix: 'military',
    layerId: 'military',
  },
];

for (const layer of layers) {
  const { name } = layer;

  test(`${name}: motion lifts a stale grounded history through the history writes it is given`, () => {
    const svc = services();
    const flightState = layer.createState({ services: svc, source: {} });
    const history = parkedContact(flightState);
    const before = clone(history[0].position);
    const calls = [];
    const motion = layer.createMotion({
      flightState,
      services: svc,
      parts: motionParts(),
      historyWrites: {
        ...historyWrites,
        lift(store, id, position, fromM, toM) {
          calls.push([store, id, clone(position), fromM, toM]);
        },
      },
    });
    motion._refloorStaleGroundedContacts(new Set());
    assert.equal(calls.length, 1);
    const [store, id, position, fromM, toM] = calls[0];
    assert.equal(store, flightState._positionHistory);
    assert.equal(id, 'abc123');
    assert.deepEqual(position, fromDegrees(-77, 39, FLOOR_M + LIFT_M));
    assert.equal(fromM, 50);
    assert.equal(toM, FLOOR_M + LIFT_M);
    assert.deepEqual(history[0].position, before, 'only the given edit runs');
  });

  test(`${name}: with no history writes given, motion lifts the history itself`, () => {
    const svc = services();
    const flightState = layer.createState({ services: svc, source: {} });
    const history = parkedContact(flightState);
    layer
      .createMotion({ flightState, services: svc, parts: motionParts() })
      ._refloorStaleGroundedContacts(new Set());
    assert.equal(
      Math.round(toCartographicRadians(history[0].position).height),
      FLOOR_M + LIFT_M,
    );
  });

  test(`${name}: motion places a live contact through the placement module it is given`, () => {
    const svc = services();
    const flightState = layer.createState({ services: svc, source: {} });
    parkedContact(flightState);
    const asked = [];
    const motion = layer.createMotion({
      flightState,
      services: svc,
      parts: motionParts(),
      placed: {
        ...placed,
        placeLiveAircraft(state, placement, id, info, history, out) {
          asked.push(id);
          out.x = 1;
          out.y = 2;
          out.z = 3;
          return true;
        },
      },
    });
    assert.deepEqual(motion._deadReckon('abc123'), { x: 1, y: 2, z: 3 });
    assert.deepEqual(asked, ['abc123']);
  });

  test(`${name}: with no placement module given, motion asks the host placement through ./placed.js`, () => {
    const svc = services();
    svc.placement = {
      place: () => ({
        lat: 40,
        lon: -75,
        altitudeM: 9000,
        speedMps: 200,
        courseDeg: 90,
        extrapolating: false,
      }),
      forget() {},
    };
    const flightState = layer.createState({ services: svc, source: {} });
    parkedContact(flightState);
    const at = layer
      .createMotion({ flightState, services: svc, parts: motionParts() })
      ._deadReckon('abc123');
    assert.deepEqual(at, fromDegrees(-75, 40, 9000));
  });

  /** Init a lifecycle with a fake page, returning what it forgot. */
  async function initLifecycle(context) {
    const previous = {
      document: globalThis.document,
      window: globalThis.window,
    };
    globalThis.document = {
      body: { classList: { contains: () => false } },
    };
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    // No model is fetched: the set fails at once and aircraft stay icons.
    loadFleetModelSet({ fetchImpl: () => Promise.reject(new Error('none')) });
    const log = console.log;
    console.log = () => {};
    try {
      layer.createLifecycle(context).methods.init({}, { panel: null });
    } finally {
      console.log = log;
      globalThis.document = previous.document;
      globalThis.window = previous.window;
      await new Promise((done) => setImmediate(done));
      resetFleetModelSet();
    }
  }

  function lifecycleContext(extra = {}) {
    const svc = services();
    const flightState = layer.createState({ services: svc, source: {} });
    flightState.feed._source = { getSnapshot() {} };
    flightState.records.data.set('abc123', {});
    flightState._positionHistory.set('abc123', []);
    flightState._positionHistory.set('def456', []);
    const parts = {
      icons: stub(),
      rendering: stub(),
      tracking: stub(),
      enrichment: stub({ _ambientBudgetKnobs: () => ({ ceil: 1 }) }),
    };
    return { flightState, services: svc, parts, ...extra };
  }

  test(`${name}: init forgets contacts through the placement module it is given, and clears its maps in place`, async () => {
    const forgotten = [];
    const context = lifecycleContext({
      placed: {
        ...placed,
        forgetPlacedAircraft(placement, ids) {
          forgotten.push(...ids);
        },
      },
    });
    const { flightState } = context;
    const records = flightState.records.data;
    const histories = flightState._positionHistory;
    await initLifecycle(context);
    assert.deepEqual(forgotten, ['abc123', 'def456']);
    assert.equal(flightState.records.data, records, 'the same records map');
    assert.equal(flightState._positionHistory, histories, 'the same histories');
    assert.equal(records.size, 0);
    assert.equal(histories.size, 0);
  });

  test(`${name}: with no placement module given, init tells the host placement through ./placed.js`, async () => {
    const context = lifecycleContext();
    const forgotten = [];
    context.services.placement = { forget: (id) => forgotten.push(id) };
    await initLifecycle(context);
    assert.deepEqual(forgotten, ['abc123', 'def456']);
  });

  test(`${name}: rendering builds its models with the factory it is given`, () => {
    const built = [];
    const own = { _createModelSets() {} };
    const rendering = layer.createRendering({
      flightState: { _specCache: new Map() },
      services: services(),
      parts: {},
      createAircraftModels(options) {
        built.push(options.setPrefix);
        return own;
      },
    });
    assert.deepEqual(built, [layer.setPrefix]);
    assert.equal(rendering._createModelSets, own._createModelSets);
  });

  test(`${name}: with no model factory given, rendering builds the layer's own models`, () => {
    const rendering = layer.createRendering({
      flightState: { _specCache: new Map() },
      services: services(),
      parts: {},
    });
    // The layer's own model set, on the layer's own budget.
    assert.equal(rendering._modelCap(), layer.policy.MODEL_MAX);
    assert.equal(rendering._modelAddDistM(), layer.policy.MODEL_ADD_M);
    assert.equal(rendering._modelKeepDistM(), layer.policy.MODEL_KEEP_M);
    assert.deepEqual(rendering._modelSetIds(), [], 'no sets before init');
  });

  test(`${name}: icons build their set with the factory they are given`, () => {
    const built = [];
    const own = { _createIcons() {} };
    const svc = services();
    const icons = layer.createIcons({
      flightState: layer.createState({ services: svc, source: {} }),
      services: svc,
      parts: {},
      createAircraftIcons(options) {
        built.push(options.layerId);
        return own;
      },
    });
    assert.deepEqual(built, [layer.layerId]);
    assert.equal(icons._createIcons, own._createIcons);
  });

  test(`${name}: with no icon factory or placement module given, icons plan and forget through the host placement`, () => {
    const svc = services();
    const asked = [];
    const forgotten = [];
    svc.placement = {
      place(id) {
        asked.push(id);
        return { lat: 39, lon: -77, altitudeM: 9000, speedMps: 200 };
      },
      forget: (id) => forgotten.push(id),
    };
    const flightState = layer.createState({ services: svc, source: {} });
    const { icons, set } = iconParts(layer, flightState, svc);
    parkedContact(flightState);
    flightState.records.data.get('abc123').onGround = false;
    hold(set, 'abc123');
    icons._planIcon('abc123');
    assert.deepEqual([...new Set(asked)], ['abc123']);
    assert.equal(set.item('abc123').motion.kind, 'lerp', 'drawn as placed');
    icons._forgetContact('abc123');
    assert.deepEqual(forgotten, ['abc123']);
    assert.equal(set.has('abc123'), false);
    assert.equal(flightState.records.data.has('abc123'), false);
    assert.equal(flightState._positionHistory.has('abc123'), false);
  });

  test(`${name}: one placement module given serves observation, icon planning, removal and destroy, and the layer's own is never called`, async () => {
    const svc = services();
    // ./placed.js would call the host placement; the module given never does.
    const own = [];
    svc.placement = {
      place: (id) => own.push(['place', id]) && null,
      forget: (id) => own.push(['forget', id]),
      observe: (id) => own.push(['observe', id]),
    };
    const calls = [];
    const module = {
      ...placed,
      placeAircraftAt(placement, id) {
        calls.push(['place', id]);
        return null;
      },
      placeLiveAircraft(state, placement, id) {
        calls.push(['placeLive', id]);
        return false;
      },
      forgetPlacedAircraft(placement, ids) {
        calls.push(['forget', [...ids]]);
      },
      observeLiveAircraft(state, placement, id) {
        calls.push(['observe', id]);
      },
      askTrackedGround() {
        calls.push(['ask']);
      },
      selectedGroundPoints() {
        calls.push(['points']);
        return [];
      },
    };
    const flightState = layer.createState({ services: svc, source: {} });
    const { icons, set, parts, context } = iconParts(layer, flightState, svc, {
      placed: module,
    });

    // Observation: the snapshot renderer tells the module each fix taken.
    const apply = layer.createSnapshotRenderer({
      flightState,
      placement: svc.placement,
      placed: module,
      records: flightState.records,
      militaryRegistry: stub({ isMilitaryIcao: () => false }),
      groundFloor: stub({ cachedGroundFloor: () => null }),
      rendering: stub({
        _modelOwnsVisual: () => false,
        _groundSampleExclusions: () => ({ sets: [] }),
      }),
      tracking: stub({
        _floorBatch: (points) => ({ warm: points, mesh: points }),
        _refloorTrail: () => false,
      }),
      motion: parts.motion,
      icons: stub({ _addIcon: (id) => hold(set, id) }),
      enrichment: stub(),
      queries: stub({ _likelyLanded: () => false }),
    });
    const nowMs = Date.now();
    apply(
      {
        observedAtMs: nowMs,
        complete: true,
        records: [
          {
            id: 'abc123',
            reference: 'abc123',
            longitude: -77,
            latitude: 39,
            baroAltitudeM: 3000,
            onGround: false,
            speedMps: 200,
            courseDeg: 90,
            positionTimeMs: nowMs - 5000,
          },
        ],
      },
      null,
      {},
    );
    assert.deepEqual(
      calls.filter(([kind]) => kind === 'observe'),
      [['observe', 'abc123']],
    );

    // Icon planning asks the module where the contact is.
    calls.length = 0;
    if (!set.has('abc123')) hold(set, 'abc123');
    icons._planIcon('abc123');
    assert.ok(calls.some(([kind, id]) => kind === 'place' && id === 'abc123'));

    // Removal (a contact aged out) forgets it through the module.
    calls.length = 0;
    icons._forgetContact('abc123');
    assert.deepEqual(calls, [['forget', ['abc123']]]);

    // Destroy forgets every contact left through the module.
    calls.length = 0;
    flightState._positionHistory.set('def456', []);
    const previous = {
      document: globalThis.document,
      window: globalThis.window,
    };
    globalThis.document = { removeEventListener() {} };
    globalThis.window = { removeEventListener() {} };
    try {
      flightState.timeline = { stop() {} };
      parts.ingestion = { abortAll() {} };
      parts.tracking = stub();
      layer.createLifecycle(context).methods.destroy();
    } finally {
      globalThis.document = previous.document;
      globalThis.window = previous.window;
    }
    assert.deepEqual(calls, [['forget', ['def456']]]);
    assert.equal(flightState._positionHistory.size, 0);

    assert.deepEqual(own, [], "the layer's own placement module is not used");
  });
}

/** A flight state whose contact a type lookup finds to be a ground station. */
function stationLookup() {
  const svc = services();
  const flightState = createFlightsState({
    services: svc,
    source: {
      getEnrichment: () =>
        Promise.resolve({ found: true, typeCode: 'GRND', typeName: '' }),
    },
  });
  flightState.records.data.set('abc123', {
    rawLat: 39,
    rawLon: -77,
    renderAltitudeM: 50,
    typeCode: 'B738',
    klass: 'airliner',
  });
  const history = [
    { position: fromDegrees(-77, 39, 50) },
    { position: fromDegrees(-77.001, 39.001, 60) },
  ];
  flightState._positionHistory.set('abc123', history);
  const parts = { icons: stub(), rendering: stub() };
  const enrichServices = {
    ...svc,
    militaryRegistry: { isMilitaryIcao: () => false },
    aircraftPresentation: { isTr3b: () => false },
  };
  return { flightState, services: enrichServices, parts, history };
}

test('Flights: enrichment stands a ground station through the history writes it is given', async () => {
  const { flightState, services: svc, parts, history } = stationLookup();
  const before = history.map((entry) => clone(entry.position));
  const calls = [];
  createEnrichment({
    flightState,
    services: svc,
    parts,
    historyWrites: {
      ...historyWrites,
      stand(store, id, heightM) {
        calls.push([store, id, heightM]);
      },
    },
  })._requestTypeEnrichment('abc123', true);
  await new Promise((done) => setImmediate(done));
  assert.equal(flightState.records.data.get('abc123').klass, 'station');
  assert.deepEqual(calls, [[flightState._positionHistory, 'abc123', FLOOR_M]]);
  assert.deepEqual(
    history.map((entry) => entry.position),
    before,
    'only the given edit runs',
  );
  flightState.lifetime.abort();
});

test('Flights: with no history writes given, enrichment stands every fix of a ground station on the floor', async () => {
  const { flightState, services: svc, parts, history } = stationLookup();
  createEnrichment({
    flightState,
    services: svc,
    parts,
  })._requestTypeEnrichment('abc123', true);
  await new Promise((done) => setImmediate(done));
  assertNear(history[0].position, fromDegrees(-77, 39, FLOOR_M));
  assertNear(history[1].position, fromDegrees(-77.001, 39.001, FLOOR_M));
  flightState.lifetime.abort();
});

test('standHistoryAt stands every fix at one height, where it was', () => {
  const history = [
    { position: fromDegrees(10, 20, 30) },
    {},
    { position: fromDegrees(11, 21, 500) },
  ];
  const first = history[0].position;
  standHistoryAt(history, 7);
  assert.equal(history[0].position, first, 'rewritten in place');
  assertNear(history[0].position, fromDegrees(10, 20, 7));
  assertNear(history[2].position, fromDegrees(11, 21, 7));
  assert.doesNotThrow(() => standHistoryAt(undefined, 7));
});

test("the default history writes edit the store's history as the functions they name", () => {
  const position = fromDegrees(1, 2, 40);
  const made = () => [{ position: fromDegrees(1, 2, 3) }];
  const expected = made();
  liftGroundedHistory(expected, position, 3, 40);
  const store = new Map([['id', made()]]);
  historyWrites.lift(store, 'id', position, 3, 40);
  assert.deepEqual(store.get('id'), expected);

  const stood = made();
  standHistoryAt(stood, 9);
  store.set('id', made());
  historyWrites.stand(store, 'id', 9);
  assert.deepEqual(store.get('id'), stood);
  assert.doesNotThrow(() => historyWrites.stand(store, 'gone', 9));
});
