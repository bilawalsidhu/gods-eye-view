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
import { initialBearingDeg, swathBands } from './cockpitSwath.js';
import { fromDegreesInto } from './geo/ellipsoid.js';
import { eastNorthUp, inverseFramePoint } from './geo/frames.js';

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

const destination = (lat, lon, bearingDeg, km) =>
  km === 0 ? { lat, lon } : orbitalDestination(lat, lon, bearingDeg, km * 1000);

/** The point `alongKm` along the track then `acrossKm` square to it. */
function scenePoint(centre, headingDeg, alongKm, acrossKm) {
  if (alongKm === 0) {
    return acrossKm >= 0
      ? destination(centre.lat, centre.lon, headingDeg + 90, acrossKm)
      : destination(centre.lat, centre.lon, headingDeg - 90, -acrossKm);
  }
  const ahead =
    alongKm > 0
      ? destination(centre.lat, centre.lon, headingDeg, alongKm)
      : destination(centre.lat, centre.lon, headingDeg + 180, -alongKm);
  // Great-circle heading turns with latitude (meridian convergence): use the
  // local forward bearing at `ahead` before stepping square to the track.
  const backBearing = initialBearingDeg(ahead, centre);
  const localHeading = Number.isFinite(backBearing)
    ? alongKm > 0
      ? (backBearing + 180) % 360
      : backBearing
    : headingDeg;
  return acrossKm >= 0
    ? destination(ahead.lat, ahead.lon, localHeading + 90, acrossKm)
    : destination(ahead.lat, ahead.lon, localHeading - 90, -acrossKm);
}

/**
 * The footprint a tracked satellite's sensor volume stands on.
 * @param {{lat: number, lon: number, altitudeM: number,
 *   headingDeg?: number|null,
 *   sensor?: import('./layers/satellites/sensors.js').ImagingSensor|null,
 *   radiusKm?: number|null}} subject Its sub-satellite point, height,
 *   ground-track bearing (degrees clockwise from north), sensor and the
 *   Context radius for the nadir cone.
 * @returns {?{kind: 'swath'|'nadir', ring: GroundPoint[],
 *   corners: GroundPoint[], band?: {fromKm: number, toKm: number},
 *   halfLengthKm?: number, radiusKm?: number}} `ring` is open (its first
 *   point is not repeated) and in order round it; `corners` are where the
 *   volume's edge rays meet the ground. Null for a subject not in orbit or
 *   with neither a Swath nor a radius.
 */
export function sensorFootprint({
  lat,
  lon,
  altitudeM,
  headingDeg = null,
  sensor = null,
  radiusKm = null,
}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (!inOrbit(altitudeM)) return null;
  const centre = { lat, lon };
  const band =
    sensor && Number.isFinite(headingDeg)
      ? (swathBands(sensor, altitudeM).swath[0] ?? null)
      : null;
  if (band && band.toKm > band.fromKm) {
    const halfLengthKm = Math.min(
      (band.toKm - band.fromKm) / 2,
      MAX_SCENE_HALF_KM,
    );
    const at = (along, across) => scenePoint(centre, headingDeg, along, across);
    const lerp = (a, b, k) => a + ((b - a) * k) / SCENE_EDGE_STEPS;
    const ring = [];
    // Round it: the rear edge left to right, the right side forward, the
    // front edge right to left, the left side back.
    for (let k = 0; k < SCENE_EDGE_STEPS; k++)
      ring.push(at(-halfLengthKm, lerp(band.fromKm, band.toKm, k)));
    for (let k = 0; k < SCENE_EDGE_STEPS; k++)
      ring.push(at(lerp(-halfLengthKm, halfLengthKm, k), band.toKm));
    for (let k = 0; k < SCENE_EDGE_STEPS; k++)
      ring.push(at(halfLengthKm, lerp(band.toKm, band.fromKm, k)));
    for (let k = 0; k < SCENE_EDGE_STEPS; k++)
      ring.push(at(lerp(halfLengthKm, -halfLengthKm, k), band.fromKm));
    const corners = [0, 1, 2, 3].map((side) => ring[side * SCENE_EDGE_STEPS]);
    return {
      kind: 'swath',
      ring,
      corners,
      band: { fromKm: band.fromKm, toKm: band.toKm },
      halfLengthKm,
    };
  }
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return null;
  const turn = Number.isFinite(headingDeg) ? headingDeg : 0;
  const ring = Array.from({ length: NADIR_SEGMENTS }, (_, index) =>
    destination(lat, lon, (index * 360) / NADIR_SEGMENTS, radiusKm),
  );
  // Its four edge rays: ahead, right, behind and left of the track.
  const corners = [0, 90, 180, 270].map((bearing) =>
    destination(lat, lon, turn + bearing, radiusKm),
  );
  return { kind: 'nadir', ring, corners, radiusKm };
}

const ecef = ({ lat, lon }, height = 0) =>
  fromDegreesInto(lon, lat, height, { x: 0, y: 0, z: 0 });

/**
 * The sensor volume as drawn: its apex at the satellite, its dashed
 * footprint on the ground (closed: its first position repeated), its edge
 * rays from the apex down to the footprint's corners (one line, a run a
 * ray), and its walls, a fan of triangles from the apex round the
 * footprint, in the east-north-up frame at the sub-satellite point.
 * @param {Parameters<typeof sensorFootprint>[0]} subject
 * @returns {?{kind: 'swath'|'nadir', apex: Ecef, footprint: Ecef[],
 *   rays: {positions: Ecef[], breaks: number[]},
 *   walls: {origin: Ecef, positions: Float32Array, indices: Uint16Array},
 *   ground: ReturnType<typeof sensorFootprint>}} Null where
 *   `sensorFootprint` is.
 */
export function sensorVolume(subject) {
  const ground = sensorFootprint(subject);
  if (!ground) return null;
  const apex = ecef(subject, subject.altitudeM);
  const footprint = [...ground.ring, ground.ring[0]].map((point) =>
    ecef(point),
  );
  const rays = { positions: [], breaks: [] };
  for (const corner of ground.corners) {
    if (rays.positions.length) rays.breaks.push(rays.positions.length);
    rays.positions.push(apex, ecef(corner));
  }
  const origin = ecef(subject);
  const frame = eastNorthUp(origin);
  const local = [apex, ...footprint.slice(0, -1)].map((p) =>
    inverseFramePoint(frame, p),
  );
  const positions = new Float32Array(local.length * 3);
  local.forEach((p, i) => {
    positions[i * 3] = p.x;
    positions[i * 3 + 1] = p.y;
    positions[i * 3 + 2] = p.z;
  });
  const sides = ground.ring.length;
  const indices = new Uint16Array(sides * 3);
  for (let i = 0; i < sides; i++) {
    indices[i * 3] = 0;
    indices[i * 3 + 1] = 1 + i;
    indices[i * 3 + 2] = 1 + ((i + 1) % sides);
  }
  return {
    kind: ground.kind,
    apex,
    footprint,
    rays,
    walls: { origin, positions, indices },
    ground,
  };
}
