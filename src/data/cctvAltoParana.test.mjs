import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { loadAltoParanaSources } from '../../server/providers/cctv/altoParana.js';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';
import { normalizeSourceItem } from '../../server/providers/cctv/normalize.js';

import { cctvProxy } from '../../server/providers/cctv.js';

const cameras = loadAltoParanaSources();

test('Alto Paraná has three distinct operator HLS feeds with uncertain locations and attribution', () => {
  assert.equal(cameras.length, 3);
  assert.equal(new Set(cameras.map((camera) => camera.id)).size, 3);
  assert.equal(new Set(cameras.map((camera) => camera.url)).size, 3);
  for (const camera of cameras) {
    const source = normalizeSourceItem(camera);
    assert.equal(source.feedType, 'hls');
    assert.equal(new URL(source.url).protocol, 'https:');
    assert.equal(new URL(source.url).search, '');
    assert.equal(new URL(source.sourcePageUrl).protocol, 'https:');
    assert.equal(source.headingConfidence, 'low');
    assert.ok(Number.isNaN(source.headingDeg));
    assert.equal(source.poseSource, undefined);
    assert.match(source.name, /approximate location/);
    assert.match(source.locationNote, /Approximate.*unverified/);
    assert.match(source.license, /no open video license/);
    assert.ok(source.credit.includes(source.provider));
  }
  assert.equal(cameras[1].url, 'https://www.gibarra.com.py/v1_1/cam.m3u8');
  assert.equal(cameras[2].url, 'https://www.gibarra.com.py/v2_1/cam.m3u8');
  assert.equal(cameras[1].lat, cameras[2].lat);
  assert.equal(cameras[1].lon, cameras[2].lon);
});

for (const flag of [undefined, '0', '1']) {
  const enabled = flag === '1';
  test(`the default catalog ${enabled ? 'opts into' : `excludes with flag ${flag}`} Alto Paraná independently of Encarnación`, async (t) => {
    const saved = { ...process.env };
    t.after(() => {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
    });
    delete process.env.CCTV_SOURCES_FILE;
    delete process.env.CCTV_SOURCES_JSON;
    process.env.CCTV_FORCE_AUSTIN = '1';
    process.env.CCTV_ENCARNACION_ENABLED = '1';
    if (flag === undefined) delete process.env.CCTV_ALTO_PARANA_ENABLED;
    else process.env.CCTV_ALTO_PARANA_ENABLED = flag;
    const requested = [];
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async (url) => {
      requested.push(String(url));
      return Response.json([]);
    });
    const sources = await createCctvCatalog({ sourceRoot: '/nonexistent' })();
    assert.deepEqual(
      sources
        .filter((source) => cameras.some((camera) => camera.id === source.id))
        .map((source) => source.id),
      enabled ? cameras.map((camera) => camera.id) : [],
    );
    assert.ok(sources.some((source) => source.id === 'encarnacion-sambodromo'));
    assert.ok(
      requested.every((url) => !/gibarra|logicahost|atacadoconnect/.test(url)),
    );
  });
}

test('registered Ibarra /media handles a DVR playlist larger than the shared cap', async (t) => {
  const saved = { ...process.env };
  const server = new EventEmitter();
  t.after(() => {
    server.emit('close');
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
  });
  delete process.env.CCTV_SOURCES_FILE;
  delete process.env.CCTV_SOURCES_JSON;
  process.env.CCTV_FORCE_AUSTIN = '1';
  process.env.CCTV_ALTO_PARANA_ENABLED = '1';
  const playlist =
    '#EXTM3U\n#' +
    'x'.repeat(260 * 1024) +
    '\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n';
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === cameras[1].url)
      return new Response(playlist, {
        headers: { 'content-length': String(Buffer.byteLength(playlist)) },
      });
    if (/^https:\/\/www\.gibarra\.com\.py\/v1_1\/[ab]\.ts$/.test(url))
      return new Response('segment');
    return Response.json([]);
  });
  let middleware;
  cctvProxy({ sourceRoot: '/nonexistent' }).configureServer({
    httpServer: server,
    middlewares: {
      use(_prefix, handler) {
        middleware = handler;
      },
    },
  });
  async function request(url) {
    const response = new EventEmitter();
    response.setHeader = () => {};
    response.writeHead = (status, headers) => {
      response.status = status;
      response.headers = headers;
    };
    response.end = (body) => {
      response.body = body;
      response.writableEnded = true;
      response.emit('finish');
    };
    await middleware(
      {
        url,
        method: 'GET',
        headers: { host: 'localhost:4173' },
        socket: { remoteAddress: '192.0.2.1' },
      },
      response,
    );
    return response;
  }
  const catalog = await request('/sources');
  assert.equal(catalog.status, 200);
  const grant = JSON.parse(String(catalog.body)).hlsGrant;
  assert.ok(grant);
  const media =
    '/media/paraguay-ibarra-cam1?lease=11111111-1111-4111-8111-111111111111';
  assert.equal((await request(media)).status, 403);
  const response = await request(media + '&grant=' + encodeURIComponent(grant));
  assert.equal(response.status, 200);
  assert.equal(
    response.headers['Content-Type'],
    'application/vnd.apple.mpegurl',
  );
  assert.equal(String(response.body).match(/#EXTINF:/g).length, 2);
});
