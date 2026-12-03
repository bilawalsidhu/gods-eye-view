import test from 'node:test';
import assert from 'node:assert/strict';
import { airQualityModelProxy } from './regional/air-quality-model.js';

const UPSTREAM = { current: { time: '2026-12-02T20:00', us_aqi: 61 } };
function routeWith(options) {
  let handler;
  airQualityModelProxy(options).configureServer({
    middlewares: {
      use(_p, fn) {
        handler = fn;
      },
    },
  });
  return handler;
}
async function ask(handler, lat, lon) {
  const out = { status: null };
  await handler(
    {
      method: 'GET',
      url: `/?latitude=${lat}&longitude=${lon}`,
      headers: { host: 'localhost:5173' },
      socket: { remoteAddress: '127.0.0.1' },
    },
    {
      statusCode: 200,
      setHeader() {},
      writeHead(s) {
        out.status = s;
      },
      end() {
        out.status ??= this.statusCode;
      },
    },
  );
  return out.status;
}
const cell = (i) => [
  (-80 + (i % 1600) * 0.1).toFixed(1),
  (-170 + Math.floor(i / 1600) * 0.1).toFixed(1),
];

test('a request refused by the shared upstream budget does not spend the client hourly allowance', async () => {
  let clock = Date.UTC(2026, 11, 3, 0, 0, 0);
  let upstream = 0;
  let sharedOpen = true;
  const handler = routeWith({
    now: () => clock,
    rateLimiter: () => true,
    upstreamLimiter: () => sharedOpen,
    fetchImpl: async () => {
      upstream++;
      return Response.json(UPSTREAM);
    },
  });
  for (let i = 0; i < 299; i++) {
    assert.equal(await ask(handler, ...cell(i)), 200);
    clock += 1000;
  }
  assert.equal(upstream, 299);
  sharedOpen = false;
  assert.equal(await ask(handler, ...cell(500)), 503);
  sharedOpen = true;
  const retry = await ask(handler, ...cell(500));
  assert.equal(retry, 200, 'the client still has one hourly slot left');
  assert.equal(upstream, 300);
});
