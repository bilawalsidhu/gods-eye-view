import { recordingResponse } from '../../src/testSupport/cctvProviderHarness.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PbfWriter } from 'pbf';
import {
  layerWriter,
  zigzag,
} from '../../src/layers/streetLevel/providers/mapillary/coverageFixture.mjs';
import {
  OVERVIEW_BUILD_DEADLINE_MS,
  OVERVIEW_ZOOM,
  _resetOverviewForTest,
  countOverviewPoints,
  compactCells,
  getOverview,
} from './mapillary/overview.js';
import { handleOverview } from './mapillary.js';
import { tileLocalToLonLat } from '../../src/layers/streetLevel/tileMath.js';
import {
  _resetTileCacheForTest,
  fetchMapillaryTile,
  fetchTile,
  holdForRateLimit,
  refusedNow,
  TileUpstreamError,
} from './mapillary/tiles.js';

/** A z3 tile whose `overview` layer has points at tile-local [x, y]. */
function overviewTile(points) {
  const layer = layerWriter('overview', 4096);
  for (const [x, y] of points) layer.add(1, [9, zigzag(x), zigzag(y)], {});
  const pbf = new PbfWriter();
  pbf.writeMessage(3, (_, out) => layer.write(out), null);
  return new Uint8Array(pbf.finish());
}

function withToken(token, run) {
  const before = process.env.MAPILLARY_CLIENT_TOKEN;
  process.env.MAPILLARY_CLIENT_TOKEN = token;
  _resetOverviewForTest();
  _resetTileCacheForTest();
  return Promise.resolve(run()).finally(() => {
    if (before === undefined) delete process.env.MAPILLARY_CLIENT_TOKEN;
    else process.env.MAPILLARY_CLIENT_TOKEN = before;
    _resetOverviewForTest();
    _resetTileCacheForTest();
  });
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

test('overview points are counted into cells, densest first', () => {
  const cells = new Map();
  // Tile 4/3 at z3 starts at lon 0, lat ~40.98; two points close together.
  countOverviewPoints(
    overviewTile([
      [10, 10],
      [12, 11],
      [3000, 3000],
    ]),
    { x: 4, y: 3, z: 3 },
    cells,
  );
  const out = compactCells(cells);
  assert.equal(out.length, 2);
  assert.equal(out[0][2], 2);
  assert.ok(out[0][0] >= 0 && out[0][0] < 1);
  assert.ok(out[0][1] > 40 && out[0][1] < 41);
});

test('a complete overview over the cell cap is not partial', async () => {
  await withToken('fixture', async () => {
    // Step 32 units puts each point in its own 0.25° cell (about 23 units at
    // z3); 128 x 128 points per tile, so two dense tiles pass 20,000 cells.
    const points = [];
    for (let i = 0; i < 128; i++)
      for (let j = 0; j < 128; j++) points.push([i * 32 + 4, j * 32 + 4]);
    const dense = overviewTile(points);
    let asked = 0;
    const fetchImpl = async (url) => {
      asked++;
      const key = /\/2\/(\d+\/\d+\/\d+)\?/.exec(url)[1];
      return key === '3/4/2' || key === '3/5/2'
        ? new Response(dense, { status: 200 })
        : new Response(null, { status: 204 });
    };
    let clock = 0;
    const now = () => clock;
    const first = await getOverview({ fetchImpl, now });
    assert.equal(asked, 64);
    assert.equal(first.cells.length, 20_000);
    clock += 61 * 60 * 1000; // past the one-hour partial TTL, inside six hours
    await getOverview({ fetchImpl, now });
    assert.deepEqual(
      { partial: first.partial, tilesAskedAfterOneHour: asked - 64 },
      { partial: false, tilesAskedAfterOneHour: 0 },
    );
  });
});

test('tiles that keep timing out do not starve the other z3 tiles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await withToken('fixture', async () => {
      const failing = new Set();
      for (let i = 0; i < 12; i++)
        failing.add(`3/${i % 8}/${Math.floor(i / 8)}`);
      const asked = new Set();
      const fetchImpl = (url, { signal }) => {
        const key = /\/2\/(\d+\/\d+\/\d+)\?/.exec(url)[1];
        asked.add(key);
        if (!failing.has(key))
          return Promise.resolve(
            new Response(overviewTile([[2048, 2048]]), { status: 200 }),
          );
        return new Promise((resolve, reject) => {
          // Mapillary hangs; the 30 s per-tile timeout (or the build deadline) ends it.
          const timer = setTimeout(
            () => reject(new DOMException('timeout', 'TimeoutError')),
            30_000,
          );
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(signal.reason);
            },
            { once: true },
          );
        });
      };
      let clock = 0;
      const now = () => clock;
      const outcomes = [];
      for (let build = 0; build < 3; build++) {
        const pending = getOverview({ fetchImpl, now }).then(
          (v) => ({ ok: true, cells: v.cells.length }),
          (e) => ({ ok: false, status: e.status }),
        );
        await flush();
        for (let s = 0; s < 10; s++) {
          t.mock.timers.tick(10_000);
          await flush();
        }
        outcomes.push(await pending);
        clock += 6 * 60 * 1000; // past the 5-minute failure cooldown
      }
      const other = [...asked].filter((k) => !failing.has(k));
      assert.ok(
        other.length > 0,
        `builds: ${JSON.stringify(outcomes)}; tiles ever asked: ${asked.size}, of which available: ${other.length}`,
      );
    });
  } finally {
    t.mock.timers.reset();
  }
});

test('repeated slow builds eventually read every z3 tile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await withToken('fixture', async () => {
      const read = new Set();
      const fetchImpl = (url, { signal }) => {
        const key = /\/2\/(\d+\/\d+\/\d+)\?/.exec(url)[1];
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            read.add(key);
            resolve(
              new Response(overviewTile([[2048, 2048]]), { status: 200 }),
            );
          }, 10_000);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(signal.reason);
            },
            { once: true },
          );
        });
      };
      let clock = 0;
      const now = () => clock;
      const sizes = [];
      for (let build = 0; build < 3; build++) {
        const pending = getOverview({ fetchImpl, now });
        await flush();
        for (let s = 0; s < 9; s++) {
          t.mock.timers.tick(10_000);
          await flush();
        }
        const answer = await pending;
        assert.equal(answer.partial, true);
        sizes.push(read.size);
        clock += 61 * 60 * 1000; // past the partial TTL
      }
      assert.equal(
        read.size,
        64,
        `tiles ever read after builds: ${sizes.join(', ')} of 64`,
      );
    });
  } finally {
    t.mock.timers.reset();
  }
});

test('a cell keeps one of its real points beside the mean', () => {
  const cells = new Map();
  // Tile 4/3 at z3: tile-local x 2 and 20 are both in the 0.25° cell at lon 0.
  countOverviewPoints(
    overviewTile([
      [2, 10],
      [20, 10],
    ]),
    { x: 4, y: 3, z: 3 },
    cells,
  );
  const out = compactCells(cells);
  assert.equal(out.length, 1);
  assert.equal(out[0].length, 5);
  assert.equal(out[0][2], 2);
  const [lon, lat] = tileLocalToLonLat(2, 10, 4096, 4, 3, 3);
  const r = (v) => Math.round(v * 1000) / 1000;
  assert.deepEqual(out[0].slice(3), [r(lon), r(lat)]);
  assert.notEqual(out[0][0], out[0][3]);
});

test('overlapping tile refusals preserve the longest active wait', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  await withToken('configured', async () => {
    holdForRateLimit('configured', '300');
    holdForRateLimit('configured', '10');
    assert.equal(refusedNow('configured').retryAfter, '300');
    process.env.MAPILLARY_CLIENT_TOKEN = 'replacement';
    holdForRateLimit('replacement', '60');
    holdForRateLimit('configured', '5');
    assert.equal(refusedNow('replacement').retryAfter, '60');
  });
});

test('concurrent overview tile refusals report and keep the longest wait', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  await withToken('configured', async () => {
    const waits = ['10', '300', '30', '60'];
    const fetchImpl = async () =>
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': waits.shift() },
      });
    await assert.rejects(getOverview({ fetchImpl }), {
      status: 429,
      retryAfter: '300',
    });
    assert.equal(refusedNow('configured').retryAfter, '300');
  });
});

test('no token answers configured: false without a request', async () => {
  await withToken('', async () => {
    let calls = 0;
    const answer = await getOverview({ fetchImpl: () => calls++ });
    assert.deepEqual(answer, { configured: false, cells: [] });
    assert.equal(calls, 0);
  });
});

test('builds from 64 z3 tiles once and serves the cache after', async () => {
  await withToken('secret', async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(url);
      if (url.includes(`/${OVERVIEW_ZOOM}/4/3?`))
        return new Response(overviewTile([[10, 10]]), { status: 200 });
      return new Response(null, { status: 204 });
    };
    const first = await getOverview({ fetchImpl });
    assert.equal(urls.length, 64);
    assert.ok(
      urls.every((url) => url.startsWith('https://tiles.mapillary.com/')),
    );
    assert.equal(first.configured, true);
    assert.equal(first.cells.length, 1);
    assert.equal(JSON.stringify(first).includes('secret'), false);
    await getOverview({ fetchImpl });
    assert.equal(urls.length, 64);
  });
});

test('a 429 stops the build and is refused until its wait passes', async () => {
  await withToken('secret', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(null, {
        status: 429,
        headers: { 'retry-after': '30' },
      });
    };
    await assert.rejects(getOverview({ fetchImpl }), { status: 429 });
    const after = calls;
    assert.ok(after <= 4);
    await assert.rejects(getOverview({ fetchImpl }), { status: 429 });
    assert.equal(calls, after);
  });
});

test('the route answers JSON and maps a rejected token to 403', async () => {
  const response = () => recordingResponse().res;
  const ok = response();
  await handleOverview({ method: 'GET' }, ok, async () => ({
    configured: false,
    cells: [],
  }));
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(JSON.parse(ok.body), { configured: false, cells: [] });

  const rejected = response();
  await handleOverview({ method: 'GET' }, rejected, async () => {
    throw new TileUpstreamError(401);
  });
  assert.equal(rejected.statusCode, 403);
  assert.equal(JSON.parse(rejected.body).keyRejected, true);
});

test('a 429 on the overview holds the tile route, and the reverse', async () => {
  await withToken('secret', async () => {
    const fetchImpl = async () =>
      new Response(null, { status: 429, headers: { 'retry-after': '30' } });
    await assert.rejects(getOverview({ fetchImpl }), { status: 429 });
    assert.equal(refusedNow('secret')?.status, 429, 'tiles are held too');
  });
  await withToken('secret', async () => {
    holdForRateLimit('secret', '30');
    let calls = 0;
    await assert.rejects(
      getOverview({
        fetchImpl: async () => {
          calls++;
          return new Response(null, { status: 204 });
        },
      }),
      { status: 429 },
    );
    assert.equal(calls, 0, 'the tile route’s hold stops the build');
  });
});

test('a rejected key holds off the next build for the cooldown', async () => {
  await withToken('secret', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(null, { status: 401 });
    };
    await assert.rejects(getOverview({ fetchImpl }), { status: 401 });
    const after = calls;
    await assert.rejects(getOverview({ fetchImpl }), { status: 401 });
    assert.equal(calls, after, 'no new requests while held');
  });
});

test('the build stops at its deadline and counts as failed', async (t) => {
  await withToken('secret', async () => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    // Tiles that never answer until the build gives up on them.
    const fetchImpl = (url, { signal }) => {
      calls++;
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      );
    };
    const pending = getOverview({ fetchImpl });
    await Promise.resolve();
    t.mock.timers.tick(OVERVIEW_BUILD_DEADLINE_MS);
    await assert.rejects(pending, { status: 502 });
    assert.ok(calls < 64, 'the queue is not drained after the deadline');
    t.mock.timers.reset();
  });
});

test('the route says not configured with no-store, and limits each client', async () => {
  const response = () => recordingResponse().res;
  const off = response();
  await handleOverview({ method: 'GET' }, off, async () => ({
    configured: false,
    cells: [],
  }));
  assert.equal(off.headers['Cache-Control'], 'no-store');
  const on = response();
  await handleOverview({ method: 'GET' }, on, async () => ({
    configured: true,
    cells: [],
  }));
  assert.match(on.headers['Cache-Control'], /max-age=3600/);
  const limited = response();
  let loaded = false;
  await handleOverview(
    { method: 'GET', headers: {}, socket: {} },
    limited,
    async () => {
      loaded = true;
      return { configured: true, cells: [] };
    },
    () => false,
  );
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['Retry-After'], '10');
  assert.equal(loaded, false);
});

test('a failed build answers 502 with the cooldown as Retry-After', async () => {
  await withToken('secret', async () => {
    const fetchImpl = async () => new Response(null, { status: 401 });
    await assert.rejects(getOverview({ fetchImpl }));
    const res = recordingResponse().res;
    // Held now: the route answers from the hold.
    await handleOverview({ method: 'GET' }, res, () =>
      getOverview({ fetchImpl }),
    );
    assert.equal(res.statusCode, 403, 'a rejected key still says so');
  });
  await withToken('secret', async () => {
    // Every tile failing (not a refusal) holds for the cooldown.
    const fetchImpl = async () => new Response(null, { status: 500 });
    const first = recordingResponse().res;
    await handleOverview({ method: 'GET' }, first, () =>
      getOverview({ fetchImpl }),
    );
    assert.equal(first.statusCode, 502);
    assert.ok(
      Number(first.headers['Retry-After']) > 0,
      'the first failure says how long too',
    );
    const res = recordingResponse().res;
    await handleOverview({ method: 'GET' }, res, () =>
      getOverview({ fetchImpl }),
    );
    assert.equal(res.statusCode, 502);
    assert.ok(Number(res.headers['Retry-After']) > 0);
  });
});

test('a partial build is kept for an hour, not the full six hours', async (t) => {
  await withToken('secret', async () => {
    let now = 1_000_000_000;
    let calls = 0;
    const fetchImpl = async (url) => {
      calls++;
      if (url.includes(`/${OVERVIEW_ZOOM}/4/3?`))
        return new Response(overviewTile([[10, 10]]), { status: 200 });
      return new Response(null, { status: 500 });
    };
    const first = await getOverview({ fetchImpl, now: () => now });
    assert.equal(first.partial, true);
    const built = calls;
    now += 30 * 60_000;
    await getOverview({ fetchImpl, now: () => now });
    assert.equal(calls, built, 'served from memory within the hour');
    now += 31 * 60_000;
    await getOverview({ fetchImpl, now: () => now });
    assert.ok(calls > built, 'rebuilt after the hour');
  });
});

test('a build for a token since replaced leaves no cache or hold behind', async () => {
  await withToken('old', async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const pending = getOverview({
      fetchImpl: async () => {
        await gate;
        return new Response(null, { status: 401 });
      },
    });
    process.env.MAPILLARY_CLIENT_TOKEN = 'new';
    release();
    await assert.rejects(pending, { status: 401 });
    let calls = 0;
    const answer = await getOverview({
      fetchImpl: async () => {
        calls++;
        return new Response(null, { status: 204 });
      },
    }).catch((error) => error);
    assert.equal(calls > 0, true, 'the new token builds, unheld');
    assert.notEqual(answer?.status, 401);
  });
});

test('a finishing build preserves the replacement token’s hold', async () => {
  await withToken('old', async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const pending = getOverview({
      fetchImpl: async () => {
        await gate;
        return new Response(null, { status: 204 });
      },
    });
    process.env.MAPILLARY_CLIENT_TOKEN = 'new';
    holdForRateLimit('new', '60');
    release();
    await assert.rejects(pending, { status: 503 });
    assert.equal(refusedNow('new')?.status, 429);
  });
});

test('the overview route answers 404 for a child path before the limiter', async () => {
  let calls = 0;
  const allow = () => (++calls, true);
  const load = () => (++calls, { configured: false, cells: [] });
  const child = recordingResponse().res;
  await handleOverview({ method: 'GET', url: '/x' }, child, load, allow);
  assert.equal(child.statusCode, 404);
  assert.equal(calls, 0);
  const root = recordingResponse().res;
  await handleOverview({ method: 'GET', url: '/?v=1' }, root, load, allow);
  assert.equal(root.statusCode, 200);
  assert.equal(calls, 2);
});

test('overview points past the world edge are dropped', () => {
  const cells = new Map();
  countOverviewPoints(overviewTile([[8192, 10]]), { x: 7, y: 3, z: 3 }, cells);
  assert.equal(cells.size, 0);
});

test('cells past the build budget are left out and reported', () => {
  const cells = new Map();
  const dropped = countOverviewPoints(
    overviewTile([
      [10, 10],
      [3000, 3000],
    ]),
    { x: 4, y: 3, z: 3 },
    cells,
    1,
  );
  assert.equal(dropped, true);
  assert.equal(cells.size, 1);
});

test('adjacent overview tiles count a shared edge point only once', () => {
  const cells = new Map();
  countOverviewPoints(
    overviewTile([
      [4096, 200],
      [4200, 201],
    ]),
    { x: 3, y: 3, z: 3 },
    cells,
  );
  countOverviewPoints(overviewTile([[0, 200]]), { x: 4, y: 3, z: 3 }, cells);
  assert.equal(
    compactCells(cells).reduce((sum, cell) => sum + cell[2], 0),
    1,
  );
});

// A detail-route 429 that lands while an overview build is running must stop
// the build from dispatching more upstream tiles (the shared hold).
test('a detail 429 mid-build stops further overview dispatches', async () => {
  await withToken('dummy', async () => {
    const realFetch = globalThis.fetch;
    try {
      const gates = [];
      let overviewDispatches = 0;
      const fetchImpl = () => {
        overviewDispatches++;
        if (overviewDispatches <= 4)
          return new Promise((resolve) =>
            gates.push(() => resolve(new Response(null, { status: 204 }))),
          );
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      const build = getOverview({ fetchImpl });
      await new Promise((r) => setImmediate(r));
      assert.equal(overviewDispatches, 4);
      // The detail route (global fetch) gets a 429 with a 60 s wait.
      globalThis.fetch = async () =>
        new Response(null, { status: 429, headers: { 'retry-after': '60' } });
      await assert.rejects(fetchTile({ z: 14, x: 1, y: 1, key: '14/1/1' }));
      assert.ok(refusedNow('dummy'), 'shared hold is active');
      for (const release of gates) release();
      const result = await build.then(
        (v) => ({ ok: v }),
        (e) => ({ err: e }),
      );
      assert.equal(
        overviewDispatches,
        4,
        `overview kept dispatching during the hold: ${overviewDispatches} requests, result ${JSON.stringify(result.ok ? { partial: result.ok.partial } : result.err?.status)}`,
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test('a tile over the size cap is a 502 that keeps the read failure as its cause', async () => {
  const fetchImpl = async () =>
    new Response(new Uint8Array(64), { status: 200 });
  await assert.rejects(
    fetchMapillaryTile(
      { z: 3, x: 1, y: 1 },
      {
        token: 'configured',
        signal: new AbortController().signal,
        timeoutMs: 1000,
        maxBytes: 8,
        fetchImpl,
      },
    ),
    (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.cause?.code, 'RESPONSE_TOO_LARGE');
      return true;
    },
  );
  const plain = new TileUpstreamError(401);
  assert.equal('cause' in plain, false);
  const cause = new Error('why');
  assert.equal(new TileUpstreamError(502, 'm', null, { cause }).cause, cause);
});
