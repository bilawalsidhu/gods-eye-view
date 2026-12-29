import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTerrainHeights } from './terrainHeights.js';

/**
 * A terrain source that always resolves, so these tests exercise the cache and
 * never the geoid-fallback path. Heights are derived from the coordinate so an
 * assertion can name the value it expects.
 */
function stubSource() {
  const batches = [];
  return {
    batches,
    async getHeights(chunk) {
      batches.push(chunk.map((item) => item.key));
      return chunk.map((item) => ({ ellipsoid: heightAt(item.lon) }));
    },
  };
}

/** Distinct 5-decimal coordinates along the equator: 0.001, 0.002, … */
const lonAt = (i) => i / 1000;
const heightAt = (lon) => 1000 + Math.round(lon * 1000);
const pointAt = (i) => ({ lat: 0, lon: lonAt(i) });

test('the in-memory cache stops growing once it reaches its entry bound', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 4,
  });

  // Six distinct coordinates through a cache that holds four.
  for (let i = 0; i < 6; i += 1) {
    await terrain.resolveEllipsoidalGround([pointAt(i)]);
  }

  // The two coldest are gone. Before the bound existed the cache kept every
  // coordinate a session ever resolved, so both of these still answered.
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(0)), null);
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(1)), null);

  // The four most recent are untouched — a bound, not a flush.
  for (let i = 2; i < 6; i += 1) {
    assert.equal(
      terrain.cachedEllipsoidalGround(0, lonAt(i)),
      heightAt(lonAt(i)),
      `coordinate ${i} stayed warm`,
    );
  }
});

test('a coordinate a consumer keeps reading outlives an equally old one it ignores', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 4,
  });
  for (let i = 0; i < 4; i += 1) {
    await terrain.resolveEllipsoidalGround([pointAt(i)]);
  }

  // Read coordinate 0 and ignore coordinate 1. They are otherwise the same age,
  // so insertion order alone could not tell them apart.
  assert.equal(
    terrain.cachedEllipsoidalGround(0, lonAt(0)),
    heightAt(lonAt(0)),
  );

  // Two fresh coordinates push the cache two entries past its bound.
  for (let i = 4; i < 6; i += 1) {
    await terrain.resolveEllipsoidalGround([pointAt(i)]);
  }

  assert.equal(
    terrain.cachedEllipsoidalGround(0, lonAt(0)),
    heightAt(lonAt(0)),
    'the cell being read survived eviction',
  );
  assert.equal(
    terrain.cachedEllipsoidalGround(0, lonAt(1)),
    null,
    'the same-age cell nobody read was evicted instead',
  );
});

test('a batch larger than the cache bound still reports every point it resolved', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 4,
  });
  const batch = Array.from({ length: 10 }, (_, i) => pointAt(i));

  const results = await terrain.resolveEllipsoidalGround(batch);

  // Eviction inside the call must not turn a point this batch resolved into an
  // unresolved one: the results are assembled from what the call produced, not
  // from whatever survived in the cache by the time it finished.
  assert.equal(results.length, batch.length);
  results.forEach((result, i) => {
    assert.equal(result.source, 'reearth', `point ${i} reported resolved`);
    assert.equal(result.ellipsoid, heightAt(lonAt(i)));
  });

  // The cache still honours the bound afterwards.
  const warm = batch.filter(
    (point) => terrain.cachedEllipsoidalGround(point.lat, point.lon) !== null,
  );
  assert.equal(warm.length, 4);
});

test('warm batch consumers retain their terrain cells ahead of unused cells', async () => {
  let calls = 0;
  const terrain = createTerrainHeights({
    maxCacheEntries: 2,
    source: {
      async getHeights(points) {
        calls++;
        return points.map((p) => ({ ellipsoid: 100 + p.lon }));
      },
    },
  });
  const p = (lon) => ({ lat: 0, lon });
  await terrain.resolveEllipsoidalGround([p(1)]);
  await terrain.resolveEllipsoidalGround([p(2)]);
  await terrain.resolveEllipsoidalGround([p(1)]);
  assert.equal(calls, 2);
  await terrain.resolveEllipsoidalGround([p(3)]);
  assert.equal(terrain.cachedEllipsoidalGround(0, 1), 101);
  assert.equal(terrain.cachedEllipsoidalGround(0, 2), null);
  assert.equal(calls, 3);
});

test('a batch still reports its warm points after its own fetches evict them', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 2,
  });
  await terrain.resolveEllipsoidalGround([pointAt(0)]);

  const results = await terrain.resolveEllipsoidalGround([
    pointAt(0),
    pointAt(1),
    pointAt(2),
  ]);

  results.forEach((result, i) => {
    assert.equal(result.source, 'reearth', `point ${i} reported resolved`);
    assert.equal(result.ellipsoid, heightAt(lonAt(i)));
  });
});

test('an out-of-range cache bound falls back to the default instead of disabling the cache', async () => {
  for (const maxCacheEntries of [0, -1, Number.NaN, undefined]) {
    const terrain = createTerrainHeights({
      source: stubSource(),
      maxCacheEntries,
    });
    await terrain.resolveEllipsoidalGround([pointAt(1)]);
    assert.equal(
      terrain.cachedEllipsoidalGround(0, lonAt(1)),
      heightAt(lonAt(1)),
      `maxCacheEntries=${String(maxCacheEntries)} kept a working cache`,
    );
  }
});

test('a synchronous read finds exactly the entry its 5-decimal key names', async () => {
  // Stored coordinates, and for each the reads that must and must not reach it.
  // The expectation is the 5-decimal string key, with "-0.00000" read as "0.00000".
  const stored = [
    [0, 0.001],
    [51.47, -0.454],
    [-33.94611, 151.17722],
    [0.00001, 0.00002],
    [-0.00001, 0.00003],
    [89.99999, 179.99999],
    [-89.99999, -179.99999],
    [12.345675, 98.765435],
    [1e-7, 5],
    [-1e-7, 6],
    [7, -1e-7],
    [200.5, 361.25],
    [10, 500],
    [10, 499.999999],
  ];
  const same = (text) => text.replaceAll('-0.00000', '0.00000');
  const key = (lat, lon) => same(`${lat.toFixed(5)},${lon.toFixed(5)}`);
  const heights = new Map(
    stored.map(([lat, lon], i) => [key(lat, lon), 100 + i]),
  );
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map((item) => ({
          ellipsoid: heights.get(same(item.key)),
        }));
      },
    },
  });
  await terrain.resolveEllipsoidalGround(
    stored.map(([lat, lon]) => ({ lat, lon })),
  );

  const probes = [];
  const nudges = [
    0, 1e-13, -1e-13, 1e-9, -1e-9, 4e-6, -4e-6, 4.9999e-6, 5e-6, -5e-6,
    5.0001e-6, 1e-5, -1e-5,
  ];
  for (const [lat, lon] of stored)
    for (const a of nudges)
      for (const b of [0, 4e-6, -5e-6])
        probes.push([lat + a, lon + b], [lat + b, lon + a]);
  probes.push([0, 0], [-0, 0.001], [0, -0], [NaN, 1], [1, Infinity], [1e21, 2]);

  let hits = 0;
  for (const [lat, lon] of probes) {
    const expected = heights.get(key(lat, lon)) ?? null;
    assert.equal(
      terrain.cachedEllipsoidalGround(lat, lon),
      expected,
      `plain read at ${lat}, ${lon}`,
    );
    assert.equal(
      terrain.cachedRealEllipsoidalGround(lat, lon),
      expected,
      `real read at ${lat}, ${lon}`,
    );
    if (expected !== null) hits += 1;
  }
  assert.ok(
    hits > 100 && hits < probes.length,
    `${hits} of ${probes.length} reads hit`,
  );
});

test('a synchronous read of an ordinary coordinate formats no numbers', async (t) => {
  const terrain = createTerrainHeights({ source: stubSource() });
  await terrain.resolveEllipsoidalGround([pointAt(1), pointAt(2)]);
  const toFixed = t.mock.method(Number.prototype, 'toFixed');
  assert.equal(
    terrain.cachedRealEllipsoidalGround(0, lonAt(1)),
    heightAt(lonAt(1)),
  );
  assert.equal(
    terrain.cachedEllipsoidalGround(0, lonAt(2)),
    heightAt(lonAt(2)),
  );
  // Misses are the common case: an aircraft over a cell nobody resolved.
  for (let i = 10; i < 1010; i += 1)
    assert.equal(terrain.cachedRealEllipsoidalGround(45.123, lonAt(i)), null);
  toFixed.mock.restore();
  assert.equal(toFixed.mock.callCount(), 0);
});
test('a queued terrain request observes a 429 cooldown before reaching the source', async () => {
  let calls = 0;
  let rejectFirst;
  let firstStarted;

  const started = new Promise((resolve) => {
    firstStarted = resolve;
  });

  const blocked = new Promise((_, reject) => {
    rejectFirst = reject;
  });

  const terrain = createTerrainHeights({
    source: {
      async getHeights(points) {
        calls += 1;

        if (calls === 1) {
          firstStarted();
          return blocked;
        }

        return points.map((point) => ({
          ellipsoid: heightAt(point.lon),
        }));
      },
    },
  });

  const first = terrain.resolveEllipsoidalGround([pointAt(1)]);
  await started;

  const second = terrain.resolveEllipsoidalGround([pointAt(2)]);

  rejectFirst(
    Object.assign(new Error('rate limited'), {
      status: 429,
      retryAfterMs: 5000,
    }),
  );

  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(calls, 1, 'the queued request never reached the source');
  assert.equal(firstResult[0].source, 'geoid-fallback');
  assert.equal(secondResult[0].source, 'geoid-fallback');
});
test('terrain 429 cooldown is bounded between one second and fifteen minutes', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);

  for (const { retryAfterMs, expectedDelay } of [
    { retryAfterMs: 0, expectedDelay: 1_000 },
    { retryAfterMs: 60 * 60_000, expectedDelay: 15 * 60_000 },
  ]) {
    let calls = 0;

    const terrain = createTerrainHeights({
      source: {
        async getHeights(points) {
          calls += 1;

          if (calls === 1) {
            throw Object.assign(new Error('rate limited'), {
              status: 429,
              retryAfterMs,
            });
          }

          return points.map((point) => ({
            ellipsoid: heightAt(point.lon),
          }));
        },
      },
    });

    await terrain.resolveEllipsoidalGround([pointAt(10)]);
    assert.equal(calls, 1);

    now += expectedDelay - 1;
    await terrain.resolveEllipsoidalGround([pointAt(11)]);
    assert.equal(calls, 1);

    now += 1;
    const resumed = await terrain.resolveEllipsoidalGround([pointAt(12)]);
    assert.equal(calls, 2);
    assert.equal(resumed[0].source, 'reearth');

    now += 20 * 60_000;
  }
});

test('eviction drops the least recently stored or read entry, over random stores and reads', async () => {
  const bound = 8;
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: bound,
  });
  // The reference: a list from least to most recently used.
  const order = [];
  const use = (i) => {
    const at = order.indexOf(i);
    if (at >= 0) order.splice(at, 1);
    order.push(i);
  };
  let state = 20261212;
  const next = (n) => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return Math.floor((state / 4294967296) * n);
  };
  for (let step = 0; step < 600; step += 1) {
    const i = next(24);
    if (next(3) === 0) {
      await terrain.resolveEllipsoidalGround([pointAt(i)]);
      // A warm point is read (and so used) by the resolve, a cold one stored.
      use(i);
      while (order.length > bound) order.shift();
    } else {
      const warm = order.includes(i);
      assert.equal(
        terrain.cachedEllipsoidalGround(0, lonAt(i)),
        warm ? heightAt(lonAt(i)) : null,
        `step ${step}: coordinate ${i}`,
      );
      if (warm) use(i);
    }
  }
});

test('a copy kept in step through takeCacheChanges and importCacheChanges ends with the same entries in the same recency order, over random stores and evictions', async () => {
  const bound = 8;
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: bound,
  });
  const copy = createTerrainHeights({
    source: {
      async getHeights() {
        throw new Error('a copy asks no service');
      },
    },
    maxCacheEntries: Number.MAX_SAFE_INTEGER,
  });
  // The reference: the original's keys from least to most recently stored.
  const order = [];
  let state = 20261213;
  const next = (n) => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return Math.floor((state / 4294967296) * n);
  };
  for (let step = 0; step < 400; step += 1) {
    // Only cold points, so the resolve stores (and evicts) and never reads.
    const batch = [];
    for (let k = next(4); k >= 0; k -= 1) {
      const i = next(40);
      if (!order.includes(i) && !batch.includes(i)) batch.push(i);
    }
    await terrain.resolveEllipsoidalGround(batch.map(pointAt));
    for (const i of batch) {
      order.push(i);
      while (order.length > bound) order.shift();
    }
    if (next(5) === 0) copy.importCacheChanges(terrain.takeCacheChanges());
  }
  copy.importCacheChanges(terrain.takeCacheChanges());

  // A cache's first take gives every entry, least recent first.
  const { cleared, set, drop } = copy.takeCacheChanges();
  assert.equal(cleared, true);
  assert.deepEqual(drop, []);
  const keyOf = (i) => Math.round(lonAt(i) * 1e5);
  assert.deepEqual(
    set.map(([key]) => key),
    order.map(keyOf),
  );
  for (const [key, entry] of set) {
    const i = order[order.map(keyOf).indexOf(key)];
    assert.deepEqual(entry, {
      ellipsoid: heightAt(lonAt(i)),
      source: 'reearth',
    });
  }
});

test('takeCacheChanges gives every entry first, then what was stored and dropped since, as copies', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 3,
  });
  await terrain.resolveEllipsoidalGround([pointAt(1), pointAt(2)]);
  // A read makes 1 the most recent: the first take is in recency order.
  terrain.cachedEllipsoidalGround(0, lonAt(1));
  const first = terrain.takeCacheChanges();
  assert.equal(first.cleared, true);
  assert.deepEqual(
    first.set.map(([key]) => key),
    [200, 100],
  );
  assert.deepEqual(first.drop, []);
  first.set[1][1].ellipsoid = -1;
  assert.equal(
    terrain.cachedEllipsoidalGround(0, lonAt(1)),
    heightAt(lonAt(1)),
  );

  assert.deepEqual(terrain.takeCacheChanges(), {
    cleared: false,
    set: [],
    drop: [],
  });

  // 3 and 4 stored; 4 evicts the coldest, 2 (1 was read since).
  await terrain.resolveEllipsoidalGround([pointAt(3), pointAt(4)]);
  const later = terrain.takeCacheChanges();
  assert.equal(later.cleared, false);
  assert.deepEqual(
    later.set.map(([key]) => key),
    [300, 400],
  );
  assert.deepEqual(later.drop, [200]);
});

test('a read by 3-decimal cell indices finds the entry the read by degrees finds', async () => {
  const points = [];
  for (const lat of [-89.999, -45.5, -0.001, 0, 0.0005, 12.345, 89.999])
    for (const lon of [-179.999, -120.5, -0.001, 0, 10.0015, 179.999])
      // Snapped to the 3-decimal grid, as the ground floor warms cells.
      points.push({ lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)) });
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map((item) => ({ ellipsoid: item.lat * 1000 + item.lon }));
      },
    },
  });
  await terrain.resolveEllipsoidalGround(points);
  for (let latIndex = -90000; latIndex <= 90000; latIndex += 997)
    for (const lonIndex of [-180000, -120500, -1, 0, 1, 10002, 179999])
      assert.equal(
        terrain.cachedRealEllipsoidalGroundAtCell(latIndex, lonIndex),
        terrain.cachedRealEllipsoidalGround(latIndex / 1000, lonIndex / 1000),
      );
  for (const { lat, lon } of points) {
    const latIndex = Math.round(lat * 1000);
    const lonIndex = Math.round(lon * 1000);
    const byDegrees = terrain.cachedRealEllipsoidalGround(
      latIndex / 1000,
      lonIndex / 1000,
    );
    assert.notEqual(byDegrees, null, `${lat},${lon} is warm`);
    assert.equal(
      terrain.cachedRealEllipsoidalGroundAtCell(latIndex, lonIndex),
      byDegrees,
    );
  }
  // Past the packed range both fall back to the text key: a warm one too.
  await terrain.resolveEllipsoidalGround([{ lat: 600, lon: 0.5 }]);
  assert.equal(
    terrain.cachedRealEllipsoidalGroundAtCell(600000, 500),
    600 * 1000 + 0.5,
  );
  assert.equal(terrain.cachedRealEllipsoidalGroundAtCell(600000, 501), null);
});

test('a pinned cell outlives the cap however cold, until unpinned; every store and eviction counts', async () => {
  const terrain = createTerrainHeights({
    source: stubSource(),
    maxCacheEntries: 4,
  });
  const before = terrain.cacheRevision();
  // The coldest cell, pinned before it is stored, twice.
  terrain.pinKey(terrain.cellKeyAt(0, 0));
  terrain.pinKey(terrain.cellKeyAt(0, 0));
  for (let i = 0; i < 6; i += 1)
    await terrain.resolveEllipsoidalGround([pointAt(i)]);
  assert.ok(terrain.cacheRevision() > before);
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(0)), heightAt(0));
  // The next coldest went in its place.
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(1)), null);
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(2)), null);
  // Pinned twice: one unpin keeps it.
  terrain.unpinKey(terrain.cellKeyAt(0, 0));
  await terrain.resolveEllipsoidalGround([pointAt(6)]);
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(0)), heightAt(0));
  // Unpinned, it goes as any cell does once four newer are stored (the
  // read above made it the most recent).
  terrain.unpinKey(terrain.cellKeyAt(0, 0));
  for (let i = 7; i < 11; i += 1)
    await terrain.resolveEllipsoidalGround([pointAt(i)]);
  assert.equal(terrain.cachedEllipsoidalGround(0, lonAt(0)), null);
});
