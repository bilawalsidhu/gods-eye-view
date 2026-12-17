// A shortened area name never ends in half of a surrogate pair.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { attachVoiceResult as withSpeech } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';
function cardFor(name, result, args = {}) {
  const shaped = withSpeech(name, result, args);
  return voiceCardView(
    [
      { type: 'action-call', callId: 'c1', name, arguments: args },
      { type: 'action-result', callId: 'c1', name, result: shaped },
    ].reduce(reduceVoiceCard, initialVoiceCardState()),
  );
}
const base = {
  ok: true,
  count: 3,
  complete: true,
  partial: false,
  feedState: 'nominal',
  unanswered: [],
  coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
  items: [],
};
for (const locale of ['en', 'sv']) {
  test(`${locale}: a shortened drawn-area name with an emoji stays well-formed`, () => {
    setLocale(locale);
    try {
      for (let n = 50; n <= 60; n++) {
        const scopeLabel = 'inside ' + 'a'.repeat(n) + '😀xyz';
        const view = cardFor('analyst_query', {
          ...base,
          scopeLabel,
          display: {
            scope: scopeLabel + ' · drawn by hand',
            areaLevel: 'drawn',
          },
        });
        const line = view.result.lines[0];
        assert.ok(line.isWellFormed(), `${n}: ${JSON.stringify(line)}`);
      }
    } finally {
      setLocale('en');
    }
  });
}
