// Self-hosted map endpoints: what an operator sets, what the browser receives,
// and which hosts the default globe then asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBrowserViteConfig } from '../../build/vite.js';
import {
  terrainHeightsUrl,
  terrainUrlSetting,
} from '../../build/selfHostedEndpoints.js';
import { terrainHeightsProxy } from '../../server/providers/terrain.js';
import { createDefaultMapSources } from './defaultSources.js';
import { globeMapEngine as engine } from './globeEngine.js';
import { KEYLESS_TERRAIN_URL } from './keylessTerrain.js';

const TEMPLATE = 'https://tiles.example.test/world/{z}/{x}/{y}.png';

function esriSlot(registry) {
  return registry.sources.find(
    ({ descriptor }) => descriptor.id === 'esri-imagery',
  );
}

test('GEV_BASEMAP_URL reaches the browser only as a validated https template', () => {
  const define = (options) => createBrowserViteConfig(options).define;
  assert.equal(
    define({})['import.meta.env.GEV_BASEMAP_URL'],
    undefined,
    'unset keeps the Esri default and exposes nothing',
  );
  assert.equal(
    define({ basemapUrl: '  ' })['import.meta.env.GEV_BASEMAP_URL'],
    undefined,
  );
  const set = define({
    basemapUrl: ` ${TEMPLATE} `,
    basemapAttribution: ' Own ortho ',
  });
  assert.equal(
    set['import.meta.env.GEV_BASEMAP_URL'],
    JSON.stringify(TEMPLATE),
  );
  assert.equal(set['import.meta.env.GEV_BASEMAP_ATTRIBUTION'], '"Own ortho"');
  assert.equal(
    define({ basemapUrl: 'https://t.example.test/{z}/{x}/{y}.jpg' })[
      'import.meta.env.GEV_BASEMAP_ATTRIBUTION'
    ],
    '""',
  );
  for (const refused of [
    'http://tiles.example.test/{z}/{x}/{y}.png',
    'https://u:p@tiles.example.test/{z}/{x}/{y}.png',
    'https://tiles.example.test/tile.png',
    'tiles.example.test/{z}/{x}/{y}.png',
    // The renderer contract's xyz imagery reads {x}, {y}, {z} and {s}.
    'https://tiles.example.test/{z}/{x}/{reverseY}.png',
  ])
    assert.throws(
      () => createBrowserViteConfig({ basemapUrl: refused }),
      /GEV_BASEMAP_URL must be an https URL template/,
      refused,
    );
});

test('a configured basemap replaces Esri, keeps its share-link id and never falls back to OSM', async () => {
  const registry = createDefaultMapSources({
    basemapUrl: TEMPLATE,
    basemapAttribution: 'Ortho <2026> & partners',
    engine,
  });
  const slot = esriSlot(registry);
  assert.equal(registry.defaultId, 'esri-imagery');
  assert.equal(slot.descriptor.id, 'esri-imagery');
  assert.equal(slot.descriptor.label, 'Basemap');
  assert.equal(slot.constructionFallback, undefined);
  assert.equal(slot.tileFailureFallback, undefined);
  assert.deepEqual(
    { ...(await slot.imagery()) },
    {
      kind: 'xyz',
      url: TEMPLATE,
      tiling: 'webMercator',
      credit: { text: 'Ortho <2026> & partners' },
    },
    'the credit is plain text; the renderer escapes it',
  );
  const uncredited = esriSlot(
    createDefaultMapSources({ basemapUrl: TEMPLATE, engine }),
  );
  assert.equal((await uncredited.imagery()).credit, undefined);
});

test('without a basemap setting the keyless globe keeps Esri and its OSM fallback', async () => {
  const slot = esriSlot(createDefaultMapSources({ engine }));
  assert.equal(slot.descriptor.label, 'Esri Satellite');
  assert.equal(slot.constructionFallback.id, 'osm');
  assert.equal(slot.tileFailureFallback.id, 'osm');
  assert.match((await slot.imagery()).url, /services\.arcgisonline\.com/);
});

test('GEV_TERRAIN_URL reaches the browser as an https URL, or null for flat terrain', () => {
  const define = (terrainUrl) =>
    createBrowserViteConfig({ terrainUrl }).define[
      'import.meta.env.GEV_TERRAIN_URL'
    ];
  assert.equal(define(undefined), undefined, 'unset keeps Re:Earth');
  assert.equal(define(''), undefined);
  assert.equal(define(' None '), 'null');
  assert.equal(
    define('https://dem.example.test/mesh/'),
    '"https://dem.example.test/mesh"',
  );
  for (const refused of ['http://dem.example.test/mesh', 'flat', 'off'])
    assert.throws(
      () => createBrowserViteConfig({ terrainUrl: refused }),
      /GEV_TERRAIN_URL must be an https quantized-mesh URL or none/,
      refused,
    );
});

test('the keyless terrain follows GEV_TERRAIN_URL, and none asks nothing', async (t) => {
  const asked = [];
  let answers = true;
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return new Response('{}', { status: answers ? 200 : 404 });
  });
  t.mock.method(console, 'warn', () => {});
  const create = (terrainUrl) =>
    esriSlot(createDefaultMapSources({ terrainUrl, engine })).terrain.create();

  const flat = await create(null);
  assert.deepEqual(flat.spec, { kind: 'ellipsoid' });
  assert.equal(flat.fallback, undefined, 'flat by choice is not retried');
  assert.deepEqual(asked, [], 'none asks no one');

  assert.deepEqual((await create('https://dem.example.test/mesh')).spec, {
    kind: 'quantizedMesh',
    url: 'https://dem.example.test/mesh',
  });
  assert.deepEqual((await create(undefined)).spec, {
    kind: 'quantizedMesh',
    url: KEYLESS_TERRAIN_URL,
  });
  assert.deepEqual(asked, [
    'https://dem.example.test/mesh/layer.json',
    `${KEYLESS_TERRAIN_URL}/layer.json`,
  ]);

  // An operator terrain that does not answer leaves the ellipsoid, as the
  // keyless one does, and never turns to Re:Earth.
  answers = false;
  asked.length = 0;
  const down = await create('https://dem.example.test/mesh');
  assert.deepEqual(down.spec, { kind: 'ellipsoid' });
  assert.equal(down.fallback, true);
  assert.deepEqual(asked, ['https://dem.example.test/mesh/layer.json']);
});

/** The /api/terrain/heights handler, as the server installs it. */
async function heightsRoute(t, heightsUrl) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gev-self-hosted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let route;
  terrainHeightsProxy({
    cachePath: path.join(dir, 'terrain.json'),
    heightsUrl,
  }).configureServer({
    middlewares: { use: (_path, handler) => (route = handler) },
  });
  return (url) =>
    new Promise((resolve, reject) => {
      const res = {
        headersSent: false,
        setHeader() {},
        writeHead(status) {
          this.status = status;
          this.headersSent = true;
        },
        end(body) {
          resolve({ status: this.status, body: JSON.parse(body) });
        },
      };
      const req = {
        method: 'GET',
        url,
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      };
      Promise.resolve(route(req, res)).catch(reject);
    });
}

test('the heights proxy keeps Re:Earth by default and asks no one once terrain is set', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(new URL(String(url)).origin + new URL(String(url)).pathname);
    return Response.json({ results: [{ ellipsoid: 150 }] });
  });
  const setting = (value) => terrainHeightsUrl(terrainUrlSetting(value));

  const off = await (await heightsRoute(t, setting('none')))('/?points=1,2');
  assert.equal(off.status, 503);
  assert.deepEqual(asked, [], 'none never reaches an upstream');

  const own = await (
    await heightsRoute(t, setting('https://dem.example.test/mesh'))
  )('/?points=1,2');
  assert.equal(own.status, 503, 'quantized mesh has no point-heights API');
  assert.deepEqual(asked, []);
  const keyless = await (
    await heightsRoute(t, setting(undefined))
  )('/?points=3,4');
  assert.equal(keyless.status, 200);
  assert.deepEqual(asked, ['https://terrain.reearth.land/heights.json']);
});
