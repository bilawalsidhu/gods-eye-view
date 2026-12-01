import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ENRICH_RETRY_COOLDOWN_MS } from '../flights/policy.js';
import { createLocalAdsbEnrichment } from './enrichment.js';
import { adsbdbProxy } from '../../../server/providers/aircraft/enrichment.js';
import { createFlightSource } from '../../sources/live/standalone.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await tick();
};
// The lookup crosses the proxy, the cache file on disk, a body read and the
// queue: wait for its outcome for up to five seconds of wall time, not for a
// fixed number of ticks, so a slow disk or runner cannot leave a call behind
// for the next case's fetch.
const settleUntil = async (done) => {
  const deadline = Date.now() + 5000;
  while (!done() && Date.now() < deadline) await tick();
  await settle();
};

for (const failure of ['503', '429', 'timeout']) {
  test(`after an adsbdb ${failure} behind the standard proxy, the lookup is asked again once adsbdb recovers`, async (t) => {
    const cwd = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-adsbdb-'));
    process.chdir(dir);
    const realFetch = globalThis.fetch;
    let upstreamCalls = 0;
    let healthy = false;
    globalThis.fetch = async (url) => {
      assert.match(String(url), /^https:\/\/api\.adsbdb\.com\/v0\/aircraft\//);
      upstreamCalls += 1;
      if (healthy)
        return new Response(
          JSON.stringify({
            response: {
              aircraft: {
                icao_type: 'B407',
                manufacturer: 'Bell',
                type: '407',
                registration: 'N1',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      if (failure === 'timeout')
        throw new DOMException('timed out', 'TimeoutError');
      return new Response('', { status: Number(failure) });
    };
    t.after(() => {
      globalThis.fetch = realFetch;
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    let handler = null;
    let proxyAnswers = 0;
    adsbdbProxy().configureServer({
      middlewares: { use: (_path, fn) => (handler = fn) },
    });
    const proxyFetch = async (input) => {
      const url = String(input);
      assert.ok(url.startsWith('/api/adsbdb/'));
      const req = { url: url.slice('/api/adsbdb'.length) };
      return new Promise((resolve) => {
        let status = 200;
        const res = {
          writeHead(s) {
            status = s;
          },
          end(body) {
            proxyAnswers += 1;
            resolve(
              new Response(body, {
                status,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          },
        };
        handler(req, res);
      });
    };
    const clock = { now: 100_000 };
    const enrichment = createLocalAdsbEnrichment({
      now: () => clock.now,
      source: createFlightSource({ fetchImpl: proxyFetch }),
    });
    t.after(() => enrichment.destroy());

    enrichment.request({ icao: 'abc9f1' });
    await settleUntil(() => proxyAnswers >= 1);
    assert.equal(upstreamCalls, 1);

    healthy = true;
    clock.now += ENRICH_RETRY_COOLDOWN_MS + 1;
    enrichment.request({ icao: 'abc9f1' });
    await settleUntil(() => enrichment.get('abc9f1')?.typeCode);
    assert.equal(
      upstreamCalls,
      2,
      'the queue should ask again after the cool-down',
    );
    assert.equal(enrichment.get('abc9f1')?.typeCode, 'B407');
  });
}
