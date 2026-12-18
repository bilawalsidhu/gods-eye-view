// src/ui/views/panels/transcriptDirection.test.mjs — what the user said and
// what GEV answered take their direction from their own words, not from the
// page: a Hebrew or Arabic line reads right to left in an English interface,
// and an English line left to right in a Hebrew one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const TRANSCRIPT_TEXT = {
  'ChatPanel.vue': [
    /<\/small><span [^>]*>/,
    /<p id="gev-chat-mini-text"[^>]*>/,
    /<textarea id="gev-chat-input"[^>]*>/,
    // Recent: the user's own earlier questions.
    /<UiButton v-for="command in group\.items"[^>]*>/,
  ],
  'VoiceControl.vue': [
    /<span id="gev-voice-mini-user"[^>]*>/,
    /<span id="gev-voice-mini-assistant"[^>]*>/,
  ],
  'VoiceCard.vue': [
    /<span id="gev-voice-card-user-text"[^>]*>/,
    /<span id="gev-voice-card-assistant-text"[^>]*>/,
  ],
};

test('every transcript text element sets dir="auto"', () => {
  for (const [file, patterns] of Object.entries(TRANSCRIPT_TEXT)) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    for (const pattern of patterns) {
      const tag = source.match(pattern)?.[0];
      assert.ok(tag, `${file}: no element matches ${pattern}`);
      assert.match(tag, /\sdir="auto"/, `${file}: ${tag}`);
    }
  }
});

test('the chat panel aligns that text to its own start, not to the left', () => {
  const css = readFileSync(new URL('../../styles/ai-chat.css', import.meta.url), 'utf8');
  assert.match(css, /#gev-chat-panel \[dir='auto'\] \{\s*text-align: start;\s*\}/);
});
