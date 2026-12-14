import test from 'node:test';
import assert from 'node:assert/strict';
import { airQualityModelProxy } from './regional/air-quality-model.js';

const UPSTREAM = { current: { time: '2026-12-02T20:00', us_aqi: 61 } };

function routeWith(options) {
  let handler;
  airQualityModelProxy({
    requestLimiter: () => true,
    ...options,
  }).configureServer({
    middlewares: {
      use(_path, fn) {
        handler = fn;
      },
    },
  });
  return handler;
}

async function ask(handler, lat, lon, address = '127.0.0.1') {
  const out = { status: null };
  await handler(
    {
      method: 'GET',
      url: `/?latitude=${lat}&longitude=${lon}`,
      headers: { host: 'localhost:5173' },
      socket: { remoteAddress: address },
    },
    {
      statusCode: 200,
      setHeader() {},
      writeHead(status) {
        out.status = status;
      },
      end() {
        out.status ??= this.statusCode;
      },
    },
  );
  return out.status;
}

/** A client of its own per ask, so only the totals bind. */
const peer = (i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;

const cell = (i) => [
  (-80 + (i % 1600) * 0.1).toFixed(1),
  (-170 + Math.floor(i / 1600) * 0.1).toFixed(1),
];

test('hourly refusals do not spend the daily upstream budget', async () => {
  let clock = Date.UTC(2026, 11, 3, 0, 0, 0);
  let upstream = 0;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  const statuses = { 200: 0, 503: 0 };
  // Hour 1: 5,000 distinct uncached cells. Only 1,500 may reach upstream.
  for (let i = 0; i < 5000; i++) {
    statuses[await ask(handler, ...cell(i), peer(i))]++;
    clock += 500; // 5,000 requests over ~42 minutes
  }
  assert.equal(upstream, 1500);
  assert.equal(statuses[200], 1500);
  assert.equal(statuses[503], 3500);
  // Next hour: the daily budget has 3,500 calls left, so a new cell is asked.
  clock = Date.UTC(2026, 11, 3, 1, 0, 1);
  const status = await ask(handler, ...cell(6000), peer(6000));
  assert.equal(
    upstream,
    1501,
    'a new cell reaches upstream once the hourly window reopens',
  );
  assert.equal(status, 200);
});

test('one client’s 301st upstream call in an hour is refused; its cached cell and another client still answer', async () => {
  let upstream = 0;
  const handler = routeWith({
    now: () => 1_000,
    rateLimiter: () => true,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  for (let i = 0; i < 300; i++)
    assert.equal(await ask(handler, ...cell(i)), 200);
  assert.equal(await ask(handler, ...cell(300)), 503);
  assert.equal(await ask(handler, ...cell(0)), 200);
  assert.equal(await ask(handler, ...cell(300), '10.0.0.2'), 200);
  assert.equal(upstream, 301);
});

test('a request refused by the shared upstream budget does not spend the client hourly allowance', async () => {
  let clock = Date.UTC(2026, 11, 3, 0, 0, 0);
  let upstream = 0;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  // Five other clients fill the shared hourly budget, one call a second.
  for (let i = 0; i < 1500; i++) {
    clock += 1000;
    assert.equal(await ask(handler, ...cell(i), `10.0.0.${10 + (i % 5)}`), 200);
  }
  for (let i = 1500; i < 1800; i++) {
    clock += 1000;
    assert.equal(await ask(handler, ...cell(i)), 503);
  }
  assert.equal(upstream, 1500);
  // An hour after the first 300 shared calls the total has room again, and
  // the refused asks above left this client's own hour untouched.
  clock = Date.UTC(2026, 11, 3, 1, 0, 0) + 301_000;
  for (let i = 1800; i < 2100; i++)
    assert.equal(await ask(handler, ...cell(i)), 200);
  assert.equal(await ask(handler, ...cell(2100)), 503);
  assert.equal(upstream, 1800);
});

test('the daily upstream budget refuses the 5,001st call until its oldest call is a day old', async () => {
  const start = Date.UTC(2026, 11, 3);
  let clock = start;
  let upstream = 0;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  for (let i = 0; i < 5000; i++) {
    clock = start + Math.floor(i / 1500) * 3_600_000 + (i % 1500) * 1000;
    assert.equal(await ask(handler, ...cell(i), peer(i)), 200);
  }
  assert.equal(await ask(handler, ...cell(5000), peer(5000)), 503);
  clock = start + 86_400_000;
  assert.equal(await ask(handler, ...cell(5001), peer(5001)), 200);
  assert.equal(await ask(handler, ...cell(5002), peer(5002)), 503);
  assert.equal(upstream, 5001);
});

test('one client gets 1,500 upstream calls a day; refused asks do not count', async () => {
  const start = Date.UTC(2026, 11, 3);
  let clock = start;
  let upstream = 0;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  for (let i = 0; i < 2000; i++) {
    // 400 asks an hour: the last 100 of each hour are refused by the hourly cap.
    clock = start + Math.floor(i / 400) * 3_600_000 + (i % 400) * 1000;
    await ask(handler, ...cell(i));
  }
  assert.equal(upstream, 1500);
  // Past the fifth hour's window: only the daily share is left to bind.
  clock = start + 5 * 3_600_000 + 400_000;
  assert.equal(await ask(handler, ...cell(2000)), 503, 'the 1,501st call');
  assert.equal(await ask(handler, ...cell(2001), '10.9.9.9'), 200);
  assert.equal(upstream, 1501);
});

test('one client leaves room in the daily upstream budget for another client', async () => {
  const start = Date.UTC(2026, 11, 3);
  let clock = start;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    fetchImpl: async () => Response.json(UPSTREAM),
  });
  for (let i = 0; i < 1500; i++) {
    clock = start + Math.floor(i / 300) * 3_600_000;
    assert.equal(await ask(handler, ...cell(i)), 200);
  }
  clock = start + 5 * 3_600_000;
  assert.equal(await ask(handler, ...cell(1500)), 503);
  assert.equal(await ask(handler, ...cell(1500), '10.0.0.2'), 200);
  assert.equal(
    await ask(handler, ...cell(1500)),
    200,
    'cached cell still works',
  );
  clock = start + 86_400_000;
  assert.equal(await ask(handler, ...cell(1501)), 200);
});
