/**
 * @module geo/viewFrame
 * @description Camera geometry shared by in-view counts and live highlights.
 */
import {
  WGS84,
  fromDegreesInto,
  offsetEllipsoid,
  rayEllipsoid,
  toLonLatH,
} from './ellipsoid.js';
import { horizonFrom } from './horizon.js';

const finiteVector = (v) =>
  Number.isFinite(v?.x) && Number.isFinite(v?.y) && Number.isFinite(v?.z);
const usableGround = (m) => Number.isFinite(m) && m >= -500 && m <= 9000;
// JSON writes negative zero as zero.
const rounded = (n, scale) => Math.round(n * scale) / scale + 0;
const vector = (v, scale) => ({
  x: rounded(v.x, scale),
  y: rounded(v.y, scale),
  z: rounded(v.z, scale),
});

const outside = ({ x, y, z }, { oneOverRadii: o }) =>
  (x * o.x) ** 2 + (y * o.y) ** 2 + (z * o.z) ** 2 > 1;

// The limb lies at the height ground points are tested at, or a point past it
// would show above it. An eye below that ground (looking up at a mountain) is
// inside that surface, and WGS84 stands in. Null with the eye inside both.
function limbOf(position, groundM) {
  const ground = offsetEllipsoid(groundM);
  if (outside(position, ground)) return ground;
  return outside(position, WGS84) ? WGS84 : null;
}

export function isViewFrame(frame) {
  const {
    position,
    direction,
    right,
    up,
    tanX,
    tanY,
    groundM = 0,
  } = frame ?? {};
  if (![position, direction, right, up].every(finiteVector)) return false;
  if (![tanX, tanY].every((t) => Number.isFinite(t) && t > 0 && t <= 1000))
    return false;
  return usableGround(groundM) && limbOf(position, groundM) !== null;
}

/** Round the world-space pose once so a shared link tests the same frame. */
export function viewFrameOf(pose, groundAt = null) {
  const { position, direction, right, up, fovy, aspectRatio } = pose ?? {};
  if (
    ![position, direction, right, up].every(finiteVector) ||
    !(fovy > 0 && fovy < Math.PI) ||
    !(aspectRatio > 0)
  )
    return null;
  const tanY = Math.tan(fovy / 2);
  const frame = {
    position: vector(position, 1),
    direction: vector(direction, 1e7),
    right: vector(right, 1e7),
    up: vector(up, 1e7),
    tanY: rounded(tanY, 1e6),
    tanX: rounded(tanY * aspectRatio, 1e6),
    groundM: 0,
  };
  if (groundAt) {
    // Refine the centre hit once at terrain height. From inside the
    // reference surface the ray would hit the far side, so start below the eye.
    const ray = { origin: frame.position, direction: frame.direction };
    for (let pass = 0; pass < 2; pass++) {
      const hit =
        pose.height < frame.groundM
          ? null
          : rayEllipsoid(ray, offsetEllipsoid(frame.groundM));
      const at = toLonLatH(hit ?? frame.position);
      const height = at && groundAt({ lat: at.lat, lon: at.lon });
      if (!usableGround(height)) break;
      frame.groundM = rounded(height, 1);
    }
  }
  return isViewFrame(frame) ? frame : null;
}

/** Test the four screen edges and the limb, using one ground height for the frame. */
export function viewFrameTest(frame) {
  if (!isViewFrame(frame)) return null;
  const { position, direction, right, up, tanX, tanY, groundM = 0 } = frame;
  const horizon = horizonFrom(position, limbOf(position, groundM));
  const point = { x: 0, y: 0, z: 0 };
  return (at, heightM) => {
    if (!Number.isFinite(at?.lat) || !Number.isFinite(at?.lon)) return false;
    fromDegreesInto(
      at.lon,
      at.lat,
      heightM > 0 && heightM > groundM ? heightM : groundM,
      point,
    );
    const x = point.x - position.x;
    const y = point.y - position.y;
    const z = point.z - position.z;
    const d = x * direction.x + y * direction.y + z * direction.z;
    return (
      d > 0 &&
      Math.abs(x * right.x + y * right.y + z * right.z) <= tanX * d &&
      Math.abs(x * up.x + y * up.y + z * up.z) <= tanY * d &&
      horizon.isPointVisible(point)
    );
  };
}

/** Live aircraft and analyst rows share the drawn height. Zero means ground. */
export function seenHeightM(record) {
  if (!record || record.onGround === true) return 0;
  const drawn = record.renderAltitudeM;
  if (Number.isFinite(drawn) && drawn > 0) return drawn;
  const reported = record.altitudeM;
  return Number.isFinite(reported) && reported > 0 ? reported : 0;
}
