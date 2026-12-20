// A run's Steps row closes the card: a thin rule, STEPS at its left and an
// open box at its right that turns when it opens. It sits in the card's flow
// (not over the rows), so it needs no background of its own, and an open one
// scrolls with the card rather than inside itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(
  new URL('./styles/entity-card.css', import.meta.url),
  'utf8',
);
const block = (selector) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `${selector} has a rule`);
  return css.slice(at, css.indexOf('}', at));
};

test('the Steps row sits at the foot of the card, under a thin rule, in the flow', () => {
  const row = block('.run-detail__steps-row');
  assert.match(row, /margin-top: auto;/);
  assert.match(row, /border-top: 1px solid/);
  assert.doesNotMatch(row, /position: sticky/);
  assert.equal(
    css.includes('.run-detail__about {'),
    false,
    'no About bar left',
  );
});

test('its summary spreads STEPS and the open box, which turns when the row opens', () => {
  const summary = block('.run-detail__steps-row > summary');
  assert.match(summary, /justify-content: space-between;/);
  assert.match(summary, /text-transform: uppercase;/);
  assert.match(block('.run-detail__steps-open'), /width: 22px;/);
  assert.match(
    block('.run-detail__steps-row[open] .run-detail__steps-open'),
    /transform: rotate\(90deg\);/,
  );
});

test('an open Steps row scrolls with the card, not inside itself', () => {
  assert.doesNotMatch(
    block('.run-detail__about-body'),
    /max-height:|overflow-y:/,
  );
});
