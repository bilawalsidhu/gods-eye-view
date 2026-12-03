import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload } from './viewPreload.js';

function fixture({ provider, terrain } = {}) {
  const { scene, camera } = headlessCamera();
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  if (terrain) scene.terrainProvider = terrain;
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

test('available terrain ancestors: only tiles the terrain has are asked (keyless Re:Earth: levels 0-14)', () => {
  const scheme = new Cesium.GeographicTilingScheme();
  const levelZero =
    Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      Cesium.Ellipsoid.WGS84,
      65,
      scheme.getNumberOfXTilesAtLevel(0),
    );
  const asked = [];
  const terrain = {
    tilingScheme: scheme,
    getLevelMaximumGeometricError: (level) => levelZero / 2 ** level,
    getTileDataAvailable: (x, y, level) => level <= 14,
    requestTileGeometry(x, y, level) {
      asked.push({ x, y, level });
      return Promise.resolve({});
    },
  };
  const s = fixture({ terrain });
  // A landmark landing as flyToLandmark makes one: about 280 m away, pitch -30 deg.
  s.preload.preloadView(view(139.7, 35.68, 140, -Math.PI / 6));
  assert.ok(asked.length > 0, 'terrain is pre-loaded');
  const missing = asked.filter(
    ({ x, y, level }) => !terrain.getTileDataAvailable(x, y, level),
  );
  assert.equal(
    missing.length,
    0,
    `asked ${missing.length} tiles the terrain does not have (levels ${[...new Set(missing.map((t) => t.level))]})`,
  );
});
