// An icon set waiting on images to take an optional GPU promotion (an
// axis-turned icon) re-checks what it holds before warming them: a set that
// meanwhile holds more distinct images than the shared atlas has room for
// stays on billboards and takes no atlas slots.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { iconAtlas, MAX_ICON_SLOTS } from '../../data/iconAtlas.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const icon = (id, image, extra = {}) => ({
  id,
  pos: { x: AT.x, y: AT.y, z: AT.z },
  image,
  size: [16, 16],
  ...extra,
});
const AXIS = { rotationMode: 'axis', alignedAxis: { x: 0, y: 0, z: 1 } };

/** A draw port whose images load only when the test says so. */
function delayedImages(t) {
  const images = [];
  const hadImage = 'Image' in globalThis;
  const hadCanvas = 'OffscreenCanvas' in globalThis;
  globalThis.Image = class {
    constructor() {
      images.push(this);
    }
    set src(url) {
      this.url = url;
    }
  };
  globalThis.OffscreenCanvas ??= class {};
  t.after(() => {
    if (!hadImage) delete globalThis.Image;
    if (!hadCanvas) delete globalThis.OffscreenCanvas;
  });
  const part = createCesiumDraw({
    scene: fakeDrawScene(),
    report: (e) => assert.fail(e),
  });
  /** Finish loading the image of `url` (as a failure: no canvas to pack). */
  const finish = (url) => {
    for (const image of images) if (image.url === url) image.onerror?.();
  };
  return { part, finish };
}

const many = (tag) =>
  Array.from({ length: MAX_ICON_SLOTS + 1 }, (_, i) =>
    icon(`${tag}${i}`, `https://example.test/${tag}-${i}.png`),
  );

test('a set replaced while an optional promotion waits on its image takes no atlas slots', (t) => {
  const { part, finish } = delayedImages(t);
  const set = part.port.icons({ id: 'warm:replaced' });
  const first = 'https://example.test/warm-replaced-first.png';
  set.set([icon('a', first)]);
  // Turning it about an axis arms a promotion waiting on its image.
  set.upsert([icon('a', first, AXIS)]);
  const record = part.sets.get('warm:replaced');
  assert.ok(record.stopWarmAtlas, 'a promotion waits on the image');
  const before = iconAtlas.size;
  // Replaced by more distinct images than the atlas holds, before it loads.
  assert.doesNotThrow(() => set.set(many('replaced')));
  assert.equal(record.stopWarmAtlas, null, 'the waiting promotion is dropped');
  assert.doesNotThrow(() => finish(first));
  assert.equal(iconAtlas.size, before, 'no atlas slots taken');
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  assert.equal(set.size(), MAX_ICON_SLOTS + 1);
  set.dispose();
});

test('a set grown past the atlas while an optional promotion waits re-checks before warming', (t) => {
  const { part, finish } = delayedImages(t);
  const set = part.port.icons({ id: 'warm:grown' });
  const first = 'https://example.test/warm-grown-first.png';
  set.set([icon('a', first)]);
  set.upsert([icon('a', first, AXIS)]);
  const record = part.sets.get('warm:grown');
  assert.ok(record.stopWarmAtlas, 'a promotion waits on the image');
  const before = iconAtlas.size;
  // Grown (not replaced) past what the atlas holds before the image loads:
  // the waiting promotion re-checks when it wakes, and declines.
  assert.doesNotThrow(() => set.upsert(many('grown')));
  assert.doesNotThrow(() => finish(first));
  assert.equal(iconAtlas.size, before, 'no atlas slots taken');
  assert.equal(record.stopWarmAtlas, null);
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  set.dispose();
});
