// /api/vessels with the provider setting: which feed answers, what it says
// about its own coverage, and what a refused configuration looks like. The
// plugin runs for real; Digitraffic is a faked fetch and the stream providers
// talk to a local websocket, so nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { until } from '../../../src/testSupport/until.mjs';
import { aisLiveProxy } from './ais-live.js';
import { clearAisStreamCache } from './ais-store.js';
import {
  DIGITRAFFIC_LOCATIONS_URL,
  DIGITRAFFIC_VESSELS_URL,
} from './digitraffic.js';

function install(plugin) {
  const routes = new Map();
  plugin.configureServer({
    middlewares: {
      use(route, handler) {
        routes.set(route, handler);
      },
    },
  });
  return async (url = '') => {
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      end(body) {
        this.body = body;
      },
    };
    await routes.get('/api/vessels')(
      // The mount strips its own path, as the dev server's does.
      { url: url.startsWith('/') ? url : `/${url}`, method: 'GET' },
      response,
    );
    return { ...response, json: () => JSON.parse(response.body) };
  };
}

const ENV_KEYS = [
  'AIS_PROVIDER',
  'AISSTREAM_API_KEY',
  'AISSTREAM_URL',
  'AISSTREAM_BOUNDING_BOXES',
  'AISSTREAM_MESSAGE_TYPES',
  'AISSTREAM_SILENCE_TIMEOUT_MS',
  'OPENWATERS_API_TOKEN',
];

/** Run a test under exactly these settings; every other AIS setting is unset. */
function environment(t, values) {
  const saved = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values))
    if (value !== undefined) process.env[key] = value;
  t.after(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
}

/** A plugin that is closed when the test ends. */
function start(t) {
  const plugin = aisLiveProxy();
  t.after(() => plugin.closeBundle());
  return { plugin, request: install(plugin) };
}

const feature = (mmsi, lon, lat) => ({
  mmsi,
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: {
    mmsi,
    sog: 9.5,
    cog: 45,
    heading: 44,
    timestampExternal: Date.now() - 10_000,
  },
});

/** Stand in for Digitraffic; returns the URLs that were asked for. */
function fakeDigitraffic(t, features) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    if (url === DIGITRAFFIC_LOCATIONS_URL)
      return Response.json({ type: 'FeatureCollection', features });
    if (url === DIGITRAFFIC_VESSELS_URL)
      return Response.json([
        { mmsi: 230777001, name: 'AURORA BALTICA ', shipType: 70 },
      ]);
    throw new Error(`unexpected request to ${url}`);
  });
  return asked;
}

/** A local websocket upstream; records connections, upgrade headers and subscriptions. */
async function upstream(t, onSubscribe) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  const seen = { connections: 0, closed: 0, headers: [], subscriptions: [] };
  server.on('connection', (socket, request) => {
    seen.connections += 1;
    seen.headers.push(request.headers);
    socket.on('close', () => (seen.closed += 1));
    socket.on('message', (raw) => {
      const subscription = JSON.parse(raw);
      seen.subscriptions.push(subscription);
      onSubscribe?.(socket, subscription);
    });
  });
  t.after(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `ws://127.0.0.1:${server.address().port}`, seen };
}

const position = (mmsi, lat, lon) =>
  JSON.stringify({
    MessageType: 'PositionReport',
    MetaData: {
      MMSI: mmsi,
      latitude: lat,
      longitude: lon,
      time_utc: new Date().toISOString(),
    },
    Message: {
      PositionReport: { UserID: mmsi, Sog: 6, Cog: 90, TrueHeading: 91 },
    },
  });

test('the first request already carries Digitraffic vessels', async (t) => {
  environment(t, { AIS_PROVIDER: 'digitraffic' });
  const asked = fakeDigitraffic(t, [feature(230777001, 24.95, 60.15)]);
  const { request } = start(t);

  const response = await request();
  const body = response.json();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-feed-source'], 'Digitraffic');
  assert.equal(body.source, 'Digitraffic');
  assert.equal(body.status, 'live');
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].name, 'AURORA BALTICA');
  assert.equal(
    body.countScope,
    'regional',
    'the client is told this is not a worldwide count',
  );
  assert.ok(asked.includes(DIGITRAFFIC_LOCATIONS_URL));
});

test('Digitraffic is asked again no sooner than its poll interval', async (t) => {
  environment(t, { AIS_PROVIDER: 'digitraffic' });
  const asked = fakeDigitraffic(t, [feature(230777002, 24.9, 60.1)]);
  const { request } = start(t);
  await request();
  const first = asked.length;
  await request();
  await request();
  assert.equal(asked.length, first, 'three requests in a second make one poll');
});

test('ships turned back on after a pause come with current positions', async (t) => {
  environment(t, { AIS_PROVIDER: 'digitraffic' });
  let lon = 24.9;
  t.mock.method(globalThis, 'fetch', async (url) =>
    url === DIGITRAFFIC_LOCATIONS_URL
      ? Response.json({
          type: 'FeatureCollection',
          features: [feature(230777006, lon, 60.1)],
        })
      : Response.json([]),
  );
  const { request } = start(t);
  await request();
  const wall = Date.now() + 600_000;
  const mono = performance.now() + 600_000;
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => mono);
  lon = 25.4;
  assert.equal((await request()).json().rows[0].lon, 25.4);
});

test('a Digitraffic outage reads as an outage and keeps the vessels already held', async (t) => {
  environment(t, { AIS_PROVIDER: 'digitraffic' });
  let down = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (down) return new Response('', { status: 503 });
    return url === DIGITRAFFIC_LOCATIONS_URL
      ? Response.json({
          type: 'FeatureCollection',
          features: [feature(230777003, 24.9, 60.1)],
        })
      : Response.json([]);
  });
  const { request } = start(t);
  assert.equal((await request()).json().status, 'live');
  down = true;
  // Force the next poll due, then fail it.
  t.mock.method(performance, 'now', () => Date.now() + 3_600_000);
  await request();
  await until(async () => (await request()).json().status === 'reconnecting');
  const body = (await request()).json();
  assert.match(body.error, /Digitraffic.*503/);
  assert.ok(body.rows.some((row) => row.mmsi === '230777003'));
});

test('AIS_PROVIDER=aisstream reads AISStream, and asks nobody else', async (t) => {
  const aisstream = await upstream(t);
  environment(t, {
    AIS_PROVIDER: 'aisstream',
    AISSTREAM_API_KEY: 'existing-key',
    AISSTREAM_URL: aisstream.url,
    AISSTREAM_SILENCE_TIMEOUT_MS: '0',
  });
  const asked = fakeDigitraffic(t, []);
  const { request } = start(t);

  const body = (await request()).json();
  assert.equal(body.source, 'AISStream');
  assert.notEqual(body.countScope, 'regional');
  await until(() => aisstream.seen.subscriptions.length === 1);
  assert.equal(aisstream.seen.subscriptions[0].APIKey, 'existing-key');
  assert.deepEqual(
    asked,
    [],
    'Digitraffic is not polled while AISStream is chosen',
  );
});

test('AIS_PROVIDER=digitraffic wins over an AISStream key', async (t) => {
  const aisstream = await upstream(t);
  environment(t, {
    AIS_PROVIDER: 'digitraffic',
    AISSTREAM_API_KEY: 'existing-key',
    AISSTREAM_URL: aisstream.url,
  });
  fakeDigitraffic(t, [feature(230777004, 24.9, 60.1)]);
  const { request } = start(t);
  assert.equal((await request()).json().source, 'Digitraffic');
  assert.equal(aisstream.seen.connections, 0);
});

test('switching away from AISStream hangs up its socket and drops its vessels', async (t) => {
  const aisstream = await upstream(t, (socket) =>
    socket.send(position(235999001, 51, 1)),
  );
  environment(t, {
    AIS_PROVIDER: 'aisstream',
    AISSTREAM_API_KEY: 'existing-key',
    AISSTREAM_URL: aisstream.url,
  });
  fakeDigitraffic(t, []);
  const { request } = start(t);
  const shown = async () =>
    (await request()).json().rows.map((row) => row.mmsi);
  await until(async () => (await shown()).includes('235999001'));

  process.env.AIS_PROVIDER = 'digitraffic';
  const body = (await request()).json();
  assert.equal(body.source, 'Digitraffic');
  assert.deepEqual(body.rows, [], 'none under the Finland and Baltic note');
  await until(() => aisstream.seen.closed === 1);
  assert.equal(aisstream.seen.connections, 1, 'and it does not reconnect');
});

// --- Open Waters -------------------------------------------------------

let openWatersMono = performance.now();
const ROTTERDAM = '?lat=51.95000&lon=4.10000&radius_km=40.0';

/** Stand in for Open Waters; returns the URLs that were asked for. */
function fakeOpenWaters(t, respond) {
  const asked = [];
  clearAisStreamCache();
  // The gap between requests outlives a test's plugin: start past the last.
  const mono = (openWatersMono += 60_000);
  t.mock.method(performance, 'now', () => mono);
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(new URL(url));
    return respond();
  });
  return asked;
}

const openWatersVessels = (...mmsis) =>
  Response.json({
    type: 'FeatureCollection',
    attribution: {},
    features: mmsis.map((mmsi) => ({
      type: 'Feature',
      id: mmsi,
      geometry: { type: 'Point', coordinates: [4.1, 51.95] },
      properties: {
        mmsi,
        kind: 'vessel',
        position_at: new Date(Date.now() - 5_000).toISOString(),
      },
    })),
  });

test('with no setting, a view’s first request already carries its Open Waters vessels', async (t) => {
  environment(t, {});
  const asked = fakeOpenWaters(t, () => openWatersVessels(244000101));
  const { request } = start(t);

  const response = await request(ROTTERDAM);
  const body = response.json();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-feed-source'], 'Open Waters');
  assert.equal(body.status, 'live');
  assert.equal(body.refreshing, false);
  assert.equal(body.countScope, 'view');
  assert.deepEqual(
    body.rows.map((row) => row.mmsi),
    ['244000101'],
  );
  assert.equal(asked.length, 1);
  assert.equal(asked[0].hostname, 'ais.openwaters.io');
});

test('a view too wide to load asks nobody, keeps the vessels held and says to zoom in', async (t) => {
  environment(t, {});
  const asked = fakeOpenWaters(t, () => openWatersVessels(244000102));
  const { request } = start(t);

  const first = (await request()).json();
  assert.equal(first.status, 'zoom-in');
  assert.equal(first.refreshing, false);
  assert.deepEqual(first.rows, []);
  assert.equal(asked.length, 0);

  await request(ROTTERDAM);
  const wide = (await request()).json();
  assert.equal(wide.status, 'zoom-in');
  assert.equal(wide.rows.length, 1);
  assert.equal(asked.length, 1);
});

test('a track request and the background tick ask Open Waters nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  environment(t, {});
  const asked = fakeOpenWaters(t, () => openWatersVessels(244000103));
  const { request } = start(t);
  await request(ROTTERDAM);
  const track = (
    await request('/track?mmsi=244000103&lat=1&lon=1&radius_km=9')
  ).json();
  // One fix is no track yet, and vessel rows are no track at all.
  assert.deepEqual(track.samples, []);
  assert.equal(track.rows, undefined);
  t.mock.timers.tick(600_000);
  assert.equal(asked.length, 1);
});

test('an answer says what was read of the area asked about', async (t) => {
  environment(t, {});
  fakeOpenWaters(t, () => openWatersVessels(244000104));
  const { request } = start(t);
  assert.equal((await request()).json().areaRead, null);
  const near = (await request(ROTTERDAM)).json().areaRead;
  assert.deepEqual(near, { lat: 51.95, lon: 4.1, radiusKm: 40 });
});

test('another area failing does not put its error on one already read', async (t) => {
  environment(t, {});
  let ok = true;
  const asked = fakeOpenWaters(t, () =>
    ok ? openWatersVessels(244000105) : new Response('', { status: 503 }),
  );
  const { request } = start(t);
  await request(ROTTERDAM);
  ok = false;
  const mono = (openWatersMono += 10_000);
  t.mock.method(performance, 'now', () => mono);
  const failed = (await request('?lat=1.2&lon=103.8&radius_km=40')).json();
  assert.equal(failed.status, 'reconnecting');
  assert.equal(failed.areaRead, null);
  const held = (await request(ROTTERDAM)).json();
  assert.equal(held.status, 'live');
  assert.equal(held.error, null);
  assert.equal(asked.length, 2);
});

test('a token that cannot be sent is refused without being repeated', async (t) => {
  environment(t, { OPENWATERS_API_TOKEN: 'top\nsecret' });
  const asked = fakeOpenWaters(t, () => openWatersVessels());
  const { request } = start(t);
  const response = await request(ROTTERDAM);
  assert.equal(response.json().status, 'config-error');
  assert.match(response.json().error, /OPENWATERS_API_TOKEN/);
  assert.ok(!response.body.includes('secret'));
  assert.equal(response.json().areaRead, null, 'nothing was read');
  assert.equal(asked.length, 0);
});

test('a refused Open Waters token says which setting to change, zoomed in or not', async (t) => {
  environment(t, { OPENWATERS_API_TOKEN: 'bad' });
  fakeOpenWaters(t, () => new Response('', { status: 401 }));
  const { request } = start(t);
  for (const view of [ROTTERDAM, '']) {
    const body = (await request(view)).json();
    assert.equal(body.status, 'config-error');
    assert.match(body.error, /OPENWATERS_API_TOKEN/);
  }
});

test('AIS_PROVIDER=aisstream without a server of its own connects nothing and says why', async (t) => {
  environment(t, { AIS_PROVIDER: 'aisstream', AISSTREAM_API_KEY: 'old' });
  const { request } = start(t);
  const body = (await request()).json();
  assert.equal(body.status, 'config-error');
  assert.match(body.error, /AISStream closed/);
});

test('an unknown AIS_PROVIDER connects nothing and says why', async (t) => {
  environment(t, { AIS_PROVIDER: 'marinetraffic' });
  const asked = fakeDigitraffic(t, []);
  const { request } = start(t);
  const body = (await request()).json();
  assert.equal(body.status, 'config-error');
  assert.match(body.error, /AIS_PROVIDER "marinetraffic"/);
  assert.deepEqual(asked, []);
});

test('only a worldwide AISStream feed gives a layer count', async (t) => {
  environment(t, { AIS_PROVIDER: 'digitraffic' });
  fakeDigitraffic(t, [feature(230777005, 24.9, 60.1)]);
  const { plugin, request } = start(t);
  await request();
  assert.equal(
    plugin.api.readLayerCount(),
    null,
    'a regional feed certifies no count',
  );
});
