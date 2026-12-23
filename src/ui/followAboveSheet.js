/**
 * @module ui/followAboveSheet
 * @description On a phone, keeps what the camera follows in the middle of the
 * map left above the open sheet: the phone shell says how much of the screen
 * the sheet covers (`onSheetCover`), and the camera port's `followLift`
 * glides there. With no sheet open the target is in the middle of the screen.
 * What counts is how much of the map the sheet covers: a host may end the map
 * at the sheet, and then its middle is already the middle of what shows.
 */
import { prefersReducedMotion } from '../reducedMotion.js';
import { canvasOf, findCamera, findFrame } from '../render/rendererOf.js';

/** A sheet covering more of the map than this leaves none to use. */
const MAX_COVER = 0.75;
/** How fast the lift nears its goal, 1/s: most of the way in a third of a second. */
const GLIDE_RATE = 9;
/** The longest step of a glide, s: the first frame after a pause is no jump. */
const MAX_STEP_S = 0.05;
/** Nearer than this (under half a pixel on a phone) the glide has arrived. */
const ARRIVED = 5e-4;

/**
 * The follow lift for a sheet covering `cover` (0 to 1) of the map's
 * height: half of it, which is the middle of what it leaves.
 * @param {number} cover
 * @returns {number}
 */
export function followLiftFor(cover) {
  return cover > 0 && cover <= MAX_COVER ? cover / 2 : 0;
}

/**
 * How much of the map's height a sheet covers that covers `cover` of the
 * window's: the same, unless the map ends higher than the window does.
 */
function mapCover(viewer, cover) {
  const map = canvasOf(viewer)?.getBoundingClientRect?.();
  const windowHeight = globalThis.innerHeight;
  if (!(map?.height > 0) || !(windowHeight > 0)) return cover;
  const covered = map.bottom - windowHeight * (1 - cover);
  // Under a pixel is the rounding of a map that ends at the sheet.
  return covered < 1 ? 0 : Math.min(1, covered / map.height);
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
    goal = followLiftFor(mapCover(viewer, cover));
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
