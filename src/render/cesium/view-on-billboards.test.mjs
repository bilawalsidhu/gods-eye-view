// A view given to an icon set that still draws billboards, while the images
// it would take to the GPU load, draws its flat fallback until then.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { AIRCRAFT_VIEWS } from '../../data/aircraftViews.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const GLYPH = 'data:image/svg+xml;base64,PHN2Zy8+';
const icon = (id, image, extra = {}) => ({
  id,
  pos: { x: AT.x, y: AT.y, z: AT.z },
  image,
  size: [32, 32],
  rotationMode: 'screen',
  rotation: 0,
  ...extra,
});

/** A draw port whose images stay loading, as a browser's do while they
 *  load: an icon set keeps its billboards while they warm for the GPU. */
function warming(t) {
  globalThis.Image ??= class {
    set src(_url) {}
  };
  globalThis.OffscreenCanvas ??= class {};
  t.after(() => {
    delete globalThis.Image;
    delete globalThis.OffscreenCanvas;
  });
  const part = createCesiumDraw({
    scene: fakeDrawScene(),
    report: (e) => assert.fail(e),
  });
  part.port.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  return part;
}

const view = (fallback) => ({ views: AIRCRAFT_VIEWS.id, first: 0, fallback });
const course = { rotationMode: 'course', course: 30 };

test('a view upserted into a set still drawing billboards draws its fallback', (t) => {
  const part = warming(t);
  const set = part.port.icons({ id: 'view-on-billboards' });
  set.set([icon('a', GLYPH), icon('b', GLYPH)]);
  const record = part.sets.get('view-on-billboards');
  set.upsert([icon('b', view(GLYPH), course)]);
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  assert.equal(record.billboards.get('b').billboard.image, GLYPH);
  set.dispose();
});

test('a view whose fallback is an atlas slot draws what the slot holds', (t) => {
  const part = warming(t);
  part.port.atlas('flat', { a: GLYPH });
  const set = part.port.icons({ id: 'view-atlas-fallback' });
  set.set([icon('a', GLYPH), icon('b', GLYPH)]);
  const record = part.sets.get('view-atlas-fallback');
  set.upsert([icon('b', view({ atlas: 'flat', slot: 'a' }), course)]);
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  assert.equal(record.billboards.get('b').billboard.image, GLYPH);
  set.dispose();
});

test('a view with no fallback is not drawn while its set warms', (t) => {
  const part = warming(t);
  const set = part.port.icons({ id: 'view-no-fallback' });
  set.set([icon('a', GLYPH), icon('b', GLYPH)]);
  const record = part.sets.get('view-no-fallback');
  set.upsert([icon('b', view(undefined), course)]);
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  assert.equal(record.billboards.has('b'), false, 'its old glyph is gone');
  // Flat again, it draws again.
  set.upsert([icon('b', GLYPH)]);
  assert.equal(record.billboards.get('b').billboard.image, GLYPH);
  set.dispose();
});
