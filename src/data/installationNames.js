import { msg } from '../i18n/marker.js';
import { LOCALES } from '../i18n/shippedLocales.js';

/**
 * English names for installations without a mapped name. Data keeps them
 * English (server, AI tools, voice context); classLabel.js and
 * militaryAwarenessEngine.js translate them.
 */

/** Name of an unnamed feature, by installation class. */
export const UNNAMED_INSTALLATION_LABEL_BY_CLASS = Object.freeze({
  airfield: msg('Military airfield'),
  naval_base: msg('Naval base'),
  range: msg('Firing range'),
  military_land: msg('Military land'),
});

/** Name of an unnamed feature without a usable class. */
export const UNNAMED_INSTALLATION_FALLBACK = msg('Mapped installation');

/** Name of a military polygon the names pack has not named. */
export const UNNAMED_MILITARY_AREA = msg('Military area');

/** Every name above, for the display to translate. */
export const UNNAMED_PLACE_NAMES = Object.freeze([
  ...Object.values(UNNAMED_INSTALLATION_LABEL_BY_CLASS),
  UNNAMED_INSTALLATION_FALLBACK,
  UNNAMED_MILITARY_AREA,
]);

/**
 * The OSM `name:<language>` suffixes a UI locale reads, best first, where
 * they are not the locale's own code. Only names mapped in OSM are shown:
 * nothing is translated or transliterated.
 */
const NAME_LANGUAGES_BY_LOCALE = Object.freeze({
  'zh-CN': Object.freeze(['zh-Hans', 'zh']),
  'zh-Hant': Object.freeze(['zh-Hant', 'zh']),
});

const localeNameLanguages = (locale) =>
  NAME_LANGUAGES_BY_LOCALE[locale] ?? [locale];

/** The `name:<language>` suffixes a site keeps: English and the shipped UI languages. */
export const installationNameLanguages = Object.freeze([
  ...new Set(['en', ...LOCALES.flatMap(localeNameLanguages)]),
]);

/**
 * The name a mapped site goes by in a UI locale: its OSM name in that
 * language, else its data name (English, else as mapped, else its class).
 * @param {{name?: string, localNames?: Object<string, string>}|null} record
 * @param {string} locale A shipped locale.
 * @returns {string}
 */
export function installationShownName(record, locale) {
  const names = record?.localNames;
  if (names)
    for (const language of localeNameLanguages(locale))
      if (names[language]) return names[language];
  return record?.name ?? '';
}
