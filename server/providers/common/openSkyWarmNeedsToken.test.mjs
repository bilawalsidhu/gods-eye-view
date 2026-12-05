import test from 'node:test';
import assert from 'node:assert/strict';
import { openSkyProxy } from '../aircraft/opensky.js';

test('the OpenSky count warm-up does not fetch anonymously when OAuth gives no token', async (t) => {
  const saved = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env))
      if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  process.env.OPENSKY_AUTH_MODE = 'oauth';
  process.env.OPENSKY_CLIENT_ID = 'id';
  process.env.OPENSKY_CLIENT_SECRET = 'revoked';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = String(url);
    calls.push({ u, method: init.method ?? 'GET' });
    if (u.includes('/token'))
      return new Response(JSON.stringify({ error: 'invalid_client' }), {
        status: 401,
      });
    return new Response(JSON.stringify({ time: 1, states: [] }), {
      status: 200,
    });
  });
  const run = openSkyProxy().api.warmLayerCount();
  assert.ok(run instanceof Promise);
  await run;
  const tokens = calls.filter((c) => c.u.includes('/token'));
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].method, 'POST');
  const states = calls.filter((c) => c.u.includes('/states/all'));
  assert.equal(
    states.length,
    0,
    `anonymous snapshot fetched: ${JSON.stringify(states)}`,
  );
});
