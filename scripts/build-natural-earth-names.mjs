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
/** NAME_ZH mixes Traditional and Simplified characters; zh-CN shows Simplified. */
const toSimplified = createRequire(import.meta.url)('opencc-js/t2cn').Converter({
  from: 't',
  to: 'cn',
});

/** OpenCC cn→tw reads 里, 布 and 托 as 裡 (inside), 佈 and 託; in place names they transliterate. */
const TRANSLITERATION = { 裡: '里', 佈: '布', 託: '托' };
const toZhHantPlace = (text) =>
  toZhHant(text).replace(/[裡佈託]/g, (ch) => TRANSLITERATION[ch]);

/** Each source, with the fields its pack takes the English name from. */
const SOURCES = Object.freeze({
  countries: {
    ...ADMIN_SOURCES.countries,
    // The Spratly Islands row carries Wake Island's NAME_<LANG> values.
    // Use the natural-region row for the islands instead.
    keep: (properties) => properties.ADMIN !== 'Spratly Islands',
    // build-admin-packs.mjs names a country `ADMIN || NAME_EN || NAME`.
    english: ['ADMIN', 'NAME_EN', 'NAME'],
  },
  mapUnits: {
    ...ADMIN_SOURCES.mapUnits,
    // build-admin-packs.mjs adds the UK's four countries by GEOUNIT.
    english: ['GEOUNIT'],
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

/**
 * Plain names where NAME_<LANG> is a long official or political form, or
 * names another or a wider place (the whole ocean for its northern half).
 */
const OVERRIDES = Object.freeze({
  'caspian depression': { 'zh-Hant': '裡海盆地' },
  'caspian sea': { 'zh-Hant': '裡海' },
  china: {
    de: 'China',
    fr: 'Chine',
    he: 'סין',
    ja: '中国',
    ru: 'Китай',
    uk: 'Китай',
    'zh-CN': '中国',
  },
  'cordillera oriental': { 'zh-CN': '东部山脉' },
  cyprus: { de: 'Zypern' },
  czechia: { es: 'Chequia', it: 'Cechia' },
  'guiana highlands': { es: 'Macizo Guayanés' },
  haiti: { ru: 'Гаити' },
  'inner sea': { fr: 'mer intérieure de Seto' },
  ireland: { ar: 'أيرلندا', pt: 'Irlanda' },
  karelia: {
    ar: 'كاريليا',
    de: 'Karelien',
    ja: 'カレリア',
    pt: 'Carélia',
    sv: 'Karelen',
    uk: 'Карелія',
    'zh-CN': '卡累利阿',
  },
  kosovo: { ja: 'コソボ', ru: 'Косово' },
  mali: { ja: 'マリ' },
  'martin peninsula': { ru: 'полуостров Мартина' },
  moldova: { de: 'Moldau' },
  monaco: { it: 'Monaco' },
  'myeik arch.': { de: 'Mergui-Archipel' },
  'north atlantic ocean': {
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
  'north korea': {
    ja: '北朝鮮',
    ru: 'Северная Корея',
    uk: 'Північна Корея',
    'zh-CN': '朝鲜',
  },
  'north pacific ocean': {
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
  'northern cyprus': {
    de: 'Nordzypern',
    es: 'Chipre del Norte',
    he: 'צפון קפריסין',
    ja: '北キプロス',
    pt: 'Chipre do Norte',
    ru: 'Северный Кипр',
    uk: 'Північний Кіпр',
    'zh-CN': '北塞浦路斯',
  },
  oman: { ar: 'عُمان' },
  palau: { uk: 'Палау' },
  palestine: { he: 'פלסטין' },
  'south africa': { ja: '南アフリカ', uk: 'Південна Африка' },
  'south atlantic ocean': {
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
  'south korea': { ja: '韓国', ru: 'Южная Корея', 'zh-CN': '韩国' },
  'south pacific ocean': {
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
  taiwan: {
    de: 'Taiwan',
    es: 'Taiwán',
    ja: '台湾',
    uk: 'Тайвань',
    'zh-CN': '台湾',
  },
  thailand: { ja: 'タイ' },
});

/** Words a name in capitals keeps in lower case after its first word ("Tierra de Arnhem", "Гиданський півострів"). */
const LOWER_WORDS = {
  es: new Set(['de', 'del']),
  // \p{L}+ stops at the apostrophe, so нагір’я is matched as нагір.
  uk: new Set(['гори', 'хребет', 'півострів', 'нагір', 'дрібносопковик']),
};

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
      before && LOWER_WORDS[locale]?.has(word)
        ? match
        : before + word[0].toLocaleUpperCase(locale) + word.slice(1),
    );
}

const clean = (value) =>
  typeof value === 'string' ? value.replace(/[\s_]+/g, ' ').trim() : '';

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
  const field = NE_FIELD[locale];
  const convert = locale === 'zh-CN' ? toSimplified : (text) => text;
  const names = {};
  const seen = new Set();
  // SOURCES order is the priority: the first feature with a name takes the key, even when it writes nothing.
  for (const { english, properties } of features) {
    const key = english.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const local =
      OVERRIDES[key]?.[locale] ||
      fromCapitals(clean(properties[`NAME_${field}`]), locale);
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
  const zhCN = namesFor(features, 'zh-CN');
  for (const locale of locales) {
    const names =
      locale === 'zh-Hant'
        ? Object.fromEntries(
            Object.entries(zhCN).map(([key, value]) => [
              key,
              OVERRIDES[key]?.['zh-Hant'] || toZhHantPlace(value),
            ]),
          )
        : locale === 'zh-CN'
          ? zhCN
          : namesFor(features, locale);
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
            ? 'NAME_ZH converted to Simplified (OpenCC t→cn), then to zh-Hant like the UI catalog (toZhHant), keeping 里, 布 and 托'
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
