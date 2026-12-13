export const BIKESHARE_SELECTED_OVERLAY_SOURCE_ID = 'bikeshare-selected';

export const BIKESHARE_SELECTED_OVERLAY_SOURCE_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 0,
  moving: false,
});

// --- Activation / display thresholds ---
/** Altitude (m) at which bikeshare layer becomes eligible for display. */

const ACTIVATION_ALTITUDE_M = 50000;

/** Hysteresis enter threshold — layer activates when camera drops below this. */

export const ACTIVATION_ENTER_ALTITUDE_M = ACTIVATION_ALTITUDE_M - 2000;

/**
 * Where a covered city's marker flies to: straight down from this height,
 * well inside the activation band, with the city's stations in view.
 */
export const COVERAGE_FLY_HEIGHT_M = 20000;

/** A covered city's marker: the stations' green, larger, ringed in white. */
export const COVERAGE_PIXEL_SIZE = 11;
export const COVERAGE_OUTLINE_WIDTH = 2;

/**
 * A marker's height: above the highest covered city's ground, so terrain
 * never hides it, while the globe itself hides the markers behind it.
 */
export const COVERAGE_HEIGHT_M = 5000;

/** Hysteresis exit threshold — layer deactivates when camera rises above this. */

export const ACTIVATION_EXIT_ALTITUDE_M = ACTIVATION_ALTITUDE_M + 2000;

/** Debounce interval (ms) for camera-change proximity checks. */

export const CAMERA_DEBOUNCE_MS = 340;

/**
 * How far the view moves before the camera tells the layer (the camera's
 * `changed` threshold): fine, so it notices entering a city's range.
 */

export const CAMERA_CHANGED_THRESHOLD = 0.05;

/** Default radius (km) for determining whether a city is in camera range. */

export const CITY_RANGE_BASE_KM = 100;

// --- Automatic (Smart Layers) selection & capping ---
/** Max enter radius (km) per city in auto mode: min(city.loadRadiusKm, this). */

export const AUTO_CITY_MAX_RADIUS_KM = 60;

/** Exit slack (km) added to the active auto city so edge panning never flaps. */

export const AUTO_CITY_EXIT_SLACK_KM = 15;

/** Minimum distance advantage (km) a challenger must hold before replacing the active auto city. */

export const AUTO_CITY_SWITCH_HYSTERESIS_KM = 5;

/** Default automatic cap on drawn and retained stations (desktop). */

export const AUTO_MAX_STATIONS = 256;

/** Polling interval (ms) for refreshing station status data. */

export const STATUS_POLL_MS = 60000;

// --- Point rendering constants ---
/** Minimum rendered point size in pixels. */

export const POINT_SIZE_MIN = 4;

/** Maximum rendered point size in pixels. */

export const POINT_SIZE_MAX = 12;

/** Compact minimum point size in pixels for automatic presentation. */

export const AUTO_POINT_SIZE_MIN = 3.5;

/** Compact maximum point size in pixels for automatic presentation. */

export const AUTO_POINT_SIZE_MAX = 7.5;

/** Fallback station capacity when real data is unavailable. */

export const DEFAULT_CAPACITY = 15;

/** Vertical offset (m) above terrain for station points. */

export const POINT_HEIGHT_OFFSET_M = 2.0;

/** Hard cap on total rendered station points across all cities. */

export const MAX_TOTAL_POINTS = 8000;

// --- Availability color palette ---
// Renderer colours, `[r, g, b, a]` in 0..1: the CSS colours below at the
// alphas the points draw them with.

/** A CSS `#rrggbb` colour at `alpha`, as a renderer colour. */
const hex = (css, alpha) =>
  Object.freeze([
    parseInt(css.slice(1, 3), 16) / 255,
    parseInt(css.slice(3, 5), 16) / 255,
    parseInt(css.slice(5, 7), 16) / 255,
    alpha,
  ]);

/** Station has >60% bikes available. */

export const COLOR_GREEN = hex('#00ff88', 0.95);

/** Station has 30-60% bikes available. */

export const COLOR_YELLOW = hex('#ffaa00', 0.94);

/** Station has <30% bikes available. */

export const COLOR_RED = hex('#ff4444', 0.94);

/** No status data available for station. */

export const COLOR_NEUTRAL = hex('#91a4b4', 0.62);

/** Station is offline (not installed, not renting, or not returning). */

export const COLOR_MUTED = hex('#687581', 0.48);

/** Outline color for all station points. */

export const COLOR_OUTLINE = Object.freeze([0, 0, 0, 0.25]);

/** Stronger dark rim in automatic mode so compact dots stay legible on light and dark maps. */

export const AUTO_COLOR_OUTLINE = Object.freeze([0.04, 0.06, 0.09, 0.78]);

/** Outline width in pixels for automatic station points. */

export const AUTO_OUTLINE_WIDTH = 1.25;

// --- Selected-station highlight ---

/** The selected station's dot: cyan, outlined black, drawn over everything. */

export const SELECTED_POINT_STYLE = Object.freeze({
  pixelSize: 14,
  color: Object.freeze([0, 1, 1, 1]),
  outlineColor: Object.freeze([0, 0, 0, 1]),
  outlineWidth: 2,
  disableDepthTest: Number.POSITIVE_INFINITY,
});

// --- Station dot distance falloff ---

/** Station dots grow near the eye and shrink far from it. */

export const POINT_SCALE_BY_DISTANCE = Object.freeze({
  near: 200,
  nearValue: 1.35,
  far: 130000,
  farValue: 0.4,
});

/** Station dots fade out smoothly to zero by 50 km so they emerge seamlessly into G5/G6. */

export const POINT_FADE_BY_DISTANCE = Object.freeze({
  near: 200,
  nearValue: 1.0,
  far: 50000,
  farValue: 0.0,
});

/** Automatic station dots stay compact up close and crisp through City band (35–45 km). */

export const AUTO_POINT_SCALE_BY_DISTANCE = Object.freeze({
  near: 300,
  nearValue: 1.2,
  far: 60000,
  farValue: 0.72,
});

// Keep dots legible through City and the 48 km entry gate. The point
// shader raises normalized squared distance to 0.2, so even the first
// few kilometres of a fade would lose most of the station's opacity.
export const AUTO_POINT_FADE_BY_DISTANCE = Object.freeze({
  near: ACTIVATION_ENTER_ALTITUDE_M,
  nearValue: 0.92,
  far: 75000,
  farValue: 0.0,
});

/** Station dots draw over the ground within this many metres of the eye. */

export const POINT_DISABLE_DEPTH_TEST_M = 2500;
