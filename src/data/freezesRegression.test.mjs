import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { prepareArea, pointInPreparedArea } from './areaGeometry.js';
import { createCesiumDraw } from '../render/cesium/draw.js';
import { parseCsvRows } from '../library/formats.js';
import { capOutlineVertices } from '../../server/providers/regional/outlineSelect.js';

Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

test('HAL-1940: multipart area spatial grid matches brute-force exact containment across 4,000 parts', () => {
  const coords = Array.from({ length: 4000 }, (_, i) => {
    const x = -130 + (i % 100) / 8;
    const y = 30 + Math.floor(i / 100) / 8;
    const w = 1 / 16;
    return [
      [
        [x, y],
        [x + w, y],
        [x + w, y + w],
        [x, y + w],
        [x, y],
      ],
    ];
  });
  const prepared = prepareArea(coords);
  assert.ok(prepared.grid, 'spatial grid should be built for 4,000 parts');
  const unindexed = { ...prepared, grid: null };
  for (let i = 0; i < 400; i++) {
    const lat = 25 + (i % 40) * 0.5;
    const lon = -135 + Math.floor(i / 40) * 0.8 + 0.02;
    assert.equal(
      pointInPreparedArea(prepared, lat, lon),
      pointInPreparedArea(unindexed, lat, lon),
      `mismatch at ${lat},${lon}`,
    );
  }
  let inside = 0;
  for (let i = 0; i < 100_000; i++) {
    const lon = -170 + (i % 1000) * 0.34;
    const lat = -50 + Math.floor(i / 1000) * 1.1;
    if (pointInPreparedArea(prepared, lat, lon)) inside++;
  }
  assert.equal(inside, 57);
});

test('HAL-1940: draw.js groundFills bounds overlap batches and batches large static outlines', () => {
  const primitives = new Cesium.PrimitiveCollection();
  const scene = {
    mode: Cesium.SceneMode.SCENE3D,
    ellipsoid: Cesium.Ellipsoid.WGS84,
    primitives,
    groundPrimitives: new Cesium.PrimitiveCollection(),
    preRender: new Cesium.Event(),
    postRender: new Cesium.Event(),
    requestRender() {},
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(0, 0, 50_000),
      positionCartographic: Cesium.Cartographic.fromDegrees(0, 0, 50_000),
    },
    canvas: { clientWidth: 1440, clientHeight: 900 },
    globe: { show: false, ellipsoid: Cesium.Ellipsoid.WGS84 },
    context: { depthTexture: true },
  };
  const { port: draw } = createCesiumDraw({
    scene,
    frame: { on: () => () => {}, requestRender() {} },
  });
  const shapes = draw.shapes({ id: 'geo-import:hal1940:shapes' });
  const ring = [
    { lon: 0, lat: 0 },
    { lon: 0.01, lat: 0 },
    { lon: 0.01, lat: 0.01 },
    { lon: 0, lat: 0.01 },
  ];
  let collides = 0;
  const origCollides = Cesium.RectangleCollisionChecker.prototype.collides;
  Cesium.RectangleCollisionChecker.prototype.collides = function (r) {
    collides++;
    return origCollides.call(this, r);
  };
  try {
    const N = 2000;
    const items = Array.from({ length: N }, (_, i) => ({
      id: `p${i}`,
      geometry: { kind: 'polygon', rings: [ring] },
      fill: [1, 0, 0, 0.4],
      outline: [1, 1, 1, 0.8],
      height: 'clampGround',
      clampTo: 'both',
    }));
    shapes.set(items);
    assert.ok(
      collides <= N * 16,
      `collides=${collides} must stay bounded <= ${N * 16} (was ${((N * (N - 1)) / 2).toLocaleString()})`,
    );
    const host = primitives.get(0);
    assert.ok(
      host.length <= 20,
      `host.length=${host.length} must stay bounded <= 20 (was ${N * 2 + 1})`,
    );
  } finally {
    Cesium.RectangleCollisionChecker.prototype.collides = origCollides;
  }
});

test('HAL-1940: parseCsvRows preserves RFC 4180 quotes, doubled quotes, CRLF, BOM and error semantics', () => {
  const sample =
    '\uFEFFname,lat,lon,note\r\n"Alpha ""One""",10.5,-20.25,"line1\nline2"\r\nBeta,1,2,plain\n\nGamma,3,4,';
  assert.deepEqual(parseCsvRows(sample), [
    ['name', 'lat', 'lon', 'note'],
    ['Alpha "One"', '10.5', '-20.25', 'line1\nline2'],
    ['Beta', '1', '2', 'plain'],
    ['Gamma', '3', '4', ''],
  ]);
  assert.throws(() => parseCsvRows('a,b\n"unterminated,1'), /unterminated/);
});

test('HAL-1940: capOutlineVertices sweep-line topology check accepts valid simplified ring and rejects self-intersection', () => {
  const n = 10_000;
  const ring = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 1 + 0.002 * Math.sin(i * 1.7);
    ring.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  ring.push(ring[0]);
  const capped = capOutlineVertices([[ring]], 6000);
  assert.ok(Array.isArray(capped) && capped.length === 1);
  assert.ok(capped[0][0].length <= 6000);

  // A figure-8 self-intersecting ring exceeding cap must be rejected
  const bowtie = [
    [0, 0],
    [2, 2],
    [2, 0],
    [0, 2],
    [0, 0],
  ];
  assert.equal(capOutlineVertices([[bowtie]], 4), null);
});
