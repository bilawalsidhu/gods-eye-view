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

/** An all-capitals label in sentence case in the app's language ("HIGH-SPEED" → "High-speed"); known acronyms stay capitals. */
export function sentenceCase(label) {
  const locale = getLocale();
  const shown = text(label);
  if (!/\p{Lu}/u.test(shown) || shown !== shown.toLocaleUpperCase(locale))
    return shown;
  const lower = shown.toLocaleLowerCase(locale);
  const cased = lower[0].toLocaleUpperCase(locale) + lower.slice(1);
  return cased.replace(/\p{L}+/gu, (word) =>
    ACRONYMS.has(word.toUpperCase()) ? word.toUpperCase() : word,
  );
}
