/**
 * Tests a pass makes from the eye on every frame make nothing: a kept
 * horizon test made again from a moving eye (`horizonInto`) and a new one
 * each frame (`horizonFrom`) make nothing per point they test, called on
 * the horizon or read off it; the camera pose key of a camera that has not
 * moved (`poseSignature`) makes nothing. Each scenario
 * is sampled in a predictable V8 of its own (testSupport/predictableV8.mjs);
 * a control making a horizon test each frame (`horizonFrom`) goes past the
 * budget.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { Horizon, horizonFrom, horizonInto } from './horizon.js';
import { offsetEllipsoid } from './ellipsoid.js';
import { Vec3 } from './vector.js';
import { poseSignature } from '../render/camera/poseSignature.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';

const WARM_FRAMES = 300;
const FRAMES = 200;
const POINTS = 200;
const POSE_WARM_CALLS = 20_000;
// What a new horizon test is, its numbers held by its test function (224 B):
// one a caller may make for every point it tests.
const FRAME_HORIZON_BYTES = 256;

// The eye as a camera gives it, in an app that has loaded the renderer:
// with Cesium loaded, a test reading its numbers off a class instance's
// fields boxed each as it read it (49 B a point).
const eye = new Cesium.Cartesian3(7_000_000, 10, 20);
// Points kept and written in place, as a layer keeps its cull points: a
// test that read them boxed would make a number for each.
const points = Array.from({ length: POINTS }, (_, i) => {
  const p = new Vec3();
  p.x = 6_378_137 * Math.cos(i / 40);
  p.y = 6_378_137 * Math.sin(i / 40);
  p.z = 10.5;
  return p;
});
const seen = new Uint8Array(POINTS);
const ellipsoid = offsetEllipsoid(-1000);

/** Bytes a frame of `frame` takes, once warm; the eye moves between frames. */
async function framesOf(frame) {
  const step = () => {
    eye.x += 1.5;
  };
  for (let f = 0; f < WARM_FRAMES; f++) {
    step();
    frame();
  }
  return sampleAllocations(() => {
    for (let f = 0; f < FRAMES; f++) {
      step();
      frame();
    }
  });
}

const kept = predictableTests(
  import.meta.url,
  'horizon: a kept test from a moving eye makes nothing (predictable V8)',
);
kept('horizonInto from a moving eye makes nothing', async () => {
  const horizon = new Horizon();
  const sampled = await framesOf(function frame() {
    const h = horizonInto(horizon, eye, ellipsoid);
    const { isPointVisible } = h;
    for (let i = 0; i < POINTS; i++)
      seen[i] =
        i % 2 === 0 ? h.isPointVisible(points[i]) : isPointVisible(points[i]);
  });
  assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B a frame`);
});

const still = predictableTests(
  import.meta.url,
  'horizon: the pose key of a still camera makes nothing (predictable V8)',
);
still(
  'poseSignature of a camera that has not moved makes nothing',
  async () => {
    const pose = {
      position: { x: 3_975_123.4, y: 289_456.7, z: 4_998_765.1 },
      heading: 1.23456,
      pitch: -0.7071,
      roll: 0.0004,
    };
    const keys = new Array(1);
    function frame() {
      keys[0] = poseSignature(pose);
    }
    // A call a frame: as many as passes make in a while, for V8 to optimize.
    for (let f = 0; f < POSE_WARM_CALLS; f++) frame();
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) frame();
    });
    assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B a frame`);
    assert.equal(keys[0], '397512:28946:499877:1.235:-0.707:0.000');
  },
);

const fresh = predictableTests(
  import.meta.url,
  'horizon: a new test each frame makes nothing per point (predictable V8)',
);
fresh(
  'horizonFrom each frame, its test called and read off it, makes nothing per point',
  async () => {
    const sampled = await framesOf(function frame() {
      // Over WGS84, as a layer's pass asks.
      const h = horizonFrom(eye);
      const { isPointVisible } = h;
      for (let i = 0; i < POINTS; i++)
        seen[i] =
          i % 2 === 0 ? h.isPointVisible(points[i]) : isPointVisible(points[i]);
    });
    // The horizon a frame makes, whatever the points it tests.
    assert.ok(
      sampled.bytes / FRAMES < FRAME_HORIZON_BYTES,
      `${sampled.bytes / FRAMES} B a frame of ${POINTS} points`,
    );
  },
);

const control = predictableTests(
  import.meta.url,
  'horizon: the control allocates (predictable V8)',
);
control('control: a horizon test made each frame makes one', async () => {
  const sampled = await framesOf(function frame() {
    const h = horizonFrom(eye, ellipsoid);
    for (let i = 0; i < POINTS; i++) seen[i] = h.isPointVisible(points[i]);
  });
  assert.ok(sampled.bytes / FRAMES >= 16, `${sampled.bytes} B`);
});

test('a kept horizon test answers as a new one from the same eye', () => {
  const horizon = new Horizon();
  for (const from of [eye, { x: 0, y: 0, z: 6_000_000 }]) {
    horizonInto(horizon, from);
    const made = horizonFrom(from);
    for (const p of points)
      assert.equal(horizon.isPointVisible(p), made.isPointVisible(p));
  }
});

test('a horizon test read off its horizon tests from that eye', () => {
  const { isPointVisible } = horizonFrom(eye);
  const made = horizonFrom(eye);
  assert.deepEqual(
    points.map(isPointVisible),
    points.map((p) => made.isPointVisible(p)),
  );
  const kept = new Horizon();
  const detached = kept.isPointVisible;
  horizonInto(kept, eye);
  assert.deepEqual(
    points.map(detached),
    points.map((p) => made.isPointVisible(p)),
  );
});
