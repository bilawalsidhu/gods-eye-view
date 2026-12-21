export { ACTIVE_FRAME_REFRESH_MS } from './sourcePolicy.js';
import {
  CCTV_CARD_FETCH_BURST_SPACING_MS,
  CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M,
} from '../../data/cctvCards.js';
export { CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M };
import { CCTV_AMBIENT_CARD_MAX } from '../../data/cctvLod.js';
import {
  ATLAS_ORB_RECIPES,
  atlasGlowStemSvg,
} from '../../data/atlasMarkers.js';
import { hollowDotSvg, microDotSvg } from '../../data/geojsonPins.js';
import { hexColor } from '../../render/color.js';

// ---------------------------------------------------------------------------
// API endpoints
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Timing and geometry constants
// ---------------------------------------------------------------------------

export const DEFAULT_UPDATE_INTERVAL_MS = 10000;

export const MIN_AUTO_HOP_SEC = 8;

export const MAX_AUTO_HOP_SEC = 90;

export const HEALTH_SYNC_INTERVAL_MS = 7000;

export const IDLE_FRAME_REFRESH_MS = 60000;

export const PROJECTION_ACTIVE_REFRESH_MS = 10000;

export const PROJECTION_IDLE_REFRESH_MS = 60000;

export const PROJECTION_CANVAS_WIDTH = 1920;

export const PROJECTION_CANVAS_HEIGHT = 1080;

/** Matte behind fitted stills; the placeholder gradient's dark end. */
export const PROJECTION_MATTE_COLOR = '#01070c';

// Downsample grid for the unchanged-frame signature (drawProjectionFrame).
// 64x36 keeps the 16:9 aspect and reads ~9 KB per check versus the 8.3 MB a
// full-resolution compare would touch.

export const FRAME_SIGNATURE_W = 64;

export const FRAME_SIGNATURE_H = 36;

export const COVERAGE_NEIGHBOR_LIMIT = 14;

export const COVERAGE_NEIGHBOR_RADIUS_KM = 1.8;

// Staggered geometry/frame loading: ground-sampled coverage geometry is
// refined in small batches (active camera first, then nearest-to-viewer) so
// enabling the layer never raycasts every camera in a single frame.

export const GEO_LOAD_BATCH_SIZE = 4;

export const GEO_LOAD_BATCH_DELAY_MS = 120;

export const GEO_TRACKING_BATCH_SIZE = 2;

export const GEO_TRACKING_BATCH_DELAY_MS = 250;

export const GEO_PROGRESS_NOTIFY_INTERVAL_MS = 300;

export const GEO_PROGRESS_NOTIFY_BATCH_LIMIT = 10;

// View thinning groups cameras into world-anchored cells of about VIEW_CELL_PX
// at their distance. Power-of-two metre steps keep cells stable during a pan.
// A cell with several cameras draws one count. Its best-ranked camera represents
// it in the picker. Cells smaller than VIEW_MIN_CELL_M do not group, so
// every camera shows close up.

export const VIEW_CELL_PX = 40;

export const VIEW_MIN_CELL_M = 60;

// Cameras within this horizontal distance in metres share a mount.
export const VIEW_SITE_M = 1.5;

// Cameras on one mount (VIEW_SITE_M) draw side by side,
// this many pixels apart, once they show as icons.
export const VIEW_SITE_SPREAD_PX = 30;

// Drawn-terrain reads per view pass for unanswered cameras and for re-reads
// of drawn heights. Off-screen cameras can use at most half of the budget.
// Remaining reads wait for the next pass.
export const VIEW_GROUND_READS = 300;

/**
 * The camera icon's drawn size (px). Its SVG is 48 px: 1.25×
 * near scale on a 2× display draws it at 60 device px, so it is rasterised
 * past the drawn size to stay sharp there.
 */
export const CAMERA_ICON_PX = 24;

// Minimum gap between the outer rims of two separate markers.
export const COUNT_MERGE_GAP_PX = 4;

// Icons this far past the screen edge (fraction of its size) still show, so
// a pan does not reveal empty ground before the next view pass.

export const VIEW_ICON_MARGIN = 0.5;

// While the camera moves, the view pass reruns at most this often.

export const VIEW_MOTION_REFRESH_MS = 250;
// A motion tick is skipped unless the camera moved this fraction of its
// ellipsoid height, or turned this many degrees, since the last pass.

export const VIEW_MOTION_MIN_MOVE_FRACTION = 0.01;

export const VIEW_MOTION_MIN_TURN_DEG = 0.5;

// Motion passes are spaced at least this many times the last pass's cost, so
// a large catalog spends at most about a tenth of a long move on them.

export const VIEW_MOTION_COST_FACTOR = 10;

// A view camera's geometry is attempted at most this many times per surface
// regime (a cold elevation cell can leave the first attempt unresolved); the
// retry runs this long after the drain that left it unresolved.

export const VIEW_GEOMETRY_ATTEMPTS = 2;

export const VIEW_GEOMETRY_RETRY_MS = 1500;

// Throttle for placeholder repaints — the projection RAF loop must not
// re-fill a 1080p canvas on every frame while a feed image is still loading.

export const PLACEHOLDER_REPAINT_MS = 750;

/** v2 store key. Entries: { values: <7-field calibration offsets>, source: 'manual', savedAt: <epoch ms> }. */

export const CCTV_CALIBRATION_STORAGE_KEY_V2 =
  'godsEyeView.cctv.calibration.v2';

// Throttle for double-buffered canvas texture swaps (<=1Hz; each swap is a
// full 1080p texture re-upload because Cesium re-uploads only on a NEW image
// object reference).

export const PROJECTION_TEXTURE_SWAP_MS = 1000;

// The far-cap center + corners never sink below groundAlt + this clearance, so
// a fabricated pitch (-24°) cannot bury the monitor plane in the 3D tiles.
// Exported for the unit suite.

export const FRUSTUM_GROUND_CLEARANCE_M = 2;
/**
 * Most the footprint clearance may lift a monitor plane beyond what the
 * ground at its own mount requires (metres). A plane whose far edge crosses
 * a tall building would otherwise float hundreds of metres up to "clear" it;
 * past this the plane accepts the intersection instead of leaving the scene.
 */
export const PLANE_FOOTPRINT_LIFT_CAP_M = 60;
/** Client range floor the pose model and catalog agree on (metres). */
export const CALIBRATION_RANGE_FLOOR_M = 120;
/** The floor saved v2 calibrations were authored against before 2026-09-13. */
export const LEGACY_CALIBRATION_RANGE_FLOOR_M = 220;

/** Public result codes for explicit CCTV camera flights. */

export const CCTV_FOCUS_RESULT = Object.freeze({
  FOCUSED: 'focused',
  NO_ACTIVE_CAMERA: 'no-active-camera',
  TRACKING_HOLDS_VIEW: 'tracking-holds-view',
  COCKPIT_ACTIVE: 'cockpit-active',
});

// Activation obstruction probe: clamp the plane's effective range to just short
// of the first pickFromRay hit along the frustum axis, with a floor so a
// point-blank obstruction never collapses the frustum to zero. The floor is
// small enough that a pitched-down camera whose axis meets the street ~25 m out
// still clamps SHORT of the hit (a larger floor would push the plane back
// through the obstruction).

export const PROBE_CLEARANCE_M = 4;

export const PROBE_MIN_RANGE_M = 12;

// Bounded wait for the enable-time ground-prior batch: warm proxy disk cache
// resolves in milliseconds; a cold/slow upstream must never hang layer init,
// so past this budget init proceeds on catalog fallbacks and the batch applies
// post-hoc (applyLateGroundPriors) when it lands.

export const GROUND_PRIOR_INIT_WAIT_MS = 8000;

/** Default calibration offsets — all zeroed, range scale 1x. */

export const DEFAULT_CAMERA_CALIBRATION = Object.freeze({
  offsetNorthM: 0,
  offsetEastM: 0,
  headingDeg: 0,
  pitchDeg: 0,
  fovDeg: 0,
  rangeScale: 1,
  heightM: 0,
});

/**
 * Base64-encoded SVG camera icon for the camera icons. Icons rasterise an
 * SVG at its own size, so it is 48 px: drawn at 24 px, 1.25× near scale on a
 * 2× display draws it at 60 device px, and it stays sharp there. Active and
 * live cameras use cyan art with a billboard tint. Idle cameras use white
 * and gray art so the billboard green shows true. The overlay draws the
 * green variant directly.
 */

function cameraIcon(tint = null) {
  function tone(original, gray) {
    if (!tint) return original;
    const shade = parseInt(gray.slice(1, 3), 16) / 255;
    return (
      '#' +
      tint
        .slice(1)
        .match(/../g)
        .map((channel) =>
          Math.round(parseInt(channel, 16) * shade)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
    );
  }
  const stroke = tone('#75e7ff', '#ffffff');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 36 36">
    <defs>
      <linearGradient id="lens" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${tone('#c9f6ff', '#ffffff')}"/>
        <stop offset="45%" stop-color="${tone('#6fd9ff', '#dddddd')}"/>
        <stop offset="100%" stop-color="${tone('#1a5f78', '#666666')}"/>
      </linearGradient>
    </defs>
    <g transform="translate(4 6)">
      <rect x="0" y="8" width="20" height="9" rx="2.5" fill="${tone('#0e1720', '#181818')}" stroke="${stroke}" stroke-width="1.2"/>
      <rect x="17" y="10" width="10" height="5" rx="1.5" fill="${tone('#132433', '#222222')}" stroke="${stroke}" stroke-width="1"/>
      <circle cx="24" cy="12.5" r="3.1" fill="url(#lens)" stroke="${tone('#dbfbff', '#ffffff')}" stroke-width="0.8"/>
      <rect x="6.4" y="17" width="4.2" height="8.5" rx="1.2" fill="${tone('#10212d', '#202020')}" stroke="${stroke}" stroke-width="1"/>
      <rect x="4.2" y="24" width="8.6" height="2.5" rx="1.1" fill="${tone('#0b151d', '#151515')}" stroke="${tone('#4ecde7', '#cccccc')}" stroke-width="0.8"/>
    </g>
  </svg>`;
  return 'data:image/svg+xml;base64,' + btoa(svg);
}

export const CAMERA_ICON = cameraIcon();
export const IDLE_CAMERA_ICON = cameraIcon('#ffffff');

/**
 * Neutral white micro-dot sprites tinted per row in IconSetPrimitive.
 * On Cesium's `czm_nearFarScalar` (`pow(t, 0.2)`) over `CAMERA_SCALE_BY_DISTANCE`
 * (near 350 m @ 1.25x -> far 4,000 km @ 0.42x), quad size crosses 26.7 px at
 * ~44.7 km. With `radius: 7.5` in the 48 px viewBox, the visible dot renders at
 * ~8.3 px at 45 km, ~6.5 px at 600 km regional, and ~4.5 px (+ dark halo) at
 * 2,200 km orbit before GPU `imageLod` swaps cleanly to `IDLE_CAMERA_ICON`.
 */
export const CCTV_SOLID_DOT_ICON = microDotSvg({
  fill: '#ffffff',
  radius: 7.5,
});
export const CCTV_HOLLOW_DOT_ICON = hollowDotSvg({
  stroke: '#ffffff',
  strokeOpacity: 1,
  radius: 7.5,
});

/** CSS pixel threshold where GPU `imageLod` switches micro-dot -> camera icon (~44.7 km). */
export const CAMERA_LOD_SWITCH_PX = 26.7;

/**
 * Seed camera definitions used when no live sources are available.
 * Each seed references a city from CITY_POIS and a POI index within that city,
 * plus offsets to place the camera near the POI.
 */

export const CAMERA_SEEDS = [
  {
    id: 'nyc-midtown-w',
    cityId: 'nyc',
    poiIndex: 1,
    label: 'Midtown West @ 34th', // i18n-ignore: camera name
    offsetNorthM: 120,
    offsetEastM: -70,
    headingDeg: 206,
    fovDeg: 74,
    rangeM: 880,
    elevationM: 26,
  },
  {
    id: 'nyc-wtc-n',
    cityId: 'nyc',
    poiIndex: 2,
    label: 'WTC North Plaza', // i18n-ignore: camera name
    offsetNorthM: 95,
    offsetEastM: 34,
    headingDeg: 164,
    fovDeg: 68,
    rangeM: 760,
    elevationM: 32,
  },
  {
    id: 'nyc-times-square-ne',
    cityId: 'nyc',
    poiIndex: 1,
    label: 'Times Sq Northeast', // i18n-ignore: camera name
    offsetNorthM: 230,
    offsetEastM: 120,
    headingDeg: 218,
    fovDeg: 66,
    rangeM: 640,
    elevationM: 24,
  },

  {
    id: 'sf-market-5th',
    cityId: 'sf',
    poiIndex: 2,
    label: 'Market & 5th', // i18n-ignore: camera name
    offsetNorthM: -160,
    offsetEastM: 80,
    headingDeg: 320,
    fovDeg: 70,
    rangeM: 780,
    elevationM: 20,
  },
  {
    id: 'sf-financial-district',
    cityId: 'sf',
    poiIndex: 1,
    label: 'SF Financial Core', // i18n-ignore: camera name
    offsetNorthM: 110,
    offsetEastM: 52,
    headingDeg: 205,
    fovDeg: 72,
    rangeM: 760,
    elevationM: 24,
  },

  {
    id: 'tokyo-shibuya-scramble',
    cityId: 'tokyo',
    poiIndex: 4,
    label: 'Shibuya Crossing', // i18n-ignore: camera name
    offsetNorthM: 180,
    offsetEastM: 46,
    headingDeg: 18,
    fovDeg: 82,
    rangeM: 640,
    elevationM: 30,
  },
  {
    id: 'tokyo-ginza-core',
    cityId: 'tokyo',
    poiIndex: 0,
    label: 'Ginza Core', // i18n-ignore: camera name
    offsetNorthM: -180,
    offsetEastM: 150,
    headingDeg: 245,
    fovDeg: 70,
    rangeM: 690,
    elevationM: 28,
  },
  {
    id: 'tokyo-asakusa-n',
    cityId: 'tokyo',
    poiIndex: 3,
    label: 'Asakusa North Gate', // i18n-ignore: camera name
    offsetNorthM: 110,
    offsetEastM: -65,
    headingDeg: 192,
    fovDeg: 68,
    rangeM: 620,
    elevationM: 24,
  },

  {
    id: 'london-city-a1',
    cityId: 'london',
    poiIndex: 4,
    label: 'City Cluster A1', // i18n-ignore: camera name
    offsetNorthM: 80,
    offsetEastM: 65,
    headingDeg: 220,
    fovDeg: 71,
    rangeM: 720,
    elevationM: 27,
  },
  {
    id: 'london-soho-core',
    cityId: 'london',
    poiIndex: 2,
    label: 'Soho Core', // i18n-ignore: camera name
    offsetNorthM: 210,
    offsetEastM: 120,
    headingDeg: 206,
    fovDeg: 70,
    rangeM: 700,
    elevationM: 22,
  },

  {
    id: 'paris-rivoli',
    cityId: 'paris',
    poiIndex: 4,
    label: 'Rue de Rivoli', // i18n-ignore: camera name
    offsetNorthM: 55,
    offsetEastM: 85,
    headingDeg: 248,
    fovDeg: 66,
    rangeM: 640,
    elevationM: 22,
  },
  {
    id: 'paris-champs-n',
    cityId: 'paris',
    poiIndex: 1,
    label: 'Champs-Élysées North', // i18n-ignore: camera name
    offsetNorthM: 130,
    offsetEastM: -38,
    headingDeg: 175,
    fovDeg: 68,
    rangeM: 700,
    elevationM: 26,
  },

  {
    id: 'dc-mall-center',
    cityId: 'dc',
    poiIndex: 1,
    label: 'National Mall Center', // i18n-ignore: camera name
    offsetNorthM: 120,
    offsetEastM: 20,
    headingDeg: 258,
    fovDeg: 78,
    rangeM: 940,
    elevationM: 24,
  },
  {
    id: 'dc-pentagon-s',
    cityId: 'dc',
    poiIndex: 3,
    label: 'Pentagon South', // i18n-ignore: camera name
    offsetNorthM: -100,
    offsetEastM: 92,
    headingDeg: 14,
    fovDeg: 66,
    rangeM: 620,
    elevationM: 21,
  },

  {
    id: 'dubai-difc-loop',
    cityId: 'dubai',
    poiIndex: 4,
    label: 'DIFC Loop', // i18n-ignore: camera name
    offsetNorthM: 92,
    offsetEastM: -45,
    headingDeg: 196,
    fovDeg: 70,
    rangeM: 720,
    elevationM: 26,
  },
  {
    id: 'dubai-downtown-east',
    cityId: 'dubai',
    poiIndex: 0,
    label: 'Downtown East', // i18n-ignore: camera name
    offsetNorthM: -130,
    offsetEastM: 190,
    headingDeg: 322,
    fovDeg: 72,
    rangeM: 760,
    elevationM: 28,
  },

  {
    id: 'austin-congress-s',
    cityId: 'austin',
    poiIndex: 0,
    label: 'Congress Southbound', // i18n-ignore: camera name
    offsetNorthM: -165,
    offsetEastM: 40,
    headingDeg: 12,
    fovDeg: 74,
    rangeM: 760,
    elevationM: 24,
  },
  {
    id: 'austin-downtown-west',
    cityId: 'austin',
    poiIndex: 1,
    label: 'Downtown West', // i18n-ignore: camera name
    offsetNorthM: -120,
    offsetEastM: -160,
    headingDeg: 120,
    fovDeg: 69,
    rangeM: 700,
    elevationM: 20,
  },
];

// ---------------------------------------------------------------------------
// Visual style constants: renderer colours, [r, g, b, a] in 0..1
// ---------------------------------------------------------------------------

/**
 * Shared accent tokens for the glow-dot presentation (`markerMode: 'glow'`):
 * the glow dots, atlas stems and street badges, the feed filter chips and
 * the glow summary cards all read them. Live video is a cool luminous cyan,
 * snapshot stills a soft coral-amber and unverified feeds slate.
 */
export const CAMERA_GREEN = '#5dff8f';
export const CCTV_VIDEO_HEX = '#5cc8ff';
export const CCTV_STILL_HEX = '#ffa07a';
export const CCTV_UNKNOWN_HEX = '#94a3b8';
export const CCTV_COUNT_RING_HEX = 'rgba(169, 212, 238, 0.52)';
export const CCTV_COUNT_TEXT_HEX = 'rgba(205, 232, 244, 0.88)';
export const COUNT_CAMERA_ICON = cameraIcon(CAMERA_GREEN);
/** The classic marker mode's sky-ice still tone, kept apart from the glow tokens. */
const CLASSIC_STILL_HEX = '#7dd3fc';
export const COMPACT_COUNT_CAMERA_ICON = cameraIcon(CLASSIC_STILL_HEX);

/**
 * Baked WebGL luminous glow sprites for zero-numeral CCTV rendering, built
 * from the unified `atlasGlowStemSvg` generator and `ATLAS_ORB_RECIPES`:
 * - Video (Continental/Regional): #5cc8ff core (r=6.0, 0.95) + lush halo + white pip
 * - Still (Continental/Regional): #5cc8ff core (r=6.0, 0.62) + lush halo, no pip
 * - Unknown: #5cc8ff translucent filled core (0.56) + soft inner highlight + lush halo
 * - Orbital (Band 0 >= 7,000 km): compact luminous orb (r=4.5, halo r=13.5, no pip)
 */
const CONTINENTAL_ORB = ATLAS_ORB_RECIPES.continental;
const ORBITAL_ORB = ATLAS_ORB_RECIPES.orbital;

export const CCTV_VIDEO_GLOW_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: CONTINENTAL_ORB.coreRadius,
  coreOpacity: CONTINENTAL_ORB.coreOpacity,
  rim: CONTINENTAL_ORB.rim,
  rimWidth: CONTINENTAL_ORB.rimWidth,
  rimOpacity: CONTINENTAL_ORB.rimOpacity,
  haloRadius: CONTINENTAL_ORB.haloRadius,
  haloOpacity: CONTINENTAL_ORB.haloOpacity,
  haloMidOpacity: CONTINENTAL_ORB.haloMidOpacity,
  pip: true,
}).image;
export const CCTV_STILL_GLOW_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: CONTINENTAL_ORB.coreRadius,
  coreOpacity: 0.62,
  rim: CONTINENTAL_ORB.rim,
  rimWidth: CONTINENTAL_ORB.rimWidth,
  rimOpacity: CONTINENTAL_ORB.rimOpacity,
  haloRadius: CONTINENTAL_ORB.haloRadius,
  haloOpacity: CONTINENTAL_ORB.haloOpacity,
  haloMidOpacity: CONTINENTAL_ORB.haloMidOpacity,
  pip: false,
}).image;
export const CCTV_UNKNOWN_RING_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: CONTINENTAL_ORB.coreRadius,
  coreOpacity: CONTINENTAL_ORB.coreOpacity,
  rim: CONTINENTAL_ORB.rim,
  rimWidth: CONTINENTAL_ORB.rimWidth,
  rimOpacity: CONTINENTAL_ORB.rimOpacity,
  haloRadius: CONTINENTAL_ORB.haloRadius,
  haloOpacity: CONTINENTAL_ORB.haloOpacity,
  haloMidOpacity: CONTINENTAL_ORB.haloMidOpacity,
  pip: false,
  hollow: true,
}).image;
export const CCTV_VIDEO_CRISP_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: ORBITAL_ORB.coreRadius,
  coreOpacity: ORBITAL_ORB.coreOpacity,
  rim: ORBITAL_ORB.rim,
  rimWidth: ORBITAL_ORB.rimWidth,
  rimOpacity: ORBITAL_ORB.rimOpacity,
  haloRadius: ORBITAL_ORB.haloRadius,
  haloOpacity: ORBITAL_ORB.haloOpacity,
  haloMidOpacity: ORBITAL_ORB.haloMidOpacity,
  pip: false,
}).image;
export const CCTV_STILL_CRISP_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: ORBITAL_ORB.coreRadius,
  coreOpacity: 0.62,
  rim: ORBITAL_ORB.rim,
  rimWidth: ORBITAL_ORB.rimWidth,
  rimOpacity: ORBITAL_ORB.rimOpacity,
  haloRadius: ORBITAL_ORB.haloRadius,
  haloOpacity: ORBITAL_ORB.haloOpacity,
  haloMidOpacity: ORBITAL_ORB.haloMidOpacity,
  pip: false,
}).image;
export const CCTV_UNKNOWN_CRISP_ICON = atlasGlowStemSvg({
  color: CCTV_VIDEO_HEX,
  stemUnits: 0,
  coreRadius: ORBITAL_ORB.coreRadius,
  coreOpacity: ORBITAL_ORB.coreOpacity,
  rim: ORBITAL_ORB.rim,
  rimWidth: ORBITAL_ORB.rimWidth,
  rimOpacity: ORBITAL_ORB.rimOpacity,
  haloRadius: ORBITAL_ORB.haloRadius,
  haloOpacity: ORBITAL_ORB.haloOpacity,
  haloMidOpacity: ORBITAL_ORB.haloMidOpacity,
  pip: false,
  hollow: true,
}).image;

/** Deterministic altitude thinning bands for WebGL CCTV glow dots. */
export const GLOW_BAND_MACRO_M = 7_000_000;
export const GLOW_BAND_REGIONAL_M = 300_000;
export const GLOW_BAND_CITY_M = 25_000;
export const GLOW_BAND_MACRO_CELL_PX = 16;
export const GLOW_BAND_REGIONAL_CELL_PX = 12;
export const GLOW_BAND_CITY_MIN_SEP_PX = 9;
export const GLOW_BAND_CITY_MAX_MARKS = 320;

/**
 * Resolve CCTV glow-dot altitude band (0 = orbital >= 7,000 km, 1 = continental
 * 300-7,000 km, 2 = regional 25-300 km, 3 = metro/street < 25 km) with +/-10%
 * hysteresis around each threshold so zooming near a boundary never flickers.
 * @param {number} eyeHeightM
 * @param {number} [previousBand=-1]
 * @returns {0|1|2|3}
 */
export function resolveGlowAltitudeBand(eyeHeightM, previousBand = -1) {
  if (!Number.isFinite(eyeHeightM)) return 1;
  const h = Math.max(0, eyeHeightM);
  if (previousBand === 0) {
    if (h >= GLOW_BAND_MACRO_M * 0.9) return 0;
  } else if (previousBand === 1) {
    if (h > GLOW_BAND_MACRO_M * 1.1) return 0;
    if (h >= GLOW_BAND_REGIONAL_M * 0.9) return 1;
  } else if (previousBand === 2) {
    if (h > GLOW_BAND_MACRO_M) return 0;
    if (h > GLOW_BAND_REGIONAL_M * 1.1) return 1;
    if (h >= GLOW_BAND_CITY_M * 0.9) return 2;
  } else if (previousBand === 3) {
    if (h > GLOW_BAND_MACRO_M) return 0;
    if (h > GLOW_BAND_REGIONAL_M) return 1;
    if (h > GLOW_BAND_CITY_M * 1.1) return 2;
    return 3;
  }
  if (h >= GLOW_BAND_MACRO_M) return 0;
  if (h > GLOW_BAND_REGIONAL_M) return 1;
  if (h > GLOW_BAND_CITY_M) return 2;
  return 3;
}

export const IDLE_CAMERA_COLOR = hexColor(CLASSIC_STILL_HEX, 0.92);

export const ACTIVE_CAMERA_COLOR = hexColor('#ffd97a', 0.95);

export const LIVE_CAMERA_COLOR = hexColor(CAMERA_GREEN, 0.92);

export const UNKNOWN_CAMERA_COLOR = hexColor(CCTV_UNKNOWN_HEX, 0.85);

export const IDLE_COVERAGE_COLOR = hexColor('#2fe0ff', 0.24);

export const IDLE_COVERAGE_CENTER_MUTED = hexColor('#2fe0ff', 0.2);

export const IDLE_COVERAGE_EDGE_MUTED = hexColor('#2fe0ff', 0.18);

export const ACTIVE_COVERAGE_EDGE = hexColor('#8dff87', 0.58);

export const ACTIVE_COVERAGE_CENTER = hexColor('#d7ff8d', 0.82);

// Dimmer depth-fail materials let the active frustum wireframe read
// through buildings while in monitor fallback mode.

export const ACTIVE_COVERAGE_EDGE_DEPTHFAIL = hexColor('#8dff87', 0.18);

export const ACTIVE_COVERAGE_CENTER_DEPTHFAIL = hexColor('#d7ff8d', 0.26);

export const PLANE_OUTLINE_COLOR = hexColor('#6be8ff', 0.55);

/**
 * Card budget while the staggered geometry drain is running — the raised
 * 20/28/40 tiers resume when loading completes (see refreshAmbientCards).
 */

export const CCTV_AMBIENT_CARD_DRAIN_CAP = 16;

// Global static-frame pacing: the pacer ticks at the burst spacing (250 ms) but
// cardFetchPolicy gates launches — cold fill (selected cards still missing
// their FIRST frame) allows up to 4 in-flight fetches at 250 ms spacing; steady
// state keeps a gate of at most one request per second with an in-flight fetch
// blocking the tick, so slow responses only lower the rate.

export const CARD_FETCH_TICK_MS = CCTV_CARD_FETCH_BURST_SPACING_MS;

// In-view margin so cards whose anchors sit just beyond an edge don't churn
// while the operator makes minor camera adjustments.

export const CARD_VIEW_MARGIN = 0.06;

/** Card leader gap: clears the 24px icon (12px half + breathing room). */

export const CARD_GAP_PX = 16;

export const CCTV_OVERLAY_SOURCE_OPTIONS = Object.freeze({
  cohortLimit: CCTV_AMBIENT_CARD_MAX,
  collisionCapacity: CCTV_AMBIENT_CARD_MAX,
  moving: true,
  solveIntervalMs: 125,
});

export const CCTV_PROJECTION_OVERLAY_SOURCE_ID = 'cctv-projection';

export const CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 0,
  moving: false,
});

// Hover-summoned card: pointing at a cardless camera icon shows its card
// immediately as a PINNED entry (budget-exempt, top draw-pass declutter
// priority).
/** Min spacing between hover scene.pick calls (event-driven, user gesture). */

export const HOVER_PICK_THROTTLE_MS = 120;

/** How long the hover card lingers after the pointer leaves the icon. */

export const HOVER_RELEASE_MS = 1_000;

/**
 * Source kinds published by a department of transportation or road authority.
 * Anything else (municipal webcams, river cameras, seeds, operator-configured
 * sources) keeps the default marker. `src/data/cctvMarkerColor.test.mjs`
 * holds every kind the server packs emit to one list or the other.
 */
export const ROAD_AGENCY_SOURCE_KINDS = Object.freeze(
  new Set([
    'a22-opendatahub',
    'alaska-511',
    'austin-open-data',
    'calgary-open-data',
    'caltrans-open-data',
    'catalonia-open-data',
    'colorado-cotrip',
    'deldot-open-data',
    'drivebc-open-data',
    'eismoinfo-public',
    'es-dgt-datex2',
    'fintraffic-open-data',
    'fl511-open-data',
    'hk-td-open-data',
    'houston-transtar',
    'iceland-vegagerdin',
    'illinois-gateway',
    'kingcounty-open-data',
    'luxembourg-cita',
    'nsw-livetraffic',
    'nyc-dot-tmc',
    'ontario-511-open-data',
    'ottawa-traffic',
    'quebec-511-browser',
    'singapore-traffic-images',
    'taiwan-highway-motc',
    'tallinn-ristmikud',
    'tarktee-datex',
    'tfl-open-data',
    'toronto-rescu-open-data',
    'tripcheck-odot',
    'tw-freeway-motc',
    'txdot-its',
    'vegvesen-datex',
    'wsdot-open-data',
  ]),
);

/** Whether a camera comes from a road-agency traffic feed. */
export function isRoadAgencyCamera(camera) {
  return ROAD_AGENCY_SOURCE_KINDS.has(
    String(camera?.sourceKind ?? '').toLowerCase(),
  );
}

/**
 * Traffic-cone orange for an idle road-agency camera: the sprites are white
 * art tinted per row, so the tint alone carries the hue.
 */
export const ROAD_AGENCY_CAMERA_COLOR = hexColor('#ff8a33', 0.92);
