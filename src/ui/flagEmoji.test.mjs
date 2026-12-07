import test from 'node:test';
import assert from 'node:assert/strict';
import { flagEmoji } from './flagEmoji.js';

test('a flag is drawn only for a two-letter code', () => {
  assert.equal(flagEmoji('us'), '🇺🇸');
  assert.equal(flagEmoji('USA'), '');
  assert.equal(flagEmoji(null), '');
});
