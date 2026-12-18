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
 * - or there, more than `FLOOR_CLEARANCE_M` above the highest terrain height
 *   cached over the eye's coarse floor cell and the eight around it, where
 *   the application has handed its terrain floor (`useTerrainFloor`, from
 *   `blockFloorTopM` in `src/data/groundFloor.js`). The kept ground height
 *   is then that terrain height, so a height kept from elsewhere cannot tell
 *   the eye underground. Cells not cached are asked for, once per cell the
 *   eye enters, and read as Cesium does until they come.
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
 * Metres the drawn surface may stand above the terrain floor: 80 m a drawn
 * ground may stand above the terrain height (the mesh floor's window,
 * `MESH_FLOOR_ABOVE_PRIOR_M`), and 1,000 m for what stands on it (the
 * tallest building is 828 m).
 */
export const FLOOR_CLEARANCE_M = 80 + 1_000;

/**
 * @typedef {object} TerrainFloor
 * @property {(lat: number, lon: number) => number|null} topM The highest
 *   terrain height over the point's floor cell and the eight around it, null
 *   while not cached (`blockFloorTopM`).
 * @property {(lat: number, lon: number) => void} warm Ask for those cells
 *   (`warmFloorBlock`).
 */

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
  /** The floor cell last asked for, in thousandths of a degree. */
  let warmedLat = NaN;
  let warmedLon = NaN;

  /** Whether the scene is Earth's, 3D for good, drawn at true height. */
  function trueEarth() {
    return (
      scene.scene3DOnly === true &&
      scene.mode === Cesium.SceneMode.SCENE3D &&
      scene.verticalExaggeration === 1 &&
      Cesium.Ellipsoid.WGS84.equals(scene.ellipsoid)
    );
  }

  /**
   * Whether no ground can stand over the eye at `cartographic`, setting the
   * kept height to the terrain floor where that told it.
   */
  function clearOfGround(cartographic) {
    const height = cartographic.height;
    if (height > GROUND_CEILING_M) return true;
    if (!trueEarth()) return false;
    if (height > EARTH_GROUND_CEILING_M) return true;
    const floor = terrainFloors.get(scene);
    if (!floor) return false;
    const lat = Cesium.Math.toDegrees(cartographic.latitude);
    const lon = Cesium.Math.toDegrees(cartographic.longitude);
    const top = floor.topM(lat, lon);
    if (top === null) {
      const cellLat = Math.round(lat * 1000);
      const cellLon = Math.round(lon * 1000);
      if (cellLat !== warmedLat || cellLon !== warmedLon) {
        warmedLat = cellLat;
        warmedLon = cellLon;
        floor.warm(lat, lon);
      }
      return false;
    }
    if (!(height > top + FLOOR_CLEARANCE_M)) return false;
    setGroundHeightUnderCamera(scene, top);
    return true;
  }

  function usable() {
    const { positionCartographic, positionWC } = scene.camera;
    if (clearOfGround(positionCartographic)) {
      readAt = NaN;
      // Asked only once Cesium has marked the camera moved: that mark stays
      // until a read, so the first frame below reads afresh, as Cesium would.
      // Only in a scene that is 3D for good, as every one of the app's is:
      // in Columbus view Cesium's follow over terrain answers other heights.
      if (scene.scene3DOnly === true) muteTilesetGroundFollow(scene);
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

  return answerGroundHeightStale(scene, {
    get: (stale) => stale && !usable(),
    cleared() {
      Cesium.Cartesian3.clone(scene.camera.positionWC, readFrom);
      readAt = now();
    },
  });
}
