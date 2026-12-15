import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { presentResult } from './resultDisplay.js';

const title = (scope) =>
  presentResult('analyst_query', {
    ok: true,
    count: 3,
    complete: true,
    partial: false,
    feedState: 'nominal',
    unanswered: [],
    scopeLabel: scope,
    display: { scope: `${scope} · Natural Earth`, areaLevel: 'country' },
    coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
    items: [],
  }).display;

async function inLocale(locale, fn) {
  setLocale(locale);
  try {
    await preloadPlaceNames();
    return await fn();
  } finally {
    setLocale('en');
  }
}

test('a country keeps its own name when a same-name region differs', async () => {
  const cases = [
    ['es', 'India', /subcontinente/],
    ['it', 'India', /subcontinente/],
    ['es', 'Malta', /Isla de Malta/],
    ['it', 'Mauritius', /isola di/],
    ['it', 'Taiwan', /Formosa/],
    ['pt', 'Taiwan', /Formosa/],
    ['pt', 'Sri Lanka', /Seri Lanca/],
  ];
  for (const [locale, name, wrong] of cases) {
    const { title: t } = await inLocale(locale, () => title(`over ${name}`));
    assert.doesNotMatch(t, wrong, `${locale} ${name}: ${t}`);
  }
});
