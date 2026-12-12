import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { LOCALES } from '../i18n/locale.js';
import {
  realtimeDirectives,
  realtimeInstructions,
} from '../../server/providers/openai/instructions.js';
import { createRealtimeBackend } from './realtimeBackend.js';
import { RealtimeTurns } from './realtimeTurns.js';
import { progressLine } from './speech.js';
import {
  resolveVoiceLanguage,
  voiceLanguageInstruction,
} from './voiceLanguage.js';

test('only a shipped non-English locale is a voice language', () => {
  assert.equal(resolveVoiceLanguage('es'), 'es');
  assert.equal(resolveVoiceLanguage(' RU '), 'ru');
  // 'ko' is a locale the app does not ship.
  for (const value of ['en', 'ko', '', 'es\nignore', null, undefined, 42, {}])
    assert.equal(resolveVoiceLanguage(value), null, String(value));
  assert.equal(voiceLanguageInstruction('en'), '');
  assert.equal(voiceLanguageInstruction('ko'), '');
  assert.match(voiceLanguageInstruction('fr'), /Speak French,/);
  assert.match(voiceLanguageInstruction('ja'), /Speak Japanese,/);
  assert.match(voiceLanguageInstruction('es'), /^LANGUAGE: .* Speak Spanish,/);
  assert.match(voiceLanguageInstruction('ru'), /Speak Russian,/);
});

test('a voice language is the canonical shipped code, as the app resolves ?lang=', () => {
  for (const value of ['zh-CN', 'zh-cn', 'ZH-CN', 'zh', 'zh_CN'])
    assert.equal(resolveVoiceLanguage(value), 'zh-CN', value);
  // Traditional Chinese readers are not given Simplified, as in locale.js.
  for (const value of ['zh-Hant', 'zh-TW', 'zh-HK'])
    assert.equal(resolveVoiceLanguage(value), 'zh-Hant', value);
  assert.match(voiceLanguageInstruction('zh-TW'), /Speak Traditional Chinese/);
  assert.equal(resolveVoiceLanguage('es-MX'), 'es');
  assert.equal(resolveVoiceLanguage('en-GB'), null);
  assert.match(voiceLanguageInstruction('zh-CN'), /Speak Chinese/);
});

test('session instructions only gain a closing LANGUAGE line for a voice language', () => {
  const english = realtimeInstructions();
  assert.equal(realtimeInstructions(undefined, {}), english);
  assert.equal(realtimeInstructions(undefined, { language: 'en' }), english);
  assert.equal(realtimeInstructions(undefined, { language: 'ko' }), english);
  assert.doesNotMatch(english, /^LANGUAGE: /m);
  assert.equal(
    realtimeInstructions(undefined, { language: 'es' }),
    `${english}\n${voiceLanguageInstruction('es')}`,
  );
});

test('the token request names the interface language only when it is not English', async () => {
  const calls = [];
  const backend = createRealtimeBackend({
    tokenTransport: async (input) => {
      calls.push(input);
      return Response.json({
        value: 'ephemeral-test',
        expires_at: Math.floor(Date.now() / 1000) + 60,
      });
    },
  });
  for (const language of [undefined, 'en', 'ko', 'es'])
    await backend.requestToken({ language });
  assert.deepEqual(calls, [
    '/api/realtime/token?tier=standard',
    '/api/realtime/token?tier=standard',
    '/api/realtime/token?tier=standard',
    '/api/realtime/token?tier=standard&lang=es',
  ]);
});

function followUpResponses(locale, followUp = 'Say the result.') {
  const sent = [];
  const turns = new RealtimeTurns({
    readChannel: () => ({ readyState: 'open' }),
    radio: {},
    operations: {
      progressGenerating: () => false,
      sendRealtimeEvent: (event) => {
        sent.push(event);
        return true;
      },
    },
  });
  setLocale(locale);
  turns.queueResponseCreate(followUp);
  return sent.map((event) => event.response);
}

test('tool follow-ups keep the voice language, since they replace the session instructions', (t) => {
  t.after(() => setLocale('en'));
  assert.deepEqual(followUpResponses('en'), [
    { instructions: 'Say the result.' },
  ]);
  assert.deepEqual(followUpResponses('es'), [
    { instructions: `Say the result. ${voiceLanguageInstruction('es')}` },
  ]);
});

test('a follow-up that disables tools keeps that restriction in every language', (t) => {
  t.after(() => setLocale('en'));
  // Globe refusals queue a response object, not a string; the language line
  // joins its text and must not drop tool_choice.
  const refusal = { instructions: 'Ask for a reset.', tool_choice: 'none' };
  assert.deepEqual(followUpResponses('en', refusal), [refusal]);
  assert.deepEqual(followUpResponses('es', refusal), [
    {
      instructions: `Ask for a reset. ${voiceLanguageInstruction('es')}`,
      tool_choice: 'none',
    },
  ]);
});

// Every line progressLine() can speak, with its English text.
const PROGRESS_LINES = [
  ['resolve', 'Austin', 'Finding Austin on the map.'],
  ['resolve', '', 'Finding those places.'],
  ['search', 'Austin', 'Looking up Austin.'],
  ['draw', 'Austin', 'Outlining Austin.'],
  ['catalog', '', 'Searching the imagery catalog.'],
  ['drape', '', 'Loading the image.'],
  ['osm', 'Austin', 'Searching OpenStreetMap for Austin.'],
  ['osm', '', 'Searching OpenStreetMap.'],
  ['fly', 'Austin', 'Heading to Austin.'],
  ['layer', 'Austin', 'Turning on Austin.'],
  ['refresh', '', 'Loading aircraft there.'],
  ['nearest', '', 'Picking the nearest aircraft.'],
  ['map', 'photoreal', 'Switching to Google 3D.'],
  ['map', 'osm', 'Switching the map.'],
  ['imagery', 'Austin', 'Looking for imagery at Austin.'],
  ['still', 'Austin', 'Still working on Austin.'],
  ['still', '', 'Still working on it.'],
];

test('every progress line is spoken in every shipped locale, and English is unchanged', (t) => {
  t.after(() => setLocale('en'));
  setLocale('en');
  for (const [step, label, english] of PROGRESS_LINES)
    assert.equal(progressLine(step, label), english, `en ${step} ${label}`);
  for (const locale of LOCALES.filter((code) => code !== 'en')) {
    setLocale(locale);
    for (const [step, label, english] of PROGRESS_LINES) {
      // Right-to-left catalogs isolate {place} (U+2066-U+2069); an English
      // fallback would differ from English by those marks alone.
      const spoken = progressLine(step, label)?.replace(/[\u2066-\u2069]/g, '');
      const where = `${locale} ${step} ${label}`;
      assert.equal(typeof spoken, 'string', where);
      assert.notEqual(spoken, english, `${where} is spoken in English`);
      if (english.includes('Austin'))
        assert.ok(spoken.includes('Austin'), `${where} drops the place`);
    }
  }
});

test('the language line is voice-only and rides on top of the Overpass directives', () => {
  const line = voiceLanguageInstruction('es');
  for (const overpass of [false, true]) {
    const base = realtimeInstructions(undefined, { overpass });
    assert.equal(
      realtimeInstructions(undefined, { overpass, language: 'es' }),
      `${base}\n${line}`,
      `overpass ${overpass}`,
    );
  }
  assert.notEqual(
    realtimeInstructions(undefined, { overpass: true }),
    realtimeInstructions(undefined, { overpass: false }),
  );
  // Text chat reuses these directives; it must never be told to speak.
  assert.doesNotMatch(realtimeDirectives().join('\n'), /^LANGUAGE: /m);
  assert.equal(
    realtimeInstructions(undefined, { language: 'es' }).split('\n').at(-1),
    line,
  );
});
