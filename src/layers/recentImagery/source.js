import { searchCmr } from './catalog.js';
import {
  CATALOG_DAYS,
  kindOf,
  coverageFor,
  creditFor,
  gibsTemplate,
  mergeCandidates,
  nonCrossingBoxes,
  PRODUCTS,
  tenMetreAllowed,
  validateBox,
  wvsSnapshotUrl,
  framesInView,
  timeOf,
} from './model.js';
import { channelImage } from './channels.js';
import { canShow, defaultDisplay } from './displays.js';
import { createCogClient } from './cogClient.js';
import { presenceByHalf } from './cogTiles.js';
import { searchS2Days } from './stac.js';
import { withRetry } from './retryFetch.js';

/**
 * Deadline for one half's response headers, so a day whose other half
 * answered is not held at "checking".
 */
const DEFAULT_HALF_DEADLINE_MS = 15_000;

/** Deadline of the Sentinel-2 search, so HLS and VIIRS never wait on it. */
const DEFAULT_S2_DEADLINE_MS = 10_000;
/**
 * Worldview Snapshots rejects a BBOX with west > east, so a dateline box is
 * probed as its two non-crossing halves, wider first. A plain box is its
 * one normalized half. A day has data when either half does.
 */
function requestBoxes(box) {
  return nonCrossingBoxes(box).sort(
    (a, b) => b.east - b.west - (a.east - a.west),
  );
}

/**
 * Whether a picture has an opaque pixel; true where the browser cannot tell.
 * @param {Blob} blob
 * @returns {Promise<boolean>}
 */
export async function imageHasPixels(blob) {
  if (
    typeof globalThis.createImageBitmap !== 'function' ||
    typeof globalThis.OffscreenCanvas !== 'function'
  )
    return true;
  const bitmap = await globalThis.createImageBitmap(blob);
  try {
    const canvas = new globalThis.OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) return true;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
    return false;
  } finally {
    bitmap.close?.();
  }
}

/** A response's Data-Present answer in lower case, or '' when it failed or has none. */
export const dataPresent = (response) =>
  response?.ok
    ? String(response.headers?.get?.('Data-Present') ?? '').toLowerCase()
    : '';

/**
 * One half's snapshot fetch, raced against its own deadline so a half that
 * never answers, even over a transport that ignores AbortSignal, still
 * settles. Its deadline cancels only this half and also covers `read`,
 * the work on the answer the half needs before it counts as answered. The
 * caller can cancel it at any time, including while its body is being read.
 */
function probeHalf(
  url,
  {
    fetchImpl,
    signal,
    deadlineMs,
    setTimeoutImpl,
    clearTimeoutImpl,
    read = (response) => response,
  },
) {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let timer = null;
    const finishTimeout = () => {
      if (timer !== null) clearTimeoutImpl(timer);
      timer = null;
    };
    const stop = (reason) => {
      controller.abort(reason);
      finishTimeout();
      // Settle even if the transport ignores abort.
      reject(reason);
    };
    if (signal?.aborted) {
      stop(signal.reason);
      return;
    }
    signal?.addEventListener('abort', () => stop(signal.reason), {
      once: true,
    });
    if (deadlineMs > 0)
      timer = setTimeoutImpl(
        () =>
          stop(new DOMException('Thumbnail half timed out', 'TimeoutError')),
        deadlineMs,
      );
    let promise;
    try {
      promise = Promise.resolve(fetchImpl(url, { signal: controller.signal }));
    } catch (error) {
      finishTimeout();
      reject(error);
      return;
    }
    promise.then(read).then(
      (value) => {
        finishTimeout();
        resolve(value);
      },
      (error) => {
        finishTimeout();
        reject(error);
      },
    );
  });
}

/**
 * Non-enumerable per-half evidence for the box's non-crossing halves:
 * presentBoxes lists the halves confirmed present by Worldview or S2 footprints.
 * emptyBoxes lists the halves confirmed empty. drapedParts decides what drapes.
 */
function withHalves(response, { presentBoxes, emptyBoxes }) {
  Object.defineProperties(response, {
    presentBoxes: { value: presentBoxes, configurable: true },
    emptyBoxes: { value: emptyBoxes, configurable: true },
  });
  return response;
}

/**
 * NASA and Earth Search imagery acquisition; transport and URL builders are replaceable.
 * search(query) passes maxRecords to the NASA catalogs. Host sources must
 * honour maxRecords (the maximum per collection) so Context's background read
 * can stop after one CMR page per collection.
 * Thumbnail responses must expose Data-Present: true for image admission, or
 * false for confirmed empty coverage, including injected getThumbnail sources.
 * acquire() registers a consumer and returns its release. The worker this source
 * created stops at the last release and starts again on the next request.
 * The COG worker fetches Sentinel-2 previews and COG ranges straight from the
 * public `sentinel-cogs` bucket. These reads use the worker's own fetch
 * independently of `fetchImpl` and `stacFetchImpl`. The default fetches here
 * and in the worker ask again when a host says it is busy (retryFetch.js);
 * injected ones are used as given. `preconnect(origin)` is
 * called with that bucket's origin as a Sentinel-2 search starts, so the
 * connection is open when the first scene is read.
 * getThumbnail also sets presentBoxes and emptyBoxes (see withHalves),
 * also on the error it throws when another half was confirmed empty.
 * Without per-half evidence the renderer drapes every side of an HLS
 * dateline box and no side of a VIIRS one.
 */
export function createRecentImagerySource({
  fetchImpl = withRetry((...args) => globalThis.fetch(...args)),
  thumbnailUrl = wvsSnapshotUrl,
  halfDeadlineMs = DEFAULT_HALF_DEADLINE_MS,
  s2DeadlineMs = DEFAULT_S2_DEADLINE_MS,
  setTimeoutImpl = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutImpl = (id) => globalThis.clearTimeout(id),
  cog: suppliedCog,
  stacFetchImpl = withRetry((...args) => globalThis.fetch(...args)),
  preconnect = () => {},
  recolour = channelImage,
  hasPixels = imageHasPixels,
} = {}) {
  const cog = suppliedCog === undefined ? createCogClient() : suppliedCog;
  /**
   * A thumbnail in its kind's default look when that is a channel recipe
   * (grey radar); the served picture when redrawing fails.
   */
  async function inDefaultLook(candidate, response) {
    const display = defaultDisplay(kindOf(candidate.product));
    if (
      display?.recipe.type !== 'channels' ||
      !canShow(display, candidate.product) ||
      dataPresent(response) !== 'true'
    )
      return response;
    const served = await response.blob();
    let body = served;
    try {
      body = await recolour(served, display.recipe.expr);
    } catch (error) {
      console.warn('[RecentImagery] thumbnail recolour failed:', error);
    }
    return withHalves(
      new Response(body, {
        status: response.status,
        headers: response.headers,
      }),
      { presentBoxes: response.presentBoxes, emptyBoxes: response.emptyBoxes },
    );
  }
  /**
   * A WMS server sends no Data-Present answer: a picture with an opaque
   * pixel has data, a clear one has none, and a failed answer says neither.
   */
  async function withPresence(candidate, response) {
    if (!PRODUCTS[candidate?.product]?.wms || !response?.ok) return response;
    const blob = await response.blob();
    let present = null;
    try {
      present = Boolean(await hasPixels(blob));
    } catch (error) {
      console.warn('[RecentImagery] thumbnail pixel check failed:', error);
    }
    const headers = new Headers(response.headers);
    if (present !== null) headers.set('Data-Present', String(present));
    return new Response(blob, { status: response.status, headers });
  }
  let users = 0;
  return {
    acquire() {
      users += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        users -= 1;
        if (users === 0 && suppliedCog === undefined) cog.close();
      };
    },
    credit: 'NASA GIBS',
    creditFor,
    /** The COG worker client the renderer drapes Sentinel-2 through. */
    cog,
    /**
     * HLS, VIIRS and daily-mosaic candidates plus, when `s2` is on, Sentinel-2 10 m ones
     * for boxes within the 10 m limit. A failed or timed-out Sentinel-2
     * search is an error entry. s2Cutoff is the day on or before which a cap,
     * failure or timeout may have left days out, or null. onEarly receives the
     * NASA days first when Sentinel-2 is still searching. Pass nasa: false to
     * skip the NASA catalogs, s2MaxItems to cap the Sentinel-2 read, and
     * preconnect: false when no file will be read from it.
     */
    async search({
      box,
      days = CATALOG_DAYS,
      now = new Date(),
      signal,
      s2: wantS2 = true,
      nasa: wantNasa = true,
      maxRecords,
      s2MaxItems,
      preconnect: wantPreconnect = true,
      onEarly,
      products,
    } = {}) {
      const validated = validateBox(box);
      // Only these products when given (a kind's own); else Core's optical
      // ones as `s2` and `nasa` say.
      const listed = Array.isArray(products) ? products : null;
      const cmrProducts = listed
        ? listed.filter((key) => PRODUCTS[key]?.cmrCollection)
        : ['S30', 'L30'];
      // Daily mosaics have no catalog: their days are listed, not searched.
      // Of geostationary frames, only the satellite nearest the box.
      const overview = listed
        ? framesInView(
            listed.filter(
              (key) => PRODUCTS[key]?.overview && !PRODUCTS[key]?.cmrCollection,
            ),
            box,
          )
        : true;
      const searchS2 =
        wantS2 &&
        (!listed || listed.includes('S2')) &&
        validated.ok &&
        tenMetreAllowed(validated.box) &&
        Number.isFinite(new Date(now).getTime());
      const searchNasa =
        Boolean(wantNasa) &&
        (cmrProducts.length > 0 || overview === true || overview.length > 0);
      if (searchS2 && wantPreconnect)
        try {
          preconnect(PRODUCTS.S2.stac.assetOrigin);
        } catch {
          // Only a head start; the reads connect on their own.
        }
      const s2 = searchS2
        ? searchS2Days({
            box: validated.box,
            days,
            now,
            fetchImpl: stacFetchImpl,
            signal,
            deadlineMs: s2DeadlineMs,
            maxItems: s2MaxItems,
            setTimeoutImpl,
            clearTimeoutImpl,
          })
        : null;
      let s2Pending = Boolean(s2);
      const settled = () => {
        s2Pending = false;
      };
      s2?.then(settled, settled);
      const found = searchNasa
        ? await searchCmr({
            products: cmrProducts,
            overview,
            box,
            days,
            now,
            signal,
            fetchImpl,
            maxRecords,
          })
        : { candidates: [], truncated: false, errors: [] };
      if (!s2) return found;
      signal?.throwIfAborted();
      if (searchNasa && s2Pending && typeof onEarly === 'function')
        onEarly(found);
      const stac = await s2;
      const candidates = stac.candidates.map((c) => ({
        ...c,
        coverage: coverageFor(c, validated.box),
      }));
      return {
        candidates: mergeCandidates([found.candidates, candidates]),
        truncated: found.truncated,
        truncatedProducts: found.truncatedProducts,
        s2Cutoff: stac.cutoff,
        errors: stac.error
          ? [...found.errors, { product: 'S2', message: stac.error }]
          : found.errors,
      };
    },
    /**
     * Cloud over the box for a 10 m day, from its scenes' classification
     * files: `{ cloudPct, snowPct, validPx, mask }` (null shares with no
     * valid point; `mask` is the grid of cloud cells, see cloudMask).
     */
    async measureCloud(candidate, box, { signal } = {}) {
      signal?.throwIfAborted();
      if (!PRODUCTS[candidate?.product]?.cog)
        throw new Error('Cloud over the box is measured for 10 m days only');
      const { result } = await cog.cloud(
        { box, scenes: candidate.granules },
        signal,
      );
      return result;
    },
    async getThumbnail(candidate, box, { size = 256, signal } = {}) {
      signal?.throwIfAborted();
      const halves = requestBoxes(box);
      if (PRODUCTS[candidate?.product]?.cog) {
        // Sentinel-2: the scenes' own previews, drawn by the COG worker. The
        // footprints say which halves of the box have data.
        const evidence = presenceByHalf(candidate.granules ?? [], halves);
        if (!evidence.presentBoxes.length)
          return withHalves(
            new Response(null, { headers: { 'Data-Present': 'false' } }),
            evidence,
          );
        const { bytes } = await cog.thumbnail(
          { box, scenes: candidate.granules, size },
          signal,
        );
        return withHalves(
          new Response(
            bytes ? new Blob([bytes], { type: 'image/png' }) : null,
            { headers: { 'Data-Present': bytes ? 'true' : 'false' } },
          ),
          evidence,
        );
      }
      const deadlineMs = halves.length > 1 ? halfDeadlineMs : 0;
      const results = await Promise.allSettled(
        halves.map((half) =>
          probeHalf(
            thumbnailUrl({
              product: candidate.product,
              day: timeOf(candidate, candidate.probeMinute),
              box: half,
              width: size,
              height: size,
            }),
            {
              fetchImpl,
              signal,
              deadlineMs,
              setTimeoutImpl,
              clearTimeoutImpl,
              read: (response) => withPresence(candidate, response),
            },
          ),
        ),
      );
      signal?.throwIfAborted();
      // Per half, its Data-Present answer or null when it did not answer.
      const answers = results.map((result) =>
        result.status === 'fulfilled' ? dataPresent(result.value) : null,
      );
      const halvesWhere = (value) =>
        halves.filter((_, i) => answers[i] === value);
      // A missing answer is an error unless another half proved data. The
      // error keeps a half confirmed empty (see withHalves).
      const failure = results.find((result) => result.status === 'rejected');
      if (failure && !answers.includes('true')) {
        const emptyBoxes = halvesWhere('false');
        if (Object.isExtensible(failure.reason))
          withHalves(
            failure.reason,
            emptyBoxes.length
              ? { presentBoxes: [], emptyBoxes }
              : { presentBoxes: null, emptyBoxes: null },
          );
        throw failure.reason;
      }
      // Show the first half with data (the wider wins a tie), else the first
      // not confirmed empty, so an unreadable answer is never called empty.
      // Every half answered here unless one proved data.
      let shown = answers.indexOf('true');
      if (shown < 0) shown = answers.findIndex((answer) => answer !== 'false');
      if (shown < 0) shown = 0;
      return inDefaultLook(
        candidate,
        withHalves(results[shown].value, {
          presentBoxes: halvesWhere('true'),
          emptyBoxes: halvesWhere('false'),
        }),
      );
    },
    getTileTemplate: (product, day, layer, level) =>
      gibsTemplate(product, day, layer, level),
  };
}
