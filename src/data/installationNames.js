import { msg } from '../i18n/marker.js';
import { nameKeys } from '../maps/labelNames.js';
import { LOCALES } from '../i18n/shippedLocales.js';

/**
 * English names for installations without a mapped name. Data keeps them
 * English (server, AI tools, voice context); classLabel.js translates them.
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
 * The OSM `name:` suffixes a locale reads, best first (nameKeys without
 * `name` and `name:latin`). Only mapped names are shown; never translate or
 * transliterate.
 */
const nameLanguages = (locale) =>
  nameKeys(locale)
    .filter((key) => key.startsWith('name:') && key !== 'name:latin')
    .map((key) => key.slice('name:'.length));

const LATIN = /\p{Script_Extensions=Latin}/u;
const CYRILLIC = /\p{Script_Extensions=Cyrillic}/u;
const HAN = /\p{Script_Extensions=Han}/u;
// Japanese mixes kanji and kana; Chinese is Han only.
const HAN_KANA =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/u;

/** The script each shipped UI language is written in. */
const SCRIPT_BY_LOCALE = Object.freeze({
  __proto__: null,
  en: LATIN,
  de: LATIN,
  es: LATIN,
  fr: LATIN,
  it: LATIN,
  pt: LATIN,
  sv: LATIN,
  tr: LATIN,
  ar: /\p{Script_Extensions=Arabic}/u,
  he: /\p{Script_Extensions=Hebrew}/u,
  ru: CYRILLIC,
  uk: CYRILLIC,
  ja: HAN_KANA,
  'zh-CN': HAN,
  'zh-Hant': HAN,
});

/** Whether most of a name's letters are in a UI locale's script. */
function inLocaleScript(name, locale) {
  const script = SCRIPT_BY_LOCALE[locale];
  const letters = script ? String(name).match(/\p{L}/gu) : null;
  if (!letters) return false;
  return (
    letters.filter((letter) => script.test(letter)).length * 2 > letters.length
  );
}

/** The `name:<language>` suffixes a site keeps: English and the shipped UI languages. */
export const installationNameLanguages = Object.freeze([
  ...new Set(['en', ...LOCALES.flatMap(nameLanguages)]),
]);

/**
 * The name a mapped site goes by in a UI locale: its OSM name in that
 * language, else its name as mapped when most of its letters are in that
 * language's script, else its data name (English, else as mapped, else its class).
 * @param {{name?: string, originalName?: string|null, localNames?: Object<string, string>}} record
 * @param {string} locale A shipped locale.
 * @returns {string}
 */
export function installationShownName(record, locale) {
  const names = record.localNames;
  if (names)
    for (const language of nameLanguages(locale))
      if (names[language]) return names[language];
  if (record.originalName && inLocaleScript(record.originalName, locale))
    return record.originalName;
  return record.name ?? '';
}
