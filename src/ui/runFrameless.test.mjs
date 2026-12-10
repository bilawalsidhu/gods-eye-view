// An open run reads like Inspect: its page sits straight on the panel, with
// no list card or imagery frame around it, and its sections are labelled.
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

test("the Runs list card drops its frame while a run's page shows", () => {
  const rule = block('.workflow-runs.context-list-card--detail');
  assert.match(rule, /background: none/);
  assert.match(rule, /border: 0/);
  assert.match(rule, /padding-inline: 0/);
});

test("Recent Imagery's run has no frame of its own", () => {
  const rule = block('.view-context__imagery');
  assert.doesNotMatch(rule, /border: 1px/);
  assert.doesNotMatch(rule, /background: rgba/);
  assert.match(rule, /padding: 0/);
});

test('the fold hides only the hint and details; opacity stays in view', () => {
  const at = css.indexOf('.view-context__imagery:not(.is-open)');
  assert.ok(at >= 0);
  const rule = css.slice(at, css.indexOf('{', at));
  assert.match(rule, /#ri-hint/);
  assert.match(rule, /#ri-details/);
  assert.doesNotMatch(rule, /#ri-controls/);
});

test('the list view stacks the days in one column', () => {
  const rule = block(
    ".view-context__imagery\n  .recent-imagery-readout[data-day-view='list']\n  .ri-strip\n  .nearby-lists__layer\n  ul",
  );
  assert.match(rule, /grid-template-columns: minmax\(0, 1fr\)/);
});

test("the readout's body joins the run's column, so Details opens under its button", () => {
  assert.match(block('.view-context__imagery .context-list__body'), /display: contents/);
  assert.match(block('.view-context__imagery-host'), /display: contents/);
});
