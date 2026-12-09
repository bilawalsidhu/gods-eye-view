/**
 * @module layers/transit/categories
 * @description The Transit row's seven categories, each a group of the
 * layer's modes: Bus (bus, trolleybus), Tram (tram, cable tram), Metro
 * (subway, monorail), Rail (rail, suburban and commuter rail among it),
 * Ferry, Cable (aerial lift, funicular) and Other (a vehicle of no known
 * mode). A vehicle's category follows its mode (`transitModeFor`,
 * src/data/transitFeeds.js), so a GTFS `route_type`, basic or extended,
 * places it as it places the mode: 200 a coach and 700–716 buses (712 a
 * school bus, 714 a rail replacement bus, 715 on demand) are Bus, 900 Tram,
 * 400–405 Metro, 100–117 Rail, 1000 and 1200 Ferry, 1300 and 1400 Cable,
 * and air, taxi and miscellaneous services Other.
 *
 * Pure data, no i18n: the chip words are in controls.js.
 */

import { transitModeOfRouteType } from '../../data/transitFeeds.js';
import { TRANSIT_MODE_COLORS } from './policy.js';

/** The categories, in the row's order. */
export const TRANSIT_CATEGORIES = Object.freeze([
  'bus',
  'tram',
  'metro',
  'rail',
  'ferry',
  'cable',
  'other',
]);

/** Default visibility: every category on. */
export const DEFAULT_TRANSIT_CATEGORIES = Object.freeze(
  Object.fromEntries(TRANSIT_CATEGORIES.map((category) => [category, true])),
);

/** The category of each mode (`TRANSIT_MODES`). */
const MODE_CATEGORY = Object.freeze({
  bus: 'bus',
  trolleybus: 'bus',
  tram: 'tram',
  cable_tram: 'tram',
  subway: 'metro',
  monorail: 'metro',
  rail: 'rail',
  ferry: 'ferry',
  aerial_lift: 'cable',
  funicular: 'cable',
  unknown: 'other',
});

/**
 * The category of a transit mode; Other for one it does not know.
 * @param {unknown} mode One of TRANSIT_MODES.
 * @returns {string} One of TRANSIT_CATEGORIES.
 */
export function transitCategoryOfMode(mode) {
  return typeof mode === 'string' && Object.hasOwn(MODE_CATEGORY, mode)
    ? MODE_CATEGORY[mode]
    : 'other';
}

/**
 * The category of a GTFS `route_type`, basic (0–12) or extended (100–1799):
 * that of the mode it is a kind of; Other for a type GTFS does not define.
 * @param {unknown} routeType
 * @returns {string} One of TRANSIT_CATEGORIES.
 */
export function transitCategoryOfRouteType(routeType) {
  return transitCategoryOfMode(transitModeOfRouteType(routeType));
}

/**
 * The colour dot on a shown chip: the map colour of the category's main
 * mode, so a chip's dot matches most of its vehicles.
 */
export const TRANSIT_CATEGORY_SWATCH = Object.freeze({
  bus: TRANSIT_MODE_COLORS.bus,
  tram: TRANSIT_MODE_COLORS.tram,
  metro: TRANSIT_MODE_COLORS.subway,
  rail: TRANSIT_MODE_COLORS.rail,
  ferry: TRANSIT_MODE_COLORS.ferry,
  cable: TRANSIT_MODE_COLORS.aerial_lift,
  other: TRANSIT_MODE_COLORS.unknown,
});

/**
 * Normalise requested category toggles against the current ones. Unknown keys
 * are ignored and non-boolean values keep the current setting, so a malformed
 * share link can hide nothing it did not name.
 * @param {Record<string, unknown>} params
 * @param {Record<string, boolean>} [current]
 * @returns {Record<string, boolean>}
 */
export function normalizeTransitCategories(
  params,
  current = DEFAULT_TRANSIT_CATEGORIES,
) {
  const next = {};
  for (const category of TRANSIT_CATEGORIES)
    next[category] =
      typeof params?.[category] === 'boolean'
        ? params[category]
        : current[category] !== false;
  return next;
}
