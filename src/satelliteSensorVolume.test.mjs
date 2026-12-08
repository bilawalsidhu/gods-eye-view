import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  MAX_SCENE_HALF_KM,
  ORBITAL_MIN_ALTITUDE_M,
  inOrbit,
  sensorFootprint,
  sensorVolume,
} from './satelliteSensorVolume.js';
import { swathBands } from './cockpitSwath.js';
import { greatCircleKm, initialBearingDeg } from './geoDistance.js';
import { toLonLatH } from './geo/ellipsoid.js';
import {
  indexImagingSensors,
  matchImagingSensor,
} from './layers/satellites/sensors.js';

const PACK = indexImagingSensors(
  JSON.parse(
    readFileSync(
      new URL(
        './data/local_data/imaging_sensors/imaging_sensors.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ),
);
const sensorNamed = (name) => matchImagingSensor(PACK, { noradId: -1, name });
const centre = { lat: 35, lon: 139 };
const km = (a, b) =>
  greatCircleKm({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });

/** A point's signed offsets from the centre along and across a heading, km. */
function alongAcross(point, headingDeg) {
  const distance = km(centre, point);
  const bearing = initialBearingDeg(
    centre.lat,
    centre.lon,
    point.lat,
    point.lon,
  );
  const turn = ((bearing - headingDeg) * Math.PI) / 180;
  return {
    along: distance * Math.cos(turn),
    across: distance * Math.sin(turn),
  };
}

test('only an item in orbit stands a volume', () => {
  assert.equal(inOrbit(ORBITAL_MIN_ALTITUDE_M), true);
  assert.equal(inOrbit(ORBITAL_MIN_ALTITUDE_M - 1), false);
  assert.equal(inOrbit(500_000, true), false, 'not on the ground');
  assert.equal(inOrbit(Number.NaN), false);
  assert.equal(
    sensorFootprint({ ...centre, altitudeM: 9000, radiusKm: 100 }),
    null,
    'an aircraft keeps its ring',
  );
  assert.equal(sensorFootprint({ ...centre, altitudeM: 500_000 }), null);
});

test('with no sensor the volume is a nadir cone of the Context radius', () => {
  for (const radiusKm of [50, 100, 400]) {
    const ground = sensorFootprint({
      ...centre,
      altitudeM: 500_000,
      headingDeg: 40,
      radiusKm,
    });
    assert.equal(ground.kind, 'nadir');
    assert.equal(ground.ring.length, 96);
    for (const point of ground.ring)
      assert.ok(Math.abs(km(centre, point) - radiusKm) < 0.01);
    // Four rays: ahead, right, behind and left of the track.
    assert.equal(ground.corners.length, 4);
    const bearings = ground.corners.map((corner) =>
      Math.round(
        initialBearingDeg(centre.lat, centre.lon, corner.lat, corner.lon),
      ),
    );
    assert.deepEqual(bearings, [40, 130, 220, 310]);
  }
  // A sensor with no bearing to orient it: the nadir cone too.
  const sensor = sensorNamed('RESURS-P 4');
  assert.equal(
    sensorFootprint({ ...centre, altitudeM: 475_000, sensor, radiusKm: 80 })
      .kind,
    'nadir',
  );
});

test('Resurs-P No. 4 stands its volume on a 38 km scene square to its track', () => {
  const sensor = sensorNamed('RESURS-P 4');
  assert.equal(sensor?.id, 'resurs-p4');
  const headingDeg = 192; // a descending sun-synchronous pass
  const ground = sensorFootprint({
    ...centre,
    altitudeM: 475_000,
    headingDeg,
    sensor,
    radiusKm: 400,
  });
  assert.equal(ground.kind, 'swath');
  assert.deepEqual(ground.band, { fromKm: -19, toKm: 19 });
  assert.equal(ground.halfLengthKm, 19);
  assert.equal(ground.corners.length, 4);
  const offsets = ground.corners.map((corner) =>
    alongAcross(corner, headingDeg),
  );
  for (const { along, across } of offsets) {
    assert.ok(Math.abs(Math.abs(along) - 19) < 0.2, `along ${along}`);
    assert.ok(Math.abs(Math.abs(across) - 19) < 0.2, `across ${across}`);
  }
  // Every footprint point is on the scene's edge, inside its square.
  for (const point of ground.ring) {
    const { along, across } = alongAcross(point, headingDeg);
    assert.ok(Math.abs(along) <= 19.2 && Math.abs(across) <= 19.2);
    assert.ok(Math.abs(along) > 18.8 || Math.abs(across) > 18.8);
  }
});

test('a side-looking radar stands its volume off to its look side', () => {
  const sensor = sensorNamed('SENTINEL-1A');
  assert.equal(sensor?.lookSide, 'right');
  const altitudeM = 693_000;
  const [band] = swathBands(sensor, altitudeM).swath;
  assert.ok(band.fromKm > 0, 'right of the track');
  const headingDeg = 0;
  const ground = sensorFootprint({
    ...centre,
    altitudeM,
    headingDeg,
    sensor,
  });
  assert.equal(ground.kind, 'swath');
  for (const corner of ground.corners) {
    const { across } = alongAcross(corner, headingDeg);
    assert.ok(across > band.fromKm - 1 && across < band.toKm + 1, `${across}`);
  }
  // Heading north, so right of the track is east.
  assert.ok(ground.corners.every((corner) => corner.lon > centre.lon));
  assert.ok(ground.halfLengthKm <= MAX_SCENE_HALF_KM);
});

test('the volume: apex at the satellite, a closed footprint on the ground, four rays and a fan of walls', () => {
  const altitudeM = 520_000;
  const volume = sensorVolume({
    ...centre,
    altitudeM,
    headingDeg: 10,
    radiusKm: 120,
  });
  const apex = toLonLatH(volume.apex);
  assert.ok(Math.abs(apex.height - altitudeM) < 1);
  assert.ok(Math.abs(apex.lat - centre.lat) < 1e-9);
  assert.deepEqual(volume.footprint[0], volume.footprint.at(-1), 'closed');
  assert.equal(volume.footprint.length, 97);
  for (const point of volume.footprint)
    assert.ok(Math.abs(toLonLatH(point).height) < 1e-3, 'on the ground');
  assert.equal(volume.rays.positions.length, 8);
  assert.deepEqual(volume.rays.breaks, [2, 4, 6]);
  for (let i = 0; i < 8; i += 2)
    assert.deepEqual(volume.rays.positions[i], volume.apex);
  // Walls: the apex then the footprint, east-north-up at the sub-point.
  const { positions, indices, origin } = volume.walls;
  assert.ok(positions instanceof Float32Array);
  assert.ok(indices instanceof Uint16Array);
  assert.equal(positions.length, 97 * 3);
  assert.equal(indices.length, 96 * 3);
  assert.ok(Math.abs(positions[2] - altitudeM) < 1, 'apex straight up');
  assert.ok(Math.abs(positions[0]) < 1 && Math.abs(positions[1]) < 1);
  assert.ok(indices.every((index) => index < 97));
  for (let i = 0; i < indices.length; i += 3) assert.equal(indices[i], 0);
  const sub = toLonLatH(origin);
  assert.ok(Math.abs(sub.height) < 1e-3);
  // A footprint point sits below the apex's horizon plane, a little under
  // the local level (the ground curves away).
  assert.ok(positions[5] < 0 && positions[5] > -2000);
  assert.equal(
    sensorVolume({ ...centre, altitudeM: 1000, radiusKm: 10 }),
    null,
  );
});

test('moving volumes reuse the footprint, ray endpoints and two mesh buffers', () => {
  const subject = { ...centre, altitudeM: 410_000, radiusKm: 100 };
  const volume = sensorVolume(subject);
  const { footprint, rays, walls } = volume;
  const groundPoint = volume.ground.ring[10];
  const vertex = footprint[10];
  const firstBuffer = walls.positions;
  const indices = walls.indices;
  const corner = rays.positions[1];
  const apex = { ...volume.apex, x: volume.apex.x + 0.25 };
  const next = { ...subject, apex };
  assert.equal(sensorVolume(next, volume), volume);
  assert.deepEqual(volume.apex, apex);
  assert.equal(volume.ground.ring[10], groundPoint);
  assert.equal(footprint[10], vertex);
  assert.equal(rays.positions[1], corner);
  assert.equal(walls.indices, indices);
  assert.notEqual(walls.positions, firstBuffer);
  sensorVolume(next, volume);
  assert.equal(walls.positions, firstBuffer);
});
