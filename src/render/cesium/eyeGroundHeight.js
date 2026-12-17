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
 * first frame below it reads afresh. Nor is the height refreshed there as
 * tiles load: after each read Cesium follows the ground under the eye,
 * reading it again after each frame that selects a new tile under it
 * (`Scene#updateHeight`), and nothing above the ceiling uses that height
 * before the fresh read below it replaces it. That follow is dropped above
 * the ceiling once the camera has moved, and the fresh read below registers
 * a new one.
 */
import * as Cesium from 'cesium';
import {
  answerGroundHeightStale,
  dropGroundHeightFollow,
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

  /**
   * Whether the eye is above the ceiling: then no read is due or used. The
   * follow goes once Cesium has marked the camera moved (`stale`): the mark
   * then stays until a read, so the first frame below reads afresh, as
   * Cesium would. Until then the follow stays, as the height it keeps is
   * the one a frame below would use if the eye were set there between
   * frames, before Cesium marks it moved.
   */
  function aboveCeiling(stale) {
    if (!(scene.camera.positionCartographic?.height > GROUND_CEILING_M))
      return false;
    readAt = NaN;
    if (stale) dropGroundHeightFollow(scene);
    return true;
  }

  function usable() {
    const { positionCartographic, positionWC } = scene.camera;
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
    // Asked on every frame; above the ceiling the follow goes on the first
    // frame the camera is marked moved, and stays gone while it is above.
    get: (stale) => !aboveCeiling(stale) && stale && !usable(),
    cleared() {
      Cesium.Cartesian3.clone(scene.camera.positionWC, readFrom);
      readAt = now();
    },
  });
}
