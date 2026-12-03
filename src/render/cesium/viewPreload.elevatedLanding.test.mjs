import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import { createViewPreload, viewGround } from './viewPreload.js';
import { lookAtPose } from '../../globeJump.js';
import { poseView } from '../../globeFlight.js';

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

test('an elevated landmark landing pre-loads around the landmark', (t) => {
  const s = scene();
  const lon = -99.1332;
  const lat = 19.4326;
  const groundM = 2240;
  const target = Cesium.Cartesian3.fromDegrees(lon, lat, groundM + 30);
  const hpr = { heading: 0, pitch: Cesium.Math.toRadians(-30), range: 500 };
  const pose = lookAtPose(target, hpr);
  s.preload.preloadView(poseView(pose), { groundHeightM: groundM });
  const eye = s.scene.preloadFlightCamera;
  const ground = viewGround(eye, 720, groundM);
  const centre = ground.points[0];
  const off = Cesium.Cartesian3.distance(
    Cesium.Cartesian3.fromDegrees(centre.lon, centre.lat, 0),
    Cesium.Cartesian3.fromDegrees(lon, lat, 0),
  );
  const fine = Math.max(...s.asked.map((t) => t.level));
  const targetTile = s.provider.tilingScheme.positionToTileXY(
    Cesium.Cartographic.fromDegrees(lon, lat),
    fine,
  );
  const hasTarget = s.asked.some(
    (t) => t.level === fine && t.x === targetTile.x && t.y === targetTile.y,
  );
  // Same pose at sea level, for the level a 500 m range gets.
  const s0 = scene();
  s0.preload.preloadView(
    poseView(lookAtPose(Cesium.Cartesian3.fromDegrees(lon, lat, 30), hpr)),
  );
  const fine0 = Math.max(...s0.asked.map((t) => t.level));
  t.diagnostic(
    `eye h ${pose.height.toFixed(0)} m; preload centre ${off.toFixed(0)} m from target; mpp ${ground.metresPerPixel.toFixed(2)}; fine level ${fine} vs sea-level control ${fine0}; target tile asked at fine level: ${hasTarget}`,
  );
  assert.ok(hasTarget, "the landmark's tile");
  assert.ok(off < 300, `centre ${off.toFixed(0)} m off the landmark`);
});
