import test from 'node:test';
import assert from 'node:assert/strict';
import * as RealCesium from 'cesium';
import {
  browserMemoryClass,
  createGoogleDirectTileset,
  createGoogleIonTileset,
  createGoogleTokenTileset,
  loadPhotorealisticTileset,
  photorealCacheBudget,
  TOKEN_REFRESH_MS,
} from './google3d.js';

const MIB = 1024 * 1024;
const DESKTOP = {
  cacheBytes: 1536 * MIB,
  maximumCacheOverflowBytes: 1024 * MIB,
};
const PHONE = { cacheBytes: 384 * MIB, maximumCacheOverflowBytes: 128 * MIB };

/** A Cesium stand-in recording the tileset options each route passes. */
function fakeCesium() {
  const options = [];
  return {
    options,
    GoogleMaps: {
      mapTilesApiEndpoint: 'https://tile.googleapis.com/',
      getDefaultCredit: () => undefined,
    },
    Resource: class {
      constructor(init) {
        Object.assign(this, init);
      }
    },
    async createGooglePhotorealistic3DTileset(api, tilesetOptions) {
      options.push(tilesetOptions);
      return { route: 'direct' };
    },
    IonResource: { fromAssetId: async (id, init) => ({ id, ...init }) },
    Cesium3DTileset: {
      async fromUrl(resource, tilesetOptions) {
        options.push(tilesetOptions);
        return { route: 'url', resource, destroy() {} };
      },
    },
  };
}

const tokens = { token: async () => 'fixture-token' };

/** Runs `fn` with the browser's pointer media and memory as given. */
async function inBrowser({ coarse, fine, deviceMemory }, fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const hadMedia = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches:
      (query === '(pointer: coarse)' && coarse) ||
      (query === '(any-pointer: fine)' && fine),
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { deviceMemory },
  });
  try {
    return await fn();
  } finally {
    globalThis.matchMedia = hadMedia;
    if (had) Object.defineProperty(globalThis, 'navigator', had);
    else delete globalThis.navigator;
  }
}

test('desktops keep the cache Cesium gives Google 3D', () => {
  assert.deepEqual(photorealCacheBudget(), DESKTOP);
  assert.deepEqual(
    photorealCacheBudget({ touchOnly: false, deviceMemory: 8 }),
    DESKTOP,
  );
  // Safari and Firefox report no memory.
  assert.deepEqual(photorealCacheBudget({ deviceMemory: undefined }), DESKTOP);
  assert.deepEqual(photorealCacheBudget({ deviceMemory: NaN }), DESKTOP);
});

test('touch-only and low-memory devices get 384 MiB and 128 MiB over', () => {
  assert.deepEqual(photorealCacheBudget({ touchOnly: true }), PHONE);
  assert.deepEqual(
    photorealCacheBudget({ touchOnly: true, deviceMemory: 8 }),
    PHONE,
  );
  assert.deepEqual(photorealCacheBudget({ deviceMemory: 4 }), PHONE);
  assert.deepEqual(photorealCacheBudget({ deviceMemory: 0.5 }), PHONE);
});

test('the browser is touch only with a coarse pointer and no fine one', async () => {
  assert.deepEqual(
    await inBrowser({ coarse: true, fine: false, deviceMemory: 4 }, () =>
      browserMemoryClass(),
    ),
    { touchOnly: true, deviceMemory: 4 },
  );
  // A tablet with a trackpad, or a touch laptop.
  assert.equal(
    await inBrowser(
      { coarse: true, fine: true },
      () => browserMemoryClass().touchOnly,
    ),
    false,
  );
  assert.equal(
    await inBrowser(
      { coarse: false, fine: true },
      () => browserMemoryClass().touchOnly,
    ),
    false,
  );
});

test('every Google 3D route caches within the budget it is given', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const Cesium = fakeCesium();
  await createGoogleDirectTileset(Cesium, 'key', { budget: PHONE });
  await createGoogleTokenTileset(Cesium, tokens, { budget: PHONE });
  await createGoogleIonTileset(Cesium, 'ion', { budget: PHONE });
  const routes = [];
  for (const source of [
    { googleApiKey: 'key' },
    { googleTokens: tokens },
    { cesiumToken: 'ion' },
  ]) {
    const result = await loadPhotorealisticTileset(Cesium, source, {
      budget: PHONE,
    });
    routes.push(result.route);
  }
  assert.deepEqual(routes, ['google-direct', 'google-token', 'google-ion']);
  assert.equal(Cesium.options.length, 6);
  for (const options of Cesium.options) {
    assert.equal(options.cacheBytes, PHONE.cacheBytes);
    assert.equal(
      options.maximumCacheOverflowBytes,
      PHONE.maximumCacheOverflowBytes,
    );
    assert.equal(options.enableCollision, true);
    assert.equal(options.asynchronouslyLoadImagery, true);
  }
});

test('every Google 3D route reads the budget from the browser by default', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const [browser, budget] of [
    [{ coarse: true, fine: false }, PHONE],
    [{ coarse: false, fine: true, deviceMemory: 2 }, PHONE],
    [{ coarse: false, fine: true, deviceMemory: 8 }, DESKTOP],
  ]) {
    const Cesium = fakeCesium();
    const routes = await inBrowser(browser, async () => [
      (await loadPhotorealisticTileset(Cesium, { googleApiKey: 'key' })).route,
      (await loadPhotorealisticTileset(Cesium, { googleTokens: tokens })).route,
      (await loadPhotorealisticTileset(Cesium, { cesiumToken: 'ion' })).route,
    ]);
    assert.deepEqual(routes, ['google-direct', 'google-token', 'google-ion']);
    assert.equal(Cesium.options.length, 3);
    for (const options of Cesium.options) {
      assert.equal(options.cacheBytes, budget.cacheBytes);
      assert.equal(
        options.maximumCacheOverflowBytes,
        budget.maximumCacheOverflowBytes,
      );
    }
  }
});

/** A token source whose current token the test sets, as googleTokens.js's. */
function tokenSource(first) {
  const source = {
    current: first,
    next: null,
    calls: [],
    renewals: 0,
    async token(options = {}) {
      source.calls.push(options);
      if ('replacing' in options && options.replacing === source.current) {
        source.current = source.next;
        source.renewals += 1;
      }
      return source.current;
    },
  };
  return source;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The token route over Cesium's own `Resource`, its requests answered here:
 * `answer(url, token)` gives each request's status from the bearer token
 * it carried, and `sent` lists `[url, token]` per request.
 */
async function tokenTileset(t, source, answer = () => 200) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const Resource = RealCesium.Resource;
  const load = Resource._Implementations.loadWithXhr;
  const sent = [];
  Resource._Implementations.loadWithXhr = (
    url,
    responseType,
    method,
    data,
    headers,
    deferred,
  ) => {
    const token = headers.Authorization?.replace(/^Bearer /, '');
    sent.push([url.replace(/^.*\/3dtiles\//, ''), token]);
    const status = answer(url, token);
    if (status === 200) deferred.resolve('{}');
    else deferred.reject(new RealCesium.RequestErrorEvent(status));
  };
  t.after(() => {
    Resource._Implementations.loadWithXhr = load;
  });
  const Cesium = { ...fakeCesium(), Resource };
  const tileset = await createGoogleTokenTileset(Cesium, source, {
    budget: PHONE,
  });
  return { tileset, root: tileset.resource, sent };
}

test('resources derived before and after a renewal send the current token', async (t) => {
  const source = tokenSource('first');
  const { root, sent } = await tokenTileset(t, source);
  // A nested tileset file, the base of its subtree, as Cesium derives it.
  const nested = RealCesium.Resource.createIfNeeded(
    root.getDerivedResource({ url: 'nested/a.json' }),
  );
  await nested.getDerivedResource({ url: 'tile-1.glb' }).fetchJson();

  source.current = 'second';
  t.mock.timers.tick(TOKEN_REFRESH_MS);
  await settle();

  await nested.getDerivedResource({ url: 'tile-2.glb' }).fetchJson();
  await nested.clone().fetchJson();
  await root
    .getDerivedResource({ url: 'nested/b.json' })
    .getDerivedResource({ url: 'tile-3.glb' })
    .fetchJson();
  assert.deepEqual(sent, [
    ['nested/tile-1.glb', 'first'],
    ['nested/tile-2.glb', 'second'],
    ['nested/a.json', 'second'],
    ['nested/tile-3.glb', 'second'],
  ]);
});

test('other headers a derived resource is given are kept beside the token', async (t) => {
  const { root } = await tokenTileset(t, tokenSource('first'));
  const derived = root.getDerivedResource({
    url: 'a.json',
    headers: { 'X-Test': '1', Authorization: 'Bearer stale' },
  });
  assert.deepEqual(derived.headers, {
    'X-Test': '1',
    Authorization: 'Bearer first',
  });
});

test('the token is asked for on a timer that stops when the tileset is destroyed', async (t) => {
  const source = tokenSource('first');
  const { tileset } = await tokenTileset(t, source);
  assert.equal(source.calls.length, 1);
  t.mock.timers.tick(TOKEN_REFRESH_MS);
  await settle();
  assert.equal(source.calls.length, 2);
  tileset.destroy();
  t.mock.timers.tick(TOKEN_REFRESH_MS * 4);
  await settle();
  assert.equal(source.calls.length, 2);
});

test('tiles refused for an expired token renew it once and are tried again', async (t) => {
  const source = tokenSource('first');
  source.next = 'second';
  const { root, sent } = await tokenTileset(t, source, (url, token) =>
    token === 'first' ? 401 : 200,
  );
  await Promise.all(
    ['tile-1.glb', 'tile-2.glb', 'tile-3.glb'].map((url) =>
      root.getDerivedResource({ url }).fetchJson(),
    ),
  );
  assert.equal(source.renewals, 1);
  assert.equal(sent.filter(([, token]) => token === 'first').length, 3);
  assert.equal(sent.filter(([, token]) => token === 'second').length, 3);
  // Later tiles carry the renewed token at once.
  await root.getDerivedResource({ url: 'tile-4.glb' }).fetchJson();
  assert.deepEqual(sent.at(-1), ['tile-4.glb', 'second']);
});

test('a refusal not for the token is not tried again', async (t) => {
  const source = tokenSource('first');
  const { root } = await tokenTileset(t, source, () => 404);
  await assert.rejects(root.getDerivedResource({ url: 'a.glb' }).fetchJson());
  assert.equal(source.calls.length, 1);
});
