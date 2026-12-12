import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the Context filter slider runs left to right in every language', () => {
  const sheet = readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  assert.match(
    sheet,
    /\.layer-filters__slider \.street-card-controls__since\s*\{[^}]*direction:\s*ltr/,
  );
});
