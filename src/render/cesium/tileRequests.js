/**
 * @module render/cesium/tileRequests
 * @description Admission hooks for an imagery provider's tile requests.
 *
 * A layer that rations its tiles (a request budget, readiness accounting,
 * dropping a frame that is no longer shown) states that policy as a hook
 * instead of replacing the provider's `requestImage`. The provider itself is
 * left untouched: the returned provider delegates everything to it through
 * its prototype and routes only tile requests, and optionally the credit,
 * through the hook.
 *
 * Fields Cesium writes onto a provider land on the returned one, so a
 * provider that reads such a field itself (a time-dynamic WMTS provider's
 * `_reload`) is not suited; the URL-template and raster providers that use
 * hooks today read none.
 *
 * It also runs a tile's own fetch through Cesium's request scheduler
 * (`scheduleFetch`), for imagery and terrain alike, and marks the
 * look-ahead's pre-load requests (`lookAheadRequest`).
 */
import * as Cesium from 'cesium';

const lookAheads = new WeakSet();

/**
 * A request that only pre-loads a tile: throttled at the lowest priority,
 * so Cesium's request scheduler declines it before any tile on screen.
 */
export function lookAheadRequest() {
  const request = new Cesium.Request({
    throttle: true,
    throttleByServer: true,
    priority: Number.MAX_VALUE,
    type: Cesium.RequestType.IMAGERY,
  });
  lookAheads.add(request);
  return request;
}

/** Whether `request` came from {@link lookAheadRequest}. */
export const isLookAhead = (request) => lookAheads.has(request);

/** Cesium's server key of each URL's scheme and host, looked up once. */
const serverKeys = new Map();

/**
 * `url`'s server key as Cesium's scheduler reckons it, cached by the part
 * of the URL that holds its scheme and host. Cesium counts a server's
 * requests only once `getServerKey` has registered it (and forgets them all
 * on a reset): a cached key it does not count is looked up again.
 */
function serverKeyOf(url) {
  const start = url.indexOf('//') + 2;
  let end = url.length;
  for (const stop of ['/', '?', '#']) {
    const at = url.indexOf(stop, start);
    if (at >= 0 && at < end) end = at;
  }
  const origin = url.slice(0, end);
  let key = serverKeys.get(origin);
  // Uncounted only: a count is never below -Infinity, an unknown one is NaN.
  if (
    key === undefined ||
    !Cesium.RequestScheduler.serverHasOpenSlots(key, -Infinity)
  ) {
    key = Cesium.RequestScheduler.getServerKey(url);
    serverKeys.set(origin, key);
  }
  return key;
}

/**
 * Whether Cesium's request scheduler declines `request` for `url` now, its
 * server's slots all taken: the scheduler's own first check, made here
 * before anything is built for a request it would refuse. Cesium asks again
 * for every tile it waits on each frame, on a new request each time, and
 * while tiles load most are refused. A `data:` or `blob:` URL, which Cesium
 * runs without asking a server, never is.
 * @param {object} request Cesium `Request`.
 * @param {string} url
 */
export function serverFull(request, url) {
  if (
    !Cesium.RequestScheduler.throttleRequests ||
    request.throttleByServer !== true ||
    /^(data|blob):/i.test(url)
  )
    return false;
  // The key Cesium would give it, given now.
  request.serverKey ??= serverKeyOf(url);
  return !Cesium.RequestScheduler.serverHasOpenSlots(request.serverKey);
}

/**
 * Runs `run(controller)` as `request`'s fetch of `url` through Cesium's
 * request scheduler: it holds one of the server's slots until it settles,
 * and cancelling the request aborts `controller` (made as the fetch
 * starts). Undefined when the scheduler declines it, or would
 * (`serverFull`); the caller asks again on a later frame.
 * @param {object} request Cesium `Request`.
 * @param {string} url
 * @param {(controller: AbortController) => Promise<any>} run
 * @returns {Promise<any>|undefined}
 */
export function scheduleFetch(request, url, run) {
  if (
    request.state === Cesium.RequestState.ISSUED ||
    request.state === Cesium.RequestState.ACTIVE
  )
    throw new Cesium.RuntimeError('The request is already being fetched.');
  if (serverFull(request, url)) return undefined;
  // Cesium cancels a request not yet started too: nothing to abort then.
  let controller = null;
  request.url = url;
  request.state = Cesium.RequestState.UNISSUED;
  request.deferred = undefined;
  request.cancelFunction = () => controller?.abort();
  request.requestFunction = () => {
    controller = new AbortController();
    return run(controller);
  };
  const promise = Cesium.RequestScheduler.request(request);
  if (!promise) return undefined;
  return promise.finally(() => {
    request.cancelFunction = undefined;
  });
}

/**
 * @typedef {object} TileRequest
 * @property {number} x
 * @property {number} y
 * @property {number} level
 * @property {object} [request] Cesium `Request`, when Cesium passed one.
 */

/**
 * @param {object} provider A Cesium imagery provider (or one built by the app).
 * @param {object} hooks
 * @param {(tile: TileRequest, issue: () => Promise<any>|undefined) => Promise<any>|undefined} [hooks.requestImage]
 *   Decides each request. `issue()` asks the provider; returning `undefined`
 *   defers the tile, and Cesium asks again on a later frame.
 * @param {() => object} [hooks.credit] The credit Cesium shows for the layer,
 *   read every frame, so it can change without restaging the imagery.
 * @returns {object} A provider to hand to `ImageryLayer`.
 */
export function withTileRequestHook(provider, { requestImage, credit } = {}) {
  const hooked = Object.create(provider);
  if (requestImage)
    hooked.requestImage = (x, y, level, request) =>
      requestImage({ x, y, level, request }, () =>
        provider.requestImage(x, y, level, request),
      );
  if (credit)
    Object.defineProperty(hooked, 'credit', {
      configurable: true,
      enumerable: true,
      get: credit,
    });
  return hooked;
}
