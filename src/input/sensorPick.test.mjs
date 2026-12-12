import assert from 'node:assert/strict';
import test from 'node:test';
import { sensorPickMasked, sensorPickPosition } from './sensorPick.js';
import { registerStyleStages } from '../styles/styleStages.js';
import { lensCoefficients, warpScenePixel } from '../styles/sensorWarp.js';

const canvas = {
  width: 1600,
  height: 900,
  clientWidth: 1600,
  clientHeight: 900,
};

function picked(stages, at) {
  const host = {};
  const forget = registerStyleStages(host, stages);
  try {
    return sensorPickPosition(host, at, canvas);
  } finally {
    forget();
  }
}

test('a click on a CRT-warped target picks the scene point the glass shows', () => {
  const uniforms = { intensity: 1, distortion: 0.22, pixelation: 1 };
  // A target in the scene, and where the CRT glass draws it.
  const scene = { x: 1450, y: 120 };
  const { k1, k2 } = lensCoefficients('retro', uniforms);
  const drawn = warpScenePixel({ ...scene }, 1600, 900, k1, k2);
  assert.ok(drawn.x < scene.x, 'the curved glass moves it inward');
  const at = picked({ retro: { enabled: true, uniforms } }, drawn);
  // Within the texel the shader itself snaps to (at most one per axis).
  assert.ok(Math.hypot(at.x - scene.x, at.y - scene.y) <= Math.SQRT2);
});

test('NVG picks through its lens; FLIR only through its pixel grid', () => {
  const nvg = { intensity: 1, pixelation: 1 };
  const { k1, k2 } = lensCoefficients('surveillance', nvg);
  const scene = { x: 1100, y: 300 };
  const drawn = warpScenePixel({ ...scene }, 1600, 900, k1, k2);
  const at = picked({ surveillance: { enabled: true, uniforms: nvg } }, drawn);
  assert.ok(Math.hypot(at.x - scene.x, at.y - scene.y) <= Math.SQRT2);

  const flir = picked(
    { thermal: { enabled: true, uniforms: { intensity: 1, pixelation: 1 } } },
    { x: 400.4, y: 200.4 },
  );
  assert.ok(Math.abs(flir.x - 400.4) <= 1 && Math.abs(flir.y - 200.4) <= 1);
});

test('NVG and FLIR accept clicks in the feathered tube and mask its black rim', (t) => {
  for (const style of ['surveillance', 'thermal']) {
    const host = {};
    t.after(
      registerStyleStages(host, {
        [style]: { enabled: true, uniforms: { intensity: 1 } },
      }),
    );
    for (const radius of [1.05, 1.3, 1.44, 1.45, 1.46]) {
      const at = { x: 800 + radius * 450, y: 450 };
      assert.equal(sensorPickMasked(host, at, canvas), radius >= 1.45, style);
    }
  }
});

test('the strongest style of a cross-fade is the one picked through', () => {
  const at = { x: 1450, y: 120 };
  const fading = picked(
    {
      thermal: { enabled: true, uniforms: { intensity: 0.2, pixelation: 1 } },
      retro: {
        enabled: true,
        uniforms: { intensity: 0.8, distortion: 1, pixelation: 1 },
      },
    },
    at,
  );
  assert.ok(fading.x > at.x + 10, 'the CRT lens, not FLIR, maps the click');
  const off = picked(
    { retro: { enabled: false, uniforms: { intensity: 0, distortion: 1 } } },
    at,
  );
  assert.deepEqual(off, at);
});
