// src/viewportZoom.test.mjs — the page never stops people zooming it.
import './testSupport/registerDom.mjs';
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

test('touch text fields use at least 16px to avoid zoom on focus', () => {
  const css = readFileSync(
    new URL('./ui/styles/touch-targets.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const coarse =
    /@media\s*\(pointer:\s*coarse\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(css);
  assert.ok(coarse);
  const selectors =
    /([^{}]+)\{[^{}]*font-size:\s*max\(16px,\s*1em\)\s*!important;/.exec(
      coarse[1],
    )?.[1].replace(/\s+/g, '');
  assert.ok(selectors, 'the coarse pointer rule sets a 16px minimum');
  for (const tag of ['input', 'textarea', 'select'])
    assert.ok(document.createElement(tag).matches(selectors), tag);
  const input = document.createElement('input');
  input.type = 'search';
  assert.ok(input.matches(selectors));
  input.type = 'checkbox';
  assert.ok(!input.matches(selectors));
});
