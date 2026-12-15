import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { presentResult } from './resultDisplay.js';

const result = (name, source) => ({
  ok: true,
  count: 3,
  complete: true,
  partial: false,
  feedState: 'nominal',
  unanswered: [],
  items: [],
  coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
  scopeLabel: `inside ${name}`,
  display: { scope: `inside ${name} · ${source}` },
});

test('sv: an unnamed drawn or outlined area reads Swedish on the card', async () => {
  setLocale('sv');
  try {
    await preloadPlaceNames();
    for (const [name, source] of [
      ['the drawn area', 'drawn by hand'],
      ['the outlined area', 'map outline'],
    ]) {
      const { display } = presentResult('analyst_query', result(name, source));
      assert.doesNotMatch(display.title, /the (drawn|outlined) area/);
      assert.doesNotMatch(display.lines[0], /the (drawn|outlined) area/);
    }
  } finally {
    setLocale('en');
  }
});
