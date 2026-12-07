/**
 * Community-mapped OpenStreetMap ALPR locations, via hourly US/Canada detail
 * tiles. OSM data remains ODbL, separate from the application code. These are
 * mapped locations, not footage, plate records or evidence of current activity.
 */

/** How long a Context pick waits for the flight and its marker's tile read. */
export const CONTEXT_PICK_WAIT_MS = 15_000;
export const LAYER_ID = 'alpr-cameras';

export const OVERPASS_URL = '/api/overpass';

export const REQUEST_DEBOUNCE_MS = 300;

/** Keep camera acquisition city-scale, never globe-wide. */
export const MAX_VIEWPORT_DEGREES = 3;

/** Pick ids of the city coverage dots shown while zoomed out. */
export const ALPR_CITY_PREFIX = 'alpr:city:';
/**
 * A city dot flies straight down to this height (m): the view box spans four
 * times it (about 1° of latitude), inside MAX_VIEWPORT_DEGREES up to 60°N and
 * a few z9 tiles wide, so the cameras load there.
 */
export const ALPR_CITY_FLY_HEIGHT_M = 25_000;

/** Camera record cap; reaching it reports limited coverage. */
export const QUERY_LIMIT = 1500;

/**
 * The extract carries full camera attributes from z9 (z0-8 are geometry-only
 * heat tiles). Each view uses the finest zoom from z12 down to z9 that fits
 * DETAIL_MAX_TILES, so a whole city loads from a few z9/z10 tiles and a
 * neighbourhood from z12 (about 2 m position precision).
 */
export const DETAIL_MIN_ZOOM = 9;
export const DETAIL_MAX_ZOOM = 12;
export const DETAIL_MAX_TILES = 16;

/** Decoded records kept per accepted tile coverage (memory bound, not a render cap). */
export const SOURCE_RECORD_LIMIT = 6000;

/** Best-precision coordinates remembered per camera across zoom changes. */
export const PRECISION_CACHE_LIMIT = 20000;

/** Render cap. Kept at or above QUERY_LIMIT on purpose: if it ever sat below
 * it, cameras between the two would be silently dropped while `saturated`
 * stayed false and `count` still reported them — a lie about coverage. */
export const MAX_RENDERED = 1500;

/** Meters — illustrative facing wedge depth, when a camera reports a bearing. */
export const DIRECTION_CONE_M = 90;
export const DIRECTION_CONE_HALF_ANGLE_DEG = 20;

/** Query boxes are snapped outward to this grid so nearby camera moves reuse
 * one accepted viewport snapshot rather than rebuilding records on every pan. */
export const QUERY_SNAP_DEGREES = 0.05;

/** A view still fully inside the last snapped query box reuses those records
 * for this long before selecting tiles again. */
export const QUERY_REUSE_MS = 10 * 60 * 1000;

/** Vendor-neutral camera badge palette, with coral selection. */
export const ALPR_COLOR = '#52d4ff';
export const ALPR_SELECTED_COLOR = '#ff6474';
export const MARKER_ICON_SIZE = 38;
/** Badge scale by camera distance (near m, scale, far m, scale), shared by
 * native badges and overlay glyphs so both shrink alike in city-wide views. */
export const MARKER_SCALE_BY_DISTANCE = Object.freeze([
  500, 1.15, 40_000, 0.45,
]);
/** Native badge opacity attenuation by camera distance (near m, alpha, far m, alpha). */
export const MARKER_FADE_BY_DISTANCE = Object.freeze([2_500, 1.0, 40_000, 0.6]);
/** Drawn CSS size (px) above which GPU icons switch from micro-dot to full ALPR badge. */
export const MARKER_LOD_SWITCH_PX = 30;
/** Minimum pick target size (CSS px) so distant micro-dots stay effortless to select. */
export const MARKER_PICK_PROXY_SIZE = 22;
export const SELECTED_MARKER_ICON_SIZE = 60;
export const MAX_CANVAS_FRUSTUMS = 64;

/**
 * Maximum eye-to-marker 3D distance (m) for close-in directional wedges and
 * bounded Cesium depth-pass refinement. Beyond this range markers sit on
 * cached groundFloor (Mapterhorn / Re:Earth Terrain) with zero depth passes.
 */
export const DEPTH_SAMPLE_MAX_DISTANCE_M = 2_500;
/** Eye-to-marker distance (m) where bearing wedges begin fading out. */
export const OVERLAY_WEDGE_FADE_START_M = 1_400;
/** Eye-to-marker distance (m) beyond which bearing wedges and overlay badges hand back to native GPU icons. */
export const OVERLAY_WEDGE_MAX_DISTANCE_M = DEPTH_SAMPLE_MAX_DISTANCE_M;

/** Metres a marker sits above its floor cell or the sampled surface. */
export const MARKER_FLOOR_LIFT_M = 1.5;

/** Checked depth-sample answers kept by camera id, so a refresh or re-enable
 * does not sample those cameras again. */
export const REMEMBERED_SURFACE_ANSWERS = 2048;

/** Accepted rendered-surface window around a floor cell (a cut or an embankment
 * sits within it; a rooftop or an unstreamed tile usually does not). */
export const SURFACE_BELOW_FLOOR_M = 30;
export const SURFACE_ABOVE_FLOOR_M = 40;
