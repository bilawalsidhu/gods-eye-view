import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { tilesForBounds } from '../../data/tomtomTiles.js';
import { installationFeedback } from '../../data/installationFeedback.js';
import {
  createInstallationSource,
  installationAnchorBox,
  installationTileZoom,
  MILITARY_TILE_MAX,
  MILITARY_TILE_MIN_ZOOM,
} from './source.js';
import {
  clearSharedOpenFreeMapTiles,
  decodeOpenFreeMapMilitaryTile,
  decodeOpenFreeMapTile,
} from '../../sources/openFreeMap.js';

const box = { south: 30.1, west: -97.9, north: 30.3, east: -97.6 };
test('a wide-view pack failure names the unavailable data without an API fallback', async () => {
  const source = createInstallationSource({
    fetchImpl: async () => assert.fail('no API request for bundled names'),
    loadNames: async () => {
      throw new Error('asset unavailable');
    },
  });
  await assert.rejects(
    source.getMappedSites({ south: 20, west: -130, north: 60, east: -60 }),
    (error) => {
      assert.equal(error.failureReason, 'names_unavailable');
      assert.equal(
        installationFeedback({
          status: 'unavailable',
          failureReason: error.failureReason,
        }),
        'Mapped names temporarily unavailable',
      );
      return true;
    },
  );
});
test('mapped-site sources validate viewport bounds and preserve the exact retry key', async () => {
  const calls = [];
  const source = createInstallationSource({
    fetchImpl: async (url) => {
      calls.push(new URL(url, 'https://example.test'));
      return new Response(JSON.stringify({ elements: [], status: 'stale' }));
    },
  });
  for (const invalid of [
    null,
    { ...box, east: Infinity },
    { ...box, north: 91 },
    { ...box, south: 31 },
  ])
    await assert.rejects(
      source.getMappedSites(invalid),
      /bounded installation viewport/,
    );
  assert.equal(calls.length, 0);
  const payload = await source.getMappedSites(box, { exact: true });
  assert.equal(payload.status, 'stale');
  assert.equal(calls[0].pathname, '/api/military-installations');
  assert.equal(calls[0].searchParams.get('exact'), '1');
  assert.equal(calls[0].searchParams.get('south'), '30.10000');
});
test('malformed installation and place snapshots are never accepted as empty success', async () => {
  const source = createInstallationSource({
    fetchImpl: async () => new Response('{}'),
  });
  await assert.rejects(
    source.getMappedSites(box),
    /Malformed installation snapshot/,
  );
  await assert.rejects(
    source.searchNearby({ latitude: 30.2, longitude: -97.7, radiusM: 1000 }),
    /Malformed nearby-place snapshot/,
  );
});
test('installation response parsing respects cancellation before any follow-on search', async () => {
  const controller = new AbortController();
  const source = createInstallationSource({
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        controller.abort();
        return { elements: [] };
      },
    }),
  });
  await assert.rejects(
    source.getMappedSites(box, { signal: controller.signal }),
    { name: 'AbortError' },
  );
});

test('mapped-site sources normalize records and derive saturation from legacy cache metadata', async () => {
  const source = createInstallationSource({
    fetchImpl: async () =>
      Response.json({
        elements: [
          {
            type: 'node',
            id: 1,
            lat: 30.2,
            lon: -97.7,
            tags: { military: 'airfield', name: 'Fixture Field' },
          },
        ],
        elementCap: 1,
        status: 'stale',
        retrievedAt: '2026-01-01T00:00:00Z',
      }),
  });
  const payload = await source.getMappedSites(box);
  assert.equal(payload.records[0].name, 'Fixture Field');
  assert.equal(payload.records[0].latitude, 30.2);
  assert.equal(payload.records[0].retrievedAt, '2026-01-01T00:00:00Z');
  assert.equal(payload.saturated, true);
  assert.equal(payload.status, 'stale');
  assert.equal('elements' in payload, false);
});

test('installation tiles never drop below z9, where military areas exist', () => {
  // OpenMapTiles omits landuse=military below z9; a z6-z8 view used to read as
  // an empty, "Mapped sites loaded" area in Cockpit and wide follow views.
  assert.equal(
    installationTileZoom({
      south: 30.3,
      west: -97.8,
      north: 30.33,
      east: -97.74,
    }),
    12,
  );
  assert.equal(
    installationTileZoom({ south: 30, west: -98, north: 31, east: -97 }),
    10,
  );
  assert.equal(
    installationTileZoom({ south: 30, west: -98.2, north: 31.4, east: -96.8 }),
    9,
  );
  assert.equal(
    installationTileZoom({ south: 28, west: -100, north: 32, east: -96 }),
    null,
  );
});

test('a Contacts window fits the tile cap at z9 from the tropics to the Arctic', () => {
  for (const latitude of [0, 30.3125, 51.5, 60, 70]) {
    const box = installationAnchorBox({ latitude, longitude: -97.765 });
    assert.ok(box, `window at ${latitude}`);
    assert.ok(
      tilesForBounds(box, MILITARY_TILE_MIN_ZOOM, { maxTiles: 64 }).length <=
        MILITARY_TILE_MAX,
    );
    assert.ok(box.south < latitude && box.north > latitude);
  }
  assert.equal(
    installationAnchorBox({ latitude: 30.3125, longitude: -97.765 }).radiusM,
    100_000,
  );
  assert.ok(
    installationAnchorBox({ latitude: 60, longitude: 10 }).radiusM < 100_000,
  );
  assert.equal(
    installationAnchorBox({ latitude: Number.NaN, longitude: 0 }),
    null,
  );
});

test('too-wide tile views use bundled named points without requesting tiles', async () => {
  const fetched = [];
  const source = createInstallationSource({
    fetchImpl: async () =>
      Response.json({ code: 'OVERPASS_NOT_CONFIGURED', retryable: false }),
    mapTiles: {
      clear() {},
      async fetchBounds(box, { zoom }) {
        fetched.push(zoom);
        return { tiles: [], partial: false };
      },
    },
  });
  const wide = await source.getMappedSites({
    south: 28,
    west: -100,
    north: 32,
    east: -96,
  });
  assert.equal(wide.wide, true);
  assert.equal(wide.status, 'ready');
  assert.ok(wide.records.some((r) => r.name === 'Fort Hood'));
  assert.ok(wide.records.every((r) => r.namedArea));
  assert.deepEqual(
    fetched,
    [],
    'no tile request for a view the tiles cannot answer',
  );
  await source.getMappedSites({
    south: 30,
    west: -98.2,
    north: 31.4,
    east: -96.8,
  });
  assert.deepEqual(fetched, [9]);
});

test('the military-only decoder keeps Camp Mabry and skips road geometry', () => {
  const bytes = readFileSync(
    new URL(
      '../../data/fixtures/ofm-camp-mabry-12-935-1685.pbf',
      import.meta.url,
    ),
  );
  const full = decodeOpenFreeMapTile(bytes, 12, 935, 1685);
  const military = decodeOpenFreeMapMilitaryTile(bytes, 12, 935, 1685);
  assert.ok(full.roads.length > 0);
  assert.equal(military.roads.length, 0);
  assert.deepEqual(
    military.military.map((record) => record.id),
    full.military.map((record) => record.id),
  );
});

test('installation API transports never receive vector-tile URLs', async (t) => {
  t.after(clearSharedOpenFreeMapTiles);
  const calls = [];
  const tileFetch = async (url) => {
    calls.push(url);
    return url.endsWith('/planet')
      ? Response.json({
          tiles: ['https://tiles.openfreemap.org/test/{z}/{x}/{y}.pbf'],
        })
      : new Response(
          readFileSync(
            new URL(
              '../../data/fixtures/ofm-camp-mabry-12-935-1685.pbf',
              import.meta.url,
            ),
          ),
        );
  };
  t.mock.method(globalThis, 'fetch', tileFetch);
  for (const tileFetchImpl of [undefined, tileFetch]) {
    clearSharedOpenFreeMapTiles();
    const source = createInstallationSource({
      tileFetchImpl,
      fetchImpl: async (url) => {
        assert.ok(url.startsWith('/api/'));
        return Response.json({
          code: 'OVERPASS_NOT_CONFIGURED',
          retryable: false,
        });
      },
    });
    const data = await source.getMappedSites({
      south: 30.3,
      west: -97.77,
      north: 30.32,
      east: -97.75,
    });
    assert.ok(data.records.length);
  }
  assert.ok(calls.length >= 4);
});

const campMabryBox = {
  south: 30.3,
  west: -97.77,
  north: 30.32,
  east: -97.75,
};
const campMabryTile = decodeOpenFreeMapMilitaryTile(
  readFileSync(
    new URL(
      '../../data/fixtures/ofm-camp-mabry-12-935-1685.pbf',
      import.meta.url,
    ),
  ),
  12,
  935,
  1685,
);

test(
  'transient Overpass failures fall back to tiles without latching ' +
    'unavailability and recover on healthy requests',
  async () => {
    const transientFailures = [
      {
        label: '429 rate_limited',
        fail: async () =>
          Response.json(
            { reason: 'rate_limited', retryAfterMs: 5000 },
            { status: 429 },
          ),
      },
      {
        label: '429 without reason',
        fail: async () =>
          Response.json(
            { error: 'Rate limit exceeded' },
            { status: 429, headers: { 'Retry-After': '5' } },
          ),
      },
      {
        label: '503 timeout',
        fail: async () => Response.json({ reason: 'timeout' }, { status: 503 }),
      },
      {
        label: '503 query_failed',
        fail: async () =>
          Response.json({ reason: 'query_failed' }, { status: 503 }),
      },
      {
        label: '502 HTML gateway error',
        fail: async () =>
          new Response('<html>Bad Gateway</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        label: '504 empty gateway timeout',
        fail: async () => new Response('', { status: 504 }),
      },
      {
        label: '500 with query_failed reason',
        fail: async () =>
          Response.json({ reason: 'query_failed' }, { status: 500 }),
      },
      {
        label: 'network TypeError',
        fail: async () => {
          throw new TypeError('fetch failed');
        },
      },
      {
        label: 'TimeoutError',
        fail: async () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
      },
      {
        label: 'HTTP 200 body stream disconnect',
        fail: async () => ({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => {
            throw new TypeError('terminated');
          },
        }),
      },
    ];

    for (const { label, fail } of transientFailures) {
      let apiCalls = 0;
      let tileCalls = 0;
      const source = createInstallationSource({
        fetchImpl: async () => {
          apiCalls += 1;
          if (apiCalls === 1) return fail();
          return Response.json({
            elements: [
              {
                type: 'node',
                id: 42,
                lat: 30.31,
                lon: -97.76,
                tags: { military: 'base', name: 'Live Overpass Base' },
              },
            ],
            status: 'ready',
            retrievedAt: '2026-01-01T00:00:00Z',
          });
        },
        mapTiles: {
          clear() {},
          async fetchBounds() {
            tileCalls += 1;
            return { tiles: [campMabryTile], partial: false };
          },
        },
      });

      const fallback = await source.getMappedSites(campMabryBox);
      assert.equal(apiCalls, 1, `${label}: queried Overpass once`);
      assert.equal(tileCalls, 1, `${label}: fell back to tiles`);
      assert.equal(fallback.tileSource, true, `${label}: marked as tileSource`);
      assert.equal(fallback.status, 'ready', `${label}: status ready`);
      assert.ok(fallback.records.length > 0, `${label}: returned tile records`);

      const recovered = await source.getMappedSites(campMabryBox);
      assert.equal(
        apiCalls,
        2,
        `${label}: did not latch overpassUnavailable permanently`,
      );
      assert.equal(tileCalls, 1, `${label}: recovered without calling tiles`);
      assert.equal(recovered.tileSource, undefined, `${label}: live response`);
      assert.equal(recovered.records[0].name, 'Live Overpass Base');
    }
  },
);

test('Hosted access denials and malformed 200 JSON reject with zero tile requests', async () => {
  // 1. Thrown sign-in / auth Error must not fall back to tiles.
  {
    let tileCalls = 0;
    const authError = new Error('Sign in to access layer data');
    const source = createInstallationSource({
      fetchImpl: async () => {
        throw authError;
      },
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(
      source.getMappedSites(campMabryBox),
      (error) => error === authError,
    );
    assert.equal(tileCalls, 0);
  }

  // 2. HTTP 403 carrying reason: 'timeout' must not fall back to tiles.
  {
    let tileCalls = 0;
    const source = createInstallationSource({
      fetchImpl: async () =>
        Response.json({ reason: 'timeout' }, { status: 403 }),
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.failureReason, 'unavailable');
      return true;
    });
    assert.equal(tileCalls, 0);
  }

  // 3. Hosted 503 VIEWER_PASS_UNAVAILABLE must not fall back to tiles.
  {
    let tileCalls = 0;
    const source = createInstallationSource({
      fetchImpl: async () =>
        Response.json(
          {
            error: 'Viewing is unavailable right now',
            code: 'VIEWER_PASS_UNAVAILABLE',
          },
          { status: 503 },
        ),
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, 'VIEWER_PASS_UNAVAILABLE');
      assert.equal(error.failureReason, 'unavailable');
      return true;
    });
    assert.equal(tileCalls, 0);
  }

  // 4. Plain non-transient HTTP denials still reject without tile fallback.
  for (const status of [400, 401, 403, 500]) {
    let tileCalls = 0;
    const source = createInstallationSource({
      fetchImpl: async () => Response.json({ error: 'denied' }, { status }),
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(
      source.getMappedSites(campMabryBox),
      (error) =>
        error.status === status && error.failureReason === 'unavailable',
    );
    assert.equal(tileCalls, 0, `HTTP ${status} must not fall back to tiles`);
  }

  // 5. Malformed HTTP 200 JSON stays a SyntaxError without tile fallback.
  {
    let tileCalls = 0;
    const source = createInstallationSource({
      fetchImpl: async () => new Response('{bad json', { status: 200 }),
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(source.getMappedSites(campMabryBox), {
      name: 'SyntaxError',
    });
    assert.equal(tileCalls, 0);
  }

  // 6. Access denials carrying retryable: false / unavailable: true must not
  // latch overpassUnavailable or request tiles; the next load still calls API.
  for (const deniedResponse of [
    {
      label: '403 with retryable: false and unavailable: true',
      status: 403,
      body: {
        reason: 'timeout',
        retryable: false,
        unavailable: true,
      },
    },
    {
      label: '503 VIEWER_PASS_UNAVAILABLE with retryable: false',
      status: 503,
      body: {
        code: 'VIEWER_PASS_UNAVAILABLE',
        retryable: false,
        unavailable: true,
      },
    },
  ]) {
    let apiCalls = 0;
    let tileCalls = 0;
    const source = createInstallationSource({
      fetchImpl: async () => {
        apiCalls += 1;
        if (apiCalls === 1)
          return Response.json(deniedResponse.body, {
            status: deniedResponse.status,
          });
        return Response.json({
          elements: [
            {
              type: 'node',
              id: 77,
              lat: 30.31,
              lon: -97.76,
              tags: { military: 'base', name: 'Recovered After Denial' },
            },
          ],
          status: 'ready',
          retrievedAt: '2026-01-01T00:00:00Z',
        });
      },
      mapTiles: {
        clear() {},
        async fetchBounds() {
          tileCalls += 1;
          return { tiles: [campMabryTile], partial: false };
        },
      },
    });
    await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
      assert.equal(error.status, deniedResponse.status);
      assert.equal(error.retryable, false);
      assert.equal(error.failureReason, 'unavailable');
      return true;
    });
    assert.equal(tileCalls, 0, `${deniedResponse.label}: zero tile requests`);
    const next = await source.getMappedSites(campMabryBox);
    assert.equal(
      apiCalls,
      2,
      `${deniedResponse.label}: next load still calls Overpass`,
    );
    assert.equal(tileCalls, 0, `${deniedResponse.label}: still zero tiles`);
    assert.equal(next.records[0].name, 'Recovered After Denial');
  }
});

test(
  'cancellation preserves caller abort reason, cancels unread bodies, ' +
    'and keeps independent AbortErrors',
  async () => {
    // 1. Caller aborts with a custom reason while fetch rejects with TypeError.
    {
      let tileCalls = 0;
      const controller = new AbortController();
      const customReason = new Error('viewport superseded');
      const source = createInstallationSource({
        fetchImpl: async () => {
          controller.abort(customReason);
          throw new TypeError('fetch failed');
        },
        mapTiles: {
          clear() {},
          async fetchBounds() {
            tileCalls += 1;
            return { tiles: [campMabryTile], partial: false };
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox, { signal: controller.signal }),
        (error) => error === customReason,
      );
      assert.equal(tileCalls, 0);
    }

    // 2. Caller aborts after response headers arrive: body is cancelled.
    {
      let tileCalls = 0;
      let bodyCancelled = false;
      const controller = new AbortController();
      const customReason = new Error('aborted before body');
      const source = createInstallationSource({
        fetchImpl: async () => {
          controller.abort(customReason);
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            body: {
              cancel: async () => {
                bodyCancelled = true;
              },
            },
            json: async () => assert.fail('must not read abandoned body'),
          };
        },
        mapTiles: {
          clear() {},
          async fetchBounds() {
            tileCalls += 1;
            return { tiles: [campMabryTile], partial: false };
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox, { signal: controller.signal }),
        (error) => error === customReason,
      );
      assert.equal(bodyCancelled, true);
      assert.equal(tileCalls, 0);
    }

    // 3. Cancelled while parsing a transient error response body.
    {
      let tileCalls = 0;
      let bodyCancelled = false;
      const controller = new AbortController();
      const source = createInstallationSource({
        fetchImpl: async () => ({
          ok: false,
          status: 503,
          headers: new Headers(),
          body: {
            cancel: async () => {
              bodyCancelled = true;
            },
          },
          json: async () => {
            controller.abort();
            return { reason: 'timeout' };
          },
        }),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            tileCalls += 1;
            return { tiles: [campMabryTile], partial: false };
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox, { signal: controller.signal }),
        { name: 'AbortError' },
      );
      assert.equal(bodyCancelled, true);
      assert.equal(tileCalls, 0);
    }

    // 4. Caller aborts while tile fallback is in flight (even if tiles throw TypeError).
    {
      const controller = new AbortController();
      const customReason = new Error('aborted during fallback');
      const source = createInstallationSource({
        fetchImpl: async () =>
          Response.json({ reason: 'timeout' }, { status: 503 }),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            controller.abort(customReason);
            throw new TypeError('tile socket closed');
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox, { signal: controller.signal }),
        (error) => error === customReason,
      );
    }

    // 5. Independent AbortError without caller signal propagates cleanly.
    {
      let tileCalls = 0;
      const independentAbort = new DOMException('aborted', 'AbortError');
      const source = createInstallationSource({
        fetchImpl: async () => {
          throw independentAbort;
        },
        mapTiles: {
          clear() {},
          async fetchBounds() {
            tileCalls += 1;
            return { tiles: [campMabryTile], partial: false };
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox),
        (error) => error === independentAbort,
      );
      assert.equal(tileCalls, 0);
    }
  },
);

test(
  'double failure surfaces original Overpass status, reason, ' +
    'and Retry-After metadata',
  async () => {
    // 1. Structured Overpass 503 timeout + body retryAfterMs vs delta-seconds header.
    {
      const source = createInstallationSource({
        fetchImpl: async () =>
          Response.json(
            { reason: 'timeout', retryAfterMs: 12000 },
            { status: 503, headers: { 'Retry-After': '5' } },
          ),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            throw new Error('tile server down');
          },
        },
      });
      await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
        assert.equal(error.message, 'Installation context unavailable');
        assert.equal(error.status, 503);
        assert.equal(error.failureReason, 'timeout');
        assert.equal(error.retryAfterMs, 12000);
        assert.equal(error.retryable, true);
        return true;
      });
    }

    // 2. HTML 503 gateway failure preserves status and HTTP-date Retry-After.
    {
      const retryDate = new Date(Date.now() + 30_000).toUTCString();
      const source = createInstallationSource({
        fetchImpl: async () =>
          new Response('<html>Service Unavailable</html>', {
            status: 503,
            headers: {
              'Content-Type': 'text/html',
              'Retry-After': retryDate,
            },
          }),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            throw new Error('tile server down');
          },
        },
      });
      await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
        assert.equal(error.status, 503);
        assert.equal(error.failureReason, 'unavailable');
        assert.ok(
          error.retryAfterMs >= 25_000 && error.retryAfterMs <= 35_000,
          `expected HTTP-date Retry-After near 30s, got ${error.retryAfterMs}`,
        );
        return true;
      });
    }

    // 3. Proxy 429 rate-limit with delta-seconds Retry-After and smaller bodyMs.
    {
      const source = createInstallationSource({
        fetchImpl: async () =>
          Response.json(
            { error: 'Rate limit exceeded', retryAfterMs: 2000 },
            { status: 429, headers: { 'Retry-After': '5' } },
          ),
        mapTiles: {
          clear() {},
          async fetchBounds() {
            throw new Error('tile server down');
          },
        },
      });
      await assert.rejects(source.getMappedSites(campMabryBox), (error) => {
        assert.equal(error.status, 429);
        assert.equal(error.failureReason, 'rate_limited');
        assert.equal(error.retryAfterMs, 5000);
        return true;
      });
    }

    // 4. Transient network error from fetchImpl.
    {
      const networkError = new TypeError('fetch failed');
      const source = createInstallationSource({
        fetchImpl: async () => {
          throw networkError;
        },
        mapTiles: {
          clear() {},
          async fetchBounds() {
            throw new Error('tile server down');
          },
        },
      });
      await assert.rejects(
        source.getMappedSites(campMabryBox),
        (error) => error === networkError,
      );
    }
  },
);
