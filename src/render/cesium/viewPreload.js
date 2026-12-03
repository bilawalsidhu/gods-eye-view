/**
 * @module render/cesium/viewPreload
 * @description The camera port's `preloadView` (capability `viewPreload`):
 * loads ahead what a view the camera is heading to will show, for flights
 * the application drives itself, a view set each frame (the globe jump, the
 * opening), which Cesium's own flight pre-load does not see.
 *
 * - 3D tiles (Google's photoreal ones): Cesium's flight-destination pass,
 *   aimed at the view and kept running while the pre-load lasts
 *   (`aimFlightPreload`, `holdFlightPreload`). Each frame the tilesets
 *   request what they would draw there, as during Cesium's own `flyTo`.
 * - The globe, while it is shown: its base imagery and its terrain (from a
 *   server; the ellipsoid's needs none), the tiles around the view's centre
 *   at the level Cesium will draw there and the level above, asked at the
 *   lowest priority, as the orbital look-ahead asks (`imageryLookAhead.js`),
 *   so the browser has them cached at the landing. Cesium's scheduler
 *   declines a request while the server's slots are taken by what is on
 *   screen; a declined tile is asked again a frame later, at most every
 *   `ASK_INTERVAL_MS`. Requests still pending when the pre-load ends are
 *   cancelled.
 */
import * as Cesium from 'cesium';
import { aimFlightPreload, holdFlightPreload } from './internals.js';
import { baseImageryProvider } from './imageryLookAhead.js';
import { toDestination, toOrientation } from './camera.js';
import {
  imageryLevelForView,
  orbitalDestination,
  tilesForPoints,
} from '../../cockpitOrbital.js';

/** Tiles asked for at the view's level, centre first. */
export const PRELOAD_TILES = 24;

/** Tiles asked for at the level above, centre first. */
export const PRELOAD_PARENT_TILES = 8;

/** Declined tiles are asked again at most this often, ms. */
const ASK_INTERVAL_MS = 250;

/**
 * Where across the view the tiles are taken, as fractions of its half
 * width and half height: the centre, then rings out to its edges.
 */
const SPREAD = (() => {
  const steps = [-1, -0.5, 0, 0.5, 1];
  const out = [];
  for (const across of steps) for (const up of steps) out.push({ across, up });
  return out.sort(
    (a, b) => a.across ** 2 + a.up ** 2 - (b.across ** 2 + b.up ** 2),
  );
})();

const toDegrees = Cesium.Math.toDegrees;

/**
 * The points of the ground the view at `eye` shows, centre first, and the
 * ground one CSS pixel covers at its centre: where its line of sight meets
 * the ellipsoid, or, missing it, the point below the eye.
 * @param {object} eye A Cesium camera placed at the view.
 * @param {number} heightPx The canvas's height, CSS pixels.
 * @returns {{points: Array<{lat: number, lon: number}>,
 *   metresPerPixel: number, latitudeDeg: number}|null}
 */
export function viewGround(eye, heightPx) {
  const position = eye.positionWC;
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const hit = Cesium.IntersectionTests.rayEllipsoid(
    new Cesium.Ray(position, eye.directionWC),
    ellipsoid,
  );
  const centre = hit
    ? Cesium.Ray.getPoint(
        new Cesium.Ray(position, eye.directionWC),
        hit.start,
        new Cesium.Cartesian3(),
      )
    : ellipsoid.scaleToGeodeticSurface(position, new Cesium.Cartesian3());
  if (!centre) return null;
  const distanceM = Cesium.Cartesian3.distance(position, centre);
  const fovy = eye.frustum?.fovy;
  if (!(distanceM > 0) || !(fovy > 0) || !(heightPx > 0)) return null;
  const at = ellipsoid.cartesianToCartographic(centre);
  if (!at) return null;
  const lat = toDegrees(at.latitude);
  const lon = toDegrees(at.longitude);
  const halfUpM = distanceM * Math.tan(fovy / 2);
  const halfAcrossM = halfUpM * (eye.frustum.aspectRatio || 1);
  const headingDeg = toDegrees(eye.heading ?? 0);
  const points = SPREAD.map(({ across, up }) => {
    if (!across && !up) return { lat, lon };
    const east = across * halfAcrossM;
    const north = up * halfUpM;
    return orbitalDestination(
      lat,
      lon,
      headingDeg + toDegrees(Math.atan2(east, north)),
      Math.hypot(east, north),
    );
  });
  return { points, metresPerPixel: (2 * halfUpM) / heightPx, latitudeDeg: lat };
}

/**
 * The level of `terrain`'s tiles Cesium refines to under a view where a
 * CSS pixel covers `metresPerPixel` at the centre: the first whose
 * geometric error spans no more than `maximumScreenSpaceError` pixels
 * (QuadtreePrimitive's screen-space error, as `imageryLevelForView` takes it).
 */
function terrainLevelForView(terrain, metresPerPixel, maximumScreenSpaceError) {
  const sse = maximumScreenSpaceError > 0 ? maximumScreenSpaceError : 2;
  let level = 0;
  while (
    level < MAX_TERRAIN_LEVEL &&
    !(terrain.getLevelMaximumGeometricError(level) / metresPerPixel <= sse)
  )
    level += 1;
  return level;
}

/** The deepest terrain level asked for. */
const MAX_TERRAIN_LEVEL = 30;

/**
 * The tiles of `scheme` around the view's ground at `level` and the level
 * above, centre first, at most `PRELOAD_TILES` and `PRELOAD_PARENT_TILES`.
 */
function tilesAround(scheme, ground, level, minimumLevel = 0) {
  return [
    ...tilesForPoints(scheme, ground.points, level, {
      maxTiles: PRELOAD_TILES,
    }),
    ...(level > minimumLevel
      ? tilesForPoints(scheme, ground.points, level - 1, {
          maxTiles: PRELOAD_PARENT_TILES,
        })
      : []),
  ];
}

/**
 * @param {object} scene Cesium Scene.
 * @param {object} camera The scene's Cesium Camera.
 * @param {{now?: () => number}} [options] `now`, the clock declined tiles
 *   are asked again by, ms.
 * @returns {{preloadView: (view: import('../contract/camera').ViewSpec|null)
 *   => void, dispose: () => void}}
 */
export function createViewPreload(
  scene,
  camera,
  { now = () => performance.now() } = {},
) {
  let releaseHold = null;
  /** The globe's tiles still to ask for, by source, and those pending. */
  let surface = null;
  let offFrame = null;

  const terrainOf = () => scene.terrainProvider ?? scene.globe?.terrainProvider;

  function stopSurface() {
    offFrame?.();
    offFrame = null;
    for (const request of surface?.pending ?? []) request.cancel?.();
    surface = null;
  }

  function stop() {
    releaseHold?.();
    releaseHold = null;
    stopSurface();
  }

  /** Ask for the tiles not yet asked; stop listening once all were. */
  function askSurface() {
    const job = surface;
    if (!job) return;
    const t = now();
    if (t - job.askedAt < ASK_INTERVAL_MS) return;
    job.askedAt = t;
    if (scene.globe?.show === false) return;
    for (const source of job.sources) {
      // Another base map or terrain: its tiles were for the old one.
      if (source.current() !== source.provider) source.tiles = [];
      const left = [];
      for (const tile of source.tiles) {
        let promise;
        const request = new Cesium.Request({
          throttle: true,
          throttleByServer: true,
          priority: Number.MAX_VALUE,
          type: source.type,
        });
        try {
          promise = source.ask(tile, request);
        } catch {
          continue;
        }
        // Declined by the scheduler: asked again on a later frame.
        if (!promise) {
          left.push(tile);
          continue;
        }
        job.pending.add(request);
        const settle = () => job.pending.delete(request);
        Promise.resolve(promise).then(settle, settle);
      }
      source.tiles = left;
    }
    if (job.sources.every((source) => !source.tiles.length)) {
      offFrame?.();
      offFrame = null;
    }
  }

  function startSurface(eye) {
    if (scene.globe?.show === false) return;
    const ground = viewGround(
      eye,
      scene.canvas?.clientHeight || scene.canvas?.height,
    );
    if (!ground) return;
    const sse = scene.globe?.maximumScreenSpaceError;
    const terrain = terrainOf();
    const errorOf =
      typeof terrain?.getLevelMaximumGeometricError === 'function'
        ? (level) => terrain.getLevelMaximumGeometricError(level)
        : undefined;
    const sources = [];
    const imagery = baseImageryProvider({ scene });
    const imageryLevel =
      imagery &&
      imageryLevelForView(imagery.tilingScheme, {
        metresPerPixel: ground.metresPerPixel,
        latitudeDeg: ground.latitudeDeg,
        geographic:
          imagery.tilingScheme.projection instanceof
          Cesium.GeographicProjection,
        tileWidthPx: imagery.tileWidth,
        minimumLevel: imagery.minimumLevel,
        maximumLevel: imagery.maximumLevel,
        maximumScreenSpaceError: sse,
        terrainLevelErrorM: errorOf,
      });
    if (Number.isInteger(imageryLevel))
      sources.push({
        type: Cesium.RequestType.IMAGERY,
        provider: imagery,
        current: () => baseImageryProvider({ scene }),
        tiles: tilesAround(
          imagery.tilingScheme,
          ground,
          imageryLevel,
          imagery.minimumLevel,
        ),
        ask: (tile, request) =>
          imagery.requestImage(tile.x, tile.y, tile.level, request),
      });
    // Terrain from a server; the ellipsoid's own needs none.
    if (
      errorOf &&
      typeof terrain.requestTileGeometry === 'function' &&
      terrain.tilingScheme &&
      !(terrain instanceof Cesium.EllipsoidTerrainProvider)
    )
      sources.push({
        type: Cesium.RequestType.TERRAIN,
        provider: terrain,
        current: terrainOf,
        tiles: tilesAround(
          terrain.tilingScheme,
          ground,
          terrainLevelForView(terrain, ground.metresPerPixel, sse),
        ),
        ask: (tile, request) =>
          terrain.requestTileGeometry(tile.x, tile.y, tile.level, request),
      });
    if (!sources.some((source) => source.tiles.length)) return;
    surface = { sources, pending: new Set(), askedAt: -Infinity };
    offFrame = scene.postRender?.addEventListener(askSurface) ?? null;
    askSurface();
  }

  return {
    preloadView(view) {
      stop();
      if (!view?.destination || scene.mode !== Cesium.SceneMode.SCENE3D) return;
      const spec = {
        destination: toDestination(view.destination),
        orientation: toOrientation(view.orientation),
      };
      const eye = aimFlightPreload(scene, camera.frustum, spec);
      if (!eye) return;
      releaseHold = holdFlightPreload(
        camera,
        () => scene.mode === Cesium.SceneMode.SCENE3D,
      );
      startSurface(eye);
      scene.requestRender();
    },
    dispose: stop,
  };
}
