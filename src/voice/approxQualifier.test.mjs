// Shortening an area name keeps the approximate-outline qualifier and source.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { attachVoiceResult as withSpeech } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

function line(name) {
  const result = {
    ok: true,
    count: 3,
    complete: true,
    scopeLabel: `inside ${name}`,
    coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
    display: { scope: `inside ${name} (approximate outline) · map outline` },
    items: [],
  };
  const shaped = withSpeech('analyst_query', result, {});
  return voiceCardView(
    [
      {
        type: 'action-call',
        callId: 'c1',
        name: 'analyst_query',
        arguments: {},
      },
      {
        type: 'action-result',
        callId: 'c1',
        name: 'analyst_query',
        result: shaped,
      },
    ].reduce(reduceVoiceCard, initialVoiceCardState()),
  ).result.lines[0];
}

for (const [locale, qualifier, source] of [
  ['fr', 'contour approximatif', 'contour sur la carte'],
  ['en', 'approximate outline', 'map outline'],
]) {
  for (const name of [
    'Cathédrale Notre-Dame de Strasbourg',
    'The northern approach to the international airport terminal',
  ]) {
    test(`${locale}: a shortened area line keeps the approximate qualifier (${name.length} chars)`, () => {
      setLocale(locale);
      try {
        const text = line(name);
        assert.ok(text.includes(`(${qualifier})`), text);
        assert.ok(text.endsWith(` · ${source}`), text);
        assert.ok(text.replace(/[⁦-⁩]/g, '').length <= 80, text);
      } finally {
        setLocale('en');
      }
    });
  }
}
