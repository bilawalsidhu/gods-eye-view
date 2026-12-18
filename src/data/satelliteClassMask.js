/**
 * @file The satellites layer's class choice as share-link and saved-state
 * letters. Shared by the layer-state codec and the layer, which takes a saved
 * choice back in this form.
 */

/**
 * Satellite classes shown, as one letter each in legend order: stations,
 * imaging, nav, telecom, probes, debris (`sintpd`, every one; `0`, none). The
 * classified class shows where imaging does, as its satellites did when they
 * were imaging ones, so letters written before it existed keep their meaning;
 * only where it differs does a last letter say so, `c` shown or `x` hidden.
 * Starlink is the `catalog` option's, so it has no letter here.
 */
const SATELLITE_CLASS_LETTERS = Object.freeze([
  ['stations', 's'],
  ['imaging', 'i'],
  ['nav', 'n'],
  ['telecom', 't'],
  ['probes', 'p'],
  ['debris', 'd'],
]);
const CLASSIFIED_SHOWN = 'c';
const CLASSIFIED_HIDDEN = 'x';
// Canonical only: `c` only without imaging, `x` only with it.
const SATELLITE_CLASS_MASK = /^(0|s?(?:in?t?p?d?x?|n?t?p?d?c?))$/;

/**
 * The canonical class letters for a class choice (an object of booleans, as
 * the layer's `classes` param, or a partial one) or for letters already,
 * else null.
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizeSatelliteClassMask(value) {
  if (typeof value === 'string')
    return value && SATELLITE_CLASS_MASK.test(value) ? value : null;
  if (!value || typeof value !== 'object') return null;
  // A class the choice leaves out keeps its default, which is shown: a
  // partial request (`{debris: false}`) hides only what it names.
  const letters = SATELLITE_CLASS_LETTERS.filter(([id]) => value[id] !== false)
    .map(([, letter]) => letter)
    .join('');
  const imaging = value.imaging !== false;
  const classified = value.classified !== false;
  const last =
    classified === imaging
      ? ''
      : classified
        ? CLASSIFIED_SHOWN
        : CLASSIFIED_HIDDEN;
  return letters + last || '0';
}

/**
 * The class choice the letters stand for, without Starlink, or null.
 * @param {string} mask
 * @returns {Record<string, boolean>|null}
 */
export function decodeSatelliteClassMask(mask) {
  const normalized = normalizeSatelliteClassMask(mask);
  if (normalized === null || typeof mask !== 'string') return null;
  const choice = Object.fromEntries(
    SATELLITE_CLASS_LETTERS.map(([id, letter]) => [
      id,
      normalized.includes(letter),
    ]),
  );
  if (normalized.includes(CLASSIFIED_SHOWN)) choice.classified = true;
  else if (normalized.includes(CLASSIFIED_HIDDEN)) choice.classified = false;
  else choice.classified = choice.imaging;
  return choice;
}
