import assert from 'node:assert/strict';
import test from 'node:test';
import { _resetOverviewForTest, getOverview } from './mapillary/overview.js';
import {
  _resetTileCacheForTest,
  fetchTile,
  refusedNow,
} from './mapillary/tiles.js';

// A detail-route 429 that lands while an overview build is running must stop
// the build from dispatching more upstream tiles (the shared hold).
test('a detail 429 mid-build stops further overview dispatches', async () => {
  const before = process.env.MAPILLARY_CLIENT_TOKEN;
  const realFetch = globalThis.fetch;
  process.env.MAPILLARY_CLIENT_TOKEN = 'dummy';
  _resetOverviewForTest();
  _resetTileCacheForTest();
  try {
    const gates = [];
    let overviewDispatches = 0;
    const fetchImpl = (url) => {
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
    if (before === undefined) delete process.env.MAPILLARY_CLIENT_TOKEN;
    else process.env.MAPILLARY_CLIENT_TOKEN = before;
    _resetOverviewForTest();
    _resetTileCacheForTest();
  }
});
