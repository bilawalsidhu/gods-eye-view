import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { localizeAreaName, preloadPlaceNames } from '../ui/placeNames.js';
import { findNaturalRegion } from '../data/naturalEarthRegions.js';

// regions.json stores "Ellesmere  Island" and "Cordillera  Real" with two
// spaces. The generator keys them with one.
test('a packed region name with a double space finds its translation', async () => {
  for (const [locale, query, expected] of [
    ['sv', 'Ellesmere Island', 'Ellesmereön'],
    ['ru', 'Cordillera Real', 'Кордильера-Реаль'],
  ]) {
    const region = await findNaturalRegion(query);
    assert.match(region.name, /\s{2}/, 'the pack name keeps two spaces');
    setLocale(locale);
    try {
      await preloadPlaceNames();
      assert.equal(localizeAreaName(region.name, 'natural'), expected);
    } finally {
      setLocale('en');
    }
  }
});
