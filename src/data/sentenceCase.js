import { getLocale } from '../i18n/index.js';

const text = (value) => String(value ?? '').trim();

const ACRONYMS = new Set([
  'AIS',
  'EPIRB',
  'HSC',
  'LNG',
  'LPG',
  'MOB',
  'RACON',
  'SAR',
  'SART',
  'VTS',
]);

/** The text with its first letter upper-cased by the rules of the app's language. */
export const upperFirst = (text) => {
  const locale = getLocale();
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
};

/** An all-capitals label in sentence case in the app's language ("HIGH-SPEED" → "High-speed"); known acronyms stay capitals. */
export function sentenceCase(label) {
  const locale = getLocale();
  const shown = text(label);
  if (!/\p{Lu}/u.test(shown) || shown !== shown.toLocaleUpperCase(locale))
    return shown;
  const lower = shown.toLocaleLowerCase(locale);
  const cased = upperFirst(lower);
  return cased.replace(/\p{L}+/gu, (word) =>
    ACRONYMS.has(word.toUpperCase()) ? word.toUpperCase() : word,
  );
}
