import { eciToGeodetic, gstime, propagate } from 'satellite.js';
import {
  registerSatelliteViews,
  SATELLITE_SUBJECT_BASE_PX,
  SATELLITE_VIEWS,
  satelliteViewMeta,
  satelliteViewRef,
  satelliteViewSubject,
} from '../../data/satelliteViews.js';
import {
  getSpotlightRevision,
  isSpotlightHidden,
} from '../../data/spotlight.js';
import { fromRadiansInto } from '../../geo/ellipsoid.js';
import {
  distance,
  hypot2,
  hypot3,
  smoothstep,
  vec,
  Vec3,
} from '../../geo/vector.js';
import {
  canvasOf,
  drawOf,
  findCamera,
  findFrame,
  findQuery,
  rendererOf,
} from '../../render/rendererOf.js';
import { reckonEarthFixed } from './motion.js';
import {
  ISS_COMPANION_RADIUS_M,
  ISS_MODEL_MAX_DISTANCE_M,
  ISS_NORAD,
  ORBIT_RECKON_LIMIT_MS,
  STATIONS,
} from './policy.js';
import { pointInto } from './pointInto.js';
import { modelFor } from './stationModels.js';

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
/** Share of its reach a payload comes inside before its sprite is drawn. */
const PAYLOAD_ENTER_RATIO = 0.94;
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
/**
 * The same ids as an array, for the scan: two ids compared one by one cost
 * less than a set lookup made for every catalog entry.
 */
const STATION_NORADS = Object.freeze(STATIONS.map((s) => s.norad));
/** Read when the layer has no station models. */
const NO_STATION_MODELS = Object.freeze([]);

let instances = 0;

function clamp01(x) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothMax(a, b, k = SMOOTH_MAX_K_PX) {
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.max(a, b) + (h * h) / (4 * k);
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
 * Whether the horizon in `h` (the query's `horizonInto`) hides the point `p`:
 * the renderer's `isOccludedAt`, its sums in its order.
 */
function hiddenByHorizon(h, p) {
  const tx = p.x * h[0] - h[3];
  const ty = p.y * h[1] - h[4];
  const tz = p.z * h[2] - h[5];
  const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
  const limb = h[6];
  return limb < 0
    ? dot > 0
    : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb;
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
  return velocityCourseDeg(
    positionEcef.x,
    positionEcef.y,
    positionEcef.z,
    velocityEcefAxes.x,
    velocityEcefAxes.y,
    velocityEcefAxes.z,
  );
}

/**
 * `satelliteVelocityCourseDeg` from the position's and velocity's numbers,
 * allocating nothing: `stationFlightAxes`' unit vectors and crosses
 * (stationModel.js), then the course, each step the same arithmetic in the
 * same order, so the answer is the same to the bit.
 */
function velocityCourseDeg(px, py, pz, vx, vy, vz) {
  // stationFlightAxes: z = unit(r), y = unit(r × v), x = y × z.
  const rn = hypot3(px, py, pz);
  if (!(rn > 0)) return 0;
  const zx = px / rn;
  const zy = py / rn;
  const zz = pz / rn;
  const cx = py * vz - pz * vy;
  const cy = pz * vx - px * vz;
  const cz = px * vy - py * vx;
  const cn = hypot3(cx, cy, cz);
  if (!(cn > 0)) return 0;
  const yx = cx / cn;
  const yy = cy / cn;
  const yz = cz / cn;
  const fx = yy * zz - yz * zy;
  const fy = yz * zx - yx * zz;
  const fz = yx * zy - yy * zx;
  // Local east & north as `IconSetPrimitive` constructs them on the ellipsoid.
  const hx = -py;
  const hy = px;
  const hLen = hypot2(hx, hy);
  const ex = hLen > 1 ? hx / hLen : 0;
  const ey = hLen > 1 ? hy / hLen : 1;
  const ez = 0;
  // north = cross(up, east), up being z
  const nx = zy * ez - zz * ey;
  const ny = zz * ex - zx * ez;
  const nz = zx * ey - zy * ex;
  const sinC = fx * ex + fy * ey + fz * ez;
  const cosC = fx * nx + fy * ny + fz * nz;
  if (!(hypot2(sinC, cosC) > 1e-8)) return 0;
  return ((((Math.atan2(sinC, cosC) * 180) / Math.PI) % 360) + 360) % 360;
}

/**
 * The course of an inertial (TEME) velocity at an Earth-fixed position:
 * `satelliteVelocityCourseDeg(position, temeToEcefAxes(velocity, gmst))`
 * with `cos`, `sin` the sidereal angle's, allocating nothing.
 */
function temeCourseDeg(px, py, pz, tx, ty, tz, cos, sin) {
  return velocityCourseDeg(
    px,
    py,
    pz,
    cos * tx + sin * ty,
    -sin * tx + cos * ty,
    tz,
  );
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
 * `_stationHandoff`'s answer for a station, made once: its size comes from
 * the frozen views manifest alone, and it is asked for every frame.
 * @type {Map<number, Readonly<{px: number, ownsDots: true}>>}
 */
const stationHandoffs = new Map();

/** The handoff for the station `noradId`: `{px, ownsDots: true}`, frozen. */
function stationHandoffOf(noradId) {
  let handoff = stationHandoffs.get(noradId);
  if (!handoff) {
    handoff = Object.freeze({
      px: stationHandoffModelPx(noradId),
      ownsDots: true,
    });
    stationHandoffs.set(noradId, handoff);
  }
  return handoff;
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
  return spriteSizePx(subject, distanceM, tracked, mpp, dotDrawnPx, isStation);
}

/** `satelliteSpriteSizePx` with its inputs as arguments. */
function spriteSizePx(subject, distanceM, tracked, mpp, dotDrawnPx, isStation) {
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
  const out = [0, 0, 0, 0];
  spriteColorInto(noradId, baseColor, satelliteClass, tracked, irBoost, out);
  return out;
}

/** `satelliteSpriteColor`'s four numbers written into `out`. */
function spriteColorInto(
  noradId,
  baseColor,
  satelliteClass,
  tracked,
  irBoost,
  out,
) {
  if (irBoost) {
    out[0] = 1;
    out[1] = 1;
    out[2] = 1;
    out[3] = 1;
    return;
  }
  if (noradId === ISS_NORAD) {
    out[0] = STATION_CREAM[0];
    out[1] = STATION_CREAM[1];
    out[2] = STATION_CREAM[2];
    out[3] = 1;
    return;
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
  out[0] = r;
  out[1] = g;
  out[2] = b;
  out[3] = 1;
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
  return spriteDistanceWeight(noradId, satelliteClass, distanceM, tracked);
}

/** `satelliteSpriteDistanceWeight` with its inputs as arguments. */
function spriteDistanceWeight(noradId, satelliteClass, distanceM, tracked) {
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
  const out = {
    direction: 'in',
    startedAtMs: 0,
    durationMs: 0,
    alpha: 0,
    done: false,
  };
  advanceDissolveInto(
    track,
    wantIn,
    durationMs,
    nowWallMs,
    startAlphaOverride,
    out,
  );
  return out;
}

/** A dissolve track (`advanceDissolveTrack`), of a shape its own. */
class DissolveTrack {
  constructor() {
    this.direction = 'in';
    this.startedAtMs = 0;
    this.durationMs = 0;
    this.alpha = 0;
    this.done = false;
  }
}

/**
 * `advanceDissolveTrack` written into `out`, which may be `track` itself:
 * everything is read from `track` before anything is written.
 */
function advanceDissolveInto(
  track,
  wantIn,
  durationMs,
  nowWallMs,
  startAlphaOverride,
  out,
) {
  const dir = wantIn ? 'in' : 'out';
  if (!track) {
    out.direction = dir;
    out.startedAtMs = nowWallMs;
    out.durationMs = durationMs;
    out.alpha = wantIn ? 0 : 1;
    out.done = false;
    return;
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
    out.direction = dir;
    out.startedAtMs = startedAtMs;
    out.durationMs = durationMs;
    out.alpha = alpha;
    out.done = dir === 'in' ? alpha >= 0.999 : alpha <= 0.001;
    return;
  }
  const startedAtMs = track.startedAtMs;
  const trackDurationMs = track.durationMs;
  out.direction = dir;
  out.startedAtMs = startedAtMs;
  out.durationMs = trackDurationMs;
  out.alpha = currentAlpha;
  out.done = dir === 'in' ? currentAlpha >= 0.999 : currentAlpha <= 0.001;
}

/**
 * A satellite the scan considers on a frame: pooled, rewritten every frame,
 * with where the scan sampled it (`pos`, `courseDeg`) once it is admitted.
 */
class SpriteCandidate {
  constructor() {
    this.noradId = 0;
    this.isTracked = false;
    this.isStation = false;
    this.priority = 0;
    this.distM = 0;
    this.sortDist = 0;
    this.wasActiveIn = false;
    this.distWeight = 0;
    /** Its dot where the scan read it, a copy of its own. */
    this.dotPos = vec();
    this.pos = new Vec3();
    this.courseDeg = 0;
  }
}

/**
 * One drawn sprite: what it was drawn with last frame, and what the icon set
 * was last given for it (`written*`). Made when the sprite enters, changed
 * in place while it stays.
 */
class SpriteRecord {
  constructor(noradId) {
    this.noradId = noradId;
    this.isStation = false;
    this.isTracked = false;
    this.subject = null;
    /** What `subject` was read from (`_subjectOf`); `subjectKept` false when it may not be kept. */
    this.subjectKept = false;
    this.subjectClass = undefined;
    this.subjectName = undefined;
    this.subjectObjectType = undefined;
    this.ref = null;
    this.sizePx = 0;
    this.color = new Float64Array(4);
    this.dissolve = new DissolveTrack();
    this.lastAlpha = 0;
    this.lastWorldMs = 0;
    this.lastPos = new Vec3();
    /** The dot's position after the last update, or none (`hasLastDotPos`). */
    this.hasLastDotPos = false;
    this.lastDotPos = new Vec3();
    this.lastCourseDeg = 0;
    /** The update that last admitted it (`frameStamp`). */
    this.acceptedStamp = -1;
    this.writtenRef = null;
    this.writtenPos = new Vec3();
    this.writtenSizePx = 0;
    this.writtenAlpha = 0;
    this.writtenFocus = 1;
    this.writtenColor = new Float64Array(4);
    this.writtenCourseDeg = 0;
    this.writtenDisableDepthTest = 0;
    this.writtenShow = false;
  }
}

/**
 * What the stationary gate compares between updates: two of them, swapped
 * each update, so no update makes one.
 */
class ViewSignature {
  constructor() {
    this.ex = 0;
    this.ey = 0;
    this.ez = 0;
    this.dx = 0;
    this.dy = 0;
    this.dz = 0;
    this.ux = 0;
    this.uy = 0;
    this.uz = 0;
    this.fovy = 0;
    this.aspect = 0;
    this.vw = 0;
    this.vh = 0;
    this.trackedNorad = null;
    this.tx = 0;
    this.ty = 0;
    this.tz = 0;
    this.trackedAtMs = 0;
    this.cockpitHeld = false;
    this.cockpitHiddenSize = 0;
    this.dockedCount = 0;
    this.trackedDockedToStation = null;
    this.irBoost = false;
    this.catalogRev = 0;
    this.catalogSize = 0;
    this.pointsSize = 0;
    this.lastProp = 0;
    this.lastReckonMs = 0;
    this.activeFocusCount = 0;
    /** The catalog mode, and the shown classes as a bit mask (null when no classes are given; -1 until the first update). */
    this.classMode = '';
    this.classMask = -1;
    this.spotlightRev = 0;
    this.glbMask = 0;
    this.payloadReachM = NEARBY_PAYLOAD_MAX_M;
  }
}

/**
 * Admission order: priority, then hysteresis-adjusted distance, then NORAD
 * id. Over the candidates of one update this is a strict total order: the
 * ids are a Map's keys, so no two are equal; every candidate but the one
 * tracked (priority 1, alone in its tier) has a finite distance (its
 * distance weight is above zero only then), so the differences compare as
 * the numbers do. Any correct sort therefore puts them in one order, the
 * order `Array.prototype.sort` gave with this comparator.
 */
function candidateOrder(a, b) {
  return (
    a.priority - b.priority || a.sortDist - b.sortDist || a.noradId - b.noradId
  );
}

/** Insertion-sorted run length of `sortCandidates`. */
const SORT_RUN = 16;

/**
 * Sort `list[0, n)` by `candidateOrder`, stably: insertion-sorted runs, then
 * bottom-up merges through `tmp` (grown to `n` on first need, then reused).
 */
function sortCandidates(list, n, tmp) {
  for (let lo = 0; lo < n; lo += SORT_RUN) {
    const hi = lo + SORT_RUN < n ? lo + SORT_RUN : n;
    for (let i = lo + 1; i < hi; i++) {
      const c = list[i];
      let j = i - 1;
      while (j >= lo && candidateOrder(list[j], c) > 0) {
        list[j + 1] = list[j];
        j--;
      }
      list[j + 1] = c;
    }
  }
  let from = list;
  let to = tmp;
  for (let width = SORT_RUN; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = lo + width < n ? lo + width : n;
      const hi = lo + 2 * width < n ? lo + 2 * width : n;
      let i = lo;
      let j = mid;
      let k = lo;
      while (i < mid && j < hi)
        to[k++] = candidateOrder(from[j], from[i]) < 0 ? from[j++] : from[i++];
      while (i < mid) to[k++] = from[i++];
      while (j < hi) to[k++] = from[j++];
    }
    const swap = from;
    from = to;
    to = swap;
  }
  if (from !== list) for (let i = 0; i < n; i++) list[i] = from[i];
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
  /** Active sprite records (`SpriteRecord`) by NORAD id. */
  const active = new Map();
  /**
   * Stations whose 3D GLB is active this update (`glbNorads[0, glbCount)`)
   * and was on the previous one (`prevGlbNorads[0, prevGlbCount)`), each in
   * station model order without repeats: for seamless zoom-out & dot
   * suppression. Arrays swapped each update, not sets made each update.
   */
  let glbNorads = [];
  let glbCount = 0;
  let prevGlbNorads = [];
  let prevGlbCount = 0;
  /** Cached per-frame ISS sprite CSS px (for persistent ambient label gap). */
  let issSpritePx = null;
  let lastIssGapPx = DEFAULT_ISS_LABEL_GAP_PX;
  /** Active post-FX IR boost state driven by `gev:style-change` / `gev:vision-change`. */
  let visionIrBoost = false;
  let cockpitVisionActive = false;
  const styleListeners = [];
  /** Cached 1-entry tracked SGP4 course fallback when `orbitSample` is absent/stale. */
  let trackedCourseValid = false;
  let trackedCourseNorad = 0;
  let trackedCourseAtMs = 0;
  let trackedCourseDeg = 0;
  /**
   * Stationary dirty-gate signature from the last completed update
   * (`lastSig`, valid while `lastSigValid`), and the one being taken.
   */
  let lastSig = new ViewSignature();
  let nextSig = new ViewSignature();
  let lastSigValid = false;
  let hadDissolving = false;

  /** The date SGP4 and the sidereal angle are asked at, set to each time. */
  const scratchDate = new Date(0);
  /** Where a dropped sprite is sampled while it dissolves out. */
  const exitSample = new SpriteCandidate();
  /** The color a sprite is drawn in this update (`spriteColorInto`). */
  const colorScratch = new Float64Array(4);
  /** The answer `query.project` writes. */
  const screenScratch = { x: 0, y: 0 };
  /** The update's horizon in numbers (the query's `horizonInto`). */
  const horizon = new Float64Array(7);
  /**
   * One update's candidates: `candidatePool[0, candidateCount)`, admitted in
   * `order[0, orderCount)`; `sortTmp` the sort's other buffer. Pooled.
   */
  const candidatePool = [];
  let candidateCount = 0;
  const order = [];
  let orderCount = 0;
  const sortTmp = [];
  /** Dot positions of the stations among the candidates. */
  const stationPositions = [];
  let stationPositionCount = 0;
  /** Screen x, y of each admitted sprite that declutters others. */
  let acceptedScreens = new Float64Array(128);
  let acceptedScreenCount = 0;
  /** Per station (`STATIONS` index): its sprite suppressed this update. */
  const suppressedStations = STATIONS.map(() => false);
  /** The active records, snapshot for the dissolve-out pass. */
  const activeSnapshot = [];
  let activeSnapshotCount = 0;
  /** Counts updates that admit (`SpriteRecord.acceptedStamp`). */
  let frameStamp = 0;
  /** The stationary gate's verdict over the active records (`_stationaryRecord`). */
  let stationaryHolds = true;
  /**
   * The scan's inputs for one update, read by `_scanEntry` (which
   * `catalog.forEach` calls, so it is made once): the tracked satellite, its
   * position, the cockpit hold, the eye.
   */
  let scanTrackedNorad = null;
  let scanTrackedPos = null;
  let scanCockpitHeld = false;
  let scanEye = null;
  const scanEyeXYZ = new Float64Array(3);
  /**
   * Dots read into copies of the scan's own (`pointInto`): the tracked
   * satellite's (kept over the update), a station's (kept while its model is
   * asked) and the entry's (kept while the entry's checks run).
   */
  const scanTrackedAt = vec();
  const scanStationAt = vec();
  const scanDotAt = vec();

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
      lastSigValid = false;
    };
    const onVision = (event) => {
      cockpitVisionActive = event?.detail?.cockpit === true;
      visionIrBoost = IR_STYLES.has(event?.detail?.style);
      lastSigValid = false;
    };
    window.addEventListener('gev:style-change', onStyle);
    window.addEventListener('gev:vision-change', onVision);
    styleListeners.push(
      ['gev:style-change', onStyle],
      ['gev:vision-change', onVision],
    );
  }

  /** How far a payload's sprite is drawn: a caller may ask for a custom reach. */
  function _payloadReachM() {
    const reach = layerState._params?.payloadSpriteReachM;
    return Number.isFinite(reach) && reach > 0 ? reach : NEARBY_PAYLOAD_MAX_M;
  }

  /**
   * `spriteDistanceWeight`, but a payload is drawn whole or not at all and
   * the wall-clock dissolve fades between the two: faded by distance, one
   * staying in the band stayed half a dot, half a sprite.
   */
  function _weightOf(noradId, satelliteClass, distM, isTracked) {
    if (
      isTracked ||
      STATION_NORAD_SET.has(noradId) ||
      satelliteClass === 'starlink' ||
      satelliteClass === 'debris'
    )
      return spriteDistanceWeight(noradId, satelliteClass, distM, isTracked);
    const held = active.get(noradId)?.dissolve.direction === 'in';
    return distM < _payloadReachM() * (held ? 1 : PAYLOAD_ENTER_RATIO) ? 1 : 0;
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
      earthShadow: true,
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
    if (prevGlbCount) {
      for (let i = 0; i < prevGlbCount; i++) {
        parts.rendering?._setPointAlpha?.(prevGlbNorads[i], 1);
      }
      prevGlbCount = 0;
    }
    parts.rendering?._setTrackedDotRing?.(null);
    issSpritePx = null;
    if (lastIssGapPx !== DEFAULT_ISS_LABEL_GAP_PX) {
      lastIssGapPx = DEFAULT_ISS_LABEL_GAP_PX;
      parts.labels?._syncIssOverlay?.();
    }
    trackedCourseValid = false;
    lastSigValid = false;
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
    else lastSigValid = false;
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
    return stationHandoffOf(noradId);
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
    if (
      _listHas(prevGlbNorads, prevGlbCount, noradId) &&
      STATION_NORAD_SET.has(noradId)
    ) {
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

  /** Whether `list[0, count)` holds `noradId`. */
  function _listHas(list, count, noradId) {
    for (let i = 0; i < count; i++) if (list[i] === noradId) return true;
    return false;
  }

  /** Whether the station `noradId`'s sprite is suppressed this update. */
  function _stationSuppressed(noradId) {
    for (let s = 0; s < STATIONS.length; s++)
      if (STATIONS[s].norad === noradId && suppressedStations[s]) return true;
    return false;
  }

  /** The scratch date at `ms`, as `new Date(ms)` (SGP4 keeps none it is given). */
  function _dateAt(ms) {
    scratchDate.setTime(ms);
    return scratchDate;
  }

  /**
   * The course of an orbit sample's velocity at `atMs` over `pos`:
   * `satelliteVelocityCourseDeg(pos, temeToEcefAxes(velocity, gmst))`, with
   * `cos` and `sin` of `gmst`.
   */
  function _courseFromOrbitSample(sample, pos, atMs, cos, sin) {
    const dt = (atMs - sample[0]) / 1000;
    const half = 0.5 * dt * dt;
    return temeCourseDeg(
      pos.x,
      pos.y,
      pos.z,
      sample[4] + sample[7] * dt + sample[10] * half,
      sample[5] + sample[8] * dt + sample[11] * half,
      sample[6] + sample[9] * dt + sample[12] * half,
      cos,
      sin,
    );
  }

  /**
   * Sample one satellite's position and velocity-azimuth course at `worldMs`
   * (or at the tracked dot's exact framed epoch when tracked) into `out`'s
   * `pos` and `courseDeg`. False when there is nothing to place it by.
   * `gmstCos` and `gmstSin` are `gmst`'s, the sidereal angle at `worldMs`.
   */
  function _sampleInto(
    out,
    noradId,
    sat,
    worldMs,
    gmst,
    gmstCos,
    gmstSin,
    isStation,
    isTracked,
    trackedState,
  ) {
    const pos = out.pos;
    // Tracked satellite uses the exact ECEF sample the tracked dot and follow
    // camera framed this tick so the sprite never leads or trails its ring.
    if (isTracked) {
      const at =
        trackedState?.pos ??
        (layerState._trackedFrameGeo && layerState._trackedFrameCartesian
          ? layerState._trackedFrameCartesian
          : parts.rendering._pointPosition(noradId));
      if (!at) return false;
      const atMs =
        trackedState?.atMs ?? layerState._trackedFrameGeo?.atMs ?? worldMs;
      let courseDeg = 0;
      const sample = sat.orbitSample;
      if (sample && Math.abs(atMs - sample[0]) <= ORBIT_RECKON_LIMIT_MS) {
        const g = atMs === worldMs ? gmst : gstime(_dateAt(atMs));
        courseDeg = _courseFromOrbitSample(
          sample,
          at,
          atMs,
          Math.cos(g),
          Math.sin(g),
        );
      } else if (
        trackedCourseValid &&
        trackedCourseNorad === noradId &&
        trackedCourseAtMs === atMs
      ) {
        courseDeg = trackedCourseDeg;
      } else {
        const pv = _safePropagate(sat.satrec, _dateAt(atMs));
        if (pv) {
          const g = atMs === worldMs ? gmst : gstime(_dateAt(atMs));
          const v = pv.velocity;
          courseDeg = temeCourseDeg(
            at.x,
            at.y,
            at.z,
            v.x,
            v.y,
            v.z,
            Math.cos(g),
            Math.sin(g),
          );
        }
        trackedCourseValid = true;
        trackedCourseNorad = noradId;
        trackedCourseAtMs = atMs;
        trackedCourseDeg = courseDeg;
      }
      pos.x = at.x;
      pos.y = at.y;
      pos.z = at.z;
      out.courseDeg = courseDeg;
      return true;
    }
    // Stations in the sprite band use fresh per-frame SGP4 (never the 1 Hz
    // dot, which lags ~4.5 px at 1,500 km).
    if (isStation) {
      const pv = _safePropagate(sat.satrec, _dateAt(worldMs));
      if (!pv) return _sampleDot(out, noradId);
      _placePropagated(out, pv, gmst, gmstCos, gmstSin);
      return true;
    }
    // Nearby satellites use their reckoned Earth-fixed sample while within the
    // valid dead-reckoning horizon (`ORBIT_RECKON_LIMIT_MS`, matching dots).
    const sample = sat.orbitSample;
    if (sample && Math.abs(worldMs - sample[0]) <= ORBIT_RECKON_LIMIT_MS) {
      reckonEarthFixed(sample, worldMs, gmst, pos);
      out.courseDeg = _courseFromOrbitSample(
        sample,
        pos,
        worldMs,
        gmstCos,
        gmstSin,
      );
      return true;
    }
    // If the sample is stale (e.g. after a seek or dense round-robin lag),
    // propagate the ≤48 accepted nearby sprites directly at `worldMs`.
    if (sat.satrec) {
      const pv = _safePropagate(sat.satrec, _dateAt(worldMs));
      if (pv) {
        _placePropagated(out, pv, gmst, gmstCos, gmstSin);
        return true;
      }
    }
    // Fallback to current dot position when neither fresh sample nor satrec exists.
    return _sampleDot(out, noradId);
  }

  /** `out` at an SGP4 state's Earth-fixed position and its course there. */
  function _placePropagated(out, pv, gmst, gmstCos, gmstSin) {
    const geo = eciToGeodetic(pv.position, gmst);
    const pos = fromRadiansInto(
      geo.longitude,
      geo.latitude,
      geo.height * 1000,
      out.pos,
    );
    const v = pv.velocity;
    out.courseDeg = temeCourseDeg(
      pos.x,
      pos.y,
      pos.z,
      v.x,
      v.y,
      v.z,
      gmstCos,
      gmstSin,
    );
  }

  /** `out` at the satellite's dot, course 0; false without a dot. */
  function _sampleDot(out, noradId) {
    const dotPos = parts.rendering._pointPosition(noradId);
    if (!dotPos) return false;
    out.pos.x = dotPos.x;
    out.pos.y = dotPos.y;
    out.pos.z = dotPos.z;
    out.courseDeg = 0;
    return true;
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

  /**
   * The catalog mode and the shown classes, as a bit mask in key order
   * (null when no classes are given), into `sig`.
   */
  function _classSignatureInto(sig) {
    sig.classMode = layerState._params.catalog ?? 'core';
    const cls = layerState._params.classes;
    if (!cls) {
      sig.classMask = null;
      return;
    }
    let mask = 0;
    let bit = 1;
    // `for...in` over own keys: `Object.keys`' keys in its order, with no
    // array made for them.
    for (const k in cls) {
      if (!Object.hasOwn(cls, k)) continue;
      if (cls[k]) mask |= bit;
      bit <<= 1;
    }
    sig.classMask = mask;
  }

  function _stationaryCheck(sig) {
    if (hadDissolving || !lastSigValid) return false;
    const last = lastSig;
    if (
      sig.ex !== last.ex ||
      sig.ey !== last.ey ||
      sig.ez !== last.ez ||
      sig.dx !== last.dx ||
      sig.dy !== last.dy ||
      sig.dz !== last.dz ||
      sig.ux !== last.ux ||
      sig.uy !== last.uy ||
      sig.uz !== last.uz ||
      sig.fovy !== last.fovy ||
      sig.aspect !== last.aspect ||
      sig.vw !== last.vw ||
      sig.vh !== last.vh ||
      sig.trackedNorad !== last.trackedNorad ||
      sig.tx !== last.tx ||
      sig.ty !== last.ty ||
      sig.tz !== last.tz ||
      sig.trackedAtMs !== last.trackedAtMs ||
      sig.cockpitHeld !== last.cockpitHeld ||
      sig.cockpitHiddenSize !== last.cockpitHiddenSize ||
      sig.dockedCount !== last.dockedCount ||
      sig.trackedDockedToStation !== last.trackedDockedToStation ||
      sig.irBoost !== last.irBoost ||
      sig.catalogRev !== last.catalogRev ||
      sig.catalogSize !== last.catalogSize ||
      sig.pointsSize !== last.pointsSize ||
      sig.lastProp !== last.lastProp ||
      sig.lastReckonMs !== last.lastReckonMs ||
      sig.activeFocusCount !== last.activeFocusCount ||
      sig.classMode !== last.classMode ||
      sig.classMask !== last.classMask ||
      sig.spotlightRev !== last.spotlightRev ||
      sig.glbMask !== last.glbMask ||
      sig.payloadReachM !== last.payloadReachM
    ) {
      return false;
    }
    // Check active sprites against external dot moves, focus changes, or
    // dot-alpha resets (such as catalog rebuilds or untracks).
    stationaryHolds = true;
    active.forEach(_stationaryRecord);
    return stationaryHolds;
  }

  /** `_stationaryCheck` for one active record (`active.forEach`). */
  function _stationaryRecord(rec, noradId) {
    if (!stationaryHolds) return;
    const dotPos = parts.rendering._pointPosition(noradId);
    const last = rec.lastDotPos;
    // Moved more than 1 cm, or appeared or went, since the last update.
    if (
      !rec.hasLastDotPos
        ? dotPos !== null
        : !dotPos ||
          Math.abs(dotPos.x - last.x) > 1e-2 ||
          Math.abs(dotPos.y - last.y) > 1e-2 ||
          Math.abs(dotPos.z - last.z) > 1e-2
    ) {
      stationaryHolds = false;
      return;
    }
    if (
      !rec.isTracked &&
      typeof parts.rendering._pointSpriteAlpha === 'function'
    ) {
      const expected = clamp01(1 - rec.lastAlpha);
      const actual = parts.rendering._pointSpriteAlpha(noradId);
      if (Math.abs(actual - expected) > 0.01) {
        stationaryHolds = false;
        return;
      }
    }
    if (
      !rec.isTracked &&
      typeof parts.rendering._pointFocusAlpha === 'function'
    ) {
      const focusActual = parts.rendering._pointFocusAlpha(noradId);
      if (Math.abs(focusActual - (rec.writtenFocus ?? 1)) > 0.002) {
        stationaryHolds = false;
      }
    }
  }

  /**
   * Whether a sprite drawn as given differs from what the icon set was last
   * given for it by more than shows.
   */
  function _writeDiffers(
    rec,
    ref,
    show,
    disableDepthTest,
    sizePx,
    alpha,
    focus,
    courseDeg,
    color,
    pos,
  ) {
    const w = rec.writtenColor;
    const p = rec.writtenPos;
    return (
      rec.writtenRef !== ref ||
      rec.writtenShow !== show ||
      rec.writtenDisableDepthTest !== disableDepthTest ||
      Math.abs(rec.writtenSizePx - sizePx) > 0.05 ||
      Math.abs(rec.writtenAlpha - alpha) > 0.002 ||
      Math.abs((rec.writtenFocus ?? 1) - (focus ?? 1)) > 0.002 ||
      angleDiffDeg(rec.writtenCourseDeg, courseDeg) > 0.05 ||
      Math.abs(w[0] - color[0]) > 0.002 ||
      Math.abs(w[1] - color[1]) > 0.002 ||
      Math.abs(w[2] - color[2]) > 0.002 ||
      Math.abs(w[3] - color[3]) > 0.002 ||
      Math.abs(p.x - pos.x) > 1e-2 ||
      Math.abs(p.y - pos.y) > 1e-2 ||
      Math.abs(p.z - pos.z) > 1e-2
    );
  }

  /** Record what the icon set is given for `rec`. */
  function _wrote(
    rec,
    ref,
    pos,
    sizePx,
    alpha,
    focus,
    color,
    courseDeg,
    disableDepthTest,
    show,
  ) {
    rec.writtenRef = ref;
    rec.writtenPos.x = pos.x;
    rec.writtenPos.y = pos.y;
    rec.writtenPos.z = pos.z;
    rec.writtenSizePx = sizePx;
    rec.writtenAlpha = alpha;
    rec.writtenFocus = focus;
    rec.writtenColor.set(color);
    rec.writtenCourseDeg = courseDeg;
    rec.writtenDisableDepthTest = disableDepthTest;
    rec.writtenShow = show;
  }

  /**
   * The icon set's item for a sprite: objects of its own, as the set may
   * keep what it is given.
   */
  function _spriteItem(
    noradId,
    pos,
    ref,
    sizePx,
    alpha,
    color,
    focus,
    courseDeg,
    disableDepthTest,
    show,
  ) {
    return {
      id: String(noradId),
      pos: { x: pos.x, y: pos.y, z: pos.z },
      image: ref,
      size: [sizePx, sizePx],
      scale: 1,
      alpha,
      color: [color[0], color[1], color[2], color[3]],
      focus,
      rotationMode: 'course',
      course: courseDeg,
      motion: { kind: 'hold', courseDeg },
      pickProxy: { size: [sizePx, sizePx] },
      disableDepthTest,
      show,
      meta: { noradId },
    };
  }

  /**
   * `satelliteViewSubject` for a sprite, kept on its record (one a NORAD id)
   * while what it is read from stays the same: its class, its name (a
   * string or none) and its SATCAT object type. It reads nothing else. The
   * values are kept, not the entry or its SATCAT record, which are valid
   * only until the catalog's next read.
   */
  function _subjectOf(rec, noradId, satelliteClass, name, satcat) {
    if (
      rec !== undefined &&
      rec.subjectKept &&
      rec.subjectClass === satelliteClass &&
      rec.subjectName === name &&
      rec.subjectObjectType === satcat?.objectType
    )
      return rec.subject;
    return satelliteViewSubject({ noradId, satelliteClass, name, satcat });
  }

  /** `rec.subject`, with what it was read from (`_subjectOf`). */
  function _keepSubject(rec, subject, satelliteClass, name, objectType) {
    rec.subject = subject;
    rec.subjectKept = typeof name === 'string' || name == null;
    rec.subjectClass = satelliteClass;
    rec.subjectName = name;
    rec.subjectObjectType = objectType;
  }

  /** Where the dot is after this update, or none, into the record. */
  function _keepDotPos(rec, noradId) {
    const rawDotPos = parts.rendering._pointPosition(noradId);
    rec.hasLastDotPos = Boolean(rawDotPos);
    if (rawDotPos) {
      rec.lastDotPos.x = rawDotPos.x;
      rec.lastDotPos.y = rawDotPos.y;
      rec.lastDotPos.z = rawDotPos.z;
    }
  }

  /**
   * One catalog entry for the scan (`catalog.forEach`: an iterator would
   * make a result each step, and an entry an array): a candidate when it
   * may draw as a sprite this update. Reads the update's inputs from
   * `scan*`.
   */
  function _scanEntry(sat, noradId) {
    const isTracked = noradId === scanTrackedNorad;
    if (isTracked && scanCockpitHeld) return;
    // Its class read now: the class and spotlight checks below read other
    // entries, which ends this one.
    const satelliteClass = sat.satelliteClass;
    // `STATION_NORAD_SET.has(noradId)` (no id is NaN).
    let isStation = false;
    for (let i = 0; i < STATION_NORADS.length; i++) {
      if (STATION_NORADS[i] === noradId) {
        isStation = true;
        break;
      }
    }
    // A renderer that keeps each dot's position as numbers may offer
    // `_pointXYZ(noradId)`: [x, y, z], the same position `_pointPosition`
    // gives this frame, not an older or rounded copy. The distance is then
    // the same sum `distance` takes. When it offers none, or any coordinate
    // is not finite, the dot is read (`pointInto`) and `distance` measures.
    // Either way the entry's checks read the scan's copy (`scanDotAt`).
    let dotPos;
    let distM;
    const xyz = isTracked ? null : parts.rendering._pointXYZ?.(noradId);
    if (
      xyz &&
      Number.isFinite(xyz[0]) &&
      Number.isFinite(xyz[1]) &&
      Number.isFinite(xyz[2])
    ) {
      scanDotAt.x = xyz[0];
      scanDotAt.y = xyz[1];
      scanDotAt.z = xyz[2];
      dotPos = scanDotAt;
      const x = scanEyeXYZ[0] - xyz[0],
        y = scanEyeXYZ[1] - xyz[1],
        z = scanEyeXYZ[2] - xyz[2];
      distM = Math.sqrt(x * x + y * y + z * z);
    } else {
      dotPos = isTracked
        ? scanTrackedPos
        : pointInto(parts.rendering, noradId, scanDotAt)
          ? scanDotAt
          : null;
      if (!dotPos) return;
      distM = distance(scanEye, dotPos);
    }

    // Cheap range reject first: the checks after it are pure and only drop
    // more, so the order changes nothing drawn.
    if (!isTracked) {
      if (isStation) {
        if (distM >= STATION_SPRITE_MAX_M) return;
      } else if (satelliteClass === 'starlink') {
        if (distM >= NEARBY_STARLINK_MAX_M) return;
      } else if (satelliteClass === 'debris') {
        if (distM >= NEARBY_DEBRIS_MAX_M) return;
      } else if (distM >= _payloadReachM()) {
        return;
      }
    }
    if (!isTracked && !parts.controls._classVisible(noradId)) return;
    if (!isTracked && layerState._cockpitHiddenPoints?.has(noradId)) return;
    if (isStation && _stationSuppressed(noradId)) return;

    // Station GLB takes over once ready for both the station and any docked
    // companion (including when tracked).
    const owningModel = modelFor(parts, noradId);
    if (owningModel && _listHas(glbNorads, glbCount, owningModel.norad)) return;

    if (!isTracked) {
      const satRecord =
        typeof parts.controls?._spotlightRecord === 'function'
          ? parts.controls._spotlightRecord(noradId, dotPos)
          : layerState._catalog.get(noradId);
      if (isSpotlightHidden('satellites', noradId, satRecord)) return;
    }

    const distWeight = _weightOf(noradId, satelliteClass, distM, isTracked);
    if (distWeight <= 0.001) return;

    const wasActiveIn = active.get(noradId)?.dissolve?.direction === 'in';
    let c = candidatePool[candidateCount];
    if (c === undefined) {
      c = new SpriteCandidate();
      candidatePool[candidateCount] = c;
    }
    candidateCount++;
    // Kept over the update: copied, as the next entry reads into `dotPos`.
    c.dotPos.x = dotPos.x;
    c.dotPos.y = dotPos.y;
    c.dotPos.z = dotPos.z;
    if (isStation) stationPositions[stationPositionCount++] = c.dotPos;
    c.noradId = noradId;
    c.isTracked = isTracked;
    c.isStation = isStation;
    c.priority = isTracked ? 1 : isStation ? 2 : 4;
    c.distM = distM;
    c.sortDist = wasActiveIn ? distM * HYSTERESIS_SORT_DIST_RATIO : distM;
    c.wasActiveIn = wasActiveIn;
    c.distWeight = distWeight;
  }

  /** `active.forEach`: the records into `activeSnapshot`. */
  function _snapshotRecord(rec) {
    activeSnapshot[activeSnapshotCount++] = rec;
  }

  /**
   * Per-frame update called from `rendering._tickAfterFrame()`.
   * Admits prioritized satellites into the GPU view-sheet icon set, declutters
   * nearby sprites, drives smooth distance + wall-clock dissolves, and keeps
   * dots and the tracked hollow ring synchronized.
   *
   * Allocates nothing for a sprite that holds: the candidates, the records,
   * the signature and the lists are kept from update to update. What the
   * icon set and the tracked ring are given is made new each time, as they
   * may keep it.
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
          (pointInto(parts.rendering, trackedNorad, scanTrackedAt)
            ? scanTrackedAt
            : null))
        : null;
    const cockpitHeld = Boolean(parts.cockpit?._cockpitHeld?.());
    const irBoost = visionIrBoost || Boolean(services.display?.()?.irBoost);

    // Stations currently owned by their ready 3D GLB models (`_visualPosition` non-null).
    let glbMask = 0;
    glbCount = 0;
    const stationModels = parts.stationModels ?? NO_STATION_MODELS;
    for (let i = 0; i < stationModels.length; i++) {
      const model = stationModels[i];
      if (model._visualPosition?.()) {
        if (!_listHas(glbNorads, glbCount, model.norad))
          glbNorads[glbCount++] = model.norad;
        glbMask |= 1 << i;
      }
    }

    const sig = nextSig;
    sig.ex = eye.x;
    sig.ey = eye.y;
    sig.ez = eye.z;
    sig.dx = pose.direction?.x ?? 0;
    sig.dy = pose.direction?.y ?? 0;
    sig.dz = pose.direction?.z ?? 0;
    sig.ux = pose.up?.x ?? 0;
    sig.uy = pose.up?.y ?? 0;
    sig.uz = pose.up?.z ?? 0;
    sig.fovy = pose.fovy ?? 0;
    sig.aspect = pose.aspectRatio ?? 0;
    sig.vw = viewportWidth;
    sig.vh = viewportHeight;
    sig.trackedNorad = trackedNorad;
    sig.tx = trackedPos?.x ?? 0;
    sig.ty = trackedPos?.y ?? 0;
    sig.tz = trackedPos?.z ?? 0;
    sig.trackedAtMs =
      trackedState?.atMs ?? layerState._trackedFrameGeo?.atMs ?? 0;
    sig.cockpitHeld = cockpitHeld;
    sig.cockpitHiddenSize = layerState._cockpitHiddenPoints?.size ?? 0;
    sig.dockedCount = layerState._dockedCompanions?.size ?? 0;
    sig.trackedDockedToStation = layerState._trackedDockedToStation ?? null;
    sig.irBoost = irBoost;
    sig.catalogRev = layerState._catalogRevision ?? 0;
    sig.catalogSize = layerState._catalog.size;
    sig.pointsSize = layerState._points?.size ?? 0;
    sig.lastProp = layerState._lastPropagation ?? 0;
    sig.lastReckonMs = Number.isFinite(layerState._lastReckonMs)
      ? layerState._lastReckonMs
      : worldMs;
    sig.activeFocusCount = layerState._activeFocusCount ?? 0;
    _classSignatureInto(sig);
    sig.spotlightRev = getSpotlightRevision();
    sig.glbMask = glbMask;
    sig.payloadReachM = _payloadReachM();
    if (_stationaryCheck(sig)) return;

    const query = findQuery(viewer);
    const tanHalfFovy =
      pose.fovy > 0 && viewportHeight > 0 ? Math.tan(pose.fovy / 2) : 0;
    const gmst = gstime(_dateAt(worldMs));
    const gmstCos = Math.cos(gmst);
    const gmstSin = Math.sin(gmst);

    // When a docked companion (not the station itself) is tracked while the
    // station GLB is absent/loading/out-of-range, suppress the overlapping
    // station sprite so only the single tracked sprite + ring draws and picks.
    for (let s = 0; s < STATIONS.length; s++) suppressedStations[s] = false;
    if (trackedNorad !== null && !cockpitHeld) {
      for (let s = 0; s < STATIONS.length; s++) {
        const st = STATIONS[s];
        if (trackedNorad === st.norad) continue;
        const stDotPos = pointInto(parts.rendering, st.norad, scanStationAt)
          ? scanStationAt
          : null;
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
        if (dockedHere) suppressedStations[s] = true;
      }
    }

    // Gather eligible candidates across priority tiers:
    // 1 = tracked, 2 = stations (ISS / Tiangong), 4 = nearby payloads & dense.
    candidateCount = 0;
    stationPositionCount = 0;
    scanTrackedNorad = trackedNorad;
    scanTrackedPos = trackedPos;
    scanCockpitHeld = cockpitHeld;
    scanEye = eye;
    scanEyeXYZ[0] = eye.x;
    scanEyeXYZ[1] = eye.y;
    scanEyeXYZ[2] = eye.z;
    layerState._catalog.forEach(_scanEntry);
    scanTrackedPos = null;
    scanEye = null;

    // Suppress docked companions inside an active station's sprite band (or GLB).
    orderCount = 0;
    for (let i = 0; i < candidateCount; i++) {
      const c = candidatePool[i];
      if (!c.isStation && !c.isTracked) {
        if (modelFor(parts, c.noradId)?._standsInFor?.(c.noradId)) continue;
        let docked = false;
        for (let k = 0; k < stationPositionCount; k++) {
          if (
            distance(c.dotPos, stationPositions[k]) <= ISS_COMPANION_RADIUS_M
          ) {
            docked = true;
            break;
          }
        }
        if (docked) continue;
      }
      order[orderCount++] = c;
    }

    // Sort by (priority asc, hysteresis-adjusted distanceM asc) for deterministic
    // declutter and budget admission.
    sortCandidates(order, orderCount, sortTmp);

    // Admitted candidates, in order, are kept at the front of `order`.
    frameStamp += 1;
    let acceptedCount = 0;
    acceptedScreenCount = 0;
    let nearbyCount = 0;
    const hasProject = typeof query?.project === 'function';
    const hasOcclusion = typeof query?.isOccluded === 'function';
    // The horizon is read once for every satellite: asked about a point, the
    // renderer works the camera's position out again each time.
    const hasHorizon =
      typeof query?.horizonInto === 'function' &&
      query.horizonInto(horizon) === true;

    for (let i = 0; i < orderCount; i++) {
      const c = order[i];
      if (c.priority >= 4 && nearbyCount >= NEARBY_SPRITE_BUDGET) continue;
      // The candidate keeps its NORAD id: its entry is read again here.
      const sat = layerState._catalog.get(c.noradId);
      // Sample current world-time position before admitting so a seek or stale
      // cached dot can never admit a distant satellite or reserve a budget slot.
      if (
        !_sampleInto(
          c,
          c.noradId,
          sat,
          worldMs,
          gmst,
          gmstCos,
          gmstSin,
          c.isStation,
          c.isTracked,
          trackedState,
        )
      )
        continue;
      const actualDistM = distance(eye, c.pos);
      const actualDistWeight = _weightOf(
        c.noradId,
        sat.satelliteClass,
        actualDistM,
        c.isTracked,
      );
      if (actualDistWeight <= 0.001) continue;

      const occluded = hasHorizon
        ? hiddenByHorizon(horizon, c.pos)
        : hasOcclusion
          ? Boolean(query.isOccluded(c.pos))
          : false;
      if (c.priority >= 4 && occluded) continue;

      const screen = hasProject ? query.project(c.pos, screenScratch) : null;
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
        for (let k = 0; k < acceptedScreenCount; k++) {
          const dx = screen.x - acceptedScreens[2 * k];
          const dy = screen.y - acceptedScreens[2 * k + 1];
          if (dx * dx + dy * dy < reqSq) {
            crowded = true;
            break;
          }
        }
        if (crowded) continue;
      }
      c.distM = actualDistM;
      c.distWeight = actualDistWeight;
      order[acceptedCount++] = c;
      const held = active.get(c.noradId);
      if (held) held.acceptedStamp = frameStamp;
      if (
        !occluded &&
        screen &&
        Number.isFinite(screen.x) &&
        Number.isFinite(screen.y)
      ) {
        if (2 * acceptedScreenCount + 2 > acceptedScreens.length) {
          const grown = new Float64Array(acceptedScreens.length * 2);
          grown.set(acceptedScreens);
          acceptedScreens = grown;
        }
        acceptedScreens[2 * acceptedScreenCount] = screen.x;
        acceptedScreens[2 * acceptedScreenCount + 1] = screen.y;
        acceptedScreenCount += 1;
      }
      if (c.priority >= 4) nearbyCount += 1;
    }

    // Made only when something is written.
    let upserts = null;
    let removals = null;
    let anyDissolving = false;
    let nextIssSpritePx = null;
    let trackedRingSpec = null;

    // 1. Update accepted sprites (entering or holding).
    for (let a = 0; a < acceptedCount; a++) {
      const c = order[a];
      const noradId = c.noradId;
      // What this step reads of the entry, read before the style (which
      // reads the catalog and so ends the entry).
      const sat = layerState._catalog.get(noradId);
      const group = sat.group;
      const satelliteClass = sat.satelliteClass;
      const name = sat.name;
      const satcat = sat.satcat;
      const objectType = satcat?.objectType;
      const prev = active.get(noradId);
      const subject = _subjectOf(prev, noradId, satelliteClass, name, satcat);
      const ref = satelliteViewRef(subject);
      if (!ref) continue;

      const style = parts.controls._pointStyleFor(noradId, group);
      const dotDrawnPx = c.isTracked
        ? TRACKED_DOT_BASE_PX
        : pointDrawnPx(style.pixelSize || 6, c.distM);
      const mpp =
        tanHalfFovy > 0 && c.distM > 0
          ? (2 * c.distM * tanHalfFovy) / viewportHeight
          : Number.NaN;
      const sizePx = spriteSizePx(
        subject,
        c.distM,
        c.isTracked,
        mpp,
        dotDrawnPx,
        c.isStation,
      );
      // `satelliteSpriteColor`'s parameter defaults an undefined class to null.
      spriteColorInto(
        noradId,
        style.color,
        satelliteClass === undefined ? null : satelliteClass,
        c.isTracked,
        irBoost,
        colorScratch,
      );

      const rec = prev ?? new SpriteRecord(noradId);
      const durationMs = c.isStation
        ? STATION_HANDOFF_DISSOLVE_MS
        : BUDGET_DISSOLVE_MS;
      // Returning from an active 3D GLB (zooming out past 1,500 km): seed at
      // full opacity immediately so there is never a blank handoff frame.
      const returningFromGlb =
        !prev &&
        c.isStation &&
        _listHas(prevGlbNorads, prevGlbCount, noradId) &&
        !_listHas(glbNorads, glbCount, noradId);
      const dissolve = rec.dissolve;
      if (returningFromGlb) {
        dissolve.direction = 'in';
        dissolve.startedAtMs = nowWallMs - durationMs;
        dissolve.durationMs = durationMs;
        dissolve.alpha = 1;
        dissolve.done = true;
      } else {
        advanceDissolveInto(
          prev ? dissolve : null,
          true,
          durationMs,
          nowWallMs,
          prev ? prev.lastAlpha : null,
          dissolve,
        );
      }
      if (!dissolve.done) anyDissolving = true;
      const spriteAlpha = Math.min(c.distWeight, dissolve.alpha);
      const focusFactor = c.isTracked
        ? 1
        : (parts.rendering?._pointFocusAlpha?.(noradId) ?? 1);

      // Keep nearby dots and stations in crossfade synced with sprite position.
      if (!c.isTracked) {
        if (c.isStation && c.distWeight < 0.999) {
          parts.rendering._movePoint?.(noradId, c.pos);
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

      const disableDepthTest = c.isTracked ? Number.POSITIVE_INFINITY : 0;
      const show = spriteAlpha > 0.005;
      const needsWrite =
        !prev ||
        _writeDiffers(
          prev,
          ref,
          show,
          disableDepthTest,
          sizePx,
          spriteAlpha,
          focusFactor,
          c.courseDeg,
          colorScratch,
          c.pos,
        );
      if (needsWrite) {
        _wrote(
          rec,
          ref,
          c.pos,
          sizePx,
          spriteAlpha,
          focusFactor,
          colorScratch,
          c.courseDeg,
          disableDepthTest,
          show,
        );
      }
      _keepDotPos(rec, noradId);
      rec.isStation = c.isStation;
      rec.isTracked = c.isTracked;
      _keepSubject(rec, subject, satelliteClass, name, objectType);
      rec.ref = ref;
      rec.sizePx = sizePx;
      rec.color.set(colorScratch);
      rec.lastAlpha = spriteAlpha;
      rec.lastWorldMs = worldMs;
      rec.lastPos.x = c.pos.x;
      rec.lastPos.y = c.pos.y;
      rec.lastPos.z = c.pos.z;
      rec.lastCourseDeg = c.courseDeg;
      rec.acceptedStamp = frameStamp;
      if (!prev) active.set(noradId, rec);
      if (needsWrite) {
        upserts ??= [];
        upserts.push(
          _spriteItem(
            noradId,
            c.pos,
            ref,
            sizePx,
            spriteAlpha,
            colorScratch,
            focusFactor,
            c.courseDeg,
            disableDepthTest,
            show,
          ),
        );
      }
    }

    // 2. Smoothly dissolve out sprites that just dropped (budget / GLB / range),
    // seeding exit alpha from `prev.lastAlpha` so range-edge exits never flash.
    activeSnapshotCount = 0;
    active.forEach(_snapshotRecord);
    for (let i = 0; i < activeSnapshotCount; i++) {
      const prev = activeSnapshot[i];
      activeSnapshot[i] = null;
      if (prev.acceptedStamp === frameStamp) continue;
      const noradId = prev.noradId;
      const sat = layerState._catalog.get(noradId);
      const owningModel = modelFor(parts, noradId);
      const timeJumped =
        prev.lastWorldMs !== undefined &&
        Math.abs(worldMs - prev.lastWorldMs) > 5_000;
      const glbOwns =
        Boolean(owningModel) &&
        _listHas(glbNorads, glbCount, owningModel.norad);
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
              : layerState._catalog.get(noradId),
          )) ||
        (prev.isStation && _stationSuppressed(noradId)) ||
        (!prev.isStation && glbOwns);
      if (hideImmediate) {
        active.delete(noradId);
        removals ??= [];
        removals.push(String(noradId));
        parts.rendering._setPointAlpha?.(noradId, glbOwns ? 0 : 1);
        continue;
      }
      const durationMs = prev.isStation
        ? STATION_HANDOFF_DISSOLVE_MS
        : BUDGET_DISSOLVE_MS;
      const dissolve = prev.dissolve;
      advanceDissolveInto(
        dissolve,
        false,
        durationMs,
        nowWallMs,
        prev.lastAlpha,
        dissolve,
      );
      const exitAlpha = Math.min(dissolve.alpha, prev.lastAlpha);
      if (dissolve.done || exitAlpha <= 0.005) {
        active.delete(noradId);
        removals ??= [];
        removals.push(String(noradId));
        parts.rendering._setPointAlpha?.(noradId, glbOwns ? 0 : 1);
        continue;
      }
      anyDissolving = true;
      const isTrackedNow = noradId === trackedNorad;
      // Read again: the checks above read other entries.
      const sampled = _sampleInto(
        exitSample,
        noradId,
        layerState._catalog.get(noradId),
        worldMs,
        gmst,
        gmstCos,
        gmstSin,
        prev.isStation,
        isTrackedNow,
        trackedState,
      );
      const pos = sampled ? exitSample.pos : prev.lastPos;
      const courseDeg = sampled ? exitSample.courseDeg : prev.lastCourseDeg;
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
      const disableDepthTest =
        isTrackedNow || (prev.isStation && glbOwns)
          ? Number.POSITIVE_INFINITY
          : 0;
      upserts ??= [];
      upserts.push(
        _spriteItem(
          noradId,
          pos,
          prev.ref,
          prev.sizePx,
          exitAlpha,
          prev.color,
          focusFactor,
          courseDeg,
          disableDepthTest,
          true,
        ),
      );
      _keepDotPos(prev, noradId);
      prev.lastAlpha = exitAlpha;
      prev.lastWorldMs = worldMs;
      if (pos !== prev.lastPos) {
        prev.lastPos.x = pos.x;
        prev.lastPos.y = pos.y;
        prev.lastPos.z = pos.z;
      }
      prev.lastCourseDeg = courseDeg;
      _wrote(
        prev,
        prev.ref,
        pos,
        prev.sizePx,
        exitAlpha,
        focusFactor,
        prev.color,
        courseDeg,
        disableDepthTest,
        true,
      );
    }

    // Keep dots suppressed for every station whose 3D GLB is active (preventing
    // any red-dot flash across the 1,500 km handoff), and restore dots for any
    // station that left GLB ownership without re-entering the sprite band.
    for (let i = 0; i < glbCount; i++) {
      parts.rendering._setPointAlpha?.(glbNorads[i], 0);
    }
    for (let i = 0; i < prevGlbCount; i++) {
      const noradId = prevGlbNorads[i];
      if (!_listHas(glbNorads, glbCount, noradId) && !active.has(noradId)) {
        parts.rendering._setPointAlpha?.(noradId, 1);
      }
    }
    // This update's stations become the previous ones (the lists swap).
    const spare = prevGlbNorads;
    prevGlbNorads = glbNorads;
    prevGlbCount = glbCount;
    glbNorads = spare;
    glbCount = 0;

    // While a station's 3D GLB owns the tracked satellite (station or docked
    // companion), keep the tracked dot fully transparent rather than restoring
    // the solid dot.
    if (trackedRingSpec === null && trackedNorad !== null) {
      const trackedModel = modelFor(parts, trackedNorad);
      if (
        trackedModel &&
        _listHas(prevGlbNorads, prevGlbCount, trackedModel.norad)
      ) {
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

    nextSig = lastSig;
    lastSig = sig;
    lastSigValid = true;
    hadDissolving = anyDissolving;

    if (removals) iconSet.remove(removals);
    if (upserts) iconSet.upsert(upserts);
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
