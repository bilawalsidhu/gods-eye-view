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

// An upstream that answers every z3 tile in a steady 24 s (under the 30 s
// per-tile timeout) must still let repeated partial builds read every tile,
// as the rotation promises.
test('a steady 24 s upstream still reads every z3 tile over repeated builds', async (t) => {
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
          }, 24_000);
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
      let elapsed = 0;
      const now = () => clock + elapsed;
      const sizes = [];
      for (let build = 0; build < 8; build++) {
        elapsed = 0;
        const pending = getOverview({ fetchImpl, now });
        await flush();
        for (let s = 0; s < 91; s++) {
          elapsed += 1000;
          t.mock.timers.tick(1000);
          await flush();
        }
        const answer = await pending;
        assert.equal(answer.partial, true);
        sizes.push(read.size);
        clock += 62 * 60 * 1000; // past the partial TTL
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
