// Localized region names refer to the same place as the English name, where
// Natural Earth's NAME_<LANG> names another, a wider or a narrower place.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { localizeAreaName, preloadPlaceNames } from '../ui/placeNames.js';

// [locale, English name, level, expected name]
const CASES = [
  // es: the Guiana Highlands (South America), not the Guinea Highlands (Africa).
  ['es', 'Guiana Highlands', 'natural', 'Macizo Guayanés'],
  // zh: the highlands, not the wider Guiana Shield.
  ['zh-CN', 'Guiana Highlands', 'natural', '圭亚那高原'],
  // de: the Myeik (Mergui) Archipelago (Myanmar), not Musandam (Oman).
  ['de', 'Myeik Arch.', 'natural', 'Mergui-Archipel'],
  // zh: an archipelago, not an arch.
  ['zh-CN', 'Myeik Arch.', 'natural', '丹老群岛'],
  ['zh-Hant', 'Riau Arch.', 'natural', '廖內群島'],
  // ru: Martin Peninsula (Bakutis Coast), not the Antarctic Peninsula.
  ['ru', 'Martin Peninsula', 'natural', 'полуостров Мартина'],
  // zh: neither Cordillera says which country it is in.
  ['zh-CN', 'Cordillera Oriental', 'natural', '东部山脉'],
  ['zh-Hant', 'Cord. Occidental', 'natural', '西部山脈'],
  // ru, uk: a sea is not its island, nor a gulf its country.
  ['ru', 'Bali Sea', 'natural', 'море Бали'],
  ['ru', 'Bight of Benin', 'natural', 'Бенинский залив'],
  ['uk', 'Columbia River', 'natural', 'річка Колумбія'],
  // sv: the Bear Islands (East Siberian Sea), not Bjørnøya (Svalbard).
  ['sv', 'Bear Is.', 'natural', 'Björnöarna'],
  // sv, es: all of Lapland, not its Finnish region.
  ['sv', 'Lapland', 'natural', 'Lappland'],
  ['es', 'Lapland', 'natural', 'Laponia'],
  // fr: one Sayan each, not both under one name.
  ['fr', 'Western Sayan Mts.', 'natural', 'Saïan occidental'],
  // ja: the Southern Ghats, not the Western Ghats.
  ['ja', 'Southern Ghats', 'natural', '南ガーツ山脈'],
  // sv: the Stanovoy Upland, not the Stanovoy Range.
  ['sv', 'Stanovoy Upland', 'natural', 'Stanovojhöglandet'],
  // zh: the island Tubuaï, not the Tubuaï Islands.
  ['zh-CN', 'Tubuaï', 'natural', '土布艾岛'],
  // fr: Sint Maarten and Saint Martin are two countries.
  ['fr', 'Sint Maarten', 'country', 'Sint Maarten'],
  ['fr', 'Saint Martin', 'country', 'Saint-Martin'],
  // pt: the Virgin Islands are not only the American ones.
  ['pt', 'Virgin Is.', 'natural', 'Ilhas Virgens'],
];

for (const [locale, name, level, expected] of CASES) {
  test(`${locale}: ${name} is named as itself`, async () => {
    setLocale(locale);
    try {
      assert.equal(await preloadPlaceNames(), true);
      assert.equal(localizeAreaName(name, level), expected);
    } finally {
      setLocale('en');
    }
  });
}
