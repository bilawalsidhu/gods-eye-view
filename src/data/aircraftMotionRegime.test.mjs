import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  aircraftMotionRegime,
  chordCourseWeight,
  CHORD_COURSE_M,
  CHORD_NOISE_M,
  createMotionRegime,
} from './aircraftMotionRegime.js';

const T0 = Date.UTC(2026, 11, 1, 23, 25);
const FIELDS = { speed: 'velocity', track: 'true_track' };
const fix = (s, lat, lon, track) => ({
  time: Cesium.JulianDate.fromDate(new Date(T0 + s * 1000)),
  epochMs: T0 + s * 1000,
  position: Cesium.Cartesian3.fromDegrees(lon, lat, 800),
  velocity: 25,
  track,
});
const at = (s) => Cesium.JulianDate.fromDate(new Date(T0 + s * 1000));

test('an aircraft drawn straight between two reports faces along the line, helicopters too', () => {
  // A helicopter a loop apart between two reports a minute apart: 480 m due
  // south, reported heading 58° then 287°. Too slow for a curve.
  const history = [
    fix(0, 36.18, -115.12, 58),
    fix(59, 36.18 - 480 / 111_320, -115.12, 287),
  ];
  const regime = aircraftMotionRegime(
    history,
    { klass: 'helicopter', velocity: 25, true_track: 0 },
    at(30),
    FIELDS,
    createMotionRegime(),
  );
  assert.equal(regime.kind, 'between');
  assert.equal(regime.piece, null);
  assert.equal(regime.blend, 1);
  assert.ok(Math.abs(regime.chordCourse - 180) < 0.5, `${regime.chordCourse}`);
});

test("within a hover's GPS noise the reported track gives the course", () => {
  assert.equal(chordCourseWeight(0), 0);
  assert.equal(chordCourseWeight(CHORD_NOISE_M), 0);
  assert.equal(chordCourseWeight((CHORD_NOISE_M + CHORD_COURSE_M) / 2), 0.5);
  assert.equal(chordCourseWeight(CHORD_COURSE_M), 1);
  assert.equal(chordCourseWeight(5_000), 1);
  // Two reports 5 m apart: the helicopter is hovering, it faces its track.
  const history = [
    fix(0, 36.18, -115.12, 58),
    fix(10, 36.18 - 5 / 111_320, -115.12, 60),
  ];
  const regime = aircraftMotionRegime(
    history,
    { klass: 'helicopter', velocity: 0, true_track: 60 },
    at(5),
    FIELDS,
    createMotionRegime(),
  );
  assert.equal(regime.blend, 0);
});
