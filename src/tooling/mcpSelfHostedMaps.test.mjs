// The MCP globe panel loads the map from the servers the operator chose
// (GEV_BASEMAP_URL, GEV_TERRAIN_URL), so its page's policy must name them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalMcpServer } from '../../server/mcp/server.js';
import { xyzTileUrl } from '../render/cesium/imagery.js';

/** The policy the server sends with its globe panel page. */
async function panelPolicy(options) {
  const page = await createLocalMcpServer(options).handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'resources/read',
    params: { uri: 'ui://gods-eye-view/globe' },
  });
  return page.result.contents[0]._meta.ui.csp;
}

/** The origins a policy has beyond another's, the same for both of its lists. */
function added(policy, usual) {
  const beyond = (list, base) =>
    list.filter((origin) => !base.includes(origin));
  const connect = beyond(policy.connectDomains, usual.connectDomains);
  assert.deepEqual(
    beyond(policy.resourceDomains, usual.resourceDomains),
    connect,
  );
  return connect;
}

/** Run with these settings in the environment, and none of the others. */
function setEnvironment(t, values) {
  for (const name of ['GEV_BASEMAP_URL', 'GEV_TERRAIN_URL']) {
    const before = process.env[name];
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
}

test('the globe panel may reach the basemap and terrain servers the operator chose', async (t) => {
  setEnvironment(t, {});
  const usual = await panelPolicy();
  assert.deepEqual(
    added(
      await panelPolicy({
        basemapUrl: ' https://tiles.example.test/world/{z}/{x}/{y}.png ',
        terrainUrl: 'https://dem.example.test:8443/mesh/',
      }),
      usual,
    ),
    ['https://tiles.example.test', 'https://dem.example.test:8443'],
  );

  setEnvironment(t, {
    GEV_BASEMAP_URL: 'https://env.example.test/{z}/{x}/{y}.png',
    GEV_TERRAIN_URL: 'https://env-dem.example.test/mesh',
  });
  assert.deepEqual(added(await panelPolicy(), usual), [
    'https://env.example.test',
    'https://env-dem.example.test',
  ]);
});

test('the panel policy names every host a {s} basemap template is read from', async (t) => {
  setEnvironment(t, {});
  const basemapUrl = 'https://{s}.tiles.example.test/{z}/{x}/{y}.png';
  const origins = added(await panelPolicy({ basemapUrl }), await panelPolicy());
  const asked = new Set();
  for (let x = 0; x < 8; x += 1)
    asked.add(
      new URL(
        xyzTileUrl(
          { url: basemapUrl },
          { getNumberOfYTilesAtLevel: () => 8 },
          { x, y: 0, level: 3 },
        ),
      ).origin,
    );
  assert.ok(asked.size > 1);
  assert.deepEqual([...asked].sort(), [...origins].sort());
});

test('unset and flat terrain add no host to the panel policy', async (t) => {
  setEnvironment(t, {});
  const usual = await panelPolicy();
  assert.deepEqual(
    await panelPolicy({ basemapUrl: '', terrainUrl: 'none' }),
    usual,
  );
});

test('an invalid map setting stops the MCP server and does not echo the value', (t) => {
  setEnvironment(t, {});
  for (const [name, setting] of [
    ['GEV_BASEMAP_URL', { basemapUrl: 'http://secret.example.test/tile.png' }],
    ['GEV_TERRAIN_URL', { terrainUrl: 'http://secret.example.test/mesh' }],
  ])
    assert.throws(
      () => createLocalMcpServer(setting),
      (error) =>
        error.message.startsWith(`${name} must be`) &&
        !error.message.includes('secret'),
    );
});
