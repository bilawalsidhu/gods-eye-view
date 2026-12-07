import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';

import {
  AMATEUR_SATELLITES_ROUTE,
  FAILURE_COOLDOWN_MS,
  FRESH_MS,
  MAX_ELEMENT_AGE_MS,
  amateurSatellitesProxy,
  mergeAmateurElementSets,
  tleEpochMs,
} from './amateurSatellites.js';
import { amateurSatellitesProxy as exported } from '../space.js';
import { zipTable } from '../news/gdeltFixtures.mjs';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-07T12:00:00Z');

/** A TLE epoch field (YYDDD.DDDDDDDD) for an instant. */
function epochField(ms) {
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  const day = (ms - Date.UTC(year, 0, 1)) / DAY_MS + 1;
  const [whole, fraction] = day.toFixed(8).split('.');
  return `${String(year % 100).padStart(2, '0')}${whole.padStart(3, '0')}.${fraction}`;
}

/** A three-line element set of a low, near-polar orbit at `atMs`. */
function elementSet(name, number, atMs) {
  const id = String(number).padStart(5, '0');
  return [
    name,
    `1 ${id}U 11002A   ${epochField(atMs)} 0.00057000  00000-0  53026-3 0    02`,
    `2 ${id}  97.8772  37.0228 0503871 200.0756 159.9242 14.84682940    01`,
  ].join('\r\n');
}

test('a TLE epoch is read to the millisecond', () => {
  const at = Date.parse('2026-02-03T06:00:00Z');
  assert.equal(tleEpochMs(elementSet('X', 1, at).split('\r\n')[1]), at);
  assert.ok(Number.isNaN(tleEpochMs('1 37348U 11002A   garbage')));
});

test('the merge keeps the newest set of each satellite, current ones only, sorted and trimmed', () => {
  const classified = [
    elementSet('USA 224', 37348, NOW - 40 * DAY_MS),
    elementSet('NOSS 3-8 (A)', 42058, NOW - 2 * DAY_MS),
    elementSet('Canyon 2', 3889, NOW - 900 * DAY_MS),
    'not an element set at all',
    // Line 2 of another satellite: skipped, not paired.
    elementSet('Mismatch', 50001, NOW).replace('2 50001', '2 50002'),
    elementSet('Mentor 4', 33490, NOW - 5 * DAY_MS),
  ].join('\r\n');
  const followed = [
    elementSet('USA 224       ', 37348, NOW - DAY_MS),
    elementSet('NOSS 3-8 (A)  ', 42058, NOW - 3 * DAY_MS),
    elementSet('Mentor 4      ', 33490, NOW - 29 * DAY_MS),
  ].join('\r\n');
  const merged = mergeAmateurElementSets([classified, followed], NOW);
  const lines = merged.trimEnd().split('\n');
  assert.deepEqual(
    lines.filter((_, i) => i % 3 === 0),
    ['Mentor 4', 'USA 224', 'NOSS 3-8 (A)'],
    'sorted by catalog number; names trimmed; old and junk sets left out',
  );
  assert.equal(lines.length, 9);
  // The newest set wins whichever file it is in.
  assert.equal(lines[4], elementSet('', 37348, NOW - DAY_MS).split('\r\n')[1]);
  assert.equal(
    lines[1],
    elementSet('', 33490, NOW - 5 * DAY_MS).split('\r\n')[1],
  );
  assert.equal(
    lines[7],
    elementSet('', 42058, NOW - 2 * DAY_MS).split('\r\n')[1],
  );
  assert.ok(!merged.includes('\r'));
});

test('a set dated well ahead is left out rather than winning as newest', () => {
  const current = elementSet('USA 224', 37348, NOW - DAY_MS);
  const ahead = elementSet('USA 224', 37348, NOW + 400 * DAY_MS);
  assert.equal(
    mergeAmateurElementSets([current, ahead], NOW),
    mergeAmateurElementSets([current], NOW),
  );
  // Predicted elements a few hours ahead still count.
  const soon = elementSet('USA 224', 37348, NOW + 6 * 3600_000);
  assert.equal(
    mergeAmateurElementSets([current, soon], NOW),
    mergeAmateurElementSets([soon], NOW),
  );
});

test('a merge with nothing current is an error, not an empty catalog', () => {
  assert.throws(
    () =>
      mergeAmateurElementSets(
        [elementSet('Canyon 2', 3889, NOW - 31 * DAY_MS), 'junk'],
        NOW,
      ),
    /no current element sets/,
  );
  assert.throws(() => mergeAmateurElementSets(['', ''], NOW));
});

function install(plugin) {
  const routes = new Map();
  plugin.configureServer({
    middlewares: {
      use(route, handler) {
        routes.set(route, handler);
      },
    },
  });
  return async ({ url = '/', method = 'GET', headers = {} } = {}) => {
    const res = {
      headersSent: false,
      headers: {},
      writeHead(status, headers = {}) {
        Object.assign(this, { status, headers, headersSent: true });
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(body) {
        this.body = body;
        this.status ??= this.statusCode;
      },
    };
    await routes.get(AMATEUR_SATELLITES_ROUTE)(
      { url, method, headers, socket: {} },
      res,
    );
    return res;
  };
}

function isolateDisk(t) {
  t.mock.method(fsp, 'readFile', async () => {
    throw Error('no cache');
  });
  t.mock.method(fsp, 'mkdir', async () => {});
  t.mock.method(fsp, 'writeFile', async () => {});
  t.mock.method(fsp, 'rename', async () => {});
}

/** The observers' two files at `now`, zipped, each with its ETag. */
function upstream(now) {
  return {
    'https://www.mmccants.org/tles/classfd.zip': {
      etag: '"classfd-1"',
      zip: zipTable(
        [
          elementSet('USA 224', 37348, now - 3 * DAY_MS),
          elementSet('Canyon 2', 3889, now - 900 * DAY_MS),
        ].join('\r\n'),
        'classfd.tle',
      ),
    },
    'https://www.mmccants.org/tles/inttles.zip': {
      etag: '"inttles-1"',
      zip: zipTable(
        elementSet('NOSS 3-8 (A)  ', 42058, now - DAY_MS),
        'inttles.tle',
      ),
    },
  };
}

test('the route fetches both files once, serves the merge, and asks again with each ETag after 12 h', async (t) => {
  isolateDisk(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  const files = upstream(NOW);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, headers: init.headers });
    const file = files[url];
    if (init.headers['If-None-Match'] === file.etag)
      return new Response(null, { status: 304 });
    return new Response(file.zip, { headers: { etag: file.etag } });
  });
  assert.equal(exported, amateurSatellitesProxy);
  const request = install(amateurSatellitesProxy());
  const [first, second] = await Promise.all([request(), request()]);
  assert.equal(calls.length, 2, 'one refresh for both requests');
  assert.match(calls[0].headers['User-Agent'], /^gods-eye-view-/);
  assert.equal(calls[0].headers['If-None-Match'], undefined);
  for (const res of [first, second]) {
    assert.equal(res.status, 200);
    assert.equal(res.headers['Content-Type'], 'text/plain; charset=utf-8');
  }
  assert.equal(first.headers['x-tle-cache'], 'MISS');
  const body = first.body;
  assert.deepEqual(
    body
      .trimEnd()
      .split('\n')
      .filter((_, i) => i % 3 === 0),
    ['USA 224', 'NOSS 3-8 (A)'],
  );
  assert.equal(fsp.writeFile.mock.callCount(), 1);

  now += FRESH_MS - 1;
  const hit = await request();
  assert.equal(hit.headers['x-tle-cache'], 'HIT');
  assert.equal(calls.length, 2);

  now += 1;
  const revalidated = await request();
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.slice(2).map((call) => call.headers['If-None-Match']),
    ['"classfd-1"', '"inttles-1"'],
  );
  assert.equal(revalidated.headers['x-tle-cache'], 'MISS');
  assert.equal(revalidated.body, body, 'unchanged files keep the same sets');
});

test('a failed refresh serves the last copy as STALE-ERROR and waits out its own cooldown', async (t) => {
  isolateDisk(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  const files = upstream(NOW);
  let calls = 0;
  let down = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    if (down) return new Response('busy', { status: 503 });
    return new Response(files[url].zip, { headers: { etag: files[url].etag } });
  });
  const request = install(amateurSatellitesProxy());
  const good = await request();
  assert.equal(calls, 2);

  down = true;
  now += FRESH_MS;
  const stale = await request();
  assert.equal(stale.status, 200);
  assert.equal(stale.headers['x-tle-cache'], 'STALE-ERROR');
  assert.equal(stale.body, good.body);
  assert.equal(calls, 3, 'the first failure stops the refresh');

  now += FAILURE_COOLDOWN_MS - 1000;
  const held = await request();
  assert.equal(held.headers['x-tle-cache'], 'STALE-ERROR');
  assert.ok(Number(held.headers['Retry-After']) > 0);
  assert.equal(calls, 3, 'nothing is asked during the cooldown');

  down = false;
  now += 1000;
  assert.equal((await request()).headers['x-tle-cache'], 'MISS');
  assert.equal(calls, 5);
});

test('with no copy held, a failure answers 502 and a merge with nothing current is a failure', async (t) => {
  isolateDisk(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  const files = upstream(NOW - 400 * DAY_MS);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    return new Response(files[url].zip);
  });
  const request = install(amateurSatellitesProxy());
  const failed = await request();
  assert.equal(failed.status, 502);
  assert.equal(failed.headers['x-tle-cache'], 'NONE');
  assert.equal(fsp.writeFile.mock.callCount(), 0);
  assert.equal((await request()).status, 502);
  assert.equal(calls, 2, 'the cooldown holds the next request off');
  // A body that is not a zip fails the same way.
  now += FAILURE_COOLDOWN_MS;
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>'));
  assert.equal((await request()).status, 502);
});

test('a fresh copy on disk is served by a new instance without fetching', async (t) => {
  isolateDisk(t);
  t.mock.method(Date, 'now', () => NOW);
  const body = `${elementSet('USA 224', 37348, NOW - DAY_MS)}\n`;
  t.mock.method(fsp, 'readFile', async () =>
    JSON.stringify({ at: NOW - 3600_000, body, files: {} }),
  );
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('a fresh disk copy must prevent fetch');
  });
  const res = await install(amateurSatellitesProxy())();
  assert.equal(res.headers['x-tle-cache'], 'HIT');
  assert.equal(res.body, body);
});

test('cross-site browsers, other methods and other paths are refused without fetching', async (t) => {
  isolateDisk(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response('', { status: 500 });
  });
  const request = install(amateurSatellitesProxy());
  for (const headers of [
    { host: 'gev.example.test', origin: 'https://unrelated.example' },
    { host: 'gev.example.test', origin: 'null' },
    { host: 'gev.example.test', 'sec-fetch-site': 'cross-site' },
  ])
    assert.equal((await request({ headers })).status, 403);
  assert.equal((await request({ method: 'POST' })).status, 405);
  assert.equal((await request({ url: '/../x' })).status, 404);
  assert.equal(calls, 0);
});

test('a broken file fails the refresh and the last catalog is served whole', async (t) => {
  isolateDisk(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  const files = upstream(NOW);
  t.mock.method(globalThis, 'fetch', async (url) => {
    const file = files[url];
    return new Response(file.zip, { headers: { etag: file.etag } });
  });
  const request = install(amateurSatellitesProxy());
  const first = await request();
  assert.equal(first.headers['x-tle-cache'], 'MISS');
  // The first file now unzips to a page with no element sets.
  files['https://www.mmccants.org/tles/classfd.zip'] = {
    etag: '"classfd-2"',
    zip: zipTable('<html>moved</html>', 'classfd.tle'),
  };
  now += FRESH_MS;
  const stale = await request();
  assert.equal(stale.headers['x-tle-cache'], 'STALE-ERROR');
  assert.equal(stale.body, first.body);
});

test('a kept ETag without its text asks for the whole file', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(fsp, 'readFile', async () =>
    JSON.stringify({
      at: NOW - 2 * FRESH_MS,
      body: 'old',
      files: {
        classfd: { etag: '"classfd-1"', text: '' },
        inttles: { etag: '"inttles-1"' },
      },
    }),
  );
  t.mock.method(fsp, 'mkdir', async () => {});
  t.mock.method(fsp, 'writeFile', async () => {});
  t.mock.method(fsp, 'rename', async () => {});
  const files = upstream(NOW);
  const conditions = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    conditions.push(init.headers['If-None-Match']);
    if (init.headers['If-None-Match'])
      return new Response(null, { status: 304 });
    const file = files[url];
    return new Response(file.zip, { headers: { etag: file.etag } });
  });
  const res = await install(amateurSatellitesProxy())();
  assert.deepEqual(conditions, [undefined, undefined]);
  assert.equal(res.headers['x-tle-cache'], 'MISS');
  assert.notEqual(res.body, 'old');
});

test('a copy older than the oldest sets allowed is no longer served on failure', async (t) => {
  isolateDisk(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  const files = upstream(NOW);
  let down = false;
  t.mock.method(globalThis, 'fetch', async (url) =>
    down
      ? new Response('busy', { status: 503 })
      : new Response(files[url].zip, { headers: { etag: files[url].etag } }),
  );
  const request = install(amateurSatellitesProxy());
  assert.equal((await request()).status, 200);
  down = true;
  now += MAX_ELEMENT_AGE_MS;
  const last = await request();
  assert.equal(last.status, 200);
  assert.equal(last.headers['x-tle-cache'], 'STALE-ERROR');
  now += 1;
  const held = await request();
  assert.equal(held.status, 502, 'the cooldown answer drops it too');
  assert.equal(held.headers['x-tle-cache'], 'NONE');
  now += FAILURE_COOLDOWN_MS;
  const failed = await request();
  assert.equal(failed.status, 502);
  assert.equal(failed.headers['x-tle-cache'], 'NONE');
});
