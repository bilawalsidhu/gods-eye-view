// Localized region names refer to the same place as the English name.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { localizeAreaName, preloadPlaceNames } from '../ui/placeNames.js';

// [locale, English region name, the other place the value must not name]
const CASES = [
  // es: the Guiana Highlands (South America) are not the Guinea Highlands (Africa).
  ['es', 'Guiana Highlands', /Guinea/],
  // de: the Myeik (Mergui) Archipelago (Myanmar) is not Musandam (Oman).
  ['de', 'Myeik Arch.', /Musandam/],
  // ru: Martin Peninsula (Bakutis Coast) is not the Antarctic Peninsula.
  ['ru', 'Martin Peninsula', /Антарктический/],
  // zh: there are two Cordillera Oriental ranges (Colombia; Peru/Bolivia);
  // one shared name must not say Colombia.
  ['zh-CN', 'Cordillera Oriental', /哥伦比亚/],
  ['zh-Hant', 'Cordillera Oriental', /哥倫比亞/],
];

for (const [locale, name, wrong] of CASES) {
  test(`${locale}: ${name} is not named after another place`, async () => {
    setLocale(locale);
    try {
      assert.equal(await preloadPlaceNames(), true);
      const shown = localizeAreaName(name, 'natural');
      assert.doesNotMatch(shown, wrong, `${locale} ${name}: ${shown}`);
    } finally {
      setLocale('en');
    }
  });
}
