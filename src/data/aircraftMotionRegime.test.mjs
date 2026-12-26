import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  aircraftMotionRegime,
  chordCourseWeight,
  CHORD_COURSE_M,
  CHORD_NOISE_M,
  createMotionRegime,
  historyFix,
  pushReport,
} from './aircraftMotionRegime.js';
import {
  CURVES_KEPT_PER_OWNER,
  curvePieceAt,
  curvesKeptFor,
  fixCurve,
} from './fixCurve.js';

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

test('a contact drawn along its history keeps curves only for the pairs it is drawn on', () => {
  // A 100 m/s left turn on a 2 km circle, a report every 15 s: each pair
  // is drawn along a curve.
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(
    Cesium.Cartesian3.fromDegrees(-122.4, 37.6, 0),
  );
  const R = 2_000;
  const W = 100 / R;
  const circle = (s) =>
    Cesium.Matrix4.multiplyByPoint(
      enu,
      new Cesium.Cartesian3(
        R * Math.sin(W * s),
        R - R * Math.cos(W * s),
        3_000,
      ),
      new Cesium.Cartesian3(),
    );
  const trackAt = (s) => (((90 - (W * s * 180) / Math.PI) % 360) + 360) % 360;
  const LIMIT = 24;
  const history = [];
  const info = { velocity: 100, true_track: 90 };
  const regime = createMotionRegime();
  const drawnOn = (s) => {
    aircraftMotionRegime(history, info, at(s), FIELDS, regime);
    assert.equal(regime.kind, 'between', `${s} s`);
    assert.ok(regime.piece, `${s} s: a curve`);
    // The curve kept is the one the pair gives.
    const curve = fixCurve(
      regime.a.position,
      regime.a.epochMs,
      regime.a.track,
      regime.b.position,
      regime.b.epochMs,
      regime.b.track,
    );
    assert.deepEqual(regime.piece, curvePieceAt(curve, T0 + s * 1000));
    return regime.piece;
  };
  // Reports arrive and the contact is drawn on each new pair as it goes:
  // the history grows to its limit, the curves kept do not.
  for (let k = 0; k < 40; k++) {
    pushReport(
      history,
      historyFix(T0 + k * 15_000, circle(k * 15), 100, trackAt(k * 15)),
      LIMIT,
    );
    if (k === 0) continue;
    for (const s of [k * 15 - 10, k * 15 - 5]) drawnOn(s);
    assert.ok(curvesKeptFor(history) <= CURVES_KEPT_PER_OWNER);
  }
  assert.equal(history.length, LIMIT);
  // Every pair of a full history, and back again.
  const first = Math.round((history[0].epochMs - T0) / 1000);
  for (let s = first + 1; s < 39 * 15; s += 7) drawnOn(s);
  for (let s = 39 * 15 - 1; s > first; s -= 7) drawnOn(s);
  assert.equal(curvesKeptFor(history), CURVES_KEPT_PER_OWNER);
  // A pair drawn again gives the same curve while it is kept.
  const piece = drawnOn(first + 3);
  assert.equal(drawnOn(first + 4), piece);
  drawnOn(first + 20);
  assert.equal(drawnOn(first + 2), piece);
});
