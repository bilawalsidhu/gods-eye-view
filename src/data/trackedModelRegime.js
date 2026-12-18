

export const FLEET_MODEL_ALT_CEIL_M = 800_000;

export const TRACKED_MODEL_ENTER_ALT_M = 150_000;

export const TRACKED_MODEL_EXIT_RATIO = 1.15;

export const TRACKED_MODEL_EXIT_ALT_M =
  TRACKED_MODEL_ENTER_ALT_M * TRACKED_MODEL_EXIT_RATIO;

/**
 * Whether the tracked contact's 3D model owns the visual at this camera altitude.
 *
 * Hysteretic: the caller feeds back the previous answer, and that selects which
 * threshold applies. Inside the band [enter, exit) the answer is simply "whatever
 * it already was", so a camera loitering on the boundary never toggles.
 *
 * A non-finite height (no viewer yet, camera not positioned) reads as "infinitely
 * far out" → inactive, matching the `?? Infinity` the layers used before.
 *
 * @param {number} cameraHeightM - Camera altitude above the ellipsoid, in metres.
 * @param {boolean} [wasActive=false] - The regime's answer on the previous evaluation.
 * @returns {boolean} True when the tracked 3D model should own the visual.
 */
export function trackedModelZoomActive(cameraHeightM, wasActive = false) {
  if (!Number.isFinite(cameraHeightM)) return false;
  return cameraHeightM < (wasActive ? TRACKED_MODEL_EXIT_ALT_M : TRACKED_MODEL_ENTER_ALT_M);
}
