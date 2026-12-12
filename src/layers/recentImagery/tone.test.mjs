import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KNEE,
  TCI_WHITE,
  REFLECTANCE_LUT,
  clippedShare,
  isBrightScene,
  knee,
  paintReflectance,
} from './tone.js';

test('the knee follows the TCI line up to 0.12 reflectance', () => {
  for (const r of [0, 0.03, 0.06, KNEE])
    assert.ok(Math.abs(knee(r) - r / TCI_WHITE) < 1e-12, `at ${r}`);
});

test('above the knee the curve keeps rising and stays below white', () => {
  let last = knee(KNEE);
  for (let r = 0.13; r <= 0.6; r += 0.01) {
    const y = knee(r);
    assert.ok(y > last, `rises at ${r.toFixed(2)}`);
    last = y;
  }
  assert.ok(knee(0.25) < 1, 'TCI white is not white here');
  assert.ok(knee(0.5) < 0.98);
  assert.ok(knee(2) <= 1);
});

test('the lookup table maps band DN like the TCI below the knee', () => {
  assert.equal(REFLECTANCE_LUT.length, 65536);
  assert.equal(REFLECTANCE_LUT[0], 0);
  // ESA's TCI is DN × 0.102: 1000 → 102.
  assert.equal(REFLECTANCE_LUT[1000], 102);
  assert.equal(REFLECTANCE_LUT[1200], 122);
  // TCI clips at 2500; the knee does not.
  assert.ok(REFLECTANCE_LUT[2500] < 230);
  assert.ok(REFLECTANCE_LUT[4000] > REFLECTANCE_LUT[2500]);
});

test('a pixel with no data in any band is not painted', () => {
  const rgba = new Uint8ClampedArray(8);
  const bands = [
    Uint16Array.of(0, 1),
    Uint16Array.of(0, 1),
    Uint16Array.of(0, 1),
  ];
  assert.equal(paintReflectance(bands, 0, rgba, 0), false);
  assert.equal(rgba[3], 0);
  assert.equal(paintReflectance(bands, 1, rgba, 4), true);
  assert.deepEqual([...rgba.subarray(4)], [0, 0, 0, 255]);
});

test('a painted pixel takes each band through the table', () => {
  const rgba = new Uint8ClampedArray(4);
  const bands = [
    Uint16Array.of(3500),
    Uint16Array.of(1000),
    Uint16Array.of(500),
  ];
  assert.equal(paintReflectance(bands, 0, rgba, 0), true);
  assert.deepEqual(
    [...rgba],
    [REFLECTANCE_LUT[3500], REFLECTANCE_LUT[1000], REFLECTANCE_LUT[500], 255],
  );
});

test('the clipped share counts opaque pixels whose brightest channel is at least 250', () => {
  const rgba = Uint8ClampedArray.from([
    ...[255, 200, 100, 255], // clipped red
    ...[100, 100, 100, 255],
    ...[251, 251, 251, 255], // clipped white
    ...[255, 255, 255, 0], // no data
  ]);
  assert.equal(clippedShare(rgba), (2 / 3) * 100);
  assert.equal(clippedShare(Uint8ClampedArray.from([255, 255, 255, 0])), null);
});

test('a scene is bright when its clipped share beats its cloud share by 10 points', () => {
  assert.equal(isBrightScene(37.2, 2.5), true, 'Doha, clear');
  assert.equal(isBrightScene(99.7, 0), true, 'Rub al Khali');
  assert.equal(isBrightScene(63, 55.6), false, 'Black Forest, cloudy');
  assert.equal(isBrightScene(4.6, 0.5), false, 'Black Forest, clear');
  assert.equal(
    isBrightScene(12, null),
    true,
    'an unknown cloud share counts as none',
  );
  assert.equal(isBrightScene(null, 0), false, 'no valid preview pixel');
});
