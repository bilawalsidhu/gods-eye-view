/**
 * @module render/cesium/eyeGroundHeight
 * @description How often Cesium reads the ground under its camera, while a
 * camera controller of the application's drives it.
 *
 * Cesium reads that height at the start of every frame the camera has moved
 * in (`Scene.initializeFrame`). Over 3D tiles the read copies a tile's
 * vertices back from the GPU and waits for them, on every frame of a follow.
 * Cesium's own collision is off under a controller, which leaves the height
 * one use: whether the camera is underground (the sky and the fog are hidden
 * there). So the last height is kept while the eye is above that ground and
 * has moved less than `REUSE_SHARE` of its height over it, for at most
 * `REUSE_MS`: an eye flown into a cliff or a tower is told it is inside that
 * much later. Near the ground, or under it, the ground is read on every
 * frame the camera moves, as Cesium does. Where a read finds no ground (a
 * camera following an aircraft up close has no tile loaded under itself) that
 * answer is kept for `REUSE_MS` too: the eye is not underground there.
 * Above `GROUND_CEILING_M` no ground can be over the eye, so the eye is not
 * underground whatever a read finds: nothing is read there at all, and the
 * first frame below it reads afresh. Nor do the 3D tiles refresh the height
 * there: after each read Cesium follows the ground under the eye, and each
 * tileset reads it again after each frame that selects a new tile under it
 * (`Scene#updateHeight`), while nothing above the ceiling uses that height
 * before the fresh read below it replaces it. The tilesets' part of that
 * follow is muted above the ceiling once the camera has moved; the globe's
 * part stays (it reads no GPU memory, and clamped billboards share its
 * cache), and the fresh read below follows afresh.
 */
import * as Cesium from 'cesium';
import {
  answerGroundHeightStale,
  muteTilesetGroundFollow,
  groundHeightUnderCamera,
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
 * Keep the ground height under the camera for as long as the module says.
 * @param {object} scene
 * @param {() => number} [now] Milliseconds, never going back.
 * @returns {() => void} Let Cesium read it on every move again.
 */
export function reuseEyeGroundHeight(scene, now = () => performance.now()) {
  /** Where and when the height was last read; `readAt` NaN before any. */
  const readFrom = new Cesium.Cartesian3();
  let readAt = NaN;

  function usable() {
    const { positionCartographic, positionWC } = scene.camera;
    if (positionCartographic.height > GROUND_CEILING_M) {
      readAt = NaN;
      // Asked only once Cesium has marked the camera moved: that mark stays
      // until a read, so the first frame below reads afresh, as Cesium would.
      // Until then the follow stays, as the height it keeps is the one a
      // frame below uses if the eye is set there before Cesium marks it.
      // Only in a scene that is 3D for good, as every one of the app's is.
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
