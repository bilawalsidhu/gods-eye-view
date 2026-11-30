import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
import { createContactIcons } from './aircraftIconLayer.js';
import { createGroundFloor } from '../services/groundFloor.js';
import { mergeAircraftTimelineFixes } from './timelineHistory.js';
import { createFlightState as flightsState } from '../layers/flights/state.js';
import { createIcons as flightsIcons } from '../layers/flights/icons.js';
import { createMotion as flightsMotion } from '../layers/flights/motion.js';
import { createTracking as flightsTracking } from '../layers/flights/tracking.js';
import { createFlightSnapshotRenderer } from '../layers/flights/snapshotRenderer.js';
import { createFlightState as militaryState } from '../layers/military/state.js';
import { createIcons as militaryIcons } from '../layers/military/icons.js';
import { createMotion as militaryMotion } from '../layers/military/motion.js';
import { createTracking as militaryTracking } from '../layers/military/tracking.js';
import { createMilitarySnapshotRenderer } from '../layers/military/snapshotRenderer.js';

// Following the world clock, a snapshot's record carries the fixes around
// its time. A selected aircraft's trail stands each fix on the ground by the
// fix's own ground state, never the record's now: selected while on the
// ground, its fixes wait for the floor and stand on it; across a touchdown or
// a take-off, the fixes in the air stay in the air and those on the ground
// stand on it.

const LAYERS = {
  flights: {
    createFlightState: flightsState,
    createIcons: flightsIcons,
    createMotion: flightsMotion,
    createTracking: flightsTracking,
    createSnapshotRenderer: createFlightSnapshotRenderer,
  },
  military: {
    createFlightState: militaryState,
    createIcons: militaryIcons,
    createMotion: militaryMotion,
    createTracking: militaryTracking,
    createSnapshotRenderer: createMilitarySnapshotRenderer,
  },
};

const ID = 'ae0101';
const T = Date.UTC(2026, 10, 8, 12, 0);
/** An inland field, well above the geoid. */
const FIELD = { lat: 35.04, lon: -106.61 };
const FIELD_M = 1_590;
/** The geoid height here. */
const GEOID_M = -22;
const heightOf = (fix) =>
  Cesium.Cartographic.fromCartesian(fix.position).height;

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

/**
 * A layer's real records, motion, icons, tracking and snapshot renderer
 * following the clock, over the real floor service; the floor is cold until
 * `warm()`.
 */
function harness(kind) {
  const mod = LAYERS[kind];
  const terrain = { floorM: null };
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: () => terrain.floorM,
      async resolveEllipsoidalGround() {},
    },
  });
  const svc = {
    picking: stub(),
    sprites: stub(),
    labels: stub(),
    meshFloor: stub({ MAX_SAMPLE_DIST_KM: 15 }),
    context: stub(),
    render: stub(),
    recession: stub(),
    readout: stub(),
    camera: stub(),
    aircraftPresentation: stub({
      isTr3b: () => false,
      tr3bTypeLabel: (id, label) => label,
      tr3bConvertedIds: new Set(),
    }),
    focus: stub({
      focusPassIsNeeded: () => false,
      nearFarScalarValueAtDistance: () => 1,
    }),
    militaryRegistry: stub({
      isMilitaryIcao: () => false,
      isMilitaryLayerActive: () => false,
    }),
    groundSnap: { createGroundSnap: () => stub() },
    trails: {
      createTrail: () => stub({ setSegments() {}, setHead() {} }),
    },
    geoid: {
      ensureGeoidReady: async () => {},
      geoidHeight: () => GEOID_M,
    },
    groundFloor,
  };
  const flightState = mod.createFlightState({
    services: svc,
    source: { label: 'Fixture aircraft' },
  });
  const clock = { nowMs: T };
  flightState.now = () => clock.nowMs;
  flightState.timeline = { active: () => true };
  const viewer = {};
  bindRenderer(viewer, createStubRenderer());
  flightState._viewer = viewer;
  flightState._icons = createContactIcons();
  const parts = {
    rendering: stub({
      _modelOwnsVisual: () => false,
      _modelSpec: () => ({}),
      _iconKind: () => 'jet',
      _fleetBillboardScale: () => 1,
      _fleetBillboardColor: () => [1, 1, 1, 1],
      _modelRegimeActive: () => false,
      _groundSampleExclusions: () => ({ sets: [] }),
    }),
    queries: stub({
      _contactLabel: (id, info) => info?.callsign || id,
      _likelyLanded: () => false,
    }),
  };
  parts.icons = mod.createIcons({ flightState, services: svc, parts });
  parts.motion = mod.createMotion({
    flightState,
    services: svc,
    parts,
    layer: {},
  });
  parts.tracking = mod.createTracking({
    flightState,
    services: svc,
    parts,
    layer: {},
  });
  const tracking = new Proxy(parts.tracking, {
    get: (target, key) =>
      key === '_militaryLayerSuppresses'
        ? () => false
        : key in target
          ? target[key]
          : () => undefined,
  });
  const apply = mod.createSnapshotRenderer({
    flightState,
    records: flightState.records,
    militaryRegistry: svc.militaryRegistry,
    groundFloor,
    rendering: parts.rendering,
    tracking,
    motion: parts.motion,
    icons: parts.icons,
    enrichment: stub(),
    queries: parts.queries,
  });
  return {
    flightState,
    clock,
    /** A poll at T + `afterMs` that no longer has the aircraft. */
    emptyPoll(afterMs) {
      apply({
        observedAtMs: T + afterMs,
        atMs: T + afterMs,
        complete: true,
        records: [],
      });
    },
    tracking: parts.tracking,
    parts,
    floorM: () => FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M,
    warm: () => {
      terrain.floorM = FIELD_M;
    },
    /** One snapshot at T of the aircraft, with `fixes` around it. */
    snapshot(record, fixes) {
      apply({
        observedAtMs: T,
        atMs: T,
        complete: true,
        records: [
          {
            id: ID,
            reference: ID,
            callsign: 'TEST1',
            latitude: FIELD.lat,
            longitude: FIELD.lon,
            ellipsoidAltitudeM: null,
            speedMps: 8,
            courseDeg: 90,
            positionTimeMs: T,
            contactTimeMs: T,
            category: 3,
            ...record,
            fixes,
          },
        ],
      });
    },
  };
}

/** `count` fixes 20 s apart along the field, ending at `endMs`. */
function fixesAlong(count, endMs, fields) {
  return Array.from({ length: count }, (_, i) => ({
    atMs: endMs - (count - 1 - i) * 20_000,
    lat: FIELD.lat,
    lon: FIELD.lon - (count - 1 - i) * 0.002,
    ...fields(i),
  }));
}

for (const kind of Object.keys(LAYERS)) {
  test(`${kind}: selected on the ground while following the clock, the fixes wait for a cold floor and stand on it once it lands`, () => {
    const h = harness(kind);
    h.snapshot(
      { onGround: true, baroAltitudeM: null },
      fixesAlong(4, T, () => ({ altitudeM: null, onGround: true })),
    );
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    const fixes = h.flightState._trailFixes;
    assert.ok(fixes.length >= 4, `${fixes.length}`);
    for (const fix of fixes)
      assert.equal(fix.position, null, 'never at the record height');

    h.warm();
    assert.equal(h.tracking._refloorTrail(), true);
    for (const fix of fixes)
      assert.ok(
        Math.abs(heightOf(fix) - h.floorM()) < 0.01,
        `${heightOf(fix)}`,
      );
  });

  test(`${kind}: a fix batch across a touchdown keeps the approach in the air and the roll-out on the ground`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // Three fixes on the approach, then three on the ground; the record is
    // on the ground now.
    h.snapshot(
      { onGround: true, baroAltitudeM: 0 },
      fixesAlong(6, T, (i) =>
        i < 3
          ? { altitudeM: FIELD_M + 300 - i * 100, onGround: false }
          : { altitudeM: 0, onGround: true },
      ),
    );
    const fixes = h.flightState._trailFixes;
    const ground = fixes.filter((fix) => fix.ground);
    assert.equal(ground.length, 3, 'the roll-out stands on the ground');
    for (const fix of ground)
      assert.ok(Math.abs(heightOf(fix) - h.floorM()) < 0.01);
    for (const fix of fixes.filter((fix) => !fix.ground && fix.position))
      assert.ok(
        heightOf(fix) > h.floorM() + 50,
        `approach flattened: ${heightOf(fix)}`,
      );
  });

  test(`${kind}: on the ground with no barometric altitude, the approach fixes keep their own heights`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState.records.geoidReady = true;
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // Landed: the record says only that it is on the ground. The approach
    // fixes say they were in the air, at their own altitudes.
    const approachM = [1_890, 1_790, 1_690];
    h.snapshot(
      { onGround: true, baroAltitudeM: null },
      fixesAlong(5, T, (i) =>
        i < 3
          ? { altitudeM: approachM[i], onGround: false }
          : { altitudeM: null, onGround: true },
      ),
    );
    const fixes = h.flightState._trailFixes;
    const approach = fixes.filter((fix) => !fix.ground);
    assert.deepEqual(
      approach.map((fix) => Math.round(heightOf(fix))),
      approachM.map((m) => m + GEOID_M),
    );
    const ground = fixes.filter((fix) => fix.ground);
    assert.equal(ground.length, 2);
    for (const fix of ground)
      assert.ok(Math.abs(heightOf(fix) - h.floorM()) < 0.01);
  });

  test(`${kind}: the floor landing under a landed aircraft it no longer hears leaves its approach fixes at their own heights`, () => {
    const h = harness(kind);
    // The geoid has not loaded: the approach fixes stand at their
    // barometric altitudes.
    const approachM = [1_890, 1_790];
    h.snapshot(
      { onGround: true, baroAltitudeM: null },
      fixesAlong(4, T, (i) =>
        i < 2
          ? { altitudeM: approachM[i], onGround: false }
          : { altitudeM: null, onGround: true },
      ),
    );
    const history = h.flightState._positionHistory.get(ID);
    const approach = () =>
      history
        .filter((entry) => entry.onGround === false)
        .map((entry) => Math.round(heightOf(entry)));
    assert.deepEqual(approach(), approachM);
    // The field's floor lands, and the next poll no longer has the
    // aircraft: its grounded fixes are lifted onto the floor, the approach
    // is not.
    h.warm();
    h.emptyPoll(30_000);
    const ground = history.filter((entry) => entry.onGround === true);
    assert.ok(ground.length >= 2);
    for (const entry of ground)
      assert.ok(heightOf(entry) >= FIELD_M, `${heightOf(entry)}`);
    assert.deepEqual(approach(), approachM);
  });

  test(`${kind}: drawn on the approach after its touchdown report, the head ends where the aircraft is drawn, in the air`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState.records.geoidReady = true;
    const approachM = [1_890, 1_790, 1_690];
    h.snapshot(
      { onGround: true, baroAltitudeM: null },
      fixesAlong(4, T, (i) =>
        i < 3
          ? { altitudeM: approachM[i], onGround: false }
          : { altitudeM: null, onGround: true },
      ),
    );
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // The clock is back between the second and third approach fixes.
    h.clock.nowMs = T - 30_000;
    h.tracking._trailTick();
    const head = h.tracking._trailHeadPositions();
    assert.ok(head.length >= 2, `${head.length}`);
    const endM = heightOf({ position: head[head.length - 1] });
    assert.ok(endM > h.floorM() + 50, `endpoint on the ground: ${endM}`);
  });

  test(`${kind}: a fix batch across a take-off keeps the take-off roll on the ground`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // Three fixes on the ground, then the climb; the record is in the air.
    h.snapshot(
      { onGround: false, baroAltitudeM: FIELD_M + 300 },
      fixesAlong(6, T, (i) =>
        i < 3
          ? { altitudeM: null, onGround: true }
          : { altitudeM: FIELD_M + (i - 2) * 100, onGround: false },
      ),
    );
    const fixes = h.flightState._trailFixes;
    const ground = fixes.filter((fix) => fix.ground);
    assert.equal(ground.length, 3, 'the roll stands on the ground');
    for (const fix of ground)
      assert.ok(
        Math.abs(heightOf(fix) - h.floorM()) < 0.01,
        `${heightOf(fix)}`,
      );
    const climb = fixes.filter((fix) => !fix.ground && fix.position);
    assert.ok(climb.length >= 3);
    for (const fix of climb) assert.ok(heightOf(fix) > h.floorM() + 50);
  });
}

test('a fix that does not say whether it was on the ground keeps no trail position while the aircraft is on the ground', () => {
  const fixes = fixesAlong(3, T, () => ({ altitudeM: null }));
  const grounded = mergeAircraftTimelineFixes(
    [],
    { fixes, baroAltitudeM: null },
    { renderAltitudeM: 0, onGround: true },
    5,
    T,
  );
  assert.ok(grounded.every((entry) => entry.inventedHeight === true));
  assert.ok(grounded.every((entry) => !('onGround' in entry)));
  // In the air, such a fix stands at the aircraft's height, as before.
  const airborne = mergeAircraftTimelineFixes(
    [],
    { fixes, baroAltitudeM: 3_000 },
    { renderAltitudeM: 3_000, onGround: false },
    120,
    T,
  );
  assert.ok(airborne.every((entry) => entry.inventedHeight === false));
  // A fix that says carries it through.
  const said = mergeAircraftTimelineFixes(
    [],
    {
      fixes: fixes.map((fix) => ({ ...fix, onGround: true })),
      baroAltitudeM: 3_000,
    },
    { renderAltitudeM: 3_000, onGround: false },
    120,
    T,
  );
  assert.ok(said.every((entry) => entry.onGround === true));
  assert.ok(said.every((entry) => entry.inventedHeight === false));
});
