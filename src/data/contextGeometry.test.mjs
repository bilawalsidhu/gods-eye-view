import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contextLine,
  footprintGroundDistance,
  linePointWithinRadius,
  linePointInRect,
  linePointNearestFootprint,
} from './contextGeometry.js';
import { greatCircleKm } from '../geoDistance.js';

test('out-of-range vertices are excluded from rectangle and radius queries', () => {
  const path = contextLine([
    { lat: 0, lon: 181 },
    { lat: 91, lon: 0 },
  ]);
  assert.deepEqual(path.points(), []);
  const center = { lat: 0, lon: 0 };
  assert.equal(
    linePointInRect([path], { west: -1, east: 1, south: -1, north: 1 }, center),
    null,
  );
  assert.equal(linePointWithinRadius([path], center, 100), null);
});

test('spherical clipping uses the valid segment of a path with an out-of-range longitude', () => {
  const from = { lat: 0, lon: -2 };
  const to = { lat: 0, lon: 2 };
  const path = contextLine([from, { lat: 0, lon: 1e10 }, to]);
  assert.deepEqual(path.points(), [from, to]);

  const center = { lat: 0, lon: 0 };
  const point = linePointInRect(
    [path],
    { west: -1, east: 1, south: -1, north: 1 },
    center,
    true,
  );
  assert.equal(point.lat, 0);
  assert.ok(Math.abs(point.lon) < 0.001);
});

test('a line point in the rectangle is the nearest one the visibility test accepts', () => {
  const paths = [
    contextLine([
      { lat: 0, lon: -1 },
      { lat: 0, lon: 1 },
    ]),
  ];
  const rect = { west: -1, east: 1, south: -1, north: 1 };
  const nearest = (visible) =>
    linePointInRect(paths, rect, { lat: 0.5, lon: 0 }, false, visible);
  const point = nearest((at) => at.lon > 0.4);
  assert.ok(point.lon > 0.4 && point.lon < 0.41);
  assert.equal(
    nearest(() => false),
    null,
  );
});

test('a point on the far side of the globe is not inside the view footprint', () => {
  const eye = { lat: 36, lon: -118 };
  const corners = [
    { lat: 56, lon: -143 },
    { lat: 56, lon: -93 },
    { lat: 16, lon: -98 },
    { lat: 16, lon: -138 },
  ];
  const distance = footprintGroundDistance(corners, eye, 3_000_000);
  assert.ok(distance, 'a footprint distance function');
  assert.equal(distance(eye), 0, 'the centre is inside');
  const nearOutside = distance({ lat: 14, lon: -118 });
  assert.ok(
    nearOutside > 0 && nearOutside < 1000,
    `near exterior point ${nearOutside}`,
  );
  const antipode = distance({ lat: -36, lon: 62 });
  const pariaman = distance({ lat: -0.62, lon: 100.12 });
  assert.ok(antipode > 5000, `antipode is ${antipode} km from the view`);
  assert.ok(pariaman > 5000, `Pariaman is ${pariaman} km from the view`);
});

test('refining a long line to the view edge stops at its budget', () => {
  const line = contextLine(
    Array.from({ length: 20_001 }, (_, i) => ({ lat: 1, lon: i * 0.001 })),
  );
  let calls = 0;
  const distanceToFootprint = (p) => {
    calls++;
    return greatCircleKm(p, { lat: 0, lon: p.lon });
  };
  const result = linePointNearestFootprint(
    [line],
    distanceToFootprint,
    Infinity,
    () => 0,
    { left: 10_000 },
  );
  assert.ok(calls <= 10_100, `distance calls: ${calls}`);
  assert.ok(result.at);
  assert.ok(Math.abs(result.at.lat - 1) < 1e-9);
  assert.ok(
    Math.abs(
      result.km - greatCircleKm({ lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ) < 0.01,
  );
});

test('the distance to a view footprint is the one the vector sums gave, bit for bit', async () => {
  const { acosClamped, add, dot, magnitude, scale, sub, unitVector } =
    await import('../geo/vector.js');
  const { EARTH_RADIUS_KM } = await import('../geoDistance.js');
  // The closure as it was, made from the same vertices and edges.
  const before = (vertices, edges, up, horizon) => {
    const contains = (point) =>
      dot(point, up) >= horizon - 1e-12 &&
      edges.every(({ normal, offset }) => dot(normal, point) >= offset - 1e-12);
    return (at) => {
      const point = at.x === undefined ? unitVector(at.lat, at.lon) : at;
      if (contains(point)) return 0;
      let nearest = Math.max(...vertices.map((vertex) => dot(point, vertex)));
      for (const { normal, offset, radius } of edges) {
        const tangent = sub(point, scale(normal, dot(normal, point)));
        const length = magnitude(tangent);
        if (length < 1e-12) continue;
        const projected = add(
          scale(normal, offset),
          scale(tangent, radius / length),
        );
        if (contains(projected))
          nearest = Math.max(nearest, dot(point, projected));
      }
      return EARTH_RADIUS_KM * acosClamped(nearest);
    };
  };
  // Its inputs, worked out as footprintGroundDistance works them out, are not
  // exported: compare the two through points around many views instead,
  // with the old closure rebuilt from the same planes by a second call.
  let seed = 9;
  const random = () =>
    (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let checked = 0;
  for (let v = 0; v < 60; v++) {
    const eye = { lat: -60 + 120 * random(), lon: -180 + 360 * random() };
    const w = 2 + 30 * random();
    const h = 2 + 20 * random();
    const corners = [
      { lat: eye.lat + h, lon: eye.lon - w },
      { lat: eye.lat + h, lon: eye.lon + w },
      { lat: eye.lat - h, lon: eye.lon + w * 0.8 },
      { lat: eye.lat - h, lon: eye.lon - w * 0.8 },
    ];
    const heightM = 200_000 + 6_000_000 * random();
    const got = footprintGroundDistance(corners, eye, heightM);
    const planes = footprintGroundDistance.planesForTest?.(
      corners,
      eye,
      heightM,
    );
    if (!got || !planes) continue;
    const want = before(
      planes.vertices,
      planes.edges,
      planes.up,
      planes.horizon,
    );
    for (let k = 0; k < 80; k++) {
      const at =
        k % 4 === 0
          ? unitVector(-90 + 180 * random(), -180 + 360 * random())
          : { lat: -90 + 180 * random(), lon: -180 + 360 * random() };
      assert.ok(Object.is(got(at), want(at)), `view ${v} point ${k}`);
      checked++;
    }
    // Points just off each edge's pole, where the tangent is short.
    for (const { normal } of planes.edges)
      for (const off of [0, 1e-5, 3e-4, 2e-3]) {
        const x = -normal.x + off;
        const y = -normal.y - off / 2;
        const z = -normal.z + off / 3;
        const n = Math.hypot(x, y, z);
        const at = { x: x / n, y: y / n, z: z / n };
        assert.ok(Object.is(got(at), want(at)), `view ${v} near a pole`);
        checked++;
      }
  }
  assert.ok(checked > 3000, `${checked} points`);
});
