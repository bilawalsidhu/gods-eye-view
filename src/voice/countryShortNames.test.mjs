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

test('countries are named by their short name in every language', async () => {
  const cases = [
    ['de', 'Taiwan', /Republik China/],
    ['es', 'Taiwan', /República de China/],
    ['de', 'China', /Volksrepublik/],
    ['fr', 'China', /République populaire/],
    ['ru', 'China', /Народная Республика/],
    ['zh-CN', 'China', /人民共和国/],
    ['zh-CN', 'North Korea', /民主主义人民共和国/],
    ['de', 'Northern Cyprus', /Türkische Republik/],
    ['es', 'Northern Cyprus', /República Turca/],
  ];
  for (const [locale, name, wrong] of cases) {
    const { title: t } = await inLocale(locale, () => title(`over ${name}`));
    assert.doesNotMatch(t, wrong, `${locale} ${name}: ${t}`);
  }
});
