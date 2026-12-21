import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGroundFloor } from './groundFloor.js';
import { createTerrainHeights } from './terrainHeights.js';
import { demGround } from '../testSupport/demGround.mjs';

/**
 * The floor read as it was before the cell became an integer: the coarse cell
 * through `toFixed(3)`, mesh cells and DEM cells under string keys.
 */
function referenceFloor() {
  const mesh = new Map();
  const dem = new Map();
  const coarse = (lat, lon) => ({
    lat: Number(lat.toFixed(3)),
    lon: Number(lon.toFixed(3)),
  });
  const demKey = (lat, lon) => `${lat.toFixed(5)},${lon.toFixed(5)}`;
  return {
    reportMesh(lat, lon, h) {
      const c = coarse(lat, lon);
      const key = `${c.lat},${c.lon}`;
      if (!mesh.has(key)) mesh.set(key, [{ lat, lon, h }]);
    },
    storeDem(lat, lon, h) {
      dem.set(demKey(lat, lon), h);
    },
    read(lat, lon, meshPreferred = true) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      const c = coarse(lat, lon);
      const readings = meshPreferred ? mesh.get(`${c.lat},${c.lon}`) : null;
      if (readings) return readings[0].h;
      return dem.get(demKey(c.lat, c.lon)) ?? null;
    },
  };
}

/** A real terrain cache whose every resolved point takes the height asked for. */
async function warmTerrain(points) {
  const heights = new Map(points.map((p) => [`${p.lat},${p.lon}`, p.h]));
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map((item) => ({
          ellipsoid: heights.get(`${item.lat},${item.lon}`),
        }));
      },
    },
  });
  await terrain.resolveEllipsoidalGround(
    points.map(({ lat, lon }) => ({ lat, lon })),
  );
  return terrain;
}

/** Deterministic pseudo-random numbers in [0, 1). */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** Coordinates that land on, and just either side of, a coarse-cell edge. */
function edgeCoordinates() {
  const out = [];
  for (const base of [0, 0.0005, -0.0005, 12.3455, -12.3455, 89.9995, 179.9995])
    for (const nudge of [0, 1e-13, -1e-13, 1e-9, -1e-9, 1e-7, -1e-7, 4e-4])
      out.push(base + nudge);
  // Thousandths whose doubles sit a hair either side of the half.
  for (let k = -40; k <= 40; k += 1) out.push((k + 0.5) / 1000);
  out.push(-0, 1.0005, 1.0015, 2.5, -2.5, 1e-7, -1e-7);
  return out;
}

test('the floor read answers exactly as the string-keyed read did', async () => {
  const next = random(20261113);
  const cells = [];
  for (let i = 0; i < 400; i += 1) {
    cells.push({
      lat: Number((next() * 170 - 85).toFixed(3)),
      lon: Number((next() * 360 - 180).toFixed(3)),
      h: Math.round(next() * 4000),
    });
  }
  // Cells on and a hair either side of coarse-cell edges, along lon 10 and
  // lat 10. Each has its own height, so a read that lands in the
  // neighbouring cell gets the wrong one.
  for (const edge of edgeCoordinates()) {
    const deg = Number(edge.toFixed(3));
    const lat = Math.max(-89, Math.min(89, deg));
    cells.push({ lat, lon: 10, h: 5000 + Math.round(lat * 1000) });
    cells.push({ lat: 10, lon: deg, h: 5000 + Math.round(deg * 1000) });
  }
  const reference = referenceFloor();
  for (const c of cells) reference.storeDem(c.lat, c.lon, c.h);
  const terrain = await warmTerrain(cells);
  const groundFloor = createGroundFloor({ terrain });

  // A rendered-surface reading in every seventh cell, taken off its centre.
  cells.forEach((c, i) => {
    if (i % 7) return;
    const lat = c.lat + 0.0002;
    const lon = c.lon - 0.0003;
    reference.reportMesh(lat, lon, c.h + 3);
    groundFloor.reportMeshFloorCell(lat, lon, c.h + 3);
  });

  const probes = [];
  for (const c of cells) {
    probes.push([c.lat, c.lon]);
    probes.push([
      c.lat + (next() - 0.5) * 0.002,
      c.lon + (next() - 0.5) * 0.002,
    ]);
  }
  for (const a of edgeCoordinates())
    for (const b of [10, 10.0004, -0, 0.0005, -0.0005]) {
      probes.push([a, b]);
      probes.push([b, a]);
    }
  probes.push([NaN, 1], [1, Infinity], [95, 400], [10, 720.1234]);

  for (const meshPreferred of [true, false]) {
    groundFloor.setMeshFloorPreferred(meshPreferred);
    let hits = 0;
    for (const [lat, lon] of probes) {
      const expected = reference.read(lat, lon, meshPreferred);
      assert.equal(
        groundFloor.cachedGroundFloor(lat, lon),
        expected,
        `floor at ${lat}, ${lon} (mesh ${meshPreferred})`,
      );
      if (expected !== null) hits += 1;
    }
    assert.ok(hits > 400, `${hits} probes found a floor`);
  }
});

test('reading a floor formats no numbers, hit or miss', async (t) => {
  const cell = { lat: 51.47, lon: -0.454, h: 25 };
  const terrain = await warmTerrain([cell]);
  const groundFloor = createGroundFloor({ terrain });
  groundFloor.reportMeshFloorCell(48.3537, 11.7861, 453);

  const toFixed = t.mock.method(Number.prototype, 'toFixed');
  // The DEM cell, a rendered-surface cell, and open ocean with neither.
  assert.equal(groundFloor.cachedGroundFloor(51.4702, -0.4541), 25);
  assert.equal(groundFloor.cachedGroundFloor(48.3538, 11.7862), 453);
  for (let i = 0; i < 1000; i += 1)
    assert.equal(groundFloor.cachedGroundFloor(30 + i * 0.011, -40.2), null);
  toFixed.mock.restore();
  assert.equal(toFixed.mock.callCount(), 0);
});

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
  assert.ok(
    terrain.reads < 600,
    `read the shared cache ${terrain.reads} times`,
  );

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
  assert.equal(
    ground.reportValidatedMeshFloorCell(40.7512, -73.9812, 55),
    true,
  );
  assert.equal(
    ground.reportValidatedMeshFloorCell(40.7514, -73.9814, 60),
    true,
  );
  const at = ground.floorReader();
  assert.equal(at(40.7512, -73.9812), 55);
  assert.equal(at(40.7514, -73.9814), 60);
});

test('a copy of the floor reads, given their changes, reads as they do: terrain answers, evictions, mesh readings', async () => {
  const next = random(5);
  const points = Array.from({ length: 300 }, () => ({
    lat: Number((30 + next()).toFixed(3)),
    lon: Number((-100 + next()).toFixed(3)),
    h: Math.round(next() * 500),
  }));
  const heights = new Map(points.map((p) => [`${p.lat},${p.lon}`, p.h]));
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map((item) => ({
          ellipsoid: heights.get(`${item.lat},${item.lon}`),
        }));
      },
    },
    // Small enough that the second batch evicts some of the first.
    maxCacheEntries: 200,
  });
  const floor = createGroundFloor({ terrain });
  const copy = createGroundFloor({
    terrain: createTerrainHeights({
      source: {
        async getHeights() {
          throw new Error('a copy asks no service');
        },
      },
      maxCacheEntries: Number.MAX_SAFE_INTEGER,
    }),
  });
  const same = (label) => {
    for (const p of points)
      for (const [dLat, dLon] of [
        [0, 0],
        [0.0004, -0.0003],
      ])
        assert.equal(
          copy.cachedGroundFloor(p.lat + dLat, p.lon + dLon),
          floor.cachedGroundFloor(p.lat + dLat, p.lon + dLon),
          `${label}: ${p.lat}, ${p.lon}`,
        );
  };
  await terrain.resolveEllipsoidalGround(
    points.slice(0, 150).map(({ lat, lon }) => ({ lat, lon })),
  );
  copy.importFloorChanges(floor.takeFloorChanges());
  same('first batch');
  await terrain.resolveEllipsoidalGround(
    points.slice(150).map(({ lat, lon }) => ({ lat, lon })),
  );
  for (const p of points.slice(100, 200))
    floor.reportValidatedMeshFloorCell(p.lat, p.lon, p.h + 2);
  floor.reportMeshFloorCell(points[0].lat, points[0].lon, 7);
  copy.importFloorChanges(floor.takeFloorChanges());
  same('evicted and meshed');
  floor.setMeshFloorPreferred(false);
  copy.importFloorChanges(floor.takeFloorChanges());
  same('mesh off');
  // A new copy asks for everything and reads the same, though the first has
  // taken the changes since.
  const fresh = createGroundFloor({
    terrain: createTerrainHeights({
      source: {
        async getHeights() {
          throw new Error('a copy asks no service');
        },
      },
      maxCacheEntries: Number.MAX_SAFE_INTEGER,
    }),
  });
  fresh.importFloorChanges(floor.takeFloorChanges(true));
  for (const p of points)
    assert.equal(
      fresh.cachedGroundFloor(p.lat, p.lon),
      floor.cachedGroundFloor(p.lat, p.lon),
      `new copy: ${p.lat}, ${p.lon}`,
    );
  // Evictions past the cache's size while no copy asks: the next take gives
  // everything, and the copy still reads the same.
  for (let round = 0; round < 3; round++)
    await terrain.resolveEllipsoidalGround(
      points.map(({ lat, lon }) => ({ lat: lat + 0.5 * (round + 1), lon })),
    );
  const changes = floor.takeFloorChanges();
  assert.equal(changes.terrain.cleared, true);
  assert.deepEqual(changes.terrain.drop, []);
  copy.importFloorChanges(changes);
  same('after a long pause');
});

test('a new copy’s first take is whole though the shared terrain cache was asked before', async () => {
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map(() => ({ ellipsoid: 42 }));
      },
    },
  });
  await terrain.resolveEllipsoidalGround([{ lat: 30.5, lon: -100.25 }]);
  // Something else took the cache's changes first.
  terrain.takeCacheChanges();
  const floor = createGroundFloor({ terrain });
  const copy = createGroundFloor({
    terrain: createTerrainHeights({
      source: {
        async getHeights() {
          throw new Error('a copy asks no service');
        },
      },
    }),
  });
  copy.importFloorChanges(floor.takeFloorChanges());
  assert.equal(floor.cachedGroundFloor(30.5, -100.25), 42);
  assert.equal(copy.cachedGroundFloor(30.5, -100.25), 42);
});

test('a kept floor point reads as cachedGroundFloor does: the same answers, the cache left in the same order', async () => {
  const next = random(11);
  const warm = Array.from({ length: 120 }, () => ({
    lat: Number((40 + next()).toFixed(3)),
    lon: Number((-75 + next()).toFixed(3)),
    h: Math.round(next() * 9000) / 10,
  }));
  const coords = [
    ...warm.map(({ lat, lon }) => ({ lat: lat + 3e-4, lon: lon - 2e-4 })),
    ...Array.from({ length: 60 }, () => ({
      lat: 40 + next(),
      lon: -75 + next(),
    })),
    ...edgeCoordinates().map((d) => ({ lat: d, lon: -d })),
    // Out of the packed key range, and not finite.
    { lat: 1e12, lon: 5 },
    { lat: 5, lon: -1e13 },
    { lat: Number.NaN, lon: 1 },
  ];
  // Every cell read warm too, edges and far-out keys included, so each is
  // compared by value, not as null to null.
  const { coarseFloorCoord } = createGroundFloor({
    terrain: { cachedRealEllipsoidalGround: () => null },
  });
  const cells = coords
    .filter(({ lat, lon }) => Number.isFinite(lat) && Number.isFinite(lon))
    .map(({ lat, lon }, i) => ({
      ...coarseFloorCoord(lat, lon),
      h: 50 + i / 4,
    }));
  const make = async () => {
    // The warm heights last, so they stand where a cell is listed twice.
    const terrain = await warmTerrain([...cells, ...warm]);
    const floor = createGroundFloor({ terrain });
    for (let i = 0; i < warm.length; i += 7)
      floor.reportMeshFloorCell(warm[i].lat, warm[i].lon, warm[i].h + 2.25);
    // Cells with several readings, each read at the one nearest the point.
    for (let i = 3; i < warm.length; i += 7)
      for (const [dLat, dLon, dh] of [
        [-4e-4, -4e-4, 1.5],
        [4e-4, 1e-4, 7.25],
        [0, 4e-4, 3],
      ])
        assert.ok(
          floor.reportValidatedMeshFloorCell(
            warm[i].lat + dLat,
            warm[i].lon + dLon,
            warm[i].h + dh,
          ),
        );
    return { terrain, floor };
  };
  const a = await make();
  const b = await make();
  const points = coords.map(({ lat, lon }) => b.floor.floorPoint(lat, lon));
  const out = new Float64Array(1);
  for (const preferred of [true, false, true]) {
    a.floor.setMeshFloorPreferred(preferred);
    b.floor.setMeshFloorPreferred(preferred);
    for (let round = 0; round < 3; round++)
      for (let k = 0; k < coords.length; k++) {
        const i = (k * 37 + round * 11) % coords.length;
        const want = a.floor.cachedGroundFloor(coords[i].lat, coords[i].lon);
        const point = points[i];
        if (point === null) {
          assert.equal(want, null, `${coords[i].lat},${coords[i].lon}`);
          continue;
        }
        const got = b.floor.readFloorPoint(point, out) ? out[0] : null;
        assert.ok(Object.is(got, want), `${coords[i].lat},${coords[i].lon}`);
      }
    assert.deepEqual(
      b.terrain.takeCacheChanges(true),
      a.terrain.takeCacheChanges(true),
      `every cell read, kept recent in the same order (mesh preferred ${preferred})`,
    );
  }
});

test('a kept floor point over a terrain without the keyed read reads as cachedGroundFloor does', async () => {
  const warm = [{ lat: 10.123, lon: 20.456, h: 321.5 }];
  const real = await warmTerrain(warm);
  // Terrain doubles: the degree read alone, and the cell read without a key.
  const doubles = {
    degrees: {
      cachedRealEllipsoidalGround: real.cachedRealEllipsoidalGround,
      resolveEllipsoidalGround: real.resolveEllipsoidalGround,
    },
    cells: {
      cachedRealEllipsoidalGround: real.cachedRealEllipsoidalGround,
      cachedRealEllipsoidalGroundAtCell: real.cachedRealEllipsoidalGroundAtCell,
      resolveEllipsoidalGround: real.resolveEllipsoidalGround,
    },
  };
  for (const [name, terrain] of Object.entries(doubles)) {
    const floor = createGroundFloor({ terrain });
    const out = new Float64Array(1);
    for (const [lat, lon] of [
      [10.1231, 20.4559],
      [11, 21],
    ]) {
      const want = floor.cachedGroundFloor(lat, lon);
      const got = floor.readFloorPoint(floor.floorPoint(lat, lon), out)
        ? out[0]
        : null;
      assert.ok(Object.is(got, want), name);
    }
    assert.equal(
      floor.readFloorPoint(floor.floorPoint(10.1231, 20.4559), out),
      true,
      name,
    );
    assert.equal(out[0], 321.5, name);
  }
});

test('the floor revision moves when a read could answer differently, and only then', async () => {
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map(() => ({ ellipsoid: 12 }));
      },
    },
  });
  const floor = createGroundFloor({ terrain });
  const start = floor.floorRevision();
  floor.cachedGroundFloor(10, 20);
  assert.equal(floor.floorRevision(), start, 'a read changes nothing');
  await floor.resolveGroundFloorCells([{ lat: 10, lon: 20 }]);
  const warmed = floor.floorRevision();
  assert.ok(warmed > start, 'a DEM cell landed');
  floor.setMeshFloorPreferred(true);
  floor.reportMeshFloorCell(10, 20, 15);
  assert.ok(floor.floorRevision() > warmed, 'a mesh cell landed');
  const meshed = floor.floorRevision();
  floor.setMeshFloorPreferred(true);
  assert.equal(floor.floorRevision(), meshed, 'unchanged preference');
  floor.setMeshFloorPreferred(false);
  assert.ok(floor.floorRevision() > meshed, 'mesh cells stop applying');
});

test('floorRevision changes with every floor change and only then', () => {
  const store = new Map();
  let revision = 0;
  const terrain = {
    cachedRealEllipsoidalGround: (lat, lon) =>
      store.get(`${lat.toFixed(3)},${lon.toFixed(3)}`) ?? null,
    cacheRevision: () => revision,
  };
  const floor = createGroundFloor({ terrain });
  store.set('10.000,20.000', 100);
  let last = floor.floorRevision();
  const changed = () => {
    const now = floor.floorRevision();
    const moved = now !== last;
    last = now;
    return moved;
  };
  assert.ok(Number.isFinite(last));
  assert.equal(floor.reportValidatedMeshFloorCell(10, 20, 101), true);
  assert.equal(changed(), true, 'a new cell');
  floor.reportValidatedMeshFloorCell(10, 20, 101);
  assert.equal(changed(), false, 'the same reading again');
  floor.reportValidatedMeshFloorCell(10, 20, 100.5);
  assert.equal(changed(), true, 'lowered');
  floor.reportValidatedMeshFloorCell(10.0003, 20, 102);
  assert.equal(changed(), true, 'another spot');
  floor.setMeshFloorPreferred(true);
  assert.equal(changed(), false, 'as it was');
  floor.setMeshFloorPreferred(false);
  assert.equal(changed(), true);
  revision++;
  assert.equal(changed(), true, 'the terrain cache');
});

test('blockFloorTopM is the highest real terrain over a cell and the eight around it, null while any is missing', async () => {
  // NYC-like cells, one 300 m high at the block's corner, and the geoid
  // fallback for a point the proxy refuses.
  const points = [];
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++)
      points.push({
        lat: (40712 + i) / 1000,
        lon: (-74006 + j) / 1000,
        h: i === 1 && j === -1 ? 300 : -30 + i + j,
      });
  const terrain = await warmTerrain(points);
  const floor = createGroundFloor({ terrain });
  // Anywhere in the middle cell, both on and off its centre.
  for (const [lat, lon] of [
    [40.712, -74.006],
    [40.71249, -74.00551],
    [40.71151, -74.00649],
  ])
    assert.equal(floor.blockFloorTopM(lat, lon), 300);
  // A cell at the edge of what is cached sees a missing neighbour.
  assert.equal(floor.blockFloorTopM(40.713, -74.006), null);
  assert.equal(floor.blockFloorTopM(Number.NaN, -74.006), null);
  // Without the keyed read, by degrees, the same.
  const byDegrees = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: terrain.cachedRealEllipsoidalGround,
      resolveEllipsoidalGround: terrain.resolveEllipsoidalGround,
    },
  });
  assert.equal(byDegrees.blockFloorTopM(40.712, -74.006), 300);
});

test('blockFloorTopM refuses blocks across the antimeridian or a pole', async () => {
  const points = [];
  for (const [lat, lon] of [
    [0, 179.999],
    [89.999, 0],
  ])
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        points.push({
          lat: Math.round(lat * 1000 + i) / 1000,
          lon: Math.round(lon * 1000 + j) / 1000,
          h: 0,
        });
  const floor = createGroundFloor({ terrain: await warmTerrain(points) });
  assert.equal(floor.blockFloorTopM(0, 179.999), null);
  assert.equal(floor.blockFloorTopM(89.999, 0), null);
});

test('warmFloorBlock resolves the cells around a point in one request, and blockFloorTopM then answers there and a few cells off', async () => {
  const asked = [];
  let requests = 0;
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        requests++;
        asked.push(...chunk.map(({ lat, lon }) => `${lat},${lon}`));
        return chunk.map(() => ({ ellipsoid: 12 }));
      },
    },
  });
  const floor = createGroundFloor({ terrain });
  assert.equal(floor.blockFloorTopM(40.7121, -74.0061), null);
  await floor.warmFloorBlock(40.7121, -74.0061);
  assert.equal(requests, 1);
  assert.equal(asked.length, 49);
  assert.ok(asked.includes('40.709,-74.009'), asked.join(' '));
  assert.ok(asked.includes('40.715,-74.003'), asked.join(' '));
  assert.equal(floor.blockFloorTopM(40.7121, -74.0061), 12);
  // Two cells on, the block is still inside what was resolved.
  assert.equal(floor.blockFloorTopM(40.7141, -74.0041), 12);
  assert.equal(floor.blockFloorTopM(40.7151, -74.0061), null);
  // Cached cells are not asked again.
  await floor.warmFloorBlock(40.7131, -74.0061);
  assert.equal(requests, 2);
  assert.equal(asked.length, 49 + 7);
});
