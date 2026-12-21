/**
 * An aircraft's screen bound (`AirBound`) holds wherever its source places
 * it: for seeded cameras, motions (points, lerps, arcs, overrides), sizes
 * (none, fixed, icons with true sizes, curves and recession) and clocks,
 * the rectangle detection measures for it (`_rowBaseHalfExtents` of its
 * place and bracket, at least 6.5 px) is inside its bound.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { AirBound, AIR_HALF_FALLBACK_MAX } from './detectionAirBound.js';
import {
  DetectionRowReader,
  DetectionSource,
  FLAG_TURN_AS_MODEL,
  FLAG_TURN_AT_TRUE_SIZE,
  FLAG_TURN_BY_HEADING,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
} from './detectionSource.js';

const WIDTH = 1600;
const HEIGHT = 900;

/** A seeded generator in 0..1 (mulberry32). */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A camera at `heightM` over (lon, lat), looking at a point near below. */
function camera(random) {
  const lon = -180 + 360 * random();
  const lat = -70 + 140 * random();
  const heightM = 10 ** (4 + 3.4 * random());
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, heightM);
  const spread = Math.min(20, heightM / 200_000);
  const target = Cesium.Cartesian3.fromDegrees(
    lon + (random() - 0.5) * spread,
    lat + (random() - 0.5) * spread,
    0,
  );
  const direction = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.subtract(target, position, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const north = Cesium.Cartesian3.UNIT_Z;
  const right = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(direction, north, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3());
  const fovy = 0.4 + 0.8 * random();
  const projection = Cesium.Matrix4.computePerspectiveFieldOfView(
    fovy,
    WIDTH / HEIGHT,
    1,
    1e9,
    new Cesium.Matrix4(),
  );
  const view = Cesium.Matrix4.computeView(
    position,
    direction,
    up,
    right,
    new Cesium.Matrix4(),
  );
  const vp = Cesium.Matrix4.multiply(projection, view, new Cesium.Matrix4());
  return {
    pose: { position, direction, up, right, fovy },
    vp: Float64Array.from(Cesium.Matrix4.toArray(vp)),
    lon,
    lat,
    heightM,
  };
}

/** A point within `km` of (lon, lat), `h` up. */
function near(random, cam, km, h) {
  const d = km / 111;
  return Cesium.Cartesian3.fromDegrees(
    cam.lon + (random() - 0.5) * 2 * d,
    cam.lat + (random() - 0.5) * 2 * d,
    h,
  );
}

/** A point `m` ahead of the camera, a little off its axis. */
function ahead(random, cam, m) {
  const p = cam.pose;
  const off = 0.3 * m;
  return {
    x:
      p.position.x +
      p.direction.x * m +
      (random() - 0.5) * off * p.right.x +
      (random() - 0.5) * off * p.up.x,
    y:
      p.position.y +
      p.direction.y * m +
      (random() - 0.5) * off * p.right.y +
      (random() - 0.5) * off * p.up.y,
    z:
      p.position.z +
      p.direction.z * m +
      (random() - 0.5) * off * p.right.z +
      (random() - 0.5) * off * p.up.z,
  };
}

/**
 * One aircraft of a source of its own, on a seeded motion and size: around
 * the camera's ground, or (a third) just ahead of the camera.
 */
function aircraft(random, cam) {
  const source = new DetectionSource();
  if (random() < 0.5)
    source.setRecede(
      {
        active: random() < 0.7,
        limbM: 1e6 + 1e7 * random(),
        strength: random(),
        shrink: 0.5 + random(),
      },
      { startLimbRatio: 0.5 * random(), scaleFloor: 0.2 + 1.5 * random() },
    );
  source.setBracket({
    num: 0.3 + random(),
    den: 1 + random(),
    pad: Math.floor(4 * random()),
    halfMin: random() < 0.5 ? 4 + 6 * random() : undefined,
    halfMax: random() < 0.5 ? 20 + 60 * random() : undefined,
    orientMinPx: random() < 0.5 ? 5 + 30 * random() : undefined,
  });
  const t0 = 1_767_225_600_000;
  source.beginFrame(t0);
  const slot = source.slotFor('a');
  const km = Math.min(3000, cam.heightM / 1000);
  const h = 10_000 * random();
  const close = random() < 0.35;
  const aheadM = 500 + 60_000 * random();
  const place = () =>
    close ? ahead(random, cam, aheadM) : near(random, cam, km, h);
  const kind = random();
  let override = false;
  if (kind < 0.15) source.setPoint(slot, place());
  else if (kind < 0.5) {
    const ms = random() < 0.2 ? 0 : 60_000 * random();
    source.setMotion(slot, {
      kind: 'lerp',
      from: place(),
      to: place(),
      t0: t0 + (random() - 0.5) * 20_000,
      t1: t0 + ms,
    });
  } else if (kind < 0.85)
    source.setMotion(slot, {
      kind: 'arc',
      fix: place(),
      t0: t0 + (random() - 0.5) * 20_000,
      minDtS: -10 * random(),
      maxDtS: 120 * random(),
      speedMps: (random() - 0.2) * 900,
      trackDeg: 360 * random(),
      turnRateDps: (random() - 0.5) * 12,
      climbMps: (random() - 0.5) * 60,
    });
  else override = true;
  const size = random();
  if (size < 0.15) source.setNoSize(slot);
  else if (size < 0.3)
    source.setFixedSize(slot, 2 + 60 * random(), 2 + 60 * random());
  else {
    source.setIconSize(
      slot,
      5 + 40 * random(),
      random() < 0.4 ? 0 : 10 + 70 * random(),
      random() < 0.3
        ? null
        : {
            near: 1e4 + 1e5 * random(),
            nearValue: 0.3 + 2 * random(),
            far: 1e6 + 2e7 * random(),
            farValue: 0.3 + 2 * random(),
          },
      random() < 0.4
        ? null
        : {
            beam: 5 + 70 * random(),
            length: 5 + 80 * random(),
            height: 20 * random(),
            quadM: 10 + 90 * random(),
          },
    );
    const turn = random();
    source.setFlags(
      slot,
      (turn < 0.25 ? FLAG_TURN_AS_MODEL : 0) |
        (turn > 0.25 && turn < 0.5 ? FLAG_TURN_AT_TRUE_SIZE : 0) |
        (random() < 0.5 ? FLAG_TURN_BY_HEADING : 0),
    );
    source.setCourse(slot, 360 * random());
  }
  source.beginFrame(t0 + (random() - 0.1) * 150_000);
  if (override)
    source.setOverride(
      slot,
      place(),
      random() < 0.3 ? 0 : 40 * random(),
      random() < 0.3 ? 0 : 40 * random(),
    );
  return { source, slot };
}

test('an aircraft is drawn inside its bound wherever its source places it', () => {
  const random = seeded(20261219);
  const reader = new DetectionRowReader();
  const bound = new AirBound();
  const xyz = new Float64Array(3);
  let bounded = 0;
  let drawn = 0;
  const trials = 20_000;
  for (let n = 0; n < trials; n++) {
    const cam = camera(random);
    const { source, slot } = aircraft(random, cam);
    reader.view(cam.pose, cam.pose.position, HEIGHT);
    bound.view(cam.vp, WIDTH, HEIGHT, reader.sizer);
    if (!bound.bound(source, slot)) continue;
    bounded++;
    reader.position(source, slot, xyz);
    const vp = cam.vp;
    const w = vp[3] * xyz[0] + vp[7] * xyz[1] + vp[11] * xyz[2] + vp[15];
    if (!(w > 0)) continue;
    const x =
      ((vp[0] * xyz[0] + vp[4] * xyz[1] + vp[8] * xyz[2] + vp[12]) / w) * 0.5 +
      0.5;
    const y =
      0.5 -
      ((vp[1] * xyz[0] + vp[5] * xyz[1] + vp[9] * xyz[2] + vp[13]) / w) * 0.5;
    reader.bracket(source, slot, xyz);
    const bw = reader.out[OUT_HALF_WIDTH];
    const bh = reader.out[OUT_HALF_HEIGHT];
    // A bracket of its own, else the fallback's (at most 36).
    const own = bw > 0 && bh > 0;
    const hw = Math.max(6.5, own ? bw : AIR_HALF_FALLBACK_MAX);
    const hh = Math.max(6.5, own ? bh : AIR_HALF_FALLBACK_MAX);
    const dx = Math.abs(x * WIDTH - bound.x) + hw;
    const dy = Math.abs(y * HEIGHT - bound.y) + hh;
    assert.ok(
      dx <= bound.rx + 1e-6 && dy <= bound.ry + 1e-6,
      `trial ${n}: drawn ${dx.toFixed(3)}, ${dy.toFixed(3)} px out, bound ${bound.rx.toFixed(3)}, ${bound.ry.toFixed(3)}`,
    );
    drawn++;
  }
  // Most are bounded, and most of those drawn ahead of the camera.
  assert.ok(bounded > trials * 0.6, `${bounded} of ${trials} bounded`);
  assert.ok(drawn > trials * 0.5, `${drawn} of ${trials} drawn`);
});

test('an aircraft a card places, of another motion or with no finite place is not bounded', () => {
  const random = seeded(7);
  const cam = camera(random);
  const reader = new DetectionRowReader();
  reader.view(cam.pose, cam.pose.position, HEIGHT);
  const bound = new AirBound();
  bound.view(cam.vp, WIDTH, HEIGHT, reader.sizer);
  const source = new DetectionSource();
  source.setBracket({ num: 1, den: 1, pad: 0 });
  source.beginFrame(1);
  const card = source.slotFor('card');
  source.setPoint(card, near(random, cam, 10, 1000));
  source.setCard(card, 'cards', 'entry');
  assert.equal(bound.bound(source, card), false);
  const lost = source.slotFor('lost');
  source.setPoint(lost, { x: Number.NaN, y: 0, z: 0 });
  assert.equal(bound.bound(source, lost), false);
  const behind = source.slotFor('behind');
  const back = Cesium.Cartesian3.add(
    cam.pose.position,
    Cesium.Cartesian3.multiplyByScalar(
      cam.pose.direction,
      -1000,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  source.setPoint(behind, back);
  assert.equal(bound.bound(source, behind), false);
  const ahead = source.slotFor('ahead');
  source.setPoint(ahead, near(random, cam, 10, 1000));
  assert.equal(bound.bound(source, ahead), true);
});

test('an icon drawn where its symbol and true size meet is bounded with the smoothing between them', () => {
  const random = seeded(3);
  const cam = camera(random);
  const reader = new DetectionRowReader();
  reader.view(cam.pose, cam.pose.position, HEIGHT);
  const bound = new AirBound();
  bound.view(cam.vp, WIDTH, HEIGHT, reader.sizer);
  const source = new DetectionSource();
  source.setBracket({ num: 1, den: 1, pad: 0 });
  source.beginFrame(1);
  const slot = source.slotFor('meet');
  const at = Cesium.Cartesian3.add(
    cam.pose.position,
    Cesium.Cartesian3.multiplyByScalar(
      cam.pose.direction,
      50_000,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  source.setPoint(slot, at);
  // Its true size drawn at its symbol's 60 px there: the most smoothing
  // (2 px), past the fallback's most.
  const metersPerPixel = (2 * 50_000 * Math.tan(cam.pose.fovy / 2)) / HEIGHT;
  source.setIconSize(slot, 60, 60 * metersPerPixel);
  assert.equal(bound.bound(source, slot), true);
  reader.bracket(source, slot, [at.x, at.y, at.z]);
  assert.equal(reader.out[OUT_HALF_WIDTH], 62);
  assert.ok(bound.rx >= 62, `bound ${bound.rx}`);
});

test('an icon turned past its halves is bounded by its turned bracket', () => {
  // An 80 px icon turned by a 60 m beam, length and quad above 20 px, kept
  // within a 32 px half: turned, its bracket is 42 px, past the fallback.
  const random = seeded(11);
  const cam = camera(random);
  const reader = new DetectionRowReader();
  reader.view(cam.pose, cam.pose.position, HEIGHT);
  const bound = new AirBound();
  bound.view(cam.vp, WIDTH, HEIGHT, reader.sizer);
  const source = new DetectionSource();
  source.setBracket({ num: 1, den: 1, pad: 0, orientMinPx: 20, halfMax: 32 });
  source.beginFrame(1);
  const slot = source.slotFor('turned');
  const at = Cesium.Cartesian3.add(
    cam.pose.position,
    Cesium.Cartesian3.multiplyByScalar(
      cam.pose.direction,
      20_000,
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );
  source.setPoint(slot, at);
  source.setIconSize(slot, 80, 0, null, {
    beam: 60,
    length: 60,
    height: 0,
    quadM: 60,
  });
  reader.bracket(source, slot, [at.x, at.y, at.z]);
  const turned = Math.max(
    reader.out[OUT_HALF_WIDTH],
    reader.out[OUT_HALF_HEIGHT],
  );
  assert.ok(turned > AIR_HALF_FALLBACK_MAX, `turned ${turned}`);
  assert.equal(bound.bound(source, slot), true);
  assert.ok(
    bound.rx >= reader.out[OUT_HALF_WIDTH] &&
      bound.ry >= reader.out[OUT_HALF_HEIGHT],
    `bound ${bound.rx}, ${bound.ry}; turned ${reader.out[OUT_HALF_WIDTH]}, ${reader.out[OUT_HALF_HEIGHT]}`,
  );
});

test('an icon turned upright, seen from its side, is bounded by its height', () => {
  // The camera looking along the ground at it: its height is its bracket's.
  const position = Cesium.Cartesian3.fromDegrees(10, 45, 2000);
  const target = Cesium.Cartesian3.fromDegrees(10.005, 45, 2000);
  const direction = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.subtract(target, position, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const upGround = Cesium.Cartesian3.normalize(
    position,
    new Cesium.Cartesian3(),
  );
  const right = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(direction, upGround, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3());
  const fovy = 0.8;
  const vp = Cesium.Matrix4.multiply(
    Cesium.Matrix4.computePerspectiveFieldOfView(
      fovy,
      WIDTH / HEIGHT,
      1,
      1e9,
      new Cesium.Matrix4(),
    ),
    Cesium.Matrix4.computeView(
      position,
      direction,
      up,
      right,
      new Cesium.Matrix4(),
    ),
    new Cesium.Matrix4(),
  );
  const pose = { position, direction, up, right, fovy };
  const reader = new DetectionRowReader();
  reader.view(pose, position, HEIGHT);
  const bound = new AirBound();
  bound.view(
    Float64Array.from(Cesium.Matrix4.toArray(vp)),
    WIDTH,
    HEIGHT,
    reader.sizer,
  );
  for (const flags of [0, FLAG_TURN_AS_MODEL]) {
    const source = new DetectionSource();
    source.setBracket({ num: 1, den: 1, pad: 0, orientMinPx: 1, halfMax: 10 });
    source.beginFrame(1);
    const slot = source.slotFor('upright');
    source.setPoint(slot, target);
    source.setIconSize(slot, 20, 0, null, {
      beam: 0,
      length: 0,
      height: 80,
      quadM: flags === 0 ? 4 : 4000,
    });
    source.setFlags(slot, flags);
    reader.bracket(source, slot, [target.x, target.y, target.z]);
    const tall = reader.out[OUT_HALF_HEIGHT];
    assert.ok(tall > AIR_HALF_FALLBACK_MAX, `flags ${flags}: ${tall}`);
    assert.equal(bound.bound(source, slot), true);
    assert.ok(bound.ry >= tall, `flags ${flags}: bound ${bound.ry}, ${tall}`);
  }
});
