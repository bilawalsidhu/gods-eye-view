// OPENSKY TRACK BACKFILL — the credit budget the per-icao cache does not guard.
//
// `/api/flights/track` spends 4 OpenSky credits per call from the `/tracks/*`
// bucket. OpenSky keeps three independent daily buckets (`/states/*`,
// `/tracks/*`, `/flights/*`), so this route neither spends nor is blocked by
// the `/states/all` budget `/api/flights` governs. Its 60s per-icao cache
// bounds MEMORY, not spend: `icao24` is six hex digits, so a caller that varies
// it walks past the cache into a live, credit-consuming call every time.
//
// These cases drive the real exported route handlers. No network: `fetch` is
// stubbed per test and restored afterwards, so a case that reaches upstream
// fails loudly rather than making a request.
//
// NOTE: the `/states/all` cooldown is module-scoped state in `opensky.js` and,
// once set, stays set for the life of the process (bounded 30s…30min). The case
// that arms it therefore runs LAST. The tracks cooldown lives in each
// `trackBackfillProxies()` instance, so every test gets a clear one.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackBackfillProxies } from '../server/providers/aircraft/tracks.js';
import { openSkyProxy } from '../server/providers/aircraft/opensky.js';

/** Collect a plugin's routes into a path → handler map. */
function install(plugin) {
  const routes = new Map();
  const server = {
    middlewares: {
      use(path, handler) {
        routes.set(path, handler);
      },
    },
  };
  plugin.configureServer(server);
  return routes;
}

function request(handler, { url = '/', remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const headers = new Map();
    const req = { method: 'GET', url, headers: {}, socket: { remoteAddress } };
    const res = {
      statusCode: 200,
      setHeader(name, value) {
        headers.set(String(name).toLowerCase(), String(value));
      },
      writeHead(status, hdrs = {}) {
        this.statusCode = status;
        for (const [name, value] of Object.entries(hdrs))
          headers.set(String(name).toLowerCase(), String(value));
      },
      end(body = '') {
        let parsed = null;
        try {
          parsed = body ? JSON.parse(String(body)) : null;
        } catch {
          parsed = String(body);
        }
        resolve({
          statusCode: this.statusCode,
          headers: Object.fromEntries(headers),
          body: parsed,
        });
      },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

/**
 * Pin the OpenSky client credentials for one test, restoring them afterwards,
 * so a machine with real credentials set never mints a token or sends one.
 */
function environment(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const original = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

const NO_CREDENTIALS = {
  OPENSKY_CLIENT_ID: undefined,
  OPENSKY_CLIENT_SECRET: undefined,
  OPENSKY_CREDENTIALS_FILE: undefined,
};

/** Replace global fetch for one test, restoring it afterwards. */
function stubFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => {
    globalThis.fetch = original;
  });
}

/**
 * A fetch stub whose calls wait until the test answers them, so several
 * requests can be made to share one call before it settles. Once `auto` is
 * set, later calls are answered with it straight away.
 */
function heldFetch(t) {
  const held = {
    calls: [],
    /** @type {null | (() => Response)} */
    auto: null,
  };
  stubFetch(t, (url, options = {}) => {
    if (held.auto) {
      held.calls.push({ url: String(url), options });
      return Promise.resolve(held.auto());
    }
    return new Promise((resolve, reject) => {
      held.calls.push({ url: String(url), options, resolve, reject });
    });
  });
  return held;
}

/**
 * Wait for a request, failing instead of hanging if it is still waiting on an
 * upstream call after pending work has run.
 */
function within(promise) {
  return Promise.race([
    promise,
    settle().then(() => {
      throw new Error('the request is still waiting on an upstream call');
    }),
  ]);
}

/** Let pending requests run up to their upstream call. */
async function settle() {
  for (let turn = 0; turn < 20; turn += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

/** An OpenSky /tracks/all answer, shaped like the real one. */
const trackOk = () =>
  new Response(JSON.stringify({ path: [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

test('a caller cycling icao24 cannot walk past the per-icao cache unthrottled', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  const allowed = [];
  for (let i = 0; i < 30; i += 1) {
    // A DIFFERENT icao24 every time: each one is a fresh cache key, which is
    // exactly the path the 60s cache cannot see.
    const icao24 = (0x400000 + i).toString(16).padStart(6, '0');
    allowed.push(await request(track, { url: `/?icao24=${icao24}` }));
  }
  assert.equal(
    allowed.filter((r) => r.statusCode === 429).length,
    0,
    'the first 30 distinct lookups in a minute are ordinary use',
  );

  const refused = await request(track, { url: '/?icao24=4affff' });
  assert.equal(refused.statusCode, 429, 'the 31st distinct lookup is refused');
  assert.deepEqual(refused.body, { error: 'Rate limit exceeded' });
  assert.equal(
    refused.headers['retry-after'],
    '60',
    'a refusal names the limiter window, not a shorter guess',
  );
  assert.equal(refused.headers['cache-control'], 'no-store');
  assert.equal(
    upstreamCalls,
    30,
    'the refused request never reached OpenSky — the point is the credits',
  );
});

test('each client gets its own quota rather than sharing one bucket', async (t) => {
  environment(t, NO_CREDENTIALS);
  stubFetch(t, async () => trackOk());
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  for (let i = 0; i < 30; i += 1)
    await request(track, {
      url: `/?icao24=${(0x500000 + i).toString(16)}`,
      remoteAddress: '198.51.100.7',
    });
  const exhausted = await request(track, {
    url: '/?icao24=5affff',
    remoteAddress: '198.51.100.7',
  });
  assert.equal(exhausted.statusCode, 429);

  const neighbour = await request(track, {
    url: '/?icao24=5abbbb',
    remoteAddress: '198.51.100.8',
  });
  assert.notEqual(
    neighbour.statusCode,
    429,
    'one noisy host must not take the layer away from everyone else',
  );
});

test('the retired military route is not metered, so the OpenSky limiter never reaches it', async (t) => {
  environment(t, NO_CREDENTIALS);
  let militaryUpstreamCalls = 0;
  stubFetch(t, async (url) => {
    if (String(url).includes('/tracks/all')) return trackOk();
    militaryUpstreamCalls += 1;
    return new Response('{"trace":[]}', { status: 200 });
  });
  const routes = install(trackBackfillProxies());
  const track = routes.get('/api/flights/track');
  const trace = routes.get('/api/military/track');

  for (let i = 0; i < 30; i += 1)
    await request(track, { url: `/?icao24=${(0x610000 + i).toString(16)}` });
  assert.equal(
    (await request(track, { url: '/?icao24=61ffff' })).statusCode,
    429,
  );
  // It answers a fixed refusal without any upstream call, so a limiter would
  // only turn that refusal into a different one.
  for (let i = 0; i < 31; i += 1) {
    const military = await request(trace, {
      url: `/?hex=${(0x620000 + i).toString(16)}`,
    });
    assert.equal(military.statusCode, 503);
  }
  assert.equal(militaryUpstreamCalls, 0, 'the refusal makes no upstream call');
});

test('a 429 from /tracks stands every other icao24 down until it clears', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return new Response('{}', {
      status: 429,
      headers: { 'x-rate-limit-retry-after-seconds': '120' },
    });
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  const first = await request(track, { url: '/?icao24=71a001' });
  assert.equal(first.statusCode, 429);
  assert.equal(upstreamCalls, 1);

  // A DIFFERENT key: the per-icao cache cannot see it, only the cooldown can.
  const second = await request(track, { url: '/?icao24=71a002' });
  assert.equal(second.statusCode, 429, 'refused locally');
  assert.equal(
    upstreamCalls,
    1,
    'the /tracks bucket is empty, so no further credits are asked for',
  );
  const retryAfter = Number(second.headers['retry-after']);
  assert.ok(
    retryAfter > 60 && retryAfter <= 120,
    `the refusal carries OpenSky's remaining cooldown (got ${retryAfter})`,
  );
});

test('a cached track is still served while /tracks is cooling', async (t) => {
  environment(t, NO_CREDENTIALS);
  let cooling = false;
  stubFetch(t, async () =>
    cooling
      ? new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '120' },
        })
      : trackOk(),
  );
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  assert.equal(
    (await request(track, { url: '/?icao24=72b001' })).statusCode,
    200,
  );
  cooling = true;
  assert.equal(
    (await request(track, { url: '/?icao24=72b002' })).statusCode,
    429,
  );
  const replay = await request(track, { url: '/?icao24=72b001' });
  assert.equal(
    replay.statusCode,
    200,
    'replaying a fetched body costs nothing',
  );
});

test('addresses inside one IPv6 /64 share one budget', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  // Three addresses one host can rotate through inside its /64.
  const rotating = [
    '2001:db8:1:2::1',
    '2001:db8:1:2:aaaa:bbbb:cccc:dddd',
    '2001:0db8:0001:0002:ffff::7',
  ];
  for (let i = 0; i < 30; i += 1)
    await request(track, {
      url: `/?icao24=${(0x710000 + i).toString(16)}`,
      remoteAddress: rotating[i % rotating.length],
    });
  for (const remoteAddress of rotating) {
    const refused = await request(track, {
      url: '/?icao24=71ffff',
      remoteAddress,
    });
    assert.equal(
      refused.statusCode,
      429,
      `${remoteAddress} draws on the /64's spent budget`,
    );
  }
  assert.equal(upstreamCalls, 30);

  const otherNetwork = await request(track, {
    url: '/?icao24=71fffe',
    remoteAddress: '2001:db8:1:3::1',
  });
  assert.equal(otherNetwork.statusCode, 200, 'the next /64 has its own');
});

test('during a cooldown a cached track is replayed for 15 minutes from its fetch, then refused', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let cooling = false;
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return cooling
      ? new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '1800' },
        })
      : trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  assert.equal(
    (await request(track, { url: '/?icao24=76f001' })).statusCode,
    200,
  );
  t.mock.timers.tick(61_000); // past the 60 s cache window
  cooling = true;
  assert.equal(
    (await request(track, { url: '/?icao24=76f002' })).statusCode,
    429,
    'this lookup arms the 30-minute cooldown',
  );

  const replay = await request(track, { url: '/?icao24=76f001' });
  assert.equal(replay.statusCode, 200, 'a 61 s old track stands in');
  assert.deepEqual(replay.body, { path: [] });

  t.mock.timers.tick(15 * 60_000 - 61_000); // exactly 15 min since the fetch
  assert.equal(
    (await request(track, { url: '/?icao24=76f001' })).statusCode,
    200,
    'a track 15 minutes old is still replayed',
  );

  t.mock.timers.tick(1_000);
  const tooOld = await request(track, { url: '/?icao24=76f001' });
  assert.equal(
    tooOld.statusCode,
    429,
    'a track past 15 minutes is refused like any other lookup',
  );
  assert.ok(Number(tooOld.headers['retry-after']) > 60);
  assert.equal(upstreamCalls, 2, 'neither replay nor refusal reached OpenSky');
});

test('a shorter 429 arriving later does not shorten the cooldown', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  /** @type {Map<string, (response: Response) => void>} */
  const pending = new Map();
  stubFetch(
    t,
    (url) =>
      new Promise((resolve) => {
        pending.set(new URL(String(url)).searchParams.get('icao24'), resolve);
      }),
  );
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  // Two lookups in flight at once, for different aircraft.
  const long = request(track, { url: '/?icao24=77a001' });
  const short = request(track, { url: '/?icao24=77a002' });
  while (pending.size < 2) await new Promise((r) => setImmediate(r));

  pending.get('77a001')(
    new Response('{}', {
      status: 429,
      headers: { 'x-rate-limit-retry-after-seconds': '600' },
    }),
  );
  assert.equal((await long).headers['retry-after'], '600');
  // No header: on its own this would be the 2-minute fallback.
  pending.get('77a002')(new Response('{}', { status: 429 }));
  assert.equal(
    (await short).headers['retry-after'],
    '600',
    'the later, shorter 429 keeps the 10-minute deadline',
  );

  t.mock.timers.tick(121_000);
  const stillCooling = await request(track, { url: '/?icao24=77a003' });
  assert.equal(stillCooling.statusCode, 429);
  assert.equal(stillCooling.headers['retry-after'], '479');
  assert.equal(pending.size, 2, 'no third call reached OpenSky');
});

test('concurrent misses for one icao24 make one upstream call, charged once', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  /** @type {Array<(response: Response) => void>} */
  const waiting = [];
  stubFetch(t, (url) => {
    upstreamCalls += 1;
    if (String(url).includes('icao24=78b000'))
      return new Promise((resolve) => waiting.push(resolve));
    return Promise.resolve(trackOk());
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  const together = Array.from({ length: 5 }, () =>
    request(track, { url: '/?icao24=78b000' }),
  );
  for (let turn = 0; turn < 20; turn += 1)
    await new Promise((r) => setImmediate(r));
  // Answer every call that was made, so a regression fails rather than hangs.
  for (const resolve of waiting) resolve(trackOk());
  for (const response of await Promise.all(together)) {
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { path: [] });
  }
  assert.equal(upstreamCalls, 1, 'five requests, one call to OpenSky');

  // The four that joined spent nothing, so 29 live lookups remain.
  for (let i = 1; i < 30; i += 1) {
    const live = await request(track, {
      url: `/?icao24=${(0x78b000 + i).toString(16)}`,
    });
    assert.equal(live.statusCode, 200, `live lookup ${i + 1} of 30`);
  }
  assert.equal(
    (await request(track, { url: '/?icao24=78bfff' })).statusCode,
    429,
  );
});

test('all clients together are held to 90 upstream calls a minute', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  let n = 0;
  for (const remoteAddress of ['198.51.100.1', '198.51.100.2', '198.51.100.3'])
    for (let i = 0; i < 30; i += 1) {
      const live = await request(track, {
        url: `/?icao24=${(0x790000 + n++).toString(16)}`,
        remoteAddress,
      });
      assert.equal(live.statusCode, 200);
    }
  const fourth = await request(track, {
    url: '/?icao24=79ffff',
    remoteAddress: '198.51.100.4',
  });
  assert.equal(
    fourth.statusCode,
    429,
    'a fresh client is refused once the shared 90 are spent',
  );
  assert.equal(fourth.headers['retry-after'], '60');
  assert.equal(upstreamCalls, 90);
});

test('lookups reach OpenSky again once the cooldown has passed', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let cooling = true;
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return cooling
      ? new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '120' },
        })
      : trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  assert.equal(
    (await request(track, { url: '/?icao24=7aa001' })).statusCode,
    429,
  );
  cooling = false;
  t.mock.timers.tick(119_000);
  const lastSecond = await request(track, { url: '/?icao24=7aa002' });
  assert.equal(lastSecond.statusCode, 429);
  assert.equal(lastSecond.headers['retry-after'], '1');
  assert.equal(upstreamCalls, 1);

  t.mock.timers.tick(1_000);
  const reopened = await request(track, { url: '/?icao24=7aa002' });
  assert.equal(reopened.statusCode, 200, 'the bucket is open again');
  assert.equal(upstreamCalls, 2);
});

test('a token is requested only for a live call, never for a cached answer, a refusal or a cooldown', async (t) => {
  environment(t, {
    OPENSKY_CLIENT_ID: 'fixture-client',
    OPENSKY_CLIENT_SECRET: 'fixture-secret',
    OPENSKY_CREDENTIALS_FILE: undefined,
  });
  t.mock.method(console, 'log', () => {});
  let tokenPosts = 0;
  let trackCalls = 0;
  let cooling = false;
  stubFetch(t, async (url, options = {}) => {
    if (String(url).includes('/openid-connect/token')) {
      tokenPosts += 1;
      // A token that is already inside its refresh margin, so every live
      // call that asks for one shows up here as a POST.
      return new Response(
        JSON.stringify({ access_token: 'fixture-token', expires_in: 1 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    trackCalls += 1;
    assert.equal(options.headers?.Authorization, 'Bearer fixture-token');
    return cooling
      ? new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '120' },
        })
      : trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');
  const client = '198.51.100.20';

  assert.equal(
    (await request(track, { url: '/?icao24=7bb000', remoteAddress: client }))
      .statusCode,
    200,
  );
  assert.equal(tokenPosts, 1, 'the live call asked for a token');

  await request(track, { url: '/?icao24=7bb000', remoteAddress: client });
  assert.equal(tokenPosts, 1, 'the cached answer did not');

  for (let i = 1; i < 30; i += 1)
    await request(track, {
      url: `/?icao24=${(0x7bb000 + i).toString(16)}`,
      remoteAddress: client,
    });
  assert.equal(tokenPosts, 30);
  const refused = await request(track, {
    url: '/?icao24=7bbfff',
    remoteAddress: client,
  });
  assert.equal(refused.statusCode, 429);
  assert.equal(tokenPosts, 30, 'the limiter refusal did not');

  cooling = true;
  await request(track, {
    url: '/?icao24=7bbffe',
    remoteAddress: '198.51.100.21',
  });
  assert.equal(tokenPosts, 31, 'the call that met the 429 did');
  const cooled = await request(track, {
    url: '/?icao24=7bbffd',
    remoteAddress: '198.51.100.22',
  });
  assert.equal(cooled.statusCode, 429);
  assert.equal(tokenPosts, 31, 'the cooldown refusal did not');
  assert.equal(trackCalls, 31);
});

test('a failed upstream call answers 502 with no-store', async (t) => {
  environment(t, NO_CREDENTIALS);
  stubFetch(t, async () => {
    throw new TypeError('fetch failed');
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');
  const failed = await request(track, { url: '/?icao24=7cc001' });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.headers['cache-control'], 'no-store');
});

const SHARED_FAILURES = {
  'the fetch rejects': (call) => call.reject(new TypeError('fetch failed')),
  'reading the body fails': (call) =>
    call.resolve(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error('connection reset'));
          },
        }),
        { status: 200 },
      ),
    ),
  'the call times out': (call) => {
    assert.ok(call.options.signal instanceof AbortSignal);
    call.reject(new DOMException('The operation timed out.', 'TimeoutError'));
  },
};

for (const [failure, fail] of Object.entries(SHARED_FAILURES)) {
  test(`every request sharing a call gets 502 when ${failure}, and the next one fetches anew`, async (t) => {
    environment(t, NO_CREDENTIALS);
    const held = heldFetch(t);
    const track = install(trackBackfillProxies()).get('/api/flights/track');

    const waiters = Array.from({ length: 3 }, () =>
      request(track, { url: '/?icao24=7dd001' }),
    );
    await settle();
    assert.equal(held.calls.length, 1, 'three requests, one call');
    fail(held.calls[0]);
    for (const response of await Promise.all(waiters)) {
      assert.equal(response.statusCode, 502);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.body, { error: 'OpenSky track fetch failed' });
    }

    const retry = request(track, { url: '/?icao24=7dd001' });
    await settle();
    assert.equal(held.calls.length, 2, 'the failure was not kept');
    held.calls[1].resolve(trackOk());
    assert.equal((await retry).statusCode, 200);
  });
}

test('every request sharing a call that meets a 429 is refused with the cooldown left, and nothing is cached', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const held = heldFetch(t);
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  const waiters = Array.from({ length: 3 }, () =>
    request(track, { url: '/?icao24=7ee001' }),
  );
  await settle();
  assert.equal(held.calls.length, 1);
  held.calls[0].resolve(
    new Response('{}', {
      status: 429,
      headers: { 'x-rate-limit-retry-after-seconds': '30' },
    }),
  );
  for (const response of await Promise.all(waiters)) {
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers['retry-after'], '30');
    assert.equal(response.headers['cache-control'], 'no-store');
  }

  // 30 s on, the cooldown is over but a cached 429 would still be inside
  // its 60 s window, so this lookup would be answered from it.
  t.mock.timers.tick(30_000);
  const after = request(track, { url: '/?icao24=7ee001' });
  await settle();
  assert.equal(held.calls.length, 2, 'no 429 was cached for the key');
  held.calls[1].resolve(trackOk());
  assert.equal((await after).statusCode, 200);
});

test('a request arriving after the cooldown is armed, before the shared call settles, is refused uncharged', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const held = heldFetch(t);
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  let firstSettled = false;
  const first = request(track, { url: '/?icao24=7ff001' }).finally(() => {
    firstSettled = true;
  });
  await settle();
  // The 429 arms the cooldown, then the call stays open while its body is
  // released, until the test lets it go.
  let release = () => {};
  const released = new Promise((resolve) => {
    release = resolve;
  });
  held.calls[0].resolve(
    new Response(
      new ReadableStream({
        cancel() {
          return released;
        },
      }),
      {
        status: 429,
        headers: { 'x-rate-limit-retry-after-seconds': '30' },
      },
    ),
  );
  await settle();

  const lateClient = '198.51.100.30';
  const lateRequest = request(track, {
    url: '/?icao24=7ff001',
    remoteAddress: lateClient,
  });
  const late = await Promise.race([lateRequest, settle().then(() => null)]);
  // A request that joined the open call would still be waiting on it.
  const answeredWhileOpen = late !== null && !firstSettled;
  release();
  assert.ok(answeredWhileOpen, 'answered while the shared call is open');
  assert.equal(late.statusCode, 429, 'refused, not joined to the open call');
  assert.equal(late.headers['retry-after'], '30');
  assert.equal(held.calls.length, 1, 'and no call of its own');
  assert.equal((await first).statusCode, 429);

  // Still inside the late client's minute: had it been charged, only 29 of
  // these would be let through.
  t.mock.timers.tick(30_000);
  held.auto = trackOk;
  for (let i = 1; i <= 30; i += 1) {
    const live = await request(track, {
      url: `/?icao24=${(0x7ff100 + i).toString(16)}`,
      remoteAddress: lateClient,
    });
    assert.equal(live.statusCode, 200, `lookup ${i} of 30 is allowed`);
  }
});

test('after a shared call succeeds the next request is served from the cache', async (t) => {
  environment(t, NO_CREDENTIALS);
  const held = heldFetch(t);
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  const waiters = Array.from({ length: 3 }, () =>
    request(track, { url: '/?icao24=7aa0ff' }),
  );
  await settle();
  // Answer every call made, so a regression that makes more than one fails
  // the count below rather than leaving a request waiting.
  for (const call of held.calls) call.resolve(trackOk());
  for (const response of await within(Promise.all(waiters)))
    assert.equal(response.statusCode, 200);
  assert.equal(held.calls.length, 1, 'three requests, one call');

  held.auto = trackOk;
  const again = await within(request(track, { url: '/?icao24=7aa0ff' }));
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.body, { path: [] });
  assert.equal(held.calls.length, 1, 'no new call');
});

test('a fresh cached 404 is still served during a cooldown', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let upstreamCalls = 0;
  let cooling = false;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return cooling
      ? new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '120' },
        })
      : new Response('{}', { status: 404 });
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  assert.equal(
    (await request(track, { url: '/?icao24=7ab001' })).statusCode,
    404,
  );
  cooling = true;
  t.mock.timers.tick(30_000);
  assert.equal(
    (await request(track, { url: '/?icao24=7ab002' })).statusCode,
    429,
    'this lookup arms the cooldown',
  );

  const cached = await request(track, { url: '/?icao24=7ab001' });
  assert.equal(
    cached.statusCode,
    404,
    'a 404 inside its 60 s window is current, so it is served',
  );
  assert.deepEqual(cached.body, { error: 'Track source HTTP 404' });
  assert.equal(cached.headers['cache-control'], 'no-store');
  assert.equal(upstreamCalls, 2, 'served from the cache, not OpenSky');
});

test('a malformed icao24 is still rejected before any upstream call', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');
  const bad = await request(track, { url: '/?icao24=nothex' });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.headers['cache-control'], 'no-store');
  assert.equal(upstreamCalls, 0);
});

test('only upstream calls are charged: cached answers and malformed requests are free', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return trackOk();
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  // Re-selecting one aircraft, and a burst of malformed requests: more than a
  // window's worth of each, none of which costs OpenSky anything.
  for (let i = 0; i < 40; i += 1) {
    const repeat = await request(track, { url: '/?icao24=73c000' });
    assert.equal(repeat.statusCode, 200);
    const malformed = await request(track, { url: '/?icao24=nothex' });
    assert.equal(malformed.statusCode, 400);
  }
  assert.equal(upstreamCalls, 1, 'one live call, 39 answers from the cache');

  // The window still holds 29 more live calls for this client.
  for (let i = 1; i < 30; i += 1) {
    const icao24 = (0x73c000 + i).toString(16);
    const live = await request(track, { url: `/?icao24=${icao24}` });
    assert.equal(live.statusCode, 200, `live lookup ${i + 1} of 30 is allowed`);
  }
  const refused = await request(track, { url: '/?icao24=73cfff' });
  assert.equal(refused.statusCode, 429, 'the 31st live lookup is refused');
  assert.equal(upstreamCalls, 30);
});

test('the request that trips the cooldown, and repeats of it, carry the time left', async (t) => {
  environment(t, NO_CREDENTIALS);
  let upstreamCalls = 0;
  stubFetch(t, async () => {
    upstreamCalls += 1;
    return new Response('{}', {
      status: 429,
      headers: { 'x-rate-limit-retry-after-seconds': '120' },
    });
  });
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  for (const attempt of ['first', 'repeat']) {
    const refused = await request(track, { url: '/?icao24=74d001' });
    assert.equal(refused.statusCode, 429);
    const retryAfter = Number(refused.headers['retry-after']);
    assert.ok(
      retryAfter > 60 && retryAfter <= 120,
      `the ${attempt} refusal names OpenSky's cooldown (got ${retryAfter})`,
    );
    assert.equal(refused.headers['cache-control'], 'no-store');
  }
  assert.equal(upstreamCalls, 1, 'the repeat was answered by the cooldown');
});

test('an error cached before the cooldown is not replayed as stale', async (t) => {
  environment(t, NO_CREDENTIALS);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let mode = 'missing';
  stubFetch(t, async () =>
    mode === 'missing'
      ? new Response('{}', { status: 404 })
      : new Response('{}', {
          status: 429,
          headers: { 'x-rate-limit-retry-after-seconds': '600' },
        }),
  );
  const track = install(trackBackfillProxies()).get('/api/flights/track');

  assert.equal(
    (await request(track, { url: '/?icao24=75e001' })).statusCode,
    404,
  );
  t.mock.timers.tick(61_000); // the 404 has left its 60 s window
  mode = 'cooling';
  assert.equal(
    (await request(track, { url: '/?icao24=75e002' })).statusCode,
    429,
  );
  const later = await request(track, { url: '/?icao24=75e001' });
  assert.equal(
    later.statusCode,
    429,
    'the old 404 is not served as if it were current',
  );
  assert.ok(Number(later.headers['retry-after']) > 60);
});

// --- LAST: arming the /states/all cooldown is one-way for this process.
test('a /states/all 429 does not block track backfill: separate OpenSky buckets', async (t) => {
  environment(t, NO_CREDENTIALS);
  let trackUpstreamCalls = 0;
  stubFetch(t, async (url) => {
    if (String(url).includes('states/all')) {
      return new Response('{}', {
        status: 429,
        headers: { 'x-rate-limit-retry-after-seconds': '120' },
      });
    }
    trackUpstreamCalls += 1;
    return trackOk();
  });

  const states = install(openSkyProxy()).get('/api/flights');
  await request(states, { url: '/' });

  const track = install(trackBackfillProxies()).get('/api/flights/track');
  const backfill = await request(track, { url: '/?icao24=7a1b2c' });
  assert.equal(
    backfill.statusCode,
    200,
    'the /tracks bucket still has credits, so the trail is fetched',
  );
  assert.equal(trackUpstreamCalls, 1);
});
