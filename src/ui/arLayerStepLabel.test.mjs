import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocale, setLocale } from '../i18n/index.js';
import { stepLabel } from './omnibarRows.js';

for (const [enabled, action] of [
  [false, 'إيقاف'],
  [true, 'تفعيل'],
]) {
  test(`Arabic layer plan uses the neutral action noun ${action} before Enter`, (t) => {
    const previous = getLocale();
    t.after(() => setLocale(previous));
    setLocale('ar');
    const label = stepLabel({ kind: 'layer', enabled, layer: { shown: 'CCTV' } });
    assert.ok(label.endsWith(`: ${action}`), label);
  });
}
