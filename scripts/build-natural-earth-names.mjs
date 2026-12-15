#!/usr/bin/env node
/**
 * Build the localized names of the Natural Earth countries, seas and natural
 * regions: src/data/local_data/natural_earth/names/<locale>.json, one file per
 * shipped UI language.
 *
 *   node scripts/build-natural-earth-names.mjs [--cache DIR]
 *
 * Each file maps a pack's English name in lower case ("baltic sea",
 * "sweden") to Natural Earth's NAME_<LANG> for that language ("Östersjön",
 * "Sverige"), and lists only names that differ from the English. zh-Hant is converted from the
 * zh-CN names the same way the UI catalog is (scripts/i18n.mjs toZhHant), so
 * place names and UI text share one wording.
 *
 * The keys are the `name` the packs in src/data/local_data/natural_earth
 * carry, so the sources are pinned to the same Natural Earth commit.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchPinned, SOURCES as ADMIN_SOURCES } from './build-admin-packs.mjs';
import { shippedLocales, toZhHant } from './i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = 'src/data/local_data/natural_earth/names';
const NE_COMMIT = 'ca96624a56bd078437bca8184e78163e5039ad19';
const NE_BASE = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${NE_COMMIT}/geojson`;

/** Each source, with the fields its pack takes the English name from. */
const SOURCES = Object.freeze({
  countries: {
    ...ADMIN_SOURCES.countries,
    // build-admin-packs.mjs names a country `ADMIN || NAME_EN || NAME`.
    english: ['ADMIN', 'NAME_EN', 'NAME'],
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
 * Where Natural Earth's name says something other than the English name the
 * card shows (a long official form, or another name for the place), the
 * plain translation of the English name.
 */
const OVERRIDES = Object.freeze({
  Kosovo: { ja: 'コソボ', ru: 'Косово' },
  'Northern Cyprus': {
    he: 'צפון קפריסין',
    ja: '北キプロス',
    ru: 'Северный Кипр',
    uk: 'Північний Кіпр',
    'zh-CN': '北塞浦路斯',
  },
  Palestine: { he: 'פלסטין' },
  Taiwan: { ja: '台湾', uk: 'Тайвань', 'zh-CN': '台湾' },
});

const clean = (value) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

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
      const english = source.english
        .map((field) => clean(properties[field]))
        .find(Boolean);
      if (english) features.push({ english, properties });
    }
  }
  return features;
}

/**
 * English name → this language's name, for names that differ. Keys are lower
 * case: a source can spell a name in capitals ("ALPS") where its pack has
 * "Alps".
 */
function namesFor(features, locale, convert = (text) => text) {
  const field = NE_FIELD[locale === 'zh-Hant' ? 'zh-CN' : locale];
  const overrides = locale === 'zh-Hant' ? 'zh-CN' : locale;
  const names = {};
  for (const { english, properties } of features) {
    const key = english.toLowerCase();
    if (Object.hasOwn(names, key)) continue;
    const local =
      OVERRIDES[english]?.[overrides] || clean(properties[`NAME_${field}`]);
    if (local && local.toLowerCase() !== key) names[key] = convert(local);
  }
  return Object.fromEntries(
    Object.entries(names).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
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
    const names =
      locale === 'zh-Hant'
        ? namesFor(features, locale, (text) => toZhHant(text))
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
            ? 'NAME_ZH, converted like the zh-Hant UI catalog'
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
