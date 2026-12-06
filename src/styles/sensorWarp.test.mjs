import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KEYHOLE_OUTER_RADIUS,
  SENSOR_LENSES,
  SENSOR_WARP_GLSL,
  apertureCircle,
  apertureRadius,
  insideAperture,
  lensCoefficients,
  readSensorOptics,
  sceneToScreen,
  screenToScene,
  unwarpScreenPixel,
  warpScenePixel,
} from './sensorWarp.js';
import { KEYHOLE_OUTER_RADIUS as CELESTIAL_KEYHOLE } from '../celestialRing.js';
import { nightVisionShader } from './surveillance.js';
import { retroShader } from './retro.js';
import { thermalShader } from './thermal.js';

const VIEWPORTS = [
  [1920, 1080],
  [1280, 800],
  [390, 844],
];

const STYLES = {
  NVG: { style: 'surveillance', uniforms: {} },
  FLIR: { style: 'thermal', uniforms: {} },
  CRT: { style: 'retro', uniforms: { distortion: 1 } },
  'CRT default': {
    style: 'retro',
    uniforms: { distortion: retroShader.uniforms.distortion.default },
  },
};

function probes(width, height) {
  const points = [];
  for (const fx of [0, 0.001, 0.25, 0.5, 0.75, 0.999, 1])
    for (const fy of [0, 0.001, 0.25, 0.5, 0.75, 0.999, 1])
      points.push({ x: fx * width, y: fy * height });
  return points;
}

test('the lens round-trips every screen pixel to within 0.01 px', () => {
  for (const [name, { style, uniforms }] of Object.entries(STYLES)) {
    for (const intensity of [0, 0.5, 1]) {
      const { k1, k2 } = lensCoefficients(style, { ...uniforms, intensity });
      for (const [width, height] of VIEWPORTS) {
        for (const p of probes(width, height)) {
          const q = unwarpScreenPixel({ ...p }, width, height, k1, k2);
          warpScenePixel(q, width, height, k1, k2);
          const error = Math.hypot(q.x - p.x, q.y - p.y);
          assert.ok(
            error < 0.01,
            `${name} @${intensity} ${width}x${height} (${p.x}, ${p.y}) off by ${error}px`,
          );
        }
      }
    }
  }
});

test('the centred lens inverts the forward map at the corners', () => {
  for (const intensity of [0, 0.5, 1]) {
    for (const style of ['surveillance', 'thermal', 'retro']) {
      const { k1, k2 } = lensCoefficients(style, { intensity, distortion: 1 });
      for (const [x, y] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
        [0, 0],
        [0.3, -0.7],
      ]) {
        const scene = screenToScene(x, y, k1, k2);
        const back = sceneToScreen(scene.x, scene.y, k1, k2);
        assert.ok(Math.abs(back.x - x) < 1e-6 && Math.abs(back.y - y) < 1e-6);
      }
    }
  }
});

test('no lens at zero intensity, and FLIR draws straight', () => {
  for (const style of ['surveillance', 'retro', 'thermal'])
    assert.deepEqual(lensCoefficients(style, { intensity: 0, distortion: 1 }), {
      k1: 0,
      k2: 0,
    });
  assert.deepEqual(lensCoefficients('thermal', { intensity: 1 }), {
    k1: 0,
    k2: 0,
  });
  assert.deepEqual(lensCoefficients('retro', { intensity: 1, distortion: 0 }), {
    k1: 0,
    k2: 0,
  });
  const p = { x: 12, y: 34 };
  warpScenePixel(p, 100, 100, 0, 0);
  assert.deepEqual(p, { x: 12, y: 34 });
});

test('a warped point is drawn closer to the centre than projected', () => {
  const { k1, k2 } = lensCoefficients('surveillance', { intensity: 1 });
  const p = warpScenePixel({ x: 1800, y: 100 }, 1920, 1080, k1, k2);
  assert.ok(p.x < 1800 && p.y > 100);
});

test('the default aperture remains the celestial keyhole circle', () => {
  assert.equal(KEYHOLE_OUTER_RADIUS, 1.05);
  assert.equal(CELESTIAL_KEYHOLE, KEYHOLE_OUTER_RADIUS);
  assert.equal(apertureRadius(960, 540, 1920, 1080), 0);
  assert.ok(Math.abs(apertureRadius(960, 0, 1920, 1080) - 1) < 1e-9);
  assert.ok(insideAperture(960, 10, 1920, 1080));
  // Corners of a wide screen lie far outside the tube.
  assert.equal(insideAperture(5, 5, 1920, 1080), false);
  assert.equal(insideAperture(Number.NaN, 5, 1920, 1080), false);
  assert.deepEqual(apertureCircle(1920, 1080), { x: 960, y: 540, r: 567 });
});

test('the optics follow the drawing style records', () => {
  assert.deepEqual(readSensorOptics(null), {
    style: null,
    k1: 0,
    k2: 0,
    warp: false,
    tube: false,
  });
  const stage = (intensity, extra = {}) => ({
    enabled: intensity > 0.001,
    uniforms: { intensity, ...extra },
  });
  const nvg = readSensorOptics({
    surveillance: stage(1),
    thermal: stage(0),
    retro: stage(0, { distortion: 0.2 }),
  });
  assert.equal(nvg.style, 'surveillance');
  assert.equal(nvg.tube, true);
  assert.equal(nvg.warp, true);
  assert.equal(nvg.k1, SENSOR_LENSES.surveillance.k1);

  const flir = readSensorOptics({ thermal: stage(1) });
  assert.equal(flir.tube, true);
  assert.equal(flir.warp, false);

  const crt = readSensorOptics({ retro: stage(1, { distortion: 0.2 }) });
  assert.equal(crt.tube, false);
  assert.equal(crt.warp, true);
  assert.ok(Math.abs(crt.k1 - 0.08) < 1e-12);

  // A cross-fade takes the stronger lens; a tube still fading in clips.
  const fade = readSensorOptics({
    retro: stage(0.8, { distortion: 0.2 }),
    surveillance: stage(0.2),
  });
  assert.equal(fade.style, 'retro');
  assert.equal(fade.tube, true);

  // Normal, anime and noir draw through no optics.
  const plain = readSensorOptics({ noir: stage(1), anime: stage(1) });
  assert.equal(plain.warp || plain.tube, false);
});

test('every sensor shader takes its lens and aperture from the shared GLSL', () => {
  for (const shader of [nightVisionShader, retroShader, thermalShader]) {
    assert.ok(shader.fragmentShader.includes(SENSOR_WARP_GLSL));
  }
  assert.match(
    nightVisionShader.fragmentShader,
    /sensorBarrel\(uv, SENSOR_NVG_K1 \* intensity, SENSOR_NVG_K2 \* intensity\)/,
  );
  assert.match(
    retroShader.fragmentShader,
    /float curve = distortion \* intensity;/,
  );
  assert.match(
    retroShader.fragmentShader,
    /sensorBarrel\(uv, SENSOR_CRT_K1 \* curve, SENSOR_CRT_K2 \* curve\)/,
  );
  assert.match(thermalShader.fragmentShader, /sensorTubeMask\(/);
  assert.match(SENSOR_WARP_GLSL, /SENSOR_KEYHOLE_OUTER_RADIUS = 1\.05;/);
  assert.match(SENSOR_WARP_GLSL, /SENSOR_TUBE_INNER_RADIUS = 1\.0;/);
  assert.match(SENSOR_WARP_GLSL, /SENSOR_TUBE_OUTER_RADIUS = 1\.45;/);
  assert.match(SENSOR_WARP_GLSL, /SENSOR_NVG_K1 = 0\.25;/);
  assert.match(SENSOR_WARP_GLSL, /SENSOR_CRT_K2 = 0\.0;/);
});
