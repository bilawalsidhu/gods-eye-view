// A "clear" Recent Imagery day may carry up to 20 % cloud (MAX_CLOUD_FOR_CLEAR),
// so the Hebrew offer must not promise an image with no clouds at all.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale, t } from '../../i18n/index.js';
import { isClearDay } from './model.js';
import { candidate } from './testDoubles.mjs';

test('he: a clear day with 15 % cloud is not called cloud-free', () => {
  assert.equal(isClearDay(candidate('S30', '2026-09-18', 15)), true);
  assert.equal(isClearDay(candidate('S30', '2026-09-18', 21)), false);
  setLocale('he');
  const text = t('Recent imagery · clear {resolution} on {date}', {
    resolution: '30 m',
    date: '18/09/2026',
  });
  assert.match(text, /30 m/);
  assert.match(text, /18\/09\/2026/);
  assert.doesNotMatch(text, /ללא עננים/, text);
});
