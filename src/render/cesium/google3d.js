/**
 * @module render/cesium/google3d
 * @description Google Photorealistic 3D Tiles for the Cesium renderer, by
 * the routes `selectMapStartupRoute` (`src/maps/startupRoute.js`) names.
 */
import { ionRequestOptions } from '../../sources/serverKeys.js';
import { unloadFailedTiles } from './internals.js';
import { attachTileTreePruning } from './photorealTilePruning.js';
import { openingPlaying } from '../../app/openingState.js';

export { selectMapStartupRoute } from '../../maps/startupRoute.js';

const clean = (value) => String(value || '').trim();

const MIB = 1024 * 1024;

/**
 * Whether a device is short of memory: a phone or tablet (touch only), or
 * one reporting 4 GB of memory or less.
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 * @returns {boolean}
 */
export function isConstrainedMemoryClass({
  touchOnly = false,
  deviceMemory,
} = {}) {
  return (
    Boolean(touchOnly) || (Number.isFinite(deviceMemory) && deviceMemory <= 4)
  );
}

/**
 * The photorealistic tileset's memory budget for a device. Desktops keep
 * the cache Cesium's Google helper sets (1536 MiB, 1024 MiB over it while
 * tiles in view need it). Phones and tablets (touch only: a coarse pointer
 * and no fine one) and devices reporting 4 GB of memory or less get 160 MiB
 * and 32 MiB over (192 MiB ceiling): iOS Safari closes a tab at around 0.5
 * to 1.5 GB, and the desktop cache grows past that as the view moves from
 * city to city, while a street-level view still draws at full detail within
 * the smaller one.
 *
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 *   `deviceMemory` is `navigator.deviceMemory` in GB, where the browser
 *   reports it.
 * @returns {{cacheBytes: number, maximumCacheOverflowBytes: number}}
 */
export function photorealCacheBudget(device = {}) {
  return isConstrainedMemoryClass(device)
    ? { cacheBytes: 160 * MIB, maximumCacheOverflowBytes: 32 * MIB }
    : { cacheBytes: 1536 * MIB, maximumCacheOverflowBytes: 1024 * MIB };
}

/**
 * What `photorealCacheBudget` reads of this browser: touch only as the
 * quality port's probe takes it, and the memory the browser reports.
 * @returns {{touchOnly: boolean, deviceMemory?: number}}
 */
export function browserMemoryClass() {
  const media = (query) => globalThis.matchMedia?.(query).matches === true;
  return {
    touchOnly: media('(pointer: coarse)') && !media('(any-pointer: fine)'),
    deviceMemory: globalThis.navigator?.deviceMemory,
  };
}

const browserBudget = () => photorealCacheBudget(browserMemoryClass());
const browserStreaming = () => photorealStreamingOptions(browserMemoryClass());

/** The wait before failed tiles are asked for again, doubled up to the most. */
export const TILE_RETRY_MS = 5_000;
export const TILE_RETRY_MAX_MS = 120_000;

/**
 * Ask again for tiles that failed to load. Cesium never does, and draws a
 * tile's children only once all of them have loaded, so one tile Google
 * refused (a 403 or 429 in a burst of requests) would keep its area coarse
 * until the page is reloaded. The wait doubles while tiles keep failing and
 * starts over once every tile in view has loaded.
 *
 * @param {object} tileset Cesium3DTileset.
 * @param {() => void} [requestRender] Draws a frame, in which Cesium asks for
 *   the tiles in view; a still scene draws none by itself.
 */
function retryFailedTiles(tileset, requestRender) {
  let wait = TILE_RETRY_MS;
  let timer = null;
  tileset.tileFailed.addEventListener(() => {
    timer ??= setTimeout(() => {
      timer = null;
      wait = Math.min(wait * 2, TILE_RETRY_MAX_MS);
      const count = unloadFailedTiles(tileset);
      console.warn(`[Google 3D] Asking again for ${count} failed tiles`);
      requestRender?.();
    }, wait);
  });
  // Cesium counts a failed tile as done: with a retry due, not all loaded.
  tileset.allTilesLoaded.addEventListener(() => {
    if (timer === null) wait = TILE_RETRY_MS;
  });
  const destroy = tileset.destroy;
  tileset.destroy = function () {
    clearTimeout(timer);
    return destroy.call(this);
  };
}

/**
 * Streaming options shared by every Google Photorealistic 3D Tiles route so
 * Cesium prefetches flight destinations while airborne on desktop and
 * prioritizes screen-center building detail without expanding device memory
 * budgets.
 */
export const PHOTOREAL_STREAMING_OPTIONS = Object.freeze({
  preloadFlightDestinations: true,
  foveatedScreenSpaceError: true,
  foveatedConeSize: 0.35,
  foveatedTimeDelay: 0.15,
  dynamicScreenSpaceError: true,
});

/**
 * Streaming options for a device memory class. Constrained devices (touch-only
 * or <= 4 GB memory) disable `preloadFlightDestinations` so camera flights do
 * not prefetch a second city's 3D Tiles into memory while already in flight.
 *
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 */
export function photorealStreamingOptions(device = {}) {
  return {
    ...PHOTOREAL_STREAMING_OPTIONS,
    preloadFlightDestinations: !isConstrainedMemoryClass(device),
  };
}

/**
 * Load Google Photorealistic 3D Tiles through direct Google access when
 * configured, otherwise through Cesium ion's hosted Google asset. Direct
 * access uses a browser key, or else short-lived tokens from the app's
 * server (see googleTokens.js). If direct access fails and an ion token is
 * available, ion is the recovery path.
 *
 * Every route caches tiles within `photorealCacheBudget` for this device,
 * asks again for tiles that failed (`retryFailedTiles`), and drops nested
 * tilesets nothing has used for a while from the tile tree
 * (`photorealTilePruning.js`), which Cesium otherwise keeps for good.
 *
 * @param {object} Cesium
 * @param {{googleApiKey?: string, cesiumToken?: string, googleTokens?: {token: Function}|null}} credentials
 * @param {{budget?: {cacheBytes: number, maximumCacheOverflowBytes: number},
 *   streaming?: object,
 *   requestRender?: () => void}} [options]
 *   `budget` and `streaming` default to this browser's; tests pass their own.
 *   `requestRender` draws a frame of the scene the tileset is added to.
 * @returns {Promise<{tileset: object|null, route: 'google-direct'|'google-token'|'google-ion'|'osm', errors: Error[]}>}
 */
export async function loadPhotorealisticTileset(
  Cesium,
  { googleApiKey = '', cesiumToken = '', googleTokens = null } = {},
  {
    budget = browserBudget(),
    streaming = browserStreaming(),
    requestRender,
  } = {},
) {
  const googleKey = clean(googleApiKey);
  const ionToken = clean(cesiumToken);
  const errors = [];

  const attempts = [];
  if (googleKey)
    attempts.push({
      route: 'google-direct',
      create: () =>
        createGoogleDirectTileset(Cesium, googleKey, { budget, streaming }),
    });
  else if (googleTokens)
    attempts.push({
      route: 'google-token',
      create: () =>
        createGoogleTokenTileset(Cesium, googleTokens, { budget, streaming }),
    });
  if (ionToken)
    attempts.push({
      route: 'google-ion',
      create: () =>
        createGoogleIonTileset(Cesium, ionToken, { budget, streaming }),
    });

  for (const attempt of attempts) {
    try {
      const tileset = await attempt.create();
      retryFailedTiles(tileset, requestRender);
      attachTileTreePruning(tileset);
      collideAfterOpening(tileset);
      return { tileset, route: attempt.route, errors };
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
  }

  return { tileset: null, route: 'osm', errors };
}

/**
 * The tiles keep the camera out of buildings (`enableCollision`), but not
 * while an opening plays: Cesium then finds the height under the camera on
 * every frame it moves by reading tile geometry back from the GPU, ~150 ms
 * over a one-second flight from orbit, where there is nothing to hit. The
 * property reads false while it plays and what was last set otherwise, so a
 * caller that sets it during the opening (annotations) still gets its value.
 */
export function collideAfterOpening(tileset, playing = openingPlaying) {
  let wanted = tileset.enableCollision === true;
  Object.defineProperty(tileset, 'enableCollision', {
    configurable: true,
    enumerable: true,
    get: () => wanted && !playing(),
    set: (value) => {
      wanted = value === true;
    },
  });
  return tileset;
}

/** Pass credentials to the source instead of changing SDK-wide defaults. */
export function createGoogleDirectTileset(
  Cesium,
  key,
  { budget = browserBudget(), streaming = browserStreaming() } = {},
) {
  key = clean(key);
  if (!key) throw new Error('Google 3D requires an explicit browser key');
  // Tiles keep drawing their own texture while draped weather loads, and
  // clamped marks land on them, as on the token routes' tiles.
  return Cesium.createGooglePhotorealistic3DTileset(
    { key, onlyUsingWithGoogleGeocoder: true },
    {
      ...streaming,
      ...budget,
      asynchronouslyLoadImagery: true,
      enableCollision: true,
      showCreditsOnScreen: true,
    },
  );
}

/** How often the token route asks its source for the current token. */
export const TOKEN_REFRESH_MS = 15_000;

/** How long a token may be refused with 403s before a new one is asked for. */
export const TOKEN_REFUSED_MS = 60_000;

/**
 * A `Resource` class whose requests carry the bearer token `auth.token`
 * holds when each request is sent.
 *
 * Cesium copies a resource's `headers` into every clone and derived
 * resource (`Resource.prototype.clone`, `getDerivedResource`), and Google's
 * tileset is many nested tileset files, each the base resource of its own
 * subtree: a token written into `headers` stays in every copy after it
 * expires. Here `headers` is an accessor that keeps every other header but
 * reads `Authorization` from `auth` whenever Cesium reads it, which it does
 * as each request is sent (`Resource.prototype._makeRequest`), and `clone`,
 * which Cesium's own `clone` and `getDerivedResource` go through, makes
 * copies of this class, so every resource in the tree reads the one token.
 * Each read is remembered as the token the resource last sent, so a refusal
 * names the token it refused.
 */
function bearerResourceClass(Resource, auth) {
  return class BearerResource extends Resource {
    get headers() {
      this._sentToken = auth.token;
      return { ...this._otherHeaders, Authorization: `Bearer ${auth.token}` };
    }

    set headers(value) {
      this._otherHeaders = Object.fromEntries(
        Object.entries(value ?? {}).filter(
          ([name]) => name.toLowerCase() !== 'authorization',
        ),
      );
    }

    clone(result) {
      result ??= new BearerResource({
        url: this.url,
        parseUrl: false,
        credits: this.credits?.slice(),
      });
      return super.clone(result);
    }
  };
}

/**
 * Google 3D with short-lived tokens instead of a key. Every tile request,
 * in every nested tileset, carries the current token as a header (see
 * `bearerResourceClass`). The token is asked of the source every
 * `TOKEN_REFRESH_MS`, and the source renews it a minute before it expires,
 * so requests take up a renewed token before the old one is refused; the
 * timer stops when the tileset is destroyed. A tile refused for an expired
 * token all the same (a background tab's timers run late) renews it, once
 * for all the requests that sent it, and is tried once more. Google answers
 * 403 both for an expired token and when it refuses a valid one, so a 403
 * only takes the source's current token, which is a new one if that expired,
 * and leaves the tile to `retryFailedTiles`. A token still refused
 * `TOKEN_REFUSED_MS` after its first 403 is renewed as for a 401: it may be
 * revoked, or expired while this computer's clock runs behind.
 */
export async function createGoogleTokenTileset(
  Cesium,
  tokens,
  { budget = browserBudget(), streaming = browserStreaming() } = {},
) {
  const first = await tokens.token();
  if (!first) throw new Error('Google 3D tokens are not offered');
  const auth = { token: first };
  const take = (token) => {
    if (token) auth.token = token;
    return auth.token;
  };
  const refresh = setInterval(() => {
    tokens.token().then(take, () => {});
  }, TOKEN_REFRESH_MS);
  // The token last refused with a 403, and since when.
  const refused = { token: null, since: 0 };
  const BearerResource = bearerResourceClass(Cesium.Resource, auth);
  const credit = Cesium.GoogleMaps.getDefaultCredit?.();
  const resource = new BearerResource({
    url: `${Cesium.GoogleMaps.mapTilesApiEndpoint}v1/3dtiles/root.json`,
    credits: credit ? [credit] : undefined,
    retryAttempts: 1,
    async retryCallback(failed, error) {
      if (![401, 403].includes(error?.statusCode)) return false;
      const sent = failed._sentToken;
      // Another refusal or the timer has renewed it already.
      if (sent !== auth.token) return true;
      if (error.statusCode === 403 && refused.token !== sent)
        Object.assign(refused, { token: sent, since: Date.now() });
      const renew =
        error.statusCode === 401 ||
        Date.now() - refused.since >= TOKEN_REFUSED_MS;
      const renewed = take(
        await (renew ? tokens.token({ replacing: sent }) : tokens.token()),
      );
      // Given the same token again, wait as long before the next renewal.
      if (renew) refused.since = Date.now();
      return renewed !== sent;
    },
  });
  let tileset;
  try {
    // The settings the key route gives Cesium's Google helper.
    tileset = await Cesium.Cesium3DTileset.fromUrl(resource, {
      ...streaming,
      ...budget,
      enableCollision: true,
      // Tiles keep drawing their own texture while draped weather loads.
      asynchronouslyLoadImagery: true,
      showCreditsOnScreen: true,
    });
  } catch (error) {
    clearInterval(refresh);
    throw error;
  }
  const destroy = tileset.destroy;
  tileset.destroy = function () {
    clearInterval(refresh);
    return destroy.call(this);
  };
  return tileset;
}

export async function createGoogleIonTileset(
  Cesium,
  accessToken,
  { signal, budget = browserBudget(), streaming = browserStreaming() } = {},
) {
  accessToken = clean(accessToken);
  if (!accessToken)
    throw new Error('Google 3D through ion requires an explicit token');
  signal?.throwIfAborted();
  const resource = await Cesium.IonResource.fromAssetId(
    2275207,
    ionRequestOptions(accessToken),
  );
  signal?.throwIfAborted();
  // The settings the key route gives Cesium's Google helper.
  return Cesium.Cesium3DTileset.fromUrl(resource, {
    ...streaming,
    ...budget,
    enableCollision: true,
    // Tiles keep drawing their own texture while draped weather loads.
    asynchronouslyLoadImagery: true,
    showCreditsOnScreen: true,
  });
}
