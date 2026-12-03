import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t, tn, getLocale } from './index.js';
import {
  resolveLocale,
  LOCALE_NAMES,
  LOCALE_STORAGE_KEY,
  writeStoredLocale,
  applyDocumentLanguage,
} from './locale.js';

test('Taiwan resolves to zh-TW from URL, saved preference and browser language', () => {
  const resolve = (search, saved, languages) =>
    resolveLocale({
      location: { search },
      storage: {
        getItem: (key) => (key === LOCALE_STORAGE_KEY ? saved : null),
      },
      languages,
    });
  assert.equal(resolve('?lang=zh-TW', 'en', ['en']), 'zh-TW');
  assert.equal(resolve('', 'zh-TW', ['en']), 'zh-TW');
  assert.equal(resolve('', null, ['zh-TW', 'en']), 'zh-TW');
  assert.equal(resolve('', null, ['zh-Hant-TW', 'en']), 'zh-TW');
  // Hong Kong and Macau keep the script-only conversion.
  assert.equal(resolve('', null, ['zh-HK', 'en']), 'zh-Hant');
  assert.equal(resolve('', null, ['zh-MO', 'en']), 'zh-Hant');
  assert.equal(resolve('', null, ['zh-Hant', 'en']), 'zh-Hant');
});

test('Taiwan persists as zh-TW and names itself in the picker', () => {
  const stored = new Map();
  assert.equal(
    writeStoredLocale('zh-TW', {
      setItem: (key, value) => stored.set(key, value),
    }),
    true,
  );
  assert.equal(stored.get(LOCALE_STORAGE_KEY), 'zh-TW');
  const doc = { documentElement: {} };
  assert.equal(applyDocumentLanguage(doc, 'zh-Hant-TW'), true);
  assert.equal(doc.documentElement.lang, 'zh-TW');
  assert.equal(doc.documentElement.dir, 'ltr');
  assert.equal(LOCALE_NAMES['zh-TW'], '中文（台灣）');
});

// npm test loads every catalog first (src/testSupport/loadCatalogs.mjs).
test('zh-TW shows Taiwan wording where zh-Hant keeps the zh-CN words', () => {
  const previous = getLocale();
  try {
    setLocale('zh-TW');
    assert.equal(t('SAVE KEYS'), '儲存金鑰');
    assert.equal(t('Video'), '影片');
    assert.equal(
      tn(2, 'Click {count} more point.', 'Click {count} more points.'),
      '再點選 2 個點。',
    );
    setLocale('zh-Hant');
    assert.equal(t('SAVE KEYS'), '保存密鑰');
    assert.equal(t('Video'), '視頻');
  } finally {
    setLocale(previous);
  }
});
