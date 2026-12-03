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
import {
  _resetTileCacheForTest,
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

test('the world overview marks an answer trimmed to the densest cells as partial', async () => {
  const points = [];
  for (let x = 32; x < 4096; x += 128)
    for (let y = 32; y < 4096; y += 128) points.push([x, y]);
  const bytes = overviewTile(points);
  await withToken('configured', async () => {
    const answer = await getOverview({
      fetchImpl: async () => new Response(bytes),
    });
    assert.equal(answer.cells.length, 20_000);
    assert.equal(answer.partial, true);
  });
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
