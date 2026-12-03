import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';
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

test('osm destination: the public OSM tile server is not asked for a far landing', () => {
  const spec = globeMapEngine.imagery.osm();
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: spec.url,
    maximumLevel: spec.maxLevel,
  });
  const asked = [];
  provider.requestImage = (x, y, level) => {
    asked.push({ x, y, level });
    return new Promise(() => {});
  };
  const s = fixture({ provider });
  s.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(37.6, 55.75, 2e6),
  }); // over Moscow
  s.preload.preloadView(view(-74.0, 40.71, 1500, -0.5)); // landing: New York
  s.preload.preloadView(null);
  assert.equal(
    asked.length,
    0,
    `tile.openstreetmap.org asked for ${asked.length} destination tiles`,
  );
});
