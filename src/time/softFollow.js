import { Cartesian3, Matrix4, Transforms } from 'cesium';
// The bridge to the camera port needs its unbound factory loaded first.
import '../render/cesium/camera.js';
import { findCamera } from '../render/rendererOf.js';

/** Default maximum gap between consecutive fixes (seconds) before camera holds. */
const DEFAULT_MAX_GAP_S = 3 * 3600;

/**
 * Pure position interpolation along sorted path fixes
 * `[seconds, lat, lon, altitude m, heading]`:
 * - O(log n) binary search on timestamps
 * - shortest-arc longitude wrap across the ±180° antimeridian
 * - returns `null` across transmission gaps larger than `maxGapS` so the
 *   camera holds instead of gliding across oceans or land.
 *
 * @param {Array<Array<number|null>>|null} path
 * @param {number} ms
 * @param {{maxGapS?: number}} [options]
 * @returns {{lat: number, lon: number, altitudeM: number}|null}
 */
export function interpolatePathAt(path, ms, { maxGapS = DEFAULT_MAX_GAP_S } = {}) {
  if (!path?.length) return null;
  const t = ms / 1000;
  if (t < path[0][0] || t > path[path.length - 1][0]) return null;
  if (path.length === 1) {
    return {
      lat: path[0][1],
      lon: path[0][2],
      altitudeM: Number.isFinite(path[0][3]) ? path[0][3] : 0,
    };
  }
  // Binary search for the first index whose timestamp > t.
  let lo = 0;
  let hi = path.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  const index = Math.max(1, lo);
  const a = path[index - 1];
  const b = path[index];
  const span = b[0] - a[0];
  if (Number.isFinite(maxGapS) && span > maxGapS && t > a[0] && t < b[0])
    return null;
  const k = span > 0 ? Math.min(1, Math.max(0, (t - a[0]) / span)) : 0;
  let dLon = b[2] - a[2];
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  let lon = a[2] + dLon * k;
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  const altA = Number.isFinite(a[3]) ? a[3] : 0;
  const altB = Number.isFinite(b[3]) ? b[3] : altA;
  return {
    lat: a[1] + (b[1] - a[1]) * k,
    lon,
    altitudeM: altA + (altB - altA) * k,
  };
}

/**
 * Follow a contact the layers' own follow does not (a vessel) along its
 * observed journey, through the camera port: the eye keeps where it stands
 * from the contact (its east-north-up offset when the follow starts) and the
 * contact slides to the middle, as a click on an aircraft does. The person can
 * still orbit and zoom. Path fixes are `[seconds, lat, lon, altitude m, heading]`.
 *
 * @param {() => object|null} getViewer
 */
export function createSoftFollow(getViewer) {
  let path = null;
  let key = null;
  let maxGapS = DEFAULT_MAX_GAP_S;
  const state = { set: 0, camera: false, start: false, followed: null };

  const at = (ms) => {
    const sample = interpolatePathAt(path, ms, { maxGapS });
    if (!sample) return null;
    return Cartesian3.fromDegrees(sample.lon, sample.lat, sample.altitudeM);
  };

  // Where the eye stands from `target`, metres east, north and up of it.
  const offsetFrom = (viewer, target) => {
    const toLocal = Matrix4.inverse(
      Transforms.eastNorthUpToFixedFrame(target),
      new Matrix4(),
    );
    const eye = Matrix4.multiplyByPoint(toLocal, viewer.camera.positionWC, new Cartesian3());
    return { x: eye.x, y: eye.y, z: eye.z };
  };

  const release = () => {
    const camera = findCamera(getViewer());
    if (key && camera?.followed?.key === key) camera.follow(null);
    key = null;
  };

  return {
    state,
    /** Follow along `nextPath` from the time `timeMs()` shows; null lets go. */
    set(nextPath, timeMs, id = 'subject', options = {}) {
      release();
      path = nextPath?.length ? nextPath : null;
      maxGapS = Number.isFinite(options?.maxGapS)
        ? options.maxGapS
        : DEFAULT_MAX_GAP_S;
      const viewer = getViewer();
      const camera = findCamera(viewer);
      state.set += 1;
      state.camera = Boolean(camera);
      if (!path || !camera || !viewer) return;
      const start = at(timeMs());
      state.start = Boolean(start);
      if (!start) return;
      key = `journey:${id}`;
      camera.follow({
        key,
        frame: 'enu',
        position: () => at(timeMs()),
        viewFrom: offsetFrom(viewer, start),
        minRange: 300,
        transitionS: 0.8,
      });
      state.followed = camera.followed?.key ?? null;
    },
    stop() {
      release();
      path = null;
    },
  };
}
