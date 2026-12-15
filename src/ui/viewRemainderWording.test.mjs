// With nothing selected the Inspector counts a layer's objects inside the
// current view (a rectangle), and LayerCard's last line reports the unlisted
// rest with '{n} more in range, farther out'. The text must not call that
// boundary a radius.
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatNumber, setLocale, t } from '../i18n/index.js';
import { composeViewRows } from './stores/entityCard.js';

const items = Array.from({ length: 100 }, (_, i) => ({ key: `k${i}`, distanceKm: i }));

for (const [locale, radius] of [
  ['es', /radio/i],
  ['fr', /rayon/i],
]) {
  test(`${locale}: the view-scope remainder is not described as a radius`, () => {
    const { listed } = composeViewRows(null, 'flights', { scope: 'view', items }, {
      count: 105,
      globe: false,
      remembers: false,
    });
    assert.equal(listed, 5);
    setLocale(locale);
    const text = t('{n} more in range, farther out', { n: formatNumber(listed) });
    assert.match(text, /5/);
    assert.doesNotMatch(text, radius, text);
  });
}
