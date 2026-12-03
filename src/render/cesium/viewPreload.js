/**
 * @module render/cesium/viewPreload
 * @description The camera port's `preloadView` (capability `viewPreload`).
 * Cesium pre-loads only the destination of its own `flyTo`; a flight the
 * application drives by setting a view each frame (the globe jump, the
 * opening) gets nothing. This aims Cesium's flight-destination pass at the
 * view for 3D tiles, and asks the globe's base imagery and server terrain
 * for the tiles around it at the lowest priority, so the browser's cache
 * holds them at the landing. Tiles the scheduler declines or drops are
 * asked again while the pre-load lasts.
 */
import * as Cesium from 'cesium';
import { aimFlightPreload, holdFlightPreload } from './internals.js';
import {
  askLowest,
  baseImageryLevel,
  baseImageryProvider,
} from './imageryLookAhead.js';
import { toDestination, toOrientation } from './camera.js';
import { terrainLevelForView } from '../../cockpitOrbital.js';

/** Tiles asked for at the view's level, centre first. */
export const PRELOAD_TILES = 24;

/** Tiles asked for at the level above, centre first. */
export const PRELOAD_PARENT_TILES = 8;

/** Tiles asked for at the finer level the near edge of a tilted view needs, nearest it first. */
export const PRELOAD_NEAR_TILES = 8;

/** Declined tiles are asked again at most this often, ms. */
const ASK_INTERVAL_MS = 250;

/** Rays cast across the frame in fractions of its half width and height, centre first. */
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
 * Where the view at `eye` meets the ground, the ellipsoid raised by
 * `groundHeightM` (while the eye is above it): the points its rays
 * across the frame (`SPREAD`) reach, centre first, those into the sky
 * left out, and the ground one CSS pixel covers at the centre and,
 * when nearer the eye, at the frame's bottom edge (`near`). A centre ray
 * into the sky takes the point below the eye.
 * @param {object} eye A Cesium camera placed at the view.
 * @param {number} heightPx The canvas's height, CSS pixels.
 * @param {number} [groundHeightM] The ground's height there, metres.
 * @returns {{points: Array<{lat: number, lon: number}>,
 *   metresPerPixel: number,
 *   near: {lat: number, lon: number, metresPerPixel: number}|null}|null}
 */
export function viewGround(eye, heightPx, groundHeightM = 0) {
  const fovy = eye.frustum?.fovy;
  if (!(fovy > 0) || !(heightPx > 0)) return null;
  const wgs84 = Cesium.Ellipsoid.WGS84;
  const position = eye.positionWC;
  const eyeHeightM = wgs84.cartesianToCartographic(position)?.height;
  const lift =
    Number.isFinite(groundHeightM) && eyeHeightM > groundHeightM
      ? groundHeightM
      : 0;
  const { radii } = wgs84;
  const ground = lift
    ? new Cesium.Ellipsoid(radii.x + lift, radii.y + lift, radii.z + lift)
    : wgs84;
  const tanUp = Math.tan(fovy / 2);
  const tanAcross = tanUp * (eye.frustum.aspectRatio || 1);
  const scratch = new Cesium.Cartesian3();
  /** Where the ray through the frame at (across, up) meets the ground, and how far. */
  const cast = (across, up) => {
    const direction = Cesium.Cartesian3.clone(
      eye.directionWC,
      new Cesium.Cartesian3(),
    );
    Cesium.Cartesian3.add(
      direction,
      Cesium.Cartesian3.multiplyByScalar(
        eye.rightWC,
        across * tanAcross,
        scratch,
      ),
      direction,
    );
    Cesium.Cartesian3.add(
      direction,
      Cesium.Cartesian3.multiplyByScalar(eye.upWC, up * tanUp, scratch),
      direction,
    );
    Cesium.Cartesian3.normalize(direction, direction);
    const ray = new Cesium.Ray(position, direction);
    const hit = Cesium.IntersectionTests.rayEllipsoid(ray, ground);
    if (!(hit?.start > 0)) return null;
    return {
      at: Cesium.Ray.getPoint(ray, hit.start, new Cesium.Cartesian3()),
      distanceM: hit.start,
    };
  };
  const lonLat = (cartesian) => {
    const at = wgs84.cartesianToCartographic(cartesian);
    return at && { lat: toDegrees(at.latitude), lon: toDegrees(at.longitude) };
  };
  const centreHit = cast(0, 0);
  const centre =
    centreHit?.at ??
    ground.scaleToGeodeticSurface(position, new Cesium.Cartesian3());
  const distanceM = centreHit
    ? centreHit.distanceM
    : centre && Cesium.Cartesian3.distance(position, centre);
  const centrePoint = centre && lonLat(centre);
  if (!centrePoint || !(distanceM > 0)) return null;
  const points = [centrePoint];
  const perPixel = (d) => (2 * d * tanUp) / heightPx;
  let near = null;
  for (const { across, up } of SPREAD) {
    if (!across && !up) continue;
    const hit = cast(across, up);
    const point = hit && lonLat(hit.at);
    if (!point) continue;
    points.push(point);
    if (across === 0 && up === -1 && hit.distanceM < distanceM)
      near = { ...point, metresPerPixel: perPixel(hit.distanceM) };
  }
  return { points, metresPerPixel: perPixel(distanceM), near };
}

/**
 * The tiles of `tilingScheme` at `level` over the span `points` cover,
 * nearest `anchor`'s first, at most `maxTiles`, only those `keep` takes.
 */
function tilesInView(
  tilingScheme,
  points,
  level,
  maxTiles,
  { anchor = points[0], keep } = {},
) {
  const cell = (p) =>
    tilingScheme.positionToTileXY(
      Cesium.Cartographic.fromDegrees(p.lon, p.lat),
      level,
    );
  const from = anchor && cell(anchor);
  if (!from) return [];
  const columns = tilingScheme.getNumberOfXTilesAtLevel(level);
  const rows = tilingScheme.getNumberOfYTilesAtLevel(level);
  let west = 0,
    east = 0,
    north = 0,
    south = 0;
  for (const point of points) {
    const xy = cell(point);
    if (!xy) continue;
    // Across the antimeridian the short way.
    let dx = xy.x - from.x;
    if (dx > columns / 2) dx -= columns;
    else if (dx < -columns / 2) dx += columns;
    const dy = xy.y - from.y;
    west = Math.min(west, dx);
    east = Math.max(east, dx);
    north = Math.min(north, dy);
    south = Math.max(south, dy);
  }
  // No more than maxTiles out from the anchor: a view to the horizon spans far more.
  west = Math.max(west, -maxTiles);
  east = Math.min(east, maxTiles);
  north = Math.max(north, -maxTiles);
  south = Math.min(south, maxTiles);
  const seen = new Set();
  const tiles = [];
  for (let dx = west; dx <= east; dx += 1)
    for (let dy = north; dy <= south; dy += 1) {
      const y = from.y + dy;
      if (y < 0 || y >= rows) continue;
      const x = (((from.x + dx) % columns) + columns) % columns;
      const key = `${level}/${x}/${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const tile = { x, y, level, key };
      if (keep && !keep(tile)) continue;
      tiles.push({ tile, d: dx * dx + dy * dy });
    }
  return tiles
    .sort((a, b) => a.d - b.d)
    .slice(0, maxTiles)
    .map(({ tile }) => tile);
}

/**
 * Whether `provider`'s tiles may be loaded ahead: not the public
 * OpenStreetMap tile server's, whose usage policy forbids loading what is
 * not being viewed.
 */
function preloadAllowed(provider) {
  let host;
  try {
    host = new URL(provider.url).hostname;
  } catch {
    return true;
  }
  return (
    host !== 'tile.openstreetmap.org' &&
    !host.endsWith('.tile.openstreetmap.org')
  );
}

/**
 * `tiles` as `terrain` has them: each one it says it lacks replaced by its
 * nearest ancestor it does not, repeats dropped, order kept.
 */
function availableTiles(terrain, tiles) {
  if (typeof terrain.getTileDataAvailable !== 'function') return tiles;
  const seen = new Set();
  const out = [];
  for (let { x, y, level } of tiles) {
    while (level >= 0 && terrain.getTileDataAvailable(x, y, level) === false) {
      x >>= 1;
      y >>= 1;
      level -= 1;
    }
    if (level < 0) continue;
    const key = `${level}/${x}/${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x, y, level, key });
  }
  return out;
}

/**
 * @param {object} scene Cesium Scene.
 * @param {object} camera The scene's Cesium Camera.
 * @param {{now?: () => number}} [options] `now`, the clock declined tiles
 *   are asked again by, ms.
 * @returns {{preloadView: (view: import('../contract/camera').ViewSpec|null,
 *   options?: {groundHeightM?: number})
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

  const terrainOf = () => scene.terrainProvider;
  const sources = [
    { current: () => baseImageryProvider({ scene }), build: imagerySource },
    { current: terrainOf, build: terrainSource },
  ];

  function stopSurface() {
    offFrame?.();
    offFrame = null;
    // Downloads already running finish into the browser's cache; the rest
    // are dropped before they start.
    for (const request of surface?.pending ?? [])
      if (request.state !== Cesium.RequestState.ACTIVE) request.cancel();
    surface = null;
  }

  function stop() {
    releaseHold?.();
    releaseHold = null;
    stopSurface();
  }

  function imagerySource(provider, ground) {
    const tiles = [];
    if (provider && preloadAllowed(provider)) {
      const scheme = provider.tilingScheme;
      const keep = ({ x, y, level }) =>
        !provider.rectangle ||
        Cesium.Rectangle.intersection(
          scheme.tileXYToRectangle(x, y, level),
          provider.rectangle,
        ) !== undefined;
      const levelAt = (metresPerPixel, latitudeDeg) =>
        baseImageryLevel(provider, scene.globe, terrainOf(), {
          metresPerPixel,
          latitudeDeg,
        });
      const level = levelAt(ground.metresPerPixel, ground.points[0].lat);
      if (Number.isInteger(level)) {
        tiles.push(
          ...tilesInView(scheme, ground.points, level, PRELOAD_TILES, { keep }),
        );
        if (level > (provider.minimumLevel ?? 0))
          tiles.push(
            ...tilesInView(
              scheme,
              ground.points,
              level - 1,
              PRELOAD_PARENT_TILES,
              { keep },
            ),
          );
        if (ground.near) {
          const nearLevel = levelAt(
            ground.near.metresPerPixel,
            ground.near.lat,
          );
          if (nearLevel > level)
            tiles.push(
              ...tilesInView(
                scheme,
                ground.points,
                nearLevel,
                PRELOAD_NEAR_TILES,
                { anchor: ground.near, keep },
              ),
            );
        }
      }
    }
    return {
      provider,
      type: Cesium.RequestType.IMAGERY,
      tiles,
      ask: ({ x, y, level }, request) =>
        provider.requestImage(x, y, level, request),
    };
  }

  function terrainSource(provider, ground) {
    let tiles = [];
    if (
      typeof provider?.getLevelMaximumGeometricError === 'function' &&
      typeof provider.requestTileGeometry === 'function' &&
      provider.tilingScheme &&
      !(provider instanceof Cesium.EllipsoidTerrainProvider)
    ) {
      const level = terrainLevelForView(
        (l) => provider.getLevelMaximumGeometricError(l),
        ground.metresPerPixel,
        scene.globe?.maximumScreenSpaceError,
      );
      tiles = tilesInView(
        provider.tilingScheme,
        ground.points,
        level,
        PRELOAD_TILES,
      );
      if (level > 0)
        tiles.push(
          ...tilesInView(
            provider.tilingScheme,
            ground.points,
            level - 1,
            PRELOAD_PARENT_TILES,
          ),
        );
      tiles = availableTiles(provider, tiles);
    }
    return {
      provider,
      type: Cesium.RequestType.TERRAIN,
      tiles,
      ask: ({ x, y, level }, request) =>
        provider.requestTileGeometry(x, y, level, request),
    };
  }

  function askSurface() {
    const job = surface;
    if (!job) return;
    const t = now();
    if (t - job.askedAt < ASK_INTERVAL_MS) return;
    job.askedAt = t;
    if (scene.globe?.show === false) return;
    for (const [i, { current, build }] of sources.entries()) {
      const provider = current();
      if (!job.sources[i] || job.sources[i].provider !== provider)
        job.sources[i] = build(provider, job.ground);
      const source = job.sources[i];
      if (!source.tiles.length) continue;
      const left = [];
      for (const tile of source.tiles) {
        const asked = askLowest(
          (request) => source.ask(tile, request),
          source.type,
        );
        if (asked === null) continue; // the provider threw: not asked again
        if (!asked) {
          left.push(tile); // declined by the scheduler: asked again on a later frame
          continue;
        }
        const { request, promise } = asked;
        job.pending.add(request);
        promise.then(
          () => job.pending.delete(request),
          () => {
            job.pending.delete(request);
            // Dropped by the scheduler (no slot on its server, or bumped off its
            // queue) while this pre-load lasts: asked again on a later frame. A
            // tile that failed to load, or one this pre-load cancelled, is not.
            if (
              surface === job &&
              job.sources.includes(source) &&
              request.state === Cesium.RequestState.CANCELLED
            )
              source.tiles.push(tile);
          },
        );
      }
      source.tiles = left;
    }
  }

  function startSurface(eye, groundHeightM) {
    const ground = viewGround(
      eye,
      scene.canvas?.clientHeight || scene.canvas?.height,
      groundHeightM,
    );
    if (!ground) return;
    surface = { ground, sources: [], pending: new Set(), askedAt: -Infinity };
    offFrame = scene.postRender?.addEventListener(askSurface) ?? null;
    askSurface();
  }

  return {
    preloadView(view, { groundHeightM } = {}) {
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
      startSurface(eye, groundHeightM);
      scene.requestRender();
    },
    dispose: stop,
  };
}
