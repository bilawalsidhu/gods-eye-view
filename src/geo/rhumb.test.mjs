import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { densifyRhumb, rhumbLine } from './rhumb.js';

const d = Math.PI / 180;

test('a rhumb line is the default renderer’s, length and points', () => {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cases = [
    [
      [-40, 35],
      [-30, 40],
    ],
    [
      [170, -10],
      [-170, 12],
    ],
    [
      [10, 20],
      [60, 20],
    ],
    [
      [5, -60],
      [5, 70],
    ],
  ];
  for (let i = 0; i < 40; i++)
    cases.push([
      [random() * 360 - 180, random() * 160 - 80],
      [random() * 360 - 180, random() * 160 - 80],
    ]);
  for (const [[lonA, latA], [lonB, latB]] of cases) {
    const start = { lon: lonA * d, lat: latA * d };
    const end = { lon: lonB * d, lat: latB * d };
    let cesium;
    try {
      cesium = new Cesium.EllipsoidRhumbLine(
        new Cesium.Cartographic(start.lon, start.lat),
        new Cesium.Cartographic(end.lon, end.lat),
      );
    } catch {
      continue; // antipodal: the renderer refuses it too
    }
    const line = rhumbLine(start, end);
    assert.ok(
      Math.abs(line.distance - cesium.surfaceDistance) <=
        1e-9 * cesium.surfaceDistance + 1e-6,
      `${lonA},${latA} → ${lonB},${latB}`,
    );
    assert.ok(Math.abs(line.heading - cesium.heading) < 1e-12);
    for (const f of [0.1, 0.5, 0.9]) {
      const ours = line.at(line.distance * f);
      const theirs = cesium.interpolateUsingSurfaceDistance(
        cesium.surfaceDistance * f,
      );
      assert.ok(Math.abs(ours.lon - theirs.longitude) < 1e-12);
      assert.ok(Math.abs(ours.lat - theirs.latitude) < 1e-12);
    }
  }
});

test('a densified path keeps its points and spaces the rest under the granularity', () => {
  const path = [
    { lon: -40 * d, lat: 35 * d },
    { lon: -39.95 * d, lat: 35 * d },
    { lon: -30 * d, lat: 40 * d },
  ];
  const dense = densifyRhumb(path, 9999);
  assert.equal(dense[0], path[0]);
  assert.equal(dense[1], path[1], 'a short leg adds nothing');
  assert.equal(dense.at(-1), path[2]);
  const leg = rhumbLine(path[1], path[2]);
  assert.equal(dense.length, 2 + Math.ceil(leg.distance / 9999));
  for (let i = 2; i < dense.length; i++)
    assert.ok(rhumbLine(dense[i - 1], dense[i]).distance < 9999);
  assert.deepEqual(densifyRhumb([path[0]]), [path[0]]);
});

test('a densified path is the one each leg rhumb line places, bit for bit', () => {
  /** The path as each leg's rhumbLine split it before. */
  const byLines = (points, granularity) => {
    const out = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const line = rhumbLine(points[i - 1], points[i]);
      if (line.distance >= granularity) {
        const parts = Math.ceil(line.distance / granularity);
        const step = line.distance / parts;
        for (let k = 1; k < parts; k++) out.push(line.at(step * k));
      }
      out.push(points[i]);
    }
    return out;
  };
  // Due north and south, a hair off them, and legs just off due east at
  // either side of each threshold (1e-8 and 1e-8 * pi / 2 radians).
  const edges = [];
  for (const lat of [0, 0.5, -0.9, 1.2]) {
    edges.push([
      { lon: 0.3, lat },
      { lon: 0.3, lat: lat + 0.4 },
    ]);
    edges.push([
      { lon: 0.3, lat },
      { lon: 0.3 + 1e-12, lat: lat - 0.4 },
    ]);
    edges.push([
      { lon: -3.1, lat },
      { lon: 3.1, lat: lat + 1e-11 },
    ]);
    for (const off of [0, 9e-9, 1.1e-8, 1.3e-8, 1.6e-8, 1e-7])
      edges.push([
        { lon: 0.1, lat },
        { lon: 0.6, lat: lat + off * 0.5 },
      ]);
  }
  for (const path of edges)
    for (const granularity of [9999, 50_000]) {
      const got = densifyRhumb(path, granularity);
      const want = byLines(path, granularity);
      assert.equal(got.length, want.length);
      for (let i = 0; i < got.length; i++)
        assert.ok(
          Object.is(got[i].lon, want[i].lon) &&
            Object.is(got[i].lat, want[i].lat),
          `edge ${JSON.stringify(path)} point ${i}`,
        );
    }
  let seed = 7;
  const random = () =>
    (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const R = Math.PI / 180;
  for (let k = 0; k < 200; k++) {
    const path = [];
    let lon = -180 + 360 * random();
    let lat = -80 + 160 * random();
    for (let i = 0; i < 2 + (k % 25); i++) {
      if (random() > 0.2)
        lat = Math.max(-85, Math.min(85, lat + (random() - 0.5) * 10));
      lon += (random() - 0.4) * 12;
      if (lon > 180) lon -= 360;
      path.push({ lon: lon * R, lat: lat * R });
    }
    for (const granularity of [9999, 50_000, 1e9]) {
      const got = densifyRhumb(path, granularity);
      const want = byLines(path, granularity);
      assert.equal(got.length, want.length);
      for (let i = 0; i < got.length; i++)
        assert.ok(
          Object.is(got[i].lon, want[i].lon) &&
            Object.is(got[i].lat, want[i].lat),
          `path ${k} point ${i}`,
        );
    }
  }
});
