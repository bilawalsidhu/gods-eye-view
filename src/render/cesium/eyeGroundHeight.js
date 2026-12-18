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
 * - or there, with the globe hidden (only 3D tiles are read) and every
 *   collidable tileset's wanted tiles loaded (no coarse parent standing in
 *   for them), more than
 *   `FLOOR_CLEARANCE_M` above the highest terrain height cached over the
 *   eye's coarse floor cell and the eight around it, where the application
 *   has handed its terrain floor (`useTerrainFloor`, from `blockFloorTopM`
 *   in `src/data/groundFloor.js`). The kept ground height is then that
 *   terrain height, so a height kept from elsewhere cannot tell the eye
 *   underground. Until the cells come they are read as Cesium does; they
 *   are asked for only where the floor could spare a read, one patch around
 *   the eye at a time and at most `FLOOR_WARMS_PER_MINUTE` a minute. A
 *   still eye whose cells come is looked at again where it was read.
 */
import * as Cesium from 'cesium';
import {
  answerGroundHeightStale,
  groundHeightUnderCamera,
  muteTilesetGroundFollow,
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

/**
 * @typedef {object} TerrainFloor
 * @property {(lat: number, lon: number) => number|null} topM The highest
 *   terrain height over the point's floor cell and the eight around it, null
 *   while not cached (`blockFloorTopM`).
 * @property {(lat: number, lon: number) => Promise<void>} warm Ask for
 *   those cells and those around them, settling once they are answered or
 *   have failed (`warmFloorBlock`).
 */

/**
 * Whether every shown collidable tileset among `primitives` (walked as
 * `Scene#getHeight` walks them, into nested primitive collections) has
 * loaded the tiles it wants. Allocates nothing.
 * @param {object} primitives Cesium PrimitiveCollection.
 * @returns {boolean}
 */
function collidableTilesLoaded(primitives) {
  if (!primitives) return true;
  for (let i = 0; i < primitives.length; i++) {
    const primitive = primitives.get(i);
    if (primitive instanceof Cesium.PrimitiveCollection) {
      if (!collidableTilesLoaded(primitive)) return false;
    } else if (
      primitive?.isCesium3DTileset === true &&
      primitive.show &&
      primitive.enableCollision &&
      primitive.tilesLoaded !== true
    )
      return false;
  }
  return true;
}

/** Each scene's terrain floor (`useTerrainFloor`). */
const terrainFloors = new WeakMap();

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
  /** A warm has landed since the floor was last looked at. */
  let landed = false;
  /** The eye spared its read since the last one, and where. */
  let spared = false;
  const sparedAt = new Cesium.Cartesian3();

  /** Whether the scene is Earth's, 3D for good, drawn at true height. */
  function trueEarth() {
    return (
      scene.scene3DOnly === true &&
      scene.mode === Cesium.SceneMode.SCENE3D &&
      scene.verticalExaggeration === 1 &&
      Cesium.Ellipsoid.WGS84.equals(scene.ellipsoid)
    );
  }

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
    let asked;
    try {
      asked = floor.warm(lat, lon);
    } catch (error) {
      asked = Promise.reject(error);
    }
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
    const height = cartographic.height;
    if (height > GROUND_CEILING_M) return true;
    if (!trueEarth()) return false;
    if (height > EARTH_GROUND_CEILING_M) return true;
    // A shown globe draws fill meshes and coarse terrain the floor does not
    // bound; its read copies nothing back from the GPU anyway.
    if (scene.globe?.show === true) return false;
    if (!(height > LOWEST_GROUND_M + FLOOR_CLEARANCE_M)) return false;
    // While tiles load, a tileset draws a parent many levels coarser than
    // its children, which can span a valley far above the floor.
    if (!collidableTilesLoaded(scene.primitives)) return false;
    const floor = terrainFloors.get(scene);
    if (!floor) return false;
    const lat = Cesium.Math.toDegrees(cartographic.latitude);
    const lon = Cesium.Math.toDegrees(cartographic.longitude);
    let top;
    try {
      top = floor.topM(lat, lon);
    } catch {
      return false;
    }
    if (!Number.isFinite(top)) {
      warm(floor, lat, lon);
      return false;
    }
    if (!(height > top + FLOOR_CLEARANCE_M)) return false;
    setGroundHeightUnderCamera(scene, top);
    return true;
  }

  /** The eye is clear of the ground: no read, and no tile follows it. */
  function spare() {
    readAt = NaN;
    spared = true;
    Cesium.Cartesian3.clone(scene.camera.positionWC, sparedAt);
    // In a scene that is 3D for good, as every one of the app's is: in
    // Columbus view Cesium's follow over terrain answers other heights.
    if (scene.scene3DOnly === true) muteTilesetGroundFollow(scene);
  }

  /**
   * A frame Cesium has not marked moved, the eye spared its read. Placed
   * elsewhere between frames, it is looked at where it is now: still clear,
   * it stays spared; otherwise it is read on this frame, as the height kept
   * is the floor's, not one read there. Each such frame its tiles' follow
   * stays muted, a tileset added since included.
   * @returns {boolean} Whether to read now.
   */
  function stillSpared() {
    const { positionCartographic, positionWC } = scene.camera;
    if (!Cesium.Cartesian3.equals(sparedAt, positionWC)) {
      if (!clearOfGround(positionCartographic)) {
        spared = false;
        return true;
      }
      Cesium.Cartesian3.clone(positionWC, sparedAt);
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
      // Cleared as Cesium's read would: a still eye is not looked at again
      // until it moves (`stillSpared`).
      settle();
      return true;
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
   * A still eye whose floor has just come: clear of the ground now, its
   * tiles stop following it. Only where it was last read, so a camera set
   * between frames waits for Cesium to mark it moved.
   */
  function stillAfterWarm() {
    const { positionCartographic, positionWC } = scene.camera;
    if (!Cesium.Cartesian3.equals(readFrom, positionWC)) return;
    if (clearOfGround(positionCartographic)) spare();
  }

  return answerGroundHeightStale(scene, {
    get(stale, settle) {
      if (stale) return !usable(settle);
      if (spared) return stillSpared();
      if (landed) stillAfterWarm();
      return false;
    },
    cleared() {
      spared = false;
      Cesium.Cartesian3.clone(scene.camera.positionWC, readFrom);
      readAt = now();
    },
  });
}
