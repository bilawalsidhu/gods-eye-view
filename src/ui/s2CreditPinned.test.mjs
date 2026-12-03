import test from 'node:test';
import assert from 'node:assert/strict';
import { partitionInlineCredits } from './creditsView.js';
import { creditMarkup } from '../render/cesium/credits.js';
import { creditFromMarkup } from '../render/creditMarkup.js';
import { PRODUCTS, creditFor } from '../layers/recentImagery/model.js';

test('the draped Sentinel-2 credit is not put in the truncated supplier slot', () => {
  const s2 = creditFor({ product: 'S2', day: '2026-11-24' });
  const { pinned, suppliers } = partitionInlineCredits([
    {
      text: 'Esri, Vantor, Earthstar Geographics, and the GIS User Community',
      inline: true,
    },
    {
      ...creditFromMarkup(
        creditMarkup({ text: s2, href: PRODUCTS.S2.creditHref, inline: true }),
      ),
      inline: true,
    },
  ]);
  assert.ok(
    !suppliers.includes(s2),
    'S2 credit sits in the 240 px ellipsized supplier span',
  );
  assert.ok(pinned.some((c) => c.text === s2));
});
