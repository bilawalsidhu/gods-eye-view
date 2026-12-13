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
    assert.equal(
      firstCanvas.height,
      0,
      'replaced backing canvas height zeroed',
    );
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
    assert.equal(
      atlas.ensureCanvas(),
      rebuilt,
      'subsequent call reuses canvas',
    );
  } finally {
    if (savedOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = savedOffscreen;
  }
});

test('100-icon burst repacks once (1 clear, 100 blits, 1 version), appends incrementally, and recovers cleanly on overflow failure', () => {
  const savedOffscreen = globalThis.OffscreenCanvas;
  const savedImage = globalThis.Image;
  const warn = console.warn;
  console.warn = () => {};
  let clears = 0;
  let draws = 0;
  let canvases = 0;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      canvases += 1;
    }
    getContext() {
      return {
        clearRect() {
          clears += 1;
        },
        drawImage() {
          draws += 1;
        },
      };
    }
  };
  const pending = [];
  globalThis.Image = class {
    set src(url) {
      this.url = url;
      pending.push(this);
    }
  };
  try {
    // 1. Synchronous burst of 100 distinct inserts: synchronous readiness, 1 version, 1 clear, 100 blits.
    const atlas = createAtlas();
    const img = {};
    for (let i = 0; i < 100; i++) {
      const slot = atlas.slot(`burst-${i}.png`, 32, img);
      assert.equal(slot, i, 'slot index preserved');
      assert.equal(atlas.ready(slot), true, 'synchronously ready');
    }
    assert.equal(atlas.version, 1, 'burst coalesces to a single version bump');
    assert.equal(clears, 0, 'no clears during burst before canvas read');
    assert.equal(draws, 0, 'no blits during burst before canvas read');
    assert.ok(atlas.ensureCanvas());
    assert.equal(canvases, 1, 'single backing canvas created');
    assert.equal(clears, 1, 'single clear for all 100 icons');
    assert.equal(draws, 100, '100 blits total (not 5,050)');

    // 2. Subsequent incremental inserts append without clearing or re-blitting the first 100 icons.
    for (let i = 100; i < 150; i++) {
      const slot = atlas.slot(`burst-${i}.png`, 32, img);
      assert.equal(slot, i);
      assert.equal(atlas.ready(slot), true);
    }
    assert.equal(atlas.version, 2, 'second batch bumps version once');
    assert.ok(atlas.ensureCanvas());
    assert.equal(clears, 1, 'incremental append performs 0 extra clears');
    assert.equal(draws, 150, 'incremental append blits only the 50 new icons');

    // 3. Async Image.onload burst repacks once on ensureCanvas().
    const asyncAtlas = createAtlas();
    const prevClears = clears;
    const prevDraws = draws;
    for (let i = 0; i < 50; i++) asyncAtlas.slot(`async-${i}.png`, 32);
    assert.equal(pending.length, 50);
    for (const image of pending.splice(0)) image.onload();
    assert.equal(asyncAtlas.version, 1, 'async burst coalesces to 1 version');
    for (let i = 0; i < 50; i++) assert.equal(asyncAtlas.ready(i), true);
    assert.ok(asyncAtlas.ensureCanvas());
    assert.equal(clears - prevClears, 1, 'single clear for 50 async loads');
    assert.equal(draws - prevDraws, 50, '50 blits for 50 async loads');

    // 4. Overflow failure preserves existing slots, rects, canvas, and notifies listeners.
    const fullAtlas = createAtlas();
    const s0 = fullAtlas.slot('huge-0.png', 2048, img);
    assert.equal(fullAtlas.ready(s0), true);
    assert.ok(fullAtlas.ensureCanvas());
    const rect0Before = Array.from(fullAtlas.rects.slice(0, 4));
    const clearsBeforeFail = clears;
    const drawsBeforeFail = draws;
    let notified = 0;
    const off = fullAtlas.onChange(() => notified++);
    const s1 = fullAtlas.slot('huge-1.png', 2048, img);
    off();
    assert.equal(s1, 1);
    assert.equal(fullAtlas.failed(s1), true);
    assert.equal(fullAtlas.ready(s1), false);
    assert.equal(fullAtlas.ready(s0), true);
    assert.deepEqual(Array.from(fullAtlas.rects.slice(0, 4)), rect0Before);
    assert.equal(notified, 1, 'listeners notified on overflow failure');
    assert.equal(clears, clearsBeforeFail, 'no wasted clear on failure');
    assert.equal(draws, drawsBeforeFail, 'no wasted redraw on failure');
    // Subsequent smaller icon still packs cleanly into slot 2.
    const s2 = fullAtlas.slot('small-after-fail.png', 32, img);
    assert.equal(s2, 2);
    assert.equal(fullAtlas.ready(s2), true);
    assert.equal(fullAtlas.failed(s1), true);
  } finally {
    console.warn = warn;
    if (savedOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = savedOffscreen;
    if (savedImage === undefined) delete globalThis.Image;
    else globalThis.Image = savedImage;
  }
});
