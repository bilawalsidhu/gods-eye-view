// Self-check of the mercator tile math: node --test src/render/webgpu/mercator.test.mjs
import assert from 'node:assert/strict';
import { mercX, mercY, tileRange } from './mercator.js';

const d = Math.PI / 180;
assert.equal(mercX(-Math.PI), 0);
assert.equal(mercX(Math.PI), 1);
assert.ok(Math.abs(mercY(0) - 0.5) < 1e-12);
assert.ok(mercY(85.06 * d) <= 1e-9, 'north limit clamps to 0');

// Whole world at 256 px → the single zoom 0 tile.
assert.deepEqual(
  tileRange(
    { west: -Math.PI, south: -Math.PI / 2, east: Math.PI, north: Math.PI / 2 },
    { px: 256 },
  ),
  { z: 0, x0: 0, x1: 0, y0: 0, y1: 0 },
);

// A ~1 km box in Lisbon: Esri z ≈ 15, few tiles, containing the known tile at z15.
const box = {
  west: -9.142 * d,
  south: 38.704 * d,
  east: -9.131 * d,
  north: 38.711 * d,
};
const r = tileRange(box);
assert.ok(r.z >= 14 && r.z <= 16, `zoom ${r.z}`);
assert.ok(r.x1 - r.x0 < 4 && r.y1 - r.y0 < 4);
const n = 2 ** r.z;
const lx = Math.floor(mercX(-9.1364 * d) * n);
const ly = Math.floor(mercY(38.7075 * d) * n);
assert.ok(
  lx >= r.x0 && lx <= r.x1 && ly >= r.y0 && ly <= r.y1,
  'site tile is in range',
);
console.log(`ok: Lisbon box → z${r.z} x${r.x0}-${r.x1} y${r.y0}-${r.y1}`);
