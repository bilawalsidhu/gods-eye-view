/** The layer's id: what it claims the one map selection as (data/clickSelect.js). */
export const CABLE_LAYER_ID = 'telegeography-submarine-cables';

/** Refined ocean cerulean fallback (keeps bright cyan free for flights/vessels). */
export const BASE_CABLE_COLOR = '#3aa0ff';

/** Soft sea-glass coastal pearl tint for flush landing micro-nodes. */
export const BASE_LANDING_COLOR = '#bff7e6';

/** Luminous cyan-aqua accent for major multi-cable landing hubs from orbit. */
export const HUB_LANDING_COLOR = '#72e8ff';

/** Minimum landed cable count (`properties.n`) promoted to a major coastal hub node. */
export const CABLE_HUB_MIN_CABLES = 4;

/**
 * CSS px square a click searches for a cable when none is under the pointer
 * itself: the lines are thin, so a click beside one still finds it.
 */
export const CABLE_CLICK_WINDOW_PX = 9;

/** Close-zoom stem height (CSS px); strictly bounded and continuously tracked during zoom. */
export const STEM_TARGET_PX = 26;

/** Selected cable or landing stem height (CSS px), shown at any distance. */
export const STEM_SELECTED_TARGET_PX = 42;

/** Maximum altitude (m) for the selected stem tip so it stays legible from orbit. */
export const STEM_SELECTED_MAX_HEIGHT_M = 450_000;

/** Distance (m) beyond which ambient stems and reference dots stay flush/hidden. */
export const CABLE_STEM_MAX_DISTANCE_M = 900_000;

/** Distance (m) at which ambient stems reach full close-zoom elevation. */
export const CABLE_STEM_FULL_DISTANCE_M = 280_000;

/** Bounded close-zoom cohort cap for materialized stems and reference tip dots. */
export const CABLE_STEM_MAX_COUNT = 24;

/** Trailing rank slots eased down to avoid popping when > 24 references sit inside close zoom. */
export const CABLE_STEM_RANK_FADE_SLOTS = 6;

/** Distance (m) within which ambient cable/landing labels are offered to the overlay host. */
export const CABLE_REFERENCE_LABEL_MAX_DISTANCE_M = 1_800_000;

/** Bounded nearest-visible cohort the layer offers the shared host. */
export const CABLE_REFERENCE_LABEL_WINNER_CAP = 40;

/** Shared world-overlay source id (matches the layer id). */
export const CABLE_OVERLAY_SOURCE_ID = 'telegeography-submarine-cables';

/** Shared ambient-label paint budget, bounded below `CABLE_REFERENCE_LABEL_WINNER_CAP` so dense coasts stay clean. */
export const CABLE_OVERLAY_COLLISION_CAPACITY = 24;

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
 * Camera displacement that counts as meaningful motion for that probe. Below
 * this threshold the frozen sweep is visually indistinguishable and `moveEnd`
 * settles it exactly.
 */
export const CABLE_SWEEP_MOTION_EPSILON_M = 250;

/**
 * `MAP_STACKS` ids that render imagery on the SHOWN Cesium globe (the ion
 * Bing stacks + OSM). Deliberately an explicit allowlist, not "anything that
 * is not photoreal": an id this module has never heard of is UNKNOWN, and
 * unknown must reach the documented BOTH fallback rather than being asserted
 * onto the terrain surface. A stack added to `MAP_STACKS` without being added
 * here therefore degrades to the safe pre-optimization behavior (visible on
 * every surface) instead of vanishing — and the per-stack unit test walks the
 * real `MAP_STACKS` so the omission is caught loudly.
 */
export const CABLE_GLOBE_STACK_IDS = Object.freeze(
  new Set(['bing-aerial', 'bing-labels', 'esri-imagery', 'osm']),
);

/** Coastal landing micro-node sprite size (CSS px square, centered). */
export const CABLE_NODE_SIZE_PX = 16;

/** Major hub landing micro-node sprite size (CSS px square, centered). */
export const CABLE_HUB_NODE_SIZE_PX = 18;

/** Alias kept for callers referencing the default landing pin size. */
export const CABLE_PIN_SIZE_PX = CABLE_NODE_SIZE_PX;

/**
 * Native GPU scale curve for standard coastal landing micro-nodes: crisp glowing
 * ring at coastal zoom tapering cleanly to a delicate speck from orbit.
 */
export const CABLE_NODE_SCALE_BY_DISTANCE = Object.freeze({
  near: 50_000,
  nearValue: 1.1,
  far: 6_000_000,
  farValue: 0.34,
});

/**
 * Native GPU translucency curve for standard coastal landing micro-nodes.
 */
export const CABLE_NODE_FADE_BY_DISTANCE = Object.freeze({
  near: 1_500_000,
  nearValue: 0.88,
  far: 6_000_000,
  farValue: 0.3,
});

/**
 * Native GPU scale curve for major multi-cable coastal hubs: stays a subtle
 * 2.5–3 px luminous cyan jewel from orbit without cluttering coastlines.
 */
export const CABLE_HUB_SCALE_BY_DISTANCE = Object.freeze({
  near: 50_000,
  nearValue: 1.15,
  far: 8_000_000,
  farValue: 0.44,
});

/**
 * Native GPU translucency curve for major multi-cable coastal hubs.
 */
export const CABLE_HUB_FADE_BY_DISTANCE = Object.freeze({
  near: 2_000_000,
  nearValue: 0.95,
  far: 8_000_000,
  farValue: 0.56,
});

/**
 * Eye-height breakpoints (m) for live distance-attenuated line set opacity
 * (applied in place via `setOptions({ alpha })` on glow-material line sets;
 * skipped automatically when a source uses only per-instance solid lines).
 */
export const CABLE_LINE_ALPHA_NEAR_HEIGHT_M = 300_000;
export const CABLE_LINE_ALPHA_MID_HEIGHT_M = 2_000_000;
export const CABLE_LINE_ALPHA_FAR_HEIGHT_M = 8_000_000;
export const CABLE_LINE_ALPHA_NEAR = 1;
export const CABLE_LINE_ALPHA_MID = 0.84;
export const CABLE_LINE_ALPHA_FAR = 0.6;
export const CABLE_LINE_ALPHA_LOG_EPSILON = 0.04;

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
 * points no farther apart than this (metres); the renderer joins them.
 */
export const CABLE_LINE_GRANULARITY_M = 9999;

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
