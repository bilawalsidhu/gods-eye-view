import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectionsSource } from './source.js';

const query = { mode: 'foot', a: { lon: 1, lat: 2 }, b: { lon: 3, lat: 4 } };

test('route acquisition uses only the supplied transport', async () => {
  const controller = new AbortController();
  const payload = { ok: true, geometry: [[1, 2], [3, 4]] };
  const calls = [];
  const source = createDirectionsSource({
    fetchImpl: async (...args) => { calls.push(args); return Response.json(payload); },
  });
  assert.deepEqual(await source.getRoute(query, { signal: controller.signal }), payload);
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  const parsed = new URL(url, 'http://localhost');
  assert.equal(parsed.pathname, '/api/route');
  assert.equal(parsed.searchParams.get('coords'), '1.000000,2.000000;3.000000,4.000000');
  assert.equal(parsed.searchParams.get('profile'), 'foot');
  assert.equal(init.signal, controller.signal);
  assert.equal(init.headers.Accept, 'application/json');
});

test('aborting during route parsing discards the result', async () => {
  const controller = new AbortController();
  const source = createDirectionsSource({ fetchImpl: async () => ({
    ok: true, json: async () => { controller.abort(); return { ok: true }; },
  }) });
  await assert.rejects(source.getRoute(query, { signal: controller.signal }), { name: 'AbortError' });
});

test('route failures are surfaced without fallback requests', async () => {
  for (const status of [429, 503]) {
    let calls = 0;
    const source = createDirectionsSource({ fetchImpl: async () => {
      calls++;
      return Response.json({}, { status });
    } });
    await assert.rejects(source.getRoute(query), status === 429 ? /rate limited/ : /HTTP 503/);
    assert.equal(calls, 1);
  }
});

test('a routing outage stays an outage when its body carries an error', async () => {
  const source = createDirectionsSource({ fetchImpl: async () =>
    Response.json({ ok: false, error: 'routing service unavailable' }, { status: 502 }) });
  await assert.rejects(source.getRoute(query), { status: 502, message: 'Routing unavailable (HTTP 502)' });
});

test('a routing outage page that is not JSON still reads as an outage', async () => {
  const source = createDirectionsSource({ fetchImpl: async () =>
    new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }) });
  await assert.rejects(source.getRoute(query), { status: 502, message: 'Routing unavailable (HTTP 502)' });
});

test('a drive asks the route proxy to avoid what was ticked; other modes never do', async () => {
  const urls = [];
  const source = createDirectionsSource({
    fetchImpl: async (url) => { urls.push(new URL(url, 'http://localhost')); return Response.json({ ok: true }); },
  });
  await source.getRoute({ ...query, mode: 'car', avoid: ['tolls', 'motorways'] });
  await source.getRoute({ ...query, mode: 'car', avoid: [] });
  await source.getRoute({ ...query, mode: 'foot', avoid: ['tolls'] });
  assert.deepEqual(urls.map((url) => url.searchParams.get('avoid')), ['tolls,motorways', null, null]);
});

test('the area within a time is asked for only where the caller says its route proxy answers it', async () => {
  assert.equal('getAreaWithin' in createDirectionsSource(), false);
  const urls = [];
  const payload = { ok: true, ring: [] };
  const source = createDirectionsSource({
    areaWithin: true,
    fetchImpl: async (url) => { urls.push(url); return Response.json(payload); },
  });
  const at = { lat: 30, lon: -97 };
  assert.deepEqual(await source.getAreaWithin({ mode: 'car', at, minutes: 30, avoid: ['tolls'] }), payload);
  await source.getAreaWithin({ mode: 'foot', at, minutes: 15, avoid: ['tolls'] });
  assert.deepEqual(urls, [
    '/api/route?profile=car&coords=-97.000000%2C30.000000&minutes=30&avoid=tolls',
    '/api/route?profile=foot&coords=-97.000000%2C30.000000&minutes=15',
  ]);
  const busy = createDirectionsSource({
    areaWithin: true,
    fetchImpl: async () => Response.json({}, { status: 429 }),
  });
  await assert.rejects(busy.getAreaWithin({ mode: 'foot', at, minutes: 15 }), /rate limited/);
});
