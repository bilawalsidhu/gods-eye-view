import test from 'node:test';
import assert from 'node:assert/strict';
import * as RealCesium from 'cesium';
import { holdOpening } from '../../app/openingState.js';
import {
  browserMemoryClass,
  collideAfterOpening,
  createGoogleDirectTileset,
  createGoogleIonTileset,
  createGoogleTokenTileset,
  loadPhotorealisticTileset,
  photorealCacheBudget,
  photorealStreamingOptions,
  PHOTOREAL_STREAMING_OPTIONS,
  TILE_RETRY_MAX_MS,
  TILE_RETRY_MS,
  TOKEN_REFRESH_MS,
  TOKEN_REFUSED_MS,
} from './google3d.js';

const MIB = 1024 * 1024;
const DESKTOP = {
  cacheBytes: 1536 * MIB,
  maximumCacheOverflowBytes: 1024 * MIB,
};
const PHONE = { cacheBytes: 160 * MIB, maximumCacheOverflowBytes: 32 * MIB };

/** A tileset stand-in with the events and tiles a retry uses. */
function fakeTileset(props) {
  return {
    ...props,
    tileFailed: new RealCesium.Event(),
    allTilesLoaded: new RealCesium.Event(),
    root: { _contentState: 3, children: [] },
    destroy() {},
  };
}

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
      return fakeTileset({ route: 'direct' });
    },
    IonResource: { fromAssetId: async (id, init) => ({ id, ...init }) },
    Cesium3DTileset: {
      async fromUrl(resource, tilesetOptions) {
        options.push(tilesetOptions);
        return fakeTileset({ route: 'url', resource });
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

test('touch-only and low-memory devices get 160 MiB and 32 MiB over', () => {
  assert.deepEqual(photorealCacheBudget({ touchOnly: true }), PHONE);
  assert.deepEqual(
    photorealCacheBudget({ touchOnly: true, deviceMemory: 8 }),
    PHONE,
  );
  assert.deepEqual(photorealCacheBudget({ deviceMemory: 4 }), PHONE);
  assert.deepEqual(photorealCacheBudget({ deviceMemory: 0.5 }), PHONE);
});

test('photorealStreamingOptions disables flight preloading on touch-only and low-memory devices while keeping desktop intact', () => {
  assert.deepEqual(photorealStreamingOptions(), PHOTOREAL_STREAMING_OPTIONS);
  assert.equal(
    photorealStreamingOptions({ touchOnly: false, deviceMemory: 8 })
      .preloadFlightDestinations,
    true,
  );
  assert.equal(
    photorealStreamingOptions({ touchOnly: true }).preloadFlightDestinations,
    false,
  );
  assert.equal(
    photorealStreamingOptions({ deviceMemory: 4 }).preloadFlightDestinations,
    false,
  );
  assert.equal(
    photorealStreamingOptions({ touchOnly: true }).foveatedScreenSpaceError,
    true,
  );
  assert.equal(
    photorealStreamingOptions({ touchOnly: true }).dynamicScreenSpaceError,
    true,
  );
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

test('every Google 3D route reads the budget and streaming options from the browser by default', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const [browser, budget, preloadFlightDestinations] of [
    [{ coarse: true, fine: false }, PHONE, false],
    [{ coarse: false, fine: true, deviceMemory: 2 }, PHONE, false],
    [{ coarse: false, fine: true, deviceMemory: 8 }, DESKTOP, true],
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
      assert.equal(
        options.preloadFlightDestinations,
        preloadFlightDestinations,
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

test('a 403 for a valid token asks for no new token; one for an expired token does', async (t) => {
  const source = tokenSource('first');
  source.next = 'minted';
  const { root, sent } = await tokenTileset(t, source, (url, token) =>
    token === 'first' ? 403 : 200,
  );
  const tile = (url) => root.getDerivedResource({ url }).fetchJson();
  const results = await Promise.allSettled(['a.glb', 'b.glb'].map(tile));
  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected'],
  );
  assert.equal(source.renewals, 0);
  assert.equal(sent.length, 2);
  // The source renews a token that expired when asked for the current one.
  source.current = 'second';
  await tile('c.glb');
  assert.equal(source.renewals, 0);
  assert.deepEqual(sent.slice(2), [
    ['c.glb', 'first'],
    ['c.glb', 'second'],
  ]);
});

test('a token still refused with 403s a minute after the first is renewed once', async (t) => {
  const source = tokenSource('revoked');
  const { root, sent } = await tokenTileset(t, source, (url, token) =>
    token === 'second' ? 200 : 403,
  );
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'] });
  const tiles = async () =>
    (
      await Promise.allSettled(
        ['a.glb', 'b.glb', 'c.glb'].map((url) =>
          root.getDerivedResource({ url }).fetchJson(),
        ),
      )
    ).map((result) => result.status);
  const refused = ['rejected', 'rejected', 'rejected'];
  assert.deepEqual(await tiles(), refused);
  t.mock.timers.tick(TOKEN_REFUSED_MS - 1);
  assert.deepEqual(await tiles(), refused);
  assert.equal(source.renewals, 0);
  // The server has no newer token yet: asked once, then not for a minute.
  source.next = 'revoked';
  t.mock.timers.tick(1);
  assert.deepEqual(await tiles(), refused);
  const asked = source.calls.filter((call) => call.replacing).length;
  assert.deepEqual(await tiles(), refused);
  assert.equal(source.calls.filter((call) => call.replacing).length, asked);
  source.next = 'second';
  source.renewals = 0;
  t.mock.timers.tick(TOKEN_REFUSED_MS);
  sent.length = 0;
  assert.deepEqual(await tiles(), ['fulfilled', 'fulfilled', 'fulfilled']);
  assert.equal(source.renewals, 1);
  assert.equal(sent.filter(([, token]) => token === 'second').length, 3);
});

test('a failed child under a parent waiting on it is retried after a wait that doubles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(console, 'warn', () => {});
  for (const credentials of [
    { googleApiKey: 'key' },
    { googleTokens: tokens },
    { cesiumToken: 'ion' },
  ]) {
    let frames = 0;
    const { tileset } = await loadPhotorealisticTileset(
      fakeCesium(),
      credentials,
      { budget: PHONE, requestRender: () => (frames += 1) },
    );
    const child = { _contentState: 3, children: [] };
    tileset.root.children = [{ _contentState: 3, children: [] }, child];
    const fail = () => {
      child._contentState = 5;
      tileset.tileFailed.raiseEvent({});
      tileset.tileFailed.raiseEvent({});
      // Cesium counts the failed tile as done.
      tileset.allTilesLoaded.raiseEvent();
    };
    const retriedAfter = (wait) => {
      const before = frames;
      t.mock.timers.tick(wait - 1);
      assert.equal(child._contentState, 5);
      assert.equal(frames, before);
      t.mock.timers.tick(1);
      assert.equal(child._contentState, 0);
      assert.equal(frames, before + 1);
    };
    for (const wait of [5_000, 10_000, 20_000, 40_000, 80_000, 120_000]) {
      fail();
      retriedAfter(wait);
    }
    fail();
    retriedAfter(TILE_RETRY_MAX_MS);
    // Every tile in view loaded: the next failure waits the least again.
    tileset.allTilesLoaded.raiseEvent();
    fail();
    retriedAfter(TILE_RETRY_MS);
    // Destroyed: no retry comes.
    fail();
    tileset.destroy();
    t.mock.timers.tick(TILE_RETRY_MAX_MS);
    assert.equal(child._contentState, 5);
  }
});

test('a refusal not for the token is not tried again', async (t) => {
  const source = tokenSource('first');
  const { root } = await tokenTileset(t, source, () => 404);
  await assert.rejects(root.getDerivedResource({ url: 'a.glb' }).fetchJson());
  assert.equal(source.calls.length, 1);
});

test('every Google 3D route enables flight preloading and foveated streaming without expanding budgets', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const Cesium = fakeCesium();
  await createGoogleDirectTileset(Cesium, 'direct-key', { budget: PHONE });
  const tokenTile = await createGoogleTokenTileset(Cesium, tokens, {
    budget: PHONE,
  });
  tokenTile.destroy();
  await createGoogleIonTileset(Cesium, 'ion-token', { budget: DESKTOP });
  assert.equal(Cesium.options.length, 3);
  for (const opts of Cesium.options) {
    assert.equal(opts.preloadFlightDestinations, true);
    assert.equal(opts.foveatedScreenSpaceError, true);
    assert.equal(
      opts.foveatedConeSize,
      PHOTOREAL_STREAMING_OPTIONS.foveatedConeSize,
    );
    assert.equal(
      opts.foveatedTimeDelay,
      PHOTOREAL_STREAMING_OPTIONS.foveatedTimeDelay,
    );
    assert.equal(opts.dynamicScreenSpaceError, true);
  }
  assert.equal(Cesium.options[0].cacheBytes, PHONE.cacheBytes);
  assert.equal(Cesium.options[1].cacheBytes, PHONE.cacheBytes);
  assert.equal(Cesium.options[2].cacheBytes, DESKTOP.cacheBytes);
});

test('the tiles stop the camera except while an opening plays', async () => {
  const { tileset } = await loadPhotorealisticTileset(fakeCesium(), {
    googleApiKey: 'key',
  });
  tileset.enableCollision = true;
  assert.equal(tileset.enableCollision, true);
  const release = holdOpening();
  assert.equal(tileset.enableCollision, false, 'off while the opening plays');
  release();
  assert.equal(tileset.enableCollision, true, 'back on when it ends');

  // A value set during the opening is the one it ends with.
  let playing = true;
  const other = collideAfterOpening({ enableCollision: false }, () => playing);
  other.enableCollision = true;
  assert.equal(other.enableCollision, false);
  playing = false;
  assert.equal(other.enableCollision, true);
  other.enableCollision = false;
  assert.equal(other.enableCollision, false);
});
