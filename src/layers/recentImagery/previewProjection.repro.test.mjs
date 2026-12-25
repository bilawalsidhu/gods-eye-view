import test from 'node:test';
import assert from 'node:assert/strict';
import { previewPlacements } from './cogTiles.js';
import { lonLatToUtm, utmFromEpsg } from './utm.js';

const SIZE = 256;

/** Thumbnail pixel offsets (drawn − expected) of ground points. */
function offsets(box, epsg, points) {
  const utm = utmFromEpsg(epsg);
  const corners = [
    [box.west, box.north],
    [box.east, box.north],
    [box.west, box.south],
    [box.east, box.south],
    [(box.west + box.east) / 2, box.north],
  ].map(([lon, lat]) => lonLatToUtm(lon, lat, utm));
  const x0 = Math.min(...corners.map((c) => c[0])) - 5000;
  const y0 = Math.max(...corners.map((c) => c[1])) + 5000;
  const cols = Math.ceil(
    (Math.max(...corners.map((c) => c[0])) + 5000 - x0) / 10,
  );
  const rows = Math.ceil(
    (y0 - Math.min(...corners.map((c) => c[1])) + 5000) / 10,
  );
  const scene = {
    epsg,
    timeStart: '2026-12-01T10:00:00Z',
    assets: { thumbnail: 'https://cogs.invalid/preview.jpg' },
    grid: { transform: [10, 0, x0, 0, -10, y0], shape: [rows, cols] },
  };
  const [placement] = previewPlacements(box, [scene], SIZE);
  return points.map(([lon, lat]) => {
    const [x, y] = lonLatToUtm(lon, lat, utm);
    // Preview unit coordinates → thumbnail pixels, as drawPreviewCanvas draws.
    const u = (x - x0) / (10 * cols);
    const v = (y0 - y) / (10 * rows);
    const ex = ((lon - box.west) / (box.east - box.west)) * SIZE;
    const ey = ((box.north - lat) / (box.north - box.south)) * SIZE;
    const {
      transform: [a, b, c, d, e, f],
    } = placement.pieces.find(
      ({ rect: [x0, y0, x1, y1] }) =>
        ex >= x0 && ex <= x1 && ey >= y0 && ey <= y1,
    );
    return { lon, lat, dx: a * u + c * v + e - ex, dy: b * u + d * v + f - ey };
  });
}

for (const [name, box, points] of [
  [
    '74–75° N, 13–16° E',
    { west: 13, east: 16, south: 74, north: 75 },
    [
      [16, 74],
      [14.5, 74.5],
    ],
  ],
  [
    '200 km at 45° N',
    { west: 14, east: 16.54, south: 44.1, north: 45.9 },
    [
      [16.54, 44.1],
      [15.27, 45],
    ],
  ],
  [
    '10–20° E, 79.95–80.05° N',
    { west: 10, east: 20, south: 79.95, north: 80.05 },
    [[15, 80.05]],
  ],
])
  test(`preview pixels land within one thumbnail pixel: ${name}`, () => {
    for (const { lon, lat, dx, dy } of offsets(box, 32633, points))
      assert.ok(
        Math.hypot(dx, dy) <= 1,
        `${lon}, ${lat} is off by ${dx.toFixed(1)}, ${dy.toFixed(1)} px`,
      );
  });
