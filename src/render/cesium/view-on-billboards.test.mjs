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

test('a view upserted into a set still drawing billboards draws its fallback', (t) => {
  // As in a browser, where the atlas loads images: here they stay loading,
  // so the set keeps its billboards while they warm.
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
  const draw = part.port;
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'view-on-billboards' });
  set.set([icon('a', GLYPH), icon('b', GLYPH)]);
  const record = part.sets.get('view-on-billboards');
  const view = { views: AIRCRAFT_VIEWS.id, first: 0, fallback: GLYPH };
  set.upsert([icon('b', view, { rotationMode: 'course', course: 30 })]);
  assert.equal(record.gpu ?? null, null, 'still on billboards');
  assert.equal(record.billboards.get('b').billboard.image, GLYPH);
  set.dispose();
});
