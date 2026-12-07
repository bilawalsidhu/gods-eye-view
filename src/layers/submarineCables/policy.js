/** The layer's id: what it claims the one map selection as (data/clickSelect.js). */
export const CABLE_LAYER_ID = 'telegeography-submarine-cables';

export const BASE_CABLE_COLOR = '#39d5ff';

export const BASE_LANDING_COLOR = '#8fffd2';

/**
 * CSS px square a click searches for a cable when none is under the pointer
 * itself: the lines are thin, so a click beside one still finds it.
 */
export const CABLE_CLICK_WINDOW_PX = 9;

export const STEM_TARGET_PX = 66;

export const CABLE_REFERENCE_LABEL_MAX_DISTANCE_M = 9000000;

/** Bounded nearest-visible cohort the layer offers the shared host. */

export const CABLE_REFERENCE_LABEL_WINNER_CAP = 160;

/** Shared world-overlay source id (matches the layer id). */

export const CABLE_OVERLAY_SOURCE_ID = 'telegeography-submarine-cables';

/** Shared ambient-label paint budget, matching the infrastructure sources. */

export const CABLE_OVERLAY_COLLISION_CAPACITY = 96;

/** Ignore sub-metre camera-derived stem-tip noise at camera settle. */

export const CABLE_STEM_TIP_EPSILON_M = 0.5;

export const CABLE_STEM_TIP_EPSILON_SQ = CABLE_STEM_TIP_EPSILON_M ** 2;

/**
 * Motion-fallback probe window. Cameras that never emit `moveEnd` (tracked
 * entities, orbits) would otherwise starve the dirty-only sweep forever, so
 * the gate samples camera motion at most this often while frames render.
 */

export const CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS = 2000;

/**
 * Camera displacement that counts as meaningful motion for that probe. Stem
 * tip height is ~8.5% of camera distance at the shipped 66 px target, so
 * 250 m of camera travel moves a tip ~21 m; below that the frozen sweep is
 * visually indistinguishable and `moveEnd` settles it exactly.
 */

export const CABLE_SWEEP_MOTION_EPSILON_M = 250;

/** Landing-point pins: CSS pixels square, anchored at the bottom tip. */

export const CABLE_PIN_SIZE_PX = 6;

/**
 * Pin sizes a GeoJSON feature may ask for (`marker-size`), the simplestyle
 * names the map pins have always honoured.
 */

export const CABLE_PIN_SIZES = Object.freeze({
  small: 24,
  medium: 48,
  large: 64,
});

/**
 * Lines are placed along rhumb lines, as GeoJSON lines always were, at
 * points no farther apart than this (metres); the renderer joins them. At
 * 50 km a leg stays within metres of its rhumb line, with a fifth of the
 * points 10 km steps made, so the map's cables build that much sooner.
 */

export const CABLE_LINE_GRANULARITY_M = 50000;

/**
 * Monotonic clock for the sweep gate's motion probe.
 * @returns {number}
 */

export function defaultSweepClock() {
  return typeof performance === 'object' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}
