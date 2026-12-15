/**
 * Preset place names as the page shows them.
 *
 * The preset cities in src/cityPois.js keep their English names in data:
 * those are what voice tools, the AI model, share links and lookups match on.
 * This helper translates a known English name at a presentation boundary
 * only: a preset city, or a Natural Earth country, sea or natural region once
 * preloadPlaceNames has loaded the active language's names. Any other place
 * (a geocoded address, a name the model chose) is shown as given.
 *
 * No DOM.
 * @module ui/placeNames
 */
import {
  loadNaturalEarthNames,
  naturalEarthName,
} from '../data/naturalEarthNames.js';
import { getLocale, msg, t } from '../i18n/index.js';

// The preset cities (CITY_POIS names, kept in step by placeNames.test.mjs),
// and Los Angeles, which voice results name for the analyst's region scopes.
const PLACE_NAME_KEYS = new Map(
  [
    msg('Austin'),
    msg('San Francisco'),
    msg('New York'),
    msg('Tokyo'),
    msg('London'),
    msg('Paris'),
    msg('Dubai'),
    msg('Washington DC'),
    msg('Tallinn'),
    msg('Los Angeles'),
  ].map((key) => [key, key]),
);

/**
 * A preset city or Natural Earth place name in the active language; any
 * other text unchanged.
 * @param {string} name English place name, e.g. `Tokyo`, `Baltic Sea`.
 * @returns {string}
 */
export function localizePlaceName(name) {
  if (typeof name !== 'string') return name;
  const key = PLACE_NAME_KEYS.get(name.trim());
  if (key) return t(key);
  return naturalEarthName(name, getLocale()) ?? name;
}

/**
 * Load the active language's Natural Earth names, so localizePlaceName can
 * name countries, seas and regions in it. English loads nothing.
 * @returns {Promise<boolean>} Whether they are loaded.
 */
export function preloadPlaceNames() {
  return loadNaturalEarthNames(getLocale()).catch(() => false);
}

/** The English names this module translates (for tests). */
export const KNOWN_PLACE_NAMES = Object.freeze([...PLACE_NAME_KEYS.keys()]);
