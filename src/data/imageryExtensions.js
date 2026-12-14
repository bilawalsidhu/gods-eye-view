/**
 * What an app has added to Recent Imagery (src/layers/recentImagery/
 * extensions.js): products, satellites, display presets, the kinds they
 * belong to and the kinds' labels. Link decoding and the layer read it here,
 * so an app registers once at start-up, before any link or saved state is
 * read. Nothing is registered in Core itself.
 */

const EMPTY = Object.freeze({
  products: Object.freeze({}),
  satellites: Object.freeze({}),
  displays: Object.freeze([]),
  kinds: Object.freeze([]),
  kindLabels: Object.freeze({}),
});

let current = EMPTY;

/**
 * @returns {{
 *   products: Readonly<Record<string, object>>,
 *   satellites: Readonly<Record<string, {name: string, norad: number, family: string, code: string}>>,
 *   displays: ReadonlyArray<object>,
 *   kinds: ReadonlyArray<string>,
 *   kindLabels: Readonly<Record<string, string>>,
 * }} The registered extensions; empty when none.
 */
export function imageryExtensions() {
  return current;
}

/** Whether anything was registered. */
export function hasImageryExtensions() {
  return current !== EMPTY;
}

/**
 * Stores a validated registration (extensions.js validates it).
 * @param {object} value
 */
export function setImageryExtensions(value) {
  current = Object.freeze({
    products: Object.freeze({ ...value.products }),
    satellites: Object.freeze({ ...value.satellites }),
    displays: Object.freeze([...value.displays]),
    kinds: Object.freeze([...value.kinds]),
    kindLabels: Object.freeze({ ...value.kindLabels }),
  });
}

/** Back to nothing registered; for tests. */
export function resetImageryExtensionsForTests() {
  current = EMPTY;
}
