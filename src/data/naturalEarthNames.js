/**
 * Natural Earth country, sea and natural-region names in the UI languages,
 * from `local_data/natural_earth/names/<locale>.json` (schema and sources:
 * that folder's README). `naturalEarthName` answers from loaded files only.
 *
 * @module data/naturalEarthNames
 */
import { LOCALES } from '../i18n/shippedLocales.js';
import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';

const NAMES = new Map();
/** One loader per locale: a success is kept, a failure retried after a cooldown. */
const loaders = new Map();

/**
 * Load a locale's names, once.
 * @param {string} locale
 * @returns {Promise<boolean>} True once loaded, false for a locale without a
 * file (English). Rejects when the file fails to load.
 */
export function loadNaturalEarthNames(locale) {
  if (locale === 'en' || !LOCALES.includes(locale))
    return Promise.resolve(false);
  let load = loaders.get(locale);
  if (!load) {
    load = createRetryableLoader(async () => {
      const file = await loadBundledJson(
        // Vite emits every names file for this template URL.
        new URL(
          `./local_data/natural_earth/names/${locale}.json`,
          import.meta.url,
        ),
      );
      NAMES.set(locale, new Map(Object.entries(file?.names || {})));
      return true;
    });
    loaders.set(locale, load);
  }
  return load();
}

/**
 * A Natural Earth place's name in `locale`: "Östersjön" for "Baltic Sea" in
 * sv. Null when that locale's names are not loaded or do not differ.
 * @param {string} name English name, as the packs carry it.
 * @param {string} locale
 * @returns {?string}
 */
export function naturalEarthName(name, locale) {
  if (typeof name !== 'string') return null;
  return (
    NAMES.get(locale)?.get(name.replace(/\s+/g, ' ').trim().toLowerCase()) ??
    null
  );
}
