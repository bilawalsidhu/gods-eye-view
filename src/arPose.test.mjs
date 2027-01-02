import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  angleBetween,
  compassOffset,
  coverFov,
  deviceLook,
  turnClockwise,
} from './arPose.js';
import { toDegrees } from './geo/vector.js';

const EAST = { x: 1, y: 0, z: 0 };
const NORTH = { x: 0, y: 1, z: 0 };
const UP = { x: 0, y: 0, z: 1 };
const points = (actual, expected, message) =>
  assert.ok(
    angleBetween(actual, expected) < 1e-4,
    `${message}: ${JSON.stringify(actual)}`,
  );

test('upright facing north, the camera looks north with the sky up', () => {
  const { direction, up } = deviceLook({ alpha: 0, beta: 90, gamma: 0 });
  points(direction, NORTH, 'direction');
  points(up, UP, 'up');
});

test('alpha counts anticlockwise, so 270° looks east', () => {
  points(
    deviceLook({ alpha: 270, beta: 90, gamma: 0 }).direction,
    EAST,
    'direction',
  );
});

test('flat on a table the camera looks down; tipped past upright, at the sky', () => {
  const flat = deviceLook({ alpha: 0, beta: 0, gamma: 0 });
  points(flat.direction, { x: 0, y: 0, z: -1 }, 'flat');
  points(flat.up, NORTH, 'the top of the phone');
  const raised = deviceLook({ alpha: 0, beta: 120, gamma: 0 }).direction;
  assert.ok(Math.abs(toDegrees(Math.asin(raised.z)) - 30) < 1e-6);
  assert.ok(raised.y > 0, 'still to the north');
});

test('held sideways, up follows the screen both ways round', () => {
  // Turned anticlockwise the right edge is up (angle 90); clockwise, the left.
  points(
    deviceLook({ alpha: 90, beta: 0, gamma: -90 }, 90).up,
    UP,
    'anticlockwise',
  );
  points(
    deviceLook({ alpha: 270, beta: 0, gamma: 90 }, 270).up,
    UP,
    'clockwise',
  );
  points(
    deviceLook({ alpha: 90, beta: 0, gamma: -90 }, 90).direction,
    NORTH,
    'looking north',
  );
});

test('a turn is clockwise, and undoes alpha’s start by the compass', () => {
  points(turnClockwise(NORTH, 90), EAST, 'north turned to east');
  // Low in the hand, facing east; alpha happened to start here at 0.
  const angles = { alpha: 0, beta: 40, gamma: 0 };
  const offset = compassOffset(angles, 90);
  assert.equal(offset, 90);
  const { up } = deviceLook(angles);
  const turned = turnClockwise(up, offset);
  assert.ok(turned.x > 0 && Math.abs(turned.y) < 1e-9, 'its top points east');
});

test('the compass is not read where the phone’s top has no bearing', () => {
  const at = (beta, gamma = 0) => compassOffset({ alpha: 0, beta, gamma }, 10);
  assert.equal(at(88), null, 'upright');
  assert.equal(at(120), null, 'looking at the sky');
  assert.equal(at(30, 80), null, 'on its side');
  assert.equal(compassOffset({ alpha: 0, beta: 30, gamma: 0 }, -1), null);
  assert.equal(
    compassOffset({ alpha: 0, beta: 30, gamma: 0 }, undefined),
    null,
  );
});

test('the globe takes the field of view of the video that shows', () => {
  const whole = coverFov(
    { width: 1080, height: 1920 },
    { width: 1080, height: 1920 },
  );
  assert.ok(Math.abs(toDegrees(whole) - 65) < 1e-9, 'all of the long side');
  const tall = coverFov(
    { width: 375, height: 812 },
    { width: 1080, height: 1920 },
  );
  assert.ok(Math.abs(tall - whole) < 1e-9, 'a taller screen crops the sides');
  const wide = coverFov(
    { width: 812, height: 375 },
    { width: 1920, height: 1080 },
  );
  assert.ok(wide < whole / 1.8, 'sideways, the short side and cropped');
});
