import test from 'node:test';
import assert from 'node:assert/strict';
import { shipwrecksProxy } from './shipwrecks.js';
import { zipOf } from './shipwrecks.fixture.mjs';

const EMODNET = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'heritageshipwrecks.1',
      geometry: { type: 'Point', coordinates: [-0.92, 50.74] },
      properties: { name: 'HMS/m A1', sink_yr: '1911', country: 'UK' },
    },
  ],
};

const WIKIDATA = {
  results: {
    bindings: [
      {
        item: { value: 'http://www.wikidata.org/entity/Q25173' },
        itemLabel: { value: 'Titanic' },
        coord: { value: 'Point(-49.9469 41.7325)' },
      },
    ],
  },
};

const KARTVERKET_GML = `<?xml version="1.0" encoding="UTF-8"?>
<gml:FeatureCollection xmlns:app="x" xmlns:gml="http://www.opengis.net/gml/3.2">
  <gml:featureMember><app:Vrak gml:id="a">
    <app:identifikasjon><app:Identifikasjon><app:lokalId>kv-1</app:lokalId></app:Identifikasjon></app:identifikasjon>
    <app:posisjon><gml:Point gml:id="p"><gml:pos>68.42 17.15</gml:pos></gml:Point></app:posisjon>
    <app:vraktype>farligVrak</app:vraktype>
    <app:dybde>12.5</app:dybde>
  </app:Vrak></gml:featureMember>
</gml:FeatureCollection>`;

const RIKSANTIKVAREN_GML = `<?xml version="1.0" encoding="UTF-8"?>
<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2">
  <wfs:member><app:Lokalitet xmlns:app="x" gml:id="l">
    <app:område><gml:Polygon gml:id="g"><gml:exterior><gml:LinearRing>
      <gml:posList>63.61 9.71 63.62 9.71 63.62 9.72 63.61 9.71</gml:posList>
    </gml:LinearRing></gml:exterior></gml:Polygon></app:område>
    <app:navn>Tinto</app:navn>
    <app:kulturminneId>100563-1</app:kulturminneId>
    <app:lokalitetsart>20168</app:lokalitetsart>
    <app:vernetype>AUT</app:vernetype>
    <app:linkKulturminnesøk>https://kulturminnesok.no/ra/lokalitet/100563</app:linkKulturminnesøk>
  </app:Lokalitet></wfs:member>
</wfs:FeatureCollection>`;

const ORDER_FILE = 'https://nedlasting.geonorge.no/api/download/order/1/2';
const STORED_FILE =
  'https://nedlasting.geonorge.no/geonorge/Forurensning/VrakogHefterSjokart/GML/vrak.zip';

/** Which source a request belongs to, by its host. */
function sourceOf(href) {
  if (href.includes('query.wikidata.org')) return 'wikidata';
  if (href.includes('ows.emodnet-humanactivities.eu')) return 'emodnet';
  if (href.includes('nedlasting.geonorge.no')) return 'kartverket';
  if (href.includes('wfs.geonorge.no')) return 'riksantikvaren';
  return null;
}

/** Each source's flag, all the same. */
const every = (value) => ({
  emodnet: value,
  wikidata: value,
  kartverket: value,
  riksantikvaren: value,
});

/**
 * Upstream fake. Each source answers 'ok', 'down' (HTTP 503) or 'malformed'
 * (HTTP 200 with a body that is not that source's data); change `state` to
 * switch between requests. Kartverket's answer is an order, a redirect and a
 * zipped GML file, as Geonorge's download API gives it.
 */
function fakeFetch({ wikidataFails = false, emodnetFails = false } = {}) {
  const calls = [];
  const state = {
    emodnet: emodnetFails ? 'down' : 'ok',
    wikidata: wikidataFails ? 'down' : 'ok',
    kartverket: 'ok',
    riksantikvaren: 'ok',
  };
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const href = String(url);
    const name = sourceOf(href);
    if (!name) return new Response('', { status: 404 });
    if (state[name] === 'down') return new Response('', { status: 503 });
    if (name === 'kartverket') {
      if (href.endsWith('/api/order'))
        return Response.json({ files: [{ downloadUrl: ORDER_FILE }] });
      if (href === ORDER_FILE)
        return new Response(null, {
          status: 302,
          headers: { location: STORED_FILE },
        });
      return new Response(
        zipOf(
          'vrak.gml',
          state.kartverket === 'malformed' ? '<x/>' : KARTVERKET_GML,
        ),
      );
    }
    if (name === 'riksantikvaren')
      return new Response(
        state.riksantikvaren === 'malformed' ? '<x/>' : RIKSANTIKVAREN_GML,
      );
    if (state[name] === 'malformed') return Response.json({});
    return Response.json(name === 'wikidata' ? WIKIDATA : EMODNET);
  };
  const callsTo = (name) =>
    calls.filter(({ url }) => sourceOf(url) === name).length;
  return { fetchImpl, calls, state, callsTo };
}

const HOUR = 60 * 60 * 1000;

function handlerOf(plugin) {
  let handler;
  plugin.configureServer({
    middlewares: { use: (_path, fn) => (handler = fn) },
  });
  return handler;
}

function request(handler, { method = 'GET', url = '/' } = {}) {
  return new Promise((resolve) => {
    const res = {
      destroyed: false,
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        resolve({
          status: this.status,
          headers: this.headers,
          body: JSON.parse(body),
        });
      },
    };
    handler(
      { method, url, headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      res,
    );
  });
}

test('serves one cached snapshot from fixed upstreams', async () => {
  const { fetchImpl, calls } = fakeFetch();
  const handler = handlerOf(shipwrecksProxy({ fetchImpl }));
  const first = await request(handler);
  assert.equal(first.status, 200);
  assert.equal(first.body.records.length, 4);
  const a1 = first.body.records.find((record) => record.name === 'HMS/m A1');
  assert.equal(a1.year, 1911);
  const charted = first.body.records.find(
    (record) => record.source === 'kartverket',
  );
  assert.equal(charted.notes, 'Dangerous wreck');
  assert.equal(charted.depth, 12.5);
  const find = first.body.records.find(
    (record) => record.source === 'riksantikvaren',
  );
  assert.equal(find.name, 'Tinto');
  assert.equal(find.protected, true);
  assert.equal(find.url, 'https://kulturminnesok.no/ra/lokalitet/100563');
  assert.deepEqual(first.body.sources, every(true));
  for (const { url } of calls)
    assert.match(
      url,
      /^https:\/\/(ows\.emodnet-humanactivities\.eu\/wfs\?|query\.wikidata\.org\/sparql\?|nedlasting\.geonorge\.no\/|wfs\.geonorge\.no\/skwms1\/wfs\.kulturminner\?)/,
    );
  const count = calls.length;
  await request(handler);
  assert.equal(calls.length, count, 'second request is served from cache');
});

test('one failing source still serves the others; all failing is a 502', async () => {
  const partial = handlerOf(
    shipwrecksProxy({
      fetchImpl: fakeFetch({ wikidataFails: true }).fetchImpl,
    }),
  );
  const ok = await request(partial);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.sources, { ...every(true), wikidata: false });

  const upstream = fakeFetch({ wikidataFails: true, emodnetFails: true });
  upstream.state.kartverket = 'down';
  upstream.state.riksantikvaren = 'down';
  const down = handlerOf(shipwrecksProxy({ fetchImpl: upstream.fetchImpl }));
  assert.equal((await request(down)).status, 502);
});

test('a failed refresh serves the last snapshot as stale', async () => {
  let clock = 0;
  let fail = false;
  const { fetchImpl: good } = fakeFetch();
  const failing = fakeFetch({ wikidataFails: true, emodnetFails: true });
  failing.state.kartverket = 'down';
  failing.state.riksantikvaren = 'down';
  const bad = failing.fetchImpl;
  const handler = handlerOf(
    shipwrecksProxy({
      fetchImpl: (...args) => (fail ? bad : good)(...args),
      now: () => clock,
    }),
  );
  await request(handler);
  fail = true;
  clock = 25 * 60 * 60 * 1000;
  const stale = await request(handler);
  assert.equal(stale.status, 200);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.headers['X-Data-Stale'], 'true');
});

test('rejects other methods and routes', async () => {
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: fakeFetch().fetchImpl }),
  );
  assert.equal((await request(handler, { method: 'POST' })).status, 405);
  assert.equal((await request(handler, { url: '/x' })).status, 404);
});

test("a refresh that gets nothing usable keeps every source's last good wrecks", async () => {
  let clock = 0;
  const upstream = fakeFetch();
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: upstream.fetchImpl, now: () => clock }),
  );
  const first = await request(handler);
  assert.equal(first.body.records.length, 4);
  // A day later EMODnet is down and the others answer 200 with nothing usable.
  upstream.state.emodnet = 'down';
  upstream.state.wikidata = 'malformed';
  upstream.state.kartverket = 'malformed';
  upstream.state.riksantikvaren = 'malformed';
  clock = 25 * HOUR;
  const later = await request(handler);
  assert.equal(later.status, 200);
  assert.equal(later.body.records.length, 4, 'no wreck is lost');
  assert.deepEqual(later.body.sources, every(true));
  assert.equal(later.body.stale, true);
  assert.equal(later.body.fetchedAt, 0, 'the age of the oldest data served');
});

test('one source failing keeps its own last records while the other refreshes', async () => {
  let clock = 0;
  const upstream = fakeFetch();
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: upstream.fetchImpl, now: () => clock }),
  );
  const first = await request(handler);
  assert.equal((await request(handler)).body.version, first.body.version);
  upstream.state.wikidata = 'down';
  clock = 25 * HOUR;
  const later = await request(handler);
  assert.notEqual(later.body.version, first.body.version, 'new EMODnet data');
  assert.equal(later.body.records.length, 4);
  assert.deepEqual(later.body.sources, every(true));
  assert.equal(later.body.stale, true);
  assert.equal(upstream.callsTo('emodnet'), 2, 'EMODnet was refreshed');
  assert.deepEqual(later.body.ages, {
    ...every(0),
    wikidata: 25 * HOUR,
  });
  assert.equal(later.body.maxAgeMs, 7 * 24 * HOUR);
});

test('a failed source waits before it is asked again', async () => {
  let clock = 0;
  const upstream = fakeFetch();
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: upstream.fetchImpl, now: () => clock }),
  );
  await request(handler);
  for (const name of Object.keys(upstream.state)) upstream.state[name] = 'down';
  clock = 25 * HOUR;
  await request(handler);
  const asked = upstream.calls.length;
  for (let i = 0; i < 10; i += 1) {
    clock += 60 * 1000;
    const res = await request(handler);
    assert.equal(res.status, 200);
    assert.equal(res.body.stale, true);
  }
  assert.equal(upstream.calls.length, asked, 'no upstream call while waiting');
  clock = 25 * HOUR + 16 * 60 * 1000;
  for (const name of Object.keys(upstream.state)) upstream.state[name] = 'ok';
  const back = await request(handler);
  // Kartverket takes three requests: the order, its redirect and the file.
  assert.equal(
    upstream.calls.length,
    asked + 6,
    'every source is retried after the wait',
  );
  assert.equal(back.body.stale, undefined);
});

test('with no data yet, failures are retried only after the wait', async () => {
  let clock = 0;
  const upstream = fakeFetch({ emodnetFails: true, wikidataFails: true });
  upstream.state.kartverket = 'down';
  upstream.state.riksantikvaren = 'down';
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: upstream.fetchImpl, now: () => clock }),
  );
  assert.equal((await request(handler)).status, 502);
  const asked = upstream.calls.length;
  clock += 5 * 60 * 1000;
  assert.equal((await request(handler)).status, 502);
  assert.equal(upstream.calls.length, asked);
  clock += 11 * 60 * 1000;
  assert.equal((await request(handler)).status, 502);
  assert.equal(upstream.calls.length, asked * 2);
});

test('a source older than seven days is no longer served', async () => {
  let clock = 0;
  const upstream = fakeFetch();
  const handler = handlerOf(
    shipwrecksProxy({ fetchImpl: upstream.fetchImpl, now: () => clock }),
  );
  await request(handler);
  for (const name of Object.keys(upstream.state)) upstream.state[name] = 'down';
  clock = 7 * 24 * HOUR;
  assert.equal((await request(handler)).status, 200, 'seven days is served');
  clock = 7 * 24 * HOUR + 16 * 60 * 1000;
  assert.equal((await request(handler)).status, 502, 'older is dropped');
});

test('an upstream body over its cap is a failed source, read only to the cap', async () => {
  const MIB = 1024 * 1024;
  const chunk = new Uint8Array(MIB).fill(0x20);
  let sent = 0;
  let cancelled = false;
  const endless = () =>
    new ReadableStream({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
  const handler = handlerOf(
    shipwrecksProxy({
      fetchImpl: async (url) =>
        String(url).includes('query.wikidata.org')
          ? Response.json(WIKIDATA)
          : String(url).includes('ows.emodnet-humanactivities.eu')
            ? new Response(endless())
            : new Response('', { status: 404 }),
    }),
  );
  const res = await request(handler);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.sources, { ...every(false), wikidata: true });
  assert.ok(cancelled, 'the oversized body is cancelled');
  assert.ok(sent <= 34 * MIB, `read ${sent / MIB} MiB of a 32 MiB cap`);
});

test('a refresh far smaller than the last good set is refused until it expires', async () => {
  let clock = 0;
  const many = {
    results: {
      bindings: Array.from({ length: 10 }, (_, i) => ({
        item: { value: `http://www.wikidata.org/entity/Q${100 + i}` },
        itemLabel: { value: `Wreck ${i}` },
        coord: { value: `Point(${i} 40)` },
      })),
    },
  };
  let wikidata = many;
  const handler = handlerOf(
    shipwrecksProxy({
      fetchImpl: async (url) =>
        Response.json(
          String(url).includes('query.wikidata.org') ? wikidata : EMODNET,
        ),
      now: () => clock,
    }),
  );
  assert.equal((await request(handler)).body.records.length, 11);
  wikidata = WIKIDATA;
  clock = 25 * HOUR;
  const refused = await request(handler);
  assert.equal(refused.body.records.length, 11, 'one wreck is not ten');
  assert.equal(refused.body.stale, true);
  clock = 8 * 24 * HOUR;
  const accepted = await request(handler);
  assert.equal(
    accepted.body.records.length,
    2,
    'taken once the old set expired',
  );
});
