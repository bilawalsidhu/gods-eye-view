import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { iconAtlas, MAX_ICON_SLOTS } from '../../data/iconAtlas.js';
import {
  ATLAS_STEM_STEPS,
  ATLAS_STEM_STEP_UNITS,
  atlasGlowStemSvg,
  atlasSpriteSize,
  atlasUpAxis,
} from '../../data/atlasMarkers.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

/**
 * A browser's image loading, by hand: an `Image` whose load the test settles
 * when it chooses (a cold SVG data URL decodes a frame or two after it is
 * asked for), and a canvas for the atlas to pack into.
 */
function fakeBrowserImages() {
  const before = {
    Image: globalThis.Image,
    OffscreenCanvas: globalThis.OffscreenCanvas,
  };
  const loading = [];
  globalThis.Image = class {
    set src(url) {
      this.url = url;
      loading.push(this);
    }
  };
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { clearRect() {}, drawImage() {} };
    }
  };
  return {
    /** How many images are still decoding. */
    get pending() {
      return loading.length;
    },
    /** Finish decoding the oldest `count` images (all of them by default). */
    decode(count = loading.length) {
      for (const image of loading.splice(0, count)) image.onload();
    },
    /** Fail the oldest image. */
    fail() {
      loading.shift().onerror();
    },
    restore() {
      Object.assign(globalThis, before);
    },
  };
}

const AT = Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 2);
const ACCENT = '#ff6f91';
const WIDTH_PX = 24;

/** An Atlas glow head on a stem of `step` baked lengths, as a layer draws it. */
function stemmed(id, step, color = ACCENT) {
  const sprite = atlasGlowStemSvg({
    color,
    stemUnits: step * ATLAS_STEM_STEP_UNITS,
    pip: true,
  });
  return {
    id,
    pos: { x: AT.x, y: AT.y, z: AT.z },
    image: sprite.image,
    size: atlasSpriteSize(sprite, WIDTH_PX),
    rotationMode: 'axis',
    alignedAxis: atlasUpAxis(-97.74, 30.27),
  };
}

function gpuSet(id) {
  const part = createCesiumDraw({
    scene: fakeDrawScene(),
    report: (error) => assert.fail(error),
  });
  const set = part.port.icons({ id });
  return { set, record: () => part.sets.get(id) };
}

/** Whether every row draws an image that is packed in the atlas. */
function allDrawn(rowsOf) {
  for (let row = 0; row < rowsOf.count; row++)
    if (!iconAtlas.ready(rowsOf.imageFar(row))) return false;
  return rowsOf.count > 0;
}

test('a row stepping onto an image still decoding keeps drawing the one it drew', () => {
  const images = fakeBrowserImages();
  try {
    const { set, record } = gpuSet('hold:step');
    const ids = ['a', 'b', 'c'];
    set.set(ids.map((id) => stemmed(id, 3)));
    const rowsOf = record().gpu.set;
    assert.equal(rowsOf.count, 3, 'drawn on the GPU');
    images.decode();
    assert.ok(allDrawn(rowsOf), 'the first sprite is packed');
    const before = rowsOf.imageFar(0);
    const sizeOf = (row) => [rowsOf.width(row), rowsOf.height(row)];
    const sizeBefore = sizeOf(0);

    // A wheel detent: every marker steps onto a length never drawn before.
    const next = ids.map((id) => stemmed(id, 4));
    set.upsert(next);
    assert.equal(images.pending, 1, 'the new length is still decoding');
    assert.ok(allDrawn(rowsOf), 'no marker blanks while it decodes');
    assert.equal(rowsOf.imageFar(0), before, 'each keeps the sprite it drew');
    assert.deepEqual(sizeOf(0), sizeBefore, 'at the size it drew it');
    assert.equal(record().gpu.imageState(), 'loading', 'not yet settled');

    images.decode();
    assert.ok(allDrawn(rowsOf), 'drawn once it is packed');
    assert.notEqual(rowsOf.imageFar(0), before, 'now the new sprite');
    assert.deepEqual(sizeOf(0), [...next[0].size], 'at its own size');
    assert.equal(record().gpu.imageState(), 'settled');
    set.dispose();
  } finally {
    images.restore();
  }
});

test('a stem easing through a cold ladder never blanks and follows each length as it packs', () => {
  const images = fakeBrowserImages();
  try {
    const { set, record } = gpuSet('hold:ladder');
    const color = '#7d8fb3';
    const ids = Array.from({ length: 40 }, (_, i) => `m${i}`);
    set.set(ids.map((id) => stemmed(id, 0, color)));
    const rowsOf = record().gpu.set;
    images.decode();
    assert.ok(allDrawn(rowsOf));
    const slotAt = (step) => {
      const sprite = atlasGlowStemSvg({
        color,
        stemUnits: step * ATLAS_STEM_STEP_UNITS,
        pip: true,
      });
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sprite.image.svg)}`;
      const px = Math.min(256, 2 * sprite.heightUnits);
      assert.ok(iconAtlas.has(url, px), `length ${step} has a slot`);
      return iconAtlas.slot(url, px);
    };
    // One new length a frame, each decoding two frames after it is asked for.
    for (let step = 1; step <= ATLAS_STEM_STEPS; step++) {
      set.upsert(ids.map((id) => stemmed(id, step, color)));
      assert.ok(allDrawn(rowsOf), `no marker blanks stepping onto ${step}`);
      if (step >= 3) {
        images.decode(1);
        assert.ok(allDrawn(rowsOf), `nor when ${step - 2} packs`);
        assert.equal(
          rowsOf.imageFar(0),
          slotAt(step - 2),
          'the stem follows the newest length that has packed',
        );
      }
    }
    images.decode();
    assert.equal(images.pending, 0);
    for (let row = 0; row < rowsOf.count; row++)
      assert.equal(rowsOf.imageFar(row), slotAt(ATLAS_STEM_STEPS));
    assert.equal(record().gpu.imageState(), 'settled');
    // The ladder is one image a length: no slot is spent on the hand-over.
    assert.ok(iconAtlas.size <= 2 + (ATLAS_STEM_STEPS + 1));
    assert.ok(iconAtlas.size < MAX_ICON_SLOTS);
    set.dispose();
  } finally {
    images.restore();
  }
});

test('a held row takes an image that failed to load, and one removed is forgotten', () => {
  const images = fakeBrowserImages();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { set, record } = gpuSet('hold:fail');
    const color = '#33aa77';
    set.set([stemmed('a', 1, color), stemmed('b', 1, color)]);
    const rowsOf = record().gpu.set;
    images.decode();
    set.upsert([stemmed('a', 2, color), stemmed('b', 2, color)]);
    set.remove(['b']);
    assert.ok(allDrawn(rowsOf), 'held while it loads');
    images.fail();
    // As a row whose image fails always has: it draws nothing, and says so.
    assert.equal(rowsOf.count, 1);
    assert.ok(iconAtlas.failed(rowsOf.imageFar(0)));
    assert.equal(record().gpu.imageState(), 'failed');
    set.dispose();
  } finally {
    console.warn = warn;
    images.restore();
  }
});

test('a held row stays turned as its image is, until the flat one it steps onto packs', () => {
  const images = fakeBrowserImages();
  try {
    const { set, record } = gpuSet('hold:turn');
    const color = '#c08a2e';
    set.set([stemmed('a', 1, color)]);
    const rowsOf = record().gpu.set;
    images.decode();
    const axis = { ...rowsOf.axis(0) };
    assert.ok(
      Math.hypot(axis.x, axis.y, axis.z) > 0.99,
      'turned along its axis',
    );
    // The stem reaches the ground: a flat head, drawn upright.
    const flat = { ...stemmed('a', 0, color) };
    delete flat.rotationMode;
    delete flat.alignedAxis;
    set.upsert([flat]);
    assert.equal(images.pending, 1);
    assert.deepEqual(
      { ...rowsOf.axis(0) },
      axis,
      'the stem it still draws keeps its lean',
    );
    images.decode();
    assert.deepEqual(
      { ...rowsOf.axis(0) },
      { x: 0, y: 0, z: 0 },
      'upright with the flat head',
    );
    assert.deepEqual([rowsOf.width(0), rowsOf.height(0)], [WIDTH_PX, WIDTH_PX]);
    set.dispose();
  } finally {
    images.restore();
  }
});

test('disposing a GPU icon set with a pending replacement unsubscribes and never writes after dispose', () => {
  const images = fakeBrowserImages();
  try {
    const color = '#44ddaa';
    const sets = [];
    for (let i = 0; i < 10; i++) {
      const ctx = gpuSet(`hold:dispose:${i}`);
      ctx.set.set([stemmed('a', 1, color)]);
      if (i === 0) images.decode();
      // Step onto a cold image (pending), then dispose before decode completes.
      ctx.set.upsert([stemmed('a', 2, color)]);
      const rec = ctx.record();
      const gpuBefore = rec.gpu;
      const rowsBefore = gpuBefore.set;
      const farBefore = rowsBefore.imageFar(0);
      ctx.set.dispose();
      assert.equal(rec.gpu, null, 'dispose clears record.gpu');
      sets.push({ rowsBefore, farBefore });
    }
    assert.equal(images.pending, 1, 'replacement image is still pending');
    images.decode();
    for (const { rowsBefore, farBefore } of sets) {
      assert.equal(
        rowsBefore.imageFar(0),
        farBefore,
        'completing the pending image never writes to a disposed set',
      );
    }
  } finally {
    images.restore();
  }
});
