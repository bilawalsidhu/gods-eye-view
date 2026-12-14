/**
 * @module data/spatialHierarchy
 * @description Shared distance-attenuated stem and multi-zoom marker hierarchy
 * primitive for surface data layers (Datacenters, Dams, Earthquakes, CCTV).
 *
 * Pure, renderer-independent, and allocation-free so every layer shares one
 * cohesive spatial rhythm across orbit, regional, city, and street views:
 *   - Orbit / Macro (>= 2,200 km): flush 0 px stem, GPU globe dots (> 1,500 km).
 *   - Regional plateau (50..600 km): sleek 24 px stem, dot -> circular badge at ~200 km.
 *   - City / Close plateau (22..35 km): 28 px stem carrying a 24 px dark-glass badge.
 *   - Street (<= 12 km): stem smoothly lowers back to 0 px flush on the
 *     anchor so nothing floats awkwardly beside buildings.
 *
 * All transitions run in log10(distance) with smoothstep easing and plateaus
 * so markers rest calmly instead of jittering continuously with zoom.
 */

/** Canonical stem-attenuation breakpoints (metres) and target screen heights (CSS px). */
export const SPATIAL_STEM_DEFAULTS = Object.freeze({
  /** At or below this distance (m), the stem is flush on the ground (0 px). */
  streetFlushM: 12_000,
  /** Distance (m) where the stem finishes rising to the city/close plateau. */
  cityRiseEndM: 22_000,
  /** Distance (m) where the city plateau hands off toward the regional plateau. */
  cityPlateauEndM: 35_000,
  /** Distance (m) where the regional plateau begins (badge -> dot crossfade ends). */
  regionalStartM: 50_000,
  /** Distance (m) where the regional plateau begins tapering toward orbit. */
  regionalEndM: 600_000,
  /** At or above this distance (m), the stem is completely flush (0 px). */
  orbitFlushM: 2_200_000,
  /** Stem height (CSS px) on the city/close-approach plateau (badge tier). */
  cityPeakPx: 28,
  /** Stem height (CSS px) on the regional plateau (dot tier). */
  regionalPeakPx: 24,
});

/** Refined hairline stem width (CSS px): crisp at 1x DPR without neon-pipe bulk. */
export const SPATIAL_STEM_WIDTH_PX = 1.25;

/** Minimum non-zero stem height (CSS px); below this the stem collapses flush. */
export const SPATIAL_STEM_FLUSH_EPSILON_PX = 0.5;

/** Default GPU `imageLod` dot-to-badge sizing for surface facility layers. */
export const SPATIAL_FACILITY_MARKER_SIZE_PX = 24;

/**
 * Shared GPU `scaleByDistance` curve for facility dot-to-badge `imageLod`,
 * tuned against Cesium's `czm_nearFarScalar` (`pow((d^2 - n^2) / (f^2 - n^2), 0.2)`):
 *   - Near (<= 35 km, street + city plateau): 24.0 px unified dark-glass circular badge
 *   - ~200 km (regional basin approach): crosses `switchPx` (18.0 px)
 *   - Far regional (200..1,500 km): crisp rimless micro-dot easing 18 -> 10.8 px
 *   - Orbit (>= 1,500 km): Data Centers / Dams switch to full-breadth GPU globe dots
 */
export const SPATIAL_FACILITY_SCALE_BY_DISTANCE = Object.freeze({
  near: 35_000,
  nearValue: 1.0,
  far: 1_500_000,
  farValue: 0.45,
});

export const SPATIAL_FACILITY_LOD_SWITCH_PX = 18.0;

/** How far a selected facility badge is drawn over its resting size. */
export const SPATIAL_FACILITY_SELECTED_SCALE = 1.15;

/** The least clear space between a marker's rim and its label, CSS px. */
export const SPATIAL_MARKER_LABEL_CLEARANCE_PX = 8;

/**
 * Half the side of the screen square a drawn facility badge keeps clear of
 * other markers' labels (the overlay host's `setMarkerObstacles`): its resting
 * radius plus 4 px. Under the 24 px a badge's own label stands from its
 * centre, so a badge never blocks its own label.
 */
export const SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX =
  SPATIAL_FACILITY_MARKER_SIZE_PX / 2 + 4;

/**
 * The clearance a label keeps from the marker it names, as the overlay entry
 * fields the shared host places by: the label's near edge stands
 * `anchorRadiusPx` plus the larger of that radius and
 * SPATIAL_MARKER_LABEL_CLEARANCE_PX from the marker's centre, above, below,
 * left or right of it, and its leader starts on the marker's rim.
 *
 * The radius is the marker's largest drawn radius: a badge that
 * SPATIAL_FACILITY_SCALE_BY_DISTANCE draws smaller from far off only stands
 * further inside the clearance.
 * @param {object} [options]
 * @param {number} [options.radiusPx] The marker's resting radius, CSS px.
 * @param {boolean} [options.selected] Whether it is drawn at the selected scale.
 * @returns {{anchorRadiusPx: number, minAnchorGapPx: number}}
 */
export function markerLabelClearance({
  radiusPx = SPATIAL_FACILITY_MARKER_SIZE_PX / 2,
  selected = false,
} = {}) {
  const radius = Number.isFinite(radiusPx) && radiusPx > 0 ? radiusPx : 0;
  return {
    anchorRadiusPx: radius * (selected ? SPATIAL_FACILITY_SELECTED_SCALE : 1),
    minAnchorGapPx: SPATIAL_MARKER_LABEL_CLEARANCE_PX,
  };
}

/** Smoothstep [0, 1] -> [0, 1]. */
function smoothstep01(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/** Log10-space smoothstep progress from `startM` to `endM`. */
function logSmoothstep(distanceM, startM, endM) {
  if (!(distanceM > startM)) return 0;
  if (distanceM >= endM) return 1;
  const lo = Math.log10(Math.max(1, startM));
  const hi = Math.log10(Math.max(startM + 1, endM));
  const span = hi - lo;
  if (!(span > 0)) return 1;
  return smoothstep01((Math.log10(distanceM) - lo) / span);
}

/**
 * Compute the desired screen-space vertical stem height (CSS px) for a surface
 * feature at camera distance `distanceM` (metres).
 *
 * Returns `0` at deep street zoom (`<= streetFlushM`) and at far orbit/macro
 * zoom (`>= orbitFlushM`), with smooth log10-distance transitions into the
 * city (`cityPeakPx`) and regional (`regionalPeakPx`) plateaus. Non-finite or
 * non-positive distances return `0` (safe flush fallback).
 *
 * @param {number} distanceM Camera-to-feature distance in metres.
 * @param {Partial<typeof SPATIAL_STEM_DEFAULTS>} [config]
 * @returns {number} Desired stem height in CSS pixels (>= 0).
 */
export function attenuatedStemPx(distanceM, config = SPATIAL_STEM_DEFAULTS) {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return 0;
  const streetFlushM =
    config?.streetFlushM ?? SPATIAL_STEM_DEFAULTS.streetFlushM;
  const cityRiseEndM =
    config?.cityRiseEndM ?? SPATIAL_STEM_DEFAULTS.cityRiseEndM;
  const cityPlateauEndM =
    config?.cityPlateauEndM ?? SPATIAL_STEM_DEFAULTS.cityPlateauEndM;
  const regionalStartM =
    config?.regionalStartM ?? SPATIAL_STEM_DEFAULTS.regionalStartM;
  const regionalEndM =
    config?.regionalEndM ?? SPATIAL_STEM_DEFAULTS.regionalEndM;
  const orbitFlushM = config?.orbitFlushM ?? SPATIAL_STEM_DEFAULTS.orbitFlushM;
  const cityPeakPx = config?.cityPeakPx ?? SPATIAL_STEM_DEFAULTS.cityPeakPx;
  const regionalPeakPx =
    config?.regionalPeakPx ?? SPATIAL_STEM_DEFAULTS.regionalPeakPx;

  if (distanceM <= streetFlushM || distanceM >= orbitFlushM) return 0;
  if (distanceM < cityRiseEndM) {
    return cityPeakPx * logSmoothstep(distanceM, streetFlushM, cityRiseEndM);
  }
  if (distanceM <= cityPlateauEndM) return cityPeakPx;
  if (distanceM < regionalStartM) {
    const t = logSmoothstep(distanceM, cityPlateauEndM, regionalStartM);
    return cityPeakPx + (regionalPeakPx - cityPeakPx) * t;
  }
  if (distanceM <= regionalEndM) return regionalPeakPx;
  return (
    regionalPeakPx * (1 - logSmoothstep(distanceM, regionalEndM, orbitFlushM))
  );
}

/**
 * Convert a desired attenuated stem height (CSS px) into world metres above
 * the feature's ground base for the active perspective camera.
 *
 * Returns `0` whenever the attenuated height falls below
 * `SPATIAL_STEM_FLUSH_EPSILON_PX`, letting callers collapse tip == base and
 * hide degenerate zero-length stem segments cleanly.
 *
 * @param {number} distanceM Camera-to-feature distance in metres.
 * @param {number} fovRad Camera wide field-of-view in radians.
 * @param {number} canvasHeightPx Viewport height in CSS pixels.
 * @param {Partial<typeof SPATIAL_STEM_DEFAULTS>} [config]
 * @returns {{ targetPx: number, heightM: number, flush: boolean }}
 */
export function attenuatedStemMetrics(
  distanceM,
  fovRad,
  canvasHeightPx,
  config = SPATIAL_STEM_DEFAULTS,
) {
  const targetPx = attenuatedStemPx(distanceM, config);
  if (
    !(targetPx > SPATIAL_STEM_FLUSH_EPSILON_PX) ||
    !Number.isFinite(fovRad) ||
    !(fovRad > 0) ||
    !Number.isFinite(canvasHeightPx) ||
    !(canvasHeightPx > 0)
  ) {
    return { targetPx: 0, heightM: 0, flush: true };
  }
  const effectiveDistance = Math.max(distanceM, 1);
  const heightM =
    effectiveDistance * 2 * Math.tan(fovRad / 2) * (targetPx / canvasHeightPx);
  return { targetPx, heightM, flush: false };
}

/**
 * Classify the active spatial marker tier at camera distance `distanceM`.
 *
 * @param {number} distanceM Camera-to-feature distance in metres.
 * @param {Partial<typeof SPATIAL_STEM_DEFAULTS>} [config]
 * @returns {'badge'|'regional'|'orbit'}
 */
export function spatialMarkerTier(distanceM, config = SPATIAL_STEM_DEFAULTS) {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return 'badge';
  const regionalStartM =
    config?.regionalStartM ?? SPATIAL_STEM_DEFAULTS.regionalStartM;
  const orbitFlushM = config?.orbitFlushM ?? SPATIAL_STEM_DEFAULTS.orbitFlushM;
  if (distanceM < regionalStartM) return 'badge';
  if (distanceM < orbitFlushM) return 'regional';
  return 'orbit';
}

/**
 * Compute the zoom-adaptive Cockpit Glass weight [0, 1] matching detection's
 * callout plate deepening (0 at wide/orbital views -> 1 at city/street views
 * where sunlit photoreal roofs need deeper dark glass and an ice-white rim).
 *
 * @param {number} altitudeM Eye altitude above ellipsoid in metres.
 * @param {number} viewportHeightPx Viewport height in CSS pixels.
 * @returns {number} Weight in [0, 1].
 */
const GLASS_NEAR_MPP = 20;
const GLASS_WIDE_MPP = 100;
const GLASS_WIDE_LOG_MPP = Math.log10(GLASS_WIDE_MPP);
const GLASS_MPP_LOG_SPAN = GLASS_WIDE_LOG_MPP - Math.log10(GLASS_NEAR_MPP);

export function overlayGlassWeight(altitudeM, viewportHeightPx) {
  if (
    !Number.isFinite(altitudeM) ||
    !Number.isFinite(viewportHeightPx) ||
    !(viewportHeightPx > 0)
  ) {
    return 0;
  }
  // Standard 60° vertical FOV (`2 * tan(30°) ≈ 1.1547`), matching detection.js.
  const metersPerPx =
    (Math.max(1, altitudeM) * 1.1547005383792515) / viewportHeightPx;
  if (metersPerPx <= GLASS_NEAR_MPP) return 1;
  if (metersPerPx >= GLASS_WIDE_MPP) return 0;
  const t = (GLASS_WIDE_LOG_MPP - Math.log10(metersPerPx)) / GLASS_MPP_LOG_SPAN;
  return smoothstep01(t);
}
