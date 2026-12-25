// src/viewportZoom.test.mjs — the page never stops people zooming it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('the viewport meta lets people pinch-zoom the page', () => {
  const meta = html.match(/<meta\b[^>]*name="viewport"[^>]*>/)?.[0];
  assert.ok(meta, 'the page has a viewport meta');
  assert.match(meta, /width=device-width/);
  assert.doesNotMatch(meta, /maximum-scale/);
  assert.doesNotMatch(meta, /user-scalable\s*=\s*(no|0)/);
});
