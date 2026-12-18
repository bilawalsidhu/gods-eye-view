

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transforms, Matrix4, Cartesian3, HeadingPitchRoll, Ellipsoid } from '@cesium/engine';

const HPR = new HeadingPitchRoll(0, 0, 0);
const SF = Cartesian3.fromDegrees(-122.4, 37.7, 10000);
const LA = Cartesian3.fromDegrees(-118.2, 33.9, 9000);
const frame = (pos, result) =>
  Transforms.headingPitchRollToFixedFrame(pos, HPR, Ellipsoid.WGS84, undefined, result);

test('THE BUG: one shared scratch matrix stacks every model on the last-written position', () => {
  const scratch = new Matrix4();
  const a = frame(SF, scratch);
  const b = frame(LA, scratch);
  assert.equal(a, b);
  assert.ok(Matrix4.equals(a, b));
});

test('THE FIX: each model writing into its OWN matrix yields distinct transforms', () => {
  const matA = new Matrix4();
  const matB = new Matrix4();
  const a = frame(SF, matA);
  const b = frame(LA, matB);
  assert.notEqual(a, b);
  assert.equal(a, matA);
  assert.equal(b, matB);
  assert.ok(!Matrix4.equals(a, b));
  const ta = Matrix4.getTranslation(matA, new Cartesian3());
  const tb = Matrix4.getTranslation(matB, new Cartesian3());
  assert.ok(Cartesian3.distance(ta, tb) > 500000);
});

test('re-running into the same own-matrix moves it in place (per-frame drive is safe)', () => {
  const mat = new Matrix4();
  frame(SF, mat);
  const t0 = Matrix4.getTranslation(mat, new Cartesian3());
  frame(LA, mat);
  const t1 = Matrix4.getTranslation(mat, new Cartesian3());
  assert.ok(Cartesian3.distance(t0, t1) > 500000);
});
