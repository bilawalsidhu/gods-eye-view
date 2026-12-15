import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { stepLabel } from './omnibarRows.js';

test('zh-CN plan step for a layer switch reads as a plan, not as done', () => {
  for (const locale of ['zh-CN', 'zh-Hant']) {
    setLocale(locale);
    const off = stepLabel({ kind: 'layer', enabled: false, layer: { shown: 'CCTV' } });
    const on = stepLabel({ kind: 'layer', enabled: true, layer: { shown: 'Radio' } });
    setLocale('en');
    assert.doesNotMatch(off, /已/);
    assert.doesNotMatch(on, /已/);
  }
});
