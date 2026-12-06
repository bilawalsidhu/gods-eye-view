import {
  WGS84,
  fromDegrees,
  fromRadians,
  toCartographicRadians,
} from '../../geo/ellipsoid.js';
import { geodesicInverse, geodesicLine } from '../../geo/geodesic.js';
import {
  PI_OVER_TWO,
  add,
  clamp,
  copyInto,
  cross,
  distance,
  dot,
  lerp,
  magnitude,
  negativePiToPi,
  normalize,
  scale,
  smoothstep,
  sub,
  toDegrees,
  toRadians,
  vec,
} from '../../geo/vector.js';
import {
  EARTH_ROTATION_RAD_PER_SEC,
  PROJECTED_ASCENT_ROTATION_SEC,
  STAGE_REENTRY_ALTITUDE_M,
} from './policy.js';

/** Each path's cumulative segment lengths, for `samplePath`. */
const pathDistanceCache = new WeakMap();

/**
 * Samples the ascent's last section gets to turn into the orbit; the path
 * builder and the blend must agree.
 */
const ORBIT_BLEND_SAMPLES = 52;

/** `m` modulo `n`, in `n`'s sign. */
function mod(m, n) {
  if (Math.sign(m) === Math.sign(n) && Math.abs(m) < Math.abs(n)) return m;
  return ((m % n) + n) % n;
}

export function orbitInsertionOffsetSeconds(launch) {
  const events = (launch.timeline || []).filter(
    (event) => Number.isFinite(event.offsetSeconds) && event.offsetSeconds >= 0,
  );
  if (!events.length) return null;
  const deployment = events.filter((event) =>
    /deploy|payload separation|spacecraft separation|orbit insertion|injection/i.test(
      event.name,
    ),
  );
  if (deployment.length)
    return Math.max(...deployment.map((event) => event.offsetSeconds));
  const engineCutoff = events.filter((event) =>
    /seco|second engine cutoff/i.test(event.name),
  );
  if (engineCutoff.length)
    return Math.max(...engineCutoff.map((event) => event.offsetSeconds));
  return Math.max(...events.map((event) => event.offsetSeconds));
}

export function approximateOrbitPath(launch) {
  if (
    !launch.orbit?.name ||
    !Number.isFinite(launch.lat) ||
    !Number.isFinite(launch.lon)
  )
    return null;
  const orbitName = launch.orbit.name.toLowerCase();
  const altitude =
    orbitName.includes('geostationary') || orbitName.includes('transfer')
      ? 35786000
      : orbitName.includes('medium')
        ? 20200000
        : 550000;
  const radius = WGS84.radii.x + altitude;
  const longitude = toRadians(launch.lon);
  const latitude = toRadians(launch.lat);
  const up = vec(
    Math.cos(latitude) * Math.cos(longitude),
    Math.cos(latitude) * Math.sin(longitude),
    Math.sin(latitude),
  );
  const east = vec(-Math.sin(longitude), Math.cos(longitude), 0);
  const north = vec(
    -Math.sin(latitude) * Math.cos(longitude),
    -Math.sin(latitude) * Math.sin(longitude),
    Math.cos(latitude),
  );
  const isPolar = orbitName.includes('polar') || orbitName.includes('sun');
  const isWesternNorthAmerica =
    launch.lat > 20 &&
    launch.lat < 60 &&
    launch.lon > -140 &&
    launch.lon < -105;
  const launchAzimuthDeg = isPolar
    ? launch.lat >= 0
      ? 180
      : 0
    : isWesternNorthAmerica
      ? 190
      : 90;
  const launchAzimuth = toRadians(launchAzimuthDeg);
  const forward = normalize(
    add(
      scale(north, Math.cos(launchAzimuth)),
      scale(east, Math.sin(launchAzimuth)),
    ),
  );
  // A reconstructed orbit is an estimate, not a claim that the vehicle was
  // inserted directly above the pad. Offset the orbital plane downrange by a
  // small launch-to-insertion arc so a top-down view does not draw the entire
  // orbit on top of the launch site. The ascent still joins this ring at its
  // propagated insertion reference.
  const insertionArc = toRadians(isPolar ? 8 : 12);
  const orbitAnchor = normalize(
    add(
      scale(up, Math.cos(insertionArc)),
      scale(forward, Math.sin(insertionArc)),
    ),
  );
  const planeNormal = normalize(cross(orbitAnchor, forward));
  const crossTrack = normalize(cross(planeNormal, orbitAnchor));
  return Array.from({ length: 97 }, (_, index) => {
    const angle = (index / 96) * Math.PI * 2;
    return vec(
      radius *
        (Math.cos(angle) * orbitAnchor.x + Math.sin(angle) * crossTrack.x),
      radius *
        (Math.cos(angle) * orbitAnchor.y + Math.sin(angle) * crossTrack.y),
      radius *
        (Math.cos(angle) * orbitAnchor.z + Math.sin(angle) * crossTrack.z),
    );
  });
}

export function samplePath(path, progress, result) {
  if (!path?.length) return undefined;
  // Degenerate returns clone into `result` when provided — handing back a
  // path vertex would let an in-place caller mutate the path geometry.
  if (path.length === 1) return result ? copyInto(path[0], result) : path[0];
  let distances = pathDistanceCache.get(path);
  if (!distances) {
    distances = new Float64Array(path.length);
    for (let index = 1; index < path.length; index++) {
      distances[index] =
        distances[index - 1] + distance(path[index - 1], path[index]);
    }
    pathDistanceCache.set(path, distances);
  }
  const totalDistance = distances.at(-1);
  if (!(totalDistance > 0)) return result ? copyInto(path[0], result) : path[0];
  const targetDistance = clamp(progress, 0, 1) * totalDistance;
  let low = 1;
  let high = distances.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (distances[middle] < targetDistance) low = middle + 1;
    else high = middle;
  }
  const index = Math.max(0, low - 1);
  const segmentDistance = distances[index + 1] - distances[index];
  const segmentProgress =
    segmentDistance > 0
      ? (targetDistance - distances[index]) / segmentDistance
      : 0;
  // Cartesian3.lerp's operand order (end·t + start·(1−t)), so points match the
  // renderer's bit for bit.
  const start = path[index];
  const end = path[index + 1];
  const point = result || vec();
  point.x = end.x * segmentProgress + start.x * (1.0 - segmentProgress);
  point.y = end.y * segmentProgress + start.y * (1.0 - segmentProgress);
  point.z = end.z * segmentProgress + start.z * (1.0 - segmentProgress);
  return point;
}

/**
 * A point just ahead of `progress` along `path`, or just behind it at the
 * path's end, for the direction the vehicle moves.
 * @returns {{position: object|undefined, forward: boolean}} `forward` is
 *   false when the point lies behind.
 */
export function tangentPoint(path, progress) {
  const step = Math.max(0.002, 0.8 / Math.max(2, path.length - 1));
  const ahead = Math.min(1, progress + step);
  const forward = ahead > progress;
  return {
    position: samplePath(path, forward ? ahead : Math.max(0, progress - step)),
    forward,
  };
}

/**
 * Resolve a continuously advancing orbit fraction from a wall-clock epoch.
 * Fractional seconds prevent the selected satellite marker from jumping at
 * each second boundary and forcing a one-frame photoreal globe LOD pulse.
 * @param {number} nowMs Wall-clock epoch in milliseconds.
 * @param {number} periodSec Orbital period in seconds.
 * @returns {number} Normalized progress in the range [0, 1).
 */
export function orbitProgressAtTime(nowMs, periodSec) {
  const period = Math.max(1, Number(periodSec) || 1);
  return mod((Number(nowMs) || 0) / 1000, period) / period;
}

/**
 * Construct one continuous estimated climb from the pad to orbit insertion.
 * Horizontal movement begins much more slowly than altitude gain, preserving
 * the near-vertical launch appearance without a hard corner at 120 km.
 * @param {{x: number, y: number, z: number}} launchPosition Launch-pad
 *   position, ECEF.
 * @param {{x: number, y: number, z: number}} insertionPosition Orbit
 *   insertion position, ECEF.
 * @returns {Array<{x: number, y: number, z: number}>}
 */
function reconstructedAscentPath(launchPosition, insertionPosition) {
  const samples = 512;
  const origin = toCartographicRadians(launchPosition);
  const insertion = toCartographicRadians(insertionPosition);
  if (!origin || !insertion) return [launchPosition, insertionPosition];
  const geodesic = geodesicLine(
    origin.lon,
    origin.lat,
    insertion.lon,
    insertion.lat,
  );
  return Array.from({ length: samples + 1 }, (_, index) => {
    const progress = index / samples;
    if (index === 0) return launchPosition;
    if (index === samples) return insertionPosition;
    const horizontalProgress = progress ** 4;
    const along = geodesic.at(horizontalProgress);
    // Approximate the inertial eastward lead accumulated during a ten-minute
    // ascent. The p³ envelope keeps liftoff nearly vertical, peaks during the
    // upper climb, and returns to the fixed insertion endpoint.
    const rotationalLead =
      EARTH_ROTATION_RAD_PER_SEC *
      PROJECTED_ASCENT_ROTATION_SEC *
      Math.sin(Math.PI * progress ** 3);
    return fromRadians(
      negativePiToPi(along.lon + rotationalLead),
      along.lat,
      lerp(
        Math.max(0, origin.height),
        Math.max(0, insertion.height),
        Math.sin(progress * PI_OVER_TWO),
      ),
    );
  });
}

function nearestOrbitIndex(orbitPath, referencePosition) {
  if (!orbitPath?.length || !referencePosition) return 0;
  const referenceDirection = normalize(referencePosition);
  let bestIndex = 0;
  let bestDot = -Number.MAX_VALUE;
  orbitPath.forEach((candidate, index) => {
    const alignment = dot(referenceDirection, normalize(candidate));
    if (alignment > bestDot) {
      bestDot = alignment;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function orbitPathFromInsertion(orbitPath, insertionIndex) {
  if (!orbitPath?.length) return [];
  const first = orbitPath[0];
  const last = orbitPath.at(-1);
  const isClosed = orbitPath.length > 2 && distance(first, last) < 1000;
  const core = isClosed ? orbitPath.slice(0, -1) : orbitPath.slice();
  if (!core.length) return orbitPath.slice();
  const index = mod(insertionIndex, core.length);
  const rotated = [...core.slice(index), ...core.slice(0, index)];
  rotated.push(rotated[0]);
  return rotated;
}

function surfaceSafeSegment(startPosition, endPosition, minSteps = 2) {
  const start = toCartographicRadians(startPosition);
  const end = toCartographicRadians(endPosition);
  if (!start || !end) return [startPosition, endPosition];
  const geodesic = geodesicLine(start.lon, start.lat, end.lon, end.lat);
  // Replay advances in real time across this path. Keep the geometry
  // surface-safe, but give the animated marker and chase camera enough
  // samples that they do not visibly pause at long segment boundaries.
  const steps = clamp(Math.ceil(geodesic.distance / 75000), minSteps, 256);
  const positions = [];
  for (let index = 0; index <= steps; index++) {
    const fraction = index / steps;
    const eased = smoothstep(0, 1, fraction);
    const along = geodesic.at(fraction);
    positions.push(
      fromRadians(along.lon, along.lat, lerp(start.height, end.height, eased)),
    );
  }
  positions[0] = startPosition;
  positions[positions.length - 1] = endPosition;
  return positions;
}

/**
 * The control positions joined by surface-safe segments; the last segment
 * takes at least `lastSteps` samples, room for the blend into the orbit.
 */
function surfaceSafePath(controlPositions, fixIndices, lastSteps = 2) {
  if (!controlPositions?.length) return [];
  if (controlPositions.length === 1) return controlPositions.slice();
  const path = [];
  for (let index = 0; index < controlPositions.length - 1; index++) {
    const segment = surfaceSafeSegment(
      controlPositions[index],
      controlPositions[index + 1],
      index === controlPositions.length - 2 ? lastSteps : 2,
    );
    path.push(...(index === 0 ? segment : segment.slice(1)));
    fixIndices?.push(path.length - 1);
  }
  return path;
}

function blendAscentIntoOrbitTangent(
  ascentPath,
  orbitPath,
  insertionIndex,
  lastFix = 1,
) {
  if (!ascentPath?.length || ascentPath.length < 4 || !orbitPath?.length)
    return ascentPath;
  const transferEnd = orbitPath[insertionIndex];
  const nextOrbit = orbitPath[(insertionIndex + 1) % orbitPath.length];
  const orbitTangent = normalize(sub(nextOrbit, transferEnd));
  if (
    Math.abs(orbitTangent.x) <= 1e-8 &&
    Math.abs(orbitTangent.y) <= 1e-8 &&
    Math.abs(orbitTangent.z) <= 1e-8
  )
    return ascentPath;

  // Replace a substantial final section with one cubic Bézier transition.
  // Matching both endpoint tangents avoids the short corrective hook produced
  // by locally pulling only the last few ascent samples toward the orbit.
  const blendCount = Math.min(
    ORBIT_BLEND_SAMPLES,
    ascentPath.length - 1 - lastFix,
  );
  if (blendCount < 2) return ascentPath;
  const blendStart = ascentPath.length - 1 - blendCount;
  const start = ascentPath[blendStart];
  const previous = ascentPath[Math.max(0, blendStart - 1)];
  const altitudeEnvelope = ascentPath
    .slice(blendStart)
    .map((position) =>
      Math.max(0, toCartographicRadians(position)?.height || 0),
    );
  const ascentTangent = normalize(sub(start, previous));
  const chordLength = Math.max(distance(start, transferEnd), 1000);
  const handleLength = chordLength * 0.28;
  const controlA = add(start, scale(ascentTangent, handleLength));
  const controlB = add(transferEnd, scale(orbitTangent, -handleLength));
  for (let index = 1; index <= blendCount; index++) {
    const progress = index / blendCount;
    const inverse = 1 - progress;
    const point = add(
      add(
        add(
          scale(start, inverse ** 3),
          scale(controlA, 3 * inverse ** 2 * progress),
        ),
        scale(controlB, 3 * inverse * progress ** 2),
      ),
      scale(transferEnd, progress ** 3),
    );
    // A Cartesian Bézier is a chord in world space and can pass through the
    // ellipsoid when its orbit-tangent handle is long. Preserve the original
    // climb's smooth altitude envelope while retaining the Bézier's horizontal
    // curvature and tangent-aligned insertion.
    const cartographic = toCartographicRadians(point);
    const minimumHeight = altitudeEnvelope[index] ?? 0;
    if (cartographic && cartographic.height < minimumHeight) {
      ascentPath[blendStart + index] = fromRadians(
        cartographic.lon,
        cartographic.lat,
        minimumHeight,
      );
    } else {
      ascentPath[blendStart + index] = point;
    }
  }
  ascentPath[ascentPath.length - 1] = transferEnd;
  return ascentPath;
}

// The path's heights are above the ellipsoid; a pad on high ground (Jiuquan
// sits about 1 km up) would start the climb inside the terrain. The lift is
// the pad's ground height at liftoff and fades out over the first climb.
const GROUND_LIFT_FADE_M = 30_000;
function liftAboveGround(path, groundM, firstFixIndex) {
  if (!(groundM > 0)) return;
  const fadeHeight =
    firstFixIndex === undefined
      ? GROUND_LIFT_FADE_M
      : Math.min(
          GROUND_LIFT_FADE_M,
          toCartographicRadians(path[firstFixIndex])?.height || 0,
        );
  for (let index = 0; index < (firstFixIndex ?? path.length); index++) {
    const point = toCartographicRadians(path[index]);
    if (!point) continue;
    const fade = Math.max(
      0,
      fadeHeight > 0
        ? 1 - Math.max(0, point.height) / fadeHeight
        : 1 - index / firstFixIndex,
    );
    if (fade <= 0) break;
    path[index] = fromRadians(
      point.lon,
      point.lat,
      Math.max(point.height, 0) + groundM * fade,
    );
  }
}

/**
 * Build a globe-safe ascent ending at the nearest point on the selected orbit.
 * The returned orbit is rotated to begin at that same insertion point so the
 * animated marker cannot jump between ascent and orbital phases.
 * Positions are ECEF `{x, y, z}`.
 * @param {object} launchPosition Launch-site position.
 * @param {object[]} trajectoryPositions Optional upstream stage fixes.
 * @param {object[]} orbitPath Selected satellite or estimated orbit.
 * @param {object|null} [insertionReference] Propagated or estimated insertion position.
 * @returns {{ascentPath: object[], animatedOrbitPath: object[], insertionIndex: number}}
 */
export function buildMissionPaths(
  launchPosition,
  trajectoryPositions,
  orbitPath,
  insertionReference = null,
  groundM = 0,
) {
  const suppliedTrajectory = trajectoryPositions || [];
  const controls = [launchPosition, ...suppliedTrajectory];
  const insertionIndex = nearestOrbitIndex(
    orbitPath,
    insertionReference || controls.at(-1),
  );
  const transferEnd = orbitPath[insertionIndex];
  const fixIndices = [];
  // The last segment gets the blend's ORBIT_BLEND_SAMPLES samples, so the
  // turn into the orbit is spread out rather than squeezed into a hook.
  const ascentPath = suppliedTrajectory.length
    ? surfaceSafePath(
        [...controls, transferEnd],
        fixIndices,
        ORBIT_BLEND_SAMPLES,
      )
    : reconstructedAscentPath(launchPosition, transferEnd);
  const firstFixIndex = fixIndices[0];
  blendAscentIntoOrbitTangent(
    ascentPath,
    orbitPath,
    insertionIndex,
    fixIndices.at(-2),
  );
  liftAboveGround(ascentPath, groundM, firstFixIndex);
  return {
    ascentPath,
    firstFixIndex,
    animatedOrbitPath: orbitPathFromInsertion(orbitPath, insertionIndex),
    insertionIndex,
  };
}

export function createPaths() {
  function estimatedOrbitPeriodSeconds(orbitPath) {
    if (!orbitPath?.length) return 5400;
    const meanRadius =
      orbitPath.reduce((total, point) => total + magnitude(point), 0) /
      orbitPath.length;
    return 2 * Math.PI * Math.sqrt(meanRadius ** 3 / 3.986004418e14);
  }

  function landingEndpoint(stage, launch, insertionPosition) {
    if (Number.isFinite(stage.lat) && Number.isFinite(stage.lon)) {
      return { lat: stage.lat, lon: stage.lon, accuracy: 'CONFIRMED' };
    }
    const recoveryIdentity =
      `${stage.recoveryType || ''} ${stage.destination || ''}`.toLowerCase();
    if (
      /return to launch site|rtls|launch site|landing zone/.test(
        recoveryIdentity,
      )
    ) {
      return { lat: launch.lat, lon: launch.lon, accuracy: 'PAD / RTLS' };
    }
    if (!(stage.downrangeKm > 0) || !insertionPosition) return null;
    const lat1 = toRadians(launch.lat);
    const lon1 = toRadians(launch.lon);
    const insertion = toCartographicRadians(insertionPosition);
    if (!insertion) return null;
    const bearing = geodesicInverse(
      lon1,
      lat1,
      insertion.lon,
      insertion.lat,
    ).startHeading;
    const angularDistance = (stage.downrangeKm * 1000) / WGS84.radii.x;
    const lat = Math.asin(
      Math.sin(lat1) * Math.cos(angularDistance) +
        Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const lon =
      lon1 +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
        Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat),
      );
    return {
      lat: toDegrees(lat),
      lon: toDegrees(negativePiToPi(lon)),
      accuracy: 'EST. DOWNRANGE',
    };
  }

  function stageReentryRecoveryPath(
    ascentPath,
    endpoint,
    stageIndex,
    stageCount,
  ) {
    if (!ascentPath?.length || !endpoint) return [];
    const progress = clamp(
      0.28 + (stageIndex / Math.max(stageCount, 1)) * 0.34,
      0.28,
      0.68,
    );
    const separation = samplePath(ascentPath, progress);
    const destination = fromDegrees(endpoint.lon, endpoint.lat, 12);
    return surfaceSafeSegment(separation, destination);
  }

  function atmosphericReentryIndex(path) {
    if (!path?.length) return 0;
    for (let index = 1; index < path.length; index++) {
      const previousHeight = toCartographicRadians(path[index - 1])?.height;
      const height = toCartographicRadians(path[index])?.height;
      if (
        Number.isFinite(previousHeight) &&
        Number.isFinite(height) &&
        previousHeight > STAGE_REENTRY_ALTITUDE_M &&
        height <= STAGE_REENTRY_ALTITUDE_M
      ) {
        return index;
      }
    }
    return Math.min(
      Math.max(Math.round(path.length * 0.55), 0),
      path.length - 1,
    );
  }
  return {
    orbitInsertionOffsetSeconds,
    estimatedOrbitPeriodSeconds,
    approximateOrbitPath,
    samplePath,
    orbitProgressAtTime,
    surfaceSafePath,
    buildMissionPaths,
    liftAboveGround,
    landingEndpoint,
    stageReentryRecoveryPath,
    atmosphericReentryIndex,
  };
}
