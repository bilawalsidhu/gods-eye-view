import test from 'node:test';
import assert from 'node:assert/strict';
import { airspaceProxy } from '../../server/providers/airspace.js';

const collection = (ids = ['6/6654']) => ({
  features: ids.map((id) => ({
    properties: { NOTAM_KEY: `${id}-1-FDC-F`, LEGAL: 'HAZARDS', TITLE: id },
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
  `<Not><codeTimeZone>UTC</codeTimeZone><TFRAreaGroup>
<codeDistVerUpper>ALT</codeDistVerUpper><valDistVerUpper>${upper}</valDistVerUpper><uomDistVerUpper>FT</uomDistVerUpper>
<codeDistVerLower>HEI</codeDistVerLower><valDistVerLower>0</valDistVerLower><uomDistVerLower>FT</uomDistVerLower>
</TFRAreaGroup></Not>`;

function install(options = {}, hook = 'configureServer') {
  let handler;
  const plugin = airspaceProxy(options);
  assert.equal(plugin.name, 'airspace');
  plugin[hook]({
    middlewares: {
      use(path, callback) {
        assert.equal(path, '/api/airspace');
        handler = callback;
      },
    },
  });
  return async (url = '/', method = 'GET', peer = 'local') => {
    const res = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await handler({ url, method, socket: { remoteAddress: peer } }, res);
    return res;
  };
}

for (const hook of ['configureServer', 'configurePreviewServer'])
  test(`${hook} serves polygons joined with limits from fixed FAA URLs`, async () => {
    const calls = [];
    const request = install(
      {
        now: () => 1000,
        fetchImpl: async (url, options) => {
          calls.push([url, options.redirect]);
          return url.includes('/geoserver/')
            ? Response.json(collection(['6/6654', '6/7000']))
            : new Response(detail());
        },
      },
      hook,
    );
    const res = await request();
    assert.equal(res.status, 200);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(res.body.fetchedAt, 1000);
    assert.deepEqual(
      res.body.rows.map((row) => [row.stableId, row.upperFt, row.lowerRef]),
      [
        ['6/6654#1', 10000, 'AGL'],
        ['6/7000#1', 10000, 'AGL'],
      ],
    );
    assert.deepEqual(calls.map(([url]) => url).sort(), [
      'https://tfr.faa.gov/download/detail_6_6654.xml',
      'https://tfr.faa.gov/download/detail_6_7000.xml',
      'https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=TFR%3AV_TFR_LOC&outputFormat=application%2Fjson',
    ]);
    assert.ok(calls.every(([, redirect]) => redirect === 'error'));
    // A second request inside the snapshot lifetime costs nothing upstream.
    await request();
    assert.equal(calls.length, 3);
  });

test('a missing detail keeps the polygon with unknown limits and is retried', async () => {
  let clock = 0;
  let detailOk = false;
  let detailCalls = 0;
  const request = install({
    now: () => clock,
    fetchImpl: async (url) => {
      if (url.includes('/geoserver/')) return Response.json(collection());
      detailCalls += 1;
      return detailOk
        ? new Response(detail('3000'))
        : new Response('gone', { status: 404 });
    },
  });
  let res = await request();
  assert.equal(res.status, 200);
  assert.deepEqual(
    [res.body.rows[0].upperFt, res.body.rows[0].upperRef],
    [null, null],
  );
  // Snapshot expired but the failed detail is still cooling down.
  clock = 6 * 60_000;
  await request();
  assert.equal(detailCalls, 1);
  clock = 12 * 60_000;
  detailOk = true;
  res = await request();
  assert.equal(detailCalls, 2);
  assert.equal(res.body.rows[0].upperFt, 3000);
  // A good detail is kept for hours, and survives a later detail outage.
  clock += 6 * 60_000;
  detailOk = false;
  res = await request();
  assert.equal(detailCalls, 2);
  clock += 7 * 3_600_000;
  res = await request();
  assert.equal(detailCalls, 3);
  assert.equal(res.body.rows[0].upperFt, 3000);
});

test('an upstream failure serves the last snapshot as stale, else 502', async () => {
  let clock = 0;
  let fail = true;
  const request = install({
    now: () => clock,
    fetchImpl: async (url) => {
      if (fail) throw new Error('offline');
      return url.includes('/geoserver/')
        ? Response.json(collection())
        : new Response(detail());
    },
  });
  let res = await request();
  assert.equal(res.status, 502);
  assert.deepEqual(res.body, { error: 'airspace_unavailable' });
  fail = false;
  assert.equal((await request()).status, 200);
  fail = true;
  clock = 10 * 60_000;
  res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.body.stale, true);
  assert.equal(res.headers['X-Data-Stale'], 'true');
  assert.equal(res.body.rows.length, 1);
});

test('a malformed polygon payload is an outage, not an empty sky', async () => {
  const request = install({
    fetchImpl: async () => Response.json({ type: 'ServiceException' }),
  });
  assert.equal((await request()).status, 502);
});

test('only GET on the single route is served, within a per-client budget', async () => {
  let calls = 0;
  const request = install({
    fetchImpl: async (url) => {
      calls += 1;
      return url.includes('/geoserver/')
        ? Response.json(collection([]))
        : new Response(detail());
    },
  });
  assert.equal((await request('/', 'POST')).status, 405);
  assert.equal((await request('/detail/6_6654')).status, 404);
  assert.equal(calls, 0);
  for (let i = 0; i < 60; i += 1)
    assert.equal((await request('/', 'GET', 'one')).status, 200);
  const limited = await request('/', 'GET', 'one');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['Retry-After'], '60');
  assert.equal((await request('/', 'GET', 'two')).status, 200);
  assert.equal(calls, 1);
});
