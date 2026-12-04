import { clientNetworkKey } from './common/rate-limit.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { airQualityModelProxy } from './regional/air-quality-model.js';

const UPSTREAM = {
  current: {
    time: '2026-12-02T20:00',
    us_aqi: 61,
    pm2_5: 17.6,
    pm10: 27.7,
    ozone: 1,
    nitrogen_dioxide: 49.5,
  },
};

/** The route's handler, from a proxy built with `options`. */
function routeWith(options) {
  let handler;
  airQualityModelProxy(options).configureServer({
    middlewares: {
      use(path, fn) {
        assert.equal(path, '/api/air-quality/model');
        handler = fn;
      },
    },
  });
  return handler;
}

/** One request through the handler: its status, headers and JSON body. */
async function ask(
  handler,
  query,
  {
    method = 'GET',
    headers = {},
    url = `/?${query}`,
    remoteAddress = '127.0.0.1',
  } = {},
) {
  const out = { status: null, headers: {}, body: null };
  await handler(
    {
      method,
      url,
      headers: { host: 'localhost:5173', ...headers },
      socket: { remoteAddress },
    },
    {
      statusCode: 200,
      setHeader(name, value) {
        out.headers[name.toLowerCase()] = value;
      },
      writeHead(status, headers = {}) {
        out.status = status;
        for (const [name, value] of Object.entries(headers))
          out.headers[name.toLowerCase()] = value;
      },
      end(text) {
        out.status ??= this.statusCode;
        out.body = text ? JSON.parse(text) : null;
      },
    },
  );
  return out;
}

test('the model route answers the reading for the 0.1° cell and caches it', async () => {
  const urls = [];
  const handler = routeWith({
    fetchImpl: async (url, init) => {
      urls.push(new URL(url));
      assert.equal(init.redirect, 'error');
      return Response.json(UPSTREAM);
    },
  });
  const first = await ask(handler, 'latitude=48.8534&longitude=2.3488');
  assert.equal(first.status, 200);
  assert.equal(first.headers['x-air-quality-model'], undefined);
  assert.equal(first.body.status, 'ready');
  assert.deepEqual(first.body.coordinates, { latitude: 48.9, longitude: 2.3 });
  assert.deepEqual(first.body.reading, {
    usAqi: 61,
    pm25: 17.6,
    pm10: 27.7,
    o3: 1,
    no2: 49.5,
    validAt: '2026-12-02T20:00:00.000Z',
  });
  assert.equal(urls.length, 1);
  assert.equal(urls[0].origin, 'https://air-quality-api.open-meteo.com');
  assert.equal(urls[0].searchParams.get('latitude'), '48.9');
  assert.equal(urls[0].searchParams.get('longitude'), '2.3');
  assert.equal(
    urls[0].searchParams.get('current'),
    'us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide',
  );
  assert.equal(urls[0].searchParams.get('domains'), 'cams_global');
  // Another point in the same cell is the cached answer.
  const again = await ask(handler, 'latitude=48.86&longitude=2.31');
  assert.equal(again.headers['x-air-quality-model'], undefined);
  assert.equal(again.body.status, 'ready');
  assert.equal(again.body.retrievedAt, undefined);
  assert.deepEqual(again.body, first.body);
  assert.equal(urls.length, 1);
  // Another cell asks again.
  await ask(handler, 'latitude=40.7&longitude=-74');
  assert.equal(urls.length, 2);
});

test('the model route shares one upstream ask between concurrent requests', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let asks = 0;
  const handler = routeWith({
    fetchImpl: async () => {
      asks++;
      await gate;
      return Response.json(UPSTREAM);
    },
  });
  const pair = [
    ask(handler, 'latitude=10&longitude=10'),
    ask(handler, 'latitude=10.01&longitude=10.01'),
  ];
  release();
  const answers = await Promise.all(pair);
  assert.equal(asks, 1);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200],
  );
  assert.deepEqual(answers[0], answers[1]);
});

test('the model route refuses bad coordinates with 400 before asking upstream', async () => {
  let asks = 0;
  const handler = routeWith({
    fetchImpl: async () => {
      asks++;
      return Response.json(UPSTREAM);
    },
  });
  for (const query of [
    '',
    'latitude=10',
    'latitude=&longitude=10',
    'latitude=91&longitude=0',
    'latitude=0&longitude=181',
    'latitude=abc&longitude=1',
  ]) {
    const answer = await ask(handler, query);
    assert.equal(answer.status, 400, query);
    assert.match(answer.body.error, /latitude and longitude/);
  }
  assert.equal(asks, 0);
});

test('the model route answers 502 when upstream fails or answers no values', async () => {
  let reply = () => new Response('busy', { status: 503 });
  const handler = routeWith({ fetchImpl: async () => reply() });
  const failed = await ask(handler, 'latitude=1&longitude=1');
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, 'Air-quality model unavailable');
  assert.equal(failed.headers['cache-control'], 'no-store');
  reply = () => Promise.reject(new TypeError('network'));
  assert.equal((await ask(handler, 'latitude=2&longitude=2')).status, 502);
  reply = () => Response.json({ current: { time: '2026-12-02T20:00' } });
  assert.equal((await ask(handler, 'latitude=3&longitude=3')).status, 502);
  // A failure is not cached: the next ask goes upstream again.
  reply = () => Response.json(UPSTREAM);
  assert.equal((await ask(handler, 'latitude=1&longitude=1')).status, 200);
});

test('the model route gives up on an upstream that does not answer by its deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = false;
  const handler = routeWith({
    timeoutMs: 30,
    fetchImpl: (_url, { signal }) => {
      asked = true;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    },
  });
  let settled = false;
  const pending = ask(handler, 'latitude=5&longitude=5').then((answer) => {
    settled = true;
    return answer;
  });
  for (let i = 0; i < 20 && !asked; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(asked, 'upstream was asked');
  t.mock.timers.tick(29);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'no answer before the deadline');
  t.mock.timers.tick(1);
  const answer = await pending;
  assert.equal(answer.status, 502);
});

test('the model route rate-limits a client with 429 and Retry-After', async () => {
  let asks = 0;
  let allowed = 2;
  const handler = routeWith({
    rateLimiter: (_key, { charge = true } = {}) =>
      charge ? allowed-- > 0 : allowed > 0,
    fetchImpl: async () => {
      asks++;
      return Response.json(UPSTREAM);
    },
  });
  assert.equal((await ask(handler, 'latitude=7&longitude=7')).status, 200);
  assert.equal((await ask(handler, 'latitude=8&longitude=8')).status, 200);
  const limited = await ask(handler, 'latitude=9&longitude=9');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '10');
  assert.equal(asks, 2);
});

test('the default rate limit holds one client to its per-minute share', async () => {
  const handler = routeWith({ fetchImpl: async () => Response.json(UPSTREAM) });
  const statuses = [];
  for (let i = 0; i < 31; i++)
    statuses.push((await ask(handler, `latitude=${i}&longitude=7`)).status);
  assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
  assert.equal(statuses[30], 429);
  // A cached cell costs nothing, so it still answers.
  assert.equal((await ask(handler, 'latitude=0&longitude=7')).status, 200);
});

test('the model route refuses a cross-site browser request', async () => {
  let asks = 0;
  const handler = routeWith({
    fetchImpl: async () => {
      asks++;
      return Response.json(UPSTREAM);
    },
  });
  const answer = await ask(handler, 'latitude=1&longitude=1', {
    headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(answer.status, 403);
  assert.equal(asks, 0);
});

test('the model route rejects child paths before counting or fetching', async () => {
  let calls = 0;
  const handler = routeWith({
    rateLimiter: () => (++calls, true),
    fetchImpl: async () => (++calls, Response.json(UPSTREAM)),
  });
  const paths = ['/extra', '/extra/nested', '/bad%escape', '//%5B', '//['];
  for (const path of paths) {
    const reply = await ask(handler, '', {
      url: path + '?latitude=1&longitude=2',
    });
    assert.equal(reply.status, 404, path);
  }
  assert.equal(calls, 0);
});

test('the model route groups peers by client network', async () => {
  const keys = [];
  const handler = routeWith({
    rateLimiter: (key, { charge = true } = {}) => (
      charge && keys.push(key),
      true
    ),
    fetchImpl: async () => Response.json(UPSTREAM),
  });
  const peers = [
    '2001:db8:1:2::a',
    '2001:db8:1:2::b',
    '2001:db8:1:3::a',
    '::ffff:192.0.2.1',
    '192.0.2.1',
  ];
  // Each peer asks its own cell: a cached one answers before the limiter.
  for (const [index, remoteAddress] of peers.entries())
    await ask(handler, `latitude=${index}&longitude=2`, { remoteAddress });
  assert.deepEqual(
    keys,
    peers.map((remoteAddress) =>
      clientNetworkKey({ socket: { remoteAddress } }),
    ),
  );
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
  assert.equal(keys[3], keys[4]);
});

test('an upstream 429 holds every uncached cell and keeps cached ones', async () => {
  let now = 1000;
  let asks = 0;
  let cancelled = false;
  const body = new ReadableStream({
    cancel() {
      cancelled = true;
    },
  });
  const handler = routeWith({
    now: () => now,
    fetchImpl: async () =>
      ++asks === 2
        ? new Response(body, { status: 429, headers: { 'retry-after': '120' } })
        : Response.json(UPSTREAM),
  });
  const cell = (lat) => ask(handler, `latitude=${lat}&longitude=0`);
  assert.equal((await cell(1)).status, 200);
  const refused = await cell(2);
  assert.equal(refused.status, 503);
  assert.equal(cancelled, true, 'the unused upstream body is cancelled');
  assert.equal(refused.headers['retry-after'], '120');
  assert.equal((await cell(3)).status, 503);
  assert.equal((await cell(1)).status, 200);
  assert.equal(asks, 2);
  now += 121_000;
  assert.equal((await cell(3)).status, 200);
  assert.equal(asks, 3);
});

test('the upstream budget refuses new cells and keeps cached ones', async () => {
  let allowed = 1;
  let asks = 0;
  const handler = routeWith({
    upstreamLimiter: () => allowed-- > 0,
    fetchImpl: async () => {
      asks++;
      return Response.json(UPSTREAM);
    },
  });
  assert.equal((await ask(handler, 'latitude=1&longitude=0')).status, 200);
  const refused = await ask(handler, 'latitude=2&longitude=0');
  assert.equal(refused.status, 503);
  assert.equal(refused.headers['retry-after'], '60');
  assert.equal((await ask(handler, 'latitude=1&longitude=0')).status, 200);
  assert.equal(asks, 1);
});

test('the model route respects an upstream HTTP-date retry deadline', async () => {
  const start = Date.UTC(2026, 11, 3);
  let now = start;
  let calls = 0;
  const handler = routeWith({
    now: () => now,
    fetchImpl: async () =>
      ++calls === 1
        ? new Response(null, {
            status: 429,
            headers: { 'retry-after': new Date(start + 600_000).toUTCString() },
          })
        : Response.json(UPSTREAM),
  });
  const query = 'latitude=2&longitude=0';
  assert.equal((await ask(handler, query)).headers['retry-after'], '600');
  now += 599_000;
  assert.equal((await ask(handler, query)).status, 503);
  assert.equal(calls, 1);
  now += 1000;
  assert.equal((await ask(handler, query)).status, 200);
});

test('an upstream 503 applies only valid, bounded Retry-After values and cancels the body', async () => {
  const now = Date.UTC(2026, 11, 3);
  for (const [header, expected] of [
    ['99999', '900'],
    [new Date(now + 120_000).toUTCString(), '120'],
    ['1.5', undefined],
    ['2026-12-03T00:02:00Z', undefined],
  ]) {
    let cancelled = false;
    const handler = routeWith({
      now: () => now,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 503, headers: { 'retry-after': header } },
        ),
    });
    const answer = await ask(handler, 'latitude=2&longitude=0');
    assert.equal(answer.status, expected === undefined ? 502 : 503, header);
    assert.equal(answer.headers['retry-after'], expected, header);
    assert.equal(cancelled, true, header);
  }
});
