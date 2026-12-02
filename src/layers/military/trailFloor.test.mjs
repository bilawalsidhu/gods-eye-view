import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createFlightState } from './state.js';
import { createTracking } from './tracking.js';
import { TRAIL_FLOOR_MAX_REFUSALS, TRAIL_FLOOR_RETRY_POLLS } from './policy.js';
import { createGroundFloor } from '../../services/groundFloor.js';
import { createMeshFloorSampler } from '../../services/meshFloorSampler.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { normalizeAircraftTrack } from '../../sources/live/aircraft.js';

// A tracked military aircraft's trail on the ground: its trace history and
// its live reports on the ground stand on the floor the live aircraft stand
// on, and are left out (never drawn at sea level, 0 m or a barometric
// height) until that floor is known.

const ICAO = 'ae0001';
/** An inland base, its runway well above sea level. */
const BASE = { lat: 35.04, lon: -106.61 };
/** Ellipsoidal sea level (the geoid height) and the field's floor here. */
const SEA_LEVEL_M = -22;
const FIELD_M = 1_590;
/** Bare earth under a runway deck the rendered mesh shows higher. */
const DEM_UNDER_DECK_M = 1_570;
/** A short floor deadline, so a late floor needs no 1.2 s wait. */
const DEADLINE_MS = 20;
/** The camera is at the base; the sampler reads 15 km from it. */
const VIEWER = BASE;
const MESH_FLOOR = { MAX_SAMPLE_DIST_KM: 15 };
const FT = 0.3048;
const T0_MS = Date.UTC(2026, 10, 8, 12, 0);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const heightOf = (fix) =>
  Cesium.Cartographic.fromCartesian(fix.position).height;
const cellOf = ({ lat, lon }) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

/**
 * A departure's trace as the military feed sends it (readsb: seconds after
 * the trace's start, latitude, longitude, altitude in feet, 'ground' or
 * nothing): taxi on the ground, the take-off roll with no altitude, then the
 * climb.
 */
const DEPARTURE_ROWS = [
  [0, 35.04, -106.61, 'ground'],
  [20, 35.0402, -106.608, 'ground'],
  [40, 35.0404, -106.606, 'ground'],
  [55, 35.0406, -106.602, null],
  [65, 35.0408, -106.598, null],
  [85, 35.041, -106.588, 6_200],
  [105, 35.0412, -106.578, 7_000],
];

/**
 * The real ground-floor service over a terrain whose cells read `floorM`
 * (null while cold). `lookup` answers each floor request.
 */
function floorFixture({ floorM = null, lookup = async () => {} } = {}) {
  const state = { floorM, lookups: 0 };
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: () => state.floorM,
      async resolveEllipsoidalGround() {
        state.lookups += 1;
        await lookup(state);
      },
    },
    floorResolveDeadlineMs: DEADLINE_MS,
  });
  return { state, groundFloor };
}

/** A floor lookup that stays open until `release()` warms every cell. */
function lateFloorFixture() {
  let release = () => {};
  const fixture = floorFixture({
    lookup: (state) =>
      new Promise((resolve) => {
        release = () => {
          state.floorM = FIELD_M;
          resolve();
        };
      }),
  });
  return { ...fixture, release: () => release() };
}

function services({ trails, groundFloor }) {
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
  return {
    ...Object.fromEntries(names.map((name) => [name, {}])),
    groundSnap: { createGroundSnap: () => ({ clear() {} }) },
    meshFloor: MESH_FLOOR,
    trails,
    geoid: {
      ensureGeoidReady: async () => {},
      geoidHeight: () => SEA_LEVEL_M,
    },
    groundFloor,
  };
}

/** A fake trail that records every segment list it is given. */
function recordingTrail() {
  const calls = [];
  return {
    calls,
    // What draws: a lone point is a segment with no line.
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
 * A tracked military aircraft whose trace is `rows` (readsb seconds after
 * T0_MS), at `nowMs` after it, with `liveFixes` ({timeMs, lat, lon, onGround})
 * in its live history, drawn at the height a grounded contact is drawn at
 * (0 m) or 9 km.
 */
function historyHarness(
  rows,
  groundFloor,
  {
    liveFixes = [],
    nowMs = T0_MS + (rows[rows.length - 1]?.[0] ?? 0) * 1000 + 300_000,
    head = null,
    onGroundNow,
  } = {},
) {
  const records = normalizeAircraftTrack(rows, {
    baseTimeMs: T0_MS,
    readsb: true,
  });
  const trail = recordingTrail();
  const svc = services({ trails: trail, groundFloor });
  const flightState = createFlightState({
    services: svc,
    source: {
      label: 'Fixture military aircraft',
      async getTrack(id) {
        if (id !== ICAO || !rows.length) throw new Error('404');
        return { records };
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
  if (typeof onGroundNow === 'boolean')
    flightState.records.data.set(ICAO, { onGround: onGroundNow });
  flightState._positionHistory.set(
    ICAO,
    liveFixes.map((fix) => ({
      time: Cesium.JulianDate.fromDate(new Date(fix.timeMs)),
      epochMs: fix.timeMs,
      position: Cesium.Cartesian3.fromDegrees(
        fix.lon,
        fix.lat,
        fix.onGround ? 0 : 9_000,
      ),
      onGround: fix.onGround === true,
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

/** One poll's floor work, the way the layer's poll does it. */
function poll(harness, groundFloor, { contacts = [], meshM = null } = {}) {
  const batch = harness.tracking._floorBatch(contacts, VIEWER.lat, VIEWER.lon);
  groundFloor.warmGroundFloor(batch.warm);
  if (meshM != null)
    for (const point of batch.mesh)
      if (
        !groundFloor.reportValidatedMeshFloorCell(point.lat, point.lon, meshM)
      )
        batch.onMissed?.(point);
  return { batch, redrawn: harness.tracking._refloorTrail() };
}

/** The climb: baro altitude plus the geoid. */
function assertClimb(fixes) {
  const climb = fixes.slice(-2).map(heightOf);
  assert.ok(
    Math.abs(climb[0] - (6_200 * FT + SEA_LEVEL_M)) < 0.5,
    `${climb[0]}`,
  );
  assert.ok(
    Math.abs(climb[1] - (7_000 * FT + SEA_LEVEL_M)) < 0.5,
    `${climb[1]}`,
  );
}

/** Taxi and roll on the floor, and the whole departure one line. */
function assertOnFloor({ flightState, trail }, groundFloor, groundM = FIELD_M) {
  const fixes = flightState._trailFixes;
  assert.equal(fixes.length, DEPARTURE_ROWS.length);
  const floorM = groundM + groundFloor.GROUND_FLOOR_LIFT_M;
  for (const fix of fixes.slice(0, 5))
    assert.ok(Math.abs(heightOf(fix) - floorM) < 0.01, `${heightOf(fix)}`);
  assertClimb(fixes);
  assert.deepEqual(
    trail.last().map((segment) => segment.length),
    [DEPARTURE_ROWS.length],
  );
}

test('a departure from an inland base with a cold floor draws nothing at sea level and breaks where the height is unknown', async () => {
  const { groundFloor } = floorFixture();
  const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  const fixes = harness.flightState._trailFixes;
  for (const fix of fixes)
    assert.ok(heightOf(fix) > FIELD_M, 'a vertex under the field');
  // Taxi and roll have no floor yet: they are left out and the line breaks.
  assert.equal(fixes.length, 2);
  assert.equal(fixes[0].breakBefore, true);
  assertClimb(fixes);
});

test('a departure with a warm floor draws taxi, roll and climb as one line on the field', async () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  assertOnFloor(harness, groundFloor);
});

test('a cold ground point is left out, then placed once its floor lands after the deadline, once', async () => {
  const { state, groundFloor, release } = lateFloorFixture();
  const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
  harness.tracking._startTrail(ICAO);
  await wait(DEADLINE_MS + 30);
  assert.equal(harness.flightState._trailFixes.length, 2);
  const draws = harness.trail.calls.length;

  release();
  await settle();
  assertOnFloor(harness, groundFloor);
  assert.equal(harness.trail.calls.length, draws + 1);
  assert.equal(state.lookups, 1);
  await wait(50);
  assert.equal(harness.trail.calls.length, draws + 1, 'one re-floor only');
});

test('a late floor does not touch the trail of a newer selection or a cleared track', async () => {
  for (const moveOn of [
    ({ tracking, flightState }) => {
      flightState._trackedIcao = 'ae0002';
      tracking._startTrail('ae0002');
    },
    ({ tracking }) => tracking._clearTrail(),
  ]) {
    const { groundFloor, release } = lateFloorFixture();
    const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
    harness.tracking._startTrail(ICAO);
    await wait(DEADLINE_MS + 30);
    moveOn(harness);
    await settle();
    const draws = harness.trail.calls.length;
    release();
    await settle();
    assert.deepEqual(harness.flightState._trailFixes, []);
    assert.equal(harness.trail.calls.length, draws);
  }
});

test('a floor lookup that failed is asked again by a later poll, and taxi and roll appear', async () => {
  let fail = true;
  const { groundFloor } = floorFixture({
    lookup: async (state) => {
      await null;
      if (fail) throw new Error('502');
      state.floorM = FIELD_M;
    },
  });
  const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  assert.equal(harness.flightState._trailFixes.length, 2);

  fail = false;
  const { batch, redrawn } = poll(harness, groundFloor);
  assert.equal(redrawn, false, 'the lookup has not answered yet');
  assert.deepEqual(
    new Set(batch.warm.map(cellOf)),
    new Set(
      DEPARTURE_ROWS.slice(0, 5).map(([, lat, lon]) => cellOf({ lat, lon })),
    ),
  );
  assert.equal(batch.mesh.length, 0, 'a cold cell is not sampled');
  await settle();
  assert.equal(harness.tracking._refloorTrail(), true);
  assertOnFloor(harness, groundFloor);
});

test('mesh readings at a runway deck lift the ground points only, once', async () => {
  const { groundFloor } = floorFixture({ floorM: DEM_UNDER_DECK_M });
  const harness = historyHarness(DEPARTURE_ROWS, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  assertOnFloor(harness, groundFloor, DEM_UNDER_DECK_M);

  // The mesh is read under the ground points only, newest first: never the
  // roll with no altitude or the climb.
  const { batch, redrawn } = poll(harness, groundFloor, { meshM: FIELD_M });
  assert.deepEqual(
    batch.mesh.map(cellOf),
    DEPARTURE_ROWS.slice(0, 3)
      .reverse()
      .map(([, lat, lon]) => cellOf({ lat, lon })),
  );
  assert.equal(redrawn, true);
  const lift = groundFloor.GROUND_FLOOR_LIFT_M;
  harness.flightState._trailFixes.slice(0, 5).forEach((fix, i) => {
    const floorM = (i < 3 ? FIELD_M : DEM_UNDER_DECK_M) + lift;
    assert.ok(Math.abs(heightOf(fix) - floorM) < 0.01, `${i}`);
  });
  assert.equal(poll(harness, groundFloor, { meshM: FIELD_M }).redrawn, false);
});

test('a cell a contact is in is left to the contact', async () => {
  const { groundFloor } = floorFixture({ floorM: DEM_UNDER_DECK_M });
  const harness = historyHarness(DEPARTURE_ROWS.slice(0, 1), groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  const contact = { lat: BASE.lat + 0.0002, lon: BASE.lon - 0.0002 };
  assert.equal(cellOf(contact), cellOf(BASE));
  const { batch } = poll(harness, groundFloor, { contacts: [contact] });
  assert.deepEqual(batch.mesh, [contact]);
});

/** A real mesh sampler over a renderer whose surface reads `heightAt`. */
function meshFixture(groundFloor, heightAt) {
  const sampler = createMeshFloorSampler({ groundFloor });
  const asked = [];
  const viewer = { isDestroyed: () => false };
  bindRenderer(viewer, {
    capabilities: { has: (name) => name === 'sampleHeight' },
    camera: { pose: () => ({ ...VIEWER, height: 900 }) },
    globe: { isGlobeVisible: () => false, isSettled: () => true },
    query: {
      sampleHeightNow(point) {
        asked.push({ lat: point.lat, lon: point.lon });
        return heightAt(point);
      },
    },
  });
  const meshPoll = (harness) => {
    const batch = harness.tracking._floorBatch([], VIEWER.lat, VIEWER.lon);
    groundFloor.warmGroundFloor(batch.warm);
    sampler.sampleMeshFloorCells(viewer, batch.mesh, {
      sets: ['military'],
      viewerLat: VIEWER.lat,
      viewerLon: VIEWER.lon,
      onMissed: batch.onMissed,
      onRefused: batch.onRefused,
    });
    return { batch, redrawn: harness.tracking._refloorTrail() };
  };
  return { asked, meshPoll };
}

test('a cell whose probes the mesh gate keeps refusing is given up after a few tries', async () => {
  const { groundFloor } = floorFixture({ floorM: DEM_UNDER_DECK_M });
  // A deck far above the bare earth: the gate refuses every reading.
  const { asked, meshPoll } = meshFixture(groundFloor, () => 3_000);
  const harness = historyHarness(DEPARTURE_ROWS.slice(0, 1), groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  for (let i = 0; i < 12 * TRAIL_FLOOR_RETRY_POLLS; i++) meshPoll(harness);
  assert.equal(asked.length, TRAIL_FLOOR_MAX_REFUSALS);
});

test('a long run with no altitude next to a ground point is drawn on the ground only within two minutes of it', async () => {
  // A ground point, then 30 points every 20 s with no altitude, then a pair
  // in the air: only the six within two minutes join the ground.
  const rows = [[0, BASE.lat, BASE.lon, 'ground']];
  for (let step = 1; step <= 30; step++)
    rows.push([step * 20, BASE.lat, BASE.lon + step * 0.004, null]);
  rows.push([34 * 20, BASE.lat, BASE.lon + 34 * 0.004, 16_000]);
  rows.push([37 * 20, BASE.lat, BASE.lon + 37 * 0.004, 16_000]);
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = historyHarness(rows, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  const segments = harness.trail.last();
  assert.deepEqual(
    segments.map((segment) => segment.length),
    [7, 2],
  );
  const floorM = FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M;
  for (const position of segments[0])
    assert.ok(
      Math.abs(Cesium.Cartographic.fromCartesian(position).height - floorM) <
        0.01,
    );
});

test('a run with no altitude next to a ground point joins it only within 3 km, even inside two minutes', async () => {
  // Every 20 s and 0.015° of longitude (about 1.4 km): the third point is
  // 60 s but 4.1 km from the ground.
  const rows = [[0, BASE.lat, BASE.lon, 'ground']];
  for (let step = 1; step <= 5; step++)
    rows.push([step * 20, BASE.lat, BASE.lon + step * 0.015, null]);
  rows.push([120, BASE.lat, BASE.lon + 6 * 0.015, 16_000]);
  rows.push([140, BASE.lat, BASE.lon + 7 * 0.015, 16_000]);
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = historyHarness(rows, groundFloor);
  harness.tracking._startTrail(ICAO);
  await settle();
  assert.deepEqual(
    harness.trail.last().map((segment) => segment.length),
    [3, 2],
  );
});

test('a live report on the ground with a cold floor is left out, never drawn at 0 m, and placed once its floor lands', async () => {
  const liveFixes = [0, 1, 2].map((i) => ({
    timeMs: T0_MS + i * 20_000,
    lat: BASE.lat,
    lon: BASE.lon + i * 0.002,
    onGround: true,
  }));
  const { state, groundFloor } = floorFixture({
    lookup: async () => {
      throw new Error('502');
    },
  });
  const harness = historyHarness([], groundFloor, {
    liveFixes,
    nowMs: T0_MS + 120_000,
    onGroundNow: true,
  });
  harness.tracking._startTrail(ICAO);
  await settle();
  const fixes = () => harness.flightState._trailFixes;
  assert.equal(fixes().length, 3);
  assert.ok(fixes().every((fix) => fix.position === null));
  assert.deepEqual(harness.trail.last(), []);

  // A report appended while the floor is still cold waits too.
  harness.tracking._appendTrailFix(
    Cesium.Cartesian3.fromDegrees(BASE.lon + 0.006, BASE.lat, 0),
    T0_MS + 60_000,
    { onGround: true },
  );
  assert.equal(fixes()[3].position, null);

  // The poll asks the DEM for the cold cells again; nothing moves yet.
  const { batch, redrawn } = poll(harness, groundFloor);
  assert.deepEqual(
    new Set(batch.warm.map(cellOf)),
    new Set(
      [0, 1, 2, 3].map((i) =>
        cellOf({ lat: BASE.lat, lon: BASE.lon + i * 0.002 }),
      ),
    ),
  );
  assert.equal(redrawn, false);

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

test('a live report on the ground stands on the floor, not at the height the contact is drawn at', async () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  const harness = historyHarness([], groundFloor, {
    nowMs: T0_MS + 120_000,
    onGroundNow: true,
  });
  harness.tracking._startTrail(ICAO);
  // A grounded contact drawn high (a barometric field height with no geoid).
  harness.tracking._appendTrailFix(
    Cesium.Cartesian3.fromDegrees(BASE.lon, BASE.lat, 1_800),
    T0_MS,
    { onGround: true },
  );
  const [fix] = harness.flightState._trailFixes;
  assert.ok(
    Math.abs(heightOf(fix) - (FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M)) <
      0.01,
  );
});

test('mesh readings under a live report on the ground move it onto the deck', async () => {
  const { groundFloor } = floorFixture({ floorM: DEM_UNDER_DECK_M });
  const liveFixes = [0, 1].map((i) => ({
    timeMs: T0_MS + i * 20_000,
    lat: BASE.lat,
    lon: BASE.lon + i * 0.002,
    onGround: true,
  }));
  const harness = historyHarness([], groundFloor, {
    liveFixes,
    nowMs: T0_MS + 120_000,
    onGroundNow: true,
  });
  harness.tracking._startTrail(ICAO);
  await settle();
  const lift = groundFloor.GROUND_FLOOR_LIFT_M;
  const fixes = harness.flightState._trailFixes;
  assert.ok(Math.abs(heightOf(fixes[0]) - (DEM_UNDER_DECK_M + lift)) < 0.01);
  // The contact's own probe reads the deck under its first report.
  assert.ok(
    groundFloor.reportValidatedMeshFloorCell(BASE.lat, BASE.lon, FIELD_M),
  );
  assert.equal(harness.tracking._refloorTrail(), true);
  assert.ok(Math.abs(heightOf(fixes[0]) - (FIELD_M + lift)) < 0.01);
  assert.ok(Math.abs(heightOf(fixes[1]) - (DEM_UNDER_DECK_M + lift)) < 0.01);
  assert.deepEqual(
    harness.trail.last().map((segment) => segment.length),
    [2],
  );
});

test('the head of an aircraft on the ground ends on the floor, and is not drawn while that floor is cold', async () => {
  const liveFixes = [0, 1].map((i) => ({
    timeMs: T0_MS + i * 20_000,
    lat: BASE.lat,
    lon: BASE.lon + i * 0.002,
    onGround: true,
  }));
  // The aircraft is drawn at 0 m, past its last report.
  const head = Cesium.Cartesian3.fromDegrees(BASE.lon + 0.0045, BASE.lat, 0);
  const warm = floorFixture({ floorM: FIELD_M });
  const drawn = historyHarness([], warm.groundFloor, {
    liveFixes,
    nowMs: T0_MS + 60_000,
    head,
    onGroundNow: true,
  });
  drawn.tracking._startTrail(ICAO);
  const positions = drawn.tracking._trailHeadPositions();
  assert.ok(positions.length >= 2);
  const end = positions[positions.length - 1];
  assert.ok(
    Math.abs(
      Cesium.Cartographic.fromCartesian(end).height -
        (FIELD_M + warm.groundFloor.GROUND_FLOOR_LIFT_M),
    ) < 0.01,
  );

  // A cold floor under the head: no head, never one diving to 0 m.
  const cellsWarm = new Set(liveFixes.map(cellOf));
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: (lat, lon) =>
        cellsWarm.has(cellOf({ lat, lon })) ? FIELD_M : null,
      async resolveEllipsoidalGround() {},
    },
  });
  const cold = historyHarness([], groundFloor, {
    liveFixes,
    nowMs: T0_MS + 60_000,
    head,
    onGroundNow: true,
  });
  cold.tracking._startTrail(ICAO);
  assert.deepEqual(cold.tracking._trailHeadPositions(), []);
});

test('drawn on the approach in its trace after a touchdown, the head ends in the air where the aircraft is drawn', async () => {
  const { groundFloor } = floorFixture({ floorM: FIELD_M });
  // The trace: two points on the approach, then the touchdown.
  const rows = [
    [0, BASE.lat, BASE.lon - 0.02, 6_200],
    [20, BASE.lat, BASE.lon - 0.01, 5_870],
    [40, BASE.lat, BASE.lon, 'ground'],
  ];
  // Drawn between the two approach points.
  const drawnM = 1_840;
  const head = Cesium.Cartesian3.fromDegrees(
    BASE.lon - 0.015,
    BASE.lat,
    drawnM,
  );
  const harness = historyHarness(rows, groundFloor, {
    nowMs: T0_MS + 60_000,
    head,
    onGroundNow: true,
  });
  harness.flightState._displayDelay = { currentMs: 0 };
  harness.tracking._startTrail(ICAO);
  await settle();
  assert.equal(harness.flightState._trailFixes.length, 3);
  harness.clock.nowMs = T0_MS + 10_000;
  harness.tracking._trailTick();
  const positions = harness.tracking._trailHeadPositions();
  assert.ok(positions.length >= 2, `${positions.length}`);
  const endM = Cesium.Cartographic.fromCartesian(
    positions[positions.length - 1],
  ).height;
  assert.ok(Math.abs(endM - drawnM) < 1, `endpoint: ${endM}`);
});
