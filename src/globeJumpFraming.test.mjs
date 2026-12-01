import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubRenderer } from './render/stub/index.js';
import { globeJumpFlight } from './globeJump.js';
import {
  dot,
  fromDegrees,
  RADIANS_PER_DEGREE as DEG,
  sub,
  unitVector,
} from './geo/index.js';

// Whether both places of a jump share a frame on the way, through the lens
// Cesium gives a view of `aspect`: 60 degrees across its larger side.
const camera = createStubRenderer().camera;
const fovyOf = (aspect) =>
  aspect < 1 ? 60 * DEG : 2 * Math.atan(Math.tan(30 * DEG) / aspect);

/** Where ground point `point` shows from `pose`: x, y within [-1, 1] on screen. */
function project(pose, point, fovy, aspect) {
  camera.setView({
    destination: { lon: pose.lon, lat: pose.lat, height: pose.height },
    orientation: { heading: pose.heading, pitch: pose.pitch, roll: pose.roll },
  });
  const eye = camera.pose();
  const d = sub(fromDegrees(point.lon, point.lat, 0), eye.position);
  const z = dot(d, eye.direction);
  const tan = Math.tan(fovy / 2);
  return {
    x: dot(d, eye.right) / z / (tan * aspect),
    y: dot(d, eye.up) / z / tan,
    seen:
      z > 0 &&
      dot(
        sub(eye.position, fromDegrees(point.lon, point.lat, 0)),
        unitVector(point.lat, point.lon),
      ) > 0,
  };
}

/**
 * The least, over the jump's frames, of how far out the further place is
 * (1 is the edge of the view); Infinity when no frame sees both places at once.
 */
function bestFrame(from, to, aspect, step = 5) {
  const fovy = fovyOf(aspect);
  const flight = globeJumpFlight(from, to, { fovy, aspectRatio: aspect });
  let best = Infinity;
  for (let at = 0; at <= flight.ms; at += step) {
    const pose = flight.pose(at);
    const a = project(pose, from, fovy, aspect);
    const b = project(pose, to, fovy, aspect);
    if (a.seen && b.seen)
      best = Math.min(
        best,
        Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)),
      );
  }
  return best;
}

test('on a 32:9 screen both far places share a frame at the top', () => {
  for (const [name, a, b] of [
    [
      '30N 80W to 30N 80E',
      { lon: -80, lat: 30, height: 600 },
      { lon: 80, lat: 30, height: 600 },
    ],
    [
      'New York to Tokyo',
      { lon: -74.006, lat: 40.713, height: 600 },
      { lon: 139.69, lat: 35.69, height: 600 },
    ],
  ]) {
    const best = bestFrame(a, b, 32 / 9, 10);
    assert.ok(
      best <= 1,
      `${name}: the further place is ${best.toFixed(3)} of the way to the edge`,
    );
  }
});

test('on a portrait screen both places share a frame', () => {
  const lon = 100 / 111.32;
  for (const [width, height] of [
    [390, 844],
    [400, 800],
  ])
    for (const start of [600, 104_000]) {
      const best = bestFrame(
        { lon: 0, lat: 0, height: start },
        { lon, lat: 0, height: 600 },
        width / height,
      );
      assert.ok(best <= 1, `${width}x${height} from ${start} m: ${best}`);
    }
});

test('going north, the camera is high enough by the middle of the way', () => {
  for (const [km, aspect] of [
    [80, 1],
    [100, 1],
    [100, 16 / 9],
    [300, 1],
    [1000, 1],
  ]) {
    const best = bestFrame(
      { lon: 0, lat: 0, height: 100 },
      { lon: 0, lat: km / 111.32, height: 100 },
      aspect,
    );
    assert.ok(best <= 1, `${km} km north, aspect ${aspect}: ${best}`);
  }
});

test('places 152 degrees apart are both above the horizon at once', () => {
  const best = bestFrame(
    { lon: -76, lat: 0, height: 600 },
    { lon: 76, lat: 0, height: 600 },
    1,
    10,
  );
  assert.ok(Number.isFinite(best));
});

test('New York and Singapore share a horizon on the great circle', () => {
  const newYork = { lon: -74.006, lat: 40.713, height: 600 };
  const singapore = { lon: 103.82, lat: 1.352, height: 600 };
  for (const aspect of [16 / 9, 1])
    assert.ok(
      Number.isFinite(bestFrame(newYork, singapore, aspect, 10)),
      `${aspect}`,
    );
});
