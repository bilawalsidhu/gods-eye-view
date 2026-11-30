import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroundFloor } from './groundFloor.js';
import { demGround } from '../testSupport/demGround.mjs';

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test('a floor reader shares DEM floors per cell and equals the per-coordinate reads', () => {
  const random = seeded(7);
  const points = [];
  for (let i = 0; i < 4000; i++)
    points.push([40.75 + random() * 0.01, -73.99 + random() * 0.01]);
  // Cell edges, where toFixed(3) and Math.round can disagree, in each sign.
  for (const lat of [40.7505, -40.7505, 0.0005, -0.0005, 1.0005, 8.5745])
    for (const lon of [-73.9905, 73.9905, 0.0005, -0.0005, 1.0005, 2.3515])
      points.push([lat, lon], [lat + 1e-9, lon - 1e-9], [lat - 1e-9, lon]);
  points.push([Number.NaN, 0], [0, Infinity], [0, 0], [-0, -0]);

  const { ground: direct } = demGround();
  const expected = points.map(([lat, lon]) =>
    direct.cachedGroundFloor(lat, lon),
  );
  const { ground, terrain } = demGround();
  const floorAt = ground.floorReader();
  assert.deepStrictEqual(
    points.map(([lat, lon]) => floorAt(lat, lon)),
    expected,
  );
  // 4000 points in a 0.01 degree square share about 121 cells.
  assert.ok(terrain.reads < 600, `read the shared cache ${terrain.reads} times`);

  // A reader remembers a cold cell, even once it warms; a new reader reads it.
  let warm = false;
  const cold = demGround(() => warm);
  const coldAt = cold.ground.floorReader();
  assert.equal(coldAt(40.7512, -73.9812), null);
  warm = true;
  assert.equal(coldAt(40.7513, -73.9813), null);
  assert.equal(cold.terrain.reads, 1);
  assert.equal(
    cold.ground.floorReader()(40.7512, -73.9812),
    direct.cachedGroundFloor(40.7512, -73.9812),
  );
});

test('the mesh regime reads floors per point', () => {
  const ground = createGroundFloor({
    terrain: { cachedRealEllipsoidalGround: () => 50 },
  });
  ground.setMeshFloorPreferred(true);
  assert.equal(ground.reportValidatedMeshFloorCell(40.7512, -73.9812, 55), true);
  assert.equal(ground.reportValidatedMeshFloorCell(40.7514, -73.9814, 60), true);
  const at = ground.floorReader();
  assert.equal(at(40.7512, -73.9812), 55);
  assert.equal(at(40.7514, -73.9814), 60);
});
