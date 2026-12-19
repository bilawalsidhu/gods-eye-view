import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createLiveTvCatalogMiddleware,
  LIVE_TV_CACHE_TTL_MS,
} from './catalog.js';

function responseCapture() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
      return this;
    },
    end(body = '') {
      this.body = body;
    },
  };
}

function dataset(url) {
  if (url.endsWith('channels.json'))
    return [{ id: 'fr24.fr', name: 'France 24', country: 'FR' }];
  if (url.endsWith('streams.json'))
    return [
      {
        channel: 'fr24.fr',
        url: 'https://cdn.example.org/live.m3u8',
        quality: '1080p',
      },
    ];
  return [{ channel: 'fr24.fr', url: 'https://logos.example.org/fr24.png' }];
}

test('fixed upstream catalog is cached in memory and on disk for 24 hours', async (t) => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'gev-live-tv-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  let now = 1_700_000_000_000;
  const urls = [];
  const fetchImpl = async (url, options) => {
    urls.push([url, options.redirect]);
    return new Response(JSON.stringify(dataset(url)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const middleware = createLiveTvCatalogMiddleware({
    cacheDir,
    fetchImpl,
    now: () => now,
    logger: { warn() {}, error() {} },
  });
  const first = responseCapture();
  await middleware({ method: 'GET', url: '/catalog' }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(JSON.parse(first.body).totalChannels, 1);
  assert.equal(first.headers['Cache-Control'], 'public, max-age=86400');
  assert.equal(urls.length, 3);
  assert.ok(urls.every(([, redirect]) => redirect === 'manual'));

  await middleware({ method: 'GET', url: '/catalog' }, responseCapture());
  assert.equal(urls.length, 3, 'a hot memory cache avoids upstream requests');

  const restarted = createLiveTvCatalogMiddleware({
    cacheDir,
    fetchImpl,
    now: () => now,
    logger: { warn() {}, error() {} },
  });
  const disk = responseCapture();
  await restarted({ method: 'GET', url: '/catalog' }, disk);
  assert.equal(disk.statusCode, 200);
  assert.equal(urls.length, 3, 'the persisted cache survives middleware restart');

  now += LIVE_TV_CACHE_TTL_MS;
  await restarted({ method: 'GET', url: '/catalog' }, responseCapture());
  assert.equal(urls.length, 6, 'expired cache refreshes all fixed datasets');
});

test('refuses redirects, unknown routes, and non-GET requests explicitly', async (t) => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'gev-live-tv-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const middleware = createLiveTvCatalogMiddleware({
    cacheDir,
    fetchImpl: async () =>
      new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/' } }),
    logger: { warn() {}, error() {} },
  });
  const redirect = responseCapture();
  await middleware({ method: 'GET', url: '/catalog' }, redirect);
  assert.equal(redirect.statusCode, 503);
  assert.match(redirect.body, /catalog is unavailable/);

  const unknown = responseCapture();
  await middleware({ method: 'GET', url: '/fetch?url=http://127.0.0.1/' }, unknown);
  assert.equal(unknown.statusCode, 404);
  const method = responseCapture();
  await middleware({ method: 'POST', url: '/catalog' }, method);
  assert.equal(method.statusCode, 405);
  assert.equal(method.headers.Allow, 'GET');
});
