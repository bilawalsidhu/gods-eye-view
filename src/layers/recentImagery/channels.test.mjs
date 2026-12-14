import test from 'node:test';
import assert from 'node:assert/strict';
import { channelPixels } from './channels.js';

const pixels = (...values) => new Uint8ClampedArray(values);

test('grey r copies red into all channels', () => {
  const rgba = pixels(200, 10, 30, 255, 7, 90, 9, 255);
  channelPixels({ grey: 'r' }, rgba);
  assert.deepEqual([...rgba], [200, 200, 200, 255, 7, 7, 7, 255]);
  const green = pixels(200, 10, 30, 255);
  channelPixels({ grey: 'g' }, green);
  assert.deepEqual([...green], [10, 10, 10, 255]);
});

test('ratio maps equal channels to 128', () => {
  const rgba = pixels(90, 90, 0, 255, 255, 63, 0, 255, 63, 255, 0, 255);
  channelPixels({ ratio: ['r', 'g'] }, rgba);
  // log2(256 / 64) = 2 → 128 + 128 clamps to 255; the inverse to 0.
  assert.deepEqual([...rgba], [128, 128, 128, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
});

test('transparent pixels stay transparent', () => {
  const rgba = pixels(200, 10, 30, 0);
  channelPixels({ grey: 'r' }, rgba);
  assert.deepEqual([...rgba], [200, 10, 30, 0]);
});
