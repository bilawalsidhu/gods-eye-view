/**
 * Context's Recent Imagery row: whether the view has a clear 10 m or 30 m
 * day in the layer's recent window, read while Context shows the view and
 * the layer is off. The row only offers the layer; a tap on it is what turns
 * it on.
 * @module ui/viewImagery
 */
import { createLru } from '../data/lru.js';
import {
  boxFromDegrees,
  boxKey,
  lonSpanDeg,
  tenMetreAllowed,
  validateBox,
} from '../layers/recentImagery/model.js';

/** Regional (3) down to District (6) on the shared zoom ladder (data/viewBands.js). */
const MIN_BAND = 3;
/** The first grid tried has 8 to 16 cells across the view's larger side. */
const GRID_CELLS = 8;
/** Cells finer than the share-link quantum (quantizeBox, 1e-5°) share nothing. */
const MIN_STEP_DEG = 1e-5;
/** Views whose answer is kept, the least recently used dropped first. */
export const VIEW_IMAGERY_CACHE_SIZE = 32;
/** How long an answer is kept: new passes land through the day. */
export const VIEW_IMAGERY_CACHE_MS = 30 * 60_000;

/**
 * The view's box when the row may read it: regional framing or closer
 * (bands 3-6), a ground footprint, and a box the layer accepts (its size
 * limit). Null otherwise.
 * @param {{ rect?: object, groundFootprint?: boolean } | null} view
 * @param {{ band?: number, globe?: boolean } | null} tier
 * @returns {object | null}
 */
export function viewImageryBox(view, tier) {
  if (!view?.rect || view.groundFootprint === false) return null;
  if (!tier || tier.globe || !(tier.band >= MIN_BAND)) return null;
  const result = validateBox(boxFromDegrees(view.rect));
  return result.ok ? result.box : null;
}

/**
 * The box the catalog is asked about: the view snapped outward to a
 * power-of-two degree grid, 1/16 to 1/8 of its larger side, so a small pan
 * keeps the same query. A finer grid when that box exceeds the layer's
 * limit, or the 10 m limit the view is within (Sentinel-2 is searched only
 * within it); the view itself when every grid does.
 * @param {object} box A valid degrees box.
 * @returns {object}
 */
export function imageryQueryBox(box) {
  const tenMetre = tenMetreAllowed(box);
  const span = Math.max(lonSpanDeg(box.west, box.east), box.north - box.south);
  for (
    let step = 2 ** Math.floor(Math.log2(span / GRID_CELLS));
    step >= MIN_STEP_DEG;
    step /= 2
  ) {
    const result = validateBox({
      west: Math.floor(box.west / step) * step,
      south: Math.floor(box.south / step) * step,
      east: Math.ceil(box.east / step) * step,
      north: Math.ceil(box.north / step) * step,
    });
    if (result.ok && (!tenMetre || tenMetreAllowed(result.box)))
      return result.box;
  }
  return box;
}

/**
 * Own the row's catalog reads for one Context bridge. `update` takes the
 * live inputs; `publish` gets the view's clear day `{ day, resolutionM }`,
 * else null (unknown, none, failed, moving or not shown).
 * @param {object} options
 * @param {(box: object, options: { signal: AbortSignal }) => Promise<object | null>} options.search
 *   The layer's catalog read for a query box (`readClearDays`).
 * @param {(answer: object | null, view: object) => ({ day: string, resolutionM: number } | null)} options.rank
 *   The answer's clear day over the view (`clearDayIn`); throws when it cannot tell.
 * @param {(offer: object | null) => void} options.publish
 * @param {() => number} [options.clock] Epoch ms, for the cache's age.
 */
export function createViewImagery({ search, rank, publish, clock = Date.now }) {
  /** Query key → `{ answer, at }`: the catalog answer for the query box. */
  const cache = createLru(VIEW_IMAGERY_CACHE_SIZE);
  let active = null;
  /** The last view, `{ key, view, moving }`, or null. */
  let current = null;
  let failedKey = null;
  let shown = null;

  function show(offer) {
    if (
      offer === shown ||
      (offer &&
        shown &&
        offer.day === shown.day &&
        offer.resolutionM === shown.resolutionM)
    )
      return;
    shown = offer;
    publish(offer);
  }

  function retire() {
    active?.controller.abort();
    active = null;
  }

  // An answer that cannot tell for this view is dropped as a failed read.
  function offer(key, answer, view) {
    try {
      show(rank(answer, view));
    } catch {
      cache.delete(key);
      failedKey = key;
      show(null);
    }
  }

  function read(key, box) {
    const request = { key, controller: new AbortController() };
    active = request;
    const { signal } = request.controller;
    (async () => search(box, { signal }))().then(
      (found) => {
        if (active !== request) return;
        active = null;
        const answer = found ?? null;
        cache.set(key, { answer, at: clock() });
        if (current?.key === key && !current.moving)
          offer(key, answer, current.view);
      },
      () => {
        if (active !== request) return;
        active = null;
        failedKey = key;
      },
    );
  }

  /**
   * @param {{ shown: boolean, layerOn: boolean, moving: boolean, view: object | null, tier: object | null, clearWindow: string | null }} input
   *   `clearWindow`: the layer's window day and sources (`clearDayWindow`).
   */
  function update(input) {
    const view =
      input.shown && !input.layerOn
        ? viewImageryBox(input.view, input.tier)
        : null;
    if (!view) {
      retire();
      current = null;
      show(null);
      return;
    }
    const query = imageryQueryBox(view);
    const key = `${input.clearWindow} ${boxKey(query)}`;
    // A failed view is read again once the view has been elsewhere.
    if (current?.key !== key) failedKey = null;
    current = { key, view, moving: input.moving };
    if (active && active.key !== key) retire();
    // A moving camera has left the view an answer is for: nothing to tap
    // until it settles.
    if (input.moving) {
      show(null);
      return;
    }
    const entry = cache.get(key);
    if (entry && clock() - entry.at < VIEW_IMAGERY_CACHE_MS) {
      offer(key, entry.answer, view);
      return;
    }
    if (entry) cache.delete(key);
    show(null);
    if (active || failedKey === key) return;
    read(key, query);
  }

  return { update, stop: retire };
}
