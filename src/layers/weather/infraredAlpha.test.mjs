import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInfraredAlpha,
  INFRARED_ALPHA_T0,
  INFRARED_ALPHA_T1,
} from './infraredAlpha.js';

test('filtered infrared preserves RGB, scales existing alpha, and crosses half opacity at the 0.55 linear cut', () => {
  const bytes = new Uint8ClampedArray([
    0, 0, 0, 255, 168, 12, 50, 255, 12, 194, 50, 200, 12, 50, 217, 128, 255,
    255, 255, 0,
  ]);
  const result = applyInfraredAlpha(bytes.slice());
  for (let i = 0; i < bytes.length; i += 4)
    assert.deepEqual(result.slice(i, i + 3), bytes.slice(i, i + 3));
  assert.deepEqual(
    [result[3], result[7], result[11], result[15], result[19]],
    [0, 0, 98, 128, 0],
  );
  // The 0.55 linear cut falls between byte values 194 and 195.
  assert.ok((194 / 255) ** 2.2 < 0.55);
  assert.ok((195 / 255) ** 2.2 > 0.55);
  const ramp = [];
  for (let value = 0; value < 256; value++) {
    ramp.push(
      applyInfraredAlpha(new Uint8ClampedArray([value, value, value, 255]))[3],
    );
  }
  assert.ok(ramp[194] < 127.5 && ramp[195] > 127.5);
  assert.ok(ramp.every((value, i) => !i || value >= ramp[i - 1]));
  assert.ok(Math.max(...ramp.slice(1).map((v, i) => v - ramp[i])) <= 8);
  assert.ok(
    Math.abs(
      (0.55 - INFRARED_ALPHA_T0) / (INFRARED_ALPHA_T1 - INFRARED_ALPHA_T0) -
        0.5,
    ) < 1e-12,
  );
});

test('filter strength interpolates between the full infrared image and the cloud key', () => {
  const pixels = new Uint8ClampedArray([
    0, 0, 0, 255, 194, 0, 0, 200, 12, 50, 217, 128,
  ]);
  assert.deepEqual([...applyInfraredAlpha(pixels.slice(), 0)], [...pixels]);
  assert.deepEqual(
    applyInfraredAlpha(pixels.slice(), 100),
    applyInfraredAlpha(pixels.slice()),
  );
  assert.deepEqual(
    [...applyInfraredAlpha(pixels.slice(), 50)],
    [0, 0, 0, 128, 194, 0, 0, 149, 12, 50, 217, 128],
  );
});

test('full infrared preserves every channel including partial and zero alpha', () => {
  const pixels = new Uint8ClampedArray([
    12, 50, 194, 80, 0, 0, 0, 255, 255, 200, 0, 0,
  ]);
  assert.deepEqual(applyInfraredAlpha(pixels.slice(), 0), pixels);
});

test('the lookup table gives the per-pixel curve byte for byte, in place', () => {
  // The transfer as it was written per pixel, before the table.
  const perPixel = (rgba, amount) => {
    const out = new Uint8ClampedArray(rgba);
    for (let i = 0; i < out.length; i += 4) {
      const linearMax =
        (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) / 255) ** 2.2;
      const t = Math.max(
        0,
        Math.min(
          1,
          (linearMax - INFRARED_ALPHA_T0) /
            (INFRARED_ALPHA_T1 - INFRARED_ALPHA_T0),
        ),
      );
      out[i + 3] = rgba[i + 3] * (1 - amount + t * t * (3 - 2 * t) * amount);
    }
    return out;
  };
  // Every brightest-channel value in each channel, against a spread of alphas.
  const bytes = [];
  for (let value = 0; value < 256; value++)
    for (const alpha of [0, 1, 37, 128, 200, 254, 255]) {
      bytes.push(value, 0, 0, alpha);
      bytes.push(value >> 1, value, 0, alpha);
      bytes.push(0, value >> 2, value, alpha);
    }
  const source = new Uint8ClampedArray(bytes);
  for (const [strength, amount] of [
    [1, 0.01],
    [33, 0.33],
    [50, 0.5],
    [99, 0.99],
    [100, 1],
    [101, 1],
    [Infinity, 1],
    [-Infinity, 1],
    [Number.NaN, 1],
    [null, 1],
    [undefined, 1],
    ['50', 1],
  ]) {
    const pixels = source.slice();
    assert.equal(applyInfraredAlpha(pixels, strength), pixels);
    assert.deepEqual(pixels, perPixel(source, amount), `strength ${strength}`);
  }
  for (const strength of [0, -5]) {
    const pixels = source.slice();
    assert.deepEqual(applyInfraredAlpha(pixels, strength), source);
  }
});

test('the table built once gives the table built per call byte for byte, at every strength', () => {
  // The transfer as it was written with a table built on every call.
  const tablePerCall = (pixels, strength) => {
    const amount = Number.isFinite(strength)
      ? Math.max(0, Math.min(100, strength)) / 100
      : 1;
    if (amount === 0) return pixels;
    const scale = new Float64Array(256);
    for (let value = 0; value < 256; value++) {
      const linearMax = (value / 255) ** 2.2;
      const t = Math.max(
        0,
        Math.min(
          1,
          (linearMax - INFRARED_ALPHA_T0) /
            (INFRARED_ALPHA_T1 - INFRARED_ALPHA_T0),
        ),
      );
      scale[value] = 1 - amount + t * t * (3 - 2 * t) * amount;
    }
    for (let i = 0; i < pixels.length; i += 4)
      pixels[i + 3] *= scale[Math.max(pixels[i], pixels[i + 1], pixels[i + 2])];
    return pixels;
  };
  // Every brightest-channel byte against every alpha, translucent and clear
  // included, with the brightest byte in each channel in turn.
  const bytes = new Uint8ClampedArray(256 * 256 * 3 * 4);
  let at = 0;
  for (let value = 0; value < 256; value++)
    for (let alpha = 0; alpha < 256; alpha++) {
      bytes.set([value, value >> 1, value >> 3, alpha], at);
      bytes.set([value >> 2, value, value >> 1, alpha], at + 4);
      bytes.set([0, value >> 1, value, alpha], at + 8);
      at += 12;
    }
  const strengths = [];
  for (let strength = 0; strength <= 100; strength++) strengths.push(strength);
  strengths.push(0.5, 12.5, 33.3, 66.7, 99.9, -5, 150, NaN, undefined, '40');
  // Changing strength, and going back to one, reads a fresh table each time.
  for (const strength of [...strengths, ...strengths.reverse(), 50, 50, 100]) {
    const pixels = bytes.slice();
    const expected = tablePerCall(bytes.slice(), strength);
    assert.equal(applyInfraredAlpha(pixels, strength), pixels);
    assert.ok(
      pixels.every((byte, i) => byte === expected[i]),
      `strength ${strength}`,
    );
  }
});
