import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { headlessCamera } from './cameraGoldens.js';
import {
  PRELOAD_PARENT_TILES,
  PRELOAD_TILES,
  createViewPreload,
  viewGround,
} from './viewPreload.js';

const PARIS = {
  destination: { lon: 2.35, lat: 48.86, height: 1500 },
  orientation: { heading: 0.3, pitch: -0.7, roll: 0 },
};

/** A headless scene with a pre-load camera, a globe and a base map. */
function scene({ answer = () => Promise.resolve({}) } = {}) {
  let t = 0;
  const { scene, camera } = headlessCamera();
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
    requestImage(x, y, level, request) {
      asked.push({ x, y, level, request });
      return answer({ x, y, level, request });
    },
  };
  scene.imageryLayers = {
    length: 1,
    get: () => ({ show: true, alpha: 1, imageryProvider: provider }),
  };
  const preload = createViewPreload(scene, camera, { now: () => t });
  return {
    scene,
    camera,
    provider,
    asked,
    preload,
    frame(ms = 300) {
      t += ms;
      scene.postRender.raiseEvent(scene, Cesium.JulianDate.now());
    },
  };
}

test('the flight pre-load runs at the view, and stops with null', () => {
  const s = scene();
  assert.equal(s.camera.canPreloadFlight(), false, 'no flight, no pre-load');
  s.preload.preloadView(PARIS);
  const at = s.scene.preloadFlightCamera.positionCartographic;
  assert.ok(Math.abs(Cesium.Math.toDegrees(at.longitude) - 2.35) < 1e-9);
  assert.ok(Math.abs(Cesium.Math.toDegrees(at.latitude) - 48.86) < 1e-9);
  assert.ok(Math.abs(at.height - 1500) < 1e-3);
  assert.ok(
    Math.abs(s.scene.preloadFlightCamera.pitch - -0.7) < 1e-9,
    'seen from the view',
  );
  assert.equal(
    s.scene.preloadFlightCamera.frustum.fovy,
    s.camera.frustum.fovy,
    'through the camera’s lens',
  );
  assert.ok(s.scene.preloadFlightCullingVolume, 'what it culls by');
  assert.equal(s.camera.canPreloadFlight(), true);
  s.preload.preloadView(null);
  assert.equal(s.camera.canPreloadFlight(), false);
  assert.equal(
    Object.hasOwn(s.camera, 'canPreloadFlight'),
    false,
    'the camera’s own check back',
  );
});

test('a view without a destination, or outside 3D, ends it and starts nothing', () => {
  const s = scene();
  s.preload.preloadView(PARIS);
  s.preload.preloadView({ orientation: PARIS.orientation });
  assert.equal(s.camera.canPreloadFlight(), false);
  const asked = s.asked.length;
  s.scene.mode = Cesium.SceneMode.SCENE2D;
  s.preload.preloadView(PARIS);
  assert.equal(s.camera.canPreloadFlight(), false);
  assert.equal(s.asked.length, asked);
});

test('the base map is asked for the view’s tiles and the level above, centre first, last in line', () => {
  const s = scene();
  s.preload.preloadView(PARIS);
  const levels = [...new Set(s.asked.map((tile) => tile.level))];
  assert.equal(levels.length, 2);
  assert.equal(levels[1], levels[0] - 1);
  const [level] = levels;
  assert.ok(level >= 12 && level <= 17, `level ${level} for 1.5 km up`);
  const atLevel = s.asked.filter((tile) => tile.level === level);
  assert.ok(atLevel.length > 1 && atLevel.length <= PRELOAD_TILES);
  assert.ok(
    s.asked.length - atLevel.length <= PRELOAD_PARENT_TILES,
    'the level above',
  );
  // The first tile is the one the view's centre falls on.
  const eye = s.scene.preloadFlightCamera;
  const ground = viewGround(eye, s.scene.canvas.clientHeight);
  const centre = s.provider.tilingScheme.positionToTileXY(
    Cesium.Cartographic.fromDegrees(ground.points[0].lon, ground.points[0].lat),
    level,
  );
  assert.deepEqual([s.asked[0].x, s.asked[0].y], [centre.x, centre.y]);
  for (const { request } of s.asked) {
    assert.equal(request.priority, Number.MAX_VALUE);
    assert.equal(request.throttle, true);
    assert.equal(request.throttleByServer, true);
    assert.equal(request.type, Cesium.RequestType.IMAGERY);
  }
});

test('declined tiles are asked again a frame later, the rest never', () => {
  let decline = true;
  const s = scene({
    answer: ({ x }) => (decline && x % 2 ? undefined : Promise.resolve({})),
  });
  s.preload.preloadView(PARIS);
  const first = s.asked.length;
  const declined = s.asked.filter(({ x }) => x % 2).length;
  assert.ok(declined > 0 && declined < first);
  s.frame(100);
  assert.equal(s.asked.length, first, 'not before the interval');
  decline = false;
  s.frame();
  assert.equal(s.asked.length, first + declined);
  s.frame();
  assert.equal(s.asked.length, first + declined, 'all asked, nothing more');
});

test('ending the pre-load cancels the requests still pending', () => {
  const s = scene({ answer: () => new Promise(() => {}) });
  s.preload.preloadView(PARIS);
  assert.ok(s.asked.length > 0);
  s.preload.preloadView(null);
  assert.ok(s.asked.every(({ request }) => request.cancelled === true));
});

test('with the globe hidden only the 3D tiles pre-load', () => {
  const s = scene();
  s.scene.globe.show = false;
  s.preload.preloadView(PARIS);
  assert.equal(s.asked.length, 0);
  assert.equal(s.camera.canPreloadFlight(), true);
});

test('another base map drops the tiles asked for the old one', () => {
  const s = scene({ answer: () => undefined });
  s.preload.preloadView(PARIS);
  const asked = s.asked.length;
  s.scene.imageryLayers = { length: 0, get: () => null };
  s.frame();
  assert.equal(s.asked.length, asked);
});

test('looking straight down, the centre is below the eye, a pixel its share of the view', () => {
  const s = scene();
  s.scene.preloadFlightCamera.setView({
    destination: Cesium.Cartesian3.fromDegrees(10, 20, 1000),
  });
  const eye = s.scene.preloadFlightCamera;
  eye.frustum.fov = Cesium.Math.toRadians(60);
  eye.frustum.aspectRatio = 1;
  const ground = viewGround(eye, 500);
  assert.ok(Math.abs(ground.points[0].lon - 10) < 1e-6);
  assert.ok(Math.abs(ground.points[0].lat - 20) < 1e-6);
  const expected = (2 * 1000 * Math.tan(eye.frustum.fovy / 2)) / 500;
  assert.ok(Math.abs(ground.metresPerPixel - expected) < 1e-3);
  assert.equal(ground.points.length, 25);
});

test('a view over the horizon takes the ground below the eye', () => {
  const s = scene();
  s.scene.preloadFlightCamera.setView({
    destination: Cesium.Cartesian3.fromDegrees(10, 20, 1000),
    orientation: { heading: 0, pitch: 0.2, roll: 0 },
  });
  const ground = viewGround(s.scene.preloadFlightCamera, 500);
  assert.ok(Math.abs(ground.points[0].lon - 10) < 1e-6);
  assert.ok(Math.abs(ground.points[0].lat - 20) < 1e-6);
});

test('the camera port has preloadView only with its capability', async (t) => {
  const { createCesiumPorts } = await import('./ports.js');
  const { scene } = headlessCamera();
  for (const name of ['preUpdate', 'postUpdate', 'preRender', 'postRender'])
    scene[name] = new Cesium.Event();
  scene.primitives = { add() {}, remove() {} };
  scene.requestRender = () => {};
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  const viewer = { scene, clock: { currentTime: Cesium.JulianDate.now() } };
  const without = createCesiumPorts(viewer, { capabilities: new Set() });
  assert.equal(without.camera.preloadView, undefined);
  without.dispose();
  const ports = createCesiumPorts(viewer, {
    capabilities: new Set(['viewPreload']),
  });
  ports.camera.preloadView(PARIS);
  assert.equal(scene.camera.canPreloadFlight(), true);
  ports.dispose();
  assert.equal(scene.camera.canPreloadFlight(), false, 'disposed, it ends');
});

test('terrain from a server is asked for at the level Cesium refines to there, and the one above', () => {
  const s = scene();
  const asked = [];
  const scheme = new Cesium.GeographicTilingScheme();
  const terrain = new Cesium.EllipsoidTerrainProvider();
  s.scene.terrainProvider = {
    tilingScheme: scheme,
    getLevelMaximumGeometricError: (level) =>
      terrain.getLevelMaximumGeometricError(level),
    requestTileGeometry(x, y, level, request) {
      asked.push({ x, y, level, request });
      return Promise.resolve({});
    },
  };
  s.preload.preloadView(PARIS);
  const levels = [...new Set(asked.map((tile) => tile.level))];
  assert.equal(levels.length, 2);
  assert.equal(levels[1], levels[0] - 1);
  // The first level whose error spans no more than two pixels.
  const ground = viewGround(
    s.scene.preloadFlightCamera,
    s.scene.canvas.clientHeight,
  );
  const [level] = levels;
  const error = (l) => terrain.getLevelMaximumGeometricError(l);
  assert.ok(error(level) / ground.metresPerPixel <= 2);
  assert.ok(error(level - 1) / ground.metresPerPixel > 2);
  for (const { request } of asked) {
    assert.equal(request.type, Cesium.RequestType.TERRAIN);
    assert.equal(request.priority, Number.MAX_VALUE);
  }
  assert.ok(s.asked.length > 0, 'and the imagery');
});

test('the ellipsoid as terrain needs nothing asked', () => {
  const s = scene();
  const terrain = new Cesium.EllipsoidTerrainProvider();
  let asked = 0;
  terrain.requestTileGeometry = () => {
    asked += 1;
  };
  s.scene.terrainProvider = terrain;
  s.preload.preloadView(PARIS);
  assert.equal(asked, 0);
  assert.ok(s.asked.length > 0);
});
