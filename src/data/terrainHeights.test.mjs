

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveEllipsoidalGround,
  cachedEllipsoidalGround,
} from './terrainHeights.js';

const AUSTIN = { lat: 30.2672, lon: -97.7431 };
const AUSTIN_GEOID_N = -26.9;

async function withFakeFetch(fakeFetch, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function proxyResponse(points) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      results: points.map(([lon, lat]) => ({
        lon,
        lat,
        elevation: 0,
        geoid: 0,
        ellipsoid: lon + lat,
      })),
    }),
  };
}

test('resolveEllipsoidalGround: happy path maps results IN ORDER', async () => {
  const coords = [
    { lat: 1, lon: 10 },
    { lat: 2, lon: 20 },
    { lat: 3, lon: 30 },
  ];
  let capturedUrl = null;
  await withFakeFetch(
    async (url) => {
      capturedUrl = String(url);

      return proxyResponse([[10, 1], [20, 2], [30, 3]]);
    },
    async () => {
      const out = await resolveEllipsoidalGround(coords);
      assert.equal(out.length, 3);
      assert.deepEqual(
        out.map((r) => r.ellipsoid),
        [11, 22, 33]
      );
      for (const r of out) assert.equal(r.source, 'reearth');
    }
  );
  assert.ok(capturedUrl.includes('/api/terrain/heights'));
  assert.ok(capturedUrl.includes('points='));
});

test('resolveEllipsoidalGround: a 300-point input issues exactly 2 fetches (chunked at <=200/request) AND preserves order across the chunk boundary', async () => {

  const oracle = (lat, lon) => lat * 1_000_000 + lon;
  const coords = Array.from({ length: 300 }, (_, i) => ({
    lat: i * 0.001,
    lon: -i * 0.001,
  }));
  let fetchCount = 0;
  const chunkSizes = [];
  await withFakeFetch(
    async (url) => {
      fetchCount += 1;
      const u = new URL(String(url), 'http://internal');
      const pts = u.searchParams.get('points').split(';');
      chunkSizes.push(pts.length);

      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: pts.map((p) => {
            const [lon, lat] = p.split(',').map(Number);
            return { lon, lat, elevation: 0, geoid: 0, ellipsoid: oracle(lat, lon) };
          }),
        }),
      };
    },
    async () => {
      const out = await resolveEllipsoidalGround(coords);
      assert.equal(out.length, 300);

      for (const k of [0, 1, 199, 200, 299]) {
        const lat = Number(coords[k].lat.toFixed(5));
        const lon = Number(coords[k].lon.toFixed(5));
        assert.equal(
          out[k].ellipsoid,
          oracle(lat, lon),
          `out[${k}] must map to the oracle of coords[${k}] (order held within+across chunks)`
        );
        assert.equal(out[k].source, 'reearth');
      }
    }
  );
  assert.equal(fetchCount, 2, `expected 2 fetches for 300 points at <=200/chunk, got ${fetchCount}`);
  for (const size of chunkSizes) {
    assert.ok(size <= 200, `chunk size ${size} exceeds the 200-point ceiling`);
  }
  assert.equal(
    chunkSizes.reduce((a, b) => a + b, 0),
    300,
    'chunk sizes must sum to the total input length'
  );
});

test('resolveEllipsoidalGround: proxy failure falls back to sourceOrthometricM + geoidHeight (Austin)', async () => {
  await withFakeFetch(
    async () => {
      throw new Error('simulated network failure');
    },
    async () => {
      const out = await resolveEllipsoidalGround([
        { lat: AUSTIN.lat, lon: AUSTIN.lon, sourceOrthometricM: 150 },
      ]);
      assert.equal(out.length, 1);
      const expected = 150 + AUSTIN_GEOID_N;
      assert.ok(
        Math.abs(out[0].ellipsoid - expected) <= 2.5,
        `expected ≈${expected} (±2.5), got ${out[0].ellipsoid}`
      );
      assert.ok(
        Math.abs(out[0].ellipsoid - 123) <= 2.5,
        `expected ≈123 (±2.5) per the brief's worked example, got ${out[0].ellipsoid}`
      );
      assert.equal(out[0].source, 'geoid-fallback');
    }
  );
});

test('resolveEllipsoidalGround: proxy failure + no sourceOrthometricM falls back to geoidHeight alone (H≈0 coast prior)', async () => {
  const point = { lat: 51.0, lon: -1.0 };
  await withFakeFetch(
    async () => {
      throw new Error('simulated network failure');
    },
    async () => {
      const out = await resolveEllipsoidalGround([point]);
      assert.equal(out.length, 1);
      assert.equal(out[0].source, 'geoid-fallback');

      assert.ok(Number.isFinite(out[0].ellipsoid));
      assert.ok(Math.abs(out[0].ellipsoid) < 200, 'geoid undulation should be within the -106..+85 m worldwide range (with margin)');
    }
  );
});

test('resolveEllipsoidalGround: a repeated coord issues NO second fetch (in-memory cache)', async () => {
  const point = { lat: 12.34567, lon: 56.78901 };
  let fetchCount = 0;
  await withFakeFetch(
    async (url) => {
      fetchCount += 1;
      const u = new URL(String(url), 'http://internal');
      const pts = u.searchParams.get('points').split(';').map((p) => p.split(',').map(Number));
      return proxyResponse(pts);
    },
    async () => {
      const first = await resolveEllipsoidalGround([point]);
      const second = await resolveEllipsoidalGround([point]);
      assert.equal(first[0].ellipsoid, second[0].ellipsoid);
      assert.equal(second[0].source, 'reearth');
    }
  );
  assert.equal(fetchCount, 1, `expected exactly 1 fetch across both calls (cache hit on the 2nd), got ${fetchCount}`);
});

test('resolveEllipsoidalGround: repeated coord within the SAME batch also only fetches once', async () => {
  const point = { lat: 22.5001, lon: 33.5001 };
  let fetchCount = 0;
  let lastPointCount = 0;
  await withFakeFetch(
    async (url) => {
      fetchCount += 1;
      const u = new URL(String(url), 'http://internal');
      const pts = u.searchParams.get('points').split(';');
      lastPointCount = pts.length;
      const parsed = pts.map((p) => p.split(',').map(Number));
      return proxyResponse(parsed);
    },
    async () => {
      const out = await resolveEllipsoidalGround([point, point, point]);
      assert.equal(out.length, 3);
      assert.equal(out[0].ellipsoid, out[1].ellipsoid);
      assert.equal(out[1].ellipsoid, out[2].ellipsoid);
    }
  );
  assert.equal(fetchCount, 1);
  assert.equal(lastPointCount, 1, 'the duplicate point should be de-duplicated before hitting the network');
});

test('resolveEllipsoidalGround: rounds coordinates to 5 decimals for the cache key (near-identical points share one fetch)', async () => {
  const a = { lat: 44.111112, lon: 55.222223 };
  const b = { lat: 44.1111124, lon: 55.2222234 };
  let fetchCount = 0;
  await withFakeFetch(
    async (url) => {
      fetchCount += 1;
      const u = new URL(String(url), 'http://internal');
      const pts = u.searchParams.get('points').split(';').map((p) => p.split(',').map(Number));
      return proxyResponse(pts);
    },
    async () => {
      await resolveEllipsoidalGround([a]);
      await resolveEllipsoidalGround([b]);
    }
  );
  assert.equal(fetchCount, 1, 'points identical at 5-decimal rounding should share the in-memory cache');
});

test('cachedEllipsoidalGround: returns the prior resolved ellipsoid value synchronously', async () => {
  const point = { lat: 9.87654, lon: 8.76543 };
  assert.equal(cachedEllipsoidalGround(point.lat, point.lon), null, 'cold cache must return null');
  await withFakeFetch(
    async (url) => {
      const u = new URL(String(url), 'http://internal');
      const pts = u.searchParams.get('points').split(';').map((p) => p.split(',').map(Number));
      return proxyResponse(pts);
    },
    async () => {
      const [result] = await resolveEllipsoidalGround([point]);
      const cached = cachedEllipsoidalGround(point.lat, point.lon);
      assert.equal(cached, result.ellipsoid);
    }
  );
});

test('cachedEllipsoidalGround: returns null for a coordinate never resolved', () => {
  assert.equal(cachedEllipsoidalGround(-89.99999, 179.99999), null);
});

test('cachedEllipsoidalGround: also populated by the geoid-fallback path (cache stores fallback results too)', async () => {
  const point = { lat: -33.5, lon: 151.2 };
  await withFakeFetch(
    async () => {
      throw new Error('simulated network failure');
    },
    async () => {
      const [result] = await resolveEllipsoidalGround([point]);
      const cached = cachedEllipsoidalGround(point.lat, point.lon);
      assert.equal(cached, result.ellipsoid);
    }
  );
});

test('resolveEllipsoidalGround: a non-ok HTTP response is treated as failure and falls back', async () => {
  const point = { lat: 61.001, lon: -149.001 };
  await withFakeFetch(
    async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }),
    async () => {
      const out = await resolveEllipsoidalGround([
        { ...point, sourceOrthometricM: 10 },
      ]);
      assert.equal(out[0].source, 'geoid-fallback');
      assert.ok(Number.isFinite(out[0].ellipsoid));
    }
  );
});

test('resolveEllipsoidalGround: geoid fallback cools down retries, then self-heals after 60s', async () => {
  const point = { lat: 64.20001, lon: -21.90001, sourceOrthometricM: 25 };
  const originalNow = Date.now;
  let now = 5_000_000;
  let fetchCount = 0;
  Date.now = () => now;
  try {
    await withFakeFetch(
      async (url) => {
        fetchCount += 1;
        if (fetchCount === 1) throw new Error('simulated outage');
        const u = new URL(String(url), 'http://internal');
        const points = u.searchParams.get('points').split(';').map((pair) => pair.split(',').map(Number));
        return proxyResponse(points);
      },
      async () => {
        const first = await resolveEllipsoidalGround([point]);
        assert.equal(first[0].source, 'geoid-fallback');

        const cooling = await resolveEllipsoidalGround([point]);
        assert.equal(cooling[0].source, 'geoid-fallback');
        assert.equal(fetchCount, 1, 'a warm request during cooldown must not hit the failing proxy');

        now += 60_001;
        const healed = await resolveEllipsoidalGround([point]);
        assert.equal(fetchCount, 2, 'the point should retry after cooldown');
        assert.equal(healed[0].source, 'reearth');

        await resolveEllipsoidalGround([point]);
        assert.equal(fetchCount, 2, 'a successful retry replaces fallback and clears retry work');
      }
    );
  } finally {
    Date.now = originalNow;
  }
});

test('resolveEllipsoidalGround: an empty input array resolves to an empty array without fetching', async () => {
  let fetchCount = 0;
  await withFakeFetch(
    async () => {
      fetchCount += 1;
      return proxyResponse([]);
    },
    async () => {
      const out = await resolveEllipsoidalGround([]);
      assert.deepEqual(out, []);
    }
  );
  assert.equal(fetchCount, 0);
});
