import assert from 'node:assert/strict';
import { test } from 'node:test';
import { multiPolygonAreaKm2 } from '../data/areaGeometry.js';
import { bufferOutline, bufferedScope, TooManyPointsError } from './buffer.js';

const KM_PER_DEG = 111.32;

/** A square `side` km wide centred on (lat, lon), as a GeoJSON ring. */
function squareRing(lat, lon, side) {
  const dLat = side / 2 / KM_PER_DEG;
  const dLon = side / 2 / (KM_PER_DEG * Math.cos((lat * Math.PI) / 180));
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
    [lon - dLon, lat - dLat],
  ];
}

const polygon = (...rings) => ({ type: 'Polygon', coordinates: rings });
const multiOf = (geo) =>
  geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates;
const areaOf = (geo) => multiPolygonAreaKm2(multiOf(geo));
const near = (actual, expected, share, what) =>
  assert.ok(
    Math.abs(actual - expected) <= expected * share,
    `${what}: ${actual.toFixed(2)} km² is not within ${share * 100}% of ${expected.toFixed(2)}`,
  );
const vertices = (geo) =>
  multiOf(geo).reduce(
    (sum, poly) => sum + poly.reduce((n, ring) => n + ring.length, 0),
    0,
  );

test('grows a 10 km square by 2 km', async () => {
  const square = polygon(squareRing(39, -120, 10));
  const grown = await bufferOutline(square, 2);
  near(areaOf(grown), areaOf(square) + 4 * 10 * 2 + Math.PI * 4, 0.01, 'area');
});

test('shrinks a 10 km square by 1 km', async () => {
  const shrunk = await bufferOutline(polygon(squareRing(39, -120, 10)), -1);
  near(areaOf(shrunk), 64, 0.01, 'area');
});

test('a shrink that leaves nothing is null', async () => {
  assert.equal(await bufferOutline(polygon(squareRing(39, -120, 6)), -5), null);
});

test('a line becomes a corridor', async () => {
  const dLon = 10 / (KM_PER_DEG * Math.cos((39 * Math.PI) / 180));
  const line = {
    type: 'LineString',
    coordinates: [
      [-120 - dLon, 39],
      [-120 + dLon, 39],
    ],
  };
  const corridor = await bufferOutline(line, 1);
  assert.equal(corridor.type, 'Polygon');
  near(areaOf(corridor), 20 * 2 + Math.PI, 0.01, 'area');
});

test("a lake's island closes when the buffer covers it", async () => {
  const lake = polygon(
    squareRing(39, -120, 20),
    squareRing(39, -120, 1).reverse(),
  );
  const covered = await bufferOutline(lake, 1);
  assert.equal(covered.type, 'Polygon');
  assert.equal(covered.coordinates.length, 1, 'no holes left');
  const kept = await bufferOutline(lake, 0.2);
  assert.equal(kept.coordinates.length, 2, 'one hole left');
  const hole = multiPolygonAreaKm2([[kept.coordinates[1]]]);
  near(hole, 0.6 * 0.6, 0.05, 'hole');
});

test('overlapping parts merge', async () => {
  const gap = (5 + 1) / (KM_PER_DEG * Math.cos((39 * Math.PI) / 180));
  const parts = {
    type: 'MultiPolygon',
    coordinates: [[squareRing(39, -120, 5)], [squareRing(39, -120 + gap, 5)]],
  };
  const merged = await bufferOutline(parts, 1);
  assert.equal(merged.type, 'Polygon');
  assert.equal(merged.coordinates.length, 1);
});

test('crosses the antimeridian', async () => {
  const ring = [
    [179.9, -17.1],
    [-179.9, -17.1],
    [-179.9, -16.9],
    [179.9, -16.9],
    [179.9, -17.1],
  ];
  const square = polygon(ring);
  const grown = await bufferOutline(square, 1);
  for (const poly of multiOf(grown))
    for (const r of poly)
      for (const [lon] of r)
        assert.ok(lon >= -180 && lon <= 180, `longitude ${lon}`);
  const wide = 0.2 * KM_PER_DEG * Math.cos((17 * Math.PI) / 180);
  const tall = 0.2 * KM_PER_DEG;
  near(
    areaOf(grown),
    areaOf(square) + 2 * (wide + tall) + Math.PI,
    0.02,
    'area',
  );
});

test('stays under 4,000 vertices', async () => {
  const ring = [];
  for (let i = 0; i < 2000; i += 1) {
    const a = (i / 2000) * 2 * Math.PI;
    ring.push([
      -120 + (10 * Math.cos(a)) / (KM_PER_DEG * Math.cos((39 * Math.PI) / 180)),
      39 + (10 * Math.sin(a)) / KM_PER_DEG,
    ]);
  }
  ring.push(ring[0]);
  const grown = await bufferOutline(polygon(ring), 5);
  assert.ok(vertices(grown) <= 4000, `${vertices(grown)} vertices`);
  near(areaOf(grown), Math.PI * 15 * 15, 0.01, 'area');
});

test('a negative buffer on a line throws', async () => {
  await assert.rejects(
    bufferOutline(
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0.1, 0],
        ],
      },
      -1,
    ),
    TypeError,
  );
});

test('bufferedScope rebuilds the area and keeps the original', async () => {
  const outline = polygon(squareRing(39, -120, 10));
  const scope = {
    kind: 'aoi',
    geometry: 'polygon',
    positions: outline.coordinates[0].slice(0, -1).map(([lon, lat]) => ({
      lat,
      lon,
    })),
    outline,
    name: 'Lake',
  };
  const grown = await bufferedScope(scope, 2);
  assert.equal(grown.kind, 'aoi');
  assert.equal(grown.geometry, 'polygon');
  assert.equal(grown.name, 'Lake');
  near(areaOf(grown.outline), areaOf(outline) + 80 + Math.PI * 4, 0.01, 'area');
  const ring = grown.outline.coordinates[0];
  assert.deepEqual(
    grown.positions,
    ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
  );
  assert.deepEqual(grown.buffer, { km: 2, original: outline });
  assert.equal(await bufferedScope(scope, -5.5), null);
});

test('bufferedScope builds an outline from positions when the scope has none', async () => {
  const ring = squareRing(39, -120, 10).slice(0, -1);
  const grown = await bufferedScope(
    {
      kind: 'aoi',
      geometry: 'polygon',
      positions: ring.map(([lon, lat]) => ({ lat, lon })),
    },
    1,
  );
  near(areaOf(grown.outline), 100 + 40 + Math.PI, 0.02, 'area');
});

test('a point becomes a disc, and cannot be shrunk', async () => {
  const point = { type: 'Point', coordinates: [-120, 39] };
  const disc = await bufferOutline(point, 1);
  assert.equal(disc.type, 'Polygon');
  near(areaOf(disc), Math.PI, 0.01, 'area');
  await assert.rejects(bufferOutline(point, -1), TypeError);
});

test('bufferedScope grows a dropped pin into an area round it', async () => {
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 39, lon: -120 }],
    outline: { type: 'Point', coordinates: [-120, 39] },
  };
  const grown = await bufferedScope(pin, 2);
  assert.equal(grown.geometry, 'polygon');
  near(areaOf(grown.outline), Math.PI * 4, 0.01, 'area');
  assert.deepEqual(grown.buffer.original, pin.outline);
  // A pin with positions only grows the same way.
  const bare = await bufferedScope({ ...pin, outline: undefined }, 2);
  near(areaOf(bare.outline), Math.PI * 4, 0.01, 'area');
});

/** Whether `[lon, lat]` falls inside one of `geo`'s outer rings. */
function covers(geo, [lon, lat]) {
  return multiOf(geo).some(([ring]) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > lat !== yj > lat &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
      )
        inside = !inside;
    }
    return inside;
  });
}

test('a track in two pieces grows round each piece and keeps the gap', async () => {
  const track = {
    type: 'MultiLineString',
    coordinates: [
      [
        [10, 0],
        [10.05, 0],
      ],
      [
        [10.15, 0],
        [10.2, 0],
      ],
    ],
  };
  const grown = await bufferedScope(
    { kind: 'aoi', geometry: 'line', positions: [], outline: track },
    1,
  );
  assert.ok(covers(grown.outline, [10.025, 0]), 'the first piece');
  assert.ok(covers(grown.outline, [10.175, 0]), 'the second piece');
  assert.equal(covers(grown.outline, [10.1, 0]), false, 'the 11 km gap');
});

test('several points each grow into a disc', async () => {
  const pins = {
    type: 'MultiPoint',
    coordinates: [
      [10, 0],
      [10.09, 0],
    ],
  };
  const grown = await bufferedScope(
    {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 0, lon: 10 }],
      outline: pins,
    },
    1,
  );
  assert.equal(grown.outline.type, 'MultiPolygon');
  near(areaOf(grown.outline), 2 * Math.PI, 0.01, 'area');
  assert.ok(covers(grown.outline, [10.09, 0]), 'the second point');
  await assert.rejects(bufferOutline(pins, -1), TypeError);
});

test('a drawn pin by ±180° keeps a short box once buffered', async () => {
  const { placeOf } = await import('./place.js');
  const pin = {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: 0, lon: 179.99 }],
    outline: { type: 'Point', coordinates: [179.99, 0] },
    drawn: true,
    markId: 'm1',
  };
  const { bbox } = placeOf(await bufferedScope(pin, 5));
  const width = (((bbox.east - bbox.west) % 360) + 360) % 360;
  assert.ok(width < 1, `the box is ${width.toFixed(2)}° wide`);
});

/** A 20 km round outline of `n` points, its shore wavy by some 100 m. */
function shore(n) {
  const cos = Math.cos((39 * Math.PI) / 180);
  const ring = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    const r = 20 + 0.1 * Math.sin(97 * a) + 0.02 * Math.sin(1009 * a);
    return [
      -120 + (r * Math.cos(a)) / (KM_PER_DEG * cos),
      39 + (r * Math.sin(a)) / KM_PER_DEG,
    ];
  });
  return polygon([...ring, ring[0]]);
}

// Far above what these take (well under a second each), far below the
// minutes they took before.
const SOON = { timeout: 30_000 };

test(
  'an outline of 250,000 points is thinned, not worked on for minutes',
  SOON,
  async () => {
    const fine = shore(250_000);
    const coarse = shore(4000);
    for (const km of [-1, 1, 50])
      near(
        areaOf(await bufferOutline(fine, km)),
        areaOf(await bufferOutline(coarse, km)),
        0.002,
        `${km} km`,
      );
  },
);

test('2,000 islets that all come to overlap grow as fast', SOON, async () => {
  const islets = Array.from({ length: 2000 }, (_, i) => [
    squareRing(38 + (i % 40) / 20, -121 + Math.floor(i / 40) / 25, 0.2),
  ]);
  const grown = await bufferOutline(
    { type: 'MultiPolygon', coordinates: islets },
    50,
  );
  assert.equal(grown.type, 'Polygon');
  assert.equal(grown.coordinates.length, 1, 'no gaps left');
});

test(
  'an outline still too detailed once thinned is refused',
  SOON,
  async () => {
    const teeth = Array.from({ length: 200_000 }, (_, i) => [
      i / 200_000,
      i % 2 ? 1 : 0.1,
    ]);
    await assert.rejects(
      bufferOutline(polygon([[0, 0], ...teeth, [1, 0], [0, 0]]), 1),
      TooManyPointsError,
    );
  },
);

/** A line from `a` to `b` in `2 ** depth` steps, rough at every scale. */
function roughLine(a, b, depth) {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let line = [a, b];
  for (let d = 0; d < depth; d += 1)
    line = line.flatMap(([x, y], i) => {
      if (!i) return [[x, y]];
      const [x0, y0] = line[i - 1];
      const t = (random() - 0.5) * 0.6;
      return [
        [(x0 + x) / 2 - (y - y0) * t, (y0 + y) / 2 + (x - x0) * t],
        [x, y],
      ];
    });
  return line;
}

test(
  'parts that share a detailed border stay one when shrunk',
  SOON,
  async () => {
    // Three across, so each border is thinned from different starts.
    const borders = [10, 10.3].map((x) => roughLine([x, 40], [x, 40.4], 13));
    const [one, two] = borders;
    const parts = {
      type: 'MultiPolygon',
      coordinates: [
        [[[9.7, 40], ...one, [9.7, 40.4], [9.7, 40]]],
        [[...two, ...one.toReversed(), two[0]]],
        [[[10.6, 40], [10.6, 40.4], ...two.toReversed(), [10.6, 40]]],
      ],
    };
    const whole = polygon([
      [9.7, 40],
      [10.6, 40],
      [10.6, 40.4],
      [9.7, 40.4],
      [9.7, 40],
    ]);
    for (const km of [-1, -5]) {
      const shrunk = await bufferOutline(parts, km);
      assert.equal(shrunk?.type, 'Polygon', `${km} km`);
      near(
        areaOf(shrunk),
        areaOf(await bufferOutline(whole, km)),
        0.002,
        `${km} km`,
      );
    }
  },
);

test(
  'a rough coast of 32,768 points and 5,500 islets take a 1 km buffer',
  SOON,
  async () => {
    const corners = [
      [10, 40],
      [13, 40],
      [13, 43],
      [10, 43],
    ];
    const coast = corners.flatMap((corner, i) =>
      roughLine(corner, corners[(i + 1) % 4], 13).slice(0, -1),
    );
    assert.ok(await bufferOutline(polygon([...coast, coast[0]]), 1));
    const islets = Array.from({ length: 5500 }, (_, i) => [
      squareRing(60 + (i % 100) / 20, 10 + Math.floor(i / 100) / 11, 0.2),
    ]);
    assert.ok(
      await bufferOutline({ type: 'MultiPolygon', coordinates: islets }, 1),
    );
  },
);
