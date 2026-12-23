import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstFittingFeatures,
  roundedTolerance,
  simplifyGeoJson,
  simplifyToFit,
} from './geoImportFit.js';
import {
  GeoImportError,
  MAX_IMPORT_ENTITIES,
  MAX_IMPORT_POSITIONS,
  loadGeoFile,
} from './geoFileImport.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

/** A closed ring of `n` points (n - 1 distinct) round a circle, counter-clockwise. */
function circle(lon, lat, radius, n) {
  const ring = [];
  for (let i = 0; i < n - 1; i++) {
    const a = (i / (n - 1)) * 2 * Math.PI;
    ring.push([lon + radius * Math.cos(a), lat + radius * Math.sin(a)]);
  }
  ring.push([...ring[0]]);
  return ring;
}
const polygon = (rings, name) => ({
  type: 'Feature',
  properties: name ? { name } : {},
  geometry: { type: 'Polygon', coordinates: rings },
});
const collection = (features) => ({ type: 'FeatureCollection', features });
/** One polygon of `n` four-point rings: nothing in it can be simplified away. */
const holes = (n) =>
  polygon(
    Array.from({ length: n }, (_, i) => {
      const x = (i % 1000) / 100;
      const y = Math.floor(i / 1000) / 100;
      return [
        [x, y],
        [x + 0.001, y],
        [x, y + 0.001],
        [x, y],
      ];
    }),
  );

function positionsOf(geojson) {
  let n = 0;
  const walk = (c) => {
    if (typeof c?.[0] === 'number') n += 1;
    else if (Array.isArray(c)) c.forEach(walk);
  };
  for (const f of geojson.features) walk(f.geometry?.coordinates);
  return n;
}
const closed = (ring) =>
  ring.length >= 4 &&
  ring[0][0] === ring.at(-1)[0] &&
  ring[0][1] === ring.at(-1)[1];

test('the first shapes that fit both limits, whole and in order', () => {
  const fc = collection([
    polygon([circle(0, 0, 1, 40)]),
    polygon([circle(5, 0, 1, 40)]),
    polygon([circle(10, 0, 1, 40)]),
    polygon([circle(15, 0, 1, 10)]),
  ]);
  assert.equal(firstFittingFeatures(fc, { maxPositions: 100 }), 2);
  // The fourth (10 points) would fit, but the third does not: they stay in order.
  assert.equal(firstFittingFeatures(fc, { maxPositions: 119 }), 2);
  assert.equal(firstFittingFeatures(fc, { maxPositions: 1_000 }), 4);
  assert.equal(
    firstFittingFeatures(fc, { maxPositions: 1_000, maxFeatures: 3 }),
    3,
  );
  // A MultiPolygon draws one map object per part.
  const multi = collection([
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPolygon',
        coordinates: [[circle(0, 0, 1, 5)], [circle(3, 0, 1, 5)]],
      },
    },
    polygon([circle(6, 0, 1, 5)]),
  ]);
  assert.equal(
    firstFittingFeatures(multi, { maxPositions: 1_000, maxEntities: 2 }),
    1,
  );
  assert.equal(firstFittingFeatures(fc, { maxPositions: 10 }), 0);
});

test('simplify to fit finds the detail step that brings the file under the point limit', () => {
  const fc = collection(
    Array.from({ length: 20 }, (_, i) =>
      polygon([circle(i * 3, 40, 1, 1_000)], `c${i}`),
    ),
  );
  assert.equal(positionsOf(fc), 20_000);
  const plan = simplifyToFit(fc, { maxPositions: 2_000 });
  assert.ok(plan, 'a plan');
  assert.ok(plan.tolerance > 0, 'a tolerance in metres');
  assert.ok(plan.positions <= 2_000, `fits: ${plan.positions}`);
  assert.ok(plan.positions > 1_500, `close to the limit: ${plan.positions}`);
  // Planning reads the file; it changes nothing.
  assert.equal(positionsOf(fc), 20_000);
  const kept = simplifyGeoJson(fc, plan.tolerance);
  assert.equal(kept, plan.positions);
  assert.equal(positionsOf(fc), plan.positions);
  assert.equal(fc.features.length, 20, 'every shape stays');
  assert.equal(fc.features[3].properties.name, 'c3');
  for (const f of fc.features) assert.ok(closed(f.geometry.coordinates[0]));
});

test('simplifying keeps every ring a valid ring and every small shape', () => {
  const tiny = [
    [10, 10],
    [10.000001, 10],
    [10.000001, 10.000001],
    [10, 10.000001],
    [10, 10],
  ];
  const triangle = [
    [20, 20],
    [20.000001, 20],
    [20, 20.000001],
    [20, 20],
  ];
  const fc = collection([
    polygon([circle(0, 0, 2, 500), circle(0, 0, 1, 300)]),
    polygon([tiny]),
    polygon([triangle]),
    {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [1, 1] },
    },
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: Array.from({ length: 50 }, (_, i) => [i / 100, 0]),
      },
    },
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [2, 2],
          [2.000001, 2],
        ],
      },
    },
  ]);
  // A step far coarser than any of the shapes.
  simplifyGeoJson(fc, 1_000_000);
  const [outer, hole] = fc.features[0].geometry.coordinates;
  assert.ok(closed(outer) && closed(hole), 'outer ring and hole stay rings');
  assert.equal(outer.length, 4);
  assert.equal(hole.length, 4);
  assert.equal(fc.features[1].geometry.coordinates[0].length, 4);
  assert.deepEqual(fc.features[2].geometry.coordinates[0], triangle);
  assert.deepEqual(fc.features[3].geometry.coordinates, [1, 1]);
  assert.deepEqual(fc.features[4].geometry.coordinates, [
    [0, 0],
    [0.49, 0],
  ]);
  assert.equal(fc.features[5].geometry.coordinates.length, 2);
});

test('simplify is not offered when the shapes alone are over the point limit', () => {
  const points = collection([
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPoint',
        coordinates: Array.from({ length: 30 }, (_, i) => [i, 0]),
      },
    },
  ]);
  assert.equal(simplifyToFit(points, { maxPositions: 20 }), null);
  // Twenty rings keep at least four points each: 80 at the least.
  const rings = collection(
    Array.from({ length: 20 }, (_, i) => polygon([circle(i * 3, 0, 1, 50)])),
  );
  assert.equal(simplifyToFit(rings, { maxPositions: 79 }), null);
  assert.ok(simplifyToFit(rings, { maxPositions: 80 }));
});

test('the step reads rounded up to two figures, in whole metres', () => {
  assert.equal(roundedTolerance(263.2), 270);
  assert.equal(roundedTolerance(250), 250);
  assert.equal(roundedTolerance(1_234), 1_300);
  assert.equal(roundedTolerance(8.31), 9);
  assert.equal(roundedTolerance(0.2), 1);
});

/** A viewer bound to the ground renderer double the import draws into. */
function importViewer() {
  const viewer = {};
  const ground = bindFakeGroundRenderer(viewer, {
    eye: { lon: 0, lat: 0, height: 1_000_000 },
  });
  ground.renderer.camera.viewRectangle = () => ({
    west: -180,
    south: -90,
    east: 180,
    north: 90,
  });
  return viewer;
}
const geojsonFile = (value, name = 'big.geojson') =>
  new File([JSON.stringify(value)], name);
async function refusal(promise) {
  try {
    const loaded = await promise;
    loaded.revoke();
  } catch (error) {
    return error;
  }
  assert.fail('no refusal');
}

test('a file over the point limit is not refused outright: it says its counts and what fits', async () => {
  // 300 shapes of 1,000 points: 300,000 points.
  const big = collection(
    Array.from({ length: 300 }, (_, i) =>
      polygon([circle((i % 30) * 3, Math.floor(i / 30) * 3, 1, 1_000)]),
    ),
  );
  const error = await refusal(
    loadGeoFile(geojsonFile(big), { viewer: importViewer() }),
  );
  assert.ok(error instanceof GeoImportError);
  const over = error.overLimit;
  assert.ok(over, 'the over-limit counts travel with the refusal');
  assert.equal(over.name, 'big.geojson');
  assert.equal(over.over, 'positions');
  assert.equal(over.shapes, 300);
  assert.equal(over.points, 300_000);
  assert.equal(over.limit, MAX_IMPORT_POSITIONS);
  assert.equal(over.first, 250);
  assert.ok(over.simplify.tolerance > 0);
  assert.equal(
    over.simplify.distance,
    roundedTolerance(over.simplify.tolerance),
  );
  assert.ok(over.simplify.positions <= MAX_IMPORT_POSITIONS);

  const simplified = await loadGeoFile(geojsonFile(big), {
    viewer: importViewer(),
    fit: { simplify: over.simplify.tolerance },
  });
  try {
    assert.equal(simplified.entityCount, 300);
    assert.deepEqual(simplified.fit, { simplify: over.simplify.tolerance });
    assert.equal(simplified.simplified, over.simplify.distance);
    const stored = simplified.drawing
      .features()
      .reduce((n, f) => n + f.geometry.coordinates[0].length, 0);
    assert.equal(
      stored,
      over.simplify.positions,
      'the stored shapes are the simplified ones',
    );
  } finally {
    simplified.revoke();
  }

  const first = await loadGeoFile(geojsonFile(big), {
    viewer: importViewer(),
    fit: { first: over.first },
  });
  try {
    assert.equal(first.entityCount, 250);
    assert.deepEqual(first.fit, { first: 250 });
    assert.equal(first.simplified, undefined);
  } finally {
    first.revoke();
  }
});

test('a file over the shape limit offers only its first shapes', async () => {
  const many = collection(
    Array.from({ length: MAX_IMPORT_ENTITIES + 5 }, (_, i) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [(i % 300) / 10, i / 2000] },
    })),
  );
  const error = await refusal(
    loadGeoFile(geojsonFile(many, 'many.geojson'), { viewer: importViewer() }),
  );
  assert.equal(error.overLimit.over, 'shapes');
  assert.equal(error.overLimit.shapes, MAX_IMPORT_ENTITIES + 5);
  assert.equal(error.overLimit.limit, MAX_IMPORT_ENTITIES);
  assert.equal(error.overLimit.first, MAX_IMPORT_ENTITIES);
  assert.equal(error.overLimit.simplify, null);
});

test('a file nothing can fit is refused as before', async () => {
  // One shape over the point limit whose rings cannot lose a point.
  const error = await refusal(
    loadGeoFile(
      geojsonFile(collection([holes(MAX_IMPORT_POSITIONS / 4 + 1)])),
      {
        viewer: importViewer(),
      },
    ),
  );
  assert.ok(error instanceof GeoImportError);
  assert.equal(error.overLimit, undefined);
  assert.match(error.message, /more than .* points \(the limit\)/);
});

const line = (coordinates) => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'LineString', coordinates },
});

test('a zero-metre detail step, once offered, loads the file without claiming it was simplified', async () => {
  // 12,501 tracks of 20 points: 19 samples standing still, then one step on.
  const tracks = collection(
    Array.from({ length: 12_501 }, (_, i) => {
      const x = (i % 100) * 0.5;
      const y = Math.floor(i / 100) * 0.5 - 60;
      return line([...Array.from({ length: 19 }, () => [x, y]), [x + 0.01, y]]);
    }),
  );
  const over = (
    await refusal(loadGeoFile(geojsonFile(tracks), { viewer: importViewer() }))
  ).overLimit;
  assert.equal(over.simplify.tolerance, 0);
  assert.equal(over.simplify.positions, 25_002, 'each track keeps its ends');
  const loaded = await loadGeoFile(geojsonFile(tracks), {
    viewer: importViewer(),
    fit: { simplify: over.simplify.tolerance },
  });
  try {
    assert.equal(loaded.entityCount, 12_501);
    assert.deepEqual(loaded.fit, { simplify: 0 });
    assert.equal(loaded.simplified, undefined, 'no "simplified ~0 m"');
  } finally {
    loaded.revoke();
  }
});

test('Load the first shapes is offered only when they have something to draw', async () => {
  const empty = Array.from({ length: MAX_IMPORT_ENTITIES }, () => ({
    type: 'Feature',
    properties: {},
    geometry: null,
  }));
  const point = (lon) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: [lon, 1] },
  });
  assert.equal(
    firstFittingFeatures(collection([...empty, point(1)]), {
      maxPositions: 1_000,
    }),
    0,
  );
  const error = await refusal(
    loadGeoFile(geojsonFile(collection([...empty, point(1)])), {
      viewer: importViewer(),
    }),
  );
  assert.ok(!error.overLimit?.first, 'no first shapes offered');
  // A prefix with one point among the empty features is still offered.
  assert.equal(
    firstFittingFeatures(collection([point(2), ...empty, point(1)]), {
      maxPositions: 1_000,
    }),
    MAX_IMPORT_ENTITIES,
  );
});

test('planning a stationary track does not split its zero-distance runs one point at a time', () => {
  // Quadratic splitting takes tens of seconds on 100,000 coincident points.
  const still = Array.from({ length: 100_000 }, () => [5, 5]);
  const fc = collection([line([...still, [5.1, 5]])]);
  const started = performance.now();
  const plan = simplifyToFit(fc, { maxPositions: 10 });
  const ms = performance.now() - started;
  assert.ok(ms < 2_000, `planned in ${ms.toFixed(0)} ms`);
  assert.deepEqual(plan, { tolerance: 0, positions: 2 });
  assert.equal(simplifyGeoJson(fc, plan.tolerance), plan.positions);
});

test('the step planned for collinear and doubled-back runs is the step simplifying keeps to', () => {
  const path = [];
  for (let i = 0; i < 400; i++) path.push([i / 1000, 0]);
  // Back along the same line, then a run standing still, then a bend.
  for (let i = 400; i > 100; i--) path.push([i / 1000, 0]);
  for (let i = 0; i < 200; i++) path.push([0.1, 0]);
  for (let i = 0; i < 300; i++) path.push([0.1, i / 1000]);
  const fc = collection([line(path), polygon([circle(3, 3, 1, 500)])]);
  for (const maxPositions of [20, 60, 300, 900]) {
    const plan = simplifyToFit(fc, { maxPositions });
    const copy = structuredClone(fc);
    assert.equal(simplifyGeoJson(copy, plan.tolerance), plan.positions);
    assert.ok(plan.positions <= maxPositions);
  }
});
