// src/ui/touchTargets.test.mjs — on a touch screen wider than a phone (a
// 768x1024 tablet keeps the desktop layout, without body.mobile-shell) the
// compact desktop controls still answer at least a 24x24px press.
import { readStylesheet } from '../testSupport/readStylesheet.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readStylesheet(new URL('../../style.css', import.meta.url));
// A named button height (button-size.css) reads as the px it stands for.
const css = source.replace(
  /var\((--button-height-[a-z]+)\)/g,
  (use, name) => new RegExp(`${name}:\\s*([^;]+);`).exec(source)?.[1] ?? use,
);

/** The rules inside every `@media (pointer: coarse)` block, flattened. */
function coarseRules(source) {
  const rules = [];
  const opener = /@media\s*\(pointer:\s*coarse\)\s*\{/g;
  for (let match; (match = opener.exec(source));) {
    let depth = 1;
    let i = opener.lastIndex;
    const start = i;
    while (depth && i < source.length) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth -= 1;
      i += 1;
    }
    const body = source.slice(start, i - 1).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selectors, declarations] of body.matchAll(
      /([^{}]+)\{([^{}]*)\}/g,
    ))
      rules.push({
        selectors: selectors
          .split(',')
          .map((s) => s.trim().replace(/\s+/g, ' ')),
        declarations,
      });
  }
  return rules;
}

const rules = coarseRules(css);

/** The largest px a coarse rule gives `selector` (or its ::before/::after) on one axis. */
function declared(selector, axis) {
  let size = 0;
  const names = [selector, `${selector}::before`, `${selector}::after`];
  for (const rule of rules) {
    if (!rule.selectors.some((s) => names.includes(s))) continue;
    for (const [, value] of rule.declarations.matchAll(
      new RegExp(`(?:^|[;\\s])(?:min-)?${axis}:\\s*(\\d+(?:\\.\\d+)?)px`, 'g'),
    ))
      size = Math.max(size, Number(value));
  }
  return size;
}

const TARGETS = [
  // Every on/off control.
  ['body:not(.mobile-shell) .ui-toggle', ['height']],
  // Data Layers' category jump ticks, its filter buttons and chips.
  ['body:not(.mobile-shell) .layer-section-index__tick', ['width', 'height']],
  ['body:not(.mobile-shell) .layer-finder__btn', ['width', 'height']],
  ['body:not(.mobile-shell) .layer-finder__chip', ['width', 'height']],
  // Visual's sliders (detection and the rest).
  ['body:not(.mobile-shell) #pp-toggles .pp-slider', ['height']],
  // Data attribution's link.
  [
    'body:not(.mobile-shell) #gev-credits .gev-credits-expand',
    ['width', 'height'],
  ],
];

test('every compact desktop control answers a 24px press on a touch screen', () => {
  const short = [];
  for (const [selector, axes] of TARGETS)
    for (const axis of axes)
      if (declared(selector, axis) < 24)
        short.push(`${selector} ${axis} ${declared(selector, axis)}px`);
  assert.deepEqual(short, []);
});

test('the kit’s small square buttons are 24px with a target around them', () => {
  assert.match(css, /--button-height-small:\s*24px;/);
  const ring = rules.find(({ selectors }) =>
    selectors.some((s) => s.includes('.ui-close-button')),
  );
  assert.ok(ring, 'a coarse pointer rule draws the ring');
  const ringed = rules
    .filter(({ declarations }) => /inset:\s*-10px -4px;/.test(declarations))
    .flatMap(({ selectors }) => selectors)
    .join(' ');
  for (const name of [
    '.ui-close-button',
    '.ui-collapse-button',
    '.ui-panel-edge',
    '.ui-panel-header .ui-button--icon',
    '.gev-panel-layout .ui-button--icon',
    '.cockpit-card-actions .ui-button--icon',
  ])
    assert.ok(ringed.includes(name), name);
});

test('touch text fields use at least 16px and small dropdowns can grow', () => {
  const fieldRule = rules.find(({ declarations }) =>
    /font-size:\s*max\(16px,\s*1em\)\s*!important;/.test(declarations),
  );
  assert.ok(fieldRule, 'the coarse pointer rule sets a 16px minimum');
  for (const selector of ['textarea', 'select'])
    assert.ok(fieldRule.selectors.includes(selector), selector);
  assert.ok(
    fieldRule.selectors.some((s) => s.startsWith('input:not(')),
    'text inputs are covered',
  );
  const compact = rules.find(({ selectors }) =>
    selectors.includes('body:not(.mobile-shell) .ui-select--small'),
  )?.declarations;
  assert.match(compact, /height:\s*auto;/);
  assert.match(compact, /min-height:\s*24px;/);
});

test('touch targets keep the wider on/off control', () => {
  const overrides = rules.filter(
    ({ selectors, declarations }) =>
      /min-width\s*:/.test(declarations) &&
      selectors.some((s) => s.includes('.ui-toggle')),
  );
  assert.deepEqual(overrides, []);
  assert.match(css, /^\.ui-toggle\s*\{[^}]*min-width:\s*38px;/m);
});

test('the phone timeline gives the track and speed their own row at any speed width', () => {
  const track =
    /body\.mobile-shell #world-timeline \.world-timeline-track\s*\{([^}]*)\}/.exec(
      css,
    )?.[1];
  assert.match(track, /flex:\s*1 1 0;/);
  assert.match(track, /min-width:\s*0;/);
  assert.match(track, /order:\s*1;/);
  const rowBreak =
    /body\.mobile-shell #world-timeline::after\s*\{([^}]*)\}/.exec(css)?.[1];
  assert.match(rowBreak, /content:\s*'';/);
  assert.match(rowBreak, /flex-basis:\s*100%;/);
  assert.match(rowBreak, /height:\s*0;/);
  const bar = /body\.mobile-shell #world-timeline\s*\{([^}]*)\}/.exec(css)?.[1];
  assert.match(bar, /flex-wrap:\s*wrap;/);
  assert.match(bar, /row-gap:\s*2px;/);
  assert.match(
    css,
    /#world-timeline \.world-timeline-speed\s*\{[^}]*flex:\s*none;/,
  );
  assert.match(
    css,
    /body\.mobile-shell #world-timeline \.world-timeline-speed\s*\{[^}]*order:\s*2;/,
  );
});

test('category tick targets keep their size and scroll in a short panel', () => {
  const prefix = 'body:not(.mobile-shell) ';
  const declarations = (selector) =>
    rules.find(({ selectors }) => selectors.includes(prefix + selector))
      ?.declarations;
  const index = declarations('.layer-section-index');
  assert.match(index, /justify-content:\s*flex-start;/);
  assert.match(index, /overflow-y:\s*auto;/);
  assert.match(
    declarations('.layer-section-index::-webkit-scrollbar'),
    /display:\s*none;/,
  );
  assert.match(
    declarations('.layer-section-index__tick:first-child'),
    /margin-block-start:\s*auto;/,
  );
  assert.match(
    declarations('.layer-section-index__tick:last-of-type'),
    /margin-block-end:\s*auto;/,
  );
  assert.match(declarations('.layer-section-index__tick'), /flex:\s*none;/);
  assert.match(
    declarations('.layer-section-index__tick::before'),
    /inset-inline:\s*auto 4px;/,
  );
});

test('category tick press areas use logical insets, so RTL keeps them in the panel', () => {
  for (const { selectors, declarations } of rules) {
    if (selectors.some((s) => s.includes('.layer-section-index')))
      assert.doesNotMatch(declarations, /(^|[;\s])(left|right)\s*:/);
  }
});
