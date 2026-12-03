import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubRenderer } from './render/stub/index.js';
import { cameraOf } from './render/rendererOf.js';
import {
  GLOBE_JUMP,
  globeJumpActive,
  globeJumpFlight,
  lookAtPose,
  startGlobeJump,
  stopGlobeJump,
} from './globeJump.js';
import { flyToLandmark, flyToPresetLocation } from './locations.js';
import { guardCameraAboveGround } from './cameraGroundGuard.js';
import { harness, withWindow } from './testSupport/globeJump.mjs';
import { CITY_POIS } from './cityPois.js';
import {
  eastNorthUp,
  fromDegrees,
  toRadians,
  wrapLongitude,
} from './geo/index.js';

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
  // Looking straight down while the planet turns at the top.
  const turning = poses.filter((pose) => near(pose.height, top, 1));
  assert.ok(turning.length > 0);
  for (const pose of turning) assert.ok(near(pose.pitch, -Math.PI / 2, 1e-6));
  // One after another: the place under the camera stays put until the top,
  // and the height holds while it moves.
  for (const pose of poses) {
    const moved =
      !near(pose.lon, MOSCOW.lon, 1e-9) && !near(pose.lon, NEW_YORK.lon, 1e-9);
    if (moved) assert.ok(near(pose.height, top, 1e-6), 'turns only at the top');
  }
  const atTop = poses.findIndex((pose) => near(pose.height, top, 1e-6));
  for (const pose of poses.slice(0, atTop))
    assert.ok(near(pose.lon, MOSCOW.lon, 1e-9), 'still over the start');
});

test('north stays up from the top of the rise to the start of the close-in', () => {
  const D = Math.PI / 180;
  const at = (lat, lon, heading) => ({
    lat,
    lon,
    height: 1500,
    heading: heading * D,
    pitch: -0.6,
    roll: 0,
  });
  const places = [
    at(51.5, -0.13, 270),
    at(35.68, 139.65, 0),
    at(40.71, -74.0, 315),
    at(1.35, 103.82, 90),
    at(-33.87, 151.21, 120),
    at(37.77, -122.42, 45),
    at(64.15, -21.94, 200),
  ];
  for (const from of places)
    for (const to of places) {
      if (from === to) continue;
      const flight = globeJumpFlight(from, to, {
        fovy: 2 * Math.atan(Math.tan(Math.PI / 6) / (16 / 9)),
        aspectRatio: 16 / 9,
      });
      let turning = 0;
      for (let t = 0; t <= flight.ms; t += 10) {
        const pose = flight.pose(t);
        const away =
          !(pose.lon === from.lon && pose.lat === from.lat) &&
          !(pose.lon === to.lon && pose.lat === to.lat);
        if (!away) continue;
        turning++;
        assert.ok(
          Math.abs(pose.heading) < 1e-9,
          `${from.lat},${from.lon} to ${to.lat},${to.lon} at ${t} ms: heading ${pose.heading}`,
        );
        assert.ok(near(pose.pitch, -Math.PI / 2, 1e-9), 'looking down');
      }
      assert.ok(turning > 0, 'the planet turns');
    }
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

test('a jump flies frame by frame to the landing, then reports it', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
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

test('the landing loads while the camera flies there, until the jump ends', () => {
  for (const end of ['land', 'cancel']) {
    const { renderer, viewer, win } = harness(MOSCOW);
    const views = [];
    renderer.camera.preloadView = (view) => views.push(view);
    const jump = startGlobeJump(viewer, NEW_YORK, { win });
    assert.deepEqual(views, [
      {
        destination: {
          lon: NEW_YORK.lon,
          lat: NEW_YORK.lat,
          height: NEW_YORK.height,
        },
        orientation: {
          heading: NEW_YORK.heading,
          pitch: NEW_YORK.pitch,
          roll: NEW_YORK.roll,
        },
      },
    ]);
    renderer.testing.advance(jump.ms / 2);
    assert.equal(views.length, 1, end);
    if (end === 'land') renderer.testing.advance(jump.ms);
    else renderer.camera.cancelFlight();
    assert.equal(globeJumpActive(), false);
    assert.deepEqual(views.slice(1), [null], end);
  }
});

test("the landing's ground height goes with its pre-load", () => {
  const { renderer, viewer, win } = harness(MOSCOW);
  const calls = [];
  renderer.camera.preloadView = (view, options) => calls.push(options);
  startGlobeJump(viewer, { ...NEW_YORK, groundHeightM: 2240 }, { win });
  renderer.camera.cancelFlight();
  assert.deepEqual(calls[0], { groundHeightM: 2240 });
});

test('another camera command stops the jump where it is', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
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
  const { renderer, viewer, win } = harness(MOSCOW);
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

test('reduced motion and near places move nothing', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
  const reduced = { ...win, matchMedia: () => ({ matches: true }) };
  const before = renderer.camera.pose();
  assert.equal(startGlobeJump(viewer, NEW_YORK, { win: reduced }), null);
  const nearby = { ...MOSCOW, lon: MOSCOW.lon + 0.2 };
  assert.equal(startGlobeJump(viewer, nearby, { win }), null);
  assert.equal(globeJumpActive(), false);
  assert.deepEqual(renderer.camera.pose().position, before.position);
});

test('a rectangle is jumped to the view the renderer frames it at', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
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
  const { renderer, viewer } = harness(MOSCOW);
  const commands = [];
  renderer.camera.onCommand((command) => commands.push(command.kind));
  withWindow(renderer, () => {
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
  });
});

test("a move made on the renderer's own camera stops the jump", () => {
  const { renderer, viewer, win } = harness(MOSCOW);
  const camera = cameraOf(viewer);
  const raw = camera.pose.bind(camera);
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  renderer.testing.advance(jump.ms / 3);
  camera.pose = () => ({ ...raw(), lat: raw().lat + 0.01 });
  renderer.testing.advance(50);
  assert.deepEqual(calls, ['cancel']);
  assert.equal(globeJumpActive(), false);
});

for (const type of ['pointerdown', 'wheel', 'touchstart'])
  test(`a ${type} on the map stops the jump`, () => {
    const { renderer, viewer, win } = harness(MOSCOW);
    const calls = [];
    const jump = startGlobeJump(viewer, NEW_YORK, {
      win,
      onCancel: () => calls.push('cancel'),
    });
    renderer.testing.advance(jump.ms / 4);
    renderer.canvas.dispatchEvent(new Event(type));
    assert.deepEqual(calls, ['cancel']);
    assert.equal(renderer.camera.controls.enabled, true);
  });

test('leaving a lookAt frame during a jump keeps it', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  renderer.testing.advance(jump.ms / 3);
  renderer.camera.release();
  assert.equal(globeJumpActive(), true);
  renderer.testing.advance(jump.ms);
  assert.deepEqual(calls, ['complete']);
});

test('the application teardown ends a jump in flight', () => {
  const { renderer, viewer, win } = harness(MOSCOW);
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  renderer.testing.advance(jump.ms / 4);
  stopGlobeJump();
  renderer.destroy();
  assert.equal(globeJumpActive(), false, 'a fresh scene sees no jump');
  assert.deepEqual(calls, ['cancel']);
  assert.equal(renderer.camera.controls.enabled, true, 'input given back');
});

test('a camera or a landing below the ellipsoid keeps the renderer flight', () => {
  const below = harness({ ...MOSCOW, height: -50 });
  assert.equal(
    startGlobeJump(below.viewer, NEW_YORK, { win: below.win }),
    null,
  );
  const { renderer, viewer } = harness(MOSCOW);
  withWindow(renderer, () => {
    const calls = [];
    // Dead Sea: the ground is 430 m under the ellipsoid, so is the eye.
    const flown = flyToLandmark(viewer, 31.5, 35.5, {
      groundElevation: -430,
      range: 500,
      pitch: -30,
      onComplete: () => calls.push('complete'),
    });
    assert.equal(globeJumpActive(), false);
    for (let t = 0; t <= flown.durationMs + 200; t += 1000 / 60) {
      const pose = renderer.camera.pose();
      assert.ok([pose.lon, pose.lat, pose.height].every(Number.isFinite));
      renderer.testing.tick();
    }
    assert.deepEqual(calls, ['complete']);
  });
});

test('the landing looks at the target from its own frame', () => {
  const target = fromDegrees(11, 46.25, 1000);
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  for (const range of [500, 5000, 280_000]) {
    const pose = lookAtPose(target, {
      heading: Math.PI / 2,
      pitch: (-35 * Math.PI) / 180,
      range,
    });
    const eye = fromDegrees(pose.lon, pose.lat, pose.height);
    const enu = eastNorthUp(eye);
    const d = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const n = Math.hypot(d.x, d.y, d.z);
    const pitch = Math.asin(dot(d, enu.z) / n);
    const heading = Math.atan2(dot(d, enu.x) / n, dot(d, enu.y) / n);
    assert.ok(Math.abs(pose.pitch - pitch) < 1e-6, `pitch at ${range} m`);
    assert.ok(Math.abs(pose.heading - heading) < 1e-6, `heading at ${range} m`);
  }
});

test('a wider framing of the place under the camera keeps the renderer flight', () => {
  const { renderer, viewer } = harness({
    lon: 0,
    lat: 0,
    height: 5000,
    heading: 0,
    pitch: -Math.PI / 2,
  });
  const commands = [];
  renderer.camera.onCommand((command) => commands.push(command.kind));
  withWindow(renderer, () => {
    // The eye lands 82 km off, the landmark is right below.
    const flown = flyToLandmark(viewer, 0, 0, {
      range: 100_000,
      pitch: -35,
      duration: 1,
    });
    assert.equal(globeJumpActive(), false);
    assert.ok(commands.includes('flyToBounds'));
    assert.equal(flown.durationMs, 1000);
  });
});

test('a city overview at hand is flown to by the renderer', () => {
  const { southwest, northeast } = CITY_POIS.tokyo.viewBounds;
  const { renderer, viewer } = harness({
    lon: (southwest.lng + northeast.lng) / 2,
    lat: (southwest.lat + northeast.lat) / 2,
    height: 30_000,
  });
  const commands = [];
  renderer.camera.onCommand((command) => commands.push(command.kind));
  withWindow(renderer, () => {
    const flown = flyToPresetLocation(viewer, 'tokyo', {
      viewMode: 'overview',
      duration: 2,
    });
    assert.equal(globeJumpActive(), false);
    assert.ok(commands.includes('flyTo'));
    assert.equal(flown.durationMs, 2000);
  });
});

test("a city overview jump retires the last arrival's ground check", () => {
  const at = { lon: MOSCOW.lon, lat: MOSCOW.lat };
  const { renderer, viewer } = harness(MOSCOW);
  renderer.testing.cacheHeight(at, 2000, 'surface');
  renderer.testing.cacheHeight(at, 2000, 'terrain');
  const realSetTimeout = globalThis.setTimeout;
  const pending = [];
  withWindow(renderer, () => {
    globalThis.setTimeout = (fn) => pending.push(fn);
    try {
      guardCameraAboveGround(viewer, at); // left by the previous arrival
      const log = [];
      const flown = flyToPresetLocation(viewer, 'tokyo', {
        viewMode: 'overview',
        onComplete: () => log.push('complete'),
        onCancel: () => log.push('cancel'),
      });
      assert.ok(flown.durationMs > 3000, 'a jump');
      // The guard's tick, before the jump's first frame.
      for (const fn of pending.splice(0)) fn();
      globalThis.setTimeout = realSetTimeout;
      renderer.testing.advance(flown.durationMs + 200);
      assert.deepEqual(log, ['complete']);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });
});

test('a high camera facing south turns to north at most 0.1 rad a frame', () => {
  for (const height of [2e6, 2e7, 600]) {
    const flight = globeJumpFlight(
      {
        lon: 2.35,
        lat: 48.85,
        height,
        heading: 0.98 * Math.PI,
        pitch: -Math.PI / 2,
      },
      MOSCOW,
    );
    const frame = 1000 / 60;
    for (let at = frame; at <= flight.ms; at += frame) {
      const a = flight.pose(at - frame).heading;
      const b = flight.pose(at).heading;
      const turn = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
      assert.ok(turn < 0.1, `from ${height} m: ${turn} rad at ${at} ms`);
    }
  }
});

test("the renderer's lift off the ground holds the rest of the descent", () => {
  const { renderer, viewer } = harness({
    lon: -97.74,
    lat: 30.27,
    height: 2000,
  });
  const camera = cameraOf(viewer);
  const raw = camera.pose.bind(camera);
  const GROUND = 1600;
  const under = (pose) =>
    Math.abs(pose.lat - 39.74) < 0.05 && pose.height < GROUND;
  // As Cesium does at the start of a frame, before preUpdate: an eye under
  // the ground goes up to it, with no command.
  let lifted = false;
  renderer.frame.on('preUpdate', () => {
    if (under(raw())) lifted = true;
  });
  camera.pose = () =>
    lifted && under(raw()) ? { ...raw(), height: GROUND } : raw();
  const heights = [];
  const setView = camera.setView.bind(camera);
  camera.setView = (spec) => {
    lifted = false;
    heights.push(spec.destination.height);
    setView(spec);
  };
  const commands = [];
  renderer.camera.onCommand((command) => commands.push(command.kind));
  withWindow(renderer, () => {
    const calls = [];
    // Denver with its ground unknown: framed at 30 m, the eye lands near 280 m.
    const flown = flyToLandmark(viewer, 39.74, -104.99, {
      range: 500,
      pitch: -30,
      onComplete: () => calls.push('complete'),
      onCancel: () => calls.push('cancel'),
    });
    renderer.testing.advance(flown.durationMs + 500);
    assert.deepEqual(calls, ['complete']);
    assert.ok(commands.includes('lookAt'), 'locked on the landmark');
  });
  const first = heights.findIndex((height) => height < GROUND);
  assert.ok(first > 0, 'the descent went under the ground once');
  // Then it keeps to the lift, up to the landing itself.
  for (const height of heights.slice(first + 1, -1))
    assert.ok(height >= GROUND - 1, `${height}`);
});

/** Largest angle between the world up vectors of consecutive 60 Hz frames, radians. */
function worstUpStep(
  from,
  to,
  lens = { fovy: Math.PI / 3, aspectRatio: 16 / 9 },
) {
  const { camera } = createStubRenderer();
  const flight = globeJumpFlight(from, to, lens);
  let prev = null;
  let worst = 0;
  for (let t = 0; t <= flight.ms; t += 1000 / 60) {
    const p = flight.pose(t);
    camera.setView({
      destination: { lon: p.lon, lat: p.lat, height: p.height },
      orientation: { heading: p.heading, pitch: p.pitch, roll: p.roll },
    });
    const { up } = camera.pose();
    if (prev) {
      const c =
        (prev.x * up.x + prev.y * up.y + prev.z * up.z) /
        Math.hypot(prev.x, prev.y, prev.z) /
        Math.hypot(up.x, up.y, up.z);
      worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, c))));
    }
    prev = up;
  }
  return worst;
}

const presetPose = (id) => {
  const poi = CITY_POIS[id].pois[0];
  return lookAtPose(fromDegrees(poi.lon, poi.lat, 30), {
    heading: toRadians(poi.heading ?? 0),
    pitch: toRadians(poi.pitch ?? -30),
    range: poi.alt ?? 500,
  });
};

test('screen-up turns at most 0.1 rad a frame, over a pole too', () => {
  for (const from of Object.keys(CITY_POIS)) {
    for (const to of Object.keys(CITY_POIS)) {
      if (from !== to)
        assert.ok(
          worstUpStep(presetPose(from), presetPose(to)) <= 0.1,
          from + ' to ' + to,
        );
    }
  }
  const nadir = (lon) => ({
    lon,
    lat: 60,
    height: 600,
    heading: 0,
    pitch: -Math.PI / 2,
    roll: 0,
  });
  assert.ok(worstUpStep(nadir(0), nadir(180)) <= 0.1);
});
