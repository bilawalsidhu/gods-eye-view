/**
 * The app's display presets for the run's SHOW row (registered through
 * extensions.js). Core registers none, so the row and its notes stay hidden
 * until an app adds some.
 */
import { imageryExtensions } from '../../data/imageryExtensions.js';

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
