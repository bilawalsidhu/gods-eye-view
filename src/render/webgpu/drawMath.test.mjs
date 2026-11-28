// node --test src/render/webgpu/drawMath.test.mjs
import assert from 'node:assert/strict';
import { courseScreenAngle, earthHides, nearFar } from './drawMath.js';

const R = 6378137;
const eye = { x: 3 * R, y: 0, z: 0 };

// The near side is seen; the far side, and a low satellite behind the Earth, are hidden.
assert.equal(earthHides(eye, { x: R, y: 0, z: 0 }), false);
assert.equal(earthHides(eye, { x: -R, y: 0, z: 0 }), true);
assert.equal(earthHides(eye, { x: -1.1 * R, y: 0, z: 0 }), true);
// A satellite far off to the side, behind the limb plane but clear of the Earth, is seen.
assert.equal(earthHides(eye, { x: -0.5 * R, y: 3 * R, z: 0 }), false);

// Distance curves clamp outside and interpolate inside.
const curve = { near: 100, nearValue: 2, far: 300, farValue: 0 };
assert.equal(nearFar(curve, 50), 2);
assert.equal(nearFar(curve, 200), 1);
assert.equal(nearFar(curve, 1000), 0);
assert.equal(nearFar(undefined, 5, 0.7), 0.7);

// Looking straight down at (lon 0, lat 0) with north up on screen:
// view x = ECEF y (east), view y = ECEF z (north), view z = ECEF x (toward the eye).
const m = new Array(16).fill(0);
m[1] = 0;
m[0] = 0; // ECEF x → view (0,0,1)
m[2] = 1;
m[4] = 1; // ECEF y → view x
m[9] = 1; // ECEF z → view y
const p = { x: R, y: 0, z: 0 };
const close = (a, b) =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-9;
assert.ok(close(courseScreenAngle(p, 0, m), 0), 'north is screen up');
assert.ok(
  close(courseScreenAngle(p, 90, m), -Math.PI / 2),
  'east turns clockwise on screen',
);
console.log('ok: horizon occlusion, distance curves, course on screen');
