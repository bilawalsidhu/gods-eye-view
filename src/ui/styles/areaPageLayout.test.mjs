// A card action is `flex: 1` so it shares a row (entity-card.css). Stacked
// in a column it must not grow or shrink: a basis of 0 there squeezed the
// button to its text's height, half as tall as the row's.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sheet = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

function mountStyles() {
  document.head.replaceChildren();
  for (const name of ['./entity-card.css', './layers.css', './controls.css']) {
    const style = document.createElement('style');
    style.textContent = sheet(name);
    document.head.append(style);
  }
  document.body.replaceChildren();
}

const button = (className) => {
  const el = document.createElement('button');
  el.className = className;
  return el;
};

test("an application's actions under a drawn shape's controls keep a full button's height", () => {
  mountStyles();
  const controls = document.createElement('section');
  controls.className = 'drawn-shape-controls';
  const action = button(
    'entity-card__action draw-mark-action drawn-shape-controls__action',
  );
  controls.append(action);
  document.body.append(controls);
  assert.equal(getComputedStyle(controls).flexDirection, 'column');
  assert.equal(getComputedStyle(action).flexGrow, '0');
  assert.equal(getComputedStyle(action).flexShrink, '0');
  assert.equal(getComputedStyle(action).height, '33.6px'); // as Hide and Remove
});

test("an area page's buttons are one height, 30px, as its name row's icons", () => {
  mountStyles();
  const page = document.createElement('div');
  page.className = 'area-page';
  const lead = document.createElement('div');
  lead.className = 'area-page__lead';
  const menu = document.createElement('div');
  menu.className = 'area-page__menu';
  const runMenu = button(
    'entity-card__action ui-button--primary area-page__run-menu',
  );
  const item = button('entity-card__action area-page__menu-item');
  // Run a workflow here shares its row with Zoom and Copy, icons sized as
  // the name row's.
  const row = document.createElement('div');
  row.className = 'area-page__run-row';
  const zoom = button('area-page__icon-button');
  const copy = button('area-page__icon-button');
  const nameIcon = button('area-page__icon-button');
  row.append(runMenu, zoom, copy);
  const controls = document.createElement('section');
  controls.className = 'drawn-shape-controls';
  const appAction = button(
    'entity-card__action draw-mark-action drawn-shape-controls__action',
  );
  controls.append(appAction);
  menu.append(item);
  lead.append(row, menu);
  page.append(nameIcon, lead, controls);
  document.body.append(page);
  assert.equal(
    getComputedStyle(runMenu).flexGrow,
    '1',
    'the run button fills its row',
  );
  for (const el of [item, appAction]) {
    assert.equal(getComputedStyle(el).flexGrow, '0', el.className);
  }
  for (const el of [item, appAction]) {
    assert.equal(getComputedStyle(el).height, '30px', el.className);
  }
  // At least as high: a long translation wraps inside it on a phone.
  assert.equal(getComputedStyle(runMenu).minHeight, '30px');
  assert.equal(getComputedStyle(runMenu).height, 'auto');
  assert.equal(getComputedStyle(runMenu).whiteSpace, 'normal');
  for (const el of [zoom, copy])
    assert.equal(
      getComputedStyle(el).height,
      getComputedStyle(nameIcon).height,
      'as the name row’s icons',
    );
});
