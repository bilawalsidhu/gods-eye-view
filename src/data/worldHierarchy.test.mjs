import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ecefToCubeFaceUV,
  worldCellKey,
  worldParentCellKey,
  worldLevelForResolution,
  WorldCellTable,
} from './worldHierarchy.js';

const EARTH_R = 6_371_008;

function latLonToEcef(latDeg, lonDeg, altM = 10_000) {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const r = EARTH_R + altM;
  const cosLat = Math.cos(lat);
  return {
    x: r * cosLat * Math.cos(lon),
    y: r * cosLat * Math.sin(lon),
    z: r * Math.sin(lat),
  };
}

test('worldCellKey is deterministic and preserves parent-child containment across levels', () => {
  const pts = [
    latLonToEcef(40.7128, -74.006, 10_000), // NYC
    latLonToEcef(37.7749, -122.4194, 11_000), // SF
    latLonToEcef(89.5, 45, 400_000), // Near North Pole (ISS)
    latLonToEcef(-89.2, -120, 400_000), // Near South Pole
    latLonToEcef(0, 179.99, 10_000), // Antimeridian
    latLonToEcef(0, -179.99, 10_000),
  ];
  for (const p of pts) {
    const uv = { face: 0, u: 0, v: 0 };
    ecefToCubeFaceUV(p.x, p.y, p.z, uv);
    assert.ok(uv.face >= 0 && uv.face <= 5);
    assert.ok(uv.u >= 0 && uv.u < 1);
    assert.ok(uv.v >= 0 && uv.v < 1);
    for (let lvl = 1; lvl <= 12; lvl++) {
      const child = worldCellKey(p.x, p.y, p.z, lvl);
      const parent = worldCellKey(p.x, p.y, p.z, lvl - 1);
      assert.equal(
        worldParentCellKey(child),
        parent,
        `level ${lvl} child must map to exact level ${lvl - 1} parent`,
      );
    }
  }
});

test('worldLevelForResolution applies hysteresis across zoom boundaries', () => {
  const lvl = worldLevelForResolution(5000, 56, -1);
  // Small perturbation around the level should not flap.
  const slightlyZoomedIn = worldLevelForResolution(4600, 56, lvl);
  const slightlyZoomedOut = worldLevelForResolution(5400, 56, lvl);
  assert.equal(slightlyZoomedIn, lvl);
  assert.equal(slightlyZoomedOut, lvl);
  // Significant zoom in / out steps monotonically.
  const zoomedIn = worldLevelForResolution(1500, 56, lvl);
  const zoomedOut = worldLevelForResolution(18000, 56, lvl);
  assert.ok(zoomedIn > lvl);
  assert.ok(zoomedOut < lvl);
});

test('WorldCellTable retains primary winner and runner-up across growth and resets with zero stale entries', () => {
  const table = new WorldCellTable(16);
  const prio = [10, 50, 30, 80, 20];
  const cmp = (a, b) => prio[b] - prio[a];

  for (let i = 0; i < prio.length; i++) {
    table.offer(123456, i, cmp);
  }
  assert.equal(table.usedCount, 1);
  const slot = table.usedSlots[0];
  assert.equal(table.bestAt(slot), 3); // prio 80
  assert.equal(table.secondAt(slot), 1); // prio 50

  // Force table resize across many distinct cells
  for (let k = 0; k < 200; k++) {
    table.offer(1000 + k, k % prio.length, cmp);
  }
  assert.equal(table.usedCount, 201);

  table.reset();
  assert.equal(table.usedCount, 0);
  table.offer(123456, 0, cmp);
  assert.equal(table.usedCount, 1);
  assert.equal(table.bestAt(table.usedSlots[0]), 0);
  assert.equal(table.secondAt(table.usedSlots[0]), -1);
});
