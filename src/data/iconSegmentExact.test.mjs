/**
 * iconSegment.js writes and reads every segment bit for bit as it did
 * before its numbers stopped going through calls and `Math.min`/`Math.max`
 * (testSupport/iconSegmentReference.mjs): NaN, signed zeros, infinities,
 * subnormals and huge values included, each float compared with
 * `Object.is`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as now from './iconSegment.js';
import * as before from '../testSupport/iconSegmentReference.mjs';
import { Vec3 } from '../geo/vector.js';
import { rng } from '../testSupport/rng.mjs';

const { SEGMENT_STRIDE } = now;
const SPECIAL = [
  NaN,
  0,
  -0,
  Infinity,
  -Infinity,
  5e-324,
  -5e-324,
  1e-310,
  1e-40,
  -1e-40,
  1e300,
  -1e300,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  1,
  -1,
  0.5,
  65536,
  -65536,
  65535.99999,
  -131072.5,
  180,
  -180,
  360,
  -360,
  720.25,
  6_378_137.123,
  -6_356_752.5,
];
const random = rng(2093);
const pick = (list) => list[Math.floor(random() * list.length)];
/** A number of any kind: special, ordinary, or far from ordinary. */
const anyNumber = () => {
  const r = random();
  if (r < 0.3) return pick(SPECIAL);
  if (r < 0.6) return (random() * 2 - 1) * 400;
  if (r < 0.9) return (random() * 2 - 1) * 7e6;
  return (random() * 2 - 1) * 10 ** (random() * 600 - 300);
};
/** A number, or sometimes not given, for fields read with `|| 0` or `??`. */
const maybe = () => {
  const r = random();
  return r < 0.05 ? undefined : r < 0.1 ? null : anyNumber();
};
const point = () => new Vec3(anyNumber(), anyNumber(), anyNumber());

const ROWS = 8;
/** Two buffers holding the same random floats. */
function twins() {
  const a = new Float32Array(ROWS * SEGMENT_STRIDE);
  for (let i = 0; i < a.length; i++) a[i] = anyNumber();
  return [a, a.slice()];
}

function assertSame(a, b, what) {
  for (let i = 0; i < a.length; i++)
    if (!Object.is(a[i], b[i]))
      assert.fail(`${what}: float ${i} is ${a[i]}, was ${b[i]}`);
}

const TAUS = [...SPECIAL, 0.25, 3, 7.5, 12, 30, 61];
/** Every read of every row agrees, at special and ordinary times. */
function assertReadsSame(a, b, what) {
  const p = { x: 0, y: 0, z: 0 };
  const q = { x: 0, y: 0, z: 0 };
  const taus = [...TAUS, anyNumber(), anyNumber()];
  for (let row = 0; row < ROWS; row++)
    for (const tau of taus) {
      now.segmentPosition(a, row, tau, p);
      before.segmentPosition(b, row, tau, q);
      for (const k of ['x', 'y', 'z'])
        assert.ok(Object.is(p[k], q[k]), `${what} position ${k} at ${tau}`);
      assert.ok(
        Object.is(
          now.segmentCourse(a, row, tau),
          before.segmentCourse(b, row, tau),
        ),
        `${what} course at ${tau}`,
      );
      assert.ok(
        Object.is(
          now.segmentTargetCourse(a, row, tau),
          before.segmentTargetCourse(b, row, tau),
        ),
        `${what} target course at ${tau}`,
      );
    }
}

const TRIALS = 4000;

test('a hold is written and read bit for bit as before', () => {
  for (let trial = 0; trial < TRIALS; trial++) {
    const [a, b] = twins();
    for (let row = 0; row < ROWS; row++) {
      const at = point();
      const course = maybe();
      now.writeHoldSegment(a, row, at, course);
      before.writeHoldSegment(b, row, at, course);
    }
    assertSame(a, b, 'hold');
    if (trial % 20 === 0) assertReadsSame(a, b, 'hold');
  }
});

test('a lerp is written and read bit for bit as before', () => {
  for (let trial = 0; trial < TRIALS; trial++) {
    const [a, b] = twins();
    for (let row = 0; row < ROWS; row++) {
      const segment = {
        from: point(),
        to: point(),
        t0: anyNumber(),
        t1: anyNumber(),
        course0Deg: maybe(),
        courseSlopeDeg: maybe(),
      };
      // Spans of every sign, signed zeros and NaN among them.
      if (row === 1) segment.t1 = segment.t0;
      if (row === 2) segment.t1 = -segment.t0;
      if (row === 3) [segment.t0, segment.t1] = [0, -0];
      if (row === 4) [segment.t0, segment.t1] = [-0, 0];
      now.writeLerpSegment(a, row, segment);
      before.writeLerpSegment(b, row, segment);
    }
    assertSame(a, b, 'lerp');
    if (trial % 20 === 0) assertReadsSame(a, b, 'lerp');
  }
});

const arcOf = () => ({
  fix: point(),
  t0: anyNumber(),
  minDt: anyNumber(),
  maxDt: anyNumber(),
  speedMps: maybe(),
  trackDeg: maybe(),
  turnRateDps: maybe(),
  climbMps: maybe(),
});

test('an arc is written and read bit for bit as before', () => {
  for (let trial = 0; trial < TRIALS; trial++) {
    const [a, b] = twins();
    for (let row = 0; row < ROWS; row++) {
      const segment = arcOf();
      now.writeArcSegment(a, row, segment);
      before.writeArcSegment(b, row, segment);
    }
    assertSame(a, b, 'arc');
    if (trial % 20 === 0) assertReadsSame(a, b, 'arc');
  }
});

test("an arc's clamp of every special bound and time reads as before", () => {
  const CLAMP = [NaN, 0, -0, Infinity, -Infinity, 1e-40, -1e-40, 1, -1, 30];
  const [a, b] = twins();
  const segment = arcOf();
  segment.fix = new Vec3(6_378_137, 1000.5, -2000.25);
  const p = { x: 0, y: 0, z: 0 };
  const q = { x: 0, y: 0, z: 0 };
  for (const t0 of CLAMP)
    for (const minDt of CLAMP)
      for (const maxDt of CLAMP) {
        Object.assign(segment, { t0, minDt, maxDt });
        now.writeArcSegment(a, 0, segment);
        before.writeArcSegment(b, 0, segment);
        assertSame(a, b, 'arc');
        for (const tau of CLAMP) {
          now.segmentPosition(a, 0, tau, p);
          before.segmentPosition(b, 0, tau, q);
          for (const k of ['x', 'y', 'z'])
            assert.ok(Object.is(p[k], q[k]), `${t0} ${minDt} ${maxDt} ${tau}`);
          assert.ok(
            Object.is(
              now.segmentTargetCourse(a, 0, tau),
              before.segmentTargetCourse(b, 0, tau),
            ),
            `${t0} ${minDt} ${maxDt} ${tau}`,
          );
        }
      }
});

test('a course glide is written and read bit for bit as before', () => {
  for (let trial = 0; trial < TRIALS; trial++) {
    const [a, b] = twins();
    for (let row = 0; row < ROWS; row++) {
      if (row % 2 === 0) {
        const segment = {
          from: point(),
          to: point(),
          t0: anyNumber(),
          t1: anyNumber(),
          course0Deg: maybe(),
          courseSlopeDeg: maybe(),
        };
        now.writeLerpSegment(a, row, segment);
        before.writeLerpSegment(b, row, segment);
      } else {
        const segment = arcOf();
        now.writeArcSegment(a, row, segment);
        before.writeArcSegment(b, row, segment);
      }
      const from = anyNumber();
      const t0 = anyNumber();
      const rate = anyNumber();
      const offset = maybe();
      now.writeCourseGlide(a, row, from, t0, rate, offset);
      before.writeCourseGlide(b, row, from, t0, rate, offset);
    }
    assertSame(a, b, 'glide');
    if (trial % 20 === 0) assertReadsSame(a, b, 'glide');
  }
});
