import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';

/** A scene whose base map goes through Cesium's RequestScheduler, as a URL template provider does. */
function scene() {
  let t = 0;
  const { scene, camera } = headlessCamera();
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  const log = { accepted: [], started: [], aborted: [], transfers: new Map() };
  const provider = {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    tileWidth: 256,
    minimumLevel: 0,
    maximumLevel: 19,
    requestImage(x, y, level, request) {
      const key = `${level}/${x}/${y}`;
      request.url = `https://tiles.example.test/${key}.png`;
      request.requestFunction = () => {
        log.started.push(key);
        let resolve;
        const p = new Promise((r) => (resolve = r));
        log.transfers.set(key, resolve);
        return p;
      };
      request.cancelFunction = () => log.aborted.push(key);
      const pending = Cesium.RequestScheduler.request(request);
      if (pending) log.accepted.push(key);
      return pending;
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

test('a tile the scheduler accepted and then cancelled is asked again', async (t) => {
  Cesium.RequestScheduler.clearForSpecs();
  const s = scene();
  s.preload.preloadView({
    destination: { lon: -74, lat: 40.7, height: 20000 },
  });
  const accepted = new Set(s.log.accepted);
  Cesium.RequestScheduler.update();
  await flush();
  const started = new Set(s.log.started);
  const lost = [...accepted].filter((k) => !started.has(k));
  t.diagnostic(
    `accepted ${s.log.accepted.length}, accepted unique ${accepted.size}, started ${started.size}, cancelled before start ${lost.length}`,
  );
  assert.ok(lost.length > 0, 'scheduler dropped accepted tiles');
  // Free every slot: finish the transfers.
  for (const resolve of s.log.transfers.values()) resolve({});
  await flush();
  for (let i = 0; i < 10; i += 1) {
    Cesium.RequestScheduler.update();
    s.frame();
    await flush();
  }
  Cesium.RequestScheduler.update();
  await flush();
  const startedAfter = new Set(s.log.started);
  const neverStarted = lost.filter((k) => !startedAfter.has(k));
  t.diagnostic(`never started after slots freed: ${neverStarted.length}`);
  Cesium.RequestScheduler.clearForSpecs();
  assert.equal(neverStarted.length, 0, `${neverStarted.length} tiles lost`);
});
