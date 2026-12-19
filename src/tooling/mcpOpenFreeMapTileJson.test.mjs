// Where the local MCP server's Street Traffic and Mapped Installations read
// OpenFreeMap tiles: the operator's OPENFREEMAP_TILEJSON_URL, as the page does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalToolServices } from '../../server/mcp/services.js';

const PUBLIC_TILEJSON = 'https://tiles.openfreemap.org/planet';

/** The TileJSON address each source asks for first, with the app server's own routes answered. */
async function tileJsonsAsked(options) {
  const asked = [];
  const { traffic, installations } = createLocalToolServices({
    ...options,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith('/api/'))
        return Response.json(
          { code: 'OVERPASS_NOT_CONFIGURED', retryable: false },
          { status: 503 },
        );
      asked.push(url.href);
      throw new Error('stop after the TileJSON request');
    },
  });
  await traffic.prefetch();
  const first = asked.splice(0);
  await installations
    .getMappedSites({ south: 30.3, west: -97.77, north: 30.32, east: -97.75 })
    .catch(() => {});
  return { traffic: first, installations: asked };
}

test('MCP traffic and installations read the tile server the operator chose', async (t) => {
  const previous = process.env.OPENFREEMAP_TILEJSON_URL;
  delete process.env.OPENFREEMAP_TILEJSON_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENFREEMAP_TILEJSON_URL;
    else process.env.OPENFREEMAP_TILEJSON_URL = previous;
  });
  const expected = (address) => ({
    traffic: [address],
    installations: [address],
  });
  assert.deepEqual(await tileJsonsAsked({}), expected(PUBLIC_TILEJSON));
  assert.deepEqual(
    await tileJsonsAsked({
      openFreeMapTileJsonUrl: 'https://tiles.example.test/planet',
    }),
    expected('https://tiles.example.test/planet'),
  );
  // A path on the app's own origin resolves against the app the MCP reads.
  assert.deepEqual(
    await tileJsonsAsked({
      apiBase: 'http://127.0.0.1:5000',
      openFreeMapTileJsonUrl: '/tiles/planet',
    }),
    expected('http://127.0.0.1:5000/tiles/planet'),
  );
  // Left out, the variable is read from the environment, as PHOTON_URL is.
  process.env.OPENFREEMAP_TILEJSON_URL = 'https://env.example.test/planet';
  assert.deepEqual(
    await tileJsonsAsked({}),
    expected('https://env.example.test/planet'),
  );
});

test('an invalid OPENFREEMAP_TILEJSON_URL stops the MCP server and does not echo the value', () => {
  assert.throws(
    () =>
      createLocalToolServices({
        openFreeMapTileJsonUrl: 'http://user:secret@tiles.example.test/planet',
        fetchImpl: async () => assert.fail('no request'),
      }),
    (error) => {
      assert.match(error.message, /OPENFREEMAP_TILEJSON_URL/);
      assert.ok(!error.message.includes('secret'));
      return true;
    },
  );
});
