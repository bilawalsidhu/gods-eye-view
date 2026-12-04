import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { hookProvider } from './imagery.js';
import { globeMapEngine } from '../../maps/globeEngine.js';
import { lookAtPose } from '../../globeJump.js';
import { poseView } from '../../globeFlight.js';
import { headlessCamera } from './cameraGoldens.js';
import {
  PRELOAD_NEAR_TILES,
  PRELOAD_PARENT_TILES,
  PRELOAD_TILES,
  createViewPreload,
  viewGround,
} from './viewPreload.js';

const PARIS = {
  destination: { lon: 2.35, lat: 48.86, height: 1500 },
  orientation: { heading: 0.3, pitch: -0.7, roll: 0 },
};

const view = (lon, lat, height, pitch = -Math.PI / 2) => ({
  destination: { lon, lat, height },
  orientation: { heading: 0, pitch, roll: 0 },
});
const flush = () => new Promise((r) => setImmediate(r));

/** A headless scene with optional canvas size, terrain and imagery, recording requests with `answer` by default. */
function scene({
  answer = () => Promise.resolve({}),
  provider,
  terrain,
  width,
  height,
  rectangle,
} = {}) {
  let t = 0;
  const { scene, camera } = headlessCamera();
  if (width && height) {
    scene.canvas = { clientWidth: width, clientHeight: height };
    scene.drawingBufferWidth = width;
    scene.drawingBufferHeight = height;
    camera.frustum.aspectRatio = width / height;
  }
  if (terrain) scene.terrainProvider = terrain;
  scene.preloadFlightCamera = new Cesium.Camera(scene);
  scene.postRender = new Cesium.Event();
  scene.requestRender = () => {};
  scene.globe = { show: true, maximumScreenSpaceError: 2 };
  const asked = [];
  if (provider === undefined)
    provider = {
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      tileWidth: 256,
      minimumLevel: 0,
      maximumLevel: 19,
      requestImage(x, y, level, request) {
        asked.push({ x, y, level, request });
        return answer({ x, y, level, request });
      },
    };
  const layer = {
    show: true,
    alpha: 1,
    imageryProvider: provider,
    getImageryRectangle: () => rectangle ?? Cesium.Rectangle.MAX_VALUE,
  };
  scene.imageryLayers = {
    length: provider ? 1 : 0,
    get: () => layer,
  };
  const preload = createViewPreload(scene, camera, { now: () => t });
  return {
    scene,
    camera,
    provider,
    layer,
    asked,
    preload,
    frame(ms = 300) {
      t += ms;
      scene.postRender.raiseEvent(scene, Cesium.JulianDate.now());
    },
  };
}

function schedulerProvider() {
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
        return new Promise((resolve) => log.transfers.set(key, resolve));
      };
      request.cancelFunction = () => log.aborted.push(key);
      const pending = Cesium.RequestScheduler.request(request);
      if (pending) log.accepted.push(key);
      return pending;
    },
  };
  return { provider, log };
}

test('the flight pre-load runs at the view', () => {
  const s = scene();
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
  assert.ok(
    levels.length === 2 || (levels.length === 3 && levels[2] === levels[0] + 1),
  );
  assert.equal(levels[1], levels[0] - 1);
  const [level] = levels;
  assert.ok(level >= 12 && level <= 17, `level ${level} for 1.5 km up`);
  const atLevel = s.asked.filter((tile) => tile.level === level);
  assert.ok(atLevel.length > 1 && atLevel.length <= PRELOAD_TILES);
  assert.ok(
    s.asked.filter((t) => t.level === level - 1).length <= PRELOAD_PARENT_TILES,
    'the level above',
  );
  assert.ok(
    s.asked.filter((t) => t.level === level + 1).length <= PRELOAD_NEAR_TILES,
  );
  // The first tile is the one the view's centre falls on.
  const eye = s.scene.preloadFlightCamera;
  const ground = viewGround(s.scene, eye);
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

test('ending the pre-load cancels the requests not yet downloading', () => {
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
  s.scene.canvas = { clientWidth: 500, clientHeight: 500 };
  const ground = viewGround(s.scene, eye);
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
  const ground = viewGround(s.scene, s.scene.preloadFlightCamera);
  assert.ok(Math.abs(ground.points[0].lon - 10) < 1e-6);
  assert.ok(Math.abs(ground.points[0].lat - 20) < 1e-6);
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
    getTileDataAvailable: () => true,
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
  const ground = viewGround(s.scene, s.scene.preloadFlightCamera);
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
  const s = scene({ provider });
  s.preload.preloadView(view(-74.0, 40.71, 1500, -0.5)); // landing: New York
  assert.equal(
    asked.length,
    0,
    `tile.openstreetmap.org asked for ${asked.length} destination tiles`,
  );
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
  const s = scene({ provider: null, terrain });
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
  const c = viewGround(s.scene, s.scene.preloadFlightCamera).points[0];
  const tile = scheme.positionToTileXY(
    Cesium.Cartographic.fromDegrees(c.lon, c.lat),
    14,
  );
  assert.ok(
    asked.some((t) => t.level === 14 && t.x === tile.x && t.y === tile.y),
    "the centre's tile at the ceiling",
  );
  assert.ok(
    asked.some((t) => t.level === 13),
    'and the level above it',
  );
});

test('terrain whose availability is not known yet is asked only where it is known', () => {
  const scheme = new Cesium.GeographicTilingScheme();
  const levelZero =
    Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      Cesium.Ellipsoid.WGS84,
      65,
      scheme.getNumberOfXTilesAtLevel(0),
    );
  const terrainAnswering = (available) => {
    const asked = [];
    const terrain = {
      tilingScheme: scheme,
      getLevelMaximumGeometricError: (level) => levelZero / 2 ** level,
      getTileDataAvailable: available,
      requestTileGeometry(x, y, level) {
        asked.push({ x, y, level });
        return Promise.resolve({});
      },
    };
    return { terrain, asked };
  };
  const landing = view(139.7, 35.68, 140, -Math.PI / 6);

  const known = terrainAnswering((x, y, level) =>
    level <= 10 ? true : undefined,
  );
  const s = scene({ provider: null, terrain: known.terrain });
  s.preload.preloadView(landing);
  assert.ok(known.asked.length > 0, 'terrain is pre-loaded');
  assert.ok(
    known.asked.every(({ level }) => level <= 10),
    `levels asked: ${[...new Set(known.asked.map((t) => t.level))]}`,
  );
  const c = viewGround(s.scene, s.scene.preloadFlightCamera).points[0];
  const tile = scheme.positionToTileXY(
    Cesium.Cartographic.fromDegrees(c.lon, c.lat),
    10,
  );
  assert.ok(
    known.asked.some((t) => t.level === 10 && t.x === tile.x && t.y === tile.y),
    "the centre's tile at the deepest known level",
  );

  const unknown = terrainAnswering(() => undefined);
  scene({ provider: null, terrain: unknown.terrain }).preload.preloadView(
    landing,
  );
  assert.deepEqual(unknown.asked, []);
});

test('a wide nadir landing asks contiguous tiles around the centre', () => {
  const s = scene({ width: 1280, height: 720 });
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
  assert.ok(
    !pattern.includes('.'),
    `a whole column inside the box skipped: ${pattern}`,
  );
  assert.ok(y1 > y0, 'the view spans several rows');
  assert.ok(!rows.includes('.'), `a whole row inside the box skipped: ${rows}`);
});

test('an elevated landmark landing pre-loads around the landmark', () => {
  const s = scene({ width: 1280, height: 720 });
  const lon = -99.1332;
  const lat = 19.4326;
  const groundM = 2240;
  const target = Cesium.Cartesian3.fromDegrees(lon, lat, groundM + 30);
  const hpr = { heading: 0, pitch: Cesium.Math.toRadians(-30), range: 500 };
  const pose = lookAtPose(target, hpr);
  s.preload.preloadView(poseView(pose), { groundHeightM: groundM });
  const eye = s.scene.preloadFlightCamera;
  const ground = viewGround(s.scene, eye, groundM);
  const centre = ground.points[0];
  const off = Cesium.Cartesian3.distance(
    Cesium.Cartesian3.fromDegrees(centre.lon, centre.lat, 0),
    Cesium.Cartesian3.fromDegrees(lon, lat, 0),
  );
  const fine = s.asked[0].level;
  const targetTile = s.provider.tilingScheme.positionToTileXY(
    Cesium.Cartographic.fromDegrees(lon, lat),
    fine,
  );
  const hasTarget = s.asked.some(
    (t) => t.level === fine && t.x === targetTile.x && t.y === targetTile.y,
  );
  // Same pose at sea level, for the level a 500 m range gets.
  const s0 = scene({ width: 1280, height: 720 });
  s0.preload.preloadView(
    poseView(lookAtPose(Cesium.Cartesian3.fromDegrees(lon, lat, 30), hpr)),
  );
  const fine0 = s0.asked[0].level;
  assert.ok(hasTarget, "the landmark's tile");
  assert.ok(off < 300, `centre ${off.toFixed(0)} m off the landmark`);
  assert.equal(
    fine,
    fine0,
    `the same level as at sea level for the same height above the ground (${fine} vs ${fine0})`,
  );
});

test('landing leaves preload transfers already downloading to finish', async () => {
  Cesium.RequestScheduler.clearForSpecs();
  const { provider, log } = schedulerProvider();
  const s = scene({ provider });
  s.preload.preloadView(PARIS);
  Cesium.RequestScheduler.update();
  await flush();
  const active = new Set(log.started);
  assert.ok(active.size > 0);
  // The jump lands: globeJump's finish(true) calls preloadView(null).
  s.preload.preloadView(null);
  Cesium.RequestScheduler.update();
  await flush();
  const aborted = log.aborted.filter((key) => active.has(key));
  Cesium.RequestScheduler.clearForSpecs();
  assert.deepEqual(aborted, [], 'landing tiles aborted mid-download');
});

test('a tile the scheduler accepted and then cancelled is asked again', async () => {
  Cesium.RequestScheduler.clearForSpecs();
  const { provider, log } = schedulerProvider();
  const s = scene({ provider });
  s.preload.preloadView({
    destination: { lon: -74, lat: 40.7, height: 20000 },
  });
  const accepted = new Set(log.accepted);
  Cesium.RequestScheduler.update();
  await flush();
  const started = new Set(log.started);
  const lost = [...accepted].filter((k) => !started.has(k));
  assert.ok(lost.length > 0, 'scheduler dropped accepted tiles');
  // Free every slot: finish the transfers.
  for (const resolve of log.transfers.values()) resolve({});
  await flush();
  for (let i = 0; i < 10; i += 1) {
    Cesium.RequestScheduler.update();
    s.frame();
    await flush();
  }
  Cesium.RequestScheduler.update();
  await flush();
  const startedAfter = new Set(log.started);
  const neverStarted = lost.filter((k) => !startedAfter.has(k));
  Cesium.RequestScheduler.clearForSpecs();
  assert.equal(neverStarted.length, 0, `${neverStarted.length} tiles lost`);
});

test('an Esri pre-load tile dropped before it starts is never fetched', async () => {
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
      url: base.url,
      fetchTile: ({ tile }) => {
        started.push(tile);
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
  const landing = view(2.35, 48.86, 1500, -0.7);
  const control = scene({ provider: hooked });
  control.preload.preloadView(landing);
  assert.equal(started.length, 0);
  Cesium.RequestScheduler.update();
  assert.ok(started.length > 0);
  control.preload.preloadView(null);
  Cesium.RequestScheduler.clearForSpecs();
  started.length = 0;

  const s = scene({ provider: hooked });
  s.preload.preloadView(landing);
  s.preload.preloadView(null);
  Cesium.RequestScheduler.update();
  await flush();
  Cesium.RequestScheduler.clearForSpecs();
  assert.equal(started.length, 0);
});

test('a landmark landing asks the finer level its near edge needs', () => {
  const s = scene({ width: 1280, height: 720 });
  const target = Cesium.Cartesian3.fromDegrees(139.7, 35.68, 30);
  const pose = lookAtPose(target, {
    heading: 0,
    pitch: Cesium.Math.toRadians(-30),
    range: 500,
  });
  s.preload.preloadView(poseView(pose));
  assert.ok(s.asked.some((t) => t.level === s.asked[0].level + 1));
});

test('a base layer shown away from the landing is not asked', () => {
  const away = scene({
    rectangle: Cesium.Rectangle.fromDegrees(100, -10, 101, -9),
  });
  away.preload.preloadView(PARIS);
  assert.equal(away.asked.length, 0);
  const around = scene({
    rectangle: Cesium.Rectangle.fromDegrees(2, 48, 3, 49),
  });
  around.preload.preloadView(PARIS);
  assert.ok(around.asked.length > 0, 'a layer shown around Paris is asked');
});

test('a new layer over the same provider is asked again', () => {
  const s = scene({ answer: () => new Promise(() => {}) });
  s.preload.preloadView(PARIS);
  const first = s.asked.length;
  s.frame();
  assert.equal(s.asked.length, first, 'the same layer: nothing again');
  const swapped = { ...s.layer };
  s.scene.imageryLayers = { length: 1, get: () => swapped };
  s.frame();
  assert.equal(s.asked.length, 2 * first);
});
