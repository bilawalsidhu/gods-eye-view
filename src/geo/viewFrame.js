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
import { horizonFrom, liftedForHorizonInto } from './horizon.js';
import { acosClamped, add, dot, scale, unitVector } from './vector.js';

const EARTH_RADIUS_KM = 6371.0088;

const finiteVector = (v) =>
  Number.isFinite(v?.x) && Number.isFinite(v?.y) && Number.isFinite(v?.z);
const usableGround = (m) => Number.isFinite(m) && m >= -500 && m <= 9000;
/** About the least an eye stands above the ground of its frame, metres. */
const EYE_CLEARANCE_M = 2;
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
// inside that surface, and WGS84 stands in. Null with the eye inside both:
// `viewFrameOf` refuses such a frame, and `viewFrameTest` hides only what lies
// below the eye's horizontal plane.
function limbOf(position, groundM) {
  const ground = offsetEllipsoid(groundM);
  if (outside(position, ground)) return ground;
  return outside(position, WGS84) ? WGS84 : null;
}

function hasFrameShape(frame) {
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
  return usableGround(groundM);
}

export function isViewFrame(frame) {
  return (
    hasFrameShape(frame) && limbOf(frame.position, frame.groundM ?? 0) !== null
  );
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
    const heightUnder = (point) => {
      const at = point && toLonLatH(point);
      const height = at ? groundAt({ lat: at.lat, lon: at.lon }) : null;
      return usableGround(height) ? rounded(height, 1) : null;
    };
    const ray = { origin: frame.position, direction: frame.direction };
    // Refine the centre hit once at ground height.
    let groundM = null;
    for (let pass = 0; pass < 2 && pose.height >= (groundM ?? 0); pass++) {
      const hit = rayEllipsoid(ray, offsetEllipsoid(groundM ?? 0));
      const height = heightUnder(hit);
      if (height === null) break;
      groundM = height;
    }
    // Nothing loaded ahead, or a roof or slope above the eye: use the ground
    // under the eye.
    if (groundM === null || pose.height < groundM)
      groundM = heightUnder(frame.position) ?? groundM;
    // An eye is never under the ground, whatever a coarse height says.
    frame.groundM = Math.min(
      groundM ?? 0,
      rounded(pose.height - EYE_CLEARANCE_M, 1),
    );
  }
  return isViewFrame(frame) ? frame : null;
}

/** The frame's edges and limb, for a place (degrees and height) and for a drawn point (ECEF). */
function frameTests(frame) {
  if (!hasFrameShape(frame)) return null;
  const { position, direction, right, up, tanX, tanY, groundM = 0 } = frame;
  const horizon = horizonFrom(position, limbOf(position, groundM));
  const point = { x: 0, y: 0, z: 0 };
  const insideEdges = (p) => {
    const x = p.x - position.x;
    const y = p.y - position.y;
    const z = p.z - position.z;
    const d = x * direction.x + y * direction.y + z * direction.z;
    return (
      d > 0 &&
      Math.abs(x * right.x + y * right.y + z * right.z) <= tanX * d &&
      Math.abs(x * up.x + y * up.y + z * up.z) <= tanY * d
    );
  };
  return {
    place(at, heightM) {
      if (!Number.isFinite(at?.lat) || !Number.isFinite(at?.lon)) return false;
      fromDegreesInto(
        at.lon,
        at.lat,
        heightM > 0 && heightM > groundM ? heightM : groundM,
        point,
      );
      return insideEdges(point) && horizon.isPointVisible(point);
    },
    drawn: (p) =>
      insideEdges(p) &&
      horizon.isPointVisible(liftedForHorizonInto(p, point, groundM)),
  };
}

/** Test the four screen edges and the limb, using one ground height for the frame. */
export function viewFrameTest(frame) {
  return frameTests(frame)?.place ?? null;
}

// Longer than either radius of curvature of the ellipsoid, metres.
const CURVATURE_BOUND_M = 6_400_000;

/**
 * Whether the frame may show ground inside a box of degrees
 * (`{south, north, west, east}`, `west <= east`). False only when none of it
 * can be in `viewFrameTest`: a sphere around the box lies outside one of the
 * screen edges. Null without a frame.
 */
export function viewFrameBoxTest(frame) {
  if (!hasFrameShape(frame)) return null;
  const { position, direction, right, up, tanX, tanY, groundM = 0 } = frame;
  // How fast each edge's test changes with distance: a frame's axes are
  // rounded, or as given.
  const ahead = Math.hypot(direction.x, direction.y, direction.z);
  const slope = (axis, tan) =>
    Math.max(
      ...[tan, -tan].map((t) =>
        Math.hypot(
          axis.x + t * direction.x,
          axis.y + t * direction.y,
          axis.z + t * direction.z,
        ),
      ),
    );
  const slopeX = slope(right, tanX);
  const slopeY = slope(up, tanY);
  const point = { x: 0, y: 0, z: 0 };
  return (box) => {
    const lat = (box.south + box.north) / 2;
    const lon = (box.west + box.east) / 2;
    // Along the box's middle parallel, then along a meridian: no place in it
    // is further from the middle.
    const reach =
      (CURVATURE_BOUND_M + Math.max(0, groundM)) * boxReach(box, lat);
    if (!Number.isFinite(reach)) return true;
    fromDegreesInto(lon, lat, groundM, point);
    const x = point.x - position.x;
    const y = point.y - position.y;
    const z = point.z - position.z;
    const d = x * direction.x + y * direction.y + z * direction.z;
    if (d < -reach * ahead) return false;
    const across = Math.abs(x * right.x + y * right.y + z * right.z);
    if (across - tanX * d > reach * slopeX) return false;
    const along = Math.abs(x * up.x + y * up.y + z * up.z);
    return !(along - tanY * d > reach * slopeY);
  };
}

/** No place in a box lies further than this from its middle, radians. */
export function boxReach(box, lat = (box.south + box.north) / 2) {
  return (
    (((box.north - box.south) / 2 +
      ((box.east - box.west) / 2) * Math.cos((lat * Math.PI) / 180)) *
      Math.PI) /
    180
  );
}

// Layer id -> where it draws a record now, for a layer that moves its
// records on from the position they carry.
const drawnPoints = new Map();

/**
 * Say where a layer draws its records. `read(record, id, out, wallMs)` writes
 * the drawn point (ECEF) into `out` and answers true. For a record it is not
 * drawing it answers the place it has moved it on to (`{lat, lon}`), or false
 * to test it at its own. `record` is the layer's own or an analyst row; `id`,
 * when given, is the layer's own key.
 */
export function setDrawnPoint(layerId, read) {
  drawnPoints.set(layerId, read);
}

export function hasDrawnPoint(layerId) {
  return drawnPoints.has(layerId);
}

/**
 * Whether a layer's record is in the frame: tested where the layer draws it,
 * else at `at` (the record's own position by default) and its seen height.
 * One test for the voice count, the highlight and the panel. A single scan can
 * share a wall time. Leave it out for a live highlight.
 */
export function recordFrameTest(frame, wallMs) {
  const tests = frameTests(frame);
  if (!tests) return null;
  const drawn = { x: 0, y: 0, z: 0 };
  return (layerId, record, id = null, at = record) => {
    const read = drawnPoints.get(layerId)?.(record, id, drawn, wallMs);
    return read === true
      ? tests.drawn(drawn)
      : tests.place(read || at, seenHeightM(record));
  };
}

/** Candidate radius from the eye's ground point for heights up to ceilingM. */
export function viewFrameReachKm(frame, ceilingM = 0) {
  if (!isViewFrame(frame)) return null;
  const { position, direction, right, up, tanX, tanY, groundM = 0 } = frame;
  const eye = toLonLatH(position);
  const base = Math.min(0, groundM);
  const limb = (height) =>
    Math.acos(
      EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(0, height - base) / 1000),
    );
  // Allow for the ellipsoid and the rounded camera pose.
  const paddedKm = (angle) => angle * EARTH_RADIUS_KM * 1.01 + 1;
  const horizon = limb(eye.height) + limb(Math.max(ceilingM, groundM));
  // With every corner on the limb's surface, nothing in the frame lies past
  // the farthest one; a corner on the sky leaves the horizon as the bound.
  const surface = limbOf(position, groundM);
  const origin = unitVector(eye.lat, eye.lon);
  let farthest = 0;
  for (const x of [-tanX, tanX]) {
    for (const y of [-tanY, tanY]) {
      const ray = add(direction, add(scale(right, x), scale(up, y)));
      const hit = rayEllipsoid({ origin: position, direction: ray }, surface);
      if (!hit) return paddedKm(horizon);
      const { lat, lon } = toLonLatH(hit);
      const cosine = dot(origin, unitVector(lat, lon));
      farthest = Math.max(farthest, acosClamped(cosine));
    }
  }
  return paddedKm(Math.min(horizon, farthest));
}

/** Live aircraft and analyst rows share the drawn height. Zero means ground. */
export function seenHeightM(record) {
  if (!record || record.onGround === true) return 0;
  const drawn = record.renderAltitudeM;
  if (Number.isFinite(drawn) && drawn > 0) return drawn;
  const reported = record.altitudeM;
  return Number.isFinite(reported) && reported > 0 ? reported : 0;
}
