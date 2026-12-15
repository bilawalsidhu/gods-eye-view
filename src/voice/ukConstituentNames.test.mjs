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

test('UK constituent countries are named in the UI language', async () => {
  const sv = await inLocale('sv', () => title('over Scotland'));
  assert.match(sv.title, /över Skottland$/);
  const fr = await inLocale('fr', () => title('over England'));
  assert.match(fr.title, /Angleterre$/);
});
