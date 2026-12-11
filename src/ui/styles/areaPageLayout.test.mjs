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
  const action = button('entity-card__action draw-mark-action drawn-shape-controls__action');
  controls.append(action);
  document.body.append(controls);
  assert.equal(getComputedStyle(controls).flexDirection, 'column');
  assert.equal(getComputedStyle(action).flexGrow, '0');
  assert.equal(getComputedStyle(action).flexShrink, '0');
  assert.equal(getComputedStyle(action).height, '33.6px'); // as Hide and Remove
});

test("an area page's lead, menu items and What's inside keep a full button's height", () => {
  mountStyles();
  const page = document.createElement('div');
  page.className = 'area-page';
  const lead = document.createElement('div');
  lead.className = 'area-page__lead';
  const menu = document.createElement('div');
  menu.className = 'area-page__menu';
  const runMenu = button('entity-card__action entity-card__action--primary area-page__run-menu');
  const item = button('entity-card__action area-page__menu-item');
  const inside = button('entity-card__action area-page__inside');
  menu.append(item);
  lead.append(runMenu, menu);
  page.append(lead, inside);
  document.body.append(page);
  for (const el of [runMenu, item, inside]) {
    assert.equal(getComputedStyle(el).flexGrow, '0', el.className);
    assert.equal(getComputedStyle(el).height, '33.6px', el.className); // 2.1rem, as the row's
  }
});
