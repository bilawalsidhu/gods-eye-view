/**
 * The app's display presets for the run's SHOW row (registered through
 * extensions.js). Core registers none, so the row and its notes stay hidden
 * until an app adds some.
 */
import { imageryExtensions } from '../../data/imageryExtensions.js';
import { kindOf } from './model.js';

/**
 * @param {string} kind
 * @returns {ReadonlyArray<object>} The kind's presets, in registration order.
 */
export function displaysFor(kind) {
  return imageryExtensions().displays.filter((display) =>
    display.kinds.includes(kind),
  );
}

/**
 * @param {string} id
 * @returns {object | null}
 */
export function displayFor(id) {
  return (
    imageryExtensions().displays.find((display) => display.id === id) ?? null
  );
}

/**
 * Whether a day of `productKey` can be drawn with `display`.
 * @param {object | null} display
 * @param {string} productKey
 * @returns {boolean}
 */
export function canShow(display, productKey) {
  return Boolean(display?.products.includes(productKey));
}

/**
 * The kind's view before a person picks one: the preset marked default,
 * else the first plain tile, else the first.
 * @param {string} kind
 * @returns {object | null}
 */
export function defaultDisplay(kind) {
  const displays = displaysFor(kind);
  return (
    displays.find((display) => display.default) ??
    displays.find((display) => display.recipe.type === 'tile') ??
    displays[0] ??
    null
  );
}

/**
 * The preset a day of `productKey` draws with: `display` (the pick) when the
 * day can make it, else a preset of the day's kind it can make, picked as
 * defaultDisplay picks: the marked default, else the first plain tile, else
 * the first. The pick itself stays as it is, so the next day that
 * can make it shows it again. Null when no preset fits the day (it draws its
 * own tile).
 * @param {object | null} display
 * @param {string | null} productKey
 * @returns {object | null}
 */
export function displayForDay(display, productKey) {
  if (!productKey) return null;
  if (canShow(display, productKey)) return display;
  const fits = displaysFor(kindOf(productKey)).filter((candidate) =>
    canShow(candidate, productKey),
  );
  return (
    fits.find((candidate) => candidate.default) ??
    fits.find((candidate) => candidate.recipe.type === 'tile') ??
    fits[0] ??
    null
  );
}

/**
 * The GIBS layer a `layer` recipe draws for a day of `productKey`: its one
 * layer, or the product's own when it names one per product; undefined for
 * other recipes (the day's own layer).
 * @param {{ type?: string, gibsLayer?: string | Record<string, string> } | null | undefined} recipe
 * @param {string} productKey
 * @returns {string | undefined}
 */
export function layerFor(recipe, productKey) {
  if (recipe?.type !== 'layer') return undefined;
  return typeof recipe.gibsLayer === 'string'
    ? recipe.gibsLayer
    : recipe.gibsLayer?.[productKey];
}

/**
 * The tile grid level a `layer` recipe's layer is published to for
 * `productKey`, when it differs from the product's own; else undefined.
 * @param {{ type?: string, maxLevel?: number | Record<string, number> } | null | undefined} recipe
 * @param {string} productKey
 * @returns {number | undefined}
 */
export function levelFor(recipe, productKey) {
  if (recipe?.type !== 'layer') return undefined;
  return typeof recipe.maxLevel === 'number'
    ? recipe.maxLevel
    : recipe.maxLevel?.[productKey];
}
