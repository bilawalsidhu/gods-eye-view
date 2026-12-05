// src/cockpitChart.test.mjs — the bridge radar chart's tile choice,
// heading-up projection, cable clipping and label decluttering.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHART_TILE_ZOOM,
  MAX_CHART_TILES,
  chartProjector,
  chartTileZoom,
  chartTiles,
  clipCables,
  declutterLabels,
} from './cockpitChart.js';
import { RADAR_RANGES_NM } from './cockpitRadar.js';

/** One nautical mile of latitude, in degrees. */
const NM_LAT = 1 / 60;
/** One nautical mile of longitude at `lat`, in degrees. */
const nmLon = (lat) => 1 / (60 * Math.cos((lat * Math.PI) / 180));
const near = (actual, expected, tolerance, message) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: ${actual} is not within ${tolerance} of ${expected}`,
  );

/** The tile holding a point, as web-mercator tile maths gives it. */
function tileOf(lat, lon, z) {
  const n = 2 ** z;
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n),
  };
}

test('every range has a tile zoom, and a closer range a finer one', () => {
  assert.deepEqual(Object.keys(CHART_TILE_ZOOM).map(Number), [
    ...RADAR_RANGES_NM,
  ]);
  assert.ok(Object.isFrozen(CHART_TILE_ZOOM));
  const zooms = Object.values(CHART_TILE_ZOOM);
  for (let i = 1; i < zooms.length; i++) assert.ok(zooms[i] < zooms[i - 1]);
});

test("the tiles cover the range around the ship, the ship's own tile included", () => {
  const tiles = chartTiles({ latitude: 41.11, longitude: 29.059, rangeNm: 3 });
  const z = CHART_TILE_ZOOM[3];
  assert.ok(tiles.every((tile) => tile.z === z));
  const own = tileOf(41.11, 29.059, z);
  assert.ok(tiles.some((tile) => tile.x === own.x && tile.y === own.y));
  assert.ok(tiles.length >= 9 && tiles.length <= 16, `${tiles.length} tiles`);
  const keys = new Set(tiles.map((tile) => `${tile.x}/${tile.y}`));
  assert.equal(keys.size, tiles.length, 'no tile twice');
});

test('each range asks for its own zoom', () => {
  const at = (rangeNm) =>
    chartTiles({ latitude: 41.11, longitude: 29.059, rangeNm })[0].z;
  assert.equal(at(3), CHART_TILE_ZOOM[3]);
  assert.equal(at(24), CHART_TILE_ZOOM[24]);
  for (const rangeNm of [3, 6, 12, 24]) {
    const count = chartTiles({
      latitude: 41.11,
      longitude: 29.059,
      rangeNm,
    }).length;
    assert.ok(count >= 9 && count <= 16, `${rangeNm} NM: ${count} tiles`);
  }
});

test('tiles across the antimeridian wrap to x = 0', () => {
  const rangeNm = 6;
  const tiles = chartTiles({ latitude: 60, longitude: 179.9, rangeNm });
  const n = 2 ** tiles[0].z;
  assert.ok(
    tiles.some((tile) => tile.x === 0),
    'the far side wraps to 0',
  );
  assert.ok(
    tiles.some((tile) => tile.x === n - 1),
    'the near side stays',
  );
  assert.ok(tiles.every((tile) => tile.x >= 0 && tile.x < n));
});

test('high-latitude tiles still cover the whole range', () => {
  const latitude = 70;
  const rangeNm = 3;
  const tiles = chartTiles({ latitude, longitude: 20, rangeNm });
  const z = tiles[0].z;
  for (const [north, east] of [
    [rangeNm, 0],
    [-rangeNm, 0],
    [0, rangeNm],
    [0, -rangeNm],
  ]) {
    const at = tileOf(
      latitude + north * NM_LAT,
      20 + east * nmLon(latitude),
      z,
    );
    assert.ok(
      tiles.some((tile) => tile.x === at.x && tile.y === at.y),
      `the tile ${north} N ${east} E is in`,
    );
  }
});

test('the ship sits at the scope centre', () => {
  const project = chartProjector({
    latitude: 41.11,
    longitude: 29.059,
    headingDeg: 37,
    rangeNm: 3,
  });
  const { x, y } = project(41.11, 29.059);
  near(x, 0.5, 1e-9, 'x');
  near(y, 0.5, 1e-9, 'y');
});

test('heading up: ahead is up, and turning the ship turns the chart', () => {
  const view = { latitude: 41.11, longitude: 29.059, rangeNm: 3 };
  const north = [41.11 + 1.5 * NM_LAT, 29.059];
  const up = chartProjector({ ...view, headingDeg: 0 })(...north);
  near(up.x, 0.5, 0.002, 'north is straight up at heading 000');
  near(up.y, 0.25, 0.002, 'halfway to the rim');
  const port = chartProjector({ ...view, headingDeg: 90 })(...north);
  near(port.x, 0.25, 0.002, 'north is to port at heading 090');
  near(port.y, 0.5, 0.002, 'on the beam');
});

test('at 70°N a point 3 NM east still sits on the range ring', () => {
  const project = chartProjector({
    latitude: 70,
    longitude: 20,
    headingDeg: 0,
    rangeNm: 3,
  });
  const { x, y } = project(70, 20 + 3 * nmLon(70));
  near(Math.hypot(x - 0.5, y - 0.5), 0.5, 0.005, 'radius');
});

test('a point across the antimeridian projects beside the ship', () => {
  const project = chartProjector({
    latitude: 0,
    longitude: 179.99,
    headingDeg: 0,
    rangeNm: 3,
  });
  const { x, y } = project(0, -179.99);
  near(y, 0.5, 1e-6, 'on the beam');
  // 0.02° of longitude at the equator is 1.2 NM: a fifth of the scope.
  near(x, 0.7, 0.002, '1.2 NM to starboard');
});

test("a tile's corners project as the points they are", () => {
  const view = {
    latitude: 41.11,
    longitude: 29.059,
    headingDeg: 63,
    rangeNm: 3,
  };
  const project = chartProjector(view);
  const [tile] = chartTiles(view);
  const n = 2 ** tile.z;
  const lonOf = (x) => (x / n) * 360 - 180;
  const latOf = (y) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const place = project.tile(tile.z, tile.x, tile.y);
  for (const [u, v] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    const expected = project(latOf(tile.y + v), lonOf(tile.x + u));
    near(place.x + u * place.ux + v * place.vx, expected.x, 1e-9, 'x');
    near(place.y + u * place.uy + v * place.vy, expected.y, 1e-9, 'y');
  }
});

test('cables far away are dropped, and one crossing the ship is kept', () => {
  const own = { latitude: 41.11, longitude: 29.059, rangeNm: 3 };
  const line = (coordinates) => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
  });
  const far = line([
    [29.059 + 10 * nmLon(41.11), 41.11 - 1 * NM_LAT],
    [29.059 + 10 * nmLon(41.11), 41.11 + 1 * NM_LAT],
  ]);
  // Its two vertices lie 8 NM either side of the ship.
  const crossing = line([
    [29.059, 41.11 - 8 * NM_LAT],
    [29.059, 41.11 + 8 * NM_LAT],
  ]);
  const parts = clipCables({ features: [far, crossing] }, own);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0], [
    { lat: 41.11 - 8 * NM_LAT, lon: 29.059 },
    { lat: 41.11 + 8 * NM_LAT, lon: 29.059 },
  ]);
});

test('a cable leaving the range and coming back is split at the gap', () => {
  const own = { latitude: 41.11, longitude: 29.059, rangeNm: 3 };
  const east = (nm) => 29.059 + nm * nmLon(41.11);
  const parts = clipCables(
    [
      {
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [east(-1), 41.11],
              [east(1), 41.11],
              [east(1), 41.11 + 20 * NM_LAT],
              [east(1), 41.11 + 40 * NM_LAT],
              [east(-1), 41.11 + 40 * NM_LAT],
              [east(-1), 41.11 + 1 * NM_LAT],
            ],
            [
              [east(30), 41.11],
              [east(31), 41.11],
            ],
          ],
        },
      },
    ],
    own,
  );
  assert.equal(parts.length, 2, 'out and back in: two parts');
  assert.equal(parts[0].length, 3);
  assert.equal(parts[1].length, 2);
});

test('further from the equator the zoom drops, so the tile count stays put', () => {
  // Lowered by round(log2(1 / cos(latitude))): 0 at 41°, 1 at 60°, 2 at
  // 70° and 78°; never raised above the mid-latitude zooms.
  const drops = { 41: 0, 60: 1, 70: 2, 78: 2 };
  for (const [latitude, drop] of Object.entries(drops).map(([lat, d]) => [
    Number(lat),
    d,
  ])) {
    for (const rangeNm of [3, 6, 12, 24]) {
      assert.equal(
        chartTileZoom(rangeNm, latitude),
        CHART_TILE_ZOOM[rangeNm] - drop,
        `${latitude}° at ${rangeNm} NM`,
      );
      let worst = 0;
      for (let i = 0; i < 40; i++) {
        const tiles = chartTiles({
          latitude: latitude + (i % 8) * 0.011,
          longitude: 10 + i * 0.0173,
          rangeNm,
        });
        assert.ok(tiles.every((tile) => tile.z === tiles[0].z));
        worst = Math.max(worst, tiles.length);
      }
      assert.ok(worst <= 25, `${latitude}° at ${rangeNm} NM: ${worst} tiles`);
    }
  }
  assert.equal(chartTileZoom(3, -60), CHART_TILE_ZOOM[3] - 1, 'south too');
  assert.equal(chartTileZoom(3), CHART_TILE_ZOOM[3], 'no latitude: unchanged');
});

test('the tile list never outgrows MAX_CHART_TILES, even near the pole', () => {
  for (const latitude of [82, 84, 85]) {
    for (const rangeNm of [1, 3, 6, 12, 24]) {
      const tiles = chartTiles({ latitude, longitude: 15, rangeNm });
      assert.ok(tiles.length > 0 && tiles.length <= MAX_CHART_TILES);
    }
  }
  assert.ok(MAX_CHART_TILES * 2 <= 64, 'both kinds fit the tile cache');
});

test('labels: at most eight, the nearest first, none overlapping', () => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    id: `c${index}`,
    name: `SHIP ${index}`,
    x: -0.9 + index * 0.16,
    y: (index % 2) * 0.5 - 0.25,
    distanceNm: 12 - index,
  }));
  const winners = declutterLabels(items, {
    width: () => 0.1,
    height: 0.05,
  });
  assert.equal(winners.length, 8);
  assert.equal(winners[0].id, 'c11', 'the nearest first');
  assert.ok(winners.every((item) => item.side === 'right'));
  const stacked = declutterLabels(
    [
      { id: 'far', x: 0.2, y: 0.2, distanceNm: 3 },
      { id: 'near', x: 0.2, y: 0.2, distanceNm: 1 },
      { id: 'farthest', x: 0.2, y: 0.2, distanceNm: 4 },
    ],
    { width: () => 0.2, height: 0.05 },
  );
  assert.deepEqual(
    stacked.map((item) => [item.id, item.side]),
    [
      ['near', 'right'],
      ['far', 'left'],
    ],
    'the second label on one spot goes left, a third finds no room',
  );
  assert.equal(
    declutterLabels(items, { max: 3, width: () => 0.01, height: 0.01 }).length,
    3,
  );
});

test("labels stay inside the scope's circle: flipped left at the edge, or dropped", () => {
  const options = { width: () => 40, height: 11, gap: 5, radius: 100 };
  const [edge] = declutterLabels([{ id: 'edge', x: 90, y: 0 }], options);
  assert.equal(edge.side, 'left', 'past the right edge: to the left');
  const [west] = declutterLabels([{ id: 'west', x: -90, y: 0 }], options);
  assert.equal(west.side, 'right');
  // Near the top of the circle a 40-wide label fits neither way.
  assert.deepEqual(
    declutterLabels([{ id: 'top', x: 0, y: -97 }], options),
    [],
  );
});
