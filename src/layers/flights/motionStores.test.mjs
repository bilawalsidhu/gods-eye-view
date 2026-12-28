import test from 'node:test';
import assert from 'node:assert/strict';
import * as groundFloor from '../../data/groundFloor.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { clone } from '../../geo/vector.js';
import { createMotion } from './motion.js';
import { FLOOR_SEED_GRACE_MS } from './policy.js';
import { createFlightState } from './state.js';

// The stores the Flights motion writes: a display-floor store that asks to be
// told of an entry changed in place (`touch`) is told, after the change; the
// records are walked with `forEach`, in their order.

const FLOOR_M = 100;

/** No-op for any property not given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

function services() {
  return {
    focus: stub(),
    camera: stub(),
    groundSnap: { createGroundSnap: () => ({ clear() {}, forget() {} }) },
    groundFloor: { ...groundFloor, cachedGroundFloor: () => FLOOR_M },
  };
}

function motionWith(flightState, parts = {}) {
  return createMotion({
    flightState,
    services: services(),
    parts: {
      icons: stub(),
      rendering: stub({ _modelOwnsVisual: () => false }),
      ...parts,
    },
  });
}

/** The parts of an entry a copy of it would read, as they are now. */
const entryNow = (entry) => ({
  in: clone(entry.in),
  out: entry.out && clone(entry.out),
  effectiveM: entry.effectiveM,
  retiredMs: entry.retiredMs,
  seeded: entry.seeded,
});

/** A display-floor store that asks to be told, noting each entry when told. */
class TouchedStore extends Map {
  told = [];
  touch(id) {
    this.told.push([id, entryNow(this.get(id))]);
  }
}

const GROUNDED = { onGround: true };
const AIRBORNE = { onGround: false };
const AT = fromDegrees(-77, 39, 50);
const MOVED = fromDegrees(-77.0001, 39, 50);

/**
 * A contact floored new, again where it was, moved, retired, and retired
 * again past its seed's grace: the answers, and the store's entry after each.
 */
function floorSteps(motion, store) {
  const steps = [];
  const step = (answer) =>
    steps.push([
      answer && clone(answer),
      store.has('a') ? entryNow(store.get('a')) : null,
    ]);
  step(motion._floorGroundedDisplayPosition('a', GROUNDED, AT, false, 1_000));
  step(motion._floorGroundedDisplayPosition('a', GROUNDED, AT, false, 1_100));
  step(
    motion._floorGroundedDisplayPosition('a', GROUNDED, MOVED, false, 1_200),
  );
  step(
    motion._floorGroundedDisplayPosition('a', AIRBORNE, MOVED, false, 1_300),
  );
  motion._retireDisplayFloorState('a', 1_300 + FLOOR_SEED_GRACE_MS + 1);
  step(null);
  motion._retireDisplayFloorState('none', 1_400);
  return steps;
}

test('a display-floor store that asks is told of each entry changed in place, after the change', () => {
  const flightState = createFlightState({ services: services(), source: {} });
  const store = new TouchedStore();
  flightState._displayFloorState = store;
  const steps = floorSteps(motionWith(flightState), store);
  // Made new: set, not told. Again where it was: the memo answers, told.
  // Moved: rebuilt in place, told. Retired: cleared in place, told. Past its
  // grace: deleted, not told. An id with no entry: nothing.
  assert.deepEqual(
    store.told.map(([id]) => id),
    ['a', 'a', 'a'],
  );
  // Each told with the entry as the change left it.
  assert.deepEqual(store.told[0][1], steps[1][1]);
  assert.deepEqual(store.told[1][1], steps[2][1]);
  assert.deepEqual(store.told[1][1].in, clone(MOVED));
  assert.deepEqual(store.told[2][1], steps[3][1]);
  assert.equal(store.told[2][1].retiredMs, 1_300);
  assert.equal(store.has('a'), false);
});

test('a plain Map display-floor store gives the same answers and entries as one that asks', () => {
  const plainState = createFlightState({ services: services(), source: {} });
  assert.equal(plainState._displayFloorState.constructor, Map);
  const plain = floorSteps(
    motionWith(plainState),
    plainState._displayFloorState,
  );
  const touchedState = createFlightState({ services: services(), source: {} });
  const store = new TouchedStore();
  touchedState._displayFloorState = store;
  const touched = floorSteps(motionWith(touchedState), store);
  assert.deepEqual(plain, touched);
  // Floored above the ellipsoid, then cleared on retiring.
  assert.ok(plain[0][0]);
  assert.equal(plain[3][1].out, null);
});

/** Records that can be walked only with forEach. */
class ForEachOnly extends Map {
  [Symbol.iterator]() {
    throw new Error('walked with an iterator');
  }
  entries() {
    throw new Error('walked with an iterator');
  }
}

/** Grounded records under the floor (b, d) and above it, airborne ones between. */
function records(Store) {
  const data = new Store();
  for (const [id, onGround, renderAltitudeM] of [
    ['d', true, 50],
    ['a', false, 50],
    ['b', true, 50],
    ['c', true, FLOOR_M + 5],
    ['e', true, 20],
  ])
    data.set(id, { onGround, rawLat: 39, rawLon: -77, renderAltitudeM });
  return data;
}

for (const Store of [ForEachOnly, Map]) {
  test(`the stale grounded refloor walks the records in their order (${Store.name})`, () => {
    const flightState = createFlightState({ services: services(), source: {} });
    flightState.records.data = records(Store);
    const planned = [];
    const motion = motionWith(flightState, {
      icons: stub({ _planIcon: (id) => planned.push(id) }),
    });
    motion._refloorStaleGroundedContacts(new Set(['e']));
    // Grounded, under the floor and not in this poll, in the records' order.
    assert.deepEqual(planned, ['d', 'b']);
    assert.equal(
      flightState.records.data.get('d').renderAltitudeM,
      FLOOR_M + groundFloor.GROUND_FLOOR_LIFT_M,
    );
    assert.equal(flightState.records.data.get('e').renderAltitudeM, 20);
  });

  test(`the display corridor walks the records in their order (${Store.name})`, () => {
    const flightState = createFlightState({ services: services(), source: {} });
    flightState.records.data = records(Store);
    const asked = [];
    const motion = motionWith(flightState, {
      rendering: stub({
        _modelOwnsVisual: (id) => {
          asked.push(id);
          return true;
        },
      }),
    });
    motion._collectDisplayCorridorCells([], 39, -77, 1);
    assert.deepEqual(asked, ['d', 'b', 'c', 'e']);
  });
}
