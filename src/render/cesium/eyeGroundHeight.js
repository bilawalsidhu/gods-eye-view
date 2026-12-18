/**
 * @module render/cesium/eyeGroundHeight
 * @description How often Cesium reads the ground under its camera, while a
 * camera controller of the application's drives it.
 *
 * Cesium reads that height at the start of every frame the camera has moved
 * in (`Scene.initializeFrame`), then follows the ground under the eye
 * (`Scene#updateHeight`): after every frame that selects a new 3D tile under
 * the eye, it reads the height again (`Scene.render`'s after-render calls).
 * Over 3D tiles each read copies a tile's vertices back from the GPU and
 * waits for them. Cesium's own collision is off under a controller, which
 * leaves the height one use: whether the camera is underground (the sky and
 * the fog are hidden there), `cartographic.height < globeHeight`.
 *
 * So the last height is kept while the eye is above that ground and has
 * moved less than `REUSE_SHARE` of its height over it, for at most
 * `REUSE_MS`: an eye flown into a cliff or a tower is told it is inside that
 * much later. Near the ground, or under it, the ground is read on every
 * frame the camera moves, as Cesium does. Where a read finds no ground (a
 * camera following an aircraft up close has no tile loaded under itself) that
 * answer is kept for `REUSE_MS` too: the eye is not underground there.
 *
 * Where no ground can be over the eye, the eye is not underground whatever a
 * read would find, so nothing is read and the tilesets' follow of the eye is
 * muted (`muteTilesetGroundFollow`); the first moving frame below reads
 * afresh and follows again. No ground is over the eye:
 * - above `GROUND_CEILING_M`, on any globe;
 * - on Earth, in a scene that is 3D for good and drawn at true height, above
 *   `EARTH_GROUND_CEILING_M`;
 * - or there, with the globe hidden (only 3D tiles are read), more than
 *   `FLOOR_CLEARANCE_M`, plus the largest geometric error of the drawn
 *   tiles on the eye's vertical (`coarsestTileOnVertical`), above the
 *   highest terrain height cached over the
 *   eye's coarse floor cell and the eight around it, where the application
 *   has handed its terrain floor (`useTerrainFloor`, from `blockFloorTopM`
 *   in `src/data/groundFloor.js`). The kept ground height is then that
 *   terrain height, so a height kept from elsewhere cannot tell the eye
 *   underground. Until the cells come they are read as Cesium does; they
 *   are asked for only where the floor could spare a read, one patch around
 *   the eye at a time and at most `FLOOR_WARMS_PER_MINUTE` a minute. A
 *   still eye whose cells come is looked at again where it was read.
 *
 * The same rule tells, for any point, whether ground can stand at or above
 * it (`groundClearAt`): a camera controller keeping its eye above the
 * ground need not read the scene where it cannot (the native camera's
 * `groundClear`, `controlledCamera.js`).
 */
import * as Cesium from 'cesium';
import {
  answerGroundHeightStale,
  groundHeightUnderCamera,
  muteTilesetGroundFollow,
  selectedTiles,
  setGroundHeightUnderCamera,
} from './internals.js';

/** The share of its height above the ground the eye may move on one read. */
const REUSE_SHARE = 0.1;
/** The longest one read is kept, ms: tiles refine and maps are switched. */
const REUSE_MS = 500;
/**
 * Metres above the ellipsoid no ground reaches: the highest ground of Earth
 * is under 9 km, of the Moon and Mars under 25 km; the rest is room for
 * coarse tiles' error.
 */
export const GROUND_CEILING_M = 100_000;
/**
 * Metres above the WGS84 ellipsoid no ground of Earth reaches, buildings on
 * it included: its highest ground stands under 8,850 m above the ellipsoid.
 */
export const EARTH_GROUND_CEILING_M = 10_000;
/**
 * Metres the drawn surface may stand above the terrain floor: 80 m for the
 * drawn ground over the terrain heights (refined tiles and the terrain data
 * disagree by far less), and 1,500 m for what stands on it (the tallest
 * building is 828 m, the tallest being built about 1,000 m).
 */
export const FLOOR_CLEARANCE_M = 80 + 1_500;
/**
 * Metres above the ellipsoid under the lowest dry ground (the Dead Sea's
 * shore, about 430 m under sea level): below `LOWEST_GROUND_M +
 * FLOOR_CLEARANCE_M` the floor can never spare a read, so it is not asked.
 */
const LOWEST_GROUND_M = -500;
/**
 * The floor under the eye is asked for at most this often, a few at once:
 * the terrain route is shared with every layer's floors.
 */
const FLOOR_WARMS_PER_MINUTE = 6;
const FLOOR_WARM_BURST = 2;
/** How often a still eye that reads as Cesium does is looked at again, ms. */
const STILL_CHECK_MS = 1_000;

/**
 * @typedef {object} TerrainFloor
 * @property {(lat: number, lon: number) => number|null} topM The highest
 *   terrain height over the point's floor cell and the eight around it, null
 *   while not cached (`blockFloorTopM`).
 * @property {(lat: number, lon: number) => Promise<void>} warm Ask for
 *   those cells and those around them, settling once they are answered or
 *   have failed (`warmFloorBlock`).
 */

const verticalRay = new Cesium.Ray();
const verticalHit = new Cesium.Interval();

/**
 * The largest geometric error among the tiles a height read at `cartographic`
 * would intersect: over every shown collidable tileset among `primitives`
 * (walked as `Scene#getHeight` walks them), the selected tiles whose content
 * sphere the vertical meets (as `Cesium3DTileset#pick` picks its candidates,
 * from `selectedTiles`). A tile's geometric error is the error, in metres,
 * its producer states for drawing it without its children; it is taken as
 * how far its drawn surface may stand from the finest one, so a coarse
 * parent standing in for children not loaded widens the clearance by it
 * (an assumption about the tileset; the clearance's 1,580 m stays on top).
 * 0 with no such tile;
 * Infinity where a tileset's selection cannot be read. Allocates nothing.
 * @param {object} primitives Cesium PrimitiveCollection.
 * @param {object} cartographic Cesium Cartographic.
 * @param {object} ellipsoid Cesium Ellipsoid.
 * @returns {number} Metres.
 */
function coarsestTileOnVertical(primitives, cartographic, ellipsoid) {
  // The ray `Cesium3DTileset#getHeight` casts.
  const ray = verticalRay;
  ellipsoid.cartographicToCartesian(cartographic, ray.direction);
  Cesium.Cartesian3.normalize(ray.direction, ray.direction);
  Cesium.Cartesian3.negate(ray.direction, ray.direction);
  Cesium.Cartesian3.multiplyByScalar(
    ray.direction,
    -2 * ellipsoid.maximumRadius,
    ray.origin,
  );
  return coarsestOnRay(primitives, ray);
}

function coarsestOnRay(primitives, ray) {
  let coarsest = 0;
  if (!primitives) return coarsest;
  for (let i = 0; i < primitives.length; i++) {
    const primitive = primitives.get(i);
    let error = 0;
    if (primitive instanceof Cesium.PrimitiveCollection)
      error = coarsestOnRay(primitive, ray);
    else if (
      primitive?.isCesium3DTileset === true &&
      primitive.show &&
      primitive.enableCollision
    ) {
      const tiles = selectedTiles(primitive);
      if (!Array.isArray(tiles)) return Infinity;
      for (let j = 0; j < tiles.length; j++) {
        const tile = tiles[j];
        const sphere = tile?.contentBoundingVolume?.boundingSphere;
        if (!sphere || !tile.content) continue;
        if (!Cesium.IntersectionTests.raySphere(ray, sphere, verticalHit))
          continue;
        const tileError = Number.isFinite(tile.geometricError)
          ? tile.geometricError
          : Infinity;
        if (tileError > error) error = tileError;
      }
    }
    if (error > coarsest) coarsest = error;
  }
  return coarsest;
}

/** Each scene's terrain floor (`useTerrainFloor`). */
const terrainFloors = new WeakMap();

/** Whether the scene is Earth's, 3D for good, drawn at true height. */
function trueEarth(scene) {
  return (
    scene.scene3DOnly === true &&
    scene.mode === Cesium.SceneMode.SCENE3D &&
    scene.verticalExaggeration === 1 &&
    Cesium.Ellipsoid.WGS84.equals(scene.ellipsoid)
  );
}

/** What `floorRule` tells: a ceiling holds, or a block of cells is cold. */
const ABOVE_CEILING = Infinity;
const FLOOR_COLD = -Infinity;

/**
 * The rule by which no ground can stand at or above `cartographic` (its
 * height, metres above the ellipsoid) in `scene`: `ABOVE_CEILING` where a
 * ceiling says so; the terrain floor's top over the point's block where
 * the floor says so; `FLOOR_COLD` where the floor could but its block is
 * not cached; NaN where ground may stand there. Reads nothing of the
 * scene but the tiles it draws, asks for nothing, allocates nothing.
 * @param {object} scene Cesium Scene.
 * @param {object} cartographic Cesium Cartographic (radians).
 * @returns {number}
 */
function floorRule(scene, cartographic) {
  const height = cartographic.height;
  if (height > GROUND_CEILING_M) return ABOVE_CEILING;
  if (!trueEarth(scene)) return NaN;
  if (height > EARTH_GROUND_CEILING_M) return ABOVE_CEILING;
  // A shown globe draws fill meshes and coarse terrain the floor does not
  // bound; its read copies nothing back from the GPU anyway.
  if (scene.globe?.show === true) return NaN;
  if (!(height > LOWEST_GROUND_M + FLOOR_CLEARANCE_M)) return NaN;
  const floor = terrainFloors.get(scene);
  if (!floor) return NaN;
  let top;
  try {
    top = floor.topM(
      Cesium.Math.toDegrees(cartographic.latitude),
      Cesium.Math.toDegrees(cartographic.longitude),
    );
  } catch {
    return NaN;
  }
  if (!Number.isFinite(top)) return FLOOR_COLD;
  if (!(height > top + FLOOR_CLEARANCE_M)) return NaN;
  // A tile drawn coarse (a parent standing in for children not loaded or
  // not asked for) can span a valley far above the floor: by as much as
  // its geometric error.
  const coarse = coarsestTileOnVertical(
    scene.primitives,
    cartographic,
    scene.ellipsoid,
  );
  return height > top + FLOOR_CLEARANCE_M + coarse ? top : NaN;
}

const clearScratch = new Cesium.Cartographic();

/**
 * Whether no ground can stand at or above `height` metres (above the
 * ellipsoid) over `lon`, `lat` (degrees) in `scene`, by the rule that
 * spares the read under the camera (the ceilings, or the terrain floor
 * handed with `useTerrainFloor`, its clearance and the drawn tiles'
 * coarseness): true only where that rule says so, false wherever the scene
 * would have to be read to tell. Reads only cached floor cells, asks for
 * none, allocates nothing.
 * @param {object} scene Cesium Scene.
 * @param {number} lon
 * @param {number} lat
 * @param {number} height
 * @returns {boolean}
 */
export function groundClearAt(scene, lon, lat, height) {
  if (!scene || !Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  if (!Number.isFinite(height)) return false;
  const at = Cesium.Cartographic.fromDegrees(lon, lat, height, clearScratch);
  const rule = floorRule(scene, at);
  return rule === rule && rule !== FLOOR_COLD;
}

/**
 * Bound the ground under `scene`'s camera by `floor`, for as long as it is
 * kept; without one only the ceilings spare reads.
 * @param {object} scene Cesium Scene.
 * @param {TerrainFloor} floor
 * @returns {() => void} Stop using it.
 */
export function useTerrainFloor(scene, floor) {
  terrainFloors.set(scene, floor);
  return () => {
    if (terrainFloors.get(scene) === floor) terrainFloors.delete(scene);
  };
}

/**
 * Keep the ground height under the camera for as long as the module says.
 * @param {object} scene
 * @param {() => number} [now] Milliseconds, never going back.
 * @returns {() => void} Let Cesium read it on every move again.
 */
export function reuseEyeGroundHeight(scene, now = () => performance.now()) {
  /** Where and when the height was last read; `readAt` NaN before any. */
  const readFrom = new Cesium.Cartesian3();
  let readAt = NaN;
  /** Floor warms that may start now, refilled over time; one at a time. */
  let warms = FLOOR_WARM_BURST;
  let warmsAt = NaN;
  let warming = false;
  /** The warm to start: its floor and point. */
  let warmFloor = null;
  let warmLat = NaN;
  let warmLon = NaN;
  /** A warm has landed since the floor was last looked at. */
  let landed = false;
  /** When a still eye was last looked at (`stillAfterWarm`). */
  let stillCheckAt = -Infinity;
  /** The eye spared its read since the last one. */
  let spared = false;
  /** Until when reads are not kept, after a spared stretch ends. */
  let unkeptUntil = -Infinity;

  /** Ask for the floor around a point, within the warm budget. */
  function warm(floor, lat, lon) {
    if (warming) return;
    const t = now();
    if (Number.isFinite(warmsAt))
      warms = Math.min(
        FLOOR_WARM_BURST,
        warms + ((t - warmsAt) * FLOOR_WARMS_PER_MINUTE) / 60_000,
      );
    warmsAt = t;
    if (warms < 1) return;
    warms -= 1;
    warming = true;
    warmFloor = floor;
    warmLat = lat;
    warmLon = lon;
    // Asked after the frame's evaluation, which builds nothing.
    queueMicrotask(startWarm);
  }

  function startWarm() {
    let asked;
    try {
      asked = warmFloor.warm(warmLat, warmLon);
    } catch (error) {
      asked = Promise.reject(error);
    }
    warmFloor = null;
    // A warm that failed is settled as one that came: the cells it left
    // uncached are read as Cesium does.
    Promise.resolve(asked).then(warmed, warmed);
  }

  function warmed() {
    warming = false;
    landed = true;
  }

  /**
   * Whether no ground can stand over the eye at `cartographic`, setting the
   * kept height to the terrain floor where that told it.
   */
  function clearOfGround(cartographic) {
    landed = false;
    const rule = floorRule(scene, cartographic);
    // Ground may stand over the eye: read as Cesium does.
    if (rule !== rule) return false;
    if (rule === FLOOR_COLD) {
      // The floor could spare the read once its cells come.
      const floor = terrainFloors.get(scene);
      warm(
        floor,
        Cesium.Math.toDegrees(cartographic.latitude),
        Cesium.Math.toDegrees(cartographic.longitude),
      );
      return false;
    }
    // Under a ceiling's answer the height kept stands; under the floor's it
    // is the floor's, so a height kept from elsewhere cannot tell the eye
    // underground.
    if (rule !== ABOVE_CEILING) setGroundHeightUnderCamera(scene, rule);
    return true;
  }

  /** The eye is clear of the ground: no read, and no tile follows it. */
  function spare() {
    readAt = NaN;
    spared = true;
    // In a scene that is 3D for good, as every one of the app's is: in
    // Columbus view Cesium's follow over terrain answers other heights.
    if (scene.scene3DOnly === true) muteTilesetGroundFollow(scene);
  }

  /**
   * A frame Cesium has not marked moved, the eye spared its read: looked at
   * again as it is now (it may have been placed elsewhere between frames, a
   * tileset may have been added or shown, tiles reloaded, the globe shown).
   * Still clear, it stays spared and its tiles' follow stays muted;
   * otherwise it is read on this frame, as the height kept is the floor's,
   * not one read there.
   * @returns {boolean} Whether to read now.
   */
  function stillSpared() {
    if (!clearOfGround(scene.camera.positionCartographic)) {
      // Read now, and not kept (see `usable`): Cesium would have kept a
      // height read here, where this one stood in for the floor's.
      spared = false;
      unkeptUntil = now() + REUSE_MS;
      return true;
    }
    if (scene.scene3DOnly === true) muteTilesetGroundFollow(scene);
    return false;
  }

  /**
   * Whether the kept height serves a frame Cesium has marked the camera
   * moved in; the mark is settled, as a read would, where nothing is read.
   */
  function usable(settle) {
    const { positionCartographic, positionWC } = scene.camera;
    if (clearOfGround(positionCartographic)) {
      spare();
      // Cleared as Cesium's read would; later frames are looked at by
      // `stillSpared` until the eye moves.
      settle();
      return true;
    }
    // Reads in the first REUSE_MS below a spared stretch are not kept: what
    // Cesium would have read during the stretch is not known, so none is
    // kept past where its reads would have run out. Each moving frame there
    // is read, as Cesium reads it.
    if (spared) {
      spared = false;
      unkeptUntil = now() + REUSE_MS;
      return false;
    }
    if (!(now() - readAt < REUSE_MS)) return false;
    const ground = groundHeightUnderCamera(scene);
    if (ground === undefined) return true;
    const clearance = positionCartographic.height - ground;
    return (
      clearance > 0 &&
      Cesium.Cartesian3.distance(readFrom, positionWC) <=
        clearance * REUSE_SHARE
    );
  }

  /**
   * A still eye whose floor has just come, or that has stayed still for
   * STILL_CHECK_MS since it was last looked at (the warm budget refills,
   * other layers' warms land): clear of the ground now, its tiles stop
   * following it. Only where it was last read, so a camera set between
   * frames waits for Cesium to mark it moved.
   */
  function stillAfterWarm() {
    stillCheckAt = now();
    const { positionCartographic, positionWC } = scene.camera;
    if (!Cesium.Cartesian3.equals(readFrom, positionWC)) return;
    if (clearOfGround(positionCartographic)) spare();
  }

  return answerGroundHeightStale(scene, {
    get(stale, settle) {
      if (stale) return !usable(settle);
      if (spared) return stillSpared();
      if (landed || !(now() - stillCheckAt < STILL_CHECK_MS)) stillAfterWarm();
      return false;
    },
    cleared() {
      spared = false;
      Cesium.Cartesian3.clone(scene.camera.positionWC, readFrom);
      const t = now();
      readAt = t < unkeptUntil ? NaN : t;
    },
  });
}
