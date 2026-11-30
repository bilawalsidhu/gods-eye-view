import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubRenderer } from './render/stub/index.js';
import { bindRenderer } from './render/rendererOf.js';
import {
  GLOBE_JUMP,
  globeJumpActive,
  globeJumpFlight,
  lookAtPose,
  startGlobeJump,
} from './globeJump.js';
import { flyToLandmark } from './locations.js';
import { fromDegrees, wrapLongitude } from './geo/index.js';

const MOSCOW = {
  lon: 37.62,
  lat: 55.75,
  height: 600,
  heading: 0.4,
  pitch: -0.5,
  roll: 0,
};
const NEW_YORK = {
  lon: -74.0,
  lat: 40.7,
  height: 800,
  heading: 1.2,
  pitch: -0.6,
  roll: 0,
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

function samples(flight, step = 10) {
  const out = [];
  for (let at = 0; at <= flight.ms; at += step) out.push(flight.pose(at));
  out.push(flight.pose(flight.ms));
  return out;
}

test('places nearer than the minimum keep the renderer flight', () => {
  const next = { ...MOSCOW, lon: MOSCOW.lon + 0.3 };
  assert.equal(globeJumpFlight(MOSCOW, next), null);
});

test('a far jump leaves from where the camera is and lands at the place', () => {
  const flight = globeJumpFlight(MOSCOW, NEW_YORK, { fovy: 0.7 });
  const start = flight.pose(0);
  for (const key of ['lon', 'lat', 'heading', 'pitch', 'roll'])
    assert.ok(near(start[key], MOSCOW[key]), key);
  assert.ok(near(start.height, MOSCOW.height, 1e-6));
  const end = flight.pose(flight.ms);
  for (const key of ['lon', 'lat', 'heading', 'pitch', 'roll'])
    assert.ok(near(end[key], NEW_YORK[key]), key);
  assert.ok(near(end.height, NEW_YORK.height, 1e-6));
});

test('it rises, turns the planet over the top, then closes in', () => {
  const flight = globeJumpFlight(MOSCOW, NEW_YORK, { fovy: 0.7 });
  const poses = samples(flight);
  const heights = poses.map((pose) => pose.height);
  const top = Math.max(...heights);
  const peak = heights.indexOf(top);
  assert.ok(top > 5e6 && top <= GLOBE_JUMP.maxCruiseM, 'both places in view');
  for (let i = 1; i <= peak; i++)
    assert.ok(heights[i] >= heights[i - 1] - 1e-6, 'up, then');
  for (let i = peak + 1; i < heights.length; i++)
    assert.ok(heights[i] <= heights[i - 1] + 1e-6, 'down');
  // Looking straight down, north up, while the planet turns at the top.
  const turning = poses.filter((pose) => near(pose.height, top, 1));
  assert.ok(turning.length > 0);
  for (const pose of turning) {
    assert.ok(near(pose.pitch, -Math.PI / 2, 1e-6));
    assert.ok(near(pose.heading, 0, 1e-6));
  }
  // The planet turns only once the camera is off the ground: none of it in
  // the first tenth of the rise.
  const early = flight.pose(GLOBE_JUMP.riseMs[0] / 10);
  assert.ok(near(early.lon, MOSCOW.lon, 1e-6));
});

test('the camera never jumps between frames', () => {
  const flight = globeJumpFlight(MOSCOW, NEW_YORK, { fovy: 0.7 });
  const poses = samples(flight, 1000 / 60);
  for (let i = 1; i < poses.length; i++) {
    const [a, b] = [poses[i - 1], poses[i]];
    const ratio = b.height / a.height;
    assert.ok(ratio < 1.25 && ratio > 0.8, `height at ${i}`);
    assert.ok(Math.abs(wrapLongitude(b.lon - a.lon)) < 3, `lon at ${i}`);
    assert.ok(Math.abs(b.lat - a.lat) < 1, `lat at ${i}`);
    assert.ok(Math.abs(b.pitch - a.pitch) < 0.1, `pitch at ${i}`);
    assert.ok(Math.abs(b.heading - a.heading) < 0.1, `heading at ${i}`);
  }
});

test('a jump across the date line turns the short way round', () => {
  const fiji = { lon: 178.4, lat: -18.1, height: 900 };
  const samoa = { lon: -171.8, lat: -13.8, height: 900 };
  const flight = globeJumpFlight(fiji, samoa);
  for (const pose of samples(flight))
    assert.ok(
      Math.abs(pose.lon) > 170,
      `stays near the date line: ${pose.lon}`,
    );
});

test('a camera already high up turns there before closing in', () => {
  const high = { lon: 10, lat: 50, height: 2e7, pitch: -Math.PI / 2 };
  const flight = globeJumpFlight(high, NEW_YORK);
  assert.ok(near(flight.pose(0).height, 2e7, 1e-6));
  const heights = samples(flight).map((pose) => pose.height);
  assert.ok(Math.max(...heights) <= 2e7 + 1e-6, 'never higher than it was');
});

test('a short hop goes only as high as both places need', () => {
  const hop = { ...MOSCOW, lon: MOSCOW.lon + 1.5 };
  const flight = globeJumpFlight(MOSCOW, hop, { fovy: 0.7 });
  const top = Math.max(...samples(flight).map((pose) => pose.height));
  assert.ok(top < 500_000, `${top}`);
});

test('the landing of a lookAt stands at its range from the target', () => {
  const target = fromDegrees(2.2945, 48.8584, 60);
  const pose = lookAtPose(target, {
    heading: 0,
    pitch: -Math.PI / 2,
    range: 500,
  });
  assert.ok(near(pose.lon, 2.2945, 1e-6));
  assert.ok(near(pose.lat, 48.8584, 1e-6));
  assert.ok(near(pose.height, 560, 1e-3));
  const north = lookAtPose(target, {
    heading: 0,
    pitch: -Math.PI / 4,
    range: 500,
  });
  assert.ok(north.lat < 48.8584, 'looking north, it stands south');
  assert.ok(near(north.height, 60 + 500 * Math.SQRT1_2, 0.1));
});

function harness(pose = MOSCOW) {
  const renderer = createStubRenderer();
  const viewer = {};
  bindRenderer(viewer, renderer);
  renderer.camera.setView({
    destination: { lon: pose.lon, lat: pose.lat, height: pose.height },
    orientation: { heading: pose.heading, pitch: pose.pitch, roll: 0 },
  });
  const win = {
    performance: { now: () => renderer.testing.now() },
    matchMedia: () => ({ matches: false }),
  };
  return { renderer, viewer, win };
}

test('a jump flies frame by frame to the landing, then reports it', () => {
  const { renderer, viewer, win } = harness();
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  assert.ok(jump.ms > 3000 && jump.ms < 6000, `${jump.ms}`);
  assert.equal(globeJumpActive(), true);
  assert.equal(renderer.camera.controls.enabled, false, 'input held');
  renderer.testing.advance(jump.ms / 2);
  const midway = renderer.camera.pose();
  assert.ok(midway.height > 1e6, 'over the globe');
  renderer.testing.advance(jump.ms / 2 + 100);
  assert.deepEqual(calls, ['complete']);
  assert.equal(globeJumpActive(), false);
  assert.equal(renderer.camera.controls.enabled, true, 'input given back');
  const end = renderer.camera.pose();
  assert.ok(near(end.lon, NEW_YORK.lon, 1e-6));
  assert.ok(near(end.lat, NEW_YORK.lat, 1e-6));
  assert.ok(near(end.height, NEW_YORK.height, 1e-3));
});

test('another camera command stops the jump where it is', () => {
  const { renderer, viewer, win } = harness();
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  renderer.testing.advance(jump.ms / 3);
  renderer.camera.cancelFlight();
  assert.deepEqual(calls, ['cancel']);
  assert.equal(globeJumpActive(), false);
  const stopped = renderer.camera.pose();
  renderer.testing.advance(jump.ms);
  const later = renderer.camera.pose();
  assert.ok(near(later.height, stopped.height, 1e-6), 'nothing moves it on');
  assert.deepEqual(calls, ['cancel'], 'once');
});

test('a new jump replaces the one under way', () => {
  const { renderer, viewer, win } = harness();
  const calls = [];
  const first = startGlobeJump(viewer, NEW_YORK, {
    win,
    onCancel: () => calls.push('first cancelled'),
  });
  renderer.testing.advance(first.ms / 3);
  const tokyo = { lon: 139.7, lat: 35.7, height: 700 };
  const second = startGlobeJump(viewer, tokyo, {
    win,
    onComplete: () => calls.push('second'),
  });
  renderer.testing.advance(second.ms + 100);
  assert.deepEqual(calls, ['first cancelled', 'second']);
  assert.ok(near(renderer.camera.pose().lon, tokyo.lon, 1e-6));
});

test('a press on the map stops the jump', () => {
  const { renderer, viewer, win } = harness();
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onCancel: () => calls.push('cancel'),
  });
  renderer.testing.advance(jump.ms / 4);
  renderer.canvas.dispatchEvent(new Event('pointerdown'));
  assert.deepEqual(calls, ['cancel']);
  assert.equal(renderer.camera.controls.enabled, true);
});

test('reduced motion and near places move nothing', () => {
  const { renderer, viewer, win } = harness();
  const reduced = { ...win, matchMedia: () => ({ matches: true }) };
  const before = renderer.camera.pose();
  assert.equal(startGlobeJump(viewer, NEW_YORK, { win: reduced }), null);
  const nearby = { ...MOSCOW, lon: MOSCOW.lon + 0.2 };
  assert.equal(startGlobeJump(viewer, nearby, { win }), null);
  assert.equal(globeJumpActive(), false);
  assert.deepEqual(renderer.camera.pose().position, before.position);
});

test('a rectangle is jumped to the view the renderer frames it at', () => {
  const { renderer, viewer, win } = harness();
  const rect = { west: -74.3, south: 40.5, east: -73.7, north: 40.9 };
  renderer.camera.setView({ destination: { rect } });
  const framed = renderer.camera.pose();
  renderer.camera.setView({
    destination: { lon: MOSCOW.lon, lat: MOSCOW.lat, height: MOSCOW.height },
  });
  const before = renderer.camera.pose();
  const calls = [];
  const jump = startGlobeJump(
    viewer,
    { view: { destination: { rect } }, place: { lat: 40.7, lon: -74 } },
    { win, onComplete: () => calls.push('complete') },
  );
  const start = renderer.camera.pose();
  assert.ok(near(start.lon, before.lon, 1e-6), 'the probe leaves no trace');
  assert.ok(near(start.height, before.height, 1e-3));
  renderer.testing.advance(jump.ms + 100);
  assert.deepEqual(calls, ['complete']);
  const end = renderer.camera.pose();
  assert.ok(near(end.lon, framed.lon, 1e-6));
  assert.ok(near(end.lat, framed.lat, 1e-6));
  assert.ok(near(end.height, framed.height, 1e-2));
});

test('a far landmark is jumped to and locked on; a near one is flown to', () => {
  globalThis.window = {
    performance: { now: () => renderer.testing.now() },
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
  };
  const { renderer, viewer } = harness();
  const commands = [];
  renderer.camera.onCommand((command) => commands.push(command.kind));
  try {
    const calls = [];
    const far = flyToLandmark(viewer, 40.7484, -73.9857, {
      range: 600,
      pitch: -30,
      onComplete: () => calls.push('arrived'),
    });
    assert.ok(far.durationMs > 3000, 'the jump sets the length');
    assert.equal(commands.includes('flyToBounds'), false);
    renderer.testing.advance(far.durationMs + 100);
    assert.deepEqual(calls, ['arrived']);
    assert.ok(commands.includes('lookAt'), 'locked on the target');
    const end = renderer.camera.pose();
    assert.ok(Math.abs(end.lat - 40.7484) < 0.02);
    assert.ok(Math.abs(end.lon + 73.9857) < 0.02);

    commands.length = 0;
    const close = flyToLandmark(viewer, 40.6892, -74.0445, {
      range: 600,
      pitch: -30,
    });
    assert.equal(close.durationMs, 3000);
    assert.ok(commands.includes('flyToBounds'), 'the renderer flies it');
  } finally {
    delete globalThis.window;
  }
});
