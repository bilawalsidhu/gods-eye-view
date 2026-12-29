// TOOLS takes Context's text sizes: names as a Context list's names
// (0.68rem), section headings as its section heads (0.56rem mono capitals),
// and nothing under 9 px (the draw and import hints were 8 px).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(
  new URL('./styles/layers.css', import.meta.url),
  'utf8',
);
const rule = (selector) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

test('TOOLS section headings are Context section heads: 0.56rem mono capitals', () => {
  const heads = rule('#utilities-panel .tools-heading');
  assert.match(heads, /font-family: var\(--font-mono\);/);
  assert.match(heads, /font-size: 0\.56rem;/);
  assert.match(heads, /font-weight: 500;/);
  assert.match(heads, /letter-spacing: 0\.1rem;/);
});

test('TOOLS names are Context list names: 0.68rem', () => {
  assert.match(
    rule('#utilities-panel :is(.utilities-tools .pp-label, .data-name)'),
    /font-size: 0\.68rem;/,
  );
});

test('no TOOLS text under 9 px: the draw and import hints are 0.56rem', () => {
  assert.match(rule('#utilities-panel .draw-hint'), /font-size: 0\.56rem;/);
});
