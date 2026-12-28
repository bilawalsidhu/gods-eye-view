import assert from 'node:assert/strict';
import test from 'node:test';
import { dot, magnitude, normalize, scale, vec } from '../../geo/index.js';
import { followFramingEye } from './followTransition.js';
import { followLiftEye } from './followLift.js';

const FOVY = Math.PI / 3;
const EARTH_CENTRE = vec(0, 0, -6_380_000);
/** The user's eye `rangeM` from the target, `pitchDeg` below level. */
const eyeAt = (pitchDeg, rangeM) => {
  const pitch = (pitchDeg * Math.PI) / 180;
  return followFramingEye(
    vec(0, -rangeM * Math.cos(pitch), rangeM * Math.sin(pitch)),
  );
};
const lifted = (eye, lift = 0.3) =>
  followLiftEye(eye, { lift, fovy: FOVY, earthCentre: EARTH_CENTRE });
/** How far above the middle an eye shows the target, in canvas heights. */
const shownLift = (eye) => {
  const to = scale(eye.position, -1);
  return dot(to, eye.up) / dot(to, eye.direction) / Math.tan(FOVY / 2) / 2;
};
const near = (actual, expected, tolerance, what) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}: ${actual}, not ${expected}`,
  );

test('the target is shown at the lift from any tilt, level to straight down', () => {
  for (const pitch of [0, 5, 34.5, 60, 72, 80, 89, 90])
    for (const lift of [0.1, 0.27, 0.35]) {
      const eye = lifted(eyeAt(pitch, 10_000), lift);
      near(shownLift(eye), lift, 1e-9, `${pitch} degrees, lift ${lift}`);
      near(dot(eye.direction, eye.up), 0, 1e-12, 'square up');
      near(magnitude(eye.direction), 1, 1e-12, 'unit view');
    }
});

test('the view turns and the eye stays, but for a steep look down', () => {
  const own = eyeAt(34.5, 10_000);
  assert.ok(
    magnitude(
      vec(
        lifted(own).position.x - own.position.x,
        lifted(own).position.y - own.position.y,
        lifted(own).position.z - own.position.z,
      ),
    ) < 1e-6,
  );
  // Steeper than there is room to turn, the view still faces north: past
  // straight down its level part would point south.
  for (const pitch of [75, 85, 89])
    assert.ok(lifted(eyeAt(pitch, 10_000)).direction.y > 0, `${pitch}`);
});

test('from far out the eye moves only as far as the heading still reads', () => {
  const eye = lifted(eyeAt(89.9, 15_000_000));
  const down = normalize(
    vec(
      EARTH_CENTRE.x - eye.position.x,
      EARTH_CENTRE.y - eye.position.y,
      EARTH_CENTRE.z - eye.position.z,
    ),
  );
  const off = (Math.acos(dot(down, eye.direction)) * 180) / Math.PI;
  assert.ok(off < 2.5, `${off} degrees from straight down`);
  assert.ok(shownLift(eye) > 0, 'still lifted some');
});

test('no lift is the eye as it was', () => {
  const own = eyeAt(50, 4_000);
  const eye = lifted(own, 0);
  for (const key of ['position', 'direction', 'up', 'right'])
    for (const axis of ['x', 'y', 'z'])
      near(eye[key][axis], own[key][axis], 1e-9, `${key}.${axis}`);
});
