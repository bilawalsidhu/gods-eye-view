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
    display: { scope: `${scope} · Natural Earth`, areaLevel: 'natural' },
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

// marine.json "Inner Sea" is the Seto Inland Sea (130.9–135.4 E, 32.9–34.8 N);
// Natural Earth's NAME_FR for it names the Scottish Inner Seas.
test('fr: the Inner Sea is not named after Scotland', async () => {
  const { title: t } = await inLocale('fr', () => title('over Inner Sea'));
  assert.doesNotMatch(t, /Écosse/, t);
});
