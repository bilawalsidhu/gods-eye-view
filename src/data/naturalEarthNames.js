/**
 * Natural Earth country, sea and natural-region names in the UI languages.
 *
 * Data: `local_data/natural_earth/names/<locale>.json`, built by
 * scripts/build-natural-earth-names.mjs from the same Natural Earth commit as
 * the packs beside it. Each maps a pack's English name in lower case to the
 * name in that language; a name missing there is the same as in English.
 *
 * A locale's file loads on the first `loadNaturalEarthNames` for it, never
 * for English. `naturalEarthName` answers from loaded files only.
 *
 * @module data/naturalEarthNames
 */
import { loadBundledJson } from './bundledJson.js';

// Written out so the build emits each file (Vite only follows literal URLs).
const FILES = Object.freeze({
  ar: new URL('./local_data/natural_earth/names/ar.json', import.meta.url),
  de: new URL('./local_data/natural_earth/names/de.json', import.meta.url),
  es: new URL('./local_data/natural_earth/names/es.json', import.meta.url),
  fr: new URL('./local_data/natural_earth/names/fr.json', import.meta.url),
  he: new URL('./local_data/natural_earth/names/he.json', import.meta.url),
  it: new URL('./local_data/natural_earth/names/it.json', import.meta.url),
  ja: new URL('./local_data/natural_earth/names/ja.json', import.meta.url),
  pt: new URL('./local_data/natural_earth/names/pt.json', import.meta.url),
  ru: new URL('./local_data/natural_earth/names/ru.json', import.meta.url),
  sv: new URL('./local_data/natural_earth/names/sv.json', import.meta.url),
  uk: new URL('./local_data/natural_earth/names/uk.json', import.meta.url),
  'zh-CN': new URL(
    './local_data/natural_earth/names/zh-CN.json',
    import.meta.url,
  ),
  'zh-Hant': new URL(
    './local_data/natural_earth/names/zh-Hant.json',
    import.meta.url,
  ),
});

/** Loaded names by locale. */
const NAMES = new Map();
/** Loads in flight by locale; a failed one can be tried again. */
const loads = new Map();

/**
 * Load a locale's names, once.
 * @param {string} locale
 * @returns {Promise<boolean>} Whether names for it are loaded.
 */
export function loadNaturalEarthNames(locale) {
  if (NAMES.has(locale)) return Promise.resolve(true);
  const url = FILES[locale];
  if (!url) return Promise.resolve(false);
  let load = loads.get(locale);
  if (!load) {
    load = loadBundledJson(url).then(
      (file) => {
        NAMES.set(locale, new Map(Object.entries(file?.names || {})));
        loads.delete(locale);
        return true;
      },
      (error) => {
        loads.delete(locale);
        throw error;
      },
    );
    loads.set(locale, load);
  }
  return load;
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
  return NAMES.get(locale)?.get(name.trim().toLowerCase()) ?? null;
}
