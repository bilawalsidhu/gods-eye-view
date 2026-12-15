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

// The admin-0 row "Spratly Islands" carries NAME_EN "Wake Island" and Wake's
// translations. Use the regions row (NAME_SV "Spratlyöarna").
test('Spratly Islands is never named as Wake Island', async () => {
  for (const locale of ['sv', 'ru', 'ja', 'de']) {
    const { title: t, lines } = await inLocale(locale, () =>
      title('over Spratly Islands'),
    );
    assert.doesNotMatch(
      `${t} ${lines[0]}`,
      /Wake|Уэйк|ウェーク/,
      `${locale}: ${t}`,
    );
  }
});
