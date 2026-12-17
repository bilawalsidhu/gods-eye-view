import { approxDistanceKm } from '../../data/approxDistance.js';

export const GROUND_FLOOR_CLAMP_RADIUS_KM = 150;

/**
 * Whether ground at `lat`, `lon` is near enough the eye for the floor under a
 * contact there to show: within `radiusKm` of the camera, counting its height
 * as well as the distance along the ground from the point under it. From a
 * whole-globe view no ground is, so no floor is asked for.
 * @param {number|null} eyeLat @param {number|null} eyeLon - Point under the camera.
 * @param {number} eyeHeightKm - The camera's height above the ellipsoid.
 * @param {number} lat @param {number} lon
 * @param {number} [radiusKm]
 * @returns {boolean}
 */
export function floorNearEye(
  eyeLat,
  eyeLon,
  eyeHeightKm,
  lat,
  lon,
  radiusKm = GROUND_FLOOR_CLAMP_RADIUS_KM,
) {
  if (eyeLat == null || eyeLon == null) return false;
  const alongKm = approxDistanceKm(eyeLat, eyeLon, lat, lon);
  const upKm = Number.isFinite(eyeHeightKm) ? eyeHeightKm : 0;
  return Math.hypot(alongKm, upKm) <= radiusKm;
}

export const GROUND_FLOOR_WARM_MAX_ALT_M = 4500;

/** Maximum feed fixes retained for drawing: enough to reach back over the
 *  longest display delay at one report per poll. */
export const POSITION_HISTORY_LIMIT = 24;

export const LANDED_MISSING_POLL_LIMIT = 1;

export const MISSING_POLL_LIMIT = 3;

/** The tracked contact is kept this long after its newest fix: five minutes
 *  coasting, then five stopped as SIGNAL LOST. */
export const TRACKED_RETENTION_MS = 10 * 60_000;

/** Cooldown in milliseconds after a transient source error. */
export const ERROR_BACKOFF_INTERVAL = 20000;

/**
 * Whether a contact's record is simulated (its observation's `simulated:
 * true`): drawn, selectable and followable like any other, its card saying
 * so, but left out of every count and of the answers queries give unless
 * they ask for it (`includeSimulated`).
 * @param {object|null|undefined} meta Its record.
 * @returns {boolean}
 */
export const isSimulated = (meta) => meta?.simulated === true;
