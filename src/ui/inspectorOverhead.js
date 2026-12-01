import { EARTH_RADIUS_KM } from '../geoDistance.js';
import { unitVector } from '../data/contextGeometry.js';

const ENTER_ELEVATION = Math.tan((10 * Math.PI) / 180);
const LEAVE_ELEVATION = Math.tan((8 * Math.PI) / 180);
const EARTH_RADIUS_M = EARTH_RADIUS_KM * 1000;

export const isOverheadLayer = (id) =>
  id === 'satellites' || id === 'flights' || id === 'local-adsb';

/** Look from the reference point's local horizon, not the globe camera's tilt. */
export function aircraftOverheadTest(observer) {
  const from = unitVector(observer.lat, observer.lon);
  const observerR = EARTH_RADIUS_M + (observer.altitudeM ?? 0);
  const scratch = { x: 0, y: 0, z: 0 };
  return (point, heightM, held) => {
    if (!Number.isFinite(heightM)) return false;
    const at = Number.isFinite(point.x)
      ? point
      : unitVector(point.lat, point.lon, scratch);
    const dot = Math.max(
      -1,
      Math.min(1, from.x * at.x + from.y * at.y + from.z * at.z),
    );
    const targetR = EARTH_RADIUS_M + heightM;
    const up = targetR * dot - observerR;
    const horizontal = targetR * Math.sqrt(Math.max(0, 1 - dot * dot));
    return (
      up > 0 && up >= horizontal * (held ? LEAVE_ELEVATION : ENTER_ELEVATION)
    );
  };
}
