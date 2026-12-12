// ADSBDB ENRICHMENT — the keyspace the cache used to remember forever.
//
// `/api/adsbdb` answers `route/<callsign>` and `type/<hex>`. Both keys come
// from the caller: a callsign is 2-8 of [A-Z0-9], a hex is six of [0-9a-f].
// Every distinct key that reached upstream was cached — 404s included — and
// nothing ever removed one, so a caller walking the keyspace grew both the
// in-memory maps and `.gev-cache/adsbdb.json` without bound, at one live
// request to the free community API per new key.
//
// These cases drive the real exported route handler. No network: `fetch` is
// stubbed per test and restored afterwards, so a case that reaches upstream
// fails loudly rather than making a request.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { adsbdbProxy } from '../server/providers/aircraft/enrichment.js';

/** Collect a plugin's routes into a path → handler map. */
function install(plugin) {
  const routes = new Map();
  plugin.configureServer({
    middlewares: {
      use(routePath, handler) {
        routes.set(routePath, handler);
      },
    },
  });
  return routes;
}

function request(handler, { url = '/', remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const headers = new Map();
    const req = { method: 'GET', url, headers: {}, socket: { remoteAddress } };
    const res = {
      statusCode: 200,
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
 * Replace global fetch for the duration of one test, counting the calls the
 * cache failed to absorb. Every hex answers with the same aircraft, so a
 * second live call for a key we already asked about is a cache miss, nothing
 * else.
 */
function stubUpstream(t) {
  const asked = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return new Response(
      JSON.stringify({
        response: {
          aircraft: {
            icao_type: 'B738',
            manufacturer: 'Boeing',
            type: '737-800',
            registration: 'N-FIXTURE',
          },
        },
      }),
      { status: 200 },
    );
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return asked;
}

/** A fresh cache path in its own temp dir, removed when the test ends. */
async function tempCachePath(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gev-adsbdb-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'adsbdb.json');
}

const hex = (i) => i.toString(16).padStart(6, '0');

test('an enrichment lookup still answers, and is cached', async (t) => {
  const asked = stubUpstream(t);
  const routes = install(
    adsbdbProxy({ cachePath: await tempCachePath(t), cacheMaxEntries: 10 }),
  );
  const handler = routes.get('/api/adsbdb');

  const first = await request(handler, { url: '/type/abc123' });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.found, true);
  assert.equal(first.body.typeCode, 'B738');
  assert.equal(asked.length, 1);

  const second = await request(handler, { url: '/type/abc123' });
  assert.equal(second.body.typeCode, 'B738');
  assert.equal(asked.length, 1, 'a warm key costs no upstream request');
});

test('the cache stops growing, and an evicted key is simply re-fetched', async (t) => {
  const asked = stubUpstream(t);
  // A ceiling of 3 exercises the same path 20,000 does, in four keys.
  const routes = install(
    adsbdbProxy({ cachePath: await tempCachePath(t), cacheMaxEntries: 3 }),
  );
  const handler = routes.get('/api/adsbdb');

  for (let i = 1; i <= 4; i += 1)
    await request(handler, { url: `/type/${hex(i)}` });
  assert.equal(asked.length, 4, 'four distinct keys, four upstream requests');

  // The newest is still warm...
  await request(handler, { url: `/type/${hex(4)}` });
  assert.equal(asked.length, 4);

  // ...and the oldest was evicted, so it costs exactly one re-fetch, and
  // still answers correctly.
  const again = await request(handler, { url: `/type/${hex(1)}` });
  assert.equal(asked.length, 5);
  assert.match(asked[4], new RegExp(`/aircraft/${hex(1)}$`));
  assert.equal(again.body.typeCode, 'B738');
});

test('route and aircraft keys are held to the ceiling independently', async (t) => {
  const asked = stubUpstream(t);
  const routes = install(
    adsbdbProxy({ cachePath: await tempCachePath(t), cacheMaxEntries: 2 }),
  );
  const handler = routes.get('/api/adsbdb');

  await request(handler, { url: '/type/aaaaaa' });
  await request(handler, { url: '/type/bbbbbb' });
  // Two callsigns must not push the two hexes out — they are separate stores.
  await request(handler, { url: '/route/BAW1' });
  await request(handler, { url: '/route/DLH2' });
  assert.equal(asked.length, 4);

  await request(handler, { url: '/type/aaaaaa' });
  assert.equal(asked.length, 4, 'the aircraft store kept its own two keys');
});

test('a caller enumerating the keyspace is refused, and refusal costs nothing', async (t) => {
  const asked = stubUpstream(t);
  const routes = install(adsbdbProxy({ cachePath: await tempCachePath(t) }));
  const handler = routes.get('/api/adsbdb');

  let refused = null;
  let served = 0;
  // Each client queue drips one lookup per ENRICH_DISPATCH_GAP_MS (200 ms),
  // and one tab runs two (Flights and Local ADS-B): 600/min must fit.
  for (let i = 0; i < 1000 && !refused; i += 1) {
    const res = await request(handler, { url: `/type/${hex(i)}` });
    if (res.statusCode === 429) refused = res;
    else served += 1;
  }

  assert.ok(refused, 'an unbounded sweep is eventually refused');
  assert.equal(refused.body.error, 'Rate limit exceeded');
  assert.equal(
    refused.headers['retry-after'],
    '60',
    'Retry-After is the limiter window, not a shorter guess',
  );
  assert.ok(
    served >= 600,
    `both client queues together (600/min) must fit; served ${served}`,
  );
  assert.equal(
    asked.length,
    served,
    'a refused request never reaches api.adsbdb.com',
  );
});

test('a different client keeps its own budget', async (t) => {
  stubUpstream(t);
  const routes = install(adsbdbProxy({ cachePath: await tempCachePath(t) }));
  const handler = routes.get('/api/adsbdb');

  let noisy = 0;
  for (let i = 0; i < 1000; i += 1) {
    const res = await request(handler, {
      url: `/type/${hex(i)}`,
      remoteAddress: '10.0.0.1',
    });
    if (res.statusCode === 200) noisy += 1;
  }
  assert.ok(noisy > 0 && noisy < 1000, 'the noisy client was throttled');

  const quiet = await request(handler, {
    url: '/type/ffffff',
    remoteAddress: '10.0.0.2',
  });
  assert.equal(quiet.statusCode, 200, 'a quiet client is not collateral');
});

test('GEV_RATELIMIT_ADSBDB_PER_MIN sets the cap, and 0 turns it off', async (t) => {
  stubUpstream(t);
  const original = process.env.GEV_RATELIMIT_ADSBDB_PER_MIN;
  t.after(() => {
    if (original === undefined) delete process.env.GEV_RATELIMIT_ADSBDB_PER_MIN;
    else process.env.GEV_RATELIMIT_ADSBDB_PER_MIN = original;
  });

  process.env.GEV_RATELIMIT_ADSBDB_PER_MIN = '5';
  const tight = install(adsbdbProxy({ cachePath: await tempCachePath(t) })).get(
    '/api/adsbdb',
  );
  const statuses = [];
  for (let i = 0; i < 6; i += 1)
    statuses.push(
      (await request(tight, { url: `/type/${hex(i)}` })).statusCode,
    );
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);

  process.env.GEV_RATELIMIT_ADSBDB_PER_MIN = '0';
  const open = install(adsbdbProxy({ cachePath: await tempCachePath(t) })).get(
    '/api/adsbdb',
  );
  for (let i = 0; i < 1500; i += 1) {
    const res = await request(open, { url: `/type/${hex(i)}` });
    assert.equal(res.statusCode, 200, `request ${i} with the limiter off`);
  }
});

/** Set GEV_RATELIMIT_ADSBDB_PER_MIN for one test, restoring it afterwards. */
function withCap(t, value) {
  const original = process.env.GEV_RATELIMIT_ADSBDB_PER_MIN;
  t.after(() => {
    if (original === undefined) delete process.env.GEV_RATELIMIT_ADSBDB_PER_MIN;
    else process.env.GEV_RATELIMIT_ADSBDB_PER_MIN = original;
  });
  process.env.GEV_RATELIMIT_ADSBDB_PER_MIN = String(value);
}

test('IPv6 addresses in one /64 share one budget', async (t) => {
  stubUpstream(t);
  withCap(t, 5);
  const handler = install(
    adsbdbProxy({ cachePath: await tempCachePath(t) }),
  ).get('/api/adsbdb');

  // Six requests, each from a different address inside 2001:db8:1:2::/64.
  const statuses = [];
  for (let i = 1; i <= 6; i += 1)
    statuses.push(
      (
        await request(handler, {
          url: `/type/${hex(i)}`,
          remoteAddress: `2001:db8:1:2::${i.toString(16)}`,
        })
      ).statusCode,
    );
  assert.deepEqual(
    statuses,
    [200, 200, 200, 200, 200, 429],
    'rotating the address inside the /64 mints no fresh budget',
  );

  const neighbour = await request(handler, {
    url: '/type/ffffff',
    remoteAddress: '2001:db8:1:3::1',
  });
  assert.equal(neighbour.statusCode, 200, 'another /64 keeps its own budget');
});

test('all clients together get three times one client cap', async (t) => {
  const asked = stubUpstream(t);
  withCap(t, 5);
  const handler = install(
    adsbdbProxy({ cachePath: await tempCachePath(t) }),
  ).get('/api/adsbdb');

  // Five clients each ask for their whole budget of five: 25 requests, but
  // only 3 × 5 = 15 may pass between them.
  let served = 0;
  let i = 0;
  for (let client = 1; client <= 5; client += 1)
    for (let n = 0; n < 5; n += 1) {
      const res = await request(handler, {
        url: `/type/${hex((i += 1))}`,
        remoteAddress: `10.0.0.${client}`,
      });
      if (res.statusCode === 200) served += 1;
    }
  assert.equal(served, 15, 'the overall cap is 3x the per-client cap');
  assert.equal(asked.length, 15, 'refused requests never reach upstream');

  const fresh = await request(handler, {
    url: '/type/ffffff',
    remoteAddress: '10.0.0.99',
  });
  assert.equal(fresh.statusCode, 429, 'a new client waits for the window too');
});

/**
 * Run the proxy's 15-second save once (setInterval must be mocked) and wait
 * for the file it writes to parse.
 */
async function saveToDisk(t, cachePath) {
  t.mock.timers.tick(15_000);
  for (let i = 0; i < 2000; i += 1) {
    try {
      return JSON.parse(await readFile(cachePath, 'utf8'));
    } catch {
      await new Promise((done) => setImmediate(done));
    }
  }
  throw new Error('the cache was never saved');
}

const cached = (at) => ({
  at,
  data: { typeCode: 'B738', typeName: 'Boeing 737-800', registration: null },
});

test('save and reload keeps eviction order, numeric-looking hex keys included', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const asked = stubUpstream(t);
  const cachePath = await tempCachePath(t);

  const before = install(adsbdbProxy({ cachePath, cacheMaxEntries: 2 })).get(
    '/api/adsbdb',
  );
  await request(before, { url: '/type/abcdef' }); // older
  await request(before, { url: '/type/123456' }); // newer, but integer-like
  assert.equal(asked.length, 2);
  const saved = await saveToDisk(t, cachePath);
  assert.ok(Array.isArray(saved.aircraft), 'saved as ordered pairs');
  assert.deepEqual(
    saved.aircraft.map(([key]) => key),
    ['abcdef', '123456'],
    'oldest write first',
  );

  const after = install(adsbdbProxy({ cachePath, cacheMaxEntries: 2 })).get(
    '/api/adsbdb',
  );
  await request(after, { url: '/type/fedcba' }); // pushes out the oldest
  assert.equal(asked.length, 3);
  await request(after, { url: '/type/123456' });
  assert.equal(asked.length, 3, 'the newer key survived the reload');
  await request(after, { url: '/type/abcdef' });
  assert.equal(asked.length, 4, 'the older key was the one evicted');
});

test('an object-format cache file is ordered by write time on load', async (t) => {
  const asked = stubUpstream(t);
  const cachePath = await tempCachePath(t);
  const now = Date.now();
  // JSON.stringify puts the integer-like key first, ahead of the older one.
  await writeFile(
    cachePath,
    JSON.stringify({
      routes: {},
      aircraft: { abcdef: cached(now - 2000), 123456: cached(now - 1000) },
    }),
  );

  const handler = install(adsbdbProxy({ cachePath, cacheMaxEntries: 2 })).get(
    '/api/adsbdb',
  );
  await request(handler, { url: '/type/fedcba' });
  assert.equal(asked.length, 1);
  const kept = await request(handler, { url: '/type/123456' });
  assert.equal(kept.body.typeCode, 'B738');
  assert.equal(asked.length, 1, 'the newer entry is still cached');
  await request(handler, { url: '/type/abcdef' });
  assert.equal(asked.length, 2, 'the older entry was evicted first');
});

test('a malformed object-format entry does not disturb the order of the rest', async (t) => {
  const asked = stubUpstream(t);
  const cachePath = await tempCachePath(t);
  const now = Date.now();
  // Newest first, an entry with no numeric write time, then the oldest.
  await writeFile(
    cachePath,
    JSON.stringify({
      routes: {},
      aircraft: {
        aaaaaa: cached(now - 1000),
        bbbbbb: { at: 'yesterday', data: null },
        cccccc: cached(now - 3000),
      },
    }),
  );

  const handler = install(adsbdbProxy({ cachePath, cacheMaxEntries: 2 })).get(
    '/api/adsbdb',
  );
  await request(handler, { url: '/type/dddddd' }); // pushes out the oldest
  assert.equal(asked.length, 1);
  await request(handler, { url: '/type/aaaaaa' });
  assert.equal(asked.length, 1, 'the newest entry is still cached');
  await request(handler, { url: '/type/cccccc' });
  assert.equal(asked.length, 2, 'the oldest entry was evicted first');
  await request(handler, { url: '/type/bbbbbb' });
  assert.equal(asked.length, 3, 'the malformed entry was never loaded');
});

test('a rewritten key moves to the newest position', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const asked = stubUpstream(t);
  const handler = install(
    adsbdbProxy({ cachePath: await tempCachePath(t), cacheMaxEntries: 2 }),
  ).get('/api/adsbdb');

  await request(handler, { url: '/type/aaaaaa' });
  t.mock.timers.tick(23 * 3600_000);
  await request(handler, { url: '/type/bbbbbb' });
  t.mock.timers.tick(3600_000 + 1); // aaaaaa is now past its 24 h TTL
  await request(handler, { url: '/type/aaaaaa' }); // rewritten
  assert.equal(asked.length, 3);

  await request(handler, { url: '/type/cccccc' }); // pushes out the oldest
  assert.equal(asked.length, 4);
  await request(handler, { url: '/type/aaaaaa' });
  assert.equal(asked.length, 4, 'the rewritten key is the newest, so kept');
  await request(handler, { url: '/type/bbbbbb' });
  assert.equal(asked.length, 5, 'the untouched key became the oldest');
});

test('concurrent first requests share one load of the cache file', async (t) => {
  const asked = stubUpstream(t);
  const cachePath = await tempCachePath(t);
  await writeFile(
    cachePath,
    JSON.stringify({ routes: [], aircraft: [['abc123', cached(Date.now())]] }),
  );
  const reads = t.mock.method(fs.promises, 'readFile');

  const handler = install(adsbdbProxy({ cachePath })).get('/api/adsbdb');
  const answers = await Promise.all(
    Array.from({ length: 5 }, () => request(handler, { url: '/type/abc123' })),
  );

  for (const answer of answers) assert.equal(answer.body.typeCode, 'B738');
  assert.equal(asked.length, 0, 'every request waited for the file');
  assert.equal(
    reads.mock.calls.filter(({ arguments: [file] }) => file === cachePath)
      .length,
    1,
    'the file is read once',
  );
});

test('reloading from disk drops entries past their 24-hour TTL', async (t) => {
  const asked = stubUpstream(t);
  const cachePath = await tempCachePath(t);
  const now = Date.now();
  // Room for one entry. Kept, the expired entry would be the newest and push
  // out the fresh one; dropped on load, it leaves the fresh one in place.
  await writeFile(
    cachePath,
    JSON.stringify({
      routes: [],
      aircraft: [
        ['aaaaaa', cached(now - 3600_000)],
        ['bbbbbb', cached(now - 25 * 3600_000)], // expired while down
      ],
    }),
  );

  const handler = install(adsbdbProxy({ cachePath, cacheMaxEntries: 1 })).get(
    '/api/adsbdb',
  );
  const res = await request(handler, { url: '/type/aaaaaa' });
  assert.equal(res.body.typeCode, 'B738');
  assert.equal(asked.length, 0, 'the fresh entry survived the load');
});

/**
 * Stand in for setInterval, so a case can see whether the proxy registered
 * its save timer and run that save itself rather than wait 15 s for it.
 */
const captureSaveTimer = (t) =>
  t.mock.method(globalThis, 'setInterval', () => ({ unref() {} }));

/** A valid cache file holding one fresh entry, padded past 16 MiB. */
async function writeOversized(cachePath) {
  const body = JSON.stringify({
    routes: [],
    aircraft: [['abc123', cached(Date.now())]],
  });
  const padding = ' '.repeat(16 * 1024 * 1024 + 1 - body.length + 1);
  await writeFile(cachePath, body + padding);
}

/** Make one kind of read of `cachePath` fail as a permissions error would. */
function denyRead(t, method, cachePath) {
  const real = fs.promises[method];
  t.mock.method(fs.promises, method, async (file, ...rest) => {
    if (file === cachePath)
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return real(file, ...rest);
  });
}

test('a readable cache file over 16 MiB is skipped, not parsed, and replaced', async (t) => {
  const asked = stubUpstream(t);
  const saves = captureSaveTimer(t);
  const cachePath = await tempCachePath(t);
  await writeOversized(cachePath);
  const warnings = t.mock.method(console, 'warn', () => {});

  const handler = install(adsbdbProxy({ cachePath })).get('/api/adsbdb');
  const res = await request(handler, { url: '/type/def456' });
  assert.equal(res.statusCode, 200);
  assert.equal(asked.length, 1, 'the oversized file was not read');
  assert.equal(warnings.mock.callCount(), 1);

  assert.equal(saves.mock.callCount(), 1, 'the save timer is registered');
  await saves.mock.calls[0].arguments[0](); // run one save
  const text = await readFile(cachePath, 'utf8');
  assert.ok(text.length < 16 * 1024 * 1024, 'the oversized file was rewritten');
  assert.deepEqual(
    JSON.parse(text).aircraft.map(([key]) => key),
    ['def456'],
    'the oversized file was replaced by the bounded cache',
  );
});

test('an unreadable cache file over 16 MiB is never saved over', async (t) => {
  stubUpstream(t);
  const saves = captureSaveTimer(t);
  const cachePath = await tempCachePath(t);
  await writeOversized(cachePath);
  const sizeBefore = (await fs.promises.stat(cachePath)).size;
  denyRead(t, 'access', cachePath);
  const warnings = t.mock.method(console, 'warn', () => {});

  const handler = install(adsbdbProxy({ cachePath })).get('/api/adsbdb');
  for (const key of ['abc123', 'fedcba', '123456'])
    assert.equal(
      (await request(handler, { url: `/type/${key}` })).statusCode,
      200,
    );
  assert.equal(warnings.mock.callCount(), 1, 'warned once, not per lookup');
  assert.equal(saves.mock.callCount(), 0, 'no save timer is registered');
  assert.equal((await fs.promises.stat(cachePath)).size, sizeBefore);
});

test('an unreadable cache file is served around, never saved over', async (t) => {
  const asked = stubUpstream(t);
  const saves = captureSaveTimer(t);
  const cachePath = await tempCachePath(t);
  const original = JSON.stringify({
    routes: [],
    aircraft: [['abc123', cached(Date.now())]],
  });
  await writeFile(cachePath, original);
  denyRead(t, 'readFile', cachePath);
  const warnings = t.mock.method(console, 'warn', () => {});

  const handler = install(adsbdbProxy({ cachePath })).get('/api/adsbdb');
  for (const key of ['fedcba', '123456', 'abcdef'])
    assert.equal(
      (await request(handler, { url: `/type/${key}` })).statusCode,
      200,
      'lookups still answer',
    );
  assert.equal(asked.length, 3);
  assert.equal(warnings.mock.callCount(), 1, 'warned once, not per lookup');
  assert.equal(saves.mock.callCount(), 0, 'no save timer is registered');
  assert.equal(
    await readFile(cachePath, 'utf8'),
    original,
    'the file on disk is left as it was',
  );
});
