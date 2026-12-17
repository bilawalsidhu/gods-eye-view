// Area geometry: containment over full MultiPolygons (islands, holes, the
// antimeridian), OSM relation assembly and display copies that never touch the
// counting geometry.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  circleRing,
  displayParts,
  multiPolygonAreaKm2,
  multiPolygonCounts,
  normalizeMultiPolygon,
  pointInPreparedArea,
  prepareArea,
} from './areaGeometry.js';

const square = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

test('a point on an island counts, not only on the largest part', () => {
  // Mainland 0..10, island 20..22: the old largest-ring shortcut dropped the island.
  const area = prepareArea([[square(0, 0, 10, 10)], [square(20, 0, 22, 2)]]);
  assert.equal(pointInPreparedArea(area, 5, 5), true);
  assert.equal(pointInPreparedArea(area, 1, 21), true);
  assert.equal(pointInPreparedArea(area, 1, 15), false);
});

test('a point inside a hole is outside the area', () => {
  const area = prepareArea([[square(0, 0, 10, 10), square(4, 4, 6, 6)]]);
  assert.equal(pointInPreparedArea(area, 5, 5), false);
  assert.equal(pointInPreparedArea(area, 2, 2), true);
  // An island inside the hole (an enclave within an enclave) counts again.
  const nested = prepareArea([
    [square(0, 0, 10, 10), square(3, 3, 7, 7)],
    [square(4, 4, 6, 6)],
  ]);
  assert.equal(pointInPreparedArea(nested, 5, 5), true);
  assert.equal(pointInPreparedArea(nested, 3.5, 3.5), false);
});

test('a ring crossing the antimeridian contains points on both sides', () => {
  // 175E → 175W as one continuous ring (a drawn box over Fiji).
  const ring = [
    [175, -20],
    [-175, -20],
    [-175, -15],
    [175, -15],
    [175, -20],
  ];
  const area = prepareArea([[ring]]);
  assert.equal(area.crossesAntimeridian, true);
  assert.equal(pointInPreparedArea(area, -17, 178), true);
  assert.equal(pointInPreparedArea(area, -17, -178), true);
  assert.equal(pointInPreparedArea(area, -17, 0), false);
  assert.equal(pointInPreparedArea(area, -17, 170), false);
  // bbox is west > east across the line.
  assert.deepEqual(area.bbox, [175, -20, -175, -15]);
  // Area of a 10°×5° box near 17°S, not the 350° long way round.
  const km2 = multiPolygonAreaKm2([[ring]]);
  assert.ok(km2 > 500_000 && km2 < 620_000, `area ${km2}`);
});

test('a multipolygon split at ±180 keeps a tight bbox', () => {
  const area = prepareArea([
    [square(177, -19, 180, -16)],
    [square(-180, -19, -178, -16)],
  ]);
  assert.equal(area.crossesAntimeridian, true);
  assert.deepEqual(area.bbox, [177, -19, -178, -16]);
  assert.equal(pointInPreparedArea(area, -17, -179), true);
  assert.equal(pointInPreparedArea(area, -17, 179), true);
});

test('a crossing part and a separate island share one tight longitude frame', () => {
  const crossing = [
    [175, -20],
    [-175, -20],
    [-175, -15],
    [175, -15],
    [175, -20],
  ];
  const area = prepareArea([[crossing], [square(-170, -19, -160, -16)]]);
  assert.equal(area.crossesAntimeridian, true);
  assert.deepEqual(area.bbox, [175, -20, -160, -15]);
  assert.equal(pointInPreparedArea(area, -17, 178), true);
  assert.equal(pointInPreparedArea(area, -17, -165), true);
  assert.equal(pointInPreparedArea(area, -17, 0), false);
});

test('normalization closes rings and drops degenerate parts', () => {
  const multi = normalizeMultiPolygon({
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      [
        [0.2, 0.2],
        [0.2, 0.2],
      ],
    ],
  });
  assert.equal(multi.length, 1);
  assert.equal(multi[0].length, 1, 'degenerate hole dropped');
  assert.deepEqual(multi[0][0][0], multi[0][0][3]);
  assert.equal(
    normalizeMultiPolygon({ type: 'LineString', coordinates: [] }),
    null,
  );
  assert.equal(
    normalizeMultiPolygon([
      [
        [0, 0],
        [1, 1],
      ],
    ]),
    null,
  );
});

test('area subtracts holes and counts parts', () => {
  const coords = [
    [square(0, 0, 1, 1), square(0.25, 0.25, 0.75, 0.75)],
    [square(5, 5, 6, 6)],
  ];
  const whole = multiPolygonAreaKm2([[square(0, 0, 1, 1)]]);
  const km2 = multiPolygonAreaKm2(coords);
  assert.ok(km2 < whole * 2 && km2 > whole * 1.7, `${km2} vs ${whole}`);
  assert.deepEqual(multiPolygonCounts(coords), { parts: 2, holes: 1 });
});

test('display copies are bounded and leave the counting geometry intact', () => {
  const dense = [];
  for (let i = 0; i < 20_000; i += 1) {
    const a = (i / 20_000) * Math.PI * 2;
    dense.push([
      Math.cos(a) * (1 + 0.01 * Math.sin(a * 200)),
      Math.sin(a) * (1 + 0.01 * Math.sin(a * 200)),
    ]);
  }
  dense.push(dense[0].slice());
  const coords = [[dense]];
  const snapshot = JSON.stringify(coords);
  const shown = displayParts(coords, { maxVertices: 2000 });
  const total = shown.parts.reduce((sum, p) => sum + p.outer.length, 0);
  assert.ok(total <= 2000, `${total} vertices`);
  assert.equal(JSON.stringify(coords), snapshot, 'input untouched');
  // A point the simplified copy might shave off still counts on the original.
  const area = prepareArea(coords);
  assert.equal(pointInPreparedArea(area, 0, 0), true);
});

test('display copies keep the largest parts first', () => {
  const coords = [
    [square(0, 0, 1, 1)],
    [square(10, 10, 15, 15)],
    [square(20, 20, 20.1, 20.1)],
  ];
  const shown = displayParts(coords, { maxParts: 2 });
  assert.equal(shown.totalParts, 3);
  assert.equal(shown.drawnParts, 2);
  assert.equal(shown.parts[0].outer[0][0], 10);
});

test('a circle ring is closed and about the requested radius', () => {
  const ring = circleRing(37.8, -122.39, 500);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  const km2 = multiPolygonAreaKm2([[ring]]);
  assert.ok(Math.abs(km2 - Math.PI * 0.25) < 0.02, `${km2}`);
});

/** The same answer without the parts grid: every part tested. */
const scanned = (prepared) => ({ ...prepared, grid: null });

test('the parts grid answers exactly as testing every part, across the antimeridian and past ±180', () => {
  // A fixed xorshift sequence: the same areas and points on every run.
  let seed = 0x1b873593;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x100000000;
  };
  const edges = [-180, 180, -179.99, 179.99, 0, 90, -90];
  const pick = (values) => values[Math.floor(next() * values.length)];
  let inside = 0;
  for (let area = 0; area < 60; area++) {
    const parts = [];
    const count = 9 + Math.floor(next() * 300);
    for (let i = 0; i < count; i++) {
      const lat = -80 + next() * 150;
      const height = next() * 10;
      const kind = next();
      let west;
      let east;
      if (kind < 0.15) {
        // Ends exactly on ±180 or another round meridian.
        east = pick(edges);
        west = east - next() * 30;
      } else if (kind < 0.3) {
        // Crosses the antimeridian as one ring (unwrapped to past 180).
        west = 170 + next() * 9;
        east = west + 2 + next() * 20;
      } else if (kind < 0.35) {
        // Nearly round the world.
        west = -179.5;
        east = 179.5;
      } else {
        west = -180 + next() * 350;
        east = west + next() * 8;
      }
      const ring = square(west, lat, east, lat + height);
      const hole =
        kind > 0.8
          ? [
              square(
                west + (east - west) / 4,
                lat + height / 4,
                east - (east - west) / 4,
                lat + (3 * height) / 4,
              ),
            ]
          : [];
      parts.push([ring, ...hole]);
    }
    const prepared = prepareArea(parts);
    assert.ok(prepared.grid, `area ${area} is gridded`);
    const plain = scanned(prepared);
    const lons = [-540, -360, -180, 180, 360, 539.9, ...edges];
    for (let i = 0; i < 2000; i++) {
      const lat = i % 10 === 0 ? pick([-90, 90, 0]) : -85 + next() * 170;
      const lon =
        i % 4 === 0
          ? pick(lons) + (next() < 0.5 ? 0 : 1e-9)
          : -200 + next() * 400;
      const expected = pointInPreparedArea(plain, lat, lon);
      if (expected) inside++;
      assert.equal(
        pointInPreparedArea(prepared, lat, lon),
        expected,
        `area ${area} at ${lat},${lon}`,
      );
    }
    // Every part's corners, the closest points to a cell edge.
    for (const [ring] of parts)
      for (const [lon, lat] of ring)
        assert.equal(
          pointInPreparedArea(prepared, lat, lon),
          pointInPreparedArea(plain, lat, lon),
          `area ${area} at corner ${lat},${lon}`,
        );
  }
  assert.ok(inside > 1000, `inside ${inside}`);
});

test('a part ending on 180 answers a point given as 180, −180 or 540 as testing every part does', () => {
  const parts = Array.from({ length: 12 }, (_, i) => [
    square(-170 + i, -10, -169.5 + i, 10),
  ]);
  parts.push(
    [square(170, -10, 180, 10)],
    [
      [
        [175, 20],
        [180, 25],
        [175, 30],
        [175, 20],
      ],
    ],
  );
  const prepared = prepareArea(parts);
  assert.ok(prepared.grid);
  for (const lat of [-10, -5, 0, 10, 20, 22, 25, 28])
    for (const lon of [180, -180, 540, -540, 179.999999, -179.999999])
      assert.equal(
        pointInPreparedArea(prepared, lat, lon),
        pointInPreparedArea(scanned(prepared), lat, lon),
        `${lat},${lon}`,
      );
});

test('parts that would fill the grid fall back to testing every part', () => {
  // Overlapping near-global parts: indexing them would store millions of
  // references for no saving.
  const parts = Array.from({ length: 4000 }, (_, i) => [
    square(-85 + (i % 7) * 0.01, -80, 85, 80 - (i % 5) * 0.01),
  ]);
  const prepared = prepareArea(parts);
  assert.equal(prepared.grid, null);
  assert.equal(pointInPreparedArea(prepared, 10, 20), true);
  assert.equal(pointInPreparedArea(prepared, 10, 120), false);
  // Few parts are not indexed either.
  assert.equal(prepareArea([[square(0, 0, 1, 1)]]).grid, null);
});
