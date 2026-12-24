import {
  add,
  cross,
  eastNorthUp,
  frameVector,
  fromDegrees,
  normalize,
  rayEllipsoid,
  scale,
  toLonLatH,
} from '../geo/index.js';
import { viewFrameOf } from '../geo/viewFrame.js';
import { computeViewRectangle } from '../render/stub/viewRectangle.js';

/** Heading and pitch in degrees, pitch -90 straight down. */
export function poseAt(
  lat,
  lon,
  height,
  headingDeg = 0,
  pitchDeg = -90,
  { fovy = Math.PI / 3, aspectRatio = 16 / 9 } = {},
) {
  const heading = (headingDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const position = fromDegrees(lon, lat, height);
  const frame = eastNorthUp(position);
  const axis = (a) =>
    normalize(
      frameVector(frame, {
        x: Math.sin(heading) * Math.cos(a),
        y: Math.cos(heading) * Math.cos(a),
        z: Math.sin(a),
      }),
    );
  const direction = axis(pitch);
  const up = axis(pitch + Math.PI / 2);
  return {
    lat,
    lon,
    height,
    heading,
    pitch,
    roll: 0,
    position,
    direction,
    up,
    right: normalize(cross(direction, up)),
    fovy,
    aspectRatio,
    near: 1,
    far: 1e10,
    frameIsIdentity: true,
  };
}

/** The pose banked by `rollDeg` about its line of sight. */
export function banked(pose, rollDeg) {
  const roll = (rollDeg * Math.PI) / 180;
  const turn = (a, b, sin) =>
    normalize(add(scale(a, Math.cos(roll)), scale(b, sin)));
  return {
    ...pose,
    roll,
    right: turn(pose.right, pose.up, Math.sin(roll)),
    up: turn(pose.up, pose.right, -Math.sin(roll)),
  };
}

/** Views over a place that do not show the ground at all four corners. */
export function openViews(lat, lon) {
  const at = (height, pitch, roll = 0) =>
    banked(poseAt(lat, lon, height, 60, pitch, { fovy: Math.PI / 5 }), roll);
  return {
    'the horizon above the middle': at(2000, -10),
    'the horizon below the middle': at(2000, 4),
    'a strip of ground at the bottom': at(2000, 12),
    'a strip of ground from 11 km': at(11000, 10),
    'the ground in one bottom corner': at(2000, 22, 45),
    'only the sky': at(2000, 35),
    'the limb from 300 km': at(300000, -1),
    'a strip of the Earth from 3000 km': at(3e6, -40),
  };
}

/** Inspector inputs with ellipsoid picks at the centre and edges. */
export function viewOf(pose) {
  const { lat, lon, height, position, direction, right, up } = pose;
  const tanY = Math.tan(pose.fovy / 2);
  const tanX = tanY * pose.aspectRatio;
  const pick = (x, y) =>
    rayEllipsoid({
      origin: position,
      direction: normalize(
        add(
          direction,
          add(scale(right, (2 * x - 1) * tanX), scale(up, (1 - 2 * y) * tanY)),
        ),
      ),
    });
  const at = (x, y) => {
    const hit = pick(x, y);
    return hit && toLonLatH(hit);
  };
  function top(x) {
    const corner = at(x, 0);
    if (corner) return corner;
    for (const y of [0.25, 0.5, 0.75]) {
      const hit = at(x, y);
      if (hit) return { ...hit, edge: true };
    }
    return null;
  }
  const corners = [top(0), at(0, 1), at(1, 1), top(1)];
  const rect = computeViewRectangle(
    pose,
    { width: 1600, height: 900 },
    (x, y) => pick(x / 1600, y / 900),
  );
  return {
    rect: rect ?? { west: -180, south: -90, east: 180, north: 90 },
    corners: corners.every(Boolean) ? corners : null,
    center: at(0.5, 0.5) ?? { lat, lon },
    eye: { lat, lon },
    heightM: height,
    frustum: viewFrameOf(pose),
  };
}

function scene(pose, points, flights, earthquakes) {
  const records = { flights: [], earthquakes: [] };
  for (const [id, lat, lon, altitudeM] of points) {
    if (altitudeM)
      records.flights.push({ id, lat, lon, altitudeM, onGround: false });
    else records.earthquakes.push({ id, lat, lon });
  }
  const { lat, lon, height } = pose;
  return {
    pose,
    records,
    expected: { flights, earthquakes },
    getRecords: (key) => records[key],
    getViewContext: () => ({
      lat,
      lon,
      viewRadiusKm: Math.max(25, Math.min(2500, (height / 1000) * 1.6)),
      frame: viewFrameOf(pose),
    }),
  };
}

export const scenes = {
  tilt: scene(
    poseAt(30.27, -97.74, 5000, 0, -20),
    [
      ['ahead-ground', 30.36, -97.74],
      ['far-airliner', 33.87, -97.74, 11000],
      ['behind-ground', 30.18, -97.74],
      ['west-ground', 30.27, -97.845],
      ['far-ground', 33.87, -97.74],
      ['overhead-airliner', 30.27, -97.74, 11000],
    ],
    ['far-airliner'],
    ['ahead-ground'],
  ),
  antimeridian: scene(
    poseAt(-17, 179.9, 200000, 90, -70),
    [
      ['east-across', -17, -178.5],
      ['east-across-air', -17, -178.5, 10000],
      ['north-in', -16, -179.3],
      ['west-behind', -17, 178],
      ['too-far-east', -17, -175],
    ],
    ['east-across-air'],
    ['east-across', 'north-in'],
  ),
  orbit: scene(
    poseAt(10, 20, 550000, 0, -30),
    [
      ['ground-ahead', 20, 20],
      ['high-past-limb', 40, 20, 550000],
      ['high-ahead', 25, 20, 550000],
      ['ground-past-limb', 40, 20],
      ['high-behind', -5, 20, 550000],
      ['ground-below', 10, 20],
    ],
    ['high-ahead', 'high-past-limb'],
    ['ground-ahead'],
  ),
  flight: scene(
    poseAt(45, 10, 11000, 90, 0),
    [
      ['ahead-100km-air', 45, 11.27, 11000],
      ['ahead-50km-ground', 45, 10.635],
      ['ahead-300km-ground', 45, 13.8],
      ['ahead-500km-air', 45, 16.35, 11000],
      ['behind-100km-air', 45, 8.73, 11000],
      ['below-ground', 45, 10],
      ['ahead-500km-ground', 45, 16.35],
    ],
    ['ahead-100km-air', 'ahead-500km-air'],
    ['ahead-300km-ground', 'ahead-50km-ground'],
  ),
  globe: scene(
    poseAt(20, 0, 23e6),
    [
      ['centre', 20, 0],
      ['3100km-east', 20, 30],
      ['40deg-north', 60, 0],
      ['air-3100km', 20, 30, 10000],
      ['limb-out', 20, 100],
      ['far-side', -20, 180],
    ],
    ['air-3100km'],
    ['3100km-east', '40deg-north', 'centre'],
  ),
  nadir: scene(
    poseAt(30.27, -97.74, 300000),
    [
      ['centre', 30.27, -97.74],
      ['in-east', 30.27, -95.5],
      ['in-air', 31.5, -97.74, 10000],
      ['out-east', 30.27, -93.9],
      ['out-north', 32.2, -97.74],
      ['high-over', 30.27, -97.74, 550000],
    ],
    ['in-air'],
    ['centre', 'in-east'],
  ),
};
