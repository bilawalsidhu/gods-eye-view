import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';
import { hookProvider } from './imagery.js';
import { globeMapEngine } from '../../maps/globeEngine.js';

function fixture({ provider }) {
  const { scene, camera } = headlessCamera();
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  scene.imageryLayers = {
    length: provider ? 1 : 0,
    get: () => ({ show: true, alpha: 1, imageryProvider: provider }),
  };
  return {
    scene,
    camera,
    preload: createViewPreload(scene, camera, { now: () => 0 }),
  };
}

const view = (lon, lat, height, pitch = -Math.PI / 2) => ({
  destination: { lon, lat, height },
  orientation: { heading: 0, pitch, roll: 0 },
});

test('esri scheduling and cancellation: no fetch past a saturated scheduler, none left live after cancel', () => {
  const spec = globeMapEngine.imagery.esri();
  const base = new Cesium.UrlTemplateImageryProvider({
    url: 'https://example.test/{z}/{y}/{x}',
    maximumLevel: 23,
  });
  base.requestImage = () => undefined; // Cesium's scheduler declines every request: saturated.
  const signals = [];
  const hooked = hookProvider(
    base,
    {
      ...spec,
      fetchTile: ({ signal }) => {
        signals.push(signal);
        return new Promise(() => {});
      },
    },
    {
      started() {},
      settled() {},
      retrySoon() {},
      laterFrame: () => new Promise(() => {}),
      signals: new Set(),
      requests: new Set(),
    },
  );
  const s = fixture({ provider: hooked });
  s.preload.preloadView(view(2.35, 48.86, 1500, -0.7));
  const startedWhileSaturated = signals.length;
  s.preload.preloadView(null);
  Cesium.RequestScheduler.update();
  const live = signals.filter((signal) => !signal.aborted).length;
  assert.ok(
    startedWhileSaturated === 0 || live === 0,
    `${startedWhileSaturated} Esri fetches started past a saturated scheduler; ${live} still live after preloadView(null)`,
  );
});
