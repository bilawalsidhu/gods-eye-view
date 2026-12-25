/**
 * The satellite view sprites as they were before their per-frame scan was
 * made allocation-free (viewSprites.js), copied into test support so the
 * scan can be compared with it frame for frame, value for value.
 */
import { eciToGeodetic, gstime, propagate } from 'satellite.js';
import {
  registerSatelliteViews,
  SATELLITE_SUBJECT_BASE_PX,
  SATELLITE_VIEWS,
  satelliteViewMeta,
  satelliteViewRef,
  satelliteViewSubject,
} from '../data/satelliteViews.js';
import { getSpotlightRevision, isSpotlightHidden } from '../data/spotlight.js';
import { fromRadians } from '../geo/ellipsoid.js';
import { distance, hypot2, smoothstep, vec } from '../geo/vector.js';
import {
  canvasOf,
  drawOf,
  findCamera,
  findFrame,
  findQuery,
  rendererOf,
} from '../render/rendererOf.js';
import { reckonEarthFixed } from '../layers/satellites/motion.js';
import {
  ISS_COMPANION_RADIUS_M,
  ISS_MODEL_MAX_DISTANCE_M,
  ISS_NORAD,
  ORBIT_RECKON_LIMIT_MS,
  STATIONS,
} from '../layers/satellites/policy.js';
import {
  stationFlightAxes,
  temeToEcefAxes,
} from '../layers/satellites/stationModel.js';
import { modelFor } from '../layers/satellites/stationModels.js';

/** Station sprite outer range (metres): dot crossfades to sprite over [4000, 3000 km]. */
export const STATION_SPRITE_MAX_M = 4_000_000;
export const STATION_SPRITE_FULL_M = 3_000_000;
/** Station sprite target size (CSS px) as it meets the 3D GLB at 1,500 km (native 64 px cell). */
export const STATION_HANDOFF_SPRITE_PX = 64;
/** Upper CSS px cap for a station sprite when its 3D GLB is absent/failed up close. */
const MAX_STATION_FALLBACK_PX = 256;
/** Tracked station hollow white ring fade band (metres) ahead of the 1,500 km GLB takeover. */
const STATION_RING_FADE_FAR_M = 2_000_000;

/** Nearby payload (`imaging`, `telecom`, `probes`) sprite distance band (metres). */
export const NEARBY_PAYLOAD_MAX_M = 2_500_000;
export const NEARBY_PAYLOAD_FULL_M = 2_000_000;
/** Nearby Starlink sprite distance band (metres): visible as crisp silhouettes below 1,000 km. */
export const NEARBY_STARLINK_MAX_M = 1_000_000;
export const NEARBY_STARLINK_FULL_M = 800_000;
/** Nearby debris sprite distance band (metres) to avoid high-altitude visual soup. */
export const NEARBY_DEBRIS_MAX_M = 300_000;
export const NEARBY_DEBRIS_FULL_M = 240_000;
/** Alias for the tightest dense distance floor (debris + payload growth near stop). */
export const NEARBY_DENSE_MAX_M = NEARBY_DEBRIS_MAX_M;
export const NEARBY_DENSE_FULL_M = NEARBY_DEBRIS_FULL_M;

/** Maximum nearby non-station sprites drawn simultaneously. */
export const NEARBY_SPRITE_BUDGET = 48;
/** Screen-space declutter radius (CSS px) for lower-priority nearby sprites. */
export const SPRITE_DECLUTTER_PX = 28;
/** Hysteresis multipliers for already-admitted nearby sprites to avoid boundary flicker. */
const HYSTERESIS_DECLUTTER_RATIO = 0.8;
const HYSTERESIS_SORT_DIST_RATIO = 0.9;
/** Never draw a nearby satellite view sprite smaller than 12 CSS px or larger than 64 CSS px. */
export const MIN_SPRITE_PX = 12;
export const MAX_SPRITE_PX = 64;

/** Wall-clock dissolve durations (ms). */
export const BUDGET_DISSOLVE_MS = 220;
export const STATION_HANDOFF_DISSOLVE_MS = 300;

/** Tracked sprite scale multiplier and sprite-only white-mix weights for dark-globe legibility. */
export const TRACKED_SPRITE_SCALE = 1.25;
export const TRACKED_TINT_WHITE_MIX = 0.4;
export const SPRITE_TINT_WHITE_MIX = Object.freeze({
  starlink: 0.6,
  debris: 0.5,
  default: 0.3,
});
/** Non-station follow minimum camera range floor (metres). */
const FOLLOW_MIN_RANGE_FLOOR_M = 150;
/** Ratio of camera range to sprite world quad size at which a 64 px sprite reaches native 1:1 on a 1000 px 60° FOV viewport. */
const FOLLOW_NATIVE_64PX_RANGE_FACTOR = 13.5;

const STATION_CREAM = Object.freeze([1, 0.965, 0.898, 1]);
const IR_STYLES = new Set(['surveillance', 'thermal', 'nvg']);
const SMOOTH_MAX_K_PX = 8;
const POINT_SCALE_NEAR_M = 1e6;
const POINT_SCALE_NEAR_VAL = 1.5;
const POINT_SCALE_FAR_M = 2e7;
const POINT_SCALE_FAR_VAL = 0.6;
const TRACKED_DOT_BASE_PX = 14;
const DEFAULT_ISS_LABEL_GAP_PX = 14;

const STATION_NORAD_SET = new Set(STATIONS.map((s) => s.norad));

let instances = 0;

function clamp01(x) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothMax(a, b, k = SMOOTH_MAX_K_PX) {
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.max(a, b) + (h * h) / (4 * k);
}

function vecChanged(a, b, eps = 1e-2) {
  if (!a || !b) return a !== b;
  return (
    Math.abs(a.x - b.x) > eps ||
    Math.abs(a.y - b.y) > eps ||
    Math.abs(a.z - b.z) > eps
  );
}

function colorChanged(a, b, eps = 0.002) {
  if (!a || !b) return a !== b;
  return (
    Math.abs(a[0] - b[0]) > eps ||
    Math.abs(a[1] - b[1]) > eps ||
    Math.abs(a[2] - b[2]) > eps ||
    Math.abs(a[3] - b[3]) > eps
  );
}

function angleDiffDeg(a, b) {
  const d = Math.abs(((((a - b) % 360) + 540) % 360) - 180);
  return d;
}

/**
 * Distance-driven weight in `[0, 1]` on a log scale: `1` at or inside `nearM`,
 * `0` at or beyond `farM`, smoothly transitioning in between.
 */
export function logDistanceWeight(nearM, farM, distanceM) {
  if (!Number.isFinite(distanceM) || distanceM >= farM) return 0;
  if (distanceM <= nearM) return 1;
  const t =
    (Math.log(farM) - Math.log(distanceM)) / (Math.log(farM) - Math.log(nearM));
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/** Match `POINT_SCALE_BY_DISTANCE` (`rendering.js`) for estimating a dot's drawn CSS px. */
export function pointDrawnPx(basePixelSize, distanceM) {
  const nearSq = POINT_SCALE_NEAR_M * POINT_SCALE_NEAR_M;
  const farSq = POINT_SCALE_FAR_M * POINT_SCALE_FAR_M;
  const dSq = Math.max(0, distanceM) * Math.max(0, distanceM);
  const rawT = clamp01((dSq - nearSq) / (farSq - nearSq));
  const scale =
    POINT_SCALE_NEAR_VAL +
    (POINT_SCALE_FAR_VAL - POINT_SCALE_NEAR_VAL) * Math.pow(rawT, 0.2);
  return basePixelSize * scale;
}

/**
 * Compute horizontal ground-track / along-track azimuth in degrees clockwise
 * from local north (`[0, 360)`) so `viewSheet`'s `(forward, right, up)` frame
 * matches `stationFlightAxes` / `stationModelOrientation` to within a fraction
 * of a degree.
 * @param {{x: number, y: number, z: number}} positionEcef
 * @param {{x: number, y: number, z: number}} velocityEcefAxes
 * @returns {number} Degrees clockwise from north, or 0 if degenerate.
 */
export function satelliteVelocityCourseDeg(positionEcef, velocityEcefAxes) {
  const axes = stationFlightAxes(positionEcef, velocityEcefAxes);
  if (!axes) return 0;
  const { x: fwd, z: up } = axes;
  // Local east & north as `IconSetPrimitive` constructs them on the ellipsoid.
  const hx = -positionEcef.y;
  const hy = positionEcef.x;
  const hLen = hypot2(hx, hy);
  const ex = hLen > 1 ? hx / hLen : 0;
  const ey = hLen > 1 ? hy / hLen : 1;
  const ez = 0;
  // north = cross(up, east)
  const nx = up[1] * ez - up[2] * ey;
  const ny = up[2] * ex - up[0] * ez;
  const nz = up[0] * ey - up[1] * ex;
  const sinC = fwd[0] * ex + fwd[1] * ey + fwd[2] * ez;
  const cosC = fwd[0] * nx + fwd[1] * ny + fwd[2] * nz;
  if (!(hypot2(sinC, cosC) > 1e-8)) return 0;
  return ((((Math.atan2(sinC, cosC) * 180) / Math.PI) % 360) + 360) % 360;
}

/**
 * CSS pixel `minPixelSize` for a station's 3D GLB at its 1,500 km handoff so
 * the model's rendered bounding sphere matches the 64 CSS px view sprite 1:1
 * (accounting for the view sheet's orthographic `fill = 0.78` and the ratio of
 * the GLB's runtime bounding radius to its bake radius).
 * @param {number} noradId
 * @returns {number}
 */
export function stationHandoffModelPx(noradId) {
  const subject = satelliteViewSubject({ noradId });
  const meta = satelliteViewMeta(subject);
  const radiusRatio =
    meta?.renderRadiusM > 0 && meta?.radiusM > 0
      ? meta.renderRadiusM / meta.radiusM
      : 1;
  // Cesium scales `minimumPixelSize` by the model's full bounding-sphere
  // diameter (slightly looser than the rendered solar-array span), so 0.88×
  // of the 64 px sprite matches the painted silhouette 1:1 across 1,500 km.
  return Math.round(STATION_HANDOFF_SPRITE_PX * 0.88 * radiusRatio);
}

/**
 * Compute drawn CSS pixel size for a satellite view sprite.
 * Stations grow from `dotDrawnPx * 1.3` at 4,000 km to `STATION_HANDOFF_SPRITE_PX`
 * (`64` px, native cell resolution) at 1,500 km, easing out the tracked
 * scale boost across `[3,000 → 1,500 km]` so tracked and untracked stations
 * meet the 3D GLB at the same size.
 * @param {{subject: string, distanceM: number, tracked?: boolean,
 *   mpp?: number, dotDrawnPx?: number, isStation?: boolean}} input
 * @returns {number}
 */
export function satelliteSpriteSizePx({
  subject,
  distanceM,
  tracked = false,
  mpp = Number.NaN,
  dotDrawnPx = 12,
  isStation = false,
}) {
  const basePx = SATELLITE_SUBJECT_BASE_PX[subject] ?? 18;
  const meta = satelliteViewMeta(subject);
  let px;
  if (isStation) {
    const entryPx = Math.max(MIN_SPRITE_PX, dotDrawnPx * 1.3);
    const farM = STATION_SPRITE_MAX_M;
    const nearM = ISS_MODEL_MAX_DISTANCE_M;
    const t =
      distanceM >= farM
        ? 0
        : distanceM <= nearM
          ? 1
          : clamp01(
              (Math.log(farM) - Math.log(distanceM)) /
                (Math.log(farM) - Math.log(nearM)),
            );
    px = entryPx + (STATION_HANDOFF_SPRITE_PX - entryPx) * t;
    if (tracked) {
      const trackedBoost =
        1 +
        (TRACKED_SPRITE_SCALE - 1) *
          smoothstep(
            ISS_MODEL_MAX_DISTANCE_M,
            STATION_SPRITE_FULL_M,
            distanceM,
          );
      px *= trackedBoost;
    }
    // If the 3D GLB is absent/failed inside 1,500 km, allow perspective growth
    // using the orthographic sheet's true diameter (`2 * radiusM / fill`) so
    // close flybys expand at real physical scale.
    if (
      distanceM < ISS_MODEL_MAX_DISTANCE_M &&
      (meta?.radiusM > 0 || meta?.spanM > 0) &&
      Number.isFinite(mpp) &&
      mpp > 0
    ) {
      const diameterM = meta.radiusM > 0 ? 2 * meta.radiusM : meta.spanM;
      const quadM = diameterM / (SATELLITE_VIEWS.fill || 0.78);
      const truePx = quadM / mpp;
      px = smoothMax(px, truePx, SMOOTH_MAX_K_PX);
    }
    return Math.min(MAX_STATION_FALLBACK_PX, Math.max(MIN_SPRITE_PX, px));
  }
  // Nearby sprites scale gently 1.0x at 2,500 km → 1.25x at 300 km.
  const nearT =
    distanceM >= NEARBY_PAYLOAD_MAX_M
      ? 0
      : distanceM <= NEARBY_DENSE_MAX_M
        ? 1
        : clamp01(
            (Math.log(NEARBY_PAYLOAD_MAX_M) - Math.log(distanceM)) /
              (Math.log(NEARBY_PAYLOAD_MAX_M) - Math.log(NEARBY_DENSE_MAX_M)),
          );
  // A selected item stays readable at any orbit. Dense unselected classes retain their small bases.
  const symbolicBase = tracked ? Math.max(48, basePx) : basePx;
  px = symbolicBase * (1 + 0.25 * nearT) * (tracked ? TRACKED_SPRITE_SCALE : 1);
  // Perspective growth for close flybys (e.g. Cockpit approach) using nominal
  // spanM / mpp smooth-maxed onto the symbolic size, capped at 64 CSS px.
  if (meta?.spanM > 0 && Number.isFinite(mpp) && mpp > 0) {
    const quadM = meta.spanM / (SATELLITE_VIEWS.fill || 0.78);
    const truePx = quadM / mpp;
    px = smoothMax(px, truePx, SMOOTH_MAX_K_PX);
  }
  return Math.min(MAX_SPRITE_PX, Math.max(MIN_SPRITE_PX, px));
}

/**
 * Compute sprite RGBA tint `[r, g, b, 1]`.
 * - `irBoost`: pure white `[1, 1, 1, 1]`.
 * - ISS: warm cream `#fff6e5` across its entire sprite band (`4,000 → 1,500 km`)
 *   so the station matches its untinted 3D GLB with zero mid-zoom colour shift.
 * - Other classes: mixes class colour toward white (stronger on Starlink/debris
 *   and tracked satellites) so shaded silhouettes read cleanly over dark oceans
 *   and night hemispheres while dots keep their original palette.
 * @param {{noradId: number, baseColor: readonly number[], distanceM?: number,
 *   satelliteClass?: string|null, tracked?: boolean, irBoost?: boolean}} input
 * @returns {[number, number, number, number]}
 */
export function satelliteSpriteColor({
  noradId,
  baseColor,
  satelliteClass = null,
  tracked = false,
  irBoost = false,
}) {
  if (irBoost) return [1, 1, 1, 1];
  if (noradId === ISS_NORAD) {
    return [STATION_CREAM[0], STATION_CREAM[1], STATION_CREAM[2], 1];
  }
  let r = baseColor?.[0] ?? 1;
  let g = baseColor?.[1] ?? 1;
  let b = baseColor?.[2] ?? 1;
  const classMix =
    SPRITE_TINT_WHITE_MIX[satelliteClass] ?? SPRITE_TINT_WHITE_MIX.default;
  const mix = tracked ? Math.max(classMix, TRACKED_TINT_WHITE_MIX) : classMix;
  r += (1 - r) * mix;
  g += (1 - g) * mix;
  b += (1 - b) * mix;
  return [r, g, b, 1];
}

/**
 * Distance-driven admission weight for one satellite: `1` at full sprite
 * range, `0` outside its outer range. Tracked satellites return `1` at any
 * distance once their tracked dot reaches `MIN_SPRITE_PX`.
 */
export function satelliteSpriteDistanceWeight({
  noradId,
  satelliteClass,
  distanceM,
  tracked,
}) {
  if (tracked) return 1;
  if (STATION_NORAD_SET.has(noradId)) {
    return logDistanceWeight(
      STATION_SPRITE_FULL_M,
      STATION_SPRITE_MAX_M,
      distanceM,
    );
  }
  if (satelliteClass === 'starlink') {
    return logDistanceWeight(
      NEARBY_STARLINK_FULL_M,
      NEARBY_STARLINK_MAX_M,
      distanceM,
    );
  }
  if (satelliteClass === 'debris') {
    return logDistanceWeight(
      NEARBY_DEBRIS_FULL_M,
      NEARBY_DEBRIS_MAX_M,
      distanceM,
    );
  }
  return logDistanceWeight(
    NEARBY_PAYLOAD_FULL_M,
    NEARBY_PAYLOAD_MAX_M,
    distanceM,
  );
}

/**
 * Advance a continuous wall-clock dissolve track toward `'in'` (1) or `'out'` (0),
 * reversing seamlessly from current alpha if direction changes mid-fade.
 * Passing `startAlphaOverride` caps the reversal starting point (for example
 * the last displayed `min(distWeight, dissolve.alpha)` so leaving a distance
 * band edge never flashes upward to 1).
 */
export function advanceDissolveTrack(
  track,
  wantIn,
  durationMs,
  nowWallMs,
  startAlphaOverride = null,
) {
  const dir = wantIn ? 'in' : 'out';
  if (!track) {
    return {
      direction: dir,
      startedAtMs: nowWallMs,
      durationMs,
      alpha: wantIn ? 0 : 1,
      done: false,
    };
  }
  const prevElapsed = Math.max(0, nowWallMs - track.startedAtMs);
  const prevT =
    track.durationMs > 0 ? clamp01(prevElapsed / track.durationMs) : 1;
  const currentAlpha = track.direction === 'in' ? prevT : 1 - prevT;
  if (track.direction !== dir) {
    const startAlpha =
      startAlphaOverride !== null && Number.isFinite(startAlphaOverride)
        ? Math.min(currentAlpha, clamp01(startAlphaOverride))
        : currentAlpha;
    const startedAtMs =
      dir === 'in'
        ? nowWallMs - startAlpha * durationMs
        : nowWallMs - (1 - startAlpha) * durationMs;
    const elapsed = Math.max(0, nowWallMs - startedAtMs);
    const t = durationMs > 0 ? clamp01(elapsed / durationMs) : 1;
    const alpha = dir === 'in' ? t : 1 - t;
    return {
      direction: dir,
      startedAtMs,
      durationMs,
      alpha,
      done: dir === 'in' ? alpha >= 0.999 : alpha <= 0.001,
    };
  }
  return {
    direction: dir,
    startedAtMs: track.startedAtMs,
    durationMs: track.durationMs,
    alpha: currentAlpha,
    done: dir === 'in' ? currentAlpha >= 0.999 : currentAlpha <= 0.001,
  };
}

/**
 * View-sheet sprites for satellites and space stations: GPU-instanced,
 * camera-angle-selected silhouettes over the existing PointPrimitive catalog.
 * Only activates when the renderer advertises `viewSheets`; otherwise dots and
 * station GLBs run unchanged.
 * @param {{state: object, services: object, parts: object,
 *   resolveAsset?: (url: string) => string}} context
 */
export function createSatelliteViewSprites({
  state: layerState,
  services,
  parts,
  resolveAsset = (url) => url,
}) {
  /** GPU icon set, created on attach when `viewSheets` is supported. */
  let iconSet = null;
  let shown = true;
  /** Active sprite records by NORAD id. */
  const active = new Map();
  /** Stations whose 3D GLB was active on the previous update (for seamless zoom-out & dot suppression). */
  const prevGlbActive = new Set();
  /** Cached per-frame ISS sprite CSS px (for persistent ambient label gap). */
  let issSpritePx = null;
  let lastIssGapPx = DEFAULT_ISS_LABEL_GAP_PX;
  /** Active post-FX IR boost state driven by `gev:style-change` / `gev:vision-change`. */
  let visionIrBoost = false;
  let cockpitVisionActive = false;
  const styleListeners = [];
  /** Cached 1-entry tracked SGP4 course fallback when `orbitSample` is absent/stale. */
  let trackedCourseCache = null;
  /** Stationary dirty-gate signature from the last completed update. */
  let lastSig = null;
  let hadDissolving = false;

  const scratchPos = vec();
  const scratchVel = vec();

  function _bindStyleEvents() {
    if (typeof window === 'undefined' || styleListeners.length > 0) return;
    const initial =
      typeof document !== 'undefined'
        ? document.documentElement?.dataset?.gevStyle || 'normal'
        : 'normal';
    visionIrBoost = IR_STYLES.has(initial);
    const onStyle = (event) => {
      if (cockpitVisionActive) return;
      visionIrBoost = IR_STYLES.has(event?.detail?.style);
      lastSig = null;
    };
    const onVision = (event) => {
      cockpitVisionActive = event?.detail?.cockpit === true;
      visionIrBoost = IR_STYLES.has(event?.detail?.style);
      lastSig = null;
    };
    window.addEventListener('gev:style-change', onStyle);
    window.addEventListener('gev:vision-change', onVision);
    styleListeners.push(
      ['gev:style-change', onStyle],
      ['gev:vision-change', onVision],
    );
  }

  const payloadReachM = () => {
    const reach = layerState._params?.payloadSpriteReachM;
    return Number.isFinite(reach) && reach > 0 ? reach : NEARBY_PAYLOAD_MAX_M;
  };
  function weightOf(of) {
    if (
      of.tracked ||
      STATION_NORAD_SET.has(of.noradId) ||
      of.satelliteClass === 'starlink' ||
      of.satelliteClass === 'debris'
    )
      return satelliteSpriteDistanceWeight(of);
    const held = active.get(of.noradId)?.dissolve?.direction === 'in';
    return of.distanceM < payloadReachM() * (held ? 1 : 0.94) ? 1 : 0;
  }

  function _unbindStyleEvents() {
    if (typeof window !== 'undefined') {
      for (const [name, listener] of styleListeners) {
        window.removeEventListener(name, listener);
      }
    }
    styleListeners.length = 0;
    cockpitVisionActive = false;
    visionIrBoost = false;
  }

  /** Attach the view sheet and GPU icon set to `viewer` when `viewSheets` exists. */
  function _attach(viewer) {
    _detach();
    if (!viewer) return false;
    const renderer = rendererOf(viewer);
    const capabilities = renderer?.capabilities ?? null;
    const draw = drawOf(viewer);
    if (!registerSatelliteViews(draw, capabilities, resolveAsset)) return false;
    if (typeof draw?.icons !== 'function') return false;
    iconSet = draw.icons({
      id: `satellites:${++instances}:views`,
      blend: 'translucent',
      horizonCull: true,
      positionBoundsPaddingPx: MAX_STATION_FALLBACK_PX,
      // Satellites own their adaptive render cadence (`rendering.js` pace +
      // dissolve `requestRender`); upserts must never force display-rate spin.
      motionClock: { kind: 'live', frames: 'owner' },
      show: shown,
    });
    _bindStyleEvents();
    return true;
  }

  function _clearSprites() {
    if (active.size) {
      for (const noradId of active.keys()) {
        parts.rendering?._setPointAlpha?.(noradId, 1);
      }
      active.clear();
    }
    if (prevGlbActive.size) {
      for (const noradId of prevGlbActive) {
        parts.rendering?._setPointAlpha?.(noradId, 1);
      }
      prevGlbActive.clear();
    }
    parts.rendering?._setTrackedDotRing?.(null);
    issSpritePx = null;
    if (lastIssGapPx !== DEFAULT_ISS_LABEL_GAP_PX) {
      lastIssGapPx = DEFAULT_ISS_LABEL_GAP_PX;
      parts.labels?._syncIssOverlay?.();
    }
    trackedCourseCache = null;
    lastSig = null;
    hadDissolving = false;
    iconSet?.clear();
  }

  function _detach() {
    _unbindStyleEvents();
    _clearSprites();
    iconSet?.dispose();
    iconSet = null;
  }

  function _setShown(value) {
    shown = Boolean(value);
    if (iconSet) iconSet.show = shown;
    if (!shown) _clearSprites();
    else lastSig = null;
  }

  function _destroy() {
    _detach();
  }

  /** NORAD id of a clicked satellite view sprite, or null. */
  function _hitSpriteId(hit) {
    if (!iconSet || hit?.set !== iconSet.id) return null;
    const noradId = Number(hit.id);
    if (!Number.isFinite(noradId)) return null;
    const rec = active.get(noradId);
    if (!rec || rec.dissolve.direction === 'out') return null;
    if (layerState._cockpitHiddenPoints?.has(noradId)) return null;
    if (
      noradId !== layerState._trackedNorad &&
      parts.controls?._classVisible?.(noradId) === false
    )
      return null;
    return noradId;
  }

  /** Current drawn ISS sprite CSS px when active, or null. */
  function _issSpritePx() {
    return issSpritePx;
  }

  /** Current drawn sprite CSS px for any active NORAD id, or null. */
  function _spritePx(noradId) {
    return active.get(noradId)?.sizePx ?? null;
  }

  /**
   * Stateless station 3D GLB handoff contract for `stationModel.js`: while view
   * sprites are attached and visible, the station's 3D GLB matches the 64 CSS px
   * sprite (`~51 px` bounding sphere) and leaves dot suppression exact at 1,500 km.
   */
  function _stationHandoff(noradId) {
    if (
      !iconSet ||
      !shown ||
      !layerState._enabled ||
      !layerState._params.showPoints
    )
      return null;
    if (!STATION_NORAD_SET.has(noradId)) return null;
    return { px: stationHandoffModelPx(noradId), ownsDots: true };
  }

  /**
   * Card anchor clearance diameter (CSS px) for the tracked satellite while its
   * view sprite is visible, so the card leader meets the outer rim of the hollow
   * white ring without cutting through the sprite.
   */
  function _cardClearPx(noradId) {
    const rec = active.get(noradId);
    if (rec && rec.lastAlpha > 0.05) {
      return rec.isStation ? Math.round(rec.sizePx * 0.88) : rec.sizePx + 26;
    }
    // On the exact zoom-out frame when a station's 3D GLB hands back to its
    // sprite, `_updateTrackedSatelliteLabelModel` runs before `_updateViewSprites`:
    // bridge the single frame with the handoff clearance so the card never blips.
    if (prevGlbActive.has(noradId) && STATION_NORAD_SET.has(noradId)) {
      return Math.round(STATION_HANDOFF_SPRITE_PX * 0.88);
    }
    return null;
  }

  /**
   * Close-range follow camera floor (metres) for a non-station satellite so
   * zooming all the way in stops cleanly at native 64 px sprite resolution
   * without passing through or untethering the satellite. Returns `undefined`
   * for stations (which have 3D GLB close-up inspection).
   */
  function _followMinRangeM(noradId) {
    if (STATION_NORAD_SET.has(noradId) || modelFor(parts, noradId)) {
      return undefined;
    }
    const sat = layerState._catalog.get(noradId);
    const subject = satelliteViewSubject({
      noradId,
      satelliteClass: sat?.satelliteClass,
      name: sat?.name,
      satcat: sat?.satcat,
    });
    const meta = satelliteViewMeta(subject);
    if (!(meta?.spanM > 0)) return FOLLOW_MIN_RANGE_FLOOR_M;
    const quadM = meta.spanM / (SATELLITE_VIEWS.fill || 0.78);
    return Math.max(
      FOLLOW_MIN_RANGE_FLOOR_M,
      Math.round(quadM * FOLLOW_NATIVE_64PX_RANGE_FACTOR),
    );
  }

  function _courseFromOrbitSample(sample, posEcef, atMs, gmst) {
    const dt = (atMs - sample[0]) / 1000;
    const half = 0.5 * dt * dt;
    scratchVel.x = sample[4] + sample[7] * dt + sample[10] * half;
    scratchVel.y = sample[5] + sample[8] * dt + sample[11] * half;
    scratchVel.z = sample[6] + sample[9] * dt + sample[12] * half;
    const velEcef = temeToEcefAxes(scratchVel, gmst);
    return satelliteVelocityCourseDeg(posEcef, velEcef);
  }

  /**
   * Compute position and velocity-azimuth course for one satellite at `worldMs`
   * (or at the tracked dot's exact framed epoch when tracked).
   */
  function _sampleState(
    noradId,
    sat,
    worldMs,
    gmst,
    isStation,
    isTracked,
    trackedState,
  ) {
    // Tracked satellite uses the exact ECEF sample the tracked dot and follow
    // camera framed this tick so the sprite never leads or trails its ring.
    if (isTracked) {
      const pos =
        trackedState?.pos ??
        (layerState._trackedFrameGeo && layerState._trackedFrameCartesian
          ? layerState._trackedFrameCartesian
          : parts.rendering._pointPosition(noradId));
      if (!pos) return null;
      const atMs =
        trackedState?.atMs ?? layerState._trackedFrameGeo?.atMs ?? worldMs;
      let courseDeg = 0;
      const sample = sat.orbitSample;
      if (sample && Math.abs(atMs - sample[0]) <= ORBIT_RECKON_LIMIT_MS) {
        const g = atMs === worldMs ? gmst : gstime(new Date(atMs));
        courseDeg = _courseFromOrbitSample(sample, pos, atMs, g);
      } else if (
        trackedCourseCache &&
        trackedCourseCache.noradId === noradId &&
        trackedCourseCache.atMs === atMs
      ) {
        courseDeg = trackedCourseCache.courseDeg;
      } else {
        const pv = _safePropagate(sat.satrec, new Date(atMs));
        if (pv) {
          const g = atMs === worldMs ? gmst : gstime(new Date(atMs));
          const vel = temeToEcefAxes(pv.velocity, g);
          courseDeg = satelliteVelocityCourseDeg(pos, vel);
        }
        trackedCourseCache = { noradId, atMs, courseDeg };
      }
      return {
        pos: { x: pos.x, y: pos.y, z: pos.z },
        courseDeg,
      };
    }
    // Stations in the sprite band use fresh per-frame SGP4 (never the 1 Hz
    // dot, which lags ~4.5 px at 1,500 km).
    if (isStation) {
      const pv = _safePropagate(sat.satrec, new Date(worldMs));
      if (!pv) {
        const dotPos = parts.rendering._pointPosition(noradId);
        return dotPos
          ? { pos: { x: dotPos.x, y: dotPos.y, z: dotPos.z }, courseDeg: 0 }
          : null;
      }
      const geo = eciToGeodetic(pv.position, gmst);
      const ecef = fromRadians(geo.longitude, geo.latitude, geo.height * 1000);
      const vel = temeToEcefAxes(pv.velocity, gmst);
      const courseDeg = satelliteVelocityCourseDeg(ecef, vel);
      return { pos: ecef, courseDeg };
    }
    // Nearby satellites use their reckoned Earth-fixed sample while within the
    // valid dead-reckoning horizon (`ORBIT_RECKON_LIMIT_MS`, matching dots).
    const sample = sat.orbitSample;
    if (sample && Math.abs(worldMs - sample[0]) <= ORBIT_RECKON_LIMIT_MS) {
      reckonEarthFixed(sample, worldMs, gmst, scratchPos);
      const courseDeg = _courseFromOrbitSample(
        sample,
        scratchPos,
        worldMs,
        gmst,
      );
      return {
        pos: { x: scratchPos.x, y: scratchPos.y, z: scratchPos.z },
        courseDeg,
      };
    }
    // If the sample is stale (e.g. after a seek or dense round-robin lag),
    // propagate the ≤48 accepted nearby sprites directly at `worldMs`.
    if (sat.satrec) {
      const pv = _safePropagate(sat.satrec, new Date(worldMs));
      if (pv) {
        const geo = eciToGeodetic(pv.position, gmst);
        const ecef = fromRadians(
          geo.longitude,
          geo.latitude,
          geo.height * 1000,
        );
        const vel = temeToEcefAxes(pv.velocity, gmst);
        const courseDeg = satelliteVelocityCourseDeg(ecef, vel);
        return { pos: ecef, courseDeg };
      }
    }
    // Fallback to current dot position when neither fresh sample nor satrec exists.
    const dotPos = parts.rendering._pointPosition(noradId);
    if (!dotPos) return null;
    return {
      pos: { x: dotPos.x, y: dotPos.y, z: dotPos.z },
      courseDeg: 0,
    };
  }

  function _safePropagate(satrec, date) {
    if (!satrec) return null;
    try {
      const pv = propagate(satrec, date);
      if (
        !pv?.position ||
        typeof pv.position === 'boolean' ||
        !pv.velocity ||
        typeof pv.velocity === 'boolean'
      )
        return null;
      return pv;
    } catch {
      return null;
    }
  }

  function _classVisibilitySig() {
    const mode = layerState._params.catalog ?? 'core';
    const cls = layerState._params.classes;
    if (!cls) return mode;
    let mask = 0;
    let bit = 1;
    for (const k of Object.keys(cls)) {
      if (cls[k]) mask |= bit;
      bit <<= 1;
    }
    return `${mode}:${mask}`;
  }

  function _stationaryCheck(sig) {
    if (hadDissolving || !lastSig) return false;
    if (
      sig.ex !== lastSig.ex ||
      sig.ey !== lastSig.ey ||
      sig.ez !== lastSig.ez ||
      sig.dx !== lastSig.dx ||
      sig.dy !== lastSig.dy ||
      sig.dz !== lastSig.dz ||
      sig.ux !== lastSig.ux ||
      sig.uy !== lastSig.uy ||
      sig.uz !== lastSig.uz ||
      sig.fovy !== lastSig.fovy ||
      sig.aspect !== lastSig.aspect ||
      sig.vw !== lastSig.vw ||
      sig.vh !== lastSig.vh ||
      sig.trackedNorad !== lastSig.trackedNorad ||
      sig.tx !== lastSig.tx ||
      sig.ty !== lastSig.ty ||
      sig.tz !== lastSig.tz ||
      sig.trackedAtMs !== lastSig.trackedAtMs ||
      sig.cockpitHeld !== lastSig.cockpitHeld ||
      sig.cockpitHiddenSize !== lastSig.cockpitHiddenSize ||
      sig.dockedCount !== lastSig.dockedCount ||
      sig.trackedDockedToStation !== lastSig.trackedDockedToStation ||
      sig.irBoost !== lastSig.irBoost ||
      sig.catalogRev !== lastSig.catalogRev ||
      sig.catalogSize !== lastSig.catalogSize ||
      sig.pointsSize !== lastSig.pointsSize ||
      sig.lastProp !== lastSig.lastProp ||
      sig.lastReckonMs !== lastSig.lastReckonMs ||
      sig.activeFocusCount !== lastSig.activeFocusCount ||
      sig.classSig !== lastSig.classSig ||
      sig.spotlightRev !== lastSig.spotlightRev ||
      sig.glbMask !== lastSig.glbMask ||
      sig.payloadReachM !== lastSig.payloadReachM
    ) {
      return false;
    }
    // Check active sprites against external dot moves, focus changes, or
    // dot-alpha resets (such as catalog rebuilds or untracks).
    for (const [noradId, rec] of active) {
      const dotPos = parts.rendering._pointPosition(noradId);
      if (vecChanged(dotPos, rec.lastDotPos, 1e-2)) return false;
      if (
        !rec.isTracked &&
        typeof parts.rendering._pointSpriteAlpha === 'function'
      ) {
        const expected = clamp01(1 - rec.lastAlpha);
        const actual = parts.rendering._pointSpriteAlpha(noradId);
        if (Math.abs(actual - expected) > 0.01) return false;
      }
      if (
        !rec.isTracked &&
        typeof parts.rendering._pointFocusAlpha === 'function'
      ) {
        const focusActual = parts.rendering._pointFocusAlpha(noradId);
        if (Math.abs(focusActual - (rec.written?.focus ?? 1)) > 0.002) {
          return false;
        }
      }
    }
    return true;
  }

  function _itemNeedsUpsert(prev, next) {
    if (!prev?.written) return true;
    const w = prev.written;
    if (
      w.ref !== next.image ||
      w.show !== next.show ||
      w.disableDepthTest !== next.disableDepthTest ||
      Math.abs(w.sizePx - next.size[0]) > 0.05 ||
      Math.abs(w.alpha - next.alpha) > 0.002 ||
      Math.abs((w.focus ?? 1) - (next.focus ?? 1)) > 0.002 ||
      angleDiffDeg(w.courseDeg, next.course) > 0.05 ||
      colorChanged(w.color, next.color) ||
      vecChanged(w.pos, next.pos, 1e-2)
    ) {
      return true;
    }
    return false;
  }

  /**
   * Per-frame update called from `rendering._tickAfterFrame()`.
   * Admits prioritized satellites into the GPU view-sheet icon set, declutters
   * nearby sprites, drives smooth distance + wall-clock dissolves, and keeps
   * dots and the tracked hollow ring synchronized.
   */
  function _updateViewSprites(nowWallMs = Date.now()) {
    if (!iconSet) return;
    if (!layerState._enabled || !layerState._params.showPoints || !shown) {
      if (active.size || issSpritePx !== null) _clearSprites();
      return;
    }
    const viewer = layerState._viewer;
    const pose = findCamera(viewer)?.pose?.() ?? null;
    const eye = pose?.position ?? null;
    if (!eye) return;
    const canvas = canvasOf(viewer);
    const viewportWidth = Number(canvas?.clientWidth) || 0;
    const viewportHeight = Number(canvas?.clientHeight) || 0;
    const worldMs = layerState.now();
    const trackedNorad = layerState._trackedNorad;
    const trackedState =
      trackedNorad !== null
        ? (parts.rendering?._trackedDotState?.() ?? null)
        : null;
    const trackedPos =
      trackedNorad !== null
        ? (trackedState?.pos ??
          layerState._trackedFrameCartesian ??
          parts.rendering._pointPosition(trackedNorad))
        : null;
    const cockpitHeld = Boolean(parts.cockpit?._cockpitHeld?.());
    const irBoost = visionIrBoost || Boolean(services.display?.()?.irBoost);

    // Stations currently owned by their ready 3D GLB models (`_visualPosition` non-null).
    const stationGlbActive = new Set();
    let glbMask = 0;
    const stationModels = parts.stationModels ?? [];
    for (let i = 0; i < stationModels.length; i++) {
      const model = stationModels[i];
      if (model._visualPosition?.()) {
        stationGlbActive.add(model.norad);
        glbMask |= 1 << i;
      }
    }

    const sig = {
      worldMs,
      ex: eye.x,
      ey: eye.y,
      ez: eye.z,
      dx: pose.direction?.x ?? 0,
      dy: pose.direction?.y ?? 0,
      dz: pose.direction?.z ?? 0,
      ux: pose.up?.x ?? 0,
      uy: pose.up?.y ?? 0,
      uz: pose.up?.z ?? 0,
      fovy: pose.fovy ?? 0,
      aspect: pose.aspectRatio ?? 0,
      vw: viewportWidth,
      vh: viewportHeight,
      trackedNorad,
      tx: trackedPos?.x ?? 0,
      ty: trackedPos?.y ?? 0,
      tz: trackedPos?.z ?? 0,
      trackedAtMs: trackedState?.atMs ?? layerState._trackedFrameGeo?.atMs ?? 0,
      cockpitHeld,
      cockpitHiddenSize: layerState._cockpitHiddenPoints?.size ?? 0,
      dockedCount: layerState._dockedCompanions?.size ?? 0,
      trackedDockedToStation: layerState._trackedDockedToStation ?? null,
      irBoost,
      catalogRev: layerState._catalogRevision ?? 0,
      catalogSize: layerState._catalog.size,
      pointsSize: layerState._points?.size ?? 0,
      lastProp: layerState._lastPropagation ?? 0,
      lastReckonMs: Number.isFinite(layerState._lastReckonMs)
        ? layerState._lastReckonMs
        : worldMs,
      activeFocusCount: layerState._activeFocusCount ?? 0,
      classSig: _classVisibilitySig(),
      spotlightRev: getSpotlightRevision(),
      glbMask,
      payloadReachM: payloadReachM(),
    };
    if (_stationaryCheck(sig)) return;

    const query = findQuery(viewer);
    const tanHalfFovy =
      pose.fovy > 0 && viewportHeight > 0 ? Math.tan(pose.fovy / 2) : 0;
    const gmst = gstime(new Date(worldMs));

    // When a docked companion (not the station itself) is tracked while the
    // station GLB is absent/loading/out-of-range, suppress the overlapping
    // station sprite so only the single tracked sprite + ring draws and picks.
    const suppressedStations = new Set();
    if (trackedNorad !== null && !cockpitHeld) {
      for (const st of STATIONS) {
        if (trackedNorad === st.norad) continue;
        const stDotPos = parts.rendering._pointPosition(st.norad);
        const model = modelFor(parts, st.norad);
        const dockedHere =
          layerState._trackedDockedToStation === st.norad ||
          Boolean(layerState._dockedCompanions?.has(st.norad)) ||
          Boolean(model?._trackedOnStation?.()) ||
          Boolean(
            trackedPos &&
            stDotPos &&
            distance(trackedPos, stDotPos) <= ISS_COMPANION_RADIUS_M,
          );
        if (dockedHere) suppressedStations.add(st.norad);
      }
    }

    // Gather eligible candidates across priority tiers:
    // 1 = tracked, 2 = stations (ISS / Tiangong), 4 = nearby payloads & dense.
    const activeStationPositions = [];
    const candidates = [];
    // forEach, not for...of: an iterator gives a new result each step (and
    // an entry a new array), garbage every frame.
    const catalog = layerState._catalog;
    // The eye's numbers, read once. A renderer that keeps each dot's position
    // as numbers may offer `_pointXYZ(noradId)`: [x, y, z], the same position
    // `_pointPosition` gives this frame, not an older or rounded copy. The
    // distance is then the same sum `distance` takes. When it offers none,
    // or any coordinate is not finite, `distance` measures.
    const eyeX = eye.x;
    const eyeY = eye.y;
    const eyeZ = eye.z;
    catalog.forEach((sat, noradId) => {
      const isTracked = noradId === trackedNorad;
      if (isTracked && cockpitHeld) return;
      const isStation = STATION_NORAD_SET.has(noradId);
      const dotPos = isTracked
        ? trackedPos
        : parts.rendering._pointPosition(noradId);
      if (!dotPos) return;
      const xyz = isTracked ? null : parts.rendering._pointXYZ?.(noradId);
      let distM;
      if (
        xyz &&
        Number.isFinite(xyz[0]) &&
        Number.isFinite(xyz[1]) &&
        Number.isFinite(xyz[2])
      ) {
        const x = eyeX - xyz[0],
          y = eyeY - xyz[1],
          z = eyeZ - xyz[2];
        distM = Math.sqrt(x * x + y * y + z * z);
      } else distM = distance(eye, dotPos);

      // Cheap range reject first: the checks after it are pure and only drop
      // more, so the order changes nothing drawn.
      if (!isTracked) {
        if (isStation) {
          if (distM >= STATION_SPRITE_MAX_M) return;
        } else if (sat.satelliteClass === 'starlink') {
          if (distM >= NEARBY_STARLINK_MAX_M) return;
        } else if (sat.satelliteClass === 'debris') {
          if (distM >= NEARBY_DEBRIS_MAX_M) return;
        } else if (distM >= payloadReachM()) {
          return;
        }
      }
      if (!isTracked && !parts.controls._classVisible(noradId)) return;
      if (!isTracked && layerState._cockpitHiddenPoints?.has(noradId)) return;
      if (isStation && suppressedStations.has(noradId)) return;

      // Station GLB takes over once ready for both the station and any docked
      // companion (including when tracked).
      const owningModel = modelFor(parts, noradId);
      if (owningModel && stationGlbActive.has(owningModel.norad)) return;

      if (!isTracked) {
        const satRecord =
          typeof parts.controls?._spotlightRecord === 'function'
            ? parts.controls._spotlightRecord(noradId, dotPos)
            : sat;
        if (isSpotlightHidden('satellites', noradId, satRecord)) return;
      }

      const distWeight = weightOf({
        noradId,
        satelliteClass: sat.satelliteClass,
        distanceM: distM,
        tracked: isTracked,
      });
      if (distWeight <= 0.001) return;

      if (isStation) {
        activeStationPositions.push({ noradId, pos: dotPos });
      }

      const wasActiveIn = active.get(noradId)?.dissolve?.direction === 'in';
      candidates.push({
        noradId,
        sat,
        isTracked,
        isStation,
        priority: isTracked ? 1 : isStation ? 2 : 4,
        distM,
        sortDist: wasActiveIn ? distM * HYSTERESIS_SORT_DIST_RATIO : distM,
        wasActiveIn,
        distWeight,
        dotPos,
      });
    });

    // Suppress docked companions inside an active station's sprite band (or GLB).
    const filtered = candidates.filter((c) => {
      if (c.isStation || c.isTracked) return true;
      if (modelFor(parts, c.noradId)?._standsInFor?.(c.noradId)) return false;
      for (const st of activeStationPositions) {
        if (distance(c.dotPos, st.pos) <= ISS_COMPANION_RADIUS_M) return false;
      }
      return true;
    });

    // Sort by (priority asc, hysteresis-adjusted distanceM asc) for deterministic
    // declutter and budget admission.
    filtered.sort(
      (a, b) =>
        a.priority - b.priority ||
        a.sortDist - b.sortDist ||
        a.noradId - b.noradId,
    );

    const accepted = new Map();
    const acceptedScreens = [];
    let nearbyCount = 0;
    const hasProject = typeof query?.project === 'function';
    const hasOcclusion = typeof query?.isOccluded === 'function';

    for (const c of filtered) {
      if (c.priority >= 4 && nearbyCount >= NEARBY_SPRITE_BUDGET) continue;
      // Sample current world-time position before admitting so a seek or stale
      // cached dot can never admit a distant satellite or reserve a budget slot.
      const sampled = _sampleState(
        c.noradId,
        c.sat,
        worldMs,
        gmst,
        c.isStation,
        c.isTracked,
        trackedState,
      );
      if (!sampled) continue;
      const actualDistM = distance(eye, sampled.pos);
      const actualDistWeight = weightOf({
        noradId: c.noradId,
        satelliteClass: c.sat.satelliteClass,
        distanceM: actualDistM,
        tracked: c.isTracked,
      });
      if (actualDistWeight <= 0.001) continue;

      const occluded = hasOcclusion
        ? Boolean(query.isOccluded(sampled.pos))
        : false;
      if (c.priority >= 4 && occluded) continue;

      const screen = hasProject ? query.project(sampled.pos) : null;
      if (c.priority >= 4 && hasProject) {
        // Off-camera / behind-globe / out-of-viewport candidates never consume
        // any of the 48 visible nearby slots.
        if (
          !screen ||
          !Number.isFinite(screen.x) ||
          !Number.isFinite(screen.y)
        ) {
          continue;
        }
        if (
          viewportWidth > 0 &&
          (screen.x < -MAX_SPRITE_PX ||
            screen.x > viewportWidth + MAX_SPRITE_PX)
        ) {
          continue;
        }
        if (
          viewportHeight > 0 &&
          (screen.y < -MAX_SPRITE_PX ||
            screen.y > viewportHeight + MAX_SPRITE_PX)
        ) {
          continue;
        }
      }
      if (c.priority >= 4 && screen) {
        const reqPx = c.wasActiveIn
          ? SPRITE_DECLUTTER_PX * HYSTERESIS_DECLUTTER_RATIO
          : SPRITE_DECLUTTER_PX;
        const reqSq = reqPx * reqPx;
        let crowded = false;
        for (let i = 0; i < acceptedScreens.length; i++) {
          const dx = screen.x - acceptedScreens[i].x;
          const dy = screen.y - acceptedScreens[i].y;
          if (dx * dx + dy * dy < reqSq) {
            crowded = true;
            break;
          }
        }
        if (crowded) continue;
      }
      c.sampled = sampled;
      c.distM = actualDistM;
      c.distWeight = actualDistWeight;
      accepted.set(c.noradId, c);
      if (
        !occluded &&
        screen &&
        Number.isFinite(screen.x) &&
        Number.isFinite(screen.y)
      ) {
        acceptedScreens.push(screen);
      }
      if (c.priority >= 4) nearbyCount += 1;
    }

    const upserts = [];
    const removals = [];
    let anyDissolving = false;
    let nextIssSpritePx = null;
    let trackedRingSpec = null;

    // 1. Update accepted sprites (entering or holding).
    for (const [noradId, c] of accepted) {
      const sampled = c.sampled;
      const subject = satelliteViewSubject({
        noradId,
        satelliteClass: c.sat.satelliteClass,
        name: c.sat.name,
        satcat: c.sat.satcat,
      });
      const ref = satelliteViewRef(subject);
      if (!ref) continue;

      const style = parts.controls._pointStyleFor(noradId, c.sat.group);
      const dotDrawnPx = c.isTracked
        ? TRACKED_DOT_BASE_PX
        : pointDrawnPx(style.pixelSize || 6, c.distM);
      const mpp =
        tanHalfFovy > 0 && c.distM > 0
          ? (2 * c.distM * tanHalfFovy) / viewportHeight
          : Number.NaN;
      const sizePx = satelliteSpriteSizePx({
        subject,
        distanceM: c.distM,
        tracked: c.isTracked,
        mpp,
        dotDrawnPx,
        isStation: c.isStation,
      });
      const color = satelliteSpriteColor({
        noradId,
        baseColor: style.color,
        satelliteClass: c.sat.satelliteClass,
        distanceM: c.distM,
        tracked: c.isTracked,
        irBoost,
      });

      const prev = active.get(noradId);
      const durationMs = c.isStation
        ? STATION_HANDOFF_DISSOLVE_MS
        : BUDGET_DISSOLVE_MS;
      // Returning from an active 3D GLB (zooming out past 1,500 km): seed at
      // full opacity immediately so there is never a blank handoff frame.
      const returningFromGlb =
        !prev &&
        c.isStation &&
        prevGlbActive.has(noradId) &&
        !stationGlbActive.has(noradId);
      const dissolve = returningFromGlb
        ? {
            direction: 'in',
            startedAtMs: nowWallMs - durationMs,
            durationMs,
            alpha: 1,
            done: true,
          }
        : advanceDissolveTrack(
            prev?.dissolve ?? null,
            true,
            durationMs,
            nowWallMs,
            prev ? prev.lastAlpha : null,
          );
      if (!dissolve.done) anyDissolving = true;
      const spriteAlpha = Math.min(c.distWeight, dissolve.alpha);
      const focusFactor = c.isTracked
        ? 1
        : (parts.rendering?._pointFocusAlpha?.(noradId) ?? 1);

      // Keep nearby dots and stations in crossfade synced with sprite position.
      if (!c.isTracked) {
        if (c.isStation && c.distWeight < 0.999) {
          parts.rendering._movePoint?.(noradId, sampled.pos);
        }
        parts.rendering._setPointAlpha?.(noradId, clamp01(1 - spriteAlpha));
      } else {
        // Crossfade tracked dot fill alpha and expand its ring smoothly as the
        // sprite dissolves in; on stations approaching their 1,500 km 3D GLB
        // takeover, also fade the white ring out across [2,000 → 1,500 km].
        const outlineAlpha = c.isStation
          ? smoothstep(
              ISS_MODEL_MAX_DISTANCE_M,
              STATION_RING_FADE_FAR_M,
              c.distM,
            )
          : 1;
        trackedRingSpec = {
          pixelSize: Math.round(
            TRACKED_DOT_BASE_PX +
              (sizePx + 6 - TRACKED_DOT_BASE_PX) * spriteAlpha,
          ),
          fillAlpha: clamp01(1 - spriteAlpha),
          outlineAlpha,
        };
      }

      if (noradId === ISS_NORAD && spriteAlpha > 0.05) {
        nextIssSpritePx = sizePx;
      }

      const item = {
        id: String(noradId),
        pos: sampled.pos,
        image: ref,
        size: [sizePx, sizePx],
        scale: 1,
        alpha: spriteAlpha,
        color,
        focus: focusFactor,
        rotationMode: 'course',
        course: sampled.courseDeg,
        motion: { kind: 'hold', courseDeg: sampled.courseDeg },
        pickProxy: { size: [sizePx, sizePx] },
        disableDepthTest: c.isTracked ? Number.POSITIVE_INFINITY : 0,
        show: spriteAlpha > 0.005,
        meta: { noradId },
      };
      const needsWrite = _itemNeedsUpsert(prev, item);
      const written = needsWrite
        ? {
            ref,
            pos: { x: sampled.pos.x, y: sampled.pos.y, z: sampled.pos.z },
            sizePx,
            alpha: spriteAlpha,
            focus: focusFactor,
            color,
            courseDeg: sampled.courseDeg,
            disableDepthTest: item.disableDepthTest,
            show: item.show,
          }
        : prev.written;
      const rawDotPos = parts.rendering._pointPosition(noradId);
      active.set(noradId, {
        noradId,
        isStation: c.isStation,
        isTracked: c.isTracked,
        subject,
        ref,
        sizePx,
        color,
        dissolve,
        lastAlpha: spriteAlpha,
        lastWorldMs: worldMs,
        lastPos: sampled.pos,
        lastDotPos: rawDotPos
          ? { x: rawDotPos.x, y: rawDotPos.y, z: rawDotPos.z }
          : null,
        lastCourseDeg: sampled.courseDeg,
        written,
      });
      if (needsWrite) upserts.push(item);
    }

    // 2. Smoothly dissolve out sprites that just dropped (budget / GLB / range),
    // seeding exit alpha from `prev.lastAlpha` so range-edge exits never flash.
    for (const [noradId, prev] of [...active]) {
      if (accepted.has(noradId)) continue;
      const sat = layerState._catalog.get(noradId);
      const owningModel = modelFor(parts, noradId);
      const timeJumped =
        prev.lastWorldMs !== undefined &&
        Math.abs(worldMs - prev.lastWorldMs) > 5_000;
      const hideImmediate =
        !sat ||
        timeJumped ||
        prev.lastAlpha <= 0.005 ||
        (noradId === trackedNorad && cockpitHeld) ||
        layerState._cockpitHiddenPoints?.has(noradId) ||
        (noradId !== trackedNorad && !parts.controls._classVisible(noradId)) ||
        (noradId !== trackedNorad &&
          isSpotlightHidden(
            'satellites',
            noradId,
            typeof parts.controls?._spotlightRecord === 'function'
              ? parts.controls._spotlightRecord(
                  noradId,
                  parts.rendering._pointPosition(noradId),
                )
              : sat,
          )) ||
        (prev.isStation && suppressedStations.has(noradId)) ||
        (!prev.isStation &&
          Boolean(owningModel) &&
          stationGlbActive.has(owningModel.norad));
      const glbOwns =
        Boolean(owningModel) && stationGlbActive.has(owningModel.norad);
      if (hideImmediate) {
        active.delete(noradId);
        removals.push(String(noradId));
        parts.rendering._setPointAlpha?.(noradId, glbOwns ? 0 : 1);
        continue;
      }
      const durationMs = prev.isStation
        ? STATION_HANDOFF_DISSOLVE_MS
        : BUDGET_DISSOLVE_MS;
      const dissolve = advanceDissolveTrack(
        prev.dissolve,
        false,
        durationMs,
        nowWallMs,
        prev.lastAlpha,
      );
      const exitAlpha = Math.min(dissolve.alpha, prev.lastAlpha);
      if (dissolve.done || exitAlpha <= 0.005) {
        active.delete(noradId);
        removals.push(String(noradId));
        parts.rendering._setPointAlpha?.(noradId, glbOwns ? 0 : 1);
        continue;
      }
      anyDissolving = true;
      const isTrackedNow = noradId === trackedNorad;
      const sampled = _sampleState(
        noradId,
        sat,
        worldMs,
        gmst,
        prev.isStation,
        isTrackedNow,
        trackedState,
      );
      const pos = sampled?.pos ?? prev.lastPos;
      const courseDeg = sampled?.courseDeg ?? prev.lastCourseDeg;
      const focusFactor = isTrackedNow
        ? 1
        : (parts.rendering?._pointFocusAlpha?.(noradId) ?? 1);
      if (!isTrackedNow && !glbOwns) {
        parts.rendering._setPointAlpha?.(noradId, clamp01(1 - exitAlpha));
      } else if (glbOwns) {
        parts.rendering._setPointAlpha?.(noradId, 0);
      }
      if (isTrackedNow && !glbOwns) {
        trackedRingSpec = {
          pixelSize: Math.round(
            TRACKED_DOT_BASE_PX +
              (prev.sizePx + 6 - TRACKED_DOT_BASE_PX) * exitAlpha,
          ),
          fillAlpha: clamp01(1 - exitAlpha),
          outlineAlpha: 1,
        };
      }
      if (noradId === ISS_NORAD && exitAlpha > 0.05) {
        nextIssSpritePx = prev.sizePx;
      }
      const rawDotPos = parts.rendering._pointPosition(noradId);
      const item = {
        id: String(noradId),
        pos,
        image: prev.ref,
        size: [prev.sizePx, prev.sizePx],
        scale: 1,
        alpha: exitAlpha,
        color: prev.color,
        focus: focusFactor,
        rotationMode: 'course',
        course: courseDeg,
        motion: { kind: 'hold', courseDeg },
        pickProxy: { size: [prev.sizePx, prev.sizePx] },
        disableDepthTest:
          isTrackedNow || (prev.isStation && glbOwns)
            ? Number.POSITIVE_INFINITY
            : 0,
        show: true,
        meta: { noradId },
      };
      prev.dissolve = dissolve;
      prev.lastAlpha = exitAlpha;
      prev.lastWorldMs = worldMs;
      prev.lastPos = pos;
      prev.lastDotPos = rawDotPos
        ? { x: rawDotPos.x, y: rawDotPos.y, z: rawDotPos.z }
        : null;
      prev.lastCourseDeg = courseDeg;
      prev.written = {
        ref: prev.ref,
        pos: { x: pos.x, y: pos.y, z: pos.z },
        sizePx: prev.sizePx,
        alpha: exitAlpha,
        focus: focusFactor,
        color: prev.color,
        courseDeg,
        disableDepthTest: item.disableDepthTest,
        show: true,
      };
      upserts.push(item);
    }

    // Keep dots suppressed for every station whose 3D GLB is active (preventing
    // any red-dot flash across the 1,500 km handoff), and restore dots for any
    // station that left GLB ownership without re-entering the sprite band.
    for (const noradId of stationGlbActive) {
      parts.rendering._setPointAlpha?.(noradId, 0);
    }
    for (const noradId of prevGlbActive) {
      if (!stationGlbActive.has(noradId) && !active.has(noradId)) {
        parts.rendering._setPointAlpha?.(noradId, 1);
      }
    }
    prevGlbActive.clear();
    for (const noradId of stationGlbActive) prevGlbActive.add(noradId);

    // While a station's 3D GLB owns the tracked satellite (station or docked
    // companion), keep the tracked dot fully transparent rather than restoring
    // the solid dot.
    if (trackedRingSpec === null && trackedNorad !== null) {
      const trackedModel = modelFor(parts, trackedNorad);
      if (trackedModel && stationGlbActive.has(trackedModel.norad)) {
        trackedRingSpec = {
          pixelSize: TRACKED_DOT_BASE_PX,
          fillAlpha: 0,
          outlineAlpha: 0,
        };
      }
    }

    parts.rendering._setTrackedDotRing?.(trackedRingSpec);
    issSpritePx = nextIssSpritePx;
    const nextIssGapPx = issSpritePx
      ? Math.round(issSpritePx / 2 + 4)
      : DEFAULT_ISS_LABEL_GAP_PX;
    if (nextIssGapPx !== lastIssGapPx) {
      lastIssGapPx = nextIssGapPx;
      parts.labels?._syncIssOverlay?.();
    }

    lastSig = sig;
    hadDissolving = anyDissolving;

    if (removals.length) iconSet.remove(removals);
    if (upserts.length) iconSet.upsert(upserts);
    if (anyDissolving) {
      findFrame(viewer)?.requestRender('satellites:view-sprites-dissolve');
    }
  }

  return {
    _attach,
    _detach,
    _setShown,
    _destroy,
    _hitSpriteId,
    _issSpritePx,
    _spritePx,
    _stationHandoff,
    _cardClearPx,
    _followMinRangeM,
    _updateViewSprites,
    _activeCountForTest: () => active.size,
  };
}
