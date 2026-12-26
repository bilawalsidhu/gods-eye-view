import test from 'node:test';
import assert from 'node:assert/strict';
import { usTfrProxy } from './usTfr.js';

const LIST = 'https://tfr.faa.gov/tfrapi/exportTfrList';
const HOUR = 3_600_000;
const list = (ids) => ids.map((id) => ({ notam_id: id }));
const collection = (ids) => ({
  features: ids.map((id, index) => ({
    properties: {
      NOTAM_KEY: `${id}-1-FDC-F`,
      LEGAL: 'HAZARDS',
      TITLE: id,
      GID: index,
    },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-121, 48],
          [-120, 48],
          [-120, 49],
          [-121, 48],
        ],
      ],
    },
  })),
});
const detail = (upper = '10000') =>
  `<Not><TFRAreaGroup>
<codeDistVerUpper>ALT</codeDistVerUpper><valDistVerUpper>${upper}</valDistVerUpper><uomDistVerUpper>FT</uomDistVerUpper>
<codeDistVerLower>HEI</codeDistVerLower><valDistVerLower>0</valDistVerLower><uomDistVerLower>FT</uomDistVerLower>
</TFRAreaGroup></Not>`;

/** An FAA that answers every address, with parts to override or fail. */
function faa(overrides = {}) {
  const calls = [];
  const state = {
    down: false,
    listed: ['6/6654', '6/7000', '0/0367'],
    drawn: ['6/6654', '6/7000'],
    detail: () => new Response(detail()),
    ...overrides,
  };
  return {
    state,
    calls,
    async fetchImpl(url, options) {
      calls.push([url, options.redirect]);
      if (state.down) throw new Error('offline');
      if (url === LIST) return Response.json(list(state.listed));
      if (url.includes('/geoserver/'))
        return Response.json(collection(state.drawn));
      return state.detail(url);
    },
  };
}

function install(options = {}, hook = 'configureServer') {
  let handler;
  const plugin = usTfrProxy(options);
  assert.equal(plugin.name, 'us-tfr');
  plugin[hook]({
    middlewares: {
      use(path, callback) {
        assert.equal(path, '/api/us-tfr');
        handler = callback;
      },
    },
  });
  return async (url = '/', method = 'GET', peer = 'local', headers = {}) => {
    const res = {
      headers: {},
      writeHead(status, values) {
        this.status = status;
        this.headers = values;
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(body) {
        this.status ??= this.statusCode;
        this.body = JSON.parse(body);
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
  test(`${hook}: the list, polygons and details are joined from fixed FAA addresses`, async () => {
    const { calls, fetchImpl } = faa();
    const request = install({ now: () => 1000, fetchImpl }, hook);
    const res = await request('/?url=https://invalid.example');
    assert.equal(res.status, 200);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(res.body.fetchedAt, 1000);
    assert.equal(res.body.notFullyShown, 1);
    assert.equal('stale' in res.body, false);
    assert.deepEqual(
      res.body.rows.map((row) => [row.stableId, row.periods[0].upperAltitude]),
      [
        ['6/6654#0', '10,000 ft MSL'],
        ['6/7000#1', '10,000 ft MSL'],
      ],
    );
    assert.deepEqual(calls.map(([url]) => url).sort(), [
      'https://tfr.faa.gov/download/detail_6_6654.xml',
      'https://tfr.faa.gov/download/detail_6_7000.xml',
      'https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=TFR%3AV_TFR_LOC&outputFormat=application%2Fjson',
      LIST,
    ]);
    assert.ok(calls.every(([, redirect]) => redirect === 'error'));
    await request();
    assert.equal(calls.length, 4, 'a second read costs nothing upstream');
  });

test('a missing detail keeps the polygon with unknown times and is retried', async () => {
  let clock = 0;
  const { state, calls, fetchImpl } = faa({
    listed: ['6/6654'],
    drawn: ['6/6654'],
    detail: () => new Response('gone', { status: 404 }),
  });
  const request = install({ now: () => clock, fetchImpl });
  const details = () => calls.filter(([url]) => url.includes('detail_')).length;
  assert.equal((await request()).body.rows[0].periods, null);
  clock = 6 * 60_000;
  await request();
  assert.equal(details(), 1, 'the failed detail is left alone for a while');
  clock = 12 * 60_000;
  state.detail = () => new Response(detail('3000'));
  const upper = async () =>
    (await request()).body.rows[0].periods?.[0].upperAltitude;
  assert.equal(await upper(), '3,000 ft MSL');
  // A good detail is kept for hours, outlives an outage, and goes after a day.
  state.detail = () => new Response('gone', { status: 404 });
  clock += 7 * HOUR;
  assert.equal(await upper(), '3,000 ft MSL');
  assert.equal(details(), 3);
  clock += 18 * HOUR;
  assert.equal(await upper(), undefined);
});

test('a failed read serves the last snapshot as stale, for a day at most', async () => {
  let clock = 0;
  const { state, fetchImpl } = faa({ down: true });
  const request = install({ now: () => clock, fetchImpl });
  let res = await request();
  assert.equal(res.status, 502);
  assert.deepEqual(res.body, { error: 'us_tfr_unavailable' });
  state.down = false;
  clock = 60_000;
  await request();
  // An aged snapshot whose refresh succeeds is not stale.
  clock = HOUR;
  res = await request();
  assert.deepEqual([res.body.fetchedAt, res.body.stale], [HOUR, undefined]);
  state.down = true;
  clock = HOUR + 24 * HOUR;
  res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.body.stale, true);
  assert.equal(res.headers['X-Data-Stale'], 'true');
  assert.equal(res.body.fetchedAt, HOUR);
  clock += 1;
  assert.equal((await request()).status, 502);
});

test('a malformed list or an empty polygon answer is an outage that costs no details', async () => {
  for (const broken of [{ listed: [] }, { drawn: [] }]) {
    const { calls, fetchImpl } = faa(broken);
    assert.equal((await install({ fetchImpl })()).status, 502);
    assert.equal(calls.length, 2);
  }
});

test('after a failure the FAA is left alone for a minute', async () => {
  let clock = 0;
  const { state, calls, fetchImpl } = faa({ listed: [] });
  const request = install({ now: () => clock, fetchImpl });
  for (let i = 0; i < 5; i += 1) assert.equal((await request()).status, 502);
  assert.equal(calls.length, 2);
  clock = 60_000;
  state.listed = ['6/6654'];
  assert.equal((await request()).status, 200);
  assert.equal(calls.length, 6);
  // With a snapshot in hand the wait serves it as stale, and the details
  // already read are not read again.
  clock += 5 * 60_000;
  state.listed = [];
  for (let i = 0; i < 5; i += 1)
    assert.equal((await request()).body.stale, true);
  assert.equal(calls.length, 8);
  clock += 60_000;
  state.listed = ['6/6654'];
  assert.equal((await request()).body.stale, undefined);
  assert.equal(calls.length, 10);
});

test('a cross-site page is refused before it reaches the FAA', async () => {
  const { calls, fetchImpl } = faa();
  const request = install({ fetchImpl });
  const host = 'localhost:4173';
  for (const headers of [
    { host, 'sec-fetch-site': 'cross-site' },
    { host, origin: 'https://evil.example' },
  ])
    assert.equal((await request('/', 'GET', 'local', headers)).status, 403);
  assert.equal(calls.length, 0);
  const own = {
    host,
    origin: `http://${host}`,
    'sec-fetch-site': 'same-origin',
  };
  assert.equal((await request('/', 'GET', 'local', own)).status, 200);
});

test('only GET on the single route is served, within a per-client budget', async () => {
  const { calls, fetchImpl } = faa();
  const request = install({ fetchImpl });
  assert.equal((await request('/', 'POST')).status, 405);
  assert.equal((await request('/detail/6_6654')).status, 404);
  assert.equal(calls.length, 0);
  for (let i = 0; i < 60; i += 1)
    assert.equal((await request('/', 'GET', 'one')).status, 200);
  const limited = await request('/', 'GET', 'one');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['Retry-After'], '60');
  assert.equal((await request('/', 'GET', 'two')).status, 200);
  assert.equal(calls.length, 4);
});
