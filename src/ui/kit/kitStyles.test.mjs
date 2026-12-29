// The kit's classes wear Core's standard looks: each shares one selector list
// with the Core skin it comes from, so the rules are never copied, and the
// default ghost button carries none.
import postcss from 'postcss';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStylesheet } from '../../testSupport/readStylesheet.mjs';

// The touch tap areas (tap-area.css; taps.test.mjs) are no look: for a
// coarse pointer they give a control an area to answer over, and draw
// nothing.
const tapAreas = readFileSync(
  new URL('../styles/tap-area.css', import.meta.url),
  'utf8',
);
const bundled = readStylesheet(new URL('../../../style.css', import.meta.url));
const css = bundled.replace(tapAreas, '');

// Keep media conditions and avoid splitting commas inside :is() or :where().
function rules(source) {
  const out = [];
  postcss.parse(source).walkRules((rule) => {
    out.push({
      selectors: rule.selectors.map((s) =>
        s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim(),
      ),
      body: rule.nodes
        .filter((node) => node.type === 'decl')
        .map((node) => node.toString() + ';')
        .join('\n'),
      media: rule.parent.name === 'media' ? rule.parent.params : null,
    });
  });
  return out;
}
const all = rules(css);

/** The rule that lists exactly `selector`, which must exist. */
function ruleWith(selector) {
  const found = all.filter((rule) => rule.selectors.includes(selector));
  assert.equal(found.length, 1, `one rule lists ${selector}`);
  return found[0];
}

/** `kit` and `core` share one rule, so the kit wears Core's skin unchanged. */
function shares(kit, core) {
  const rule = ruleWith(kit);
  assert.ok(rule.selectors.includes(core), `${kit} shares ${core}'s rule`);
  return rule;
}

test('UiButton variants wear Core’s action and icon skins', () => {
  shares('.ui-button--action', '.gev-action-button');
  shares('.ui-button--primary', '.gev-action-button');
  shares(
    '.ui-button--action:hover:not(:disabled)',
    '.gev-action-button:hover:not(:disabled)',
  );
  shares('.ui-button--action:disabled', '.gev-action-button:disabled');
  shares(
    '.ui-button--action.ui-button--danger:hover:not(:disabled)',
    '.gev-action-button--danger:hover:not(:disabled)',
  );
  // The main action is filled with the accent, in Stories too, whose rules
  // are scoped by its id (looks.test.mjs pins the look and its one use a view).
  shares(
    '.ui-button.ui-button--primary:not(:disabled)',
    '#gev-stories .ui-button.ui-button--primary:not(:disabled)',
  );
  assert.match(
    ruleWith('.ui-button.ui-button--primary:not(:disabled)').body,
    /background:\s*var\(--primary-fill\);/,
  );
  shares(
    '.ui-button--compact:where(.ui-button--action)',
    '.gev-action-button--compact',
  );
  shares(
    '.ui-button--compact:where(.ui-button--action):hover:not(:disabled):not(.ui-button--pressed)',
    '.gev-action-button--compact:hover:not(:disabled)',
  );
  shares(
    '.ui-button--compact.ui-button--danger:where(.ui-button--action):hover:not(:disabled)',
    '.gev-action-button--compact.gev-action-button--danger:hover:not(:disabled)',
  );
  // The icon skin is in two places, its surface (controls.css) and its size
  // (button-size.css); the collapse toggle shares every rule of both.
  const icon = all.filter((rule) =>
    rule.selectors.includes('.ui-button--icon'),
  );
  assert.equal(icon.length, 3);
  assert.ok(
    icon.some((rule) => /color:\s*var\(--text-icon\);/.test(rule.body)),
  );
  for (const rule of icon)
    assert.ok(rule.selectors.includes('.panel-collapse-btn'), rule.selectors);
  shares('.ui-button--icon:hover:not(:disabled)', '.panel-collapse-btn:hover');
  assert.match(ruleWith('.ui-button--icon:disabled').body, /opacity:\s*0\.45/);
});

test('a pressed styled button wears the selected look, or its tone’s', () => {
  // A pressed action shows a state it holds: the kit's selected tokens.
  const pressed = ruleWith(
    '.ui-button--action.ui-button--pressed:not(:disabled)',
  );
  assert.deepEqual(pressed.selectors, [
    '.ui-button--action.ui-button--pressed:not(:disabled)',
  ]);
  for (const token of ['text', 'border', 'fill'])
    assert.match(pressed.body, new RegExp(`var\\(--selected-${token}\\)`));
  shares(
    '.ui-button--action.ui-button--danger.ui-button--pressed:not(:disabled)',
    '.gev-action-button--danger:hover:not(:disabled)',
  );
  shares(
    '.ui-button--icon.ui-button--pressed:not(:disabled)',
    '.panel-collapse-btn:hover',
  );
});

test('a ghost button and the tones alone carry no style; a size only its size', () => {
  const kitButton =
    /\.ui-button(?:--(?:ghost|accent|danger|pressed))?(?![\w-])/;
  const look = /\.ui-button--(?:action|primary|icon|chip)(?![\w-])/;
  const size = /\.ui-button--(?:compact|small|regular|large)(?![\w-])/;
  for (const rule of all)
    for (const selector of rule.selectors) {
      assert.ok(
        !kitButton.test(selector) || look.test(selector) || size.test(selector),
        `${selector} styles a kit button without a look`,
      );
      // A size on its own sets a height, corners and label type, never a
      // surface or a colour (button-size.css; buttons.test.mjs).
      if (size.test(selector) && !look.test(selector))
        assert.doesNotMatch(
          rule.body,
          /(^|[\s;])(background|color|border|border-color|box-shadow)\s*:/,
          `${selector} draws a surface`,
        );
    }
});

test('UiChip, UiEmpty, UiBadge and UiSegmented wear Core’s skins', () => {
  // The read-only chip and the pressable one share a rule (chips.test.mjs).
  shares('.ui-chip', '.news-chip');
  shares('.ui-chip', '.ui-button--chip');
  // A chip marked selected wears the selected look with the pressed chip.
  shares('.ui-chip--selected', '.ui-button--chip.ui-button--pressed');
  shares('.ui-empty', '.news-readout__empty');
  assert.match(ruleWith('.ui-empty__hint').body, /display:\s*block/);
  shares('.ui-badge', '.gev-status-badge');
  shares('.ui-badge[hidden]', '.gev-status-badge[hidden]');
  shares('.ui-segmented', '.gev-segmented');
  shares('.ui-segmented[hidden]', '.gev-segmented[hidden]');
  shares('.ui-segmented__item', '.gev-segment');
  shares(
    '.ui-segmented__item + .ui-segmented__item',
    '.gev-segment + .gev-segment',
  );
  shares(
    ".ui-segmented__item[aria-checked='true']",
    ".gev-segment[aria-checked='true']",
  );
  shares(
    ".ui-segmented__item:hover:not(:disabled):not([aria-checked='true'])",
    ".gev-segment:hover:not(:disabled):not([aria-checked='true'])",
  );
  shares('.ui-segmented__item:focus-visible', '.gev-segment:focus-visible');
  shares('.ui-segmented__item:disabled', '.gev-segment:disabled');
});

test('UiCloseButton is the kit’s small glyph button, with no look of its own', () => {
  // Its size and box are the icon button's (button-size.css, controls.css);
  // its own rule only centres the glyph (headers.test.mjs keeps others out).
  const rule = ruleWith('.ui-close-button');
  assert.deepEqual(rule.selectors, ['.ui-close-button']);
  assert.doesNotMatch(
    rule.body,
    /(^|[\s;])(width|height|border|border-radius|background|color)\s*:/,
  );
});

test('the dialog frame lives once, in the kit: no feature rule restyles it', () => {
  const kit = rules(
    readStylesheet(new URL('../styles/dialog.css', import.meta.url)),
  );
  const framed = all.filter((rule) =>
    rule.selectors.some((selector) => selector.includes('.ui-dialog-')),
  );
  assert.deepEqual(
    framed.map((rule) => rule.selectors),
    kit.map((rule) => rule.selectors),
  );
  // The border stays under every feature rule: a phone's full-screen
  // attribution sheet drops it, a panel surface draws it on its ::before.
  assert.match(
    ruleWith(':where(.ui-dialog-frame)').body,
    /border:\s*1px solid var\(--glass-border\);\s*border-radius:\s*var\(--panel-radius\);/,
  );
  // The close is the kit's one close: the header only places it, and its
  // size, box and tap area are the kit's (headers.test.mjs, taps.test.mjs).
  assert.deepEqual(
    all
      .filter((rule) =>
        rule.selectors.some((selector) =>
          selector.includes('.ui-dialog-close'),
        ),
      )
      .map((rule) => rule.body.replace(/\s+/g, ' ').trim()),
    ['flex: none;'],
  );
  // The main action is the kit's primary button: the frame draws none of
  // its own, and only says how a busy one looks. The footer ends with it,
  // and wraps where the row is too narrow.
  assert.ok(
    !all.some((rule) =>
      rule.selectors.some((selector) => selector.includes('.ui-dialog-action')),
    ),
    'no dialog action class',
  );
  const busy = ruleWith(
    ".ui-dialog-footer .ui-button--primary[aria-disabled='true']",
  ).body;
  assert.doesNotMatch(busy, /background|border|(^|[\s;])color\s*:/);
  const footer = ruleWith('.ui-dialog-footer').body;
  assert.match(footer, /justify-content:\s*space-between;/);
  assert.match(footer, /flex-wrap:\s*wrap;/);
  assert.match(
    ruleWith('.ui-dialog-footer > .ui-button--primary').body,
    /margin-inline-start:\s*auto;/,
  );
  // The looks the four dialogs drew for themselves are gone.
  for (const selector of [
    '.data-library-close',
    '.key-setup-close',
    '.key-setup-apply',
    '.key-setup-footer',
    '.first-run-enter:hover',
    '.first-run-back:hover',
    '.first-run-link-button:focus-visible',
    '.first-run-suppress input',
    '.gev-credits-close',
    '.gev-credits-title',
    '.first-run-dismiss',
    '#key-setup h2',
    '#first-run-launcher h2',
  ])
    assert.ok(
      !all.some((rule) => rule.selectors.includes(selector)),
      `${selector} has no rule of its own`,
    );
});

test('UiSearchField owns the search box: frame, input and key cap', () => {
  const frame = ruleWith('.ui-search-field');
  assert.deepEqual(frame.selectors, ['.ui-search-field']);
  for (const declaration of [
    /display:\s*flex;/,
    /align-items:\s*center;/,
    /height:\s*var\(--button-height-regular\);/,
    /border-radius:\s*var\(--button-radius\);/,
  ])
    assert.match(frame.body, declaration);
  const small = ruleWith('.ui-search-field--small');
  assert.match(small.body, /height:\s*var\(--button-height-small\);/);
  assert.match(small.body, /border-radius:\s*var\(--button-radius-small\);/);
  const input = ruleWith('.ui-search-field__input');
  assert.deepEqual(input.selectors, ['.ui-search-field__input']);
  for (const declaration of [
    /min-width:\s*0;/,
    /background:\s*none;/,
    /border:\s*0;/,
    /font:\s*400 13px\/1\.2 var\(--font-sans\);/,
    /appearance:\s*none;/,
  ])
    assert.match(input.body, declaration);
  // The kit's clear button stands in for the browser's, everywhere.
  assert.match(
    ruleWith('.ui-search-field__input::-webkit-search-cancel-button').body,
    /display:\s*none;/,
  );
  const cap = ruleWith('.ui-kbd');
  assert.match(cap.body, /height:\s*18px;/);
  assert.match(cap.body, /font:\s*500 10px\/1 var\(--font-mono\);/);
});

test('UiSelect owns the dropdown: the button scale, the sans face, its own arrow', () => {
  const surface = all.find(
    (rule) =>
      rule.selectors.includes('.gev-field') &&
      rule.selectors.includes('.ui-select'),
  );
  assert.ok(surface, 'Setup fields and selects share a surface');
  for (const declaration of [
    /font:\s*400 12px\/1\.2 var\(--font-sans\);/,
    /background-color:\s*var\(\s*--gev-field-background,\s*rgb\(var\(--color-white-rgb\) \/ 0\.06\)/,
    /border:\s*1px solid\s+var\(\s*--gev-field-border-color,\s*rgb\(var\(--color-white-rgb\) \/ 0\.14\)/,
    /color:\s*var\(--gev-field-color,/,
    /color-scheme:\s*dark;/,
  ])
    assert.match(surface.body, declaration);
  shares('.gev-field:focus-visible', '.ui-select:focus-visible');
  shares('.gev-field:disabled', '.ui-select:disabled');
  const select = all.filter(
    (rule) => rule.selectors.includes('.ui-select') && rule !== surface,
  );
  assert.equal(select.length, 1);
  assert.deepEqual(select[0].selectors, ['.ui-select']);
  for (const declaration of [
    /height:\s*var\(--button-height-regular\);/,
    /border-radius:\s*var\(--button-radius\);/,
    /(^|[\s;])appearance:\s*none;/,
    /background-image:\s*url\(/,
  ])
    assert.match(select[0].body, declaration);
  const small = ruleWith('.ui-select--small');
  assert.match(small.body, /height:\s*var\(--button-height-small\);/);
  assert.match(small.body, /border-radius:\s*var\(--button-radius-small\);/);
});

test('UiCheckbox owns the centred row and the one drawn box', () => {
  const label = ruleWith('.ui-checkbox');
  assert.deepEqual(label.selectors, ['.ui-checkbox']);
  assert.match(label.body, /display:\s*flex;/);
  assert.match(label.body, /align-items:\s*center;/);
  const box = ruleWith('.ui-checkbox__input');
  assert.deepEqual(box.selectors, ['.ui-checkbox__input']);
  for (const declaration of [
    /width:\s*14px;/,
    /height:\s*14px;/,
    /border-radius:\s*3px;/,
    /(^|[\s;])appearance:\s*none;/,
  ])
    assert.match(box.body, declaration);
  const checked = ruleWith('.ui-checkbox__input:checked');
  assert.match(checked.body, /background-color:\s*var\(--accent\);/);
  assert.match(checked.body, /background-image:\s*url\(/);
  // Labels that hold only a checkbox leave the row to the kit; the Visual
  // and voice rows share their classes with buttons and other labels, so
  // theirs stay.
  for (const selector of ['.first-run-suppress', '.data-library-check']) {
    const feature = ruleWith(selector);
    for (const property of ['display', 'align-items'])
      assert.doesNotMatch(
        feature.body,
        new RegExp(`(^|[\\s;])${property}:`),
        `${selector} leaves ${property} to the kit`,
      );
  }
});

test('UiSwitch owns the switch look: its track and knob, on and off', () => {
  const track = ruleWith('.ui-switch');
  assert.deepEqual(track.selectors, ['.ui-switch']);
  for (const declaration of [
    /width:\s*30px;/,
    /height:\s*16px;/,
    /border-radius:\s*999px;/,
  ])
    assert.match(track.body, declaration);
  // Its hit area: 26px tall for a mouse, 32px for a finger, 44px on a phone.
  assert.deepEqual(
    all
      .filter((rule) =>
        rule.selectors.some((selector) =>
          selector.endsWith('.ui-switch::before'),
        ),
      )
      .map((rule) => rule.body.match(/inset:\s*([^;]+);/)?.[1]),
    ['-6px -2px', '-9px -4px', '-15px -4px'],
  );
  assert.match(ruleWith('.ui-switch__knob').body, /border-radius:\s*50%;/);
  assert.match(
    ruleWith(".ui-switch[aria-checked='true'] .ui-switch__knob").body,
    /transform:\s*translateX\(14px\);/,
  );
  assert.match(
    ruleWith("html[dir='rtl'] .ui-switch[aria-checked='true'] .ui-switch__knob")
      .body,
    /transform:\s*translateX\(-14px\);/,
  );
  // The look lives once, in the kit: the rail card's switch rules moved
  // there rather than being copied.
  assert.ok(
    !all.some((rule) =>
      rule.selectors.some((s) => s.includes('.rail-card-switch')),
    ),
  );
});

test('UiToggle owns the on/off button; no pill or drawn knob shows it another way', () => {
  // One rule draws the toggle at rest (toggles.test.mjs pins its states).
  assert.deepEqual(ruleWith('.ui-toggle').selectors, ['.ui-toggle']);
  for (const gone of [
    '.gev-tool-toggle__switch',
    '.pp-toggle-btn',
    '.pp-scope-toggle',
  ])
    assert.ok(
      !all.some((rule) => rule.selectors.some((s) => s.includes(gone))),
      gone,
    );
  assert.doesNotMatch(css, /--pp-pill-o(n|ff)/);
});

test('the kit’s skins load before the feature stylesheets that restyle them', () => {
  const at = (selector) => css.indexOf(selector);
  for (const [kit, feature] of [
    ['.ui-chip,', '.gev-voice-card-chips {'],
    ['.ui-empty,', '.scene-shot-empty {'],
    ['.ui-close-button {', '.data-toggle-chip {'],
    ['.ui-close-button {', '.panel-surface-control {'],
    ['.ui-close-button {', '.gev-voice-card-dismiss {'],
    ['.ui-close-button {', '.bhote-event-icon-btn {'],
    ['.ui-close-button {', '.entity-card__close {'],
    ['.ui-close-button {', '.cctv-popup__close {'],
    ['.ui-close-button {', '.gev-guide-close {'],
    ['.ui-search-field {', '.context-search {'],
    ['.ui-search-field {', '.layer-finder__field {'],
    ['.ui-search-field {', '.locale-picker-search-field {'],
    ['.ui-select {', '.news-filter {'],
    ['.ui-select {', '.pp-select {'],
    ['.ui-select {', '.data-toggle-range-select {'],
    ['.ui-checkbox {', '.gev-voice-preference {'],
    ['.ui-checkbox {', '.data-library-check {'],
    ['.ui-checkbox {', '.first-run-suppress {'],
    ['.ui-toggle {', '.rail-card-toggle {'],
    ['.ui-toggle {', '.pp-row {'],
    ['.ui-switch {', '.pp-row {'],
    ['.ui-switch {', '#smart-layers-row {'],
  ]) {
    assert.ok(
      at(kit) >= 0 && at(feature) > at(kit),
      `${kit} loads before ${feature}`,
    );
  }
});

test('voice chips and result counts keep the shared small chip geometry', () => {
  const chip = shares('.ui-chip', '.news-chip');
  assert.match(chip.body, /min-height:\s*16px;/);
  assert.match(chip.body, /border-radius:\s*3px;/);
  assert.match(chip.body, /font:\s*400 8px\/1\.2 var\(--font-mono\);/);
  assert.equal(
    ruleWith('.gev-result-rows-count').body.trim(),
    'align-self: flex-end;',
  );
  for (const rule of all) {
    if (rule.selectors.some((s) => /\.gev-voice-card-chip\b/.test(s)))
      assert.doesNotMatch(
        rule.body,
        /(?:^|;)\s*(?:font[\w-]*|border-radius|padding|min-height|height|text-transform)\s*:/,
      );
  }
});

test('the empty scene inherits its card type', () => {
  assert.match(ruleWith('.scene-shot-empty').body, /font:\s*inherit/);
});

test('the heading caret outranks the kit icon rule that loads after it', () => {
  // kit.css's `.ui-icon` sets display and line-height with one class and
  // loads after cockpit.css, so a one-class caret rule would lose to it.
  assert.match(
    ruleWith('.cockpit-compass .cockpit-heading-caret').body,
    /display:\s*block;/,
  );
  assert.ok(
    !all.some((rule) => rule.selectors.includes('.cockpit-heading-caret')),
    'no one-class caret rule',
  );
});

test('forced colors keep native sliders, visible focus and persistent selection marks', () => {
  const forced = all.filter((rule) => rule.media === '(forced-colors: active)');
  for (const rule of all) {
    if (
      rule.selectors.some((s) =>
        /^(?:\.gev-quantitative-slider|\.data-toggle-slider-input)::/.test(s),
      )
    ) {
      assert.equal(
        rule.media,
        '(forced-colors: none)',
        rule.selectors.join(', '),
      );
    }
  }
  const has = (selector, declaration) =>
    assert.ok(
      forced.some(
        (rule) =>
          rule.selectors.includes(selector) && declaration.test(rule.body),
      ),
      selector,
    );
  has('.gev-quantitative-slider', /\bappearance:\s*auto;/);
  for (const selector of [
    '.gev-quantitative-slider:focus-visible',
    '.ui-search-field:focus-within',
    '#gev-omnibar .omnibar-field:focus-within',
    '#gev-chat-form:focus-within',
  ])
    has(selector, /outline:\s*2px solid Highlight/);
  const marked = forced
    .filter((rule) =>
      /border-block-end:\s*3px double Highlight;/.test(rule.body),
    )
    .flatMap((rule) => rule.selectors)
    .filter((s) => !s.includes(':focus'));
  for (const state of [
    '.visual-presets__style.active',
    "[aria-checked='true']",
    '.ui-chip--selected',
    '.ui-button--pressed',
    "[aria-pressed='true']",
  ])
    assert.ok(
      marked.some((selector) => selector.includes(state)),
      state,
    );
});

test('reduced motion stops Keys and both rails without shifting the dialog', () => {
  const reduced = all.filter(
    (rule) => rule.media === '(prefers-reduced-motion: reduce)',
  );
  for (const selector of [
    '#key-setup',
    '#key-setup-chip',
    '#left-panel-stack',
    '#right-context-rail',
  ]) {
    assert.ok(
      reduced.some(
        (rule) =>
          rule.selectors.includes(selector) &&
          /transition:\s*none;/.test(rule.body),
      ),
      selector,
    );
  }
  assert.ok(
    reduced.some(
      (rule) =>
        rule.selectors.includes('#key-setup') &&
        /transform:\s*translate\(-50%, -50%\);/.test(rule.body),
    ),
  );
});
