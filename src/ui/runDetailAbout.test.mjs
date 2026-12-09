// A run's "About this run" sits on top of the run's rows at the panel's
// foot, so it paints its own background (the rows must not show through its
// notes) and an open one scrolls inside itself rather than covering the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(
  new URL('./styles/entity-card.css', import.meta.url),
  'utf8',
);
const block = (selector) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `${selector} has a rule`);
  return css.slice(at, css.indexOf('}', at));
};

test('About this run paints its own background over the rows it sits on', () => {
  const about = block('.run-detail__about');
  assert.match(about, /position: sticky/);
  const paint = about.match(/background(?:-color)?:\s*rgba\(([^)]+)\)/);
  assert.ok(paint, 'it sets a background colour');
  const alpha = Number(paint[1].split(',').at(-1));
  assert.ok(alpha >= 0.9, `background is near opaque (alpha ${alpha})`);
});

test('an open About this run scrolls inside itself rather than covering the run', () => {
  const body = block('.run-detail__about-body');
  assert.match(body, /max-height:/);
  assert.match(body, /overflow-y: auto/);
});
