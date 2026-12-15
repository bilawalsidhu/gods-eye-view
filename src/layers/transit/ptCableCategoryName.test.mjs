// The Portuguese Cable filter also governs funiculars (LiA 8-FUNI), so its
// name must cover them, not only aerial cable cars ("teleféricos").
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '../../i18n/index.js';
import { transitCategoryOfMode } from './categories.js';
import { getRegisteredTransitFeed } from '../../data/transitFeeds.js';

test('pt: the cable category, which holds funiculars, is not named "Teleféricos"', () => {
  assert.equal(getRegisteredTransitFeed('lia-le-havre').routeCorrections['8-FUNI'], 'funicular');
  assert.equal(transitCategoryOfMode('funicular'), 'cable');
  assert.equal(transitCategoryOfMode('aerial_lift'), 'cable');
  setLocale('pt');
  try {
    assert.notEqual(t('transit category|Cable'), 'Teleféricos');
  } finally {
    setLocale('en');
  }
});
