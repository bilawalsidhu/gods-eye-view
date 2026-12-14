import test from 'node:test';
import assert from 'node:assert/strict';
import { createAtlas, iconAtlas } from './iconAtlas.js';

test('an atlas slot is one per image and size, and has() agrees with slot()', () => {
  const url = `data:image/svg+xml;charset=utf-8,${'%3Csvg%3E'.repeat(400)}#slots`;
  const other = `${url}-other`;
  assert.equal(iconAtlas.has(url, 20), false);
  const small = iconAtlas.slot(url, 20);
  assert.equal(iconAtlas.has(url, 20), true);
  assert.equal(iconAtlas.slot(url, 20), small, 'the same image and size');
  // A copy of the URL, not the same string, finds it too.
  assert.equal(iconAtlas.slot(url.slice(0), 20), small);
  assert.equal(iconAtlas.has(url, 40), false, 'another size is another slot');
  const large = iconAtlas.slot(url, 40);
  assert.notEqual(large, small);
  assert.equal(iconAtlas.has(url, 40), true);
  assert.equal(
    iconAtlas.has(other, 20),
    false,
    'another image is another slot',
  );
  assert.notEqual(iconAtlas.slot(other, 20), small);
});

test('growing the atlas zeroes its replaced backing canvas, and releaseCanvas/ensureCanvas preserves static slots', () => {
  const savedOffscreen = globalThis.OffscreenCanvas;
  const canvases = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.draws = 0;
      canvases.push(this);
    }
    getContext() {
      return {
        clearRect() {},
        drawImage: () => {
          this.draws += 1;
        },
      };
    }
  };
  try {
    const atlas = createAtlas();
    const img = {};
    // Fill a 1024x1024 canvas with 256px icons (3x3 = 9 fit in 1024; 10th forces 2048).
    for (let i = 0; i < 9; i++) atlas.slot(`icon-${i}.png`, 256, img);
    assert.equal(atlas.width, 1024);
    const firstCanvas = atlas.canvas;
    assert.equal(firstCanvas.width, 1024);

    // 10th icon forces growth to 2048x2048 and zeroes the replaced 1024 canvas.
    const tenth = atlas.slot('icon-9.png', 256, img);
    assert.equal(atlas.width, 2048);
    assert.notEqual(atlas.canvas, firstCanvas);
    assert.equal(firstCanvas.width, 0, 'replaced backing canvas width zeroed');
    assert.equal(firstCanvas.height, 0, 'replaced backing canvas height zeroed');
    assert.equal(atlas.ready(tenth), true);

    // Releasing the backing canvas zeroes it while keeping slots and ready state intact.
    const secondCanvas = atlas.canvas;
    const sizeBefore = atlas.size;
    const versionBefore = atlas.version;
    atlas.releaseCanvas();
    assert.equal(atlas.canvas, null);
    assert.equal(atlas.width, 0);
    assert.equal(atlas.height, 0);
    assert.equal(secondCanvas.width, 0);
    assert.equal(secondCanvas.height, 0);
    assert.equal(atlas.size, sizeBefore);
    assert.equal(atlas.has('icon-0.png', 256), true);
    assert.equal(atlas.slot('icon-0.png', 256), 0, 'no slot thrashing');
    assert.equal(atlas.ready(0), true);
    assert.equal(atlas.ready(tenth), true);

    // ensureCanvas repacks cached entries on demand without notifying listeners.
    let notified = 0;
    const off = atlas.onChange(() => notified++);
    const rebuilt = atlas.ensureCanvas();
    off();
    assert.ok(rebuilt, 'backing canvas recreated on demand');
    assert.equal(atlas.width, 2048);
    assert.equal(rebuilt.draws, 10, 'all 10 cached images redrawn');
    assert.equal(notified, 0, 'ensureCanvas does not re-trigger listeners');
    assert.ok(atlas.version > versionBefore);
    assert.equal(atlas.ensureCanvas(), rebuilt, 'subsequent call reuses canvas');
  } finally {
    if (savedOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = savedOffscreen;
  }
});
