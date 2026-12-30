import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poseAt, scenes } from '../testSupport/cameraPoses.mjs';
import { destinationPoint, greatCircleKm, wrapLon } from '../geoDistance.js';
import { fromDegrees } from './ellipsoid.js';
import {
  recordFrameTest,
  seenHeightM,
  setDrawnPoint,
  viewFrameOf,
  viewFrameReachKm,
  viewFrameTest,
} from './viewFrame.js';

for (const [name, { pose, records, expected }] of Object.entries(scenes)) {
  test(`viewFrameTest: ${name}`, () => {
    const visible = viewFrameTest(viewFrameOf(pose));
    for (const [layer, rows] of Object.entries(records)) {
      const ids = rows
        .filter((row) => visible(row, row.altitudeM))
        .map((row) => row.id);
      assert.equal(ids.length, expected[layer].length);
      assert.deepEqual(ids.sort(), expected[layer]);
    }
    assert.equal(visible({}), false);
  });
}

test('viewFrameOf rounds once and is stable across JSON', () => {
  const pose = poseAt(60, 10, 50000, 135, -35);
  const frame = viewFrameOf(pose);
  assert.ok(Object.values(frame.position).every(Number.isInteger));
  assert.equal(frame.groundM, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(frame)), frame);
  assert.ok(new TextEncoder().encode(JSON.stringify({ frame })).length <= 300);
  pose.direction.x = 42;
  assert.notEqual(frame.direction.x, 42);
});

test('viewFrameOf refuses an incomplete pose or an eye inside the globe', () => {
  const pose = poseAt(0, 0, 1000);
  for (const override of [
    { fovy: undefined },
    { fovy: 0 },
    { fovy: Math.PI },
    { aspectRatio: 0 },
    { direction: { x: NaN, y: 0, z: 0 } },
    { position: { x: 0, y: 0, z: 0 } },
  ])
    assert.equal(viewFrameOf({ ...pose, ...override }), null);
  assert.equal(viewFrameTest(null), null);
});

test('ground points use the terrain height at the centre of the frame', () => {
  const pose = poseAt(39.74, -104.99, 2600, 0, -45);
  const north = (m) => ({ lat: 39.74 + m / 111195, lon: -104.99 });
  const frame = viewFrameOf(pose, () => 1600);
  assert.equal(frame.groundM, 1600);
  const visible = viewFrameTest(frame);
  for (const m of [300, 650, 3600]) assert.equal(visible(north(m)), true);
  for (const m of [200, 3900, 9000]) assert.equal(visible(north(m)), false);
  const flat = viewFrameTest(viewFrameOf(pose));
  for (const m of [750, 9000]) assert.equal(flat(north(m)), true);
  for (const m of [650, 10000]) assert.equal(flat(north(m)), false);
});

test('high ground does not show past its own horizon', () => {
  const pose = poseAt(30.27, -97.74, 5000, 0, -20);
  const visible = viewFrameTest(viewFrameOf(pose, () => 180));
  const north = (km) => ({ lat: 30.27 + km / 111, lon: -97.74 });
  // The limb of ground at 180 m is 248 km away from 5 km up.
  assert.equal(visible(north(230)), true);
  assert.equal(visible(north(265)), false);
  assert.equal(visible(north(290)), false);
  assert.equal(visible(north(290), 11000), true);
});

test('an eye below the mountain it looks at still has a frame', () => {
  const pose = poseAt(46, 8, 1200, 0, 0);
  const height = ({ lat }) => (lat > 46.01 ? 3000 : 600);
  const frame = viewFrameOf({ ...pose, height: 1200 }, height);
  assert.ok(viewFrameTest({ ...frame, groundM: 3000 }));
});

test('an eye below the ellipsoid still sees the sea under it', () => {
  const pose = poseAt(8, 77, -50, 0, -10);
  assert.equal(viewFrameOf(pose), null);
  const frame = viewFrameOf(pose, () => -100);
  const localSea = ({ lat }) => (Math.abs(lat - 8) < 0.1 ? -100 : 0);
  assert.deepEqual(viewFrameOf(pose, localSea), frame);
  const visible = viewFrameTest(frame);
  for (const m of [300, 5000])
    assert.equal(visible({ lat: 8 + m / 111195, lon: 77 }), true);
  for (const lat of [8.54, 7.99])
    assert.equal(visible({ lat, lon: 77 }), false);
});

test('seenHeightM agrees on live records and analyst rows', () => {
  assert.equal(
    seenHeightM({
      rawLat: 1,
      altitude: 10000,
      renderAltitudeM: 10350,
      onGround: false,
    }),
    10350,
  );
  assert.equal(
    seenHeightM({ altitudeM: 10000, renderAltitudeM: 10350, onGround: false }),
    10350,
  );
  assert.equal(
    seenHeightM({ altitudeM: 0, renderAltitudeM: 1650, onGround: true }),
    0,
  );
  assert.equal(seenHeightM({ noradId: 1, altitudeM: 550000 }), 550000);
  assert.equal(seenHeightM({ lat: 1 }), 0);
  assert.equal(seenHeightM({ altitudeM: 3000 }), 3000);
});

test('a roof ahead of a low eye does not stand in for the ground it is over', () => {
  const pose = poseAt(40.75, -73.98, -31, 0, -5);
  const surface = ({ lat }) => (Math.abs(lat - 40.75) < 1e-4 ? -33 : 60);
  assert.equal(viewFrameOf(pose, surface)?.groundM, -33);
});

test('a frame with nothing loaded ahead uses the ground under the eye', () => {
  const pose = poseAt(39.74, -104.99, 1602, 0, -5);
  const surface = ({ lat }) => (Math.abs(lat - 39.74) < 0.05 ? 1600 : null);
  assert.equal(viewFrameOf(pose, surface)?.groundM, 1600);
});

for (const [name, lat, lon, eye, ground, groundM] of [
  ['below the ellipsoid', 40.75, -73.98, -16, -15, -18],
  ['on high ground', 39.74, -104.99, 1602, 1603, 1600],
  ['with no ground known', 40.75, -73.98, -16, null, -18],
]) {
  test(`an eye is never under the ground of its frame: ${name}`, () => {
    const frame = viewFrameOf(poseAt(lat, lon, eye, 0, -5), () => ground);
    assert.equal(frame?.groundM, groundM);
    const visible = viewFrameTest(frame);
    const north = (m) => ({ lat: lat + m / 111195, lon });
    for (const m of [300, 4000]) assert.equal(visible(north(m)), true);
    assert.equal(visible(north(9000)), false);
  });
}

test('a record is tested where its layer draws it, else at its own position', (t) => {
  const { pose } = scenes.nadir;
  const inView = recordFrameTest(viewFrameOf(pose, () => 200));
  const inside = { id: 'a', lat: pose.lat, lon: pose.lon };
  const outside = { id: 'b', lat: 40, lon: pose.lon };
  assert.equal(inView('test-layer', inside), true);
  assert.equal(inView('test-layer', outside), false);
  assert.equal(inView('test-layer', outside, null, inside), true);
  t.after(() => setDrawnPoint('test-layer', () => false));
  let drawn;
  setDrawnPoint('test-layer', (record, id, out) => {
    if ((id ?? record.id) !== 'b') return false;
    Object.assign(out, drawn);
    return true;
  });
  // Under the frame's one ground height, still in front of the limb.
  drawn = fromDegrees(pose.lon, pose.lat, 5);
  assert.equal(inView('test-layer', outside), true);
  assert.equal(inView('test-layer', outside, 'b'), true);
  assert.equal(inView('other-layer', outside), false);
  drawn = fromDegrees(pose.lon, 40, 5);
  assert.equal(inView('test-layer', { ...inside, id: 'b' }), false);
  assert.equal(inView('test-layer', inside), true);
  // Not drawn, but moved on by its layer.
  setDrawnPoint('test-layer', () => inside);
  assert.equal(inView('test-layer', outside), true);
  setDrawnPoint('test-layer', () => outside);
  assert.equal(inView('test-layer', inside), false);
  assert.equal(recordFrameTest(null), null);
});

test('the reach covers every member up to the lookup ceiling', () => {
  let seed = 35791;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (const [pose, groundM = 0] of [
    [scenes.tilt.pose],
    [poseAt(60, 10, 50000, 135, -35)],
    [scenes.antimeridian.pose],
    [scenes.nadir.pose],
    [scenes.flight.pose],
    [poseAt(39.74, -104.99, 2600, 0, -45), 1600],
    [poseAt(8, 77, -50, 0, -10), -100],
  ]) {
    const frame = viewFrameOf(pose, () => groundM);
    const visible = viewFrameTest(frame);
    for (const ceiling of [0, 20000]) {
      const reach = viewFrameReachKm(frame, ceiling);
      const heights = ceiling ? [0, 300, 12000, 20000] : [0];
      for (let i = 0; i < 20000; i++) {
        const at = destinationPoint(
          pose.lat,
          pose.lon,
          random() * 360,
          random() * reach * 1300,
        );
        at.lon = wrapLon(at.lon);
        for (const height of heights) {
          if (visible(at, height)) assert.ok(greatCircleKm(pose, at) <= reach);
        }
      }
    }
  }
  const nadir = viewFrameReachKm(viewFrameOf(scenes.nadir.pose));
  const tilt = viewFrameReachKm(viewFrameOf(scenes.tilt.pose));
  assert.ok(nadir > 370 && nadir < 371);
  assert.ok(tilt > 250 && tilt < 256);
});
