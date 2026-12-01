import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { geodesicAt, geodesicLine, surfaceDistance } from './geodesic.js';

test('surface distance matches the default renderer’s geodesic', () => {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const d = Math.PI / 180;
  const geodesic = new Cesium.EllipsoidGeodesic();
  for (let i = 0; i < 400; i++) {
    const start = {
      lon: (random() * 360 - 180) * d,
      lat: (random() * 170 - 85) * d,
    };
    // Near pairs, as a nearby-sites query asks, and far ones short of antipodal.
    const reach = i % 2 ? 2 : 120;
    const end = {
      lon: start.lon + (random() * 2 - 1) * reach * d,
      lat:
        Math.max(
          -89,
          Math.min(89, start.lat / d + (random() * 2 - 1) * reach),
        ) * d,
    };
    geodesic.setEndPoints(
      new Cesium.Cartographic(start.lon, start.lat, 0),
      new Cesium.Cartographic(end.lon, end.lat, 0),
    );
    const expected = geodesic.surfaceDistance;
    assert.ok(
      Math.abs(surfaceDistance(start, end) - expected) <=
        1e-9 * Math.max(1, expected),
      `${i}: ${surfaceDistance(start, end)} vs ${expected}`,
    );
  }
});

test('the same point is no distance away, and nearly antipodal points still answer', () => {
  const p = { lon: 0.3, lat: 0.7 };
  assert.equal(surfaceDistance(p, p), 0);
  const far = surfaceDistance(
    { lon: 0, lat: 0 },
    { lon: Math.PI - 1e-9, lat: 0 },
  );
  assert.ok(Number.isFinite(far) && far > 1.9e7);
});

test('antipodal distances and endpoints match geographiclib', () => {
  const d = Math.PI / 180;
  const cases = [
    [0, 0, 0, 180, 20003931.459],
    [0, 0, 0.5, 179.7, 19944127.421],
    [10, 20, -10.1, -159.9, 19992082.268],
    [30, 40, -30, -140, 20003931.459],
  ];
  const longitudeDelta = (a, b) => {
    let delta = (a - b) % 360;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    return delta;
  };
  for (const [lat1, lon1, lat2, lon2, reference] of cases) {
    const line = geodesicLine(lon1 * d, lat1 * d, lon2 * d, lat2 * d);
    assert.ok(
      Math.abs(line.distance - reference) <= 1,
      `${lat1},${lon1} -> ${lat2},${lon2}: ${line.distance} vs ${reference}`,
    );
    const end = line.at(1);
    assert.ok(
      Math.abs(end.lat / d - lat2) <= 1e-6 &&
        Math.abs(longitudeDelta(end.lon / d, lon2)) <= 1e-6,
      `${lat1},${lon1} -> ${lat2},${lon2}: endpoint ${end.lon / d},${end.lat / d}`,
    );
  }
});

test('ordinary control distances remain unchanged', () => {
  const d = Math.PI / 180;
  assert.equal(
    surfaceDistance(
      { lon: -0.1278 * d, lat: 51.5074 * d },
      { lon: 2.3522 * d, lat: 48.8566 * d },
    ),
    343923.1200906852,
  );
  assert.equal(
    surfaceDistance(
      { lon: 151.2093 * d, lat: -33.8688 * d },
      { lon: -70.6693 * d, lat: -33.4489 * d },
    ),
    11368984.480294086,
  );
});

test('a point along the geodesic is the default renderer’s', () => {
  let seed = 23;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const d = Math.PI / 180;
  for (let i = 0; i < 200; i++) {
    const start = new Cesium.Cartographic(
      (random() * 360 - 180) * d,
      (random() * 170 - 85) * d,
    );
    const reach = i % 2 ? 3 : 90;
    const end = new Cesium.Cartographic(
      start.longitude + (random() * 2 - 1) * reach * d,
      Math.max(
        -89,
        Math.min(89, start.latitude / d + (random() * 2 - 1) * reach),
      ) * d,
    );
    const geodesic = new Cesium.EllipsoidGeodesic(start, end);
    for (const fraction of [0, 0.25, 0.5, 0.9, 1]) {
      const theirs = geodesic.interpolateUsingFraction(fraction);
      const ours = geodesicAt(
        start.longitude,
        start.latitude,
        end.longitude,
        end.latitude,
        fraction,
      );
      assert.ok(
        Math.abs(ours.lon - theirs.longitude) <= 1e-12 &&
          Math.abs(ours.lat - theirs.latitude) <= 1e-12,
        `${i} @ ${fraction}: ${ours.lon},${ours.lat} vs ${theirs.longitude},${theirs.latitude}`,
      );
    }
  }
});
