import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { drawsNothingInPicks, surfaceCeiling } from './surfaceCeiling.js';

const ELLIPSOID = Cesium.Ellipsoid.WGS84;
const AT = Cesium.Cartographic.fromDegrees(-40.867, -6.005);

/** A loaded 3D tile whose bounding sphere is centred `height` m above `lon, lat`. */
function tile({ lon = -40.867, lat = -6.005, height, radius, content }) {
  const center = Cesium.Cartesian3.fromDegrees(lon, lat, height);
  return {
    boundingSphere: new Cesium.BoundingSphere(center, radius),
    contentBoundingVolume: content
      ? {
          boundingSphere: new Cesium.BoundingSphere(
            Cesium.Cartesian3.fromDegrees(lon, lat, content.height),
            content.radius,
          ),
        }
      : undefined,
  };
}

/** A tileset as the ceiling reads it: its tile cache's list of loaded tiles. */
function tileset(tiles, extra = {}) {
  let head = null;
  for (const item of [undefined, ...tiles].reverse())
    head = { item, next: head };
  return {
    isCesium3DTileset: true,
    show: true,
    _cache: { _list: { head } },
    ...extra,
  };
}

function scene(primitives, extra = {}) {
  const collection = new Cesium.PrimitiveCollection({
    destroyPrimitives: false,
  });
  for (const primitive of primitives) collection.add(primitive);
  return {
    verticalExaggeration: 1,
    ellipsoid: ELLIPSOID,
    globe: { show: false },
    primitives: collection,
    groundPrimitives: new Cesium.PrimitiveCollection(),
    ...extra,
  };
}

const ceiling = (s, options = {}) =>
  surfaceCeiling(s, AT, {
    globe: true,
    seenThrough: () => false,
    ...options,
  });

test('loaded tiles reaching the vertical count at the top of their sphere, others not at all', () => {
  const near = tile({ height: 300, radius: 200 });
  const far = tile({ lon: -40, lat: -6, height: 5000, radius: 1000 });
  const top = ceiling(scene([tileset([near, far])]));
  assert.ok(Math.abs(top - 500) < 1e-6, String(top));
  assert.equal(ceiling(scene([tileset([far])])), -Infinity);
  assert.equal(ceiling(scene([])), -Infinity);
});

test("a tile counts by its content's sphere too, the higher of the two", () => {
  const t = tile({
    height: 100,
    radius: 150,
    content: { height: 400, radius: 50 },
  });
  assert.ok(Math.abs(ceiling(scene([tileset([t])])) - 450) < 1e-6);
});

test('no point inside a counted sphere on the vertical is above the ceiling', () => {
  // A seeded walk: spheres of every size near the point; geometry anywhere
  // in them on the vertical stays under the ceiling.
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let k = 0; k < 200; k++) {
    const t = tile({
      lon: -40.867 + (random() - 0.5) * 0.02,
      lat: -6.005 + (random() - 0.5) * 0.02,
      height: random() * 3000 - 200,
      radius: 10 + random() * 2000,
    });
    const top = ceiling(scene([tileset([t])]));
    const { center, radius } = t.boundingSphere;
    const surface = ELLIPSOID.cartographicToCartesian(AT);
    const normal = ELLIPSOID.geodeticSurfaceNormal(surface);
    for (let h = -500; h < 6000; h += 25) {
      const p = Cesium.Cartesian3.add(
        surface,
        Cesium.Cartesian3.multiplyByScalar(normal, h, new Cesium.Cartesian3()),
        new Cesium.Cartesian3(),
      );
      if (Cesium.Cartesian3.distance(p, center) > radius) continue;
      const height = ELLIPSOID.cartesianToCartographic(p).height;
      assert.ok(height <= top + 1e-6, `${height} above ${top}`);
    }
  }
});

test('anything not known to be bounded makes the ceiling unknown', () => {
  const ground = tileset([tile({ height: 300, radius: 200 })]);
  assert.equal(ceiling(scene([ground, { update() {} }])), null);
  assert.equal(
    ceiling(scene([ground], { verticalExaggeration: 2 })),
    null,
    'exaggerated',
  );
  const groundPrimitives = new Cesium.PrimitiveCollection();
  groundPrimitives.add({ update() {} });
  assert.equal(ceiling(scene([ground], { groundPrimitives })), null);
});

test('what a sample does not draw is left out: hidden, marked, seen through, empty', () => {
  const ground = tileset([tile({ height: 300, radius: 200 })]);
  const hidden = { show: false, update() {} };
  const marked = drawsNothingInPicks({ update() {} });
  const seen = { update() {} };
  const empty = new Cesium.PrimitiveCollection();
  const top = ceiling(scene([ground, hidden, marked, seen, empty]), {
    seenThrough: (p) => p === seen,
  });
  assert.ok(Math.abs(top - 500) < 1e-6);
  // A hidden tileset draws nothing either.
  const tall = tileset([tile({ height: 9000, radius: 100 })], { show: false });
  assert.ok(Math.abs(ceiling(scene([ground, tall])) - 500) < 1e-6);
});

test('the globe counts, when sampled and shown, by its loaded tiles over the point', () => {
  const region = (maximumHeight) => ({
    tileBoundingRegion: { maximumHeight },
    renderedMesh: {},
  });
  const leaf = {
    rectangle: Cesium.Rectangle.fromDegrees(-41, -7, -40, -6),
    data: region(800),
  };
  const off = {
    rectangle: Cesium.Rectangle.fromDegrees(-30, -7, -29, -6),
    data: region(4000),
  };
  const root = {
    rectangle: Cesium.Rectangle.fromDegrees(-180, -90, 0, 90),
    data: region(600),
    _southwestChild: leaf,
    _southeastChild: off,
  };
  const globe = { show: true, _surface: { _levelZeroTiles: [root] } };
  assert.equal(ceiling(scene([], { globe })), 800);
  assert.equal(ceiling(scene([], { globe }), { globe: false }), -Infinity);
  assert.equal(
    ceiling(scene([], { globe: { ...globe, show: false } })),
    -Infinity,
  );
  // A drawn tile with no region cannot be bounded.
  const unbounded = { ...leaf, data: { renderedMesh: {} } };
  const bare = { show: true, _surface: { _levelZeroTiles: [unbounded] } };
  assert.equal(ceiling(scene([], { globe: bare })), null);
});
