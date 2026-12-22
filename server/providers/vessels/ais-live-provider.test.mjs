// /api/vessels with the provider setting: which feed answers, what it says
// about its own coverage, and what a refused configuration looks like. The
// plugin runs for real; Digitraffic is a faked fetch and the stream providers
// talk to a local websocket, so nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { until } from '../../../src/testSupport/until.mjs';
import { aisLiveProxy } from './ais-live.js';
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
      { url: `/api/vessels${url}`, method: 'GET' },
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
  'OPENWATERS_BOUNDING_BOXES',
  'OPENWATERS_MAX_AREA_SQ_DEG',
  'OPENWATERS_URL',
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

test('with no key and no setting, the first request already carries Digitraffic vessels', async (t) => {
  environment(t, {});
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
  environment(t, {});
  const asked = fakeDigitraffic(t, [feature(230777002, 24.9, 60.1)]);
  const { request } = start(t);
  await request();
  const first = asked.length;
  await request();
  await request();
  assert.equal(asked.length, first, 'three requests in a second make one poll');
});

test('a Digitraffic outage reads as an outage and keeps the vessels already held', async (t) => {
  environment(t, {});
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

const OPEN_WATERS = {
  AIS_PROVIDER: 'openwaters',
  OPENWATERS_API_TOKEN: 'ow-token',
  OPENWATERS_BOUNDING_BOXES: '[[[59,10],[61,12]]]',
  AISSTREAM_SILENCE_TIMEOUT_MS: '0',
};

test('Open Waters subscribes with its token and box, and says who it is', async (t) => {
  const openWaters = await upstream(t, (socket) =>
    socket.send(position(230888001, 60, 11)),
  );
  environment(t, { ...OPEN_WATERS, OPENWATERS_URL: openWaters.url });
  const { request } = start(t);

  await request();
  await until(async () =>
    (await request()).json().rows.some((row) => row.mmsi === '230888001'),
  );
  const body = (await request()).json();
  assert.equal(body.source, 'Open Waters');
  assert.equal(body.countScope, 'configured-region');
  const [subscription] = openWaters.seen.subscriptions;
  assert.equal(subscription.APIKey, 'ow-token');
  assert.deepEqual(subscription.BoundingBoxes, [
    [
      [59, 10],
      [61, 12],
    ],
  ]);
  assert.match(openWaters.seen.headers[0]['user-agent'], /gods-eye-view/);
});

test('a new Open Waters box is subscribed at once, without the old box’s vessels', async (t) => {
  const openWaters = await upstream(t, (socket, { BoundingBoxes }) =>
    socket.send(
      BoundingBoxes[0][0][0] === 59
        ? position(230888002, 60, 11)
        : position(230888003, 56, 11),
    ),
  );
  environment(t, { ...OPEN_WATERS, OPENWATERS_URL: openWaters.url });
  const { request } = start(t);
  const shown = async () =>
    (await request()).json().rows.map((row) => row.mmsi);
  await until(async () => (await shown()).includes('230888002'));

  process.env.OPENWATERS_BOUNDING_BOXES = '[[[55,10],[57,12]]]';
  await until(async () => (await shown()).includes('230888003'));
  assert.deepEqual(await shown(), ['230888003']);
  assert.equal(openWaters.seen.connections, 2);
});

test('an Open Waters box over the cap is refused before any connection', async (t) => {
  const openWaters = await upstream(t);
  environment(t, {
    ...OPEN_WATERS,
    OPENWATERS_URL: openWaters.url,
    OPENWATERS_BOUNDING_BOXES: '[[[40,0],[60,30]]]',
  });
  const { request } = start(t);

  const body = (await request()).json();
  assert.equal(body.status, 'config-error');
  assert.match(body.error, /600 sq degrees.*400 sq degrees/);
  assert.equal(body.source, 'Open Waters');
  await request();
  assert.equal(openWaters.seen.connections, 0, 'it never connected');
});

test('an Open Waters token that is missing is a configuration error, not a missing AISStream key', async (t) => {
  environment(t, { ...OPEN_WATERS, OPENWATERS_API_TOKEN: undefined });
  const { request } = start(t);
  const response = await request();
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, 'config-error');
  assert.match(response.json().error, /OPENWATERS_API_TOKEN/);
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

test('when Open Waters refuses the box, the feed reads config-error and does not reconnect', async (t) => {
  const openWaters = await upstream(t, (socket) =>
    socket.send(
      JSON.stringify({ error: 'Bounding Box Not Allowed For This Key' }),
    ),
  );
  environment(t, { ...OPEN_WATERS, OPENWATERS_URL: openWaters.url });
  const { request } = start(t);

  await request();
  await until(async () => (await request()).json().status === 'config-error');
  const body = (await request()).json();
  assert.equal(body.error, 'Bounding Box Not Allowed For This Key');
  assert.ok(
    body.nextAttemptAt - Date.now() > 3_000_000,
    'the next try is about an hour away',
  );
  for (let i = 0; i < 5; i += 1) await request();
  assert.equal(openWaters.seen.connections, 1);
});

test('only a worldwide AISStream feed gives a layer count', async (t) => {
  environment(t, {});
  fakeDigitraffic(t, [feature(230777005, 24.9, 60.1)]);
  const { plugin, request } = start(t);
  await request();
  assert.equal(
    plugin.api.readLayerCount(),
    null,
    'a regional feed certifies no count',
  );
});
