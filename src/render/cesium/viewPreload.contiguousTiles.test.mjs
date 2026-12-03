import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';

function scene({ width = 1280, height = 720 } = {}) {
  const { scene, camera } = headlessCamera();
  scene.canvas = { clientWidth: width, clientHeight: height };
  scene.drawingBufferWidth = width;
  scene.drawingBufferHeight = height;
  camera.frustum.aspectRatio = width / height;
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  const asked = [];
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    tileWidth: 256,
    minimumLevel: 0,
    maximumLevel: 19,
    requestImage(x, y, level) {
      asked.push({ x, y, level });
      return Promise.resolve({});
    },
  };
  scene.imageryLayers = {
    length: 1,
    get: () => ({ show: true, alpha: 1, imageryProvider: provider }),
  };
  return {
    scene,
    camera,
    asked,
    provider,
    preload: createViewPreload(scene, camera),
  };
}

test('a wide nadir landing asks contiguous tiles around the centre', (t) => {
  const s = scene();
  s.preload.preloadView({
    destination: { lon: -74.006, lat: 40.7128, height: 20000 },
  });
  const fine = Math.max(...s.asked.map((t) => t.level));
  const at = s.asked.filter((t) => t.level === fine);
  assert.ok(at.length > 1, 'multiple tiles at the fine level');
  const xs = at.map((t) => t.x);
  const ys = at.map((t) => t.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  let pattern = '';
  for (let x = x0; x <= x1; x += 1) pattern += xs.includes(x) ? '#' : '.';
  let rows = '';
  for (let y = y0; y <= y1; y += 1) rows += ys.includes(y) ? '#' : '.';
  t.diagnostic(
    `level ${fine}: ${at.length} tiles in ${x1 - x0 + 1}x${y1 - y0 + 1} box; columns ${pattern}; rows ${rows}`,
  );
  assert.ok(!pattern.includes('.'), 'a whole column inside the box skipped');
});
