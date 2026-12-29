import test from 'node:test';
import assert from 'node:assert/strict';
import {
  googlePlacesContextProxy,
  installRouteMiddleware,
} from '../../server/providers/places.js';
import {
  ROUTE_UPSTREAM_QUEUE_MAX,
  _resetRouteUpstreamForTest,
  _routeInflightCountForTest,
  _setRouteUpstreamIntervalForTest,
} from '../../server/providers/places/routes.js';
import {
  ROUTE_STEPS_MAX,
  normalizeOsrmSteps,
} from '../../src/data/routeSteps.js';
import * as placePayloads from '../../src/data/placeProviderPayloads.js';
import { valhallaSteps } from '../../src/data/valhallaRoute.js';
import { valhallaAnswer } from '../../src/testSupport/polyline6.mjs';
import {
  projectNearbyPlaces,
  projectTextSearchPlaces,
} from '../../src/data/placeProviderPayloads.js';

function install(register) {
  const routes = new Map();
  register({
    use(route, handler) {
      routes.set(route, handler);
    },
  });
  return async (route, url, method = 'GET', peer = 'fixture') => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      writeHead(status, headers) {
        this.statusCode = status;
        for (const [key, value] of Object.entries(headers))
          this.setHeader(key, value);
      },
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await routes.get(route)(
      { url, method, socket: { remoteAddress: peer } },
      res,
    );
    return res;
  };
}

const ROUTES = [
  ['/api/google/nearby-places', '?lat=30&lon=-97'],
  ['/api/google/text-search', '?q=museum&lat=30&lon=-97'],
];

test('nearby labels rank landmarks, deduplicate names/addresses and bound the projection', () => {
  const place = (name, types, longitude = 0) => ({
    displayName: { text: name },
    types,
    location: { latitude: 0, longitude },
    formattedAddress: 'Street',
  });
  const result = projectNearbyPlaces(
    {
      places: [
        place('Bathroom', ['public_bathroom']),
        place('Monument', ['monument'], 0.1),
        place('MONUMENT', ['monument']),
        ...Array.from({ length: 25 }, (_, i) =>
          place(`POI ${i}`, ['point_of_interest'], i / 100),
        ),
        { id: 'unnamed' },
      ],
    },
    0,
    0,
  );
  assert.equal(result.length, 20);
  assert.equal(result[0].name, 'Monument');
  assert.equal(result[0].distanceM, 11132);
  assert.equal(
    result.filter((p) => p.name.toLowerCase() === 'monument').length,
    1,
  );
  assert.ok(result.every((p) => !('contextPriority' in p)));
  assert.deepEqual(projectNearbyPlaces({}, 0, 0), []);
});

test('nearby place distances take the short way round 180°', () => {
  const at = (name, longitude) => ({
    id: name,
    displayName: { text: name },
    location: { latitude: -16.8, longitude },
    types: ['point_of_interest'],
  });
  // From Taveuni at 179.98: 2 km east across 180°, 4 km west on this side.
  const result = projectNearbyPlaces(
    { places: [at('West', 179.942), at('East', -179.999)] },
    -16.8,
    179.98,
  );
  const byName = Object.fromEntries(result.map((p) => [p.name, p.distanceM]));
  assert.ok(byName.East > 1500 && byName.East < 2500, String(byName.East));
  assert.ok(byName.West > 3500 && byName.West < 4500, String(byName.West));
});

test('text search preserves bounds, rejects malformed bounds and tolerates absent locations', () => {
  const viewport = {
    low: { latitude: 1, longitude: 2 },
    high: { latitude: 3, longitude: 4 },
  };
  const result = projectTextSearchPlaces(
    {
      places: [
        {
          displayName: { text: 'Museum' },
          viewport,
          types: Array(12).fill('museum'),
        },
        { displayName: { text: 'Park' }, viewport: { low: viewport.low } },
      ],
    },
    0,
    0,
  );
  assert.deepEqual(result[0].viewport, viewport);
  assert.equal(result[0].distanceM, Number.MAX_SAFE_INTEGER);
  assert.equal(result[0].latitude, null);
  assert.equal(result[0].types.length, 8);
  assert.equal(result[1].viewport, null);
});

for (const preview of [false, true]) {
  test(`Google middleware resolves credentials per request and preserves search responses (${preview ? 'preview' : 'dev'})`, async (t) => {
    let key = '';
    const plugin = googlePlacesContextProxy({ resolveApiKey: () => key });
    const request = install((middlewares) =>
      plugin[preview ? 'configurePreviewServer' : 'configureServer']({
        middlewares,
      }),
    );
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push({ url, options });
      assert.equal(options.headers['X-Goog-Api-Key'], key);
      return Response.json({
        places: [
          {
            displayName: { text: 'Museum' },
            location: { latitude: 30, longitude: -97 },
          },
        ],
      });
    });
    const nearby = '/api/google/nearby-places';
    const search = '/api/google/text-search';
    assert.equal(
      (await request(nearby, '?lat=30&lon=-97')).body.configured,
      false,
    );
    assert.equal(calls.length, 0);
    key = 'fixture-server-key';
    const result = await request(nearby, '?lat=30&lon=-97&radiusM=9000');
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.places[0].name, 'Museum');
    assert.equal(
      JSON.parse(calls[0].options.body).locationRestriction.circle.radius,
      5000,
    );
    assert.equal(result.headers['cache-control'], 'private, max-age=300');
    key = 'rotated-fixture-key';
    assert.equal(
      (await request(search, '?q=museum&lat=30&lon=-97&radiusM=1')).statusCode,
      200,
    );
    assert.equal(
      JSON.parse(calls[1].options.body).locationBias.circle.radius,
      50,
    );
    for (const [route, query, method, statusCode] of [
      [search, '?lat=30&lon=-97', 'GET', 400],
      [nearby, '?lat=bad&lon=-97', 'GET', 400],
      [nearby, '', 'POST', 405],
    ]) {
      const refused = await request(route, query, method);
      assert.equal(refused.statusCode, statusCode, `${method} ${route}`);
      assert.equal(
        refused.headers['cache-control'],
        'no-store',
        `${method} ${route}`,
      );
    }
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: { message: 'Denied' } }, { status: 403 }),
    );
    for (const [route, query] of ROUTES) {
      const refused = await request(route, query);
      assert.equal(refused.statusCode, 403, route);
      assert.equal(refused.headers['cache-control'], 'no-store', route);
      assert.deepEqual(refused.body, { places: [], error: 'Denied' }, route);
    }
  });
}

for (const [name, upstream, statusCode, cacheControl] of [
  [
    'unreadable 200',
    () => new Response('<html>not json</html>', { status: 200 }),
    502,
    'no-store',
  ],
  [
    'unreadable 429',
    () => new Response('<html>Too Many Requests</html>', { status: 429 }),
    429,
    'no-store',
  ],
  [
    'transport failure',
    () => {
      throw new TypeError('fetch failed');
    },
    502,
    'no-store',
  ],
  // Google returns {} for a successful search with no places.
  ['empty answer ({})', () => Response.json({}), 200, 'private, max-age=300'],
]) {
  test(`a Places ${name} is a ${statusCode} with Cache-Control ${cacheControl}`, async () => {
    const request = install((middlewares) =>
      googlePlacesContextProxy({
        resolveApiKey: () => 'fixture-server-key',
        fetchImpl: async () => upstream(),
      }).configureServer({ middlewares }),
    );
    for (const [route, query] of ROUTES) {
      const res = await request(route, query);
      assert.equal(res.statusCode, statusCode, route);
      assert.equal(res.headers['cache-control'], cacheControl, route);
      assert.deepEqual(res.body.places, [], route);
      if (statusCode === 200) assert.equal(res.body.error, null, route);
      else assert.ok(res.body.error, route);
    }
  });
}

/** The JSON a Valhalla request URL carries. */
const asked = (url) =>
  JSON.parse(new URL(String(url)).searchParams.get('json'));
const LINE = [
  [-97, 30],
  [-97.01, 30.01],
];

test('Valhalla routing preserves aliases, cache, span guards and upstream failure behavior', async (t) => {
  const request = install(installRouteMiddleware);
  let calls = 0;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    assert.match(
      String(url),
      /^https:\/\/valhalla1\.openstreetmap\.de\/route\?json=/,
    );
    assert.deepEqual(asked(url).locations, [
      { lat: 30, lon: -97 },
      { lat: 30.01, lon: -97.01 },
    ]);
    assert.equal(asked(url).costing, 'auto');
    return Response.json(valhallaAnswer(LINE));
  });
  const route = '/api/route';
  const query = '?profile=driving&coords=-97,30;-97.01,30.01';
  const result = await request(route, query);
  assert.deepEqual(result.body, {
    ok: true,
    profile: 'car',
    distanceM: 124,
    durationS: 80,
    geometry: [
      [-97, 30],
      [-97.01, 30.01],
    ],
  });
  assert.deepEqual(
    (await request(route, query.replace('driving', 'car'))).body,
    result.body,
  );
  assert.equal(calls, 1);
  for (const [url, error] of [
    ['?profile=plane&coords=0,0;1,1', 'invalid profile'],
    ['?coords=0,91;1,1', 'invalid coordinate'],
    ['?coords=0,0;100,0', 'route leg too long'],
    ['?coords=0,0', 'need 2-12 coordinates'],
  ])
    assert.equal((await request(route, url)).body.error, error);
  assert.equal(calls, 1);
  now += 600001;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {
        error_code: 442,
        error: 'No path could be found for input',
        status_code: 400,
      },
      { status: 400 },
    ),
  );
  const noRoute = await request(route, query);
  assert.equal(noRoute.statusCode, 200);
  assert.deepEqual(noRoute.body, { ok: false, error: 'no route found' });
  // Past a travel mode's longest route: the refusal says that.
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {
        error_code: 154,
        error: 'Path distance exceeds the max distance limit',
        status_code: 400,
      },
      { status: 400 },
    ),
  );
  assert.deepEqual((await request(route, query)).body, {
    ok: false,
    error: 'route too long',
  });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ trip: { status: 0, legs: [] } }),
  );
  assert.equal((await request(route, query)).body.error, 'no route found');
});

test('a routing outage is reported as one, not as "no route found"', async (t) => {
  const route = '/api/route';
  const query = '?profile=car&coords=-97,30;-97.01,30.01';
  for (const response of [
    () => new Response('offline', { status: 503 }),
    () => new Response('blocked', { status: 403 }),
    () => new Response('x', { headers: { 'content-type': 'text/html' } }),
    () =>
      new Response('<html>', {
        headers: { 'content-type': 'application/json' },
      }),
    () => Promise.reject(new TypeError('fetch failed')),
    () => Promise.reject(new DOMException('aborted', 'AbortError')),
  ]) {
    _resetRouteUpstreamForTest();
    const request = install(installRouteMiddleware);
    t.mock.method(globalThis, 'fetch', async () => response());
    const result = await request(route, query);
    assert.equal(result.statusCode, 502);
    assert.deepEqual(result.body, {
      ok: false,
      error: 'routing service unavailable',
    });
  }
});

test('callers sharing one failed upstream call all hear the outage, and it is not cached', async (t) => {
  _resetRouteUpstreamForTest();
  _setRouteUpstreamIntervalForTest(0);
  t.after(() => _resetRouteUpstreamForTest());
  const request = install(installRouteMiddleware);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    await gate;
    return new Response('offline', { status: 503 });
  });
  const route = '/api/route';
  const query = '?profile=car&coords=-97,30;-97.01,30.01';
  const all = [
    request(route, `${query}&steps=1`),
    request(route, `${query}&steps=1`),
    request(route, query),
  ];
  await Promise.resolve();
  release();
  for (const result of await Promise.all(all)) {
    assert.equal(result.statusCode, 502);
    assert.equal(result.body.error, 'routing service unavailable');
  }
  assert.equal(calls, 1);
  assert.equal((await request(route, query)).statusCode, 502);
  assert.equal(calls, 2, 'the next request asks the routing service again');
});

test('a budget spent in the outbound queue is reported as busy, not as an outage', async (t) => {
  _resetRouteUpstreamForTest();
  // The second request waits 13 s for its slot, past the 12 s budget.
  _setRouteUpstreamIntervalForTest(13_000);
  t.after(() => _resetRouteUpstreamForTest());
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const request = install(installRouteMiddleware);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json(routeWithSteps(2));
  });
  const first = request(
    '/api/route',
    '?profile=car&coords=-97,30;-97.01,30.01',
  );
  const second = request(
    '/api/route',
    '?profile=foot&coords=-97,30;-97.01,30.01',
  );
  assert.equal((await first).body.ok, true);
  t.mock.timers.tick(13_000);
  const result = await second;
  assert.equal(result.statusCode, 429);
  assert.match(result.body.error, /routing busy/);
  assert.equal(calls, 1, 'the spent request never reaches the routing service');
});

/** One Valhalla route with `count` maneuvers, for the step tests. */
function routeWithSteps(count) {
  return valhallaAnswer(LINE, {
    maneuvers: Array.from({ length: count }, (_, i) => ({
      // 1 = start, 15 = left turn.
      type: i === 0 ? 1 : 15,
      street_names: [`Road ${i}`],
      length: 0.01,
      time: 5,
      begin_shape_index: Math.min(i, 1),
    })),
  });
}

test('steps are opt-in: the upstream is only asked for them when a caller is', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return Response.json(routeWithSteps(3));
  });
  const route = '/api/route';
  const query = '?profile=car&coords=-97,30;-97.01,30.01';

  // The voice route annotation and fly_route do not read maneuvers. What they
  // get back must be exactly what this endpoint returned before steps existed.
  const plain = await request(route, query);
  assert.deepEqual(plain.body, {
    ok: true,
    profile: 'car',
    distanceM: 124,
    durationS: 80,
    geometry: [
      [-97, 30],
      [-97.01, 30.01],
    ],
  });
  assert.equal('steps' in plain.body, false, 'no steps key at all');
  assert.equal(
    asked(urls[0]).directions_type,
    'none',
    'the upstream payload stays small',
  );

  // Directions asks, and gets them.
  _resetRouteUpstreamForTest();
  const withSteps = await request(route, `${query}&steps=1`);
  assert.equal(urls.length, 2);
  assert.equal(asked(urls[1]).directions_type, 'maneuvers');
  assert.equal(withSteps.body.steps.length, 3);
  assert.equal(withSteps.body.steps[0].instruction, 'Head out on Road 0');
  assert.equal(withSteps.body.steps[1].instruction, 'Turn left onto Road 1');

  // A stepful cache entry still serves a stepless caller its own shape.
  const reuse = await request(route, query);
  assert.equal(urls.length, 2, 'served from cache');
  assert.deepEqual(
    reuse.body,
    plain.body,
    'byte-identical to the no-steps shape',
  );
});

test('identical concurrent route requests make one upstream call', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    await gate;
    return Response.json(routeWithSteps(4));
  });
  const route = '/api/route';
  const query = '?profile=car&coords=-97,30;-97.01,30.01&steps=1';

  // Three rapid reroutes of the same A→B, before any of them answers.
  const all = [
    request(route, query),
    request(route, query),
    request(route, query),
  ];
  // ...plus a caller that wants no steps; it rides the same call.
  all.push(request(route, '?profile=car&coords=-97,30;-97.01,30.01'));
  await Promise.resolve();
  assert.equal(
    _routeInflightCountForTest(),
    1,
    'one upstream call is in flight',
  );
  release();
  const results = await Promise.all(all);
  assert.equal(calls, 1, 'the FOSSGIS servers saw one request, not four');
  assert.equal(results[0].body.steps.length, 4);
  assert.deepEqual(results[0].body, results[1].body);
  assert.deepEqual(results[0].body, results[2].body);
  assert.equal(
    'steps' in results[3].body,
    false,
    'the stepless caller still gets no steps',
  );
  assert.equal(
    _routeInflightCountForTest(),
    0,
    'the in-flight entry is released',
  );
});

test('the place payloads entry serves the same route steps the dev proxy does', () => {
  assert.equal(placePayloads.normalizeOsrmSteps, normalizeOsrmSteps);
  assert.equal(placePayloads.valhallaSteps, valhallaSteps);
});

test('Avoid leaves motorways, tolls and ferries out of a drive, and is its own cached route', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return Response.json(valhallaAnswer(LINE));
  });
  const route = '/api/route';
  const query = '?profile=car&coords=-97,30;-97.01,30.01';
  assert.equal((await request(route, query)).body.ok, true);
  assert.equal(
    (await request(route, `${query}&avoid=tolls,motorways`)).body.ok,
    true,
  );
  assert.equal(urls.length, 2, 'not the plain route from the cache');
  assert.deepEqual(asked(urls[1]).costing_options, {
    auto: { use_highways: 0, use_tolls: 0 },
  });
  // The same set in another order is the same route.
  await request(route, `${query}&avoid=motorways,tolls`);
  assert.equal(urls.length, 2);
  // A walk or ride has nothing to avoid; an unknown kind is refused.
  await request(
    route,
    '?profile=foot&coords=-97,30;-97.01,30.01&avoid=ferries',
  );
  assert.equal(asked(urls[2]).costing_options, undefined);
  assert.equal(
    (await request(route, `${query}&avoid=bridges`)).body.error,
    'invalid avoid',
  );
  assert.equal(urls.length, 3);
});

test('the endpoint option points every route at another Valhalla', async (t) => {
  _resetRouteUpstreamForTest();
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return Response.json(valhallaAnswer(LINE));
  });
  const request = install((server) =>
    installRouteMiddleware(server, { endpoint: 'https://valhalla.example/' }),
  );
  await request('/api/route', '?profile=bike&coords=-97,30;-97.01,30.01');
  assert.match(urls[0], /^https:\/\/valhalla\.example\/route\?json=/);
  assert.equal(asked(urls[0]).costing, 'bicycle');
});

test('a pathological maneuver count is bounded before it reaches the browser', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(routeWithSteps(5000)),
  );
  const result = await request(
    '/api/route',
    '?profile=car&coords=-97,30;-97.01,30.01&steps=1',
  );
  assert.equal(result.body.steps.length, ROUTE_STEPS_MAX);
  assert.ok(ROUTE_STEPS_MAX <= 200, 'the cap stays a cap');
});

test('past the outbound queue depth the answer is an honest 429, not a growing queue', async (t) => {
  _resetRouteUpstreamForTest();
  // The real gate is one per second (asserted above); this test is about what
  // happens past the queue depth, so it runs the gate fast.
  _setRouteUpstreamIntervalForTest(5);
  t.after(() => _resetRouteUpstreamForTest());
  const request = install(installRouteMiddleware);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(routeWithSteps(2)),
  );
  const pending = [];
  for (let i = 0; i < ROUTE_UPSTREAM_QUEUE_MAX + 3; i += 1) {
    pending.push(
      request(
        '/api/route',
        `?profile=car&coords=-97,${30 + i / 100};-97.01,30.01`,
      ),
    );
  }
  const results = await Promise.all(pending);
  const refused = results.filter((result) => result.statusCode === 429);
  assert.ok(refused.length >= 1, 'the excess is refused rather than queued');
  assert.match(refused[0].body.error, /routing busy/);
  assert.ok(
    Number(refused[0].headers['retry-after']) >= 1,
    `Retry-After is ${refused[0].headers['retry-after']}`,
  );
  // Everything that was admitted still got a real answer.
  assert.ok(results.some((result) => result.body.ok === true));
});

test('an upstream rate limit is reported as one, not as "no route found"', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('slow down', {
        status: 429,
        headers: { 'retry-after': '30', 'content-type': 'text/plain' },
      }),
  );
  const result = await request(
    '/api/route',
    '?profile=car&coords=-97,30;-97.01,30.01',
  );
  assert.equal(result.statusCode, 429);
  assert.match(result.body.error, /routing service is rate limited/);
  assert.equal(
    result.headers['retry-after'],
    '30',
    "the service's own wait is passed on",
  );
});

test('the upstream host is pinned: a redirect is refused, not followed', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen.push(options?.redirect);
    return Response.json(routeWithSteps(2));
  });
  await request('/api/route', '?profile=car&coords=-97,30;-97.01,30.01');
  assert.deepEqual(seen, ['error'], 'a redirect would escape the pinned host');
});

test('the routing proxy declines a non-GET before rate limiting or upstream', async (t) => {
  // A fetch that throws proves the refusal comes before any upstream call.
  const request = install(installRouteMiddleware);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('upstream must not be reached');
  });
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const response = await request(
      '/api/route',
      '?profile=car&coords=-97,30;-97.01,30.01',
      method,
    );
    assert.equal(response.statusCode, 405, method);
    // RFC 9110 section 15.5.6: a 405 names the methods it accepts.
    assert.equal(response.headers.allow, 'GET', method);
    assert.deepEqual(response.body, { error: 'Method Not Allowed' });
  }
});

test('both paid Google routes refuse cross-site requests before calling Google', async (t) => {
  const plugin = googlePlacesContextProxy({ resolveApiKey: () => 'key' });
  const routes = new Map();
  plugin.configureServer({
    middlewares: { use: (route, handler) => routes.set(route, handler) },
  });
  let upstream = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    upstream += 1;
    return Response.json({ places: [] });
  });
  const call = async (route, url, headers) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      writeHead(status) {
        this.statusCode = status;
      },
      end() {},
    };
    await routes.get(route)(
      {
        url,
        method: 'GET',
        headers: { host: 'localhost:4173', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
      },
      res,
    );
    return res.statusCode;
  };
  const crossSite = {
    origin: 'https://attacker.example',
    'sec-fetch-site': 'cross-site',
  };
  for (const [route, url] of [
    ['/api/google/nearby-places', '?lat=30&lon=-97'],
    ['/api/google/text-search', '?q=museum&lat=30&lon=-97'],
  ]) {
    assert.equal(await call(route, url, crossSite), 403, route);
    assert.equal(
      await call(route, url, { 'sec-fetch-site': 'cross-site' }),
      403,
      route,
    );
  }
  assert.equal(upstream, 0, 'a refused request never reaches Google');
  // The app's own page still gets answers.
  assert.equal(
    await call('/api/google/text-search', '?q=museum&lat=30&lon=-97', {
      origin: 'http://localhost:4173',
      'sec-fetch-site': 'same-origin',
    }),
    200,
  );
  assert.equal(upstream, 1);
});

/** An isochrone answer: a square `degrees` out from (-97, 30). */
const within = (degrees) => ({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { contour: 15 },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-97 - degrees, 30 - degrees],
            [-97 + degrees, 30 - degrees],
            [-97 + degrees, 30 + degrees],
            [-97 - degrees, 30 + degrees],
            [-97 - degrees, 30 - degrees],
          ],
        ],
      },
    },
  ],
});

test('/api/route with minutes answers with the area within them, from its cache the second time', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return Response.json(within(0.02));
  });
  const query = '?profile=walking&coords=-97,30&minutes=15';
  const { statusCode, body } = await request('/api/route', query);
  assert.equal(statusCode, 200);
  assert.deepEqual(body, {
    ok: true,
    profile: 'foot',
    minutes: 15,
    ring: within(0.02).features[0].geometry.coordinates[0],
  });
  assert.match(
    urls[0],
    /^https:\/\/valhalla1\.openstreetmap\.de\/isochrone\?json=/,
  );
  assert.deepEqual(asked(urls[0]), {
    locations: [{ lat: 30, lon: -97 }],
    costing: 'pedestrian',
    contours: [{ time: 15 }],
    polygons: true,
  });
  assert.deepEqual((await request('/api/route', query)).body, body);
  assert.equal(urls.length, 1);
});

test('/api/route refuses a time or place it cannot answer, without asking for it', async (t) => {
  _resetRouteUpstreamForTest();
  const request = install(installRouteMiddleware);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json(within(0.0009));
  });
  for (const [query, error] of [
    ['?coords=-97,30&minutes=0', 'invalid minutes'],
    ['?coords=-97,30&minutes=', 'invalid minutes'],
    ['?coords=-97,30&minutes=7.5', 'invalid minutes'],
    ['?coords=-97,30&minutes=61', 'time too long'],
    ['?coords=-97,30;-97.1,30&minutes=15', 'need 1 coordinate'],
    ['?coords=-97,91&minutes=15', 'invalid coordinate'],
  ])
    assert.deepEqual((await request('/api/route', query)).body, {
      ok: false,
      error,
    });
  assert.equal(calls, 0);
  // Open sea: the router answers, with only the box round the point.
  assert.deepEqual(
    (await request('/api/route', '?coords=-97,30&minutes=20')).body,
    { ok: false, error: 'no road near that place' },
  );
  assert.equal(calls, 1);
});

test('an area waits its turn behind a route at the routing service', async (t) => {
  _resetRouteUpstreamForTest();
  _setRouteUpstreamIntervalForTest(60);
  t.after(() => _setRouteUpstreamIntervalForTest(0));
  const request = install(installRouteMiddleware);
  const times = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    times.push(performance.now());
    return Response.json(
      String(url).includes('/isochrone?') ? within(0.02) : valhallaAnswer(LINE),
    );
  });
  const answers = await Promise.all([
    request('/api/route', '?profile=car&coords=-97,30;-97.02,30.02'),
    request('/api/route', '?profile=car&coords=-97,30&minutes=10'),
  ]);
  assert.deepEqual(
    answers.map(({ body }) => body.ok),
    [true, true],
  );
  assert.ok(times[1] - times[0] >= 50, String(times[1] - times[0]));
});
