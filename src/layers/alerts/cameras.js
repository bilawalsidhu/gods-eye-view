import {
  bearingDeg,
  distanceKm,
  headingDelta,
  validPoint,
} from './geometry.js';

/** How far a camera without a published range is assumed to see. */
export const DEFAULT_CAMERA_RANGE_M = 250;
/** Field of view assumed for a camera whose lens is unknown. */
export const DEFAULT_CAMERA_FOV_DEG = 60;
/** Subjects above this height are not on a roadside camera. */
export const CAMERA_CUE_MAX_ALTITUDE_M = 300;
/** Cameras further than this from a hazard do not show it. */
export const HAZARD_CAMERA_RADIUS_KM = 15;

/**
 * Whether a subject is inside a camera's view wedge.
 *
 * A camera whose heading is unknown is matched on distance alone, within a
 * tighter radius, because it may be pointing anywhere.
 * @param {{lat: number, lon: number, headingDeg?: number|null,
 *   fovDeg?: number|null, rangeM?: number|null,
 *   elevationM?: number|null}} camera
 * @param {{lat: number, lon: number, altitudeM?: number|null}} subject
 * @returns {{distanceM: number, offAxisDeg: number|null}|null}
 */
export function cameraSees(camera, subject) {
  if (!validPoint(camera) || !validPoint(subject)) return null;
  // Subject altitude is above sea level; so is the camera's ground.
  if (
    Number.isFinite(subject.altitudeM) &&
    subject.altitudeM -
      (Number.isFinite(camera.elevationM) ? camera.elevationM : 0) >
      CAMERA_CUE_MAX_ALTITUDE_M
  )
    return null;
  const rangeM =
    Number.isFinite(camera.rangeM) && camera.rangeM > 0
      ? camera.rangeM
      : DEFAULT_CAMERA_RANGE_M;
  const distanceM = distanceKm(camera, subject) * 1000;
  if (!Number.isFinite(camera.headingDeg))
    return distanceM <= rangeM / 2 ? { distanceM, offAxisDeg: null } : null;
  if (distanceM > rangeM) return null;
  const fovDeg =
    Number.isFinite(camera.fovDeg) && camera.fovDeg > 0
      ? Math.min(camera.fovDeg, 360)
      : DEFAULT_CAMERA_FOV_DEG;
  const offAxisDeg = Math.abs(
    headingDelta(camera.headingDeg, bearingDeg(camera, subject)),
  );
  // Directly under the mast the bearing is meaningless.
  if (distanceM > 15 && offAxisDeg > fovDeg / 2) return null;
  return { distanceM, offAxisDeg };
}

/**
 * The camera best placed to show a subject: inside its view wedge, most
 * nearly on-axis, nearest first as the tie-break. Null when none sees it.
 * @param {object} subject
 * @param {Array<object>} cameras
 */
export function findCueCamera(subject, cameras) {
  let best = null;
  for (const camera of cameras ?? []) {
    if (camera?.id === null || camera?.id === undefined) continue;
    const view = cameraSees(camera, subject);
    if (!view) continue;
    const score = (view.offAxisDeg ?? 90) + view.distanceM / 20;
    if (!best || score < best.score) best = { camera, ...view, score };
  }
  return best;
}

/**
 * Cameras near each notable hazard, nearest first.
 * @param {Array<{id: string, layer: string, title: string, lat: number,
 *   lon: number, severity: number, radiusKm?: number}>} hazards
 * @param {Array<object>} cameras
 * @param {{maxPerHazard?: number}} [options]
 */
export function detectHazardCameras(
  hazards,
  cameras,
  { maxPerHazard = 3 } = {},
) {
  const alerts = [];
  const usable = (cameras ?? []).filter(
    (camera) =>
      camera?.id !== null && camera?.id !== undefined && validPoint(camera),
  );
  if (!usable.length) return alerts;
  for (const hazard of hazards ?? []) {
    if (!validPoint(hazard)) continue;
    const radiusKm = hazard.radiusKm ?? HAZARD_CAMERA_RADIUS_KM;
    // One degree of latitude is about 111 km; reject far cameras cheaply.
    const span = radiusKm / 100;
    const near = [];
    for (const camera of usable) {
      if (Math.abs(camera.lat - hazard.lat) > span) continue;
      const km = distanceKm(hazard, camera);
      if (km <= radiusKm) near.push({ camera, km });
    }
    if (!near.length) continue;
    near.sort(
      (a, b) =>
        a.km - b.km || String(a.camera.id).localeCompare(String(b.camera.id)),
    );
    const nearest = near[0];
    alerts.push({
      id: `hazard-camera:${hazard.layer}:${hazard.id}`,
      kind: 'hazard-camera',
      severity: Math.max(1, Math.min(3, hazard.severity ?? 1)),
      title: `${near.length} ${near.length === 1 ? 'camera' : 'cameras'} near ${hazard.title}`,
      detail: `Nearest: ${nearest.camera.name || nearest.camera.id}, ${nearest.km.toFixed(1)} km away.`,
      lat: hazard.lat,
      lon: hazard.lon,
      altitudeM: null,
      subject: { layer: hazard.layer, id: hazard.id },
      related: { layer: 'cctv', id: nearest.camera.id },
      cameras: near.slice(0, maxPerHazard).map(({ camera, km }) => ({
        id: camera.id,
        name: camera.name ?? null,
        km,
      })),
    });
  }
  return alerts;
}
