import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from './index.js';

test('Hebrew Recent Imagery offer keeps its wording and isolates the values', () => {
  try {
    setLocale('he');
    assert.equal(
      t('Recent imagery · clear {resolution} on {date}', {
        resolution: '30 m',
        date: '18/09/2026',
      }),
      'צילומים אחרונים · צילום עם מעט עננים ברזולוציה \u206830 m\u2069 מ-\u206818/09/2026\u2069',
    );
  } finally {
    setLocale('en');
  }
});
