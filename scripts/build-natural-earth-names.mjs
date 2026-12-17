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
const toSimplified = createRequire(import.meta.url)('opencc-js/t2cn').Converter(
  {
    from: 't',
    to: 'cn',
  },
);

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
    // The UK's four countries, named as build-admin-packs.mjs names them.
    english: [ADMIN_SOURCES.mapUnits.nameField],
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
 * names another, a wider or a narrower place (the whole ocean for its northern
 * half, the island for the sea beside it). A value equal to the English name
 * drops the entry, so the card keeps the English name.
 */
const OVERRIDES = Object.freeze({
  'alaska peninsula': {
    he: 'חצי האי אלסקה',
    ru: 'полуостров Аляска',
    uk: 'півострів Аляска',
  },
  appennini: {
    de: 'Apennin',
    es: 'Apeninos',
    fr: 'Apennins',
    it: 'Appennini',
    'zh-CN': '亚平宁山脉',
  },
  'bali sea': { ru: 'море Бали', uk: 'море Балі' },
  'baltic plains': { de: 'Baltische Ebenen', sv: 'Baltiska slätterna' },
  'banks island': { he: 'האי בנקס', ru: 'остров Банкс', uk: 'острів Бенкс' },
  'banks pen.': {
    he: 'חצי האי בנקס',
    ru: 'полуостров Банкс',
    uk: 'півострів Банкс',
  },
  'bear is.': {
    de: 'Bäreninseln',
    es: 'Islas del Oso',
    fr: 'îles aux Ours',
    it: 'Isole degli Orsi',
    pt: 'Ilhas do Urso',
    sv: 'Björnöarna',
    uk: 'Ведмежі острови',
    'zh-CN': '熊群岛',
  },
  'belyy i.': { ru: 'остров Белый' },
  'bight of benin': { ru: 'Бенинский залив', uk: 'Бенінська затока' },
  'bohol sea': { ru: 'море Бохоль' },
  // 裡海 is the usual Traditional name. TRANSLITERATION alone would give 里海.
  'caspian depression': { 'zh-Hant': '裡海盆地' },
  'caspian sea': { 'zh-Hant': '裡海' },
  'celebes sea': { ru: 'море Сулавеси' },
  'chihuahuan desert': { es: 'Desierto de Chihuahua' },
  'chin hills': { de: 'Chin-Berge' },
  china: {
    de: 'China',
    fr: 'Chine',
    he: 'סין',
    ja: '中国',
    ru: 'Китай',
    uk: 'Китай',
    'zh-CN': '中国',
  },
  'chukchi range': { fr: 'monts Tchouktches' },
  'columbia river': {
    he: 'נהר קולומביה',
    ru: 'река Колумбия',
    uk: 'річка Колумбія',
  },
  'cord. occidental': { 'zh-CN': '西部山脉' },
  'cordillera oriental': { 'zh-CN': '东部山脉' },
  'cumberland sound': { ru: 'залив Камберленд' },
  cyprus: { de: 'Zypern' },
  czechia: { es: 'Chequia', it: 'Cechia' },
  'datu pen.': { fr: 'péninsule de Datu' },
  'disko bay': { ru: 'залив Диско', uk: 'затока Діско' },
  'eastern sayan mts.': { fr: 'Saïan oriental', 'zh-CN': '东萨彦岭' },
  'federated states of micronesia': {
    he: 'מדינות מיקרונזיה המאוגדות',
    pt: 'Estados Federados da Micronésia',
    ru: 'Федеративные Штаты Микронезии',
    uk: 'Федеративні Штати Мікронезії',
  },
  'flinders i.': { uk: 'острів Фліндерс' },
  'foxe basin': { ru: 'бассейн Фокс', uk: 'басейн Фокс' },
  'fraser i.': { ru: 'остров Фрейзер' },
  'ganges plain': { de: 'Gangesebene' },
  'golfo de tehuantepec': {
    ru: 'залив Теуантепек',
    uk: 'затока Теуантепек',
  },
  'gould coast': { ar: 'Gould Coast' },
  'great britain': {
    ru: 'остров Великобритания',
    sv: 'ön Storbritannien',
    uk: 'острів Велика Британія',
  },
  'guiana highlands': { es: 'Macizo Guayanés', 'zh-CN': '圭亚那高原' },
  'guiana shield': {
    ar: 'درع غيانا',
    de: 'Guayana-Schild',
    fr: 'bouclier guyanais',
    he: 'מגן גיאנה',
    it: 'scudo della Guiana',
    ja: 'ギアナ楯状地',
    pt: 'Escudo das Guianas',
    ru: 'Гвианский щит',
    sv: 'Guyanaskölden',
    uk: 'Гвіанський щит',
  },
  'gulf of alaska': { uk: 'затока Аляска' },
  'gulf of boothia': { ru: 'залив Бутия', uk: 'затока Бутія' },
  haiti: { ru: 'Гаити' },
  'hejaz mts.': { fr: 'monts du Hedjaz' },
  hispaniola: { ru: 'остров Гаити', uk: 'острів Гаїті' },
  'îles tubuaï': {
    fr: 'îles Australes',
    it: 'isole Australi',
    ja: 'トゥブアイ諸島',
    uk: 'острови Тубуаї',
  },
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
  'kemp peninsula': { he: 'Kemp Peninsula', ru: 'полуостров Кемп' },
  kosovo: { ja: 'コソボ', ru: 'Косово' },
  kvitøya: { ru: 'Квитёйа', uk: 'Квітейя' },
  lapland: {
    ar: 'لابلاند',
    es: 'Laponia',
    it: 'Lapponia',
    ja: 'ラップランド',
    sv: 'Lappland',
    'zh-CN': '拉普兰',
  },
  'lebanon mts.': { uk: 'хребет Ліван' },
  'leyte gulf': { ru: 'залив Лейте', uk: 'затока Лейте' },
  'long island sound': {
    ru: 'пролив Лонг-Айленд',
    uk: 'протока Лонг-Айленд',
  },
  'mackenzie bay': { ru: 'залив Маккензи' },
  mali: { ja: 'マリ' },
  'marshall archipelago': { fr: 'archipel Marshall', ja: 'マーシャル群島' },
  'martin peninsula': { ru: 'полуостров Мартина' },
  'melville bay': { ru: 'залив Мелвилл' },
  'melville i.': {
    he: 'האי מלוויל',
    ru: 'остров Мелвилл',
    uk: 'острів Мелвілл',
  },
  'melville island': {
    he: 'האי מלוויל',
    ru: 'остров Мелвилл',
    uk: 'острів Мелвілл',
  },
  'melville peninsula': {
    he: 'חצי האי מלוויל',
    ru: 'полуостров Мелвилл',
    uk: 'півострів Мелвілл',
  },
  moldova: { de: 'Moldau' },
  monaco: { it: 'Monaco' },
  'mu us desert': { es: 'Desierto de Mu Us' },
  'myeik arch.': { de: 'Mergui-Archipel', 'zh-CN': '丹老群岛' },
  'new guinea highlands': { fr: 'hautes terres de Nouvelle-Guinée' },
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
  'northern karroo': { es: 'Karoo septentrional' },
  'okhotsk-kolyma upland': {
    de: 'Ochotsk-Kolyma-Bergland',
    ru: 'Охотско-Колымское нагорье',
  },
  oman: { ar: 'عُمان' },
  'ouachita mts.': { sv: 'Ouachitabergen' },
  palau: { uk: 'Палау' },
  palestine: { he: 'פלסטין' },
  'parry islands': { pt: 'Ilhas Parry' },
  'pitcairn i.': { sv: 'Pitcairnön' },
  'planalto central': {
    ar: 'الهضبة الوسطى',
    de: 'Planalto Central',
    es: 'Planalto Central',
    fr: 'Planalto Central',
    it: 'Planalto Central',
    ja: 'ブラジル中央高原',
    pt: 'Planalto Central',
    ru: 'Центральное плато',
    sv: 'Planalto Central',
    uk: 'Центральне плато',
    'zh-CN': '巴西中央高原',
  },
  'prince charles i.': { ru: 'остров Принс-Чарльз' },
  'qiongzhou strait': { ru: 'пролив Цюнчжоу', uk: 'протока Цюнчжоу' },
  'queen charlotte sound': { he: 'Queen Charlotte Sound' },
  'riau arch.': { 'zh-CN': '廖内群岛' },
  'samar sea': { uk: 'море Самар' },
  'samoa is.': { ru: 'острова Самоа', uk: 'острови Самоа' },
  'selat bali': { ar: 'مضيق بالي' },
  'shackleton range': { es: 'Cordillera Shackleton', ru: 'хребет Шеклтон' },
  'sint maarten': {
    es: 'Sint Maarten',
    fr: 'Sint Maarten',
    pt: 'Sint Maarten',
  },
  'somali peninsula': { ru: 'Сомалийский полуостров' },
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
  'southern ghats': {
    ar: 'غاتس الجنوبية',
    ja: '南ガーツ山脈',
    pt: 'Gates do Sul',
    ru: 'Южные Гхаты',
  },
  'st. helena bay': { de: 'St.-Helena-Bucht' },
  'stanovoy upland': { es: 'Altiplano de Stanovoi', sv: 'Stanovojhöglandet' },
  'straits of florida': { ar: 'مضيق فلوريدا' },
  taiwan: {
    de: 'Taiwan',
    es: 'Taiwán',
    ja: '台湾',
    uk: 'Тайвань',
    'zh-CN': '台湾',
  },
  'tassili oua-n-ahaggar': {
    ru: 'Тассили-уан-Ахаггар',
    'zh-CN': '塔西利-瓦-阿哈加尔',
  },
  thailand: { ja: 'タイ' },
  tubuaï: { 'zh-CN': '土布艾岛' },
  'virgin is.': { pt: 'Ilhas Virgens' },
  'western sayan mts.': {
    ar: 'جبال سايان الغربية',
    es: 'Sayanes Occidentales',
    fr: 'Saïan occidental',
  },
  'whitsunday group': {
    de: 'Whitsunday-Inseln',
    fr: 'îles Whitsunday',
    it: 'isole Whitsunday',
    sv: 'Whitsundayöarna',
  },
});

/**
 * Places whose outlines differ but that rightly share a name, in every
 * language (`*`) or in one (zh-CN covers zh-Hant): two islands called
 * Melville Island, one range split at 180°, an island group and its country.
 */
const SHARED_NAMES = Object.freeze({
  '*': [
    ['archipel des comores', 'comoros'],
    ['cabo verde', 'ilhas de cabo verde'],
    ['central valley', 'valle longitudinal'],
    ['cord. occidental', 'cordillera occidental'],
    ['melville i.', 'melville island'],
    ['new caledonia', 'nouvelle-calédonie'],
    ['palau', 'palau is.'],
    ['queen maud mountains', 'queen maude mountains'],
    ['s. nevada', 'sierra nevada'],
    ['selwyn mts.', 'selwyn ra.'],
    ['spitsbergen', 'svalbard'],
  ],
  ru: [['bristol bay', 'bristol channel']],
  'zh-CN': [['black hills', 'montenegro']],
});

/** Words kept in lower case after the first word ("Tierra de Arnhem", "Гиданський півострів"). */
const LOWER_WORDS = {
  es: new Set(['de', 'del']),
  // \p{L}+ stops at the apostrophe, so нагір’я is matched as нагір.
  uk: new Set([
    'гори',
    'хребет',
    'півострів',
    'нагір',
    'дрібносопковик',
    'острови',
    'острів',
    'затока',
    'море',
  ]),
};

function lowerWords(value, locale) {
  const words = LOWER_WORDS[locale];
  if (!words) return value;
  return value.replace(/([\s-])(\p{L}+)/gu, (match, before, word) => {
    const lower = word.toLocaleLowerCase(locale);
    return words.has(lower) ? before + lower : match;
  });
}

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

/** Normalize NAME_<LANG> for the card. */
function fromSource(value, locale, source, key) {
  let text = clean(value);
  // Keep the English fallback for untranslated abbreviations like "Falkland Is.".
  if (text.toLowerCase() === key) return '';
  text = text.replace(/\.$/, '');
  if (locale === 'ru' || locale === 'uk') text = text.replace(/\u0301/g, '');
  text = fromCapitals(text, locale);
  return source === 'marine' || source === 'regions'
    ? lowerWords(text, locale)
    : text;
}

/** Feature properties with upper-case keys (marine uses lower case). */
const upperKeys = (properties) =>
  Object.fromEntries(
    Object.entries(properties || {}).map(([key, value]) => [
      key.toUpperCase(),
      value,
    ]),
  );

/** [west, south, east, north] of a GeoJSON geometry, in degrees. */
function bounds(geometry) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (coordinates) => {
    if (typeof coordinates[0] === 'number') {
      box[0] = Math.min(box[0], coordinates[0]);
      box[1] = Math.min(box[1], coordinates[1]);
      box[2] = Math.max(box[2], coordinates[0]);
      box[3] = Math.max(box[3], coordinates[1]);
    } else coordinates.forEach(visit);
  };
  if (geometry?.coordinates) visit(geometry.coordinates);
  return box;
}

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
      features.push({
        source: name,
        english,
        properties,
        box: bounds(feature.geometry),
      });
    }
  }
  return features;
}

/** Each key's outline bounds, from the feature that names it (as in namesFor). */
function boundsByKey(features) {
  const boxes = new Map();
  for (const { english, box } of features) {
    const key = english.toLowerCase();
    if (!boxes.has(key)) boxes.set(key, box);
  }
  return boxes;
}

/** Intersection over union of two bounds. */
function overlap(a, b) {
  const area = ([west, south, east, north]) =>
    Math.max(0, east - west) * Math.max(0, north - south);
  const common = area([
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ]);
  return common / (area(a) + area(b) - common || 1);
}

/** Two outlines that overlap at least this much are one place under two spellings ("Melville I.", "Melville Island"). */
const SAME_PLACE = 0.5;

/**
 * Places that read the same in a language although their outlines differ:
 * NAME_<LANG> of one of them names the other, or a wider or narrower place.
 */
export function nameClashes(boxes, names, locale) {
  const byName = new Map();
  for (const key of boxes.keys()) {
    const shown = (names[key] || key).toLocaleLowerCase(locale);
    if (!byName.has(shown)) byName.set(shown, []);
    byName.get(shown).push(key);
  }
  const shared = [
    ...SHARED_NAMES['*'],
    ...(SHARED_NAMES[locale === 'zh-Hant' ? 'zh-CN' : locale] || []),
  ];
  const clashes = [];
  for (const [shown, keys] of byName) {
    keys.forEach((a, i) =>
      keys.slice(i + 1).forEach((b) => {
        if (overlap(boxes.get(a), boxes.get(b)) >= SAME_PLACE) return;
        if (shared.some((pair) => pair.includes(a) && pair.includes(b))) return;
        clashes.push(`${locale}: "${shown}" names both "${a}" and "${b}"`);
      }),
    );
  }
  return clashes;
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
  for (const { source, english, properties } of features) {
    const key = english.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const local =
      OVERRIDES[key]?.[locale] ||
      fromSource(properties[`NAME_${field}`], locale, source, key);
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
  const zhCN = namesFor(features, 'zh-CN');
  const packs = locales.map((locale) => [
    locale,
    locale === 'zh-Hant'
      ? Object.fromEntries(
          Object.entries(zhCN).map(([key, value]) => [
            key,
            OVERRIDES[key]?.['zh-Hant'] || toZhHantPlace(value),
          ]),
        )
      : locale === 'zh-CN'
        ? zhCN
        : namesFor(features, locale),
  ]);
  const boxes = boundsByKey(features);
  const clashes = packs.flatMap(([locale, names]) =>
    nameClashes(boxes, names, locale),
  );
  if (clashes.length)
    throw new Error(
      `${clashes.length} names stand for another place; add OVERRIDES or SHARED_NAMES:\n${clashes.join('\n')}`,
    );
  await mkdir(path.join(ROOT, OUT_DIR), { recursive: true });
  for (const [locale, names] of packs) {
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
