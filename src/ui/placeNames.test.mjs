// Preset place names show in the UI language at the presentation boundary
// (voice results, the Omnibar's city chips, HUD); the preset data stays
// English.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('sv: Natural Earth countries, seas and regions once their names load', async () => {
  setLocale('sv');
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Baltic Sea');
  assert.equal(await preloadPlaceNames(), true);
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Östersjön');
  assert.equal(localizeAreaName('Sweden', 'country'), 'Sverige');
  assert.equal(localizePlaceName('Sweden'), 'Sweden');
  assert.equal(localizeAreaName('Georgia', 'admin1'), 'Georgia');
  assert.equal(localizeAreaName('Sweden', 'drawn'), 'Sweden');
  // The source spells it "ALPS"; the pack, and the lookup, "Alps".
  assert.equal(localizeAreaName('Alps', 'natural'), 'Alperna');
  assert.equal(localizePlaceName('Ulaanbaatar'), 'Ulaanbaatar');
  setLocale('en');
  assert.equal(localizeAreaName('Baltic Sea', 'natural'), 'Baltic Sea');
  assert.equal(await preloadPlaceNames(), false);
});

// [locale, area level, English name in the pack, name on the card]
const AREA_NAMES = [
  // Short country names.
  ['de', 'country', 'Taiwan', 'Taiwan'],
  ['es', 'country', 'Taiwan', 'Taiwán'],
  ['it', 'country', 'Taiwan', 'Taiwan'],
  ['pt', 'country', 'Taiwan', 'Taiwan'],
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
  ['sv', 'natural', 'Karelia', 'Karelen'],
  // A country keeps its own name when a same-name region differs.
  ['es', 'country', 'India', 'India'],
  ['it', 'country', 'India', 'India'],
  ['es', 'country', 'Malta', 'Malta'],
  ['it', 'country', 'Mauritius', 'Mauritius'],
  ['pt', 'country', 'Sri Lanka', 'Sri Lanka'],
  // The admin-0 row carries Wake Island's names. Use the region row.
  ['sv', 'country', 'Spratly Islands', 'Spratlyöarna'],
  ['ru', 'country', 'Spratly Islands', 'Острова Спратли'],
  ['ja', 'country', 'Spratly Islands', '南沙諸島'],
  ['de', 'country', 'Spratly Islands', 'Spratly-Inseln'],
  ['sv', 'country', 'Scotland', 'Skottland'],
  ['fr', 'country', 'England', 'Angleterre'],
  // The "Inner Sea" in marine.json is the Seto Inland Sea.
  ['fr', 'natural', 'Inner Sea', 'mer intérieure de Seto'],
  ['zh-CN', 'natural', 'Bay of Bengal', '孟加拉湾'],
  ['zh-CN', 'natural', 'Gulf of Finland', '芬兰湾'],
  ['zh-CN', 'natural', 'Strait of Gibraltar', '直布罗陀海峡'],
  ['zh-CN', 'natural', 'Alaska Peninsula', '阿拉斯加半岛'],
  // The region pack uses two spaces where the names files use one.
  ['sv', 'natural', 'Ellesmere  Island', 'Ellesmereön'],
  ['ru', 'natural', 'Cordillera  Real', 'Кордильера-Реаль'],
];

test('countries, seas and regions are named in the UI language', async () => {
  for (const [locale, level, english, expected] of AREA_NAMES) {
    setLocale(locale);
    await preloadPlaceNames();
    assert.equal(localizeAreaName(english, level), expected, `${locale} ${english}`);
  }
});
