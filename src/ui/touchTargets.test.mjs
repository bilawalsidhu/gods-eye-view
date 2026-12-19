// src/ui/touchTargets.test.mjs — on a touch screen wider than a phone (a
// 768x1024 tablet keeps the desktop layout, without body.mobile-shell) the
// compact desktop controls still answer at least a 24x24px press.
import { readStylesheet } from '../testSupport/readStylesheet.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const css = readStylesheet(new URL('../../style.css', import.meta.url));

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
  // Data Layers' category jump ticks, its filter buttons and chips, the
  // row ON/OFF switches.
  ['.layer-section-index__tick', ['width', 'height']],
  ['.layer-finder__btn', ['width', 'height']],
  ['.layer-finder__chip', ['width', 'height']],
  ['.data-toggle-btn', ['height']],
  // The drawer headers' icons: edge, collapse and any actions.
  ['.ui-panel__head button', ['width', 'height']],
  ['.pp-header-row button', ['width', 'height']],
  // Visual's sliders (detection and the rest) and its Sonar switch.
  ['#pp-toggles .pp-slider', ['height']],
  ['#cyber-sonar-toggle', ['height']],
  // The footer's Data attribution link.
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

test('touch targets keep the wider layer and Sonar switches', () => {
  const switches = ['.data-toggle-btn', '#cyber-sonar-toggle'];
  const overrides = rules
    .filter(({ declarations }) => /min-width\s*:/.test(declarations))
    .flatMap(({ selectors }) => selectors.filter((s) => switches.includes(s)));
  assert.deepEqual(overrides, []);
  assert.match(css, /^\.data-toggle-btn\s*\{[^}]*min-width:\s*38px;/m);
  assert.match(
    css,
    /\.cyber-sonar-toggle-row \.pp-mode-btn:not\(\.gev-segment\)\s*\{[^}]*min-width:\s*48px;/,
  );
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
  const declarations = (selector) =>
    rules.find(({ selectors }) => selectors.includes(selector))?.declarations;
  const index = declarations('.layer-section-index');
  assert.match(index, /justify-content:\s*safe center;/);
  assert.match(index, /overflow-y:\s*auto;/);
  assert.match(declarations('.layer-section-index__tick'), /flex:\s*none;/);
  assert.match(
    declarations('.layer-section-index__tick::before'),
    /inset-inline:\s*auto 4px;/,
  );
});

test('category tick press areas use logical insets, so RTL keeps them in the panel', () => {
  for (const { selectors, declarations } of rules) {
    if (selectors.some((s) => s.startsWith('.layer-section-index')))
      assert.doesNotMatch(declarations, /(^|[;\s])(left|right)\s*:/);
  }
});
