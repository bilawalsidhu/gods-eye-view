// God's Eye View i18n: the English source text is the message key.
//
//   t('Save keys')                                   → 'Сохранить ключи'
//   t('Cleared {name}', { name })                    → named interpolation
//   tn(count, '{count} camera', '{count} cameras')   → plural by Intl.PluralRules
//   t('Clear', { context: 'action' })                → same English, own entry
//   msg('Live Flights')                              → marks a string kept in data
//                                                      for a later t(); returns it as is
//
// English needs no catalog. Every other locale is one flat JSON file,
// locales/<code>.json, keyed by the English text (for tn, by the English
// plural form), loaded when its locale is chosen (setLocale waits for it).
// A missing or empty entry falls back to English.
// `npm run i18n` keeps the catalogs in step with the code. Guide: docs/I18N.md.
import {
  DEFAULT_LOCALE,
  intlLocale,
  isRtlLocale,
  normalizeLocale,
  writeStoredLocale,
} from './locale.js';
// Node needs the JSON attribute. The dev-catalogs plugin removes it in Vite
// dev, where JSON is served as JavaScript instead.

// Each catalog is its own chunk, loaded when its locale is chosen: the page
// loads only the language it starts in, and another one when it switches.
const CATALOG_LOADERS = Object.freeze({
  ar: async () => {
    const [{ default: catalog }, { default: command }] = await Promise.all([
      import('./locales/ar.json', { with: { type: 'json' } }),
      import('./supplements/command-ar.json', { with: { type: 'json' } }),
    ]);
    return { default: { ...catalog, ...command } };
  },
  de: () => import('./locales/de.json', { with: { type: 'json' } }),
  es: () => import('./locales/es.json', { with: { type: 'json' } }),
  fr: () => import('./locales/fr.json', { with: { type: 'json' } }),
  he: () => import('./locales/he.json', { with: { type: 'json' } }),
  it: () => import('./locales/it.json', { with: { type: 'json' } }),
  ja: () => import('./locales/ja.json', { with: { type: 'json' } }),
  pt: () => import('./locales/pt.json', { with: { type: 'json' } }),
  ru: () => import('./locales/ru.json', { with: { type: 'json' } }),
  sv: () => import('./locales/sv.json', { with: { type: 'json' } }),
  uk: () => import('./locales/uk.json', { with: { type: 'json' } }),
  'zh-CN': () => import('./locales/zh-CN.json', { with: { type: 'json' } }),
  'zh-Hant': () => import('./locales/zh-Hant.json', { with: { type: 'json' } }),
});

/** Loaded catalogs by locale. */
const CATALOGS = new Map();
/** Catalog loads in flight by locale. */
const catalogLoads = new Map();

/**
 * Load a locale's catalog, once. English needs none and resolves at once, as
 * does a catalog already loaded. A failed load can be tried again.
 * @param {string} locale
 * @returns {Promise<object|null>} The catalog; null for English and unknown codes.
 */
export function loadCatalog(locale) {
  const code = normalizeLocale(locale);
  if (CATALOGS.has(code)) return Promise.resolve(CATALOGS.get(code));
  const loader = CATALOG_LOADERS[code];
  if (!loader) return Promise.resolve(null);
  let load = catalogLoads.get(code);
  if (!load) {
    load = loader().then(
      (module) => {
        const catalog = module.default ?? module;
        CATALOGS.set(code, catalog);
        catalogLoads.delete(code);
        return catalog;
      },
      (error) => {
        catalogLoads.delete(code);
        throw error;
      },
    );
    catalogLoads.set(code, load);
  }
  return load;
}

/** Whether a locale's text is ready to show: English, or a loaded catalog. */
function catalogReady(locale) {
  return !CATALOG_LOADERS[locale] || CATALOGS.has(locale);
}

// The page's locale. The UI binds it to its vue-i18n instance's
// (src/ui/i18n.js), so a Vue render that translates re-renders when it
// changes; until then, and in portable code, it is plain state.
let pageLocale = { value: DEFAULT_LOCALE };

/**
 * Keep the active locale in `locale`, a ref such as a vue-i18n composer's
 * `locale`. It takes the current locale; switch with setLocale afterwards.
 * @param {{value: string}} locale
 */
export function bindLocale(locale) {
  locale.value = pageLocale.value;
  pageLocale = locale;
  bound = true;
}

let bound = false;
const localeListeners = new Set();

/**
 * Call `listener` after the active locale changes, so code that shows text it
 * translated itself (a status line, a count, a time) shows it again. Text a
 * Vue view translates while rendering follows the locale without this.
 * @param {() => void} listener
 * @returns {() => void} Stops listening.
 */
export function onLocaleChange(listener) {
  if (typeof listener !== 'function') return () => {};
  localeListeners.add(listener);
  return () => localeListeners.delete(listener);
}

/**
 * Tell the listeners the locale changed. setLocale does this for an unbound
 * locale; the owner of a bound ref calls it when the ref changes.
 */
export function notifyLocaleChange() {
  for (const listener of [...localeListeners]) {
    try {
      listener();
    } catch (error) {
      console.error('[i18n] locale listener failed', error);
    }
  }
}

/**
 * The catalog for a locale; null for English, unknown codes and a catalog not
 * loaded yet (loadCatalog).
 */
export function getCatalog(locale) {
  return CATALOGS.get(normalizeLocale(locale)) ?? null;
}

let boundValue = DEFAULT_LOCALE;
let activeLocale = DEFAULT_LOCALE;

/** Active locale, normalized: a bound ref may be set to any language tag. */
export function getLocale() {
  const value = pageLocale.value;
  if (value !== boundValue) {
    boundValue = value;
    activeLocale = normalizeLocale(value) || DEFAULT_LOCALE;
  }
  return activeLocale;
}

/**
 * A value inserted into right-to-left text as one unit: `30 م` next to
 * `Sentinel-2` would otherwise lend its digits to the Latin run and leave the
 * unit stranded. First-strong isolates (U+2068…U+2069) in RTL locales only.
 */
export function isolate(text) {
  return isRtlLocale(getLocale()) ? `\u2068${text}\u2069` : String(text);
}

const CODE_BEFORE_VALUE =
  /(?<![\p{L}\p{N}])([A-Z][A-Z0-9/]+) (\u2068[^\u2068\u2069]*\u2069)/gu;

/**
 * A Latin code and the isolated value after it ("HDG 68\u00b0") as one unit in
 * right-to-left text. Two codes in a row (HDG 68\u00b0 \u00b7 FOV 44\u00b0) otherwise form a
 * single left-to-right run and the second code ends up beside the first
 * value. Applies to t() output; a no-op outside RTL locales.
 */
export function keepCodesWithValues(text) {
  if (!isRtlLocale(getLocale())) return text;
  return String(text).replace(CODE_BEFORE_VALUE, '\u2068$1 $2\u2069');
}

// Each setLocale call takes a number; only the latest call applies its
// locale, so a switch whose catalog arrives after a later choice is dropped.
let latestChoice = 0;

/**
 * Switch the active locale once its catalog is loaded. Views re-render and
 * onLocaleChange listeners word their text again; the application keeps
 * <html lang>/<html dir> and the page's data-i18n markup in step. A locale
 * whose catalog is loaded (English always is) applies before this returns;
 * another applies when its catalog arrives, unless a later call chose
 * another locale first: the last choice wins. A catalog that fails to load
 * changes nothing and rejects the promise.
 * @returns {Promise<string|null>} The locale applied (normalized); null for
 *   a call a later one replaced, whether that later call applies or fails.
 */
export function setLocale(locale) {
  const normalized = normalizeLocale(locale) || DEFAULT_LOCALE;
  const choice = ++latestChoice;
  if (catalogReady(normalized)) {
    applyLocale(normalized);
    return Promise.resolve(normalized);
  }
  return loadCatalog(normalized).then(
    () => {
      if (choice !== latestChoice) return null;
      applyLocale(normalized);
      return normalized;
    },
    (error) => {
      if (choice !== latestChoice) return null;
      throw error;
    },
  );
}

function applyLocale(normalized) {
  if (normalized === pageLocale.value) return;
  pageLocale.value = normalized;
  formatterCache.clear();
  if (!bound) notifyLocaleChange();
}

/** Development-only warning; silent under node:test and in production. */
function warnMissing(text) {
  if (import.meta.env?.DEV !== true) return;
  console.warn(
    `[i18n] no ${getLocale()} translation for ${JSON.stringify(text)}`,
  );
}

const PLACEHOLDER_PATTERN = /\{([A-Za-z0-9_]+)\}/g;

/** Drop unpaired U+2066–U+2069 so a value cannot end or extend the isolate around it; balanced pairs (nested translations) stay. */
function pairedIsolates(value) {
  if (!/[\u2066-\u2069]/.test(value)) return value;
  const chars = [...value];
  const open = [];
  const paired = new Set();
  chars.forEach((ch, i) => {
    if (ch >= '\u2066' && ch <= '\u2068') open.push(i);
    else if (ch === '\u2069' && open.length) paired.add(open.pop()).add(i);
  });
  return chars
    .filter((ch, i) => paired.has(i) || ch < '\u2066' || ch > '\u2069')
    .join('');
}

/** Named {placeholder} interpolation. Unknown names stay literal so a gap
 * stays visible instead of silently vanishing. */
function interpolate(pattern, values) {
  if (!values) return pattern;
  // In a right-to-left page each value is isolated: a time, a code or an
  // English name keeps its own order instead of mixing with the sentence.
  return pattern.replace(PLACEHOLDER_PATTERN, (literal, name) => {
    if (!Object.hasOwn(values, name)) return literal;
    const value = pairedIsolates(String(values[name]));
    return value === '' ? value : isolate(value);
  });
}

/** A catalog string with something to show; an empty one counts as missing. */
const filled = (value) => typeof value === 'string' && value.trim() !== '';

// A host application's own text for messages Core shows (setMessageOverrides),
// by locale: { en: { 'English key': 'Its text' }, de: { … } }.
let overrides = Object.freeze({});

/**
 * Show a host application's own text for Core's messages. `messages` maps a
 * locale (`en` included) to entries keyed as the catalogs are: the English
 * text, `context|text` for a t() context, the English plural for tn() (whose
 * entry is a `{one, other, …}` object). An overridden message shows the host's
 * text in the active locale, else the host's English, else Core's. Each call
 * replaces the previous overrides; `{}` removes them. Call it before views
 * render: onLocaleChange listeners word their text again at once, but a view
 * already drawn keeps its text until it next renders. A t() entry is text, a
 * tn() entry `{one, other, …}` forms worded in its locale; any other entry is
 * ignored.
 * @param {Record<string, Record<string, string|Record<string, string>>>} messages
 */
export function setMessageOverrides(messages) {
  const next = {};
  for (const [locale, entries] of Object.entries(messages ?? {})) {
    const code = normalizeLocale(locale);
    if (!code || !entries || typeof entries !== 'object') continue;
    const own = Object.fromEntries(
      Object.entries(entries).map(([key, entry]) => [
        key,
        entry && typeof entry === 'object'
          ? Object.freeze({ ...entry })
          : entry,
      ]),
    );
    next[code] = Object.freeze({ ...next[code], ...own });
  }
  overrides = Object.freeze(next);
  notifyLocaleChange();
}

/** A host's entry for t() is text; for tn() plural forms with an `other`. */
const usable = (entry, plural) =>
  plural
    ? Boolean(entry) && typeof entry === 'object' && filled(entry.other)
    : filled(entry);

function overrideEntry(locale, text) {
  const entries = overrides[locale];
  return entries && Object.hasOwn(entries, text) ? entries[text] : undefined;
}

/** The locale overriddenEntry() last found an entry in. */
let overrideFoundIn = DEFAULT_LOCALE;

/**
 * The host's entry for a message, in the active locale or else in English,
 * or undefined; `overrideFoundIn` then names the locale it is worded in
 * (whose plural rules pick its form). t() runs this for every label drawn on
 * every frame, so it builds nothing.
 */
function overriddenEntry(text, plural = false) {
  const locale = getLocale();
  let entry = overrideEntry(locale, text);
  if (usable(entry, plural)) {
    overrideFoundIn = locale;
    return entry;
  }
  if (locale !== DEFAULT_LOCALE) {
    entry = overrideEntry(DEFAULT_LOCALE, text);
    if (usable(entry, plural)) {
      overrideFoundIn = DEFAULT_LOCALE;
      return entry;
    }
  }
  return undefined;
}

function lookup(text) {
  const host = overriddenEntry(text);
  return host !== undefined ? host : catalogEntry(text);
}

/** Core's own catalog entry for a message in the active locale. */
function catalogEntry(text) {
  const catalog = CATALOGS.get(getLocale());
  if (!catalog) return undefined;
  const entry = Object.hasOwn(catalog, text) ? catalog[text] : undefined;
  if (filled(entry) || (entry && typeof entry === 'object')) return entry;
  warnMissing(text);
  return undefined;
}

/**
 * Translate English source text into the active locale.
 * @param {string} text English text, e.g. 'Hold Space to talk'
 * @param {object} [values] Named interpolation values. `context` tells
 *   apart identical English with different meanings: t('Clear', { context:
 *   'action' }) is the catalog entry "action|Clear"; English is unchanged.
 * @returns {string}
 */
export function t(text, values) {
  const entry = lookup(values?.context ? `${values.context}|${text}` : text);
  return interpolate(typeof entry === 'string' ? entry : text, values);
}

/**
 * Translate a count-dependent message. The catalog entry for `other` holds
 * one form per Intl.PluralRules category of the locale ({ one, few, many, other }
 * for Russian). `{count}` is always available to the pattern: the raw number,
 * unless `values.count` gives its display text, e.g. `formatNumber(n)`.
 * @param {number} count
 * @param {string} one English singular, e.g. '{count} camera'
 * @param {string} other English plural, e.g. '{count} cameras'
 * @param {object} [values] Extra interpolation values; a `count` here is
 *   shown in place of the number (the plural form still follows `count`)
 * @returns {string}
 */
export function tn(count, one, other, values) {
  const hostForms = overriddenEntry(other, true);
  if (hostForms !== undefined) {
    const category = pluralRules(overrideFoundIn).select(count);
    const pattern = filled(hostForms[category])
      ? hostForms[category]
      : hostForms.other;
    return interpolate(pattern, { count, ...values });
  }
  const entry = catalogEntry(other);
  const category = pluralRules(getLocale()).select(count);
  let pattern;
  const forms = entry && typeof entry === 'object' ? entry : null;
  if (forms && (filled(forms[category]) || filled(forms.other))) {
    pattern = filled(forms[category]) ? forms[category] : forms.other;
  } else {
    pattern = pluralRules(DEFAULT_LOCALE).select(count) === 'one' ? one : other;
  }
  return interpolate(pattern, { count, ...values });
}

/**
 * Translate text that may be ours or may come from a provider: a catalog
 * entry is used when there is one, anything else shows as given, without a
 * missing-translation warning.
 */
export function translateKnown(text) {
  if (typeof text !== 'string') return text;
  const host = overriddenEntry(text);
  if (host !== undefined) return host;
  const catalog = CATALOGS.get(getLocale());
  if (!catalog) return text;
  const entry = Object.hasOwn(catalog, text) ? catalog[text] : undefined;
  return filled(entry) ? entry : text;
}

/** Mark English text that is stored in data and translated later by t(). */
export function msg(text) {
  return text;
}

/**
 * Mark a count-dependent message stored in data and worded later with
 * tn(): `{text, one, count, values}`, `text` the English plural.
 */
export function msgn(count, one, other, values) {
  return { text: other, one, count, values };
}

const pluralRulesCache = new Map();

function pluralRules(locale) {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

/*
 * Intl formatters are memoized per (kind, locale, options): the constructors
 * are expensive and panels format on refresh paths. The cache is cleared
 * whenever the active locale changes.
 */
const formatterCache = new Map();

function cachedFormatter(kind, Constructor, options) {
  const cacheKey = `${kind}|${getLocale()}|${options ? JSON.stringify(options) : ''}`;
  let formatter = formatterCache.get(cacheKey);
  if (!formatter) {
    formatter = new Constructor(intlLocale(getLocale()), options);
    formatterCache.set(cacheKey, formatter);
  }
  return formatter;
}

/**
 * Locale-aware list (Intl.ListFormat): "A, B and C" in English, "A, B и C"
 * in Russian. A conjunction unless `options` say otherwise.
 */
export function formatList(items, options = { type: 'conjunction' }) {
  return cachedFormatter('list', Intl.ListFormat, options).format(items);
}

/**
 * A word or phrase written in capitals (STALE, ENABLING) as a sentence writes
 * it, by the active language's own casing: "Stale". A chip shows a status
 * word this way.
 * @param {string} text
 */
export function sentenceCase(text) {
  const locale = getLocale();
  const lower = String(text).toLocaleLowerCase(locale);
  return lower.charAt(0).toLocaleUpperCase(locale) + lower.slice(1);
}

/** Locale-aware number formatting (Intl.NumberFormat). */
export function formatNumber(value, options) {
  return cachedFormatter('number', Intl.NumberFormat, options).format(value);
}

/** Locale-aware date/time formatting (Intl.DateTimeFormat). */
export function formatDate(value, options) {
  return cachedFormatter('date', Intl.DateTimeFormat, options).format(value);
}

/** The page's time zone at a time, as its language writes it: "UTC", "GMT+1". */
export function formatTimeZone(value) {
  return cachedFormatter('date', Intl.DateTimeFormat, { timeZoneName: 'short' })
    .formatToParts(value)
    .find((part) => part.type === 'timeZoneName').value;
}

const UTC_STAMP = Object.freeze({
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** Date and time in UTC, e.g. "Sep 22, 2026, 10:15 AM UTC". */
export function formatUtcStamp(value) {
  return formatDate(value, UTC_STAMP);
}

const UTC_DAY_MONTH = Object.freeze({
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});

/**
 * The UTC day and month of a time, for "MM-DD HH:MM UTC" readouts: "10-13" in
 * English, "13.10" in Russian, "13/10" in Spanish, never read as a
 * range. Takes an ISO string (its date part is used as written) or a time.
 * @param {string|number|Date} value
 * @returns {string} '' when the value is not a time.
 */
export function formatUtcDayMonth(value) {
  const written =
    typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  const time = written
    ? Date.UTC(Number(written[1]), Number(written[2]) - 1, Number(written[3]))
    : new Date(value).getTime();
  if (!Number.isFinite(time)) return '';
  if (getLocale() === 'en') return new Date(time).toISOString().slice(5, 10);
  return cachedFormatter('date', Intl.DateTimeFormat, UTC_DAY_MONTH).format(
    time,
  );
}

/**
 * Locale-aware relative time (Intl.RelativeTimeFormat), e.g.
 * formatRelativeTime(-5, 'minute') → '5 minutes ago' / '5 минут назад' /
 * '5分前'.
 */
export function formatRelativeTime(value, unit = 'second', options) {
  const text = cachedFormatter('relative', Intl.RelativeTimeFormat, {
    numeric: 'auto',
    ...options,
  }).format(value, unit);
  // CLDR spaces Japanese (5 分前); the ja catalog writes the number and its
  // unit together (5分前), so the two must not differ on one screen.
  return getLocale() === 'ja'
    ? text.replace(/(?<=\d) (?=\p{Script=Han})/gu, '')
    : text;
}

/** Collapse markup whitespace so a message reads the same in HTML and JS. */
function normalizeMarkupText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Markup opt-in: the element's own English text or attribute is the source.
 *   <span data-i18n>Normal</span>
 *   <button title="Pin" data-i18n-title>…</button>
 * Also data-i18n-aria-label and data-i18n-placeholder. data-i18n-context
 * gives the element's text a context, as t(text, { context }) does:
 *   <option data-i18n data-i18n-context="radio tag">All</option>
 */
const DOCUMENT_TRANSLATION_TARGETS = Object.freeze([
  ['data-i18n', null],
  ['data-i18n-title', 'title'],
  ['data-i18n-aria-label', 'aria-label'],
  ['data-i18n-placeholder', 'placeholder'],
]);

// Per element, the English source a pass read and the text it wrote, so a
// later pass in another locale, English included, starts from the source
// rather than from that text. Text that code wrote since is the new source.
const documentSources = new WeakMap();

/**
 * Translate every opted-in element in `doc` into the active locale. Runs at
 * boot and again after every locale change (the page's own markup, such as
 * a host's, is not rendered by a view).
 * @param {Document|Element} doc
 * @returns {number} Count of element/attribute writes performed.
 */
export function applyDocumentTranslations(doc) {
  if (typeof doc?.querySelectorAll !== 'function') return 0;
  let applied = 0;
  for (const [marker, attribute] of DOCUMENT_TRANSLATION_TARGETS) {
    for (const element of doc.querySelectorAll(`[${marker}]`)) {
      const read = () =>
        attribute
          ? element.getAttribute(attribute)
          : normalizeMarkupText(element.textContent);
      let sources = documentSources.get(element);
      if (!sources) documentSources.set(element, (sources = {}));
      const shown = read();
      const known = sources[marker];
      const source = known && shown === known.written ? known.source : shown;
      sources[marker] = { source, written: shown };
      if (!source) continue;
      const context = attribute
        ? null
        : element.getAttribute?.('data-i18n-context');
      const text = context ? t(source, { context }) : t(source);
      if (text === shown) continue;
      if (attribute) element.setAttribute(attribute, text);
      else element.textContent = text;
      sources[marker].written = read();
      applied += 1;
    }
  }
  return applied;
}

/**
 * Store a locale choice for the next visit and keep the address in step
 * without reloading: ?lang is dropped once the choice is stored, or carries
 * the choice where storage is blocked (share links drop it:
 * ShareLinkManager.copyLink). The hash is kept exactly. setLocale applies
 * the choice to the page.
 * @returns {string} The normalized locale.
 */
export function persistLocale(
  locale,
  {
    location = globalThis.location,
    history = globalThis.history,
    storage,
  } = {},
) {
  const normalized = normalizeLocale(locale) || DEFAULT_LOCALE;
  const stored = writeStoredLocale(normalized, storage);
  try {
    const url = new URL(location.href);
    if (stored) url.searchParams.delete('lang');
    else url.searchParams.set('lang', normalized);
    if (url.href !== location.href) history?.replaceState?.(null, '', url.href);
  } catch {
    // Without a location or history the stored choice still applies.
  }
  return normalized;
}
