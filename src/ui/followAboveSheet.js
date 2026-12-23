/**
 * @module ui/followAboveSheet
 * @description On a phone, keeps what the camera follows in the middle of the
 * map left above the open sheet: the phone shell says how much of the screen
 * the sheet covers (`onSheetCover`), and the camera port's `followLift`
 * glides there. With no sheet open the target is in the middle of the screen.
 */
import { prefersReducedMotion } from '../reducedMotion.js';
import { findCamera, findFrame } from '../render/rendererOf.js';

/** A sheet covering more of the screen than this leaves no map to use. */
const MAX_COVER = 0.75;
/** How fast the lift nears its goal, 1/s: most of the way in a third of a second. */
const GLIDE_RATE = 9;
/** The longest step of a glide, s: the first frame after a pause is no jump. */
const MAX_STEP_S = 0.05;
/** Nearer than this (under half a pixel on a phone) the glide has arrived. */
const ARRIVED = 5e-4;

/**
 * The follow lift for a sheet covering `cover` (0 to 1) of the screen's
 * height: half of it, which is the middle of what it leaves.
 * @param {number} cover
 * @returns {number}
 */
export function followLiftFor(cover) {
  return cover > 0 && cover <= MAX_COVER ? cover / 2 : 0;
}

/**
 * @param {object} viewer
 * @returns {{setCover: (cover: number) => void}}
 */
export function createFollowAboveSheet(viewer) {
  let goal = 0;
  let stopGlide = null;

  function setCover(cover) {
    const camera = findCamera(viewer);
    if (typeof camera?.followLift !== 'number') return;
    goal = followLiftFor(cover);
    const frames = findFrame(viewer);
    if (!camera.followed || !frames || prefersReducedMotion()) {
      stopGlide?.();
      stopGlide = null;
      camera.followLift = goal;
      return;
    }
    if (stopGlide) return;
    stopGlide = frames.on('preUpdate', ({ dt }) => {
      const share = 1 - Math.exp(-GLIDE_RATE * Math.min(dt, MAX_STEP_S));
      const next = camera.followLift + (goal - camera.followLift) * share;
      const arrived = Math.abs(goal - next) < ARRIVED;
      camera.followLift = arrived ? goal : next;
      frames.requestRender('follow above sheet');
      if (!arrived) return;
      stopGlide();
      stopGlide = null;
    });
    frames.requestRender('follow above sheet');
  }

  return { setCover };
}
