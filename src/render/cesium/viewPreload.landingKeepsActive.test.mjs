import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';

const PARIS = {
  destination: { lon: 2.35, lat: 48.86, height: 1500 },
  orientation: { heading: 0.3, pitch: -0.7, roll: 0 },
};

/** A scene whose base map goes through Cesium's RequestScheduler, as a URL template provider does. */
function scene() {
  let t = 0;
  const { scene, camera } = headlessCamera();
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  const log = { submitted: [], started: [], aborted: [], transfers: new Map() };
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    tileWidth: 256,
    minimumLevel: 0,
    maximumLevel: 19,
    requestImage(x, y, level, request) {
      const key = `${level}/${x}/${y}`;
      request.url = `https://tiles.example.test/${key}.png`;
      log.submitted.push(key);
      request.requestFunction = () => {
        log.started.push(key);
        let resolve;
        const p = new Promise((r) => (resolve = r));
        log.transfers.set(key, resolve);
        return p;
      };
      request.cancelFunction = () => log.aborted.push(key);
      return Cesium.RequestScheduler.request(request);
    },
  };
  scene.imageryLayers = {
    length: 1,
    get: () => ({ show: true, alpha: 1, imageryProvider: provider }),
  };
  const preload = createViewPreload(scene, camera, { now: () => t });
  return {
    scene,
    preload,
    log,
    frame(ms = 300) {
      t += ms;
      scene.postRender.raiseEvent(scene, Cesium.JulianDate.now());
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

test('landing leaves preload transfers already downloading to finish', async (t) => {
  Cesium.RequestScheduler.clearForSpecs();
  const s = scene();
  s.preload.preloadView(PARIS);
  Cesium.RequestScheduler.update();
  await flush();
  const active = new Set(s.log.started);
  assert.ok(active.size > 0);
  // The jump lands: globeJump's finish(true) calls preloadView(null).
  s.preload.preloadView(null);
  Cesium.RequestScheduler.update();
  await flush();
  const aborted = s.log.aborted.filter((key) => active.has(key));
  t.diagnostic(`active ${active.size}, aborted on landing ${aborted.length}`);
  Cesium.RequestScheduler.clearForSpecs();
  assert.deepEqual(aborted, [], 'landing tiles aborted mid-download');
});
