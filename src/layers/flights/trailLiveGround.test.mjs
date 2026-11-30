import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createFlightState } from './state.js';
import { createTracking } from './tracking.js';
import { createGroundFloor } from '../../services/groundFloor.js';

// A tracked flight's live reports on the ground stand on the floor the live
// aircraft stand on, and are left out (never drawn at the record's height: a
// geoid stand-in, 0 m or a neighbouring cell's floor) until it is known.

const ICAO = 'abc123';
/** An inland airport, its field well above the geoid. */
const FIELD = { lat: 39.86, lon: -104.67 };
const FIELD_M = 1_640;
/** Bare earth under a runway deck the rendered mesh shows higher. */
const DEM_UNDER_DECK_M = 1_620;
/** The geoid here: the height a brand-new grounded record stands in at. */
const GEOID_M = -17;
const T0_MS = Date.UTC(2026, 10, 8, 12, 0);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const heightOf = (fix) =>
  Cesium.Cartographic.fromCartesian(fix.position).height;
const cellOf = ({ lat, lon }) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

/** The real ground-floor service over a terrain whose cells read `floorM`. */
function floorFixture({ floorM = null, lookup = async () => {} } = {}) {
  const state = { floorM };
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: () => state.floorM,
      async resolveEllipsoidalGround() {
        await lookup(state);
      },
    },
    floorResolveDeadlineMs: 20,
  });
  return { state, groundFloor };
}

function recordingTrail() {
  const calls = [];
  return {
    last: () =>
      (calls[calls.length - 1] ?? []).filter((segment) => segment.length >= 2),
    createTrail: () => ({
      setSegments(segments) {
        calls.push(segments.map((segment) => segment.slice()));
      },
      setPositions(positions) {
        calls.push([positions.slice()]);
      },
      setVisible() {},
      clear() {
        calls.push([]);
      },
      destroy() {},
    }),
  };
}

/**
 * A tracked flight on the ground with `liveFixes` ({timeMs, lat, lon}) in
 * its live history, drawn where its record put it: at the geoid. No track
 * history is offered.
 */
function liveHarness(
  groundFloor,
  { liveFixes = [], nowMs, head = null, track = null },
) {
  const trail = recordingTrail();
  const names = [
    'picking',
    'sprites',
    'aircraftPresentation',
    'camera',
    'militaryRegistry',
    'labels',
    'focus',
    'readout',
    'context',
    'render',
    'recession',
  ];
  const svc = {
    ...Object.fromEntries(names.map((name) => [name, {}])),
    groundSnap: { createGroundSnap: () => ({ clear() {} }) },
    meshFloor: { MAX_SAMPLE_DIST_KM: 15 },
    trails: trail,
    geoid: { ensureGeoidReady: async () => {}, geoidHeight: () => GEOID_M },
    groundFloor,
  };
  const flightState = createFlightState({
    services: svc,
    source: {
      label: 'Fixture aircraft',
      async getTrack() {
        if (!track) throw new Error('404');
        return { records: track };
      },
    },
  });
  flightState._viewer = {
    isDestroyed: () => false,
    entities: { add: (definition) => definition, remove() {} },
  };
  flightState._trackedIcao = ICAO;
  const clock = { nowMs };
  flightState.now = () => clock.nowMs;
  flightState.records.data.set(ICAO, { onGround: true });
  flightState._positionHistory.set(
    ICAO,
    liveFixes.map((fix) => ({
      time: Cesium.JulianDate.fromDate(new Date(fix.timeMs)),
      epochMs: fix.timeMs,
      position: Cesium.Cartesian3.fromDegrees(fix.lon, fix.lat, GEOID_M),
      onGround: true,
    })),
  );
  const tracking = createTracking({
    flightState,
    services: svc,
    parts: {
      motion: {
        _isTrackWarmingUp: () => false,
        _trackedPlaced: () => false,
        _trackedDisplayCached: () => head,
        _trackedTrailCached: () => head,
        _trackedDisplayPosition: () => head,
        _trackedModelCenterWorld: () => null,
        _trackedModelEnvelopeM: () => null,
      },
    },
    layer: {},
  });
  return { trail, tracking, flightState, clock };
}

const taxi = (count) =>
  Array.from({ length: count }, (_, i) => ({
    timeMs: T0_MS + i * 20_000,
    lat: FIELD.lat,
    lon: FIELD.lon + i * 0.002,
  }));

test('a live report on the ground with a cold floor is left out, never drawn at the geoid, and placed once its floor lands', async () => {
  const { state, groundFloor } = floorFixture({
    lookup: async () => {
      throw new Error('502');
    },
  });
  const harness = liveHarness(groundFloor, {
    liveFixes: taxi(3),
    nowMs: T0_MS + 120_000,
  });
  harness.tracking._startTrail(ICAO);
  await settle();
  const fixes = () => harness.flightState._trailFixes;
  assert.equal(fixes().length, 3);
  assert.ok(fixes().every((fix) => fix.position === null));
  assert.deepEqual(harness.trail.last(), []);

  // A report appended while the floor is still cold waits too.
  harness.tracking._appendTrailFix(
    Cesium.Cartesian3.fromDegrees(FIELD.lon + 0.006, FIELD.lat, GEOID_M),
    T0_MS + 60_000,
    { onGround: true },
  );
  assert.equal(fixes()[3].position, null);

  // The poll asks the DEM for the cold cells again; nothing moves yet.
  const batch = harness.tracking._floorBatch([], FIELD.lat, FIELD.lon);
  assert.deepEqual(
    new Set(batch.warm.map(cellOf)),
    new Set(
      [0, 1, 2, 3].map((i) =>
        cellOf({ lat: FIELD.lat, lon: FIELD.lon + i * 0.002 }),
      ),
    ),
  );
  assert.equal(harness.tracking._refloorTrail(), false);

  // The floor lands: every report stands on it, in one line.
  state.floorM = FIELD_M;
  assert.equal(harness.tracking._refloorTrail(), true);
  const floorM = FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M;
  for (const fix of fixes())
    assert.ok(Math.abs(heightOf(fix) - floorM) < 0.01, `${heightOf(fix)}`);
  assert.deepEqual(
    harness.trail.last().map((segment) => segment.length),
    [4],
  );
  assert.equal(harness.tracking._refloorTrail(), false, 'nothing new');
});

test("a live report on the ground stands on its own cell's floor, not at the record's height", () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = liveHarness(groundFloor, { nowMs: T0_MS + 120_000 });
  harness.tracking._startTrail(ICAO);
  // The record borrowed a neighbouring cell's floor, 12 m off this one's.
  harness.tracking._appendTrailFix(
    Cesium.Cartesian3.fromDegrees(FIELD.lon, FIELD.lat, FIELD_M + 12),
    T0_MS,
    { onGround: true },
  );
  const [fix] = harness.flightState._trailFixes;
  assert.ok(
    Math.abs(heightOf(fix) - (FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M)) <
      0.01,
  );
});

test('a live report in the air goes in as reported', () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = liveHarness(groundFloor, { nowMs: T0_MS + 120_000 });
  harness.tracking._startTrail(ICAO);
  const position = Cesium.Cartesian3.fromDegrees(FIELD.lon, FIELD.lat, 1_200);
  harness.tracking._appendTrailFix(position, T0_MS, { onGround: false });
  assert.equal(harness.flightState._trailFixes[0].position, position);
});

test('mesh readings under a live report on the ground move it onto the deck', async () => {
  const { groundFloor } = floorFixture({ floorM: DEM_UNDER_DECK_M });
  const harness = liveHarness(groundFloor, {
    liveFixes: taxi(2),
    nowMs: T0_MS + 120_000,
  });
  harness.tracking._startTrail(ICAO);
  await settle();
  const lift = groundFloor.GROUND_FLOOR_LIFT_M;
  const fixes = harness.flightState._trailFixes;
  assert.ok(Math.abs(heightOf(fixes[0]) - (DEM_UNDER_DECK_M + lift)) < 0.01);
  // The contact's own probe reads the deck under its first report.
  assert.ok(
    groundFloor.reportValidatedMeshFloorCell(FIELD.lat, FIELD.lon, FIELD_M),
  );
  assert.equal(harness.tracking._refloorTrail(), true);
  assert.ok(Math.abs(heightOf(fixes[0]) - (FIELD_M + lift)) < 0.01);
  assert.ok(Math.abs(heightOf(fixes[1]) - (DEM_UNDER_DECK_M + lift)) < 0.01);
  assert.deepEqual(
    harness.trail.last().map((segment) => segment.length),
    [2],
  );
});

test('the head of a flight on the ground ends on the floor, and is not drawn while that floor is cold', () => {
  const liveFixes = taxi(2);
  // The aircraft is drawn at the geoid, past its last report.
  const head = Cesium.Cartesian3.fromDegrees(
    FIELD.lon + 0.0045,
    FIELD.lat,
    GEOID_M,
  );
  const warm = floorFixture({ floorM: FIELD_M });
  const drawn = liveHarness(warm.groundFloor, {
    liveFixes,
    nowMs: T0_MS + 60_000,
    head,
  });
  drawn.tracking._startTrail(ICAO);
  const positions = drawn.tracking._trailHeadPositions();
  assert.ok(positions.length >= 2);
  assert.ok(
    Math.abs(
      Cesium.Cartographic.fromCartesian(positions[positions.length - 1])
        .height -
        (FIELD_M + warm.groundFloor.GROUND_FLOOR_LIFT_M),
    ) < 0.01,
  );

  // A cold floor under the head: no head, never one diving to the geoid.
  const cellsWarm = new Set(liveFixes.map(cellOf));
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: (lat, lon) =>
        cellsWarm.has(cellOf({ lat, lon })) ? FIELD_M : null,
      async resolveEllipsoidalGround() {},
    },
  });
  const cold = liveHarness(groundFloor, {
    liveFixes,
    nowMs: T0_MS + 60_000,
    head,
  });
  cold.tracking._startTrail(ICAO);
  assert.deepEqual(cold.tracking._trailHeadPositions(), []);
});

test('drawn on the approach in its track history after a touchdown, the head ends in the air where the aircraft is drawn', async () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  // The track history: two reports on the approach, then the touchdown.
  const at = (i) => T0_MS + i * 20_000;
  const track = [
    [0, 1_890, false],
    [1, 1_790, false],
    [2, null, true],
  ].map(([i, baroAltitudeM, onGround]) => ({
    observedAtMs: at(i),
    latitude: FIELD.lat,
    longitude: FIELD.lon - (2 - i) * 0.01,
    baroAltitudeM,
    onGround,
  }));
  // Drawn between the two approach reports, at 1,840 m.
  const head = Cesium.Cartesian3.fromDegrees(
    FIELD.lon - 0.015,
    FIELD.lat,
    1_840 + GEOID_M,
  );
  const harness = liveHarness(groundFloor, {
    nowMs: at(3),
    head,
    track,
  });
  harness.flightState._displayDelay = { currentMs: 0 };
  harness.tracking._startTrail(ICAO);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(harness.flightState._trailFixes.length, 3);
  harness.clock.nowMs = at(1) - 10_000;
  harness.tracking._trailTick();
  const positions = harness.tracking._trailHeadPositions();
  assert.ok(positions.length >= 2, `${positions.length}`);
  const endM = Cesium.Cartographic.fromCartesian(
    positions[positions.length - 1],
  ).height;
  assert.ok(Math.abs(endM - (1_840 + GEOID_M)) < 1, `endpoint: ${endM}`);
});
