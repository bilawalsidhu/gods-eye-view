// Preset place names show in the UI language at the presentation boundary
// (voice results, the Omnibar's city chips, HUD); the preset data stays
// English.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCALES } from '../i18n/shippedLocales.js';
import { setLocale } from '../i18n/index.js';
import { CITY_POIS } from '../cityPois.js';
import {
  KNOWN_PLACE_NAMES,
  localizeAreaName,
  localizePlaceName,
  preloadPlaceNames,
} from './placeNames.js';

test.afterEach(() => setLocale('en'));

test('every preset city has a display name entry', () => {
  for (const city of Object.values(CITY_POIS))
    assert.ok(KNOWN_PLACE_NAMES.includes(city.name), city.name);
});

test('en: place names pass through unchanged', () => {
  setLocale('en');
  for (const name of KNOWN_PLACE_NAMES)
    assert.equal(localizePlaceName(name), name);
});

for (const [locale, tokyo, losAngeles] of [
  ['ru', 'Токио', 'Лос-Анджелес'],
  ['es', 'Tokio', 'Los Ángeles'],
]) {
  test(`${locale}: preset names are translated, other places shown as given`, () => {
    setLocale(locale);
    assert.equal(localizePlaceName('Tokyo'), tokyo);
    assert.equal(localizeAreaName('Tokyo', 'drawn'), 'Tokyo');
    assert.equal(localizeAreaName('Tokyo', null), tokyo);
    assert.equal(localizePlaceName('Los Angeles'), losAngeles);
    assert.equal(localizePlaceName('Ulaanbaatar'), 'Ulaanbaatar');
    assert.equal(localizePlaceName(undefined), undefined);
  });
}

test('sv: Natural Earth countries and seas once their names load', async () => {
  setLocale('sv');
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Baltic Sea');
  assert.equal(await preloadPlaceNames(), true);
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Östersjön');
  assert.equal(localizeAreaName('Sweden', 'country'), 'Sverige');
  assert.equal(localizePlaceName('Sweden'), 'Sweden');
  assert.equal(localizeAreaName('Georgia', 'admin1'), 'Georgia');
  assert.equal(localizeAreaName('Sweden', 'drawn'), 'Sweden');
  assert.equal(localizePlaceName('Ulaanbaatar'), 'Ulaanbaatar');
  setLocale('en');
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Baltic Sea');
  assert.equal(await preloadPlaceNames(), false);
});

// [locale, area level, English name in the pack, name on the card]
const AREA_NAMES = [
  // Short forms from OVERRIDES.
  ['de', 'country', 'Taiwan', 'Taiwan'],
  ['es', 'country', 'Taiwan', 'Taiwán'],
  ['de', 'country', 'China', 'China'],
  ['fr', 'country', 'China', 'Chine'],
  ['ru', 'country', 'China', 'Китай'],
  ['zh-CN', 'country', 'China', '中国'],
  ['zh-CN', 'country', 'North Korea', '朝鲜'],
  ['de', 'country', 'Northern Cyprus', 'Nordzypern'],
  ['es', 'country', 'Northern Cyprus', 'Chipre del Norte'],
  ['ja', 'country', 'Thailand', 'タイ'],
  ['ar', 'country', 'Oman', 'عُمان'],
  ['it', 'country', 'Monaco', 'Monaco'],
  // NAME_IT and NAME_PT are "Taiwan", so the names files have no entry.
  ['it', 'country', 'Taiwan', 'Taiwan'],
  ['pt', 'country', 'Taiwan', 'Taiwan'],
  // The admin-0 row carries Wake Island's names, so the card keeps the English one.
  ['ru', 'country', 'Spratly Islands', 'Spratly Islands'],
  // The UK's four countries come from map units.
  ['sv', 'country', 'Scotland', 'Skottland'],
  ['fr', 'country', 'England', 'Angleterre'],
  // The "Inner Sea" in marine.json is the Seto Inland Sea.
  ['fr', 'natural', 'Inner Sea', 'mer intérieure de Seto'],
  // zh-CN is NAME_ZH in Simplified characters.
  ['zh-CN', 'natural', 'Bay of Bengal', '孟加拉湾'],
  ['zh-CN', 'natural', 'Gulf of Finland', '芬兰湾'],
  ['zh-CN', 'natural', 'Strait of Gibraltar', '直布罗陀海峡'],
  // zh-Hant keeps the transliterated 里 of zh-CN (马里 → 馬里).
  ['zh-Hant', 'country', 'Mali', '馬里'],
  // Where NAME_<LANG> names another, a wider or a narrower place.
  ['ru', 'natural', 'Bali Sea', 'море Бали'],
  ['uk', 'natural', 'Gulf of Buli', 'затока Булі'],
  ['ru', 'natural', 'Bight of Benin', 'Бенинский залив'],
  ['uk', 'natural', 'Columbia River', 'річка Колумбія'],
  ['fr', 'natural', 'Franklin Bay', 'baie Franklin'],
  ['fr', 'natural', 'Guba Gusinaya', 'Guba Gusinaya'],
  ['ar', 'natural', 'Korea Strait', 'مضيق كوريا'],
  ['ar', 'natural', 'George VI Sound', 'مضيق جورج السادس'],
  ['it', 'natural', 'George VI Sound', 'George VI Sound'],
  ['pt', 'natural', 'George VI Sound', 'George VI Sound'],
  ['sv', 'natural', 'George VI Sound', 'George VI Sound'],
  ['ru', 'natural', 'Inner Seas', 'Inner Seas'],
  ['sv', 'natural', 'Inner Seas', 'Inner Seas'],
  ['fr', 'country', 'Sint Maarten', 'Sint Maarten'],
  ['fr', 'country', 'Saint Martin', 'Saint-Martin'],
  // ru, uk and he: a sea name without a water word stays English; one with a water word (Финский залив) is translated.
  ['ru', 'natural', 'Gulf of Maine', 'Gulf of Maine'],
  ['uk', 'natural', 'Gulf of Maine', 'Gulf of Maine'],
  ['ru', 'natural', 'San Francisco Bay', 'San Francisco Bay'],
  ['ru', 'natural', 'Gulf of Martaban', 'Gulf of Martaban'],
  ['he', 'natural', 'Lützow-Holm Bay', 'Lützow-Holm Bay'],
  ['he', 'natural', 'Mackenzie Bay', 'Mackenzie Bay'],
  ['ru', 'natural', 'Gulf of Finland', 'Финский залив'],
  // Russian names omit dictionary stress marks.
  ['ru', 'natural', 'Stettiner Haff', 'Щецинский залив'],
];

test('countries and seas are named in the UI language', async () => {
  for (const [locale, level, english, expected] of AREA_NAMES) {
    setLocale(locale);
    await preloadPlaceNames();
    assert.equal(localizeAreaName(english, level), expected, `${locale} ${english}`);
  }
});

const naturalEarth = (file) =>
  JSON.parse(
    readFileSync(
      new URL(`../data/local_data/natural_earth/${file}`, import.meta.url),
      'utf8',
    ),
  );

test('no names file translates a natural region', () => {
  const keys = (pack) =>
    naturalEarth(pack).features.map(({ name }) =>
      name.replace(/\s+/g, ' ').trim().toLowerCase(),
    );
  const translated = new Set([
    ...keys('countries.json'),
    ...keys('marine.json'),
  ]);
  const regions = keys('regions.json').filter((key) => !translated.has(key));
  for (const locale of LOCALES.filter((locale) => locale !== 'en')) {
    const { names } = naturalEarth(`names/${locale}.json`);
    assert.deepEqual(
      regions.filter((key) => Object.hasOwn(names, key)),
      [],
      locale,
    );
  }
});

test('zh-Hant keeps the transliterated 里 of zh-CN', () => {
  const cn = naturalEarth('names/zh-CN.json').names;
  const hant = naturalEarth('names/zh-Hant.json').names;
  // OVERRIDES keeps 裡海 for the Caspian on purpose.
  const turned = Object.entries(hant).filter(
    ([key, value]) =>
      key !== 'caspian sea' &&
      [...value].some((ch, i) => ch === '裡' && [...(cn[key] || '')][i] === '里'),
  );
  assert.deepEqual(
    turned.map(([key, value]) => `${key}=${value}`),
    [],
  );
});
