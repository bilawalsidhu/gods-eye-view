import test from 'node:test';
import assert from 'node:assert/strict';

import { COAST_FLOOR_LIFT_M } from '../../data/motionModel.js';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';
import {
  askTrackedGround,
  forgetPlacedAircraft,
  placeAircraftAt,
  placeLiveAircraft,
  selectedGroundPoints,
} from './placed.js';
import { GROUND_FLOOR_WARM_MAX_ALT_M } from './recordPolicy.js';

const placing = (altitudeM) => ({
  place: () => ({
    lat: 38.2,
    lon: -122.28,
    altitudeM,
    courseDeg: 90,
    speedMps: 38,
    extrapolating: false,
  }),
});

/** The height `placeAircraftAt` draws at, over `groundM` when it is a number. */
function drawnHeight(altitudeM, info, groundM) {
  const out = { x: 0, y: 0, z: 0 };
  const asked = [];
  placeAircraftAt(
    placing(altitudeM),
    'abc123',
    0,
    info,
    [],
    out,
    groundM === undefined
      ? undefined
      : (lat, lon) => {
          asked.push([lat, lon]);
          return groundM;
        },
  );
  return { heightM: toCartographicRadians(out).height, asked };
}

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

test('an aircraft in the air placed under the known ground is drawn just over it', () => {
  // A touch-and-go reported at -150 ft barometric over a field 27 m under
  // the ellipsoid: placed 42 m under the runway.
  const { heightM, asked } = drawnHeight(-68.6, { onGround: false }, -26.9);
  near(heightM, -26.9 + COAST_FLOOR_LIFT_M);
  // The ground is read under the placed point, not under the record's fix.
  assert.deepEqual(asked, [[38.2, -122.28]]);
});

test('a placed height over the ground is drawn as placed', () => {
  near(drawnHeight(41.6, { onGround: false }, -26.9).heightM, 41.6);
  near(
    drawnHeight(-26.9 + COAST_FLOOR_LIFT_M, {}, -26.9).heightM,
    -26.9 + COAST_FLOOR_LIFT_M,
  );
});

test('a placed aircraft keeps its height where the ground is not known or not asked', () => {
  near(drawnHeight(-68.6, { onGround: false }, null).heightM, -68.6);
  near(drawnHeight(-68.6, { onGround: false }, NaN).heightM, -68.6);
  near(drawnHeight(-68.6, { onGround: false }, undefined).heightM, -68.6);
});

test('an aircraft on the ground is raised too, for a layer with no surface pass of its own', () => {
  near(
    drawnHeight(-68.6, { onGround: true }, -26.9).heightM,
    -26.9 + COAST_FLOOR_LIFT_M,
  );
});

test('where the ground under the placed point is not known, the ground under its report is used', () => {
  const out = { x: 0, y: 0, z: 0 };
  const asked = [];
  placeAircraftAt(
    placing(-68.6),
    'abc123',
    0,
    { rawLat: 38.21, rawLon: -122.29 },
    [],
    out,
    (lat, lon) => {
      asked.push([lat, lon]);
      return lat === 38.21 ? -26.9 : null;
    },
  );
  near(toCartographicRadians(out).height, -26.9 + COAST_FLOOR_LIFT_M);
  assert.deepEqual(asked, [
    [38.2, -122.28],
    [38.21, -122.29],
  ]);
});

test('a placement without a height is floored from the height it falls back to', () => {
  near(
    drawnHeight(undefined, { renderAltitudeM: -40 }, -26.9).heightM,
    -26.9 + COAST_FLOOR_LIFT_M,
  );
});

test('an aircraft at cruise is placed without reading the ground', () => {
  const { heightM, asked } = drawnHeight(11000, { onGround: false }, 300);
  near(heightM, 11000);
  assert.deepEqual(asked, []);
});

test('a live placement raises the aircraft over the ground it is given', () => {
  const flightState = { now: () => 0 };
  const out = { x: 0, y: 0, z: 0 };
  assert.equal(
    placeLiveAircraft(
      flightState,
      placing(-68.6),
      'abc123',
      { onGround: false },
      [],
      out,
      () => -26.9,
    ),
    true,
  );
  near(toCartographicRadians(out).height, -26.9 + COAST_FLOOR_LIFT_M);
  assert.equal(flightState._drSpeedMps, 38);
});

test('a placed aircraft over cells not read yet is kept over the ground last known under it', () => {
  const placement = { ...placing(-20), forget() {} };
  let groundM = 5;
  const height = (info) => {
    const out = { x: 0, y: 0, z: 0 };
    placeAircraftAt(placement, 'abc123', 0, info, [], out, () => groundM);
    return toCartographicRadians(out).height;
  };
  const info = { rawLat: 38.2, rawLon: -122.28 };
  assert.ok(Math.abs(height(info) - (5 + COAST_FLOOR_LIFT_M)) < 0.01);
  // A new report (a new record) in a cell not read yet, and the placed
  // point in another: still over the ground it was last known over.
  groundM = null;
  assert.ok(
    Math.abs(
      height({ rawLat: 38.21, rawLon: -122.27 }) - (5 + COAST_FLOOR_LIFT_M),
    ) < 0.01,
  );
  // Not from far away, nor from long ago.
  const far = { x: 0, y: 0, z: 0 };
  placeAircraftAt(
    { ...placement, place: () => ({ ...placing(-20).place(), lat: 38.3 }) },
    'abc123',
    0,
    info,
    [],
    far,
    () => null,
  );
  assert.ok(Math.abs(toCartographicRadians(far).height + 20) < 0.01);
  const late = { x: 0, y: 0, z: 0 };
  placeAircraftAt(placement, 'abc123', 120_000, info, [], late, () => null);
  assert.ok(Math.abs(toCartographicRadians(late).height + 20) < 0.01);
  // Another aircraft knows nothing of it.
  const other = { x: 0, y: 0, z: 0 };
  placeAircraftAt(placement, 'def456', 0, info, [], other, () => null);
  assert.ok(Math.abs(toCartographicRadians(other).height + 20) < 0.01);
  // Nor does this one once it has left the layer.
  forgetPlacedAircraft(placement, ['abc123']);
  assert.ok(Math.abs(height(info) + 20) < 0.01);
});

test('a low contact selected has the ground asked under its report and where it is drawn', () => {
  const points = selectedGroundPoints(
    { rawLat: 38.2, rawLon: -122.28, renderAltitudeM: -20, onGround: false },
    fromDegrees(-122.27, 38.21, -20),
  );
  assert.equal(points.length, 2);
  assert.deepEqual(points[0], { lat: 38.2, lon: -122.28 });
  assert.ok(
    Math.abs(points[1].lat - 38.21) < 1e-6 &&
      Math.abs(points[1].lon + 122.27) < 1e-6,
  );
});

test('a contact on the ground is asked for whatever its height reads', () => {
  const points = selectedGroundPoints(
    { rawLat: 1, rawLon: 2, renderAltitudeM: NaN, onGround: true },
    null,
  );
  assert.deepEqual(points, [{ lat: 1, lon: 2 }]);
});

test('a contact high in the air, or with no record, is asked for nothing', () => {
  assert.deepEqual(
    selectedGroundPoints(
      {
        rawLat: 1,
        rawLon: 2,
        renderAltitudeM: GROUND_FLOOR_WARM_MAX_ALT_M,
        onGround: false,
      },
      fromDegrees(2, 1, GROUND_FLOOR_WARM_MAX_ALT_M),
    ),
    [],
  );
  assert.deepEqual(selectedGroundPoints(null, fromDegrees(2, 1, 0)), []);
  // A record without a position still asks where it is drawn.
  assert.equal(
    selectedGroundPoints({ renderAltitudeM: 100 }, fromDegrees(2, 1, 100))
      .length,
    1,
  );
});

test("the tracked aircraft's ground is asked for one request at a time", async () => {
  const asked = [];
  let answer;
  const groundFloor = {
    resolveGroundFloorCells(points) {
      asked.push(points);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  };
  const state = {};
  const low = { rawLat: 38.2, rawLon: -122.28, renderAltitudeM: 30 };
  const eye = { lat: 38.2, lon: -122.3, heightKm: 2 };
  askTrackedGround(state, groundFloor, low, eye);
  // A poll while that one is out asks nothing.
  askTrackedGround(state, groundFloor, { ...low, rawLat: 38.21 }, eye);
  assert.deepEqual(asked, [[{ lat: 38.2, lon: -122.28 }]]);
  answer();
  await new Promise((resolve) => setTimeout(resolve, 0));
  askTrackedGround(state, groundFloor, { ...low, rawLat: 38.22 }, eye);
  assert.equal(asked.length, 2);
  // One at cruise asks nothing, nor does a floor service that cannot.
  askTrackedGround({}, groundFloor, { ...low, renderAltitudeM: 9000 }, eye);
  askTrackedGround({}, {}, low, eye);
  assert.equal(asked.length, 2);
});

test("the tracked aircraft's ground is asked for only near the camera, its height counted", () => {
  const asked = [];
  const groundFloor = {
    resolveGroundFloorCells(points) {
      asked.push(points);
      return Promise.resolve();
    },
  };
  const parked = { rawLat: 38.2, rawLon: -122.28, onGround: true };
  // From a whole-globe view straight above it, and from beside it 200 km
  // away along the ground, nothing.
  askTrackedGround({}, groundFloor, parked, {
    lat: 38.2,
    lon: -122.28,
    heightKm: 18_000,
  });
  askTrackedGround({}, groundFloor, parked, {
    lat: 40,
    lon: -122.28,
    heightKm: 1,
  });
  // Nor with no camera to ask.
  askTrackedGround({}, groundFloor, parked, {
    lat: null,
    lon: null,
    heightKm: 0,
  });
  assert.equal(asked.length, 0);
  askTrackedGround({}, groundFloor, parked, {
    lat: 38.3,
    lon: -122.28,
    heightKm: 20,
  });
  assert.deepEqual(asked, [[{ lat: 38.2, lon: -122.28 }]]);
});
