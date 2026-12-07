/**
 * "Recent imagery here" on the card of a site with an outline: Recent
 * Imagery's box over the whole site (see `boxFromOutline` in
 * src/layers/recentImagery/index.js), as if the person had drawn it.
 */

export const IMAGERY_LAYER = 'recent-imagery';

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
  if (accepted) await layer.flyToBox?.();
  return accepted;
}
