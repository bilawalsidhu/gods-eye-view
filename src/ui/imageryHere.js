/**
 * "Recent imagery here" on the card of a site with an outline: Recent
 * Imagery's box over the whole site (see `boxFromOutline` in
 * src/layers/recentImagery/index.js), as if the person had drawn it. Also a
 * past satellite pass's picture, from Context ▸ Runs (showPassImagery).
 */
import { ARCHIVE_SATELLITES } from '../data/archiveSatellites.js';
import {
  dequantizeBox,
  tenMetreAllowed,
} from '../layers/recentImagery/model.js';
import { mapViewInsets } from './mapViewInsets.js';

export const IMAGERY_LAYER = 'recent-imagery';
/** Recent Imagery's workflow (src/app/recentImageryWorkflow.js). */
export const IMAGERY_WORKFLOW = 'recent_imagery';

/** Layers whose items are sites: their outlines are worth a look from above. */
const SITE_LAYERS = new Set([
  'military-installations',
  'fire-perimeters',
  'local-datacenters',
  'local-dams',
  'drone-airspace',
]);

/**
 * Whether a card offers "Recent imagery here": a site with an outline, with
 * the Recent Imagery layer in this build and its source available.
 * @param {object|null} card An entity card (src/data/entityContext.js).
 * @param {object|null} module The Recent Imagery layer, if registered.
 * @param {object|null} row Its layer row, with `stats`.
 * @returns {boolean}
 */
export function offersImageryHere(card, module, row) {
  return Boolean(
    card?.outline &&
    SITE_LAYERS.has(card.layerId) &&
    typeof module?.boxFromOutline === 'function' &&
    row &&
    row.stats?.sourceUnavailable !== true,
  );
}

/**
 * Recent Imagery's Setup on one of Context's places (`'view'`, the
 * `'selected'` site) when its workflow is installed: like every workflow,
 * nothing goes on the map until Run (src/ui/stores/runs.js `openSetupOn`).
 * @param {object|null} runsStore The runs store.
 * @param {string} scopeKey
 * @returns {true|null} True when Setup opened; null when the workflow or
 *   that place is not there, for the caller's own way.
 */
export function openImagerySetup(runsStore, scopeKey) {
  return runsStore?.openSetupOn?.(IMAGERY_WORKFLOW, scopeKey) ? true : null;
}

/**
 * Recent imagery of a card's site, as the person's own action: the site's
 * box chosen in the layer, the layer turned on (origin `user`, as its
 * switch does) and the camera flown over the site. The layer's readout
 * then shows in Inspect.
 * @param {object} card An entity card with an `outline`.
 * @param {object} dataManager The layer manager.
 * @returns {Promise<boolean>} Whether the layer took the box; a refusal
 *   shows on the list.
 */
export async function showImageryHere(card, dataManager) {
  const layer = dataManager?.layers?.get?.(IMAGERY_LAYER)?.module;
  if (!card?.outline || typeof layer?.boxFromOutline !== 'function')
    return false;
  // The box before the switch: the enable searches it once, as chosen.
  const accepted = layer.boxFromOutline(card.outline);
  if (!dataManager.isEnabled?.(IMAGERY_LAYER)) {
    try {
      await dataManager.setEnabled(IMAGERY_LAYER, true, { origin: 'user' });
    } catch (error) {
      console.warn('[RecentImageryHere] turning the layer on failed:', error);
    }
  }
  if (accepted) await layer.flyToBox?.({ insetsFor: mapViewInsets });
  return accepted;
}

/** The Detail settings under which each product lists (layerState.js). */
const LISTED_UNDER = {
  S2: ['auto', '10m', '30m', '250m', 's2+viirs'],
  S30: ['auto', '30m', '250m', 'hls', 'hls+viirs'],
  L30: ['auto', '30m', '250m', 'hls', 'hls+viirs'],
  VIIRS: ['250m', 'viirs', 's2+viirs', 'hls+viirs'],
};

/**
 * The product a satellite's day comes in over a box: Sentinel-2 at 10 m
 * where the box allows it, else HLS at 30 m; Landsat by HLS; NOAA-21 as the
 * daily overview.
 */
function productFor(family, box) {
  if (family === 's2') return box && tenMetreAllowed(box) ? 'S2' : 'S30';
  if (family === 'landsat') return 'L30';
  if (family === 'viirs') return 'VIIRS';
  return null;
}

/**
 * The layer params that show a pass's picture over `box`: its day pinned in
 * IMAGE mode, the list filtered to its satellite, and Detail widened where
 * the product needs it. Null for an unknown satellite, one without a
 * product, or a malformed day.
 * @param {{satellite: string, day: string}} pick An ARCHIVE_SATELLITES id
 *   and a UTC day.
 * @param {object|null} box Degrees box the layer searches.
 * @param {string} detail The layer's Detail now (`getParams().detail`).
 * @returns {object|null}
 */
export function passPickParams(pick, box, detail) {
  const family = ARCHIVE_SATELLITES[pick?.satellite]?.family;
  if (!family || !/^\d{4}-\d{2}-\d{2}$/.test(String(pick.day))) return null;
  const product = productFor(family, box);
  if (!product) return null;
  return {
    a: `${product}:${pick.day}`,
    mode: 0,
    satellite: pick.satellite,
    ...(!LISTED_UNDER[product].includes(detail) && {
      detail: product === 'VIIRS' ? '250m' : '30m',
    }),
  };
}

/**
 * A satellite's picture of a place on one day, from a past pass: the place's
 * box chosen in Recent Imagery as the person's, the list filtered to that
 * satellite with the day pinned in IMAGE mode (Detail widened where the
 * product needs it), the layer turned on and the camera flown over the box.
 * A day the archive does not hold yet leaves the pin unset; the list then
 * shows that satellite's days.
 * @param {{bounds: object} | {lat: number, lon: number}} place
 * @param {{satellite: string, day: string}} pick An ARCHIVE_SATELLITES id
 *   and a UTC day.
 * @param {object} dataManager The layer manager.
 * @returns {Promise<boolean>} Whether the layer took the box.
 */
export async function showPassImagery(place, pick, dataManager) {
  const layer = dataManager?.layers?.get?.(IMAGERY_LAYER)?.module;
  if (
    !passPickParams(pick, null, 'auto') ||
    typeof layer?.setParams !== 'function'
  )
    return false;
  const accepted = place?.bounds
    ? layer.boxFromOutline?.(place.bounds)
    : Number.isFinite(place?.lat) && Number.isFinite(place?.lon)
      ? layer.boxFromPinAt?.(place.lon, place.lat)
      : false;
  if (!accepted) return false;
  const params = layer.getParams?.() ?? {};
  layer.setParams(passPickParams(pick, dequantizeBox(params), params.detail));
  if (!dataManager.isEnabled?.(IMAGERY_LAYER)) {
    try {
      await dataManager.setEnabled(IMAGERY_LAYER, true, { origin: 'user' });
    } catch (error) {
      console.warn('[RecentImageryHere] turning the layer on failed:', error);
    }
  }
  await layer.flyToBox?.({ insetsFor: mapViewInsets });
  return true;
}
