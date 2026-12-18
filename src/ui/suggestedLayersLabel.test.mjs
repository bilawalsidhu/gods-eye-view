// The Data Layers action of suggested layers reads the same on every card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PANELS = new URL('./views/panels/', import.meta.url);

test('every suggested layers block keeps the one Data Layers action label', () => {
  for (const name of [
    'PlaceDetails.vue',
    'EntityCard.vue',
    'ViewContext.vue',
  ]) {
    const source = readFileSync(new URL(name, PANELS), 'utf8');
    for (const [tag] of source.matchAll(/<SuggestedLayers\b[^>]*>/g))
      assert.doesNotMatch(tag, /action-label/, name);
  }
  const own = readFileSync(new URL('SuggestedLayers.vue', PANELS), 'utf8');
  assert.doesNotMatch(own, /actionLabel/);
});
