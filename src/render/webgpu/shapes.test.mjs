// node --test src/render/webgpu/shapes.test.mjs
import assert from 'node:assert/strict';
import { densify, shapeMesh, shapeRings } from './shapes.js';
import { toLonLatH } from '../../geo/ellipsoid.js';

const close = (a, b, eps) => Math.abs(a - b) <= eps;

// Densify splits long edges and crosses the antimeridian the short way.
const d = densify([
  { lon: 179.9, lat: 0, height: 0 },
  { lon: -179.9, lat: 0, height: 0 },
  { lon: -179.9, lat: 1, height: 0 },
]);
assert.ok(
  d.every((q) => Math.abs(q.lon) >= 179.5 || q.lon > 179),
  'never wraps the long way',
);
assert.ok(d.length >= 3 + 4, 'the 1° edges are split');

// A rectangle: four corners at its height, its centre unchanged by rotation.
const rect = shapeRings({
  kind: 'rectangle',
  rect: { west: 10, south: 40, east: 12, north: 42 },
  height: 5,
})[0];
assert.deepEqual(
  rect.map((q) => [q.lon, q.lat, q.height]),
  [
    [10, 40, 5],
    [12, 40, 5],
    [12, 42, 5],
    [10, 42, 5],
  ],
);
const turned = shapeRings({
  kind: 'rectangle',
  rect: { west: 10, south: 40, east: 12, north: 42 },
  rotation: 0.3,
})[0];
assert.ok(close(turned.reduce((s, q) => s + q.lon, 0) / 4, 11, 1e-9));

// An ellipse: every point at the semi-axes' distance range from the centre.
const ell = shapeRings({
  kind: 'ellipse',
  center: { lon: -9, lat: 38.7, height: 0 },
  semiMajor: 2000,
  semiMinor: 1000,
})[0];
const R = 6371000;
const dist = (q) => {
  const dLat = (q.lat - 38.7) * (Math.PI / 180) * R;
  const dLon =
    (q.lon + 9) * (Math.PI / 180) * R * Math.cos((38.7 * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
};
assert.ok(ell.every((q) => dist(q) > 990 && dist(q) < 2010));
// rotation 0: the major axis points east (as Cesium draws it).
assert.ok(
  close(dist(ell[0]), 2000, 15) &&
    ell[0].lon > -9 &&
    close(ell[0].lat, 38.7, 1e-4),
);

// A square with a hole: triangles cover the outer area minus the hole.
const sq = (w, s, e, n) => [
  { lon: w, lat: s, height: 0 },
  { lon: e, lat: s, height: 0 },
  { lon: e, lat: n, height: 0 },
  { lon: w, lat: n, height: 0 },
];
const holed = shapeMesh({
  geometry: {
    kind: 'polygon',
    rings: [sq(0, 0, 0.2, 0.2), sq(0.05, 0.05, 0.15, 0.15)],
  },
});
assert.ok(holed.triangles.length % 9 === 0 && holed.triangles.length > 0);
const centre = { x: 0, y: 0, z: 0 };
for (let i = 0; i < holed.triangles.length; i += 9) {
  centre.x =
    (holed.triangles[i] + holed.triangles[i + 3] + holed.triangles[i + 6]) / 3;
  centre.y =
    (holed.triangles[i + 1] + holed.triangles[i + 4] + holed.triangles[i + 7]) /
    3;
  centre.z =
    (holed.triangles[i + 2] + holed.triangles[i + 5] + holed.triangles[i + 8]) /
    3;
  const c = toLonLatH(centre);
  assert.ok(
    !(c.lon > 0.05 && c.lon < 0.15 && c.lat > 0.05 && c.lat < 0.15),
    'no triangle inside the hole',
  );
}
assert.equal(holed.outlines.length, 2);

// Extruded: the top face at the extrude height, plus side quads.
const box = shapeMesh({
  geometry: { kind: 'polygon', rings: [sq(0, 0, 0.1, 0.1)] },
  extrudeHeight: 500,
});
const flatOnly = shapeMesh({
  geometry: { kind: 'polygon', rings: [sq(0, 0, 0.1, 0.1)] },
});
assert.ok(box.triangles.length > flatOnly.triangles.length, 'sides added');
const top = toLonLatH({
  x: box.triangles[0],
  y: box.triangles[1],
  z: box.triangles[2],
});
assert.ok(close(top.height, 500, 1e-3));

// A wall: two quads for three positions.
const wall = shapeMesh({
  geometry: {
    kind: 'wall',
    positions: [
      { lon: 0, lat: 0, height: 100 },
      { lon: 0.01, lat: 0, height: 100 },
      { lon: 0.02, lat: 0, height: 100 },
    ],
  },
});
assert.equal(wall.triangles.length, 2 * 6 * 3);
console.log('ok: densify, rectangle, ellipse, holes, extrusion, wall');
