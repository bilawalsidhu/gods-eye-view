import test from 'node:test';
import assert from 'node:assert/strict';

import { COAST_FLOOR_LIFT_M } from '../../data/motionModel.js';
import { toCartographicRadians } from '../../geo/ellipsoid.js';
import { placeAircraftAt, placeLiveAircraft } from './placed.js';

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
