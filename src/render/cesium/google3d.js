/**
 * @module render/cesium/google3d
 * @description Google Photorealistic 3D Tiles for the Cesium renderer, by
 * the routes `selectMapStartupRoute` (`src/maps/startupRoute.js`) names.
 */
export { selectMapStartupRoute } from '../../maps/startupRoute.js';

const clean = (value) => String(value || '').trim();

const MIB = 1024 * 1024;

/**
 * The photorealistic tileset's memory budget for a device. Desktops keep
 * the cache Cesium's Google helper sets (1536 MiB, 1024 MiB over it while
 * tiles in view need it). Phones and tablets (touch only: a coarse pointer
 * and no fine one) and devices reporting 4 GB of memory or less get 384 MiB
 * and 128 MiB over: iOS Safari closes a tab at around 0.5 to 1.5 GB, and
 * the desktop cache grows past that as the view moves from city to city,
 * while a street-level view still draws at full detail within the smaller
 * one.
 *
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 *   `deviceMemory` is `navigator.deviceMemory` in GB, where the browser
 *   reports it.
 * @returns {{cacheBytes: number, maximumCacheOverflowBytes: number}}
 */
export function photorealCacheBudget({ touchOnly = false, deviceMemory } = {}) {
  const lowMemory = Number.isFinite(deviceMemory) && deviceMemory <= 4;
  return touchOnly || lowMemory
    ? { cacheBytes: 384 * MIB, maximumCacheOverflowBytes: 128 * MIB }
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

/**
 * Load Google Photorealistic 3D Tiles through direct Google access when
 * configured, otherwise through Cesium ion's hosted Google asset. Direct
 * access uses a browser key, or else short-lived tokens from the app's
 * server (see googleTokens.js). If direct access fails and an ion token is
 * available, ion is the recovery path.
 *
 * Every route caches tiles within `photorealCacheBudget` for this device.
 *
 * @param {object} Cesium
 * @param {{googleApiKey?: string, cesiumToken?: string, googleTokens?: {token: Function}|null}} credentials
 * @param {{budget?: {cacheBytes: number, maximumCacheOverflowBytes: number}}} [options]
 *   `budget` defaults to this browser's; tests pass their own.
 * @returns {Promise<{tileset: object|null, route: 'google-direct'|'google-token'|'google-ion'|'osm', errors: Error[]}>}
 */
export async function loadPhotorealisticTileset(
  Cesium,
  { googleApiKey = '', cesiumToken = '', googleTokens = null } = {},
  { budget = browserBudget() } = {},
) {
  const googleKey = clean(googleApiKey);
  const ionToken = clean(cesiumToken);
  const errors = [];

  const attempts = [];
  if (googleKey)
    attempts.push({
      route: 'google-direct',
      create: () => createGoogleDirectTileset(Cesium, googleKey, { budget }),
    });
  else if (googleTokens)
    attempts.push({
      route: 'google-token',
      create: () => createGoogleTokenTileset(Cesium, googleTokens, { budget }),
    });
  if (ionToken)
    attempts.push({
      route: 'google-ion',
      create: () => createGoogleIonTileset(Cesium, ionToken, { budget }),
    });

  for (const attempt of attempts) {
    try {
      const tileset = await attempt.create();
      return { tileset, route: attempt.route, errors };
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
  }

  return { tileset: null, route: 'osm', errors };
}

/** Pass credentials to the source instead of changing SDK-wide defaults. */
export function createGoogleDirectTileset(
  Cesium,
  key,
  { budget = browserBudget() } = {},
) {
  key = clean(key);
  if (!key) throw new Error('Google 3D requires an explicit browser key');
  // Tiles keep drawing their own texture while draped weather loads, and
  // clamped marks land on them, as on the token routes' tiles.
  return Cesium.createGooglePhotorealistic3DTileset(
    { key, onlyUsingWithGoogleGeocoder: true },
    {
      ...budget,
      asynchronouslyLoadImagery: true,
      enableCollision: true,
      showCreditsOnScreen: true,
    },
  );
}

/** How often the token route asks its source for the current token. */
export const TOKEN_REFRESH_MS = 15_000;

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
 * for all the requests that sent it, and is tried once more.
 */
export async function createGoogleTokenTileset(
  Cesium,
  tokens,
  { budget = browserBudget() } = {},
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
      const renewed = take(await tokens.token({ replacing: sent }));
      return renewed !== sent;
    },
  });
  let tileset;
  try {
    // The settings the key route gives Cesium's Google helper.
    tileset = await Cesium.Cesium3DTileset.fromUrl(resource, {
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
  { signal, budget = browserBudget() } = {},
) {
  accessToken = clean(accessToken);
  if (!accessToken)
    throw new Error('Google 3D through ion requires an explicit token');
  signal?.throwIfAborted();
  const resource = await Cesium.IonResource.fromAssetId(2275207, {
    accessToken,
  });
  signal?.throwIfAborted();
  // The settings the key route gives Cesium's Google helper.
  return Cesium.Cesium3DTileset.fromUrl(resource, {
    ...budget,
    enableCollision: true,
    // Tiles keep drawing their own texture while draped weather loads.
    asynchronouslyLoadImagery: true,
    showCreditsOnScreen: true,
  });
}
