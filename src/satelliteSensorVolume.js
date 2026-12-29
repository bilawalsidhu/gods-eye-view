/**
 * @file The tracked satellite's sensor volume for Context: one footprint on
 * the ground and the volume from the satellite down to it, in place of the
 * flat radius ring an aircraft or a place gets.
 *
 * Where the satellite's imaging sensor is known (the bundled sensor pack,
 * `src/layers/satellites/sensors.js`) and it has a Swath at its altitude
 * (`swathBands` in `src/cockpitSwath.js`, the Cockpit's own rules), the
 * footprint is that Swath as one scene: the band across the ground track
 * (centred under it for a pushbroom or agile sensor, off to its look side
 * for a radar), as long along the track as it is wide, at most
 * MAX_SCENE_HALF_KM either way. Otherwise (no sensor, no Swath, no ground
 * track bearing) it is a circle of the Context radius straight below it, a
 * nadir cone, so the Radius slider sizes it.
 *
 * Pure: no renderer, no DOM. Ground points are on a sphere of
 * ORBITAL_EARTH_RADIUS_M (as the Cockpit's swath is) and placed on the
 * WGS84 ellipsoid at height 0; positions are Earth-fixed metres.
 *
 * @module satelliteSensorVolume
 */
import { orbitalDestination } from './cockpitOrbital.js';
import { swathBands } from './cockpitSwath.js';
import { initialBearingDeg } from './geoDistance.js';
import { fromDegreesInto } from './geo/ellipsoid.js';
import { eastNorthUp, eastNorthUpInto } from './geo/frames.js';

/** Below this height an item is in the air (a ring), at or above it in orbit. */
export const ORBITAL_MIN_ALTITUDE_M = 30_000;

/** The longest a Swath scene runs either way along the track, km. */
export const MAX_SCENE_HALF_KM = 100;

/** Points along each side of a Swath scene, ends included once. */
const SCENE_EDGE_STEPS = 8;

/** Points round a nadir circle. */
const NADIR_SEGMENTS = 96;

/**
 * @typedef {{lat: number, lon: number}} GroundPoint Degrees.
 * @typedef {{x: number, y: number, z: number}} Ecef Earth-fixed metres.
 */

/** Whether an item at `altitudeM` is in orbit (draws a sensor volume). */
export const inOrbit = (altitudeM, onGround = false) =>
  !onGround &&
  Number.isFinite(altitudeM) &&
  altitudeM >= ORBITAL_MIN_ALTITUDE_M;

/** Whether `sensor` has a drawable ground swath band at `altitudeM`. */
export function hasDrawableSwath(sensor, altitudeM) {
  if (!sensor || !Number.isFinite(altitudeM)) return false;
  const band = swathBands(sensor, altitudeM).swath[0];
  return Boolean(band && band.toKm > band.fromKm);
}

/** The point along the track then square to its local bearing at that point. */
function scenePoint(centre, heading, along, across, out) {
  let start = centre;
  if (along !== 0) {
    start = orbitalDestination(
      centre.lat,
      centre.lon,
      along > 0 ? heading : heading + 180,
      Math.abs(along) * 1000,
      out,
    );
    const back = initialBearingDeg(
      start.lat,
      start.lon,
      centre.lat,
      centre.lon,
    );
    heading = along > 0 ? back + 180 : back;
  }
  return orbitalDestination(
    start.lat,
    start.lon,
    heading + (across >= 0 ? 90 : -90),
    Math.abs(across) * 1000,
    out,
  );
}

/**
 * The footprint a tracked satellite's sensor volume stands on.
 * @param {{lat: number, lon: number, altitudeM: number,
 *   headingDeg?: number|null,
 *   sensor?: import('./layers/satellites/sensors.js').ImagingSensor|null,
 *   radiusKm?: number|null}} subject Its sub-satellite point, height,
 *   ground-track bearing (degrees clockwise from north), sensor and the
 *   Context radius for the nadir cone.
 * @param {object} [previous] Previous result whose geometry can be overwritten.
 * @returns {?{kind: 'swath'|'nadir', ring: GroundPoint[],
 *   corners: GroundPoint[], band?: {fromKm: number, toKm: number},
 *   halfLengthKm?: number, radiusKm?: number}} `ring` is open (its first
 *   point is not repeated) and in order round it; `corners` are where the
 *   volume's edge rays meet the ground. Null for a subject not in orbit or
 *   with neither a Swath nor a radius.
 */
export function sensorFootprint(subject, previous) {
  const {
    lat,
    lon,
    altitudeM,
    headingDeg = null,
    sensor = null,
    radiusKm = null,
  } = subject;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (!inOrbit(altitudeM)) return null;

  const band =
    sensor && Number.isFinite(headingDeg)
      ? (swathBands(sensor, altitudeM).swath[0] ?? null)
      : null;
  const swath = band && band.toKm > band.fromKm;
  if (!swath && !(Number.isFinite(radiusKm) && radiusKm > 0)) return null;
  const kind = swath ? 'swath' : 'nadir';
  const count = swath ? 4 * SCENE_EDGE_STEPS : NADIR_SEGMENTS;
  const ground =
    previous?.kind === kind
      ? previous
      : {
          kind,
          ring: Array.from({ length: count }, () => ({})),
          corners: Array.from({ length: 4 }, () => ({})),
        };
  if (swath) {
    const half = Math.min((band.toKm - band.fromKm) / 2, MAX_SCENE_HALF_KM);
    ground.halfLengthKm = half;
    ground.band = band;
    for (let k = 0; k < SCENE_EDGE_STEPS; k++) {
      const f = k / SCENE_EDGE_STEPS;
      const along = 2 * half * f;
      const across = (band.toKm - band.fromKm) * f;
      scenePoint(
        subject,
        headingDeg,
        -half,
        band.fromKm + across,
        ground.ring[k],
      );
      scenePoint(
        subject,
        headingDeg,
        -half + along,
        band.toKm,
        ground.ring[SCENE_EDGE_STEPS + k],
      );
      scenePoint(
        subject,
        headingDeg,
        half,
        band.toKm - across,
        ground.ring[2 * SCENE_EDGE_STEPS + k],
      );
      scenePoint(
        subject,
        headingDeg,
        half - along,
        band.fromKm,
        ground.ring[3 * SCENE_EDGE_STEPS + k],
      );
    }
    for (let i = 0; i < 4; i++)
      ground.corners[i] = ground.ring[i * SCENE_EDGE_STEPS];
  } else {
    ground.radiusKm = radiusKm;
    for (let i = 0; i < count; i++)
      orbitalDestination(
        lat,
        lon,
        (i * 360) / count,
        radiusKm * 1000,
        ground.ring[i],
      );
    for (let i = 0; i < 4; i++)
      orbitalDestination(
        lat,
        lon,
        (Number.isFinite(headingDeg) ? headingDeg : 0) + i * 90,
        radiusKm * 1000,
        ground.corners[i],
      );
  }
  return ground;
}

/** Write an Earth-fixed vertex into the wall mesh's local east-north-up coordinates. */
function writeLocal(frame, point, positions, offset) {
  const x = point.x - frame.origin.x;
  const y = point.y - frame.origin.y;
  const z = point.z - frame.origin.z;
  positions[offset] = frame.x.x * x + frame.x.y * y + frame.x.z * z;
  positions[offset + 1] = frame.y.x * x + frame.y.y * y + frame.y.z * z;
  positions[offset + 2] = frame.z.x * x + frame.z.y * y + frame.z.z * z;
}

/**
 * The sensor volume as drawn: its apex at the satellite, its dashed
 * footprint on the ground (closed: its first position repeated), its edge
 * rays from the apex down to the footprint's corners (one line, a run a
 * ray), and its walls, a fan of triangles from the apex round the
 * footprint, in the east-north-up frame at the sub-satellite point.
 * @param {Parameters<typeof sensorFootprint>[0] & {apex?: Ecef}} subject
 *   A drawn apex is copied exactly when supplied.
 * @param {object} [previous] Previous volume to update in place.
 * @returns {?{kind: 'swath'|'nadir', apex: Ecef, footprint: Ecef[],
 *   rays: {positions: Ecef[], breaks: number[]},
 *   walls: {origin: Ecef, positions: Float32Array, indices: Uint16Array},
 *   ground: ReturnType<typeof sensorFootprint>}} Null where
 *   `sensorFootprint` is.
 */
export function sensorVolume(subject, previous) {
  const ground = sensorFootprint(subject, previous?.ground);
  if (!ground) return null;
  const count = ground.ring.length;
  let volume = previous;
  if (volume?.kind !== ground.kind) {
    const apex = {};
    const footprint = Array.from({ length: count }, () => ({}));
    footprint.push(footprint[0]);
    const rays = {
      positions: [apex, {}, apex, {}, apex, {}, apex, {}],
      breaks: [2, 4, 6],
    };
    const indices = new Uint16Array(count * 3);
    for (let i = 0; i < count; i++) {
      indices[i * 3 + 1] = i + 1;
      indices[i * 3 + 2] = ((i + 1) % count) + 1;
    }
    const origin = fromDegreesInto(subject.lon, subject.lat, 0, {});
    volume = {
      kind: ground.kind,
      ground,
      apex,
      footprint,
      rays,
      frame: eastNorthUp(origin),
      walls: { origin, indices, positions: new Float32Array((count + 1) * 3) },
      sparePositions: new Float32Array((count + 1) * 3),
    };
  }
  const { apex, footprint, rays, walls, frame } = volume;
  if (subject.apex) Object.assign(apex, subject.apex);
  else fromDegreesInto(subject.lon, subject.lat, subject.altitudeM, apex);
  fromDegreesInto(subject.lon, subject.lat, 0, walls.origin);
  eastNorthUpInto(walls.origin, frame);
  // Mesh positions signal changes by identity, including vertical-only motion.
  const positions = volume.sparePositions;
  volume.sparePositions = walls.positions;
  walls.positions = positions;
  writeLocal(frame, apex, positions, 0);
  for (let i = 0; i < count; i++) {
    const point = ground.ring[i];
    fromDegreesInto(point.lon, point.lat, 0, footprint[i]);
    writeLocal(frame, footprint[i], positions, (i + 1) * 3);
  }
  for (let i = 0; i < 4; i++) {
    const point = ground.corners[i];
    fromDegreesInto(point.lon, point.lat, 0, rays.positions[2 * i + 1]);
  }
  return volume;
}
