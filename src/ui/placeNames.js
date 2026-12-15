/**
 * Place names as the page shows them.
 *
 * localizePlaceName translates a preset city. Once preloadPlaceNames loads the
 * active language's names, localizeAreaName also translates countries, seas
 * and natural regions identified by their area level. Other places (a geocoded
 * address, a name the model chose, a state or a drawing) are shown as given.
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
 * A preset city name in the active language. Other text stays unchanged.
 * @param {string} name English place name, e.g. `Tokyo`.
 * @returns {string}
 */
export function localizePlaceName(name) {
  if (typeof name !== 'string') return name;
  const key = PLACE_NAME_KEYS.get(name.trim());
  return key ? t(key) : name;
}

/** Area levels (areaStore AREA_LEVELS) whose names Natural Earth translates. */
const NATURAL_EARTH_LEVELS = new Set(['country', 'natural']);

/**
 * An area's name in the active language: a Natural Earth country, sea or
 * natural region when `level` says the area is one (a state, a drawing or
 * an outline keeps the name it was given); otherwise as localizePlaceName.
 * @param {string} name English area name, e.g. `Baltic Sea`.
 * @param {?string} level The area's level: 'country', 'natural', 'admin1', 'drawn', …
 * @returns {string}
 */
export function localizeAreaName(name, level) {
  if (typeof name === 'string' && NATURAL_EARTH_LEVELS.has(level)) {
    const local = naturalEarthName(name, getLocale());
    if (local) return local;
  }
  return localizePlaceName(name);
}

/**
 * Load the active language's Natural Earth names, so localizeAreaName can
 * name countries, seas and regions in it. English loads nothing.
 * @returns {Promise<boolean>} Whether they are loaded.
 */
export function preloadPlaceNames() {
  return loadNaturalEarthNames(getLocale()).catch(() => false);
}

/** The preset city names this module translates (for tests). */
export const KNOWN_PLACE_NAMES = Object.freeze([...PLACE_NAME_KEYS.keys()]);
