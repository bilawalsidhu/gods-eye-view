import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as Cesium from 'cesium';
import {
  SHADOW_DEPTH,
  shadowAmount,
  shadowPoints,
  shadowedPointSource,
} from './earthShadow.js';

const require = createRequire(import.meta.url);
const POINT_VS = readFileSync(
  path.join(
    path.dirname(require.resolve('@cesium/engine/package.json')),
    'Source/Shaders/PointPrimitiveCollectionVS.glsl',
  ),
  'utf8',
);

const scene = (heightM, enableLighting = true) => ({
  camera: { positionWC: { x: 6_378_000 + heightM, y: 0, z: 0 } },
  globe: { enableLighting },
});

test('markers darken from far out only, and only while the Sun lights the globe', () => {
  assert.equal(shadowAmount(scene(100_000)), 0);
  assert.equal(shadowAmount(scene(20_000_000)), SHADOW_DEPTH);
  assert.ok(shadowAmount(scene(1_600_000)) > 0);
  assert.ok(shadowAmount(scene(1_600_000)) < SHADOW_DEPTH);
  assert.equal(shadowAmount(scene(20_000_000, false)), 0);
  assert.equal(shadowAmount(undefined), 0);
});

test('the installed Cesium’s point shader takes the shadow', () => {
  const source = new Cesium.ShaderSource({ sources: [POINT_VS] });
  const [text] = shadowedPointSource(source).sources;
  assert.notEqual(text, POINT_VS);
  assert.ok(
    text.indexOf('float earthShadowLight') < text.indexOf('void main'),
    'declared before it is used',
  );
  assert.match(text, /v_color\.rgb \*= earthShadowLit;/);
  assert.match(text, /v_outlineColor\.rgb \*= earthShadowLit;/);
  assert.equal(source.sources[0], POINT_VS, 'Cesium’s own is left alone');
});

test('Cesium’s program cache is changed only while the collection updates', () => {
  const { replaceCache } = Cesium.ShaderProgram;
  let during;
  const points = {
    _uniforms: {},
    update() {
      during = Cesium.ShaderProgram.replaceCache;
      throw new Error('stop');
    },
  };
  shadowPoints(points, () => 0.5);
  assert.equal(points._uniforms.u_earthShadow(), 0.5);
  assert.throws(() => points.update({}), /stop/);
  assert.notEqual(during, replaceCache);
  assert.equal(Cesium.ShaderProgram.replaceCache, replaceCache);
});
