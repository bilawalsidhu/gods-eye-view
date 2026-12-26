import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { droneZonesProxy } from './droneZones.js';

const HOUR = 3_600_000;
const read = (name) =>
  readFileSync(
    new URL(
      `../../src/layers/droneZones/fixtures/${name}.json`,
      import.meta.url,
    ),
    'utf8',
  );

/** The three sources, any of them down by its country. */
function sources() {
  const calls = [];
  const down = new Set();
  return {
    calls,
    down,
    async fetchImpl(url, options) {
      const { host } = new URL(url);
      const [country, body] = host.endsWith('arcgis.com')
        ? ['us', url.includes('Part_Time') ? 'us_part_time' : 'us_full_time']
        : host.endsWith('dronesoner.no')
          ? ['no', 'norway']
          : ['ch', 'switzerland'];
      calls.push([country, options.redirect]);
      if (down.has(country)) return new Response('no', { status: 503 });
      return new Response(read(body));
    },
  };
}

function install(options = {}, hook = 'configureServer') {
  let handler;
  const plugin = droneZonesProxy(options);
  plugin[hook]({
    middlewares: {
      use(path, callback) {
        assert.equal(path, '/api/drone-zones');
        handler = callback;
      },
    },
  });
  return async (url, { method = 'GET', peer = 'local', headers = {} } = {}) => {
    const res = {
      headers: {},
      writeHead(status, values) {
        this.status = status;
        Object.assign(this.headers, values);
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(body) {
        this.status ??= this.statusCode;
        const zipped = this.headers['Content-Encoding'] === 'gzip';
        this.body = JSON.parse(zipped ? gunzipSync(body) : body);
      },
    };
    await handler(
      { url, method, headers, socket: { remoteAddress: peer } },
      res,
    );
    return res;
  };
}

for (const hook of ['configureServer', 'configurePreviewServer'])
  test(`${hook}: each country is read from its fixed address, once an hour`, async () => {
    let clock = 1000;
    const { calls, fetchImpl } = sources();
    const request = install({ now: () => clock, fetchImpl }, hook);
    const res = await request('/ch?url=https://invalid.example');
    assert.equal(res.status, 200);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.deepEqual(
      [res.body.fetchedAt, res.body.notShown, res.body.rows.length],
      [1000, 0, 6],
    );
    assert.deepEqual(calls, [['ch', 'error']]);
    const [again, twin] = await Promise.all([request('/no'), request('/no')]);
    assert.equal(again.body.rows.length, 8);
    assert.equal(twin.body.version, again.body.version);
    assert.equal((await request('/us')).body.rows.length, 7);
    assert.equal(calls.length, 4, 'two readers of one country cost one read');
    clock += HOUR - 1;
    await request('/ch');
    assert.equal(calls.length, 4);
    clock += 1;
    const next = await request('/ch');
    assert.equal(calls.length, 5);
    assert.equal(next.body.fetchedAt, clock);
    assert.equal(next.body.version, res.body.version, 'nothing changed');
  });

test('a browser that takes gzip gets the kept bytes, another the same text', async () => {
  const request = install({ now: () => 1, fetchImpl: sources().fetchImpl });
  const plain = await request('/no');
  for (const [accepts, encoding] of [
    ['gzip, deflate, br', 'gzip'],
    ['gzip;q=0', undefined],
    ['identity', undefined],
  ]) {
    const res = await request('/no', {
      headers: { 'accept-encoding': accepts },
    });
    assert.equal(res.headers['Content-Encoding'], encoding, accepts);
    assert.deepEqual(res.body, plain.body);
  }
});

test('one country failing leaves the others as they are', async () => {
  const { down, fetchImpl } = sources();
  down.add('ch');
  const request = install({ fetchImpl });
  const [ch, no, us] = await Promise.all(
    ['/ch', '/no', '/us'].map((path) => request(path)),
  );
  assert.deepEqual([ch.status, no.status, us.status], [502, 200, 200]);
  assert.deepEqual(ch.body, { error: 'drone_zones_unavailable' });
});

test('a failed read serves the last snapshot as stale, for a day at most', async () => {
  let clock = 0;
  const { calls, down, fetchImpl } = sources();
  const request = install({ now: () => clock, fetchImpl });
  await request('/ch');
  // An aged snapshot whose refresh succeeds is not stale.
  clock = 2 * HOUR;
  let res = await request('/ch');
  assert.deepEqual(
    [res.body.fetchedAt, res.headers['X-Data-Stale']],
    [clock, undefined],
  );
  down.add('ch');
  clock += 24 * HOUR - 1;
  res = await request('/ch');
  assert.equal(res.status, 200);
  assert.equal(res.headers['X-Data-Stale'], 'true');
  assert.equal(res.body.fetchedAt, 2 * HOUR);
  clock += 2;
  assert.equal((await request('/ch')).status, 502);
  assert.equal(calls.length, 3, 'the source is left alone for a minute');
  clock += 60_000;
  down.clear();
  assert.equal((await request('/ch')).status, 200);
});

test('an answer without zones is a failure, not an open sky', async () => {
  for (const body of ['{}', '{"features":[]}', 'not json']) {
    const request = install({ fetchImpl: async () => new Response(body) });
    for (const path of ['/us', '/ch', '/no'])
      assert.equal((await request(path)).status, 502, `${path} ${body}`);
  }
});

test('a cross-site page is refused before it reaches a source', async () => {
  const { calls, fetchImpl } = sources();
  const request = install({ fetchImpl });
  const host = 'localhost:4173';
  for (const headers of [
    { host, 'sec-fetch-site': 'cross-site' },
    { host, origin: 'https://evil.example' },
  ])
    assert.equal((await request('/ch', { headers })).status, 403);
  assert.equal(calls.length, 0);
  const headers = {
    host,
    origin: `http://${host}`,
    'sec-fetch-site': 'same-origin',
  };
  assert.equal((await request('/ch', { headers })).status, 200);
});

test('only GET on a covered country is served, within a per-client budget', async () => {
  const { calls, fetchImpl } = sources();
  const request = install({ fetchImpl });
  assert.equal((await request('/ch', { method: 'POST' })).status, 405);
  for (const path of ['/', '/de', '/ch/zones', '/__proto__'])
    assert.equal((await request(path)).status, 404, path);
  assert.equal(calls.length, 0);
  let limited;
  for (let i = 0; i < 500 && limited?.status !== 429; i += 1)
    limited = await request('/ch', { peer: 'one' });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers['Retry-After']);
  assert.equal((await request('/ch', { peer: 'two' })).status, 200);
  assert.equal(calls.length, 1);
});
