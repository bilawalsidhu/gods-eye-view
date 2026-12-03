import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';
import { hookProvider } from './imagery.js';
import { globeMapEngine } from '../../maps/globeEngine.js';

const flush = () => new Promise((r) => setImmediate(r));

test('visible esri fetches hold the host slots the pre-load waits on', async () => {
  Cesium.RequestScheduler.clearForSpecs();
  const spec = globeMapEngine.imagery.esri();
  const base = new Cesium.UrlTemplateImageryProvider({
    url: 'https://example.test/{z}/{y}/{x}',
    maximumLevel: 23,
  });
  const started = [];
  const hooked = hookProvider(
    base,
    {
      ...spec,
      url: 'https://example.test/{z}/{y}/{x}',
      fetchTile: ({ tile, signal }) => {
        started.push({ tile, signal });
        return new Promise(() => {});
      },
    },
    {
      started() {}, settled() {}, retrySoon() {},
      laterFrame: () => new Promise(() => {}),
      signals: new Set(), requests: new Set(),
    },
  );
  // 18 visible requests, as ImageryLayer makes them.
  for (let i = 0; i < 18; i += 1) {
    const r = new Cesium.Request({ throttle: false, throttleByServer: true, type: Cesium.RequestType.IMAGERY });
    hooked.requestImage(i, 0, 5, r)?.catch(() => {});
  }
  await flush();
  const visible = started.length;
  const { scene, camera } = headlessCamera();
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  scene.imageryLayers = { length: 1, get: () => ({ show: true, alpha: 1, imageryProvider: hooked }) };
  const preload = createViewPreload(scene, camera, { now: () => 0 });
  preload.preloadView({ destination: { lon: 2.35, lat: 48.86, height: 1500 }, orientation: { heading: 0, pitch: -0.7, roll: 0 } });
  Cesium.RequestScheduler.update();
  await flush();
  const pre = started.length - visible;
  console.log(`visible ${visible}, preload started while visible in flight ${pre}, perServer ${Cesium.RequestScheduler.maximumRequestsPerServer}`);
  preload.preloadView(null);
  Cesium.RequestScheduler.clearForSpecs();
  assert.equal(pre, 0);
});
