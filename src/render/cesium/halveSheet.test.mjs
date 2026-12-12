import assert from 'node:assert/strict';
import test from 'node:test';

import { halveRows, halveSheet } from './halveSheet.js';

// RGBA pixels from [r, g, b, a] rows.
const rgba = (rows) => new Uint8ClampedArray(rows.flat(2));

test('a block averages colour by alpha, so transparent black does not darken an edge', () => {
  // One opaque white pixel, one half-transparent white, two transparent black.
  const source = rgba([
    [
      [255, 255, 255, 255],
      [255, 255, 255, 128],
    ],
    [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
  ]);
  const grey = new Uint8Array(2);
  halveRows(source, 2, 1, grey, 0, 2);
  assert.deepEqual([...grey], [255, 96]);
  const colour = new Uint8Array(4);
  halveRows(source, 2, 1, colour, 0, 4);
  assert.deepEqual([...colour], [255, 255, 255, 96]);
});

test('colours mix in proportion to their alpha', () => {
  const source = rgba([
    [
      [200, 0, 40, 255],
      [0, 100, 40, 85],
    ],
    [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
  ]);
  const out = new Uint8Array(4);
  halveRows(source, 2, 1, out, 0, 4);
  // 255/340 of the first and 85/340 of the second.
  assert.deepEqual([...out], [150, 25, 40, 85]);
});

test('a fully transparent block stays transparent black', () => {
  const source = rgba([
    [
      [9, 9, 9, 0],
      [9, 9, 9, 0],
    ],
    [
      [9, 9, 9, 0],
      [9, 9, 9, 0],
    ],
  ]);
  const out = new Uint8Array(2).fill(7);
  halveRows(source, 2, 1, out, 0, 2);
  assert.deepEqual([...out], [0, 0]);
});

test('rows land at their output row', () => {
  const source = rgba([
    [
      [10, 0, 0, 255],
      [10, 0, 0, 255],
      [30, 0, 0, 255],
      [30, 0, 0, 255],
    ],
    [
      [10, 0, 0, 255],
      [10, 0, 0, 255],
      [30, 0, 0, 255],
      [30, 0, 0, 255],
    ],
  ]);
  const out = new Uint8Array(2 * 2 * 2);
  halveRows(source, 4, 1, out, 1, 2);
  assert.deepEqual([...out], [0, 0, 0, 0, 10, 255, 30, 255]);
});

function fakeCanvas(t, pixelOf) {
  const saved = globalThis.OffscreenCanvas;
  const canvases = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      canvases.push(this);
      let top = 0;
      this.g = {
        clearRect() {},
        drawImage: (bitmap, sx, sy) => {
          top = sy;
        },
        getImageData: (x, y, w, h) => {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let row = 0; row < h; row++)
            for (let col = 0; col < w; col++)
              data.set(pixelOf(col, top + row), (row * w + col) * 4);
          return { data };
        },
      };
    }
    getContext() {
      return this.g;
    }
  };
  t.after(() => {
    if (saved === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = saved;
  });
  return canvases;
}

test('a sheet is halved strip by strip and its canvas let go', async (t) => {
  // Each pair of source rows has the pair's number (mod 256) as its red.
  const canvases = fakeCanvas(t, (x, y) => [(y >> 1) & 255, 0, 0, 255]);
  const half = await halveSheet(
    { width: 4, height: 600 },
    { channels: 2, cancelled: () => false },
  );
  assert.deepEqual([half.width, half.height], [2, 300]);
  // Output row r is source rows 2r and 2r + 1, across strip boundaries.
  for (const row of [0, 127, 128, 299])
    assert.equal(half.arrayBufferView[row * 2 * 2], row & 255);
  assert.equal(canvases.length, 1);
  assert.deepEqual([canvases[0].width, canvases[0].height], [0, 0]);
});

test('halving stops when cancelled between strips', async (t) => {
  fakeCanvas(t, () => [0, 0, 0, 255]);
  let asked = 0;
  const half = await halveSheet(
    { width: 4, height: 600 },
    { channels: 2, cancelled: () => ++asked === 1 },
  );
  assert.equal(half, null);
});

test('halving refuses an odd sheet and a browser with no OffscreenCanvas', async (t) => {
  fakeCanvas(t, () => [0, 0, 0, 255]);
  await assert.rejects(
    halveSheet(
      { width: 3, height: 4 },
      { channels: 2, cancelled: () => false },
    ),
    /not even/,
  );
  delete globalThis.OffscreenCanvas;
  await assert.rejects(
    halveSheet(
      { width: 4, height: 4 },
      { channels: 2, cancelled: () => false },
    ),
    /OffscreenCanvas/,
  );
});
