import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  HORIZON_FEATHER_RAD,
  horizonOccluder,
  screenProjectedRotation,
  skyBackdropFactor,
  stabilizeScreenRotation,
} from './iconOrientation.js';

const equatorPosition = Cesium.Cartesian3.fromDegrees(0, 0, 0);

function sceneForScreenRotation(degrees) {
  const angle = Cesium.Math.toRadians(degrees);
  return {
    camera: {
      rightWC: new Cesium.Cartesian3(Math.cos(angle), 0, -Math.sin(angle)),
      upWC: new Cesium.Cartesian3(Math.sin(angle), 0, Math.cos(angle)),
    },
  };
}

function wrappedDelta(actual, expected) {
  return Math.atan2(Math.sin(actual - expected), Math.cos(actual - expected));
}

test('camera-basis course projection stays correct through a full orbit', () => {
  for (const degrees of [0, 90, 179, 181, 220, 270, 359]) {
    const actual = screenProjectedRotation(
      sceneForScreenRotation(degrees),
      equatorPosition,
      0,
      null,
    );
    assert.ok(
      Math.abs(wrappedDelta(actual, Cesium.Math.toRadians(degrees))) < 1e-12,
      `expected ${degrees}° course projection, received ${Cesium.Math.toDegrees(actual)}°`,
    );
  }
});

test('off-center oblique contacts pin the documented perspective divergence', () => {

  const pitch = Cesium.Math.toRadians(30);
  const right = new Cesium.Cartesian3(0, 1, 0);
  const up = new Cesium.Cartesian3(Math.sin(pitch), 0, Math.cos(pitch));
  const forward = new Cesium.Cartesian3(-Math.cos(pitch), 0, Math.sin(pitch));
  const basisRotation = screenProjectedRotation({ camera: { rightWC: right, upWC: up } },
    equatorPosition, 0, null);

  const contactX = 2000;
  const contactY = 0;
  const contactZ = 5000;
  const north = new Cesium.Cartesian3(0, 0, 1);
  const directionX = Cesium.Cartesian3.dot(north, right);
  const directionY = Cesium.Cartesian3.dot(north, up);
  const directionZ = Cesium.Cartesian3.dot(north, forward);
  const exactScreenX = directionX * contactZ - contactX * directionZ;
  const exactScreenUp = directionY * contactZ - contactY * directionZ;
  const exactRotation = Math.atan2(-exactScreenX, exactScreenUp);

  assert.ok(Math.abs(basisRotation) < 1e-12);
  assert.ok(Math.abs(wrappedDelta(exactRotation, basisRotation)) > Cesium.Math.toRadians(5));
});

test('screen rotation holds sub-degree projection noise', () => {
  const previous = 1;
  assert.equal(
    stabilizeScreenRotation(previous, previous + (0.25 * Math.PI / 180)),
    previous,
  );
});

test('screen rotation accepts deliberate camera-orbit movement', () => {
  const previous = 1;
  const next = previous + (2 * Math.PI / 180);
  assert.equal(stabilizeScreenRotation(previous, next), next);
});

test('screen rotation compares across the wrapped angle boundary', () => {
  const previous = Math.PI - (0.1 * Math.PI / 180);
  const next = -Math.PI + (0.1 * Math.PI / 180);
  assert.equal(stabilizeScreenRotation(previous, next), previous);
});

const CRUISE_M = 10_000;
const cruiseCamera = Cesium.Cartesian3.fromDegrees(0, 0, CRUISE_M);

const tangentLonDeg = Cesium.Math.toDegrees(Math.acos(
  Cesium.Ellipsoid.WGS84.maximumRadius
  / (Cesium.Ellipsoid.WGS84.maximumRadius + CRUISE_M),
));

test('a contact above the silhouette is read against sky', () => {

  const ahead = Cesium.Cartesian3.fromDegrees(200_000 / 111_320, 0, CRUISE_M);
  assert.equal(skyBackdropFactor(cruiseCamera, ahead), 1);

  const overhead = Cesium.Cartesian3.fromDegrees(0, 0, 400_000);
  assert.equal(skyBackdropFactor(cruiseCamera, overhead), 1);
});

test('a contact below the silhouette keeps ground behind it', () => {

  const below = Cesium.Cartesian3.fromDegrees(30_000 / 111_320, 0, 2_000);
  assert.equal(skyBackdropFactor(cruiseCamera, below), 0);
  assert.equal(skyBackdropFactor(cruiseCamera, Cesium.Cartesian3.fromDegrees(0.05, 0, 0)), 0);
});

test('the silhouette itself lands exactly mid-band', () => {

  const tangent = Cesium.Cartesian3.fromDegrees(tangentLonDeg, 0, 0);
  assert.ok(Math.abs(skyBackdropFactor(cruiseCamera, tangent) - 0.5) < 1e-6);
});

function climbSweep(step = 500) {
  const samples = [];
  for (let height = 0; height <= 12_000; height += step) {
    samples.push(skyBackdropFactor(
      cruiseCamera,
      Cesium.Cartesian3.fromDegrees(100_000 / 111_320, 0, height),
    ));
  }
  return samples;
}

test('the band lerps monotonically and saturates on both sides', () => {

  const samples = climbSweep();
  for (let i = 1; i < samples.length; i++) {
    assert.ok(
      samples[i] >= samples[i - 1] - 1e-12,
      `factor must not fall as a contact rises past the horizon (${samples[i - 1]} → ${samples[i]})`,
    );
  }
  assert.equal(samples[0], 0, 'well below the horizon is fully grounded');
  assert.equal(samples[samples.length - 1], 1, 'well above the horizon is fully sky');
  const partial = samples.filter((value) => value > 0 && value < 1);
  assert.ok(partial.length >= 3, `expected a real blend band, saw ${partial.length} partial samples`);
});

test('the band, not the geometry, is what smooths the crossing', () => {

  const hard = [];
  for (let height = 0; height <= 12_000; height += 500) {
    hard.push(skyBackdropFactor(
      cruiseCamera,
      Cesium.Cartesian3.fromDegrees(100_000 / 111_320, 0, height),
      0,
    ));
  }
  assert.deepEqual([...new Set(hard)], [0, 1], 'a zero band must produce only the two end states');
});

const JFK_LON = -73.7781;
const JFK_LAT = 40.6413;
const JFK_RAMP_H = -30;
const jfkCockpit = Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT, -18);
const DEG_PER_M_LAT = 1 / 110_574;

test('below the ellipsoid, a contact against open sky still reads as sky', () => {

  const approach = Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT + 8_000 * DEG_PER_M_LAT, 900);
  assert.equal(skyBackdropFactor(jfkCockpit, approach), 1);

  assert.equal(
    skyBackdropFactor(jfkCockpit, Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT, 10_000)),
    1,
  );
});

test('below the ellipsoid, a contact on the ramp still keeps its plate', () => {

  const ramp = Cesium.Cartesian3.fromDegrees(
    JFK_LON,
    JFK_LAT + 150 * DEG_PER_M_LAT,
    JFK_RAMP_H,
  );
  assert.equal(skyBackdropFactor(jfkCockpit, ramp), 0);

  assert.equal(
    skyBackdropFactor(
      jfkCockpit,
      Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT + 400 * DEG_PER_M_LAT, JFK_RAMP_H - 5),
    ),
    0,
  );
});

test('at the surface the horizon is exactly eye level, geodetic not geocentric', () => {

  const onSurface = Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT, 0);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(onSurface);
  const east = Cesium.Matrix4.multiplyByPointAsVector(
    enu,
    new Cesium.Cartesian3(20_000, 0, 0),
    new Cesium.Cartesian3(),
  );
  const alongHorizontal = Cesium.Cartesian3.add(onSurface, east, new Cesium.Cartesian3());
  assert.ok(
    Math.abs(skyBackdropFactor(onSurface, alongHorizontal) - 0.5) < 1e-5,
    `eye level must be the band centre, got ${skyBackdropFactor(onSurface, alongHorizontal)}`,
  );

  const radialUp = Cesium.Cartesian3.normalize(onSurface, new Cesium.Cartesian3());
  const perpToRadial = Cesium.Cartesian3.cross(
    radialUp,
    Cesium.Cartesian3.UNIT_Z,
    new Cesium.Cartesian3(),
  );
  Cesium.Cartesian3.cross(perpToRadial, radialUp, perpToRadial);
  Cesium.Cartesian3.multiplyByScalar(
    Cesium.Cartesian3.normalize(perpToRadial, perpToRadial),
    20_000,
    perpToRadial,
  );
  const alongRadialPlane = Cesium.Cartesian3.add(onSurface, perpToRadial, new Cesium.Cartesian3());
  assert.ok(
    Math.abs(skyBackdropFactor(onSurface, alongRadialPlane) - 0.5) > 0.05,
    'a geocentric horizontal would be a different plane; the test must be able to tell',
  );
});

function surfaceCrossingSweep(from = -50, to = 50, step = 1) {
  const contact = Cesium.Cartesian3.fromDegrees(30_000 / 111_319.49, 0, 0);
  const samples = [];
  for (let height = from; height <= to; height += step) {
    samples.push(skyBackdropFactor(Cesium.Cartesian3.fromDegrees(0, 0, height), contact));
  }
  return samples;
}

test('the answer stays continuous as the camera rises through the surface', () => {

  const samples = surfaceCrossingSweep();
  let worst = 0;
  for (let i = 1; i < samples.length; i++) {
    worst = Math.max(worst, Math.abs(samples[i] - samples[i - 1]));
  }
  assert.ok(worst < 0.05, `no step across the surface may pop; worst adjacent jump ${worst}`);
});

test('the crossover has no seam at the surface itself', () => {

  const contact = Cesium.Cartesian3.fromDegrees(30_000 / 111_319.49, 0, 0);
  const under = skyBackdropFactor(Cesium.Cartesian3.fromDegrees(0, 0, -0.01), contact);
  const over = skyBackdropFactor(Cesium.Cartesian3.fromDegrees(0, 0, 0.01), contact);
  assert.ok(Math.abs(under - over) < 5e-3, `seam at the surface: ${under} vs ${over}`);
});

test('a sub-surface camera carries real information, not one frozen answer', () => {

  const belowOnly = surfaceCrossingSweep(-200, -1, 1);
  const spread = Math.max(...belowOnly) - Math.min(...belowOnly);
  assert.ok(spread > 0.05, `a sub-surface camera must still discriminate; spread ${spread}`);
  assert.ok(
    belowOnly.every((value) => value > 0 && value < 1),
    'this sweep is deliberately mid-band the whole way',
  );
});

function legacyAboveSurfaceFactor(cameraPosition, position, featherRad = HORIZON_FEATHER_RAD) {
  const s = Cesium.Ellipsoid.WGS84.oneOverRadii;
  const cx = cameraPosition.x * s.x;
  const cy = cameraPosition.y * s.y;
  const cz = cameraPosition.z * s.z;
  const cameraMag = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (!(cameraMag > 1)) return 0;
  let dx = position.x * s.x - cx;
  let dy = position.y * s.y - cy;
  let dz = position.z * s.z - cz;
  const rayMag = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!(rayMag > 0)) return 0;
  dx /= rayMag;
  dy /= rayMag;
  dz /= rayMag;
  const cosToCentre = -(cx * dx + cy * dy + cz * dz) / cameraMag;
  const rayAngle = Math.acos(Math.min(1, Math.max(-1, cosToCentre)));
  const margin = rayAngle - Math.asin(1 / cameraMag);
  if (!(featherRad > 0)) return margin > 0 ? 1 : 0;
  const t = Math.min(1, Math.max(0, margin / (2 * featherRad) + 0.5));
  return t * t * (3 - 2 * t);
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

test('above the surface the answer is bit-identical to the formula it replaced', () => {

  const random = seededRandom(0x5eed_1234);
  let compared = 0;
  let insideBand = 0;
  for (let i = 0; i < 4000; i++) {
    const lon = random() * 360 - 180;
    const lat = random() * 170 - 85;

    const cameraHeight = 1 + random() ** 4 * 36_000_000;
    const camera = Cesium.Cartesian3.fromDegrees(lon, lat, cameraHeight);
    const contact = Cesium.Cartesian3.fromDegrees(
      lon + (random() * 60 - 30),
      Math.max(-89, Math.min(89, lat + (random() * 60 - 30))),
      random() ** 3 * 1_000_000 - 500,
    );
    const shipped = skyBackdropFactor(camera, contact);
    const legacy = legacyAboveSurfaceFactor(camera, contact);
    assert.ok(
      Object.is(shipped, legacy),
      `above-surface drift at sample ${i} (h=${cameraHeight}): ${shipped} !== ${legacy}`,
    );
    if (shipped > 0 && shipped < 1) insideBand++;
    compared++;
  }
  assert.equal(compared, 4000, 'the sweep must actually run');

  assert.ok(
    insideBand >= 100,
    `the sweep must exercise the blend band, not just its saturated ends (${insideBand} inside)`,
  );
});

test('below the surface the backdrop test agrees with the occluder beside it', () => {

  const camera = Cesium.Cartesian3.fromDegrees(JFK_LON, JFK_LAT, -18);
  const occluder = horizonOccluder({ positionWC: camera });
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(camera);
  const offsetBy = (up) => Cesium.Cartesian3.add(
    camera,
    Cesium.Matrix4.multiplyByPointAsVector(
      enu,
      new Cesium.Cartesian3(0, 20_000, up),
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(),
  );

  const aboveEye = offsetBy(600);
  const belowEye = offsetBy(-600);
  assert.equal(occluder.isPointVisible(aboveEye), true, 'the occluder keeps what is above eye level');
  assert.equal(skyBackdropFactor(camera, aboveEye), 1, 'and the backdrop test must call it sky');
  assert.equal(occluder.isPointVisible(belowEye), false, 'the occluder culls what is below it');
  assert.equal(skyBackdropFactor(camera, belowEye), 0, 'and the backdrop test must call it ground');
});

test('a degenerate camera or contact reports ground rather than throwing', () => {

  assert.equal(skyBackdropFactor(null, cruiseCamera), 0);
  assert.equal(skyBackdropFactor(cruiseCamera, null), 0);
  assert.equal(skyBackdropFactor(cruiseCamera, cruiseCamera), 0);

  assert.equal(skyBackdropFactor(Cesium.Cartesian3.ZERO, cruiseCamera), 0);
  assert.equal(skyBackdropFactor(new Cesium.Cartesian3(NaN, NaN, NaN), cruiseCamera), 0);
  assert.equal(skyBackdropFactor(cruiseCamera, new Cesium.Cartesian3(NaN, NaN, NaN)), 0);

  assert.equal(skyBackdropFactor(new Cesium.Cartesian3(Infinity, 0, 0), cruiseCamera), 0);
  assert.equal(skyBackdropFactor(cruiseCamera, new Cesium.Cartesian3(Infinity, 0, 0)), 0);
});

test('the feather band is a named constant in a sane screen-space range', () => {

  assert.ok(HORIZON_FEATHER_RAD > 0.002 && HORIZON_FEATHER_RAD < 0.09);
});
