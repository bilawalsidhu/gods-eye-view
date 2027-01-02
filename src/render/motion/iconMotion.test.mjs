import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { WGS84, fromDegrees } from '../../geo/ellipsoid.js';
import { eastNorthUp } from '../../geo/frames.js';
import {
  iconCourse,
  iconPosition,
  motionCourse,
  MotionClock,
  MotionPath,
  motionEndsAt,
  motionPosition,
  motionPositionAt,
} from './iconMotion.js';

const FIX = fromDegrees(-97.04, 32.9, 10_500);
const T0 = Date.UTC(2026, 10, 7, 12);
const near = (a, b, tol, what) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
const nearVec = (a, b, tol, what) =>
  assert.ok(
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tol,
    `${what}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`,
  );

test('the evaluator imports no renderer', () => {
  const source = readFileSync(
    new URL('./iconMotion.js', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /from 'cesium'/);
});

test('hold and no motion stay at the item’s position, geodetic or ECEF', () => {
  const geo = { lon: 4.1, lat: 51.95, height: 2 };
  nearVec(
    iconPosition({ pos: geo }, T0),
    fromDegrees(4.1, 51.95, 2),
    1e-6,
    'none',
  );
  nearVec(
    iconPosition({ pos: FIX, motion: { kind: 'hold' } }, T0 + 9e6),
    FIX,
    0,
    'hold',
  );
  assert.equal(iconCourse({ pos: FIX, course: -30 }, T0), 330, 'its course');
  assert.equal(
    iconCourse(
      { pos: FIX, course: 10, motion: { kind: 'hold', courseDeg: 45 } },
      T0,
    ),
    45,
    'the hold’s course first',
  );
});

test('a lerp runs from `from` to `to`, holds at the ends, and steps when it has no span', () => {
  const to = { x: FIX.x + 1000, y: FIX.y, z: FIX.z };
  const motion = { kind: 'lerp', from: FIX, to, t0: T0, t1: T0 + 10_000 };
  nearVec(motionPosition(motion, FIX, T0 - 5000), FIX, 0, 'before');
  near(motionPosition(motion, FIX, T0 + 2500).x, FIX.x + 250, 1e-6, 'quarter');
  nearVec(motionPosition(motion, FIX, T0 + 60_000), to, 0, 'after');
  const step = { ...motion, t1: T0 - 50 };
  nearVec(motionPosition(step, FIX, T0), FIX, 0, 'no span: still at from');
  nearVec(motionPosition(step, FIX, T0 + 1), to, 0, 'at to 1 ms later');
  const course = { ...motion, course0Deg: 350, courseSlopeDeg: 20 };
  near(motionCourse(course, 0, T0 + 5000), 0, 1e-9, 'course wraps north');
  near(motionCourse(course, 0, T0 + 20_000), 10, 1e-9, 'holds its end course');
});

test('an arc turns in the fix’s tangent plane, climbs, coasts and warms up', () => {
  const arc = {
    kind: 'arc',
    fix: FIX,
    t0: T0,
    speedMps: 200,
    trackDeg: 90,
    turnRateDps: 3,
    climbMps: 10,
    minDtS: -10,
    maxDtS: 20,
  };
  const enu = eastNorthUp(FIX);
  // The contract's closed form.
  const at = (dt) => {
    const track = (arc.trackDeg * Math.PI) / 180;
    const w = (arc.turnRateDps * Math.PI) / 180;
    const e = (arc.speedMps / w) * (Math.cos(track) - Math.cos(track + w * dt));
    const n = (arc.speedMps / w) * (Math.sin(track + w * dt) - Math.sin(track));
    const u = arc.climbMps * dt;
    return {
      x: FIX.x + enu.x.x * e + enu.y.x * n + enu.z.x * u,
      y: FIX.y + enu.x.y * e + enu.y.y * n + enu.z.y * u,
      z: FIX.z + enu.x.z * e + enu.y.z * n + enu.z.z * u,
    };
  };
  nearVec(motionPosition(arc, FIX, T0 + 8000), at(8), 1e-6, 'at 8 s');
  nearVec(
    motionPosition(arc, FIX, T0 + 60_000),
    at(20),
    1e-6,
    'coasts to maxDtS',
  );
  nearVec(
    motionPosition(arc, FIX, T0 - 60_000),
    at(-10),
    1e-6,
    'warms up from minDtS',
  );
  near(motionCourse(arc, 0, T0 + 10_000), 120, 1e-9, 'its track turns');
  const slow = { ...arc, turnRateDps: 0.001, climbMps: 0 };
  // Under 1e-4 rad/s: straight east.
  const straight = motionPosition(slow, FIX, T0 + 10_000);
  nearVec(
    straight,
    {
      x: FIX.x + enu.x.x * 2000,
      y: FIX.y + enu.x.y * 2000,
      z: FIX.z + enu.x.z * 2000,
    },
    1e-6,
    'straight',
  );
  near(motionCourse(slow, 0, T0 + 10_000), 90, 1e-9, 'straight course');
});

test('a glide turns the short way at its rate, then follows; 0 holds', () => {
  const hold = { kind: 'hold', courseDeg: 30 };
  const glide = (rateDps, fromCourseDeg = 330) => ({
    fromCourseDeg,
    t0: T0,
    rateDps,
  });
  near(motionCourse(hold, 0, T0 - 1000, glide(10)), 330, 1e-9, 'before t0');
  near(motionCourse(hold, 0, T0 + 3000, glide(10)), 0, 1e-9, 'through north');
  near(motionCourse(hold, 0, T0 + 10_000, glide(10)), 30, 1e-9, 'there');
  near(motionCourse(hold, 0, T0 + 60_000, glide(0)), 330, 1e-9, 'held');
  near(motionCourse(hold, 0, T0, glide(10, 30)), 30, 1e-9, 'already there');
  // Onto a turning track: catches it and follows.
  const arc = {
    kind: 'arc',
    fix: FIX,
    t0: T0,
    speedMps: 100,
    trackDeg: 0,
    turnRateDps: 2,
    minDtS: 0,
    maxDtS: 600,
  };
  near(motionCourse(arc, 0, T0 + 2000, glide(6, 340)), 352, 1e-9, 'gliding');
  near(motionCourse(arc, 0, T0 + 30_000, glide(6, 340)), 60, 1e-9, 'following');
});

test('motion ends when its segment and glide do', () => {
  assert.equal(motionEndsAt({ motion: { kind: 'hold' } }), -Infinity);
  assert.equal(motionEndsAt({}), -Infinity);
  assert.equal(
    motionEndsAt({ motion: { kind: 'lerp', t0: T0, t1: T0 + 10 } }),
    T0 + 10,
  );
  assert.equal(
    motionEndsAt({ motion: { kind: 'lerp', t0: T0, t1: T0 } }),
    T0 + 1,
  );
  assert.equal(
    motionEndsAt({ motion: { kind: 'arc', t0: T0, maxDtS: 5 } }),
    T0 + 5000,
  );
  assert.equal(
    motionEndsAt({
      motion: { kind: 'hold' },
      courseGlide: { fromCourseDeg: 0, t0: T0, rateDps: 10 },
    }),
    T0 + 18_000,
  );
});

/**
 * The arc as it was evaluated through `eastNorthUp` before positions were
 * written into a caller's vector: the reference the scalar axes must match
 * bit for bit.
 */
function arcThroughFrame(segment, t) {
  const DEG = Math.PI / 180;
  const dt = Math.min(
    segment.maxDtS,
    Math.max(segment.minDtS, (t - segment.t0) / 1000),
  );
  let omega = (segment.turnRateDps || 0) * DEG;
  if (Math.abs(omega) < 1e-4) omega = 0;
  const half = omega * dt * 0.5;
  const sinc =
    Math.abs(half) < 1e-4 ? 1 - (half * half) / 6 : Math.sin(half) / half;
  const reach = (segment.speedMps || 0) * dt * sinc;
  const heading = (segment.trackDeg || 0) * DEG + half;
  const e = reach * Math.sin(heading);
  const n = reach * Math.cos(heading);
  const u = (segment.climbMps || 0) * dt;
  const { x: east, y: north, z: up } = eastNorthUp(segment.fix);
  const fix = segment.fix;
  return {
    x: fix.x + east.x * e + north.x * n + up.x * u,
    y: fix.y + east.y * e + north.y * n + up.y * u,
    z: fix.z + east.z * e + north.z * n + up.z * u,
  };
}

test('a position written into a given vector is that vector, bit for bit the fresh one', () => {
  const geo = { lon: 4.1, lat: 51.95, height: 2 };
  const arcs = [
    { lon: -97.04, lat: 32.9, h: 10_500, track: 90, turn: 3 },
    { lon: 151.2, lat: -33.9, h: 300, track: 271, turn: 0 },
    { lon: 0, lat: 90, h: 9_000, track: 10, turn: -2 },
    { lon: 0, lat: -90, h: 9_000, track: 200, turn: 1 },
  ].map(({ lon, lat, h, track, turn }) => ({
    kind: 'arc',
    fix: fromDegrees(lon, lat, h),
    t0: T0,
    speedMps: 230,
    trackDeg: track,
    turnRateDps: turn,
    climbMps: -4,
    minDtS: -10,
    maxDtS: 20,
  }));
  // Exactly on the axis: eastNorthUp's pole frame, both poles.
  for (const z of [6_365_000, -6_365_000])
    arcs.push({ ...arcs[0], fix: { x: 0, y: 0, z } });
  const lerp = {
    kind: 'lerp',
    from: FIX,
    to: { x: FIX.x + 900, y: FIX.y - 50, z: FIX.z + 3 },
    t0: T0,
    t1: T0 + 10_000,
  };
  const out = { x: NaN, y: NaN, z: NaN };
  for (const t of [T0 - 15_000, T0, T0 + 3_217, T0 + 25_000]) {
    for (const arc of arcs) {
      const written = motionPosition(arc, null, t, out);
      assert.equal(written, out, 'the arc writes into the given vector');
      assert.deepEqual({ ...written }, arcThroughFrame(arc, t), 'arc bits');
      assert.deepEqual(motionPosition(arc, null, t), arcThroughFrame(arc, t));
    }
    const fresh = motionPosition(lerp, null, t);
    assert.equal(motionPosition(lerp, null, t, out), out);
    assert.deepEqual({ ...out }, fresh, 'lerp bits');
  }
  assert.equal(motionPosition({ kind: 'hold' }, geo, T0, out), out);
  assert.deepEqual(
    { ...out },
    fromDegrees(4.1, 51.95, 2),
    'geodetic hold bits',
  );
  assert.equal(iconPosition({ pos: FIX }, T0, out), out);
  assert.deepEqual({ ...out }, { x: FIX.x, y: FIX.y, z: FIX.z }, 'ECEF hold');
  // Without one, each call still answers with a vector of its own.
  const a = iconPosition({ pos: FIX }, T0);
  const b = iconPosition({ pos: FIX }, T0);
  assert.notEqual(a, b);
  assert.notEqual(a, FIX);
});

test('a kept clock reads the same point as its time passed as a number', () => {
  const to = fromDegrees(-97, 32.95, 10_500);
  const segments = [
    { kind: 'lerp', from: FIX, to, t0: T0, t1: T0 + 10_000 },
    {
      kind: 'arc',
      fix: FIX,
      t0: T0,
      speedMps: 200,
      trackDeg: 90,
      turnRateDps: 3,
      climbMps: 10,
      minDtS: -10,
      maxDtS: 20,
    },
    { kind: 'hold', courseDeg: 10 },
    undefined,
  ];
  const clock = new MotionClock();
  const into = { x: 0, y: 0, z: 0 };
  for (const segment of segments)
    for (const dt of [-5_000, 0, 2_500, 7_777, 30_000]) {
      clock.t = T0 + dt;
      const kept = motionPositionAt(segment, FIX, clock, into);
      assert.equal(kept, into, 'written into the one given');
      assert.deepEqual(
        { ...kept },
        motionPosition(segment, FIX, T0 + dt),
        `${segment?.kind} at ${dt}`,
      );
    }
});

test("the drawn point is bit for bit the helpers' (lerpFraction, arcSeconds, arcOmega, sinc)", () => {
  // The helpers as they stood, composed as motionPosition composed them.
  const DEG = Math.PI / 180;
  const lerpFraction = (s, t) =>
    Math.min(1, Math.max(0, (t - s.t0) / Math.max(s.t1 - s.t0, 1)));
  const arcSeconds = (s, t) =>
    Math.min(s.maxDtS, Math.max(s.minDtS, (t - s.t0) / 1000));
  const arcOmega = (s) => {
    const omega = (s.turnRateDps || 0) * DEG;
    return Math.abs(omega) < 1e-4 ? 0 : omega;
  };
  const sinc = (x) => (Math.abs(x) < 1e-4 ? 1 - (x * x) / 6 : Math.sin(x) / x);
  const o = WGS84.oneOverRadiiSquared;
  /** The east, north and up axes at `fix`, as motionPosition works them out. */
  const axes = (fix) => {
    if (Math.abs(fix.x - 0) <= 1e-14 && Math.abs(fix.y - 0) <= 1e-14) {
      const sign = Math.sign(fix.z) || 1;
      return [0, 1, 0, -sign, 0, 0, 0, 0, sign];
    }
    const gx = fix.x * o.x;
    const gy = fix.y * o.y;
    const gz = fix.z * o.z;
    const gm = Math.sqrt(gx * gx + gy * gy + gz * gz);
    const ux = gx / gm;
    const uy = gy / gm;
    const uz = gz / gm;
    const ax = -fix.y;
    const ay = fix.x;
    const am = Math.sqrt(ax * ax + ay * ay + 0 * 0);
    const ex = ax / am;
    const ey = ay / am;
    const ez = 0 / am;
    return [
      ex,
      ey,
      ez,
      uy * ez - uz * ey,
      uz * ex - ux * ez,
      ux * ey - uy * ex,
      ux,
      uy,
      uz,
    ];
  };
  const clock = new MotionClock();
  const into = { x: 0, y: 0, z: 0 };
  const same = (want, what) => {
    for (const k of ['x', 'y', 'z'])
      assert.ok(
        Object.is(into[k], want[k]),
        `${what} ${k}: ${into[k]} vs ${want[k]}`,
      );
  };
  const to = fromDegrees(-96.9, 33.1, 9_000);
  for (const t1 of [T0 - 500, T0, T0 + 1, T0 + 9_000, undefined])
    for (const dt of [-1_000, -0, 0, 0.5, 4_321.25, 9_000, 20_000, NaN]) {
      const lerp = { kind: 'lerp', from: FIX, to, t0: T0, t1 };
      clock.t = T0 + dt;
      motionPositionAt(lerp, FIX, clock, into);
      const f = lerpFraction(lerp, T0 + dt);
      same(
        {
          x: FIX.x + (to.x - FIX.x) * f,
          y: FIX.y + (to.y - FIX.y) * f,
          z: FIX.z + (to.z - FIX.z) * f,
        },
        `lerp ${t1 - T0} ${dt}`,
      );
    }
  // Turn rates either side of the straight threshold (1e-4 rad/s), and
  // none; times where half the turn is under sinc's 1e-4 too.
  const edge = 1e-4 / DEG;
  const rates = [undefined, 0, -0, 1e-6, edge * 0.999, edge * 1.001, -3, 3, 25];
  const fixes = [
    FIX,
    { x: 0, y: 0, z: 6356752 },
    { x: 1e-14, y: -1e-14, z: -6356752 },
    { x: 1.0000001e-14, y: 0, z: 6356752 },
  ];
  for (const turnRateDps of rates)
    for (const fix of fixes)
      for (const dt of [-12_000, 0, 1, 750, 7_500.5, 25_000])
        for (const fields of [
          {
            speedMps: 230,
            trackDeg: 47,
            climbMps: -4,
            minDtS: -10,
            maxDtS: 20,
          },
          { minDtS: 5, maxDtS: 2 },
        ]) {
          const arc = { kind: 'arc', fix, t0: T0, turnRateDps, ...fields };
          clock.t = T0 + dt;
          motionPositionAt(arc, FIX, clock, into);
          const s = arcSeconds(arc, T0 + dt);
          const half = arcOmega(arc) * s * 0.5;
          const reach = (arc.speedMps || 0) * s * sinc(half);
          const heading = (arc.trackDeg || 0) * DEG + half;
          const e = reach * Math.sin(heading);
          const n = reach * Math.cos(heading);
          const u = (arc.climbMps || 0) * s;
          const [ex, ey, ez, nx, ny, nz, ux, uy, uz] = axes(fix);
          same(
            {
              x: fix.x + ex * e + nx * n + ux * u,
              y: fix.y + ey * e + ny * n + uy * u,
              z: fix.z + ez * e + nz * n + uz * u,
            },
            `arc ${turnRateDps} ${dt}`,
          );
        }
});

test('a clock holds its time as a number, and a time that is not one reads as NaN', () => {
  assert.equal(new MotionClock().t, 0);
  assert.equal(new MotionClock(undefined).t, 0, 'the default');
  assert.equal(new MotionClock(null).t, 0);
  assert.ok(Number.isNaN(new MotionClock('soon').t));
  assert.equal(new MotionClock('1500').t, 1500);
  const lerp = { kind: 'lerp', from: FIX, to: FIX, t0: T0, t1: T0 + 10 };
  const arc = {
    kind: 'arc',
    fix: FIX,
    t0: T0,
    speedMps: 200,
    minDtS: -10,
    maxDtS: 20,
  };
  for (const segment of [lerp, arc]) {
    const none = motionPosition(segment, FIX, undefined);
    const nan = motionPosition(segment, FIX, Number.NaN);
    for (const k of ['x', 'y', 'z']) assert.ok(Object.is(none[k], nan[k]), k);
  }
});

test('a kept path reads every point bit for bit as motionPositionAt', () => {
  const DEG = Math.PI / 180;
  const edge = 1e-4 / DEG;
  const to = fromDegrees(-96.9, 33.1, 9_000);
  const segments = [];
  for (const t1 of [T0 - 500, T0, T0 + 1, T0 + 9_000, undefined])
    segments.push({ kind: 'lerp', from: FIX, to, t0: T0, t1 });
  for (const turnRateDps of [
    undefined,
    0,
    1e-6,
    edge * 0.999,
    edge * 1.001,
    -3,
    25,
  ])
    for (const fix of [
      FIX,
      { x: 0, y: 0, z: 6356752 },
      { x: 1e-14, y: -1e-14, z: -6356752 },
      { x: 1.0000001e-14, y: 0, z: 6356752 },
    ])
      for (const fields of [
        { speedMps: 230, trackDeg: 47, climbMps: -4, minDtS: -10, maxDtS: 20 },
        { minDtS: 5, maxDtS: 2 },
        {},
      ])
        segments.push({ kind: 'arc', fix, t0: T0, turnRateDps, ...fields });
  segments.push({ kind: 'hold', courseDeg: 3 }, undefined);
  const positions = [
    FIX,
    { lon: -97, lat: 33, height: 120 },
    { lon: 10, lat: -5 },
  ];
  const path = new MotionPath();
  const clock = new MotionClock();
  const got = { x: 0, y: 0, z: 0 };
  const want = { x: 0, y: 0, z: 0 };
  for (const segment of segments)
    for (const pos of positions) {
      path.fill(segment, pos);
      for (const dt of [-12_000, -0, 0, 1, 750, 7_500.5, 25_000, NaN]) {
        clock.t = T0 + dt;
        path.at(clock, got);
        motionPositionAt(segment, pos, clock, want);
        for (const k of ['x', 'y', 'z'])
          assert.ok(
            Object.is(got[k], want[k]),
            `${segment?.kind} ${dt} ${k}: ${got[k]} vs ${want[k]}`,
          );
      }
    }
  // A position that is not numbers comes back as given; an unknown kind
  // throws as the evaluator does.
  path.fill(undefined, { x: '1', y: null, z: undefined });
  assert.deepEqual(
    { ...path.at(clock, got) },
    { x: '1', y: null, z: undefined },
  );
  path.fill({ kind: 'spiral' }, FIX);
  assert.throws(() => path.at(clock, got), /unknown motion segment spiral/);
  // A Symbol kind throws as the evaluator throws.
  const symbol = { kind: Symbol('spiral') };
  path.fill(symbol, FIX);
  assert.throws(() => path.at(clock, got), TypeError);
  assert.throws(() => motionPositionAt(symbol, FIX, clock, want), TypeError);
  // Points that are not numbers read as the evaluator reads them.
  clock.t = T0 + 5_000;
  for (const segment of [
    {
      kind: 'lerp',
      from: { x: '1', y: 2, z: 3 },
      to: { x: 3, y: 2, z: 3 },
      t0: T0,
      t1: T0 + 10_000,
    },
    {
      kind: 'arc',
      fix: { x: '6378137', y: 0, z: 0 },
      t0: T0,
      speedMps: 10,
      minDtS: 0,
      maxDtS: 9,
    },
  ]) {
    path.fill(segment, FIX);
    assert.deepEqual(
      { ...path.at(clock, { x: 0, y: 0, z: 0 }) },
      { ...motionPositionAt(segment, FIX, clock, { x: 0, y: 0, z: 0 }) },
      segment.kind,
    );
  }
  // A lerp missing its end throws on every read, as the evaluator does.
  const broken = { kind: 'lerp', from: FIX, t0: T0, t1: T0 + 10 };
  const fresh = new MotionPath();
  fresh.fill(broken, FIX);
  assert.throws(() => fresh.at(clock, got), TypeError);
  assert.throws(() => fresh.at(clock, got), TypeError);
  assert.throws(() => motionPositionAt(broken, FIX, clock, want), TypeError);
});
