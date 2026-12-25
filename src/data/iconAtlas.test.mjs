import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATLAS_MAX_LOD,
  createAtlas,
  iconAtlas,
  MAX_ICON_SLOTS,
} from './iconAtlas.js';

const GUTTER_PX = 2 ** ATLAS_MAX_LOD;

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
    assert.equal(atlas.version, versionBefore, 'the same pixels, no version');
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

/**
 * A canvas that records what is drawn where: `x,y` → `{ image, paint, size }`,
 * `paint` being the image's `paint` as it was when drawn (its pixels then).
 * Another such canvas drawn into it is a copy of its pixels: of the cell
 * drawn at `sx,sy` (nine arguments, `log.copies`), or of the one cell it
 * holds, one to one (five).
 */
function recordingCanvas(log) {
  const Recording = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.contents = new Map();
      log.canvases += 1;
    }
    getContext() {
      return {
        clearRect: () => {
          log.clears += 1;
          this.contents.clear();
        },
        drawImage: (image, ...at) => {
          if (at.length === 8) {
            const [sx, sy, sw, sh, dx, dy, dw, dh] = at;
            log.copies = (log.copies ?? 0) + 1;
            const cell = image.contents.get(`${sx},${sy}`);
            assert.ok(cell, 'copies a cell drawn there');
            assert.deepEqual([sw, sh, dw, dh], Array(4).fill(cell.size));
            this.contents.set(`${dx},${dy}`, { ...cell });
            return;
          }
          const [x, y, w, h] = at;
          log.draws += 1;
          assert.equal(w, h);
          if (image instanceof Recording) {
            assert.equal(image.contents.size, 1);
            const cell = image.contents.get('0,0');
            assert.equal(cell.size, w, 'drawn one to one');
            assert.equal(image.width, w);
            this.contents.set(`${x},${y}`, { ...cell });
            return;
          }
          this.contents.set(`${x},${y}`, {
            image,
            paint: image.paint,
            size: w,
          });
        },
      };
    }
  };
  return Recording;
}

/** Images that load when the test says: `pending` holds them until then. */
function deferredImages(pending) {
  return class {
    constructor(width) {
      this.size = width;
    }
    set src(url) {
      this.url = url;
      pending.push(this);
    }
  };
}

function withGlobals(globals, run) {
  const saved = {};
  for (const name of Object.keys(globals)) {
    saved[name] = globalThis[name];
    globalThis[name] = globals[name];
  }
  const warn = console.warn;
  console.warn = () => {};
  try {
    run();
  } finally {
    console.warn = warn;
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
  }
}

/** A seeded generator in [0, 1). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Whether images of these sizes fit, largest first on shelves, in a 4096 px
 * square: the atlas always packed every loaded image so, growing up to 4096,
 * and an image arriving that did not fit was left out.
 */
function fitsLargestFirst(sizes) {
  // Count coarsest texels, leaving one clear at the rim and between cells.
  const side = 4096 / GUTTER_PX;
  const cells = sizes
    .map((px) => Math.ceil(px / GUTTER_PX))
    .sort((a, b) => b - a);
  let x = 1;
  let y = 1;
  let shelf = 0;
  for (const cell of cells) {
    if (x + cell >= side) {
      x = 1;
      y += shelf + 1;
      shelf = 0;
    }
    if (y + cell >= side) return false;
    x += cell + 1;
    shelf = Math.max(shelf, cell);
  }
  return true;
}

/** A slot's rectangle, padding and all, lies inside a `size` px canvas. */
function assertCellInside(rects, slot, size) {
  const o = slot * 4;
  const left = rects[o] * size - GUTTER_PX;
  const top = rects[o + 1] * size - GUTTER_PX;
  const right = rects[o + 2] * size + GUTTER_PX;
  const bottom = rects[o + 3] * size + GUTTER_PX;
  assert.ok(left >= 0 && top >= 0, `slot ${slot} starts inside the canvas`);
  assert.ok(right <= size, `slot ${slot} ends inside the canvas width`);
  assert.ok(bottom <= size, `slot ${slot} ends inside the canvas height`);
}

test('all 176 slots fit with a clear texel between even the coarsest filtered cells', () => {
  assert.equal(ATLAS_MAX_LOD, 3);
  assert.equal(MAX_ICON_SLOTS, 176);
  withGlobals({ OffscreenCanvas: recordingCanvas({ canvases: 0 }) }, () => {
    for (const [sizeAt, side] of [
      [() => 64, 1024],
      [(i) => (i < 88 ? 64 : 192), 2048],
      [() => 192, 4096],
      [() => 256, 4096],
      [(i) => 57 + (i % 8), 1024],
    ]) {
      const atlas = createAtlas();
      for (let i = 0; i < MAX_ICON_SLOTS; i++) {
        const slot = atlas.slot(`glyph-${i}`, sizeAt(i), {});
        assert.ok(atlas.ready(slot));
      }
      assert.deepEqual([atlas.width, atlas.height], [side, side]);
      const cells = [];
      for (let i = 0; i < atlas.size; i++) {
        assertCellInside(atlas.rects, i, side);
        const [x, y, u, v] = atlas.rects
          .slice(i * 4, i * 4 + 4)
          .map((uv) => (uv * side) / GUTTER_PX);
        assert.ok(Number.isInteger(x) && Number.isInteger(y));
        // Count every partly covered texel as painted. Bilinear taps can
        // reach one texel beyond that box. Finer levels only widen the gap.
        const right = Math.ceil(u);
        const bottom = Math.ceil(v);
        for (const b of cells)
          assert.ok(right < b.x || b.right < x || bottom < b.y || b.bottom < y);
        cells.push({ x, y, right, bottom });
      }
    }
  });
});

/**
 * A renderer's atlas upload, as `iconSetPrimitive`'s `_syncAtlas` makes it:
 * nothing while the version is the one it holds, else the canvas, then the
 * version, a texture per context and version (copied from the canvas when
 * first made), and the slots' rectangles. Every upload is checked: each
 * ready slot's rectangle holds that slot's image in the texture, and a
 * version's texture holds the same in every context.
 */
function uploads(atlas, imageOfSlot) {
  const textures = new Map();
  // Every version's image as first uploaded, kept past releases.
  const versions = new Map();
  const made = { count: 0 };
  const contexts = new Map();
  function check(texture, rects) {
    let ready = 0;
    for (let slot = 0; slot < atlas.size; slot++) {
      const o = slot * 4;
      if (!(rects[o + 2] > 0)) continue;
      ready += 1;
      const x = rects[o] * texture.size;
      const y = rects[o + 1] * texture.size;
      const drawnThere = texture.contents.get(`${x},${y}`);
      assert.ok(drawnThere, `slot ${slot} is drawn where its rectangle is`);
      assertCellInside(rects, slot, texture.size);
      assert.equal(drawnThere.image, imageOfSlot(slot));
      assert.equal((rects[o + 2] - rects[o]) * texture.size, drawnThere.size);
      assert.equal(
        (rects[o + 3] - rects[o + 1]) * texture.size,
        drawnThere.size,
      );
    }
    // Nothing else is drawn, and nothing drawn overlaps.
    assert.equal(texture.contents.size, ready);
    const cells = [...texture.contents].map(([at, { size }]) => {
      const [x, y] = at.split(',').map(Number);
      return { x, y, size };
    });
    for (let i = 0; i < cells.length; i++)
      for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i];
        const b = cells[j];
        assert.ok(
          a.x + a.size <= b.x ||
            b.x + b.size <= a.x ||
            a.y + a.size <= b.y ||
            b.y + b.size <= a.y,
          'packed images do not overlap',
        );
      }
  }
  return {
    made,
    /** Draw a frame in `context`. */
    sync(context) {
      const held = contexts.get(context) ?? { version: -1 };
      if (atlas.version === held.version) return;
      const canvas = atlas.ensureCanvas();
      if (!canvas) return;
      const version = atlas.version;
      const key = `${context}|${version}`;
      let texture = textures.get(key);
      if (!texture) {
        texture = { contents: new Map(canvas.contents), size: canvas.width };
        textures.set(key, texture);
        made.count += 1;
        if (versions.has(version))
          assert.deepEqual(
            texture,
            versions.get(version),
            'a version is one image, drawn again after a release or not',
          );
        else versions.set(version, texture);
      }
      contexts.set(context, { version });
      check(texture, atlas.rects);
    },
    /** Every renderer lets the atlas go (its textures with it). */
    releaseAll() {
      contexts.clear();
      textures.clear();
      atlas.releaseCanvas();
    },
    /** Every renderer holds the current version: the canvas goes. */
    releaseCanvas() {
      atlas.releaseCanvas();
    },
  };
}

test('a burst of loads draws the canvas once when read: one clear, one draw an image, one version, one upload', () => {
  const log = { canvases: 0, clears: 0, draws: 0 };
  const pending = [];
  withGlobals(
    {
      OffscreenCanvas: recordingCanvas(log),
      Image: deferredImages(pending),
    },
    () => {
      const atlas = createAtlas();
      for (let i = 0; i < 150; i++)
        assert.equal(atlas.slot(`burst-${i}.png`, 32), i);
      const images = pending.splice(0);
      const gl = uploads(atlas, (slot) => images[slot]);
      let told = 0;
      atlas.onChange(() => told++);
      for (let i = 0; i < 100; i++) {
        images[i].onload();
        assert.equal(atlas.ready(i), true, 'ready as soon as placed');
      }
      assert.equal(told, 100, 'every load is told');
      assert.equal(atlas.version, 1, 'one version for the burst');
      assert.equal(log.draws, 0, 'nothing drawn before the canvas is read');
      gl.sync('a');
      assert.deepEqual(log, { canvases: 1, clears: 1, draws: 100 });
      assert.equal(gl.made.count, 1);

      // More images: drawn after those already there, nothing cleared.
      for (let i = 100; i < 150; i++) images[i].onload();
      assert.equal(atlas.version, 2);
      gl.sync('a');
      assert.deepEqual(log, { canvases: 1, clears: 1, draws: 150 });
      assert.equal(gl.made.count, 2);
    },
  );
});

test('a source the caller gives is drawn as it is when given: painting over it after does not change the atlas', () => {
  const log = { canvases: 0, clears: 0, draws: 0 };
  const pending = [];
  withGlobals(
    {
      OffscreenCanvas: recordingCanvas(log),
      Image: deferredImages(pending),
    },
    () => {
      const atlas = createAtlas();
      const sources = [];
      const gl = uploads(atlas, (slot) => sources[slot]);
      // A keyed canvas painted red, given, then cleared before any frame.
      const canvas = { paint: 'red' };
      sources[0] = canvas;
      atlas.slot('keyed:glyph', 32, canvas);
      assert.equal(log.draws, 1, 'drawn when given');
      canvas.paint = 'clear';
      const at = (slot) => {
        const o = slot * 4;
        const drawnIn = atlas.ensureCanvas();
        return drawnIn.contents.get(
          `${atlas.rects[o] * drawnIn.width},${atlas.rects[o + 1] * drawnIn.width}`,
        );
      };
      assert.equal(at(0).paint, 'red', 'the pixels it had when given');
      gl.sync('a');

      // Given in a burst, each is drawn when given and keeps its pixels;
      // the renderer still uploads once.
      const made = gl.made.count;
      for (let i = 1; i <= 20; i++) {
        sources[i] = { paint: `glyph-${i}` };
        atlas.slot(`keyed:${i}`, 24, sources[i]);
        sources[i].paint = 'repainted';
      }
      assert.equal(log.clears, 1, 'drawn after the last, nothing cleared');
      for (let i = 1; i <= 20; i++) assert.equal(at(i).paint, `glyph-${i}`);
      gl.sync('a');
      assert.equal(gl.made.count, made + 1);

      // An image loading meanwhile still waits for the read, and a source
      // given after it draws it too: one draw each, and one version for both,
      // bumped by the load before either is drawn.
      atlas.slot('loaded.png', 24);
      const [loaded] = pending.splice(0);
      sources[21] = loaded;
      const before = atlas.version;
      loaded.onload();
      assert.equal(atlas.version, before + 1);
      const draws = log.draws;
      const version = atlas.version;
      sources[22] = { paint: 'late' };
      atlas.slot('keyed:late', 24, sources[22]);
      sources[22].paint = 'repainted';
      assert.equal(log.draws - draws, 2);
      assert.equal(atlas.version, version);
      assert.equal(at(22).paint, 'late');
      gl.sync('a');
    },
  );
});

test('a released canvas is drawn again pixel for pixel, a painted-over source as given: no new version, one copy each kept, the same after a new layout', () => {
  const log = { canvases: 0, clears: 0, draws: 0 };
  const pending = [];
  withGlobals(
    {
      OffscreenCanvas: recordingCanvas(log),
      Image: deferredImages(pending),
    },
    () => {
      const atlas = createAtlas();
      const sources = [];
      const gl = uploads(atlas, (slot) => sources[slot]);
      // One scratch canvas painted, given and painted over for each key, and
      // loaded images among them.
      const scratch = { paint: '' };
      for (let i = 0; i < 6; i++) {
        if (i % 2 === 0) {
          scratch.paint = `glyph-${i}`;
          sources[atlas.slot(`keyed:${i}`, 40 + i, scratch)] = scratch;
          scratch.paint = 'painted over';
        } else {
          atlas.slot(`loaded-${i}.png`, 40 + i);
          const [image] = pending.splice(0);
          sources[i] = image;
          image.onload();
        }
      }
      assert.equal(log.copies, 3, 'a copy of each given source, once');
      const canvasesBefore = log.canvases;
      gl.sync('a');
      gl.sync('b');
      const before = new Map(atlas.ensureCanvas().contents);
      for (let i = 0; i < 6; i += 2) {
        const o = i * 4;
        const at = `${atlas.rects[o] * atlas.width},${atlas.rects[o + 1] * atlas.width}`;
        assert.equal(before.get(at).paint, `glyph-${i}`, 'as given');
      }
      const version = atlas.version;
      let told = 0;
      atlas.onChange(() => told++);
      const made = gl.made.count;
      for (let round = 0; round < 3; round++) {
        atlas.releaseCanvas();
        assert.equal(atlas.canvas, null);
        const again = atlas.ensureCanvas();
        assert.deepEqual(again.contents, before, 'the same pixels');
        assert.equal(atlas.version, version, 'no new version');
        // A context new to the atlas uploads that version once, the same.
        gl.sync(`new-${round}`);
        gl.sync('a');
        gl.sync('b');
      }
      assert.equal(gl.made.count, made + 3);
      assert.equal(told, 0);
      assert.equal(log.copies, 3, 'nothing copied again');
      assert.equal(log.canvases, canvasesBefore + 3, 'one canvas a round');

      // Laid out again (grown) while released: given sources as given.
      atlas.releaseCanvas();
      const big = { paint: 'big' };
      sources[6] = big;
      atlas.slot('keyed:big', 1000, big);
      assert.equal(atlas.width, 2048);
      assert.equal(atlas.version, version + 1, 'one version for the change');
      for (let i = 0; i < 6; i += 2) {
        const o = i * 4;
        const drawnIn = atlas.ensureCanvas();
        const at = `${atlas.rects[o] * drawnIn.width},${atlas.rects[o + 1] * drawnIn.width}`;
        assert.equal(drawnIn.contents.get(at).paint, `glyph-${i}`);
      }
      gl.sync('a');
      gl.sync('b');
      assert.equal(gl.made.count, made + 5, 'each context uploads it once');
    },
  );
});

test('mixed sizes: placed after the last image while they fit, laid out again (and grown) when not, every upload matching its rectangles', () => {
  const log = { canvases: 0, clears: 0, draws: 0 };
  withGlobals({ OffscreenCanvas: recordingCanvas(log) }, () => {
    const atlas = createAtlas();
    const images = [];
    const gl = uploads(atlas, (slot) => images[slot]);
    const add = (px) => {
      const image = { px };
      images.push(image);
      return atlas.slot(`mixed-${images.length}.png`, px, image);
    };
    // Small first, so the next large one does not fit the shelf left.
    for (const px of [16, 48, 24, 64, 32]) add(px);
    gl.sync('a');
    assert.equal(log.clears, 1);
    for (let i = 0; i < 8; i++) add(300);
    gl.sync('a');
    assert.equal(log.clears, 1, 'still after the last image: no redraw');
    assert.equal(atlas.width, 1024);
    // A ninth 300 px image has no shelf left after the small ones', but
    // every image laid out again, largest first, fits the same size.
    add(300);
    assert.equal(atlas.width, 1024);
    gl.sync('a');
    assert.equal(log.clears, 2, 'laid out again, drawn again');
    // Past what 1024 px holds: grown, laid out again.
    for (let i = 0; i < 8; i++) add(200);
    gl.sync('a');
    assert.equal(atlas.width, 2048);
    for (let slot = 0; slot < images.length; slot++)
      assert.equal(atlas.ready(slot), true);
  });
});

test('a released canvas is drawn whole again when read, an image arriving meanwhile with it', () => {
  const log = { canvases: 0, clears: 0, draws: 0 };
  const pending = [];
  withGlobals(
    {
      OffscreenCanvas: recordingCanvas(log),
      Image: deferredImages(pending),
    },
    () => {
      const atlas = createAtlas();
      const images = [];
      const gl = uploads(atlas, (slot) => images[slot]);
      for (let i = 0; i < 4; i++) {
        images.push({ i });
        atlas.slot(`kept-${i}.png`, 40, images[i]);
      }
      gl.sync('a');
      const first = atlas.canvas;
      gl.releaseAll();
      assert.equal(atlas.canvas, null);
      assert.equal(first.width, 0, 'released canvas zeroed');
      atlas.slot('late.png', 40);
      const [late] = pending.splice(0);
      images.push(late);
      const versionBefore = atlas.version;
      late.onload();
      assert.ok(atlas.version > versionBefore);
      assert.equal(atlas.ready(4), true);
      const drawsBefore = log.draws;
      gl.sync('a');
      assert.equal(log.draws - drawsBefore, 5, 'all five drawn again');
      assert.notEqual(atlas.canvas, first);
      // Released with nothing arriving: drawn again on the next read, at the
      // same version (the same pixels).
      gl.releaseAll();
      const version = atlas.version;
      gl.sync('b');
      assert.equal(atlas.version, version);
      assert.equal(log.draws - drawsBefore, 10);
    },
  );
});

test('random loads, failures, releases and two contexts: every upload matches its rectangles, and which images have room is what packing them all decides', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const log = { canvases: 0, clears: 0, draws: 0 };
    const pending = [];
    withGlobals(
      {
        OffscreenCanvas: recordingCanvas(log),
        Image: deferredImages(pending),
      },
      () => {
        const next = random(seed);
        const atlas = createAtlas();
        const images = [];
        const gl = uploads(atlas, (slot) => images[slot]);
        const loadedSizes = [];
        let told = 0;
        atlas.onChange(() => told++);
        const arrive = (slot, px) => {
          const fits = fitsLargestFirst([...loadedSizes, px]);
          if (fits) loadedSizes.push(px);
          return fits;
        };
        const waiting = [];
        for (let step = 0; step < 400 && atlas.size < 176; step++) {
          const r = next();
          // Mostly small icons, some large, a few past the start size.
          const px =
            next() < 0.7
              ? 8 + Math.floor(next() * 120)
              : next() < 0.9
                ? 128 + Math.floor(next() * 400)
                : 900 + Math.floor(next() * 400);
          if (r < 0.35) {
            const image = { px };
            const slot = atlas.slot(`r${seed}-${step}.png`, px, image);
            images[slot] = image;
            const fits = arrive(slot, px);
            assert.equal(atlas.ready(slot), fits, `seed ${seed} step ${step}`);
            assert.equal(atlas.failed(slot), !fits);
          } else if (r < 0.55) {
            const slot = atlas.slot(`r${seed}-${step}.png`, px);
            const [image] = pending.splice(0);
            images[slot] = image;
            waiting.push({ slot, px, image });
          } else if (r < 0.7 && waiting.length > 0) {
            const at = Math.floor(next() * waiting.length);
            const [{ slot, px, image }] = waiting.splice(at, 1);
            const before = told;
            if (next() < 0.1) {
              image.onerror();
              assert.equal(atlas.failed(slot), true);
            } else {
              image.onload();
              const fits = arrive(slot, px);
              assert.equal(atlas.ready(slot), fits);
              assert.equal(atlas.failed(slot), !fits);
            }
            assert.equal(told, before + 1);
          } else if (r < 0.8) gl.sync('a');
          else if (r < 0.92) gl.sync('b');
          else if (r < 0.97) gl.releaseCanvas();
          else gl.releaseAll();
        }
        gl.sync('a');
        gl.sync('b');
        assert.ok(
          loadedSizes.length < atlas.size,
          'some images had no room, so the largest size was reached',
        );
      },
    );
  }
});

test('which images have room at the largest size is what packing every image largest first decides, whatever order they arrive in', () => {
  withGlobals({ OffscreenCanvas: recordingCanvas({ canvases: 0 }) }, () => {
    // This order fits after the last image at 4096 px where packing them all,
    // largest first, does not: the atlas leaves it out, as it always did.
    const order = [
      878, 634, 990, 701, 250, 22, 78, 110, 780, 292, 702, 316, 800, 238, 617,
      784, 714, 280, 61, 964, 989, 613, 309, 300, 698, 252, 23, 268, 79, 311,
      144, 400, 316, 62, 874, 1017, 700, 543, 48, 985, 282, 24, 1003, 258,
    ];
    const next = random(7);
    const orders = [order];
    for (let trial = 0; trial < 300; trial++)
      orders.push(
        Array.from({ length: 60 }, () =>
          Math.floor(next() < 0.5 ? 200 + next() * 900 : 20 + next() * 300),
        ),
      );
    for (const sizes of orders) {
      const atlas = createAtlas();
      const loaded = [];
      sizes.forEach((px, i) => {
        const slot = atlas.slot(`order-${i}.png`, px, {});
        const fits = fitsLargestFirst([...loaded, px]);
        if (fits) loaded.push(px);
        assert.equal(atlas.ready(slot), fits, `${px} px, ${i}th of ${sizes}`);
      });
    }
  });
});

test('every image, padding and all, lies inside the canvas: exact fits stay at their size, one pixel over grows it (or has no room at the largest)', () => {
  withGlobals({ OffscreenCanvas: recordingCanvas({ canvases: 0 }) }, () => {
    const allInside = (atlas) => {
      const size = atlas.ensureCanvas().width;
      assert.equal(size, atlas.width);
      for (let slot = 0; slot < atlas.size; slot++)
        if (atlas.ready(slot)) assertCellInside(atlas.rects, slot, size);
    };
    const cell = 2 * GUTTER_PX;
    for (const size of [1024, 2048, 4096]) {
      // One image whose cell is the whole canvas, then one a pixel wider.
      const whole = createAtlas();
      const fits = whole.slot('whole.png', size - cell, {});
      assert.equal(whole.ready(fits), true);
      assert.equal(whole.width, size, `${size}: exact fit`);
      allInside(whole);
      const over = createAtlas();
      const wider = over.slot('wider.png', size - cell + 1, {});
      if (size < 4096) {
        assert.equal(over.ready(wider), true);
        assert.equal(over.width, size * 2, `${size}: one pixel over grows`);
        allInside(over);
      } else {
        assert.equal(over.ready(wider), false, 'no room at the largest');
        assert.equal(over.failed(wider), true);
      }

      // Four by four. Enlarge the first cell by the three shared gutters
      // to fill the first shelf's width and the four shelves' height exactly.
      const grid = createAtlas();
      const quarter = size / 4 - cell;
      const larger = quarter + 3 * GUTTER_PX;
      grid.slot('grid-0.png', larger, {});
      for (let i = 1; i < 16; i++) grid.slot(`grid-${i}.png`, quarter, {});
      for (let slot = 0; slot < grid.size; slot++)
        assert.equal(grid.ready(slot), true, `${size}: grid image ${slot}`);
      assert.equal(grid.width, size, `${size}: the grid fits exactly`);
      allInside(grid);
      // One pixel wider than the room left on the shorter shelves.
      const extra = grid.slot('grid-extra.png', 2 * GUTTER_PX + 1, {});
      if (size < 4096) {
        assert.equal(grid.ready(extra), true);
        assert.equal(grid.width, size * 2, `${size}: past the grid grows`);
      } else assert.equal(grid.ready(extra), false, 'no room at the largest');
      allInside(grid);

      // One pixel wider on the first shelf forces its last image down.
      const shelf = createAtlas();
      shelf.slot('shelf-0.png', larger + 1, {});
      for (let i = 1; i < 3; i++) shelf.slot(`shelf-${i}.png`, quarter, {});
      const last = shelf.slot('shelf-last.png', quarter, {});
      assert.equal(shelf.ready(last), true);
      assert.ok(shelf.rects[last * 4 + 1] > shelf.rects[1]);
      allInside(shelf);
    }
  });
});
