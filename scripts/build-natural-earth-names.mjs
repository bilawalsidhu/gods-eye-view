#!/usr/bin/env node
/**
 * Build src/data/local_data/natural_earth/names/<locale>.json: the Natural
 * Earth country, sea and natural-region names in each shipped UI language
 * (schema: that folder's README, "Place names").
 *
 *   node scripts/build-natural-earth-names.mjs [--cache DIR]
 *
 * The keys are the names the packs beside those files carry, so the sources
 * are pinned to the packs' Natural Earth commit.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchPinned,
  NE_BASE,
  NE_COMMIT,
  SOURCES as ADMIN_SOURCES,
} from './build-admin-packs.mjs';
import { shippedLocales, toZhHant } from './i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = 'src/data/local_data/natural_earth/names';
let t2cn;
/** NAME_ZH mixes Traditional and Simplified characters; zh-CN shows Simplified. */
const toSimplified = (text) =>
  (t2cn ??= createRequire(import.meta.url)('opencc-js/t2cn').Converter({
    from: 't',
    to: 'cn',
  }))(text);

/** Each source, with the fields its pack takes the English name from. */
const SOURCES = Object.freeze({
  countries: {
    ...ADMIN_SOURCES.countries,
    // build-admin-packs.mjs names a country `ADMIN || NAME_EN || NAME`.
    english: ['ADMIN', 'NAME_EN', 'NAME'],
  },
  mapUnits: {
    ...ADMIN_SOURCES.mapUnits,
    // build-admin-packs.mjs adds the UK's four countries by GEOUNIT.
    english: ['GEOUNIT'],
    keep: (properties) => properties.ADM0_A3 === 'GBR',
  },
  marine: {
    url: `${NE_BASE}/ne_10m_geography_marine_polys.geojson`,
    sha256: '53f865e8ffa966cdd402145c82c5cd14ee7ce974cd0eb9a3f59f03a4cfd2d66c',
    english: ['NAME'],
  },
  regions: {
    url: `${NE_BASE}/ne_10m_geography_regions_polys.geojson`,
    sha256: 'b7b26e50ea917d3696aec87f932def2bf5f890f5770e441d59c162c6f4c92a77',
    english: ['NAME'],
  },
});

/** Natural Earth's field suffix for each UI language. */
const NE_FIELD = Object.freeze({
  ar: 'AR',
  de: 'DE',
  es: 'ES',
  fr: 'FR',
  he: 'HE',
  it: 'IT',
  ja: 'JA',
  pt: 'PT',
  ru: 'RU',
  sv: 'SV',
  uk: 'UK',
  'zh-CN': 'ZH',
});

/** Plain translations where NAME_<LANG> is a long official form or another name for the place. */
const OVERRIDES = Object.freeze({
  China: {
    de: 'China',
    fr: 'Chine',
    he: 'סין',
    ja: '中国',
    ru: 'Китай',
    uk: 'Китай',
    'zh-CN': '中国',
  },
  Cyprus: { de: 'Zypern' },
  Czechia: { es: 'Chequia', it: 'Cechia' },
  Haiti: { ru: 'Гаити' },
  'Inner Sea': { fr: 'mer intérieure de Seto' },
  Ireland: { ar: 'أيرلندا', pt: 'Irlanda' },
  Karelia: {
    ar: 'كاريليا',
    de: 'Karelien',
    ja: 'カレリア',
    pt: 'Carélia',
    uk: 'Карелія',
    'zh-CN': '卡累利阿',
  },
  Kosovo: { ja: 'コソボ', ru: 'Косово' },
  Mali: { ja: 'マリ' },
  Moldova: { de: 'Moldau' },
  'North Atlantic Ocean': {
    ar: 'شمال المحيط الأطلسي',
    de: 'Nordatlantik',
    es: 'océano Atlántico Norte',
    fr: 'océan Atlantique Nord',
    he: 'צפון האוקיינוס האטלנטי',
    it: 'oceano Atlantico settentrionale',
    ja: '北大西洋',
    pt: 'Oceano Atlântico Norte',
    ru: 'Северная Атлантика',
    sv: 'Nordatlanten',
    uk: 'Північна Атлантика',
    'zh-CN': '北大西洋',
  },
  'North Korea': {
    ja: '北朝鮮',
    ru: 'Северная Корея',
    uk: 'Північна Корея',
    'zh-CN': '朝鲜',
  },
  'North Pacific Ocean': {
    ar: 'شمال المحيط الهادئ',
    de: 'Nordpazifik',
    es: 'océano Pacífico Norte',
    fr: 'océan Pacifique Nord',
    he: 'צפון האוקיינוס השקט',
    it: 'oceano Pacifico settentrionale',
    ja: '北太平洋',
    pt: 'Oceano Pacífico Norte',
    ru: 'северная часть Тихого океана',
    sv: 'norra Stilla havet',
    uk: 'північна частина Тихого океану',
    'zh-CN': '北太平洋',
  },
  'Northern Cyprus': {
    de: 'Nordzypern',
    es: 'Chipre del Norte',
    he: 'צפון קפריסין',
    ja: '北キプロス',
    pt: 'Chipre do Norte',
    ru: 'Северный Кипр',
    uk: 'Північний Кіпр',
    'zh-CN': '北塞浦路斯',
  },
  Palau: { uk: 'Палау' },
  Palestine: { he: 'פלסטין' },
  'South Africa': { ja: '南アフリカ', uk: 'Південна Африка' },
  'South Atlantic Ocean': {
    ar: 'جنوب المحيط الأطلسي',
    de: 'Südatlantik',
    es: 'océano Atlántico Sur',
    fr: 'océan Atlantique Sud',
    he: 'דרום האוקיינוס האטלנטי',
    it: 'oceano Atlantico meridionale',
    ja: '南大西洋',
    pt: 'Oceano Atlântico Sul',
    ru: 'Южная Атлантика',
    sv: 'Sydatlanten',
    uk: 'Південна Атлантика',
    'zh-CN': '南大西洋',
  },
  'South Korea': { ja: '韓国', ru: 'Южная Корея', 'zh-CN': '韩国' },
  'South Pacific Ocean': {
    ar: 'جنوب المحيط الهادئ',
    de: 'Südpazifik',
    es: 'océano Pacífico Sur',
    fr: 'océan Pacifique Sud',
    he: 'דרום האוקיינוס השקט',
    it: 'oceano Pacifico meridionale',
    ja: '南太平洋',
    pt: 'Oceano Pacífico Sul',
    ru: 'южная часть Тихого океана',
    sv: 'södra Stilla havet',
    uk: 'південна частина Тихого океану',
    'zh-CN': '南太平洋',
  },
  Taiwan: {
    de: 'Taiwan',
    es: 'Taiwán',
    it: 'Taiwan',
    ja: '台湾',
    pt: 'Taiwan',
    uk: 'Тайвань',
    'zh-CN': '台湾',
  },
});
const OVERRIDE_BY_KEY = new Map(
  Object.entries(OVERRIDES).map(([name, names]) => [name.toLowerCase(), names]),
);

/** Admin-0 rows whose NAME_<LANG> names another place (Spratly Islands
 *  carries Wake Island's names); the natural-region row of the same name
 *  names them instead. */
const MISNAMED_COUNTRIES = new Set(['spratly islands']);

/** Words a name in capitals keeps in lower case ("Tierra de Arnhem"). */
const LOWER_WORDS = new Set([
  'de',
  'del',
  'des',
  'du',
  'da',
  'do',
  'di',
  'la',
  'las',
  'los',
  'el',
  'y',
  'e',
  'et',
  'und',
  'von',
]);

/** A name the source wrote in capitals, in title case; short ones (USA, КНДР) stay. */
function fromCapitals(value, locale) {
  if (
    value !== value.toLocaleUpperCase(locale) ||
    value.replace(/\P{Lu}/gu, '').length < 5
  )
    return value;
  return value
    .toLocaleLowerCase(locale)
    .replace(/(^|[\s-])(\p{L}+)/gu, (match, before, word) =>
      before && LOWER_WORDS.has(word)
        ? match
        : before + word[0].toLocaleUpperCase(locale) + word.slice(1),
    );
}

const clean = (value) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const localName = (value) =>
  clean(typeof value === 'string' ? value.replaceAll('_', ' ') : value);

/** Feature properties with upper-case keys (marine uses lower case). */
const upperKeys = (properties) =>
  Object.fromEntries(
    Object.entries(properties || {}).map(([key, value]) => [
      key.toUpperCase(),
      value,
    ]),
  );

async function readSources() {
  const features = [];
  for (const [name, source] of Object.entries(SOURCES)) {
    const { bytes } = await fetchPinned(name, source);
    for (const feature of JSON.parse(bytes.toString('utf8')).features) {
      const properties = upperKeys(feature.properties);
      if (source.keep && !source.keep(properties)) continue;
      const english = source.english
        .map((field) => clean(properties[field]))
        .find(Boolean);
      if (!english) continue;
      if (name === 'countries' && MISNAMED_COUNTRIES.has(english.toLowerCase()))
        continue;
      features.push({ english, properties });
    }
  }
  return features;
}

/**
 * English name → this language's name, for names that differ. Keys are lower
 * case: a source can spell a name in capitals ("ALPS") where its pack has
 * "Alps".
 */
function namesFor(features, locale) {
  const hant = locale === 'zh-Hant';
  const base = hant ? 'zh-CN' : locale;
  const field = NE_FIELD[base];
  const convert = hant
    ? (text) => toZhHant(toSimplified(text))
    : base === 'zh-CN'
      ? toSimplified
      : (text) => text;
  const names = {};
  const seen = new Set();
  for (const { english, properties } of features) {
    const key = english.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const local =
      OVERRIDE_BY_KEY.get(key)?.[base] ||
      fromCapitals(localName(properties[`NAME_${field}`]), base);
    if (local && local.toLowerCase() !== key) names[key] = convert(local);
  }
  return Object.fromEntries(
    Object.keys(names)
      .sort()
      .map((key) => [key, names[key]]),
  );
}

async function main() {
  const features = await readSources();
  const locales = shippedLocales();
  const missing = locales.filter(
    (locale) => locale !== 'zh-Hant' && !NE_FIELD[locale],
  );
  if (missing.length)
    throw new Error(`No Natural Earth name field for ${missing.join(', ')}`);
  await mkdir(path.join(ROOT, OUT_DIR), { recursive: true });
  for (const locale of locales) {
    const names = namesFor(features, locale);
    const file = {
      meta: {
        title: `Natural Earth place names (${locale})`,
        sources: Object.values(SOURCES).map(({ url, sha256 }) => ({
          url,
          sha256,
        })),
        commit: NE_COMMIT,
        license:
          'Public domain (https://www.naturalearthdata.com/about/terms-of-use/)',
        field:
          locale === 'zh-Hant'
            ? 'NAME_ZH in Simplified characters, converted like the zh-Hant UI catalog'
            : locale === 'zh-CN'
              ? 'NAME_ZH, converted to Simplified characters (OpenCC t→cn)'
              : `NAME_${NE_FIELD[locale]}`,
        overrides: 'OVERRIDES in the script',
        script: 'scripts/build-natural-earth-names.mjs',
      },
      names,
    };
    const relative = `${OUT_DIR}/${locale}.json`;
    const text = `${JSON.stringify(file)}\n`;
    await writeFile(path.join(ROOT, relative), text);
    console.log(
      `${relative}: ${Object.keys(names).length} names, ${Buffer.byteLength(text)} bytes`,
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
