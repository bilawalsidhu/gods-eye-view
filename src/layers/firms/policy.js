import { FIRMS_AMBIENT_COHORT_LIMIT } from '../../data/firmsLabels.js';
import { FRP_RAMP } from '../../data/firmsIntensity.js';
import { cssColor } from '../../render/color.js';

/** Client poll interval; the proxy's 30 min TTL is what guards upstream quota. */

export const REFRESH_INTERVAL_MS = 600_000;

/**
 * Orbital quiet altitude hysteresis (±5% around 3,000 km) for suppressing
 * ambient fire brackets, text labels, and cards while keeping volumetric glow
 * dots and any selected fire detail card visible.
 */
export const FIRMS_ORBITAL_QUIET_ENTER_M = 3_150_000;
export const FIRMS_ORBITAL_QUIET_EXIT_M = 2_850_000;

/**
 * Resolve whether ambient FIRMS labels/brackets should stay quiet at `heightM`
 * with ±5% hysteresis around 3,000 km to avoid boundary chatter.
 * @param {number} heightM
 * @param {boolean} [wasQuiet=false]
 * @returns {boolean}
 */
export function isFirmsOrbitalQuiet(heightM, wasQuiet = false) {
  if (!Number.isFinite(heightM)) return false;
  return wasQuiet
    ? heightM > FIRMS_ORBITAL_QUIET_EXIT_M
    : heightM > FIRMS_ORBITAL_QUIET_ENTER_M;
}

/**
 * How high above the ellipsoid (m) a fire is judged when detection collects
 * the fires on this side of the horizon: raised this far, a fire some
 * 1,100 km past the horizon is still collected. Detection tests each
 * collected fire at its own height on every paint, but collects again only
 * every 65 ms or more, so a fire the moving camera brings over the horizon
 * meanwhile must be collected already. The horizon moves less than that in
 * any one move of the camera that does not itself force a collection
 * (`cameraTeleported`): at most some 800 km, climbing 250 km from 167 km.
 */
export const FIRE_DETECTION_HORIZON_LIFT_M = 100_000;

/**
 * LOD bands keyed by camera height. `heat` bands (above ~4,500 km) drape a
 * Snap Map–style heatmap over the globe (firmsHeatRaster.js); their
 * `gridDegrees` aggregation only feeds the "N FIRES" cards. `detections`
 * bands render individual fire detections as glow-sprite icons.
 * Labels in every band go through the shared screen-space greedy declutter
 * (hard cap MAX_AMBIENT_LABELS) — there are no per-band label knobs.
 */

export const LOD_LEVELS = [
  {
    id: 'global',
    minHeight: 9000000,
    mode: 'heat',
    gridDegrees: 2.0,
    maxCells: 1800,
    labelDistance: 12000000,
  },
  {
    id: 'regional',
    minHeight: 4500000,
    mode: 'heat',
    gridDegrees: 1.0,
    maxCells: 3600,
    labelDistance: 8500000,
  },
  {
    // Up to 40,000 markers: over Africa, the densest region, the padded view
    // holds ~40,000 detections where the markers are whole, and a tighter cap
    // left the heatmap's weak spots dissolving into nothing. A rebuild of that
    // many costs ~60 ms, only there.
    id: 'local',
    minHeight: 750000,
    mode: 'detections',
    maxDetections: 40000,
    labelDistance: 4500000,
  },
  {
    id: 'close',
    minHeight: 0,
    mode: 'detections',
    maxDetections: 3000,
    labelDistance: 1800000,
  },
];

/**
 * Global heat raster for the `heat` bands: ≈0.18° (≈20 km) per pixel and a
 * one-pixel Gaussian σ, 4× leaner in RAM than 4096×2048 while keeping fire
 * spots crisp near the hand-off without smearing neighbours across regions.
 * Built once per data refresh or filter change, never per camera move.
 */

export const HEAT_RASTER = Object.freeze({
  width: 2048,
  height: 1024,
  sigmaPx: 1,
});

/**
 * Camera heights, in metres, over which the heatmap and the markers
 * cross-fade: markers alone below `from` (2,500 km), heatmap alone above `to`
 * (5,000 km). Wider than the ±10 % band hysteresis around the 4,500 km edge,
 * so whichever band is active inside it, both layers are already built.
 */

export const HANDOFF_FADE = Object.freeze({ from: 2_500_000, to: 5_000_000 });

/**
 * Trailing delay before a stale heatmap is rebuilt while one is already on
 * screen: a slider drag fires many filter changes, and each would rebuild
 * the raster. The first paint is immediate.
 */

export const HEAT_REBUILD_MS = 150;

export const LOD_CHECK_MS = 650;

/** +/-10% hysteresis on LOD band edges so slow zooms don't thrash rebuilds. */

export const LOD_HYSTERESIS = 0.1;

/** Padding fraction applied to the camera view rectangle before clipping. */

export const VIEW_PADDING = 0.3;

/** Number of top-FRP detections registered in the shared context store. */

export const CONTEXT_TOP_N = 50;

/** Hard cap on ambient (non-selected) labels, regardless of zoom/density. */

export const MAX_AMBIENT_LABELS = FIRMS_AMBIENT_COHORT_LIMIT;

/** Min screen-space separation between accepted labels, in CSS pixels. */

export const LABEL_MIN_SEP_PX = 150;

/** Candidates projecting outside the canvas by more than this are skipped. */

export const LABEL_VIEW_MARGIN_PX = 16;

/**
 * Glow sprites are rasterised once per colour at the largest core size
 * (frpPixelSize tops out at 28 px, a 56 px sprite) and drawn smaller per fire:
 * the gradient stops are relative, so the glow keeps its shape at any size.
 */

export const GLOW_SPRITE_PX = 56;

/**
 * Color stops for detection glow sprites and card accents: the
 * six-stop ember → white-hot FRP ramp (firmsIntensity.js), weakest first, as
 * renderer colours `[r, g, b, a]`. Stop names key the glow-sprite cache and
 * the card accents.
 */

export const DETECTION_COLOR_STOPS = FRP_RAMP.map((stop) =>
  Object.freeze({
    name: stop.name,
    minFrp: stop.minFrp,
    color: Object.freeze(cssColor(stop.hex)),
  }),
);
