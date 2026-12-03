// Three meanings have three looks, each defined once in the kit:
// - a view's main action is filled with the accent: UiButton
//   variant="primary" (action-button.css), at most one in a view;
// - the option selected among several, and a state a button holds, is a cyan
//   outline with a tint: the tokens of selected.css;
// - a setting that is on is the kit's toggle (toggles.test.mjs).
// No view has two main actions, no stylesheet fills a control with the
// accent on its own, and none draws a selected state with colours of its own
// (a fill, an orange, or its own cyan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaletteColors } from '../../testSupport/cssPalette.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const PRIMARY_CSS = 'src/ui/styles/action-button.css';
const SELECTED_CSS = 'src/ui/styles/selected.css';
// The "on" look, settled with the toggle; toggles.test.mjs keeps it there.
const TOGGLE_CSS = 'src/ui/styles/toggle.css';
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

/** Every file under src with one of `extensions`, as repo-relative paths. */
function sourceFiles(extensions, directory = SRC_ROOT) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(extensions, absolute));
    else if (extensions.some((extension) => entry.name.endsWith(extension)))
      files.push(path.relative(REPO_ROOT, absolute).split(path.sep).join('/'));
  }
  return files.sort();
}

/** The template block: everything outside script, style and comments. */
const template = (source) =>
  source
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');

/** How many buttons a template may draw as the main action. */
const primaries = (source) =>
  (
    template(source).match(
      /(?<![\w-])variant="primary"|:variant="[^"]*'primary'[^"]*"/g,
    ) ?? []
  ).length;

// A view has one main action. A file that writes more is named here with
// how many and why: its buttons are in different views, or only one renders.
const SEVERAL_PRIMARIES = {
  'src/ui/views/StoriesView.vue': [
    2,
    'two views: Stories is the map top bar’s main action; Browse stories is the first-visit popup’s',
  ],
  'src/ui/views/panels/EntityCard.vue': [
    3,
    'one renders: the card leads with Cockpit (Bridge view, Orbital view), else Follow, else Fly to',
  ],
  'src/ui/views/stories/ExploreScreen.vue': [
    3,
    'three views: the filter sheet’s Done; Play for the picked story, on its feed card (phone) and in the preview pane (desktop)',
  ],
};

/** Each style rule of `css`, inside at-rules and nested rules too. */
function rules(css) {
  const out = [];
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = match[1].split(/[;}]/).pop().trim();
    if (!prelude || prelude.startsWith('@')) continue;
    const declarations = match[2]
      .split(';')
      .map((line) => line.split(':'))
      .filter((parts) => parts.length > 1)
      .map(([property, ...value]) => [
        property.trim().toLowerCase(),
        value
          .join(':')
          .replace(/\s+/g, ' ')
          .replace(/\( /g, '(')
          .replace(/ \)/g, ')')
          .replace(/\s*!important$/, '')
          .trim(),
      ]);
    out.push({ selectors: selectorList(prelude), declarations });
  }
  return out;
}

/** A selector list split at its top-level commas, whitespace collapsed. */
function selectorList(prelude) {
  const out = [''];
  let depth = 0;
  for (const char of prelude) {
    if ('(['.includes(char)) depth += 1;
    if (')]'.includes(char)) depth -= 1;
    if (char === ',' && depth === 0) out.push('');
    else out[out.length - 1] += char;
  }
  return out.map((selector) =>
    selector
      .replace(/\s+/g, ' ')
      .replace(/\( /g, '(')
      .replace(/ \)/g, ')')
      .trim(),
  );
}

/** The compound a selector styles: what follows its last combinator. */
function subject(selector) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if ('(['.includes(char)) depth += 1;
    if (')]'.includes(char)) depth -= 1;
    if (depth === 0 && ' >+~'.includes(char)) start = index + 1;
  }
  return selector.slice(start);
}

/** `text` without what its `pseudo(...)` holds, nesting included. */
function without(text, pseudo) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    if (text.startsWith(`${pseudo}(`, index)) {
      index += pseudo.length;
      let depth = 0;
      do {
        if (text[index] === '(') depth += 1;
        if (text[index] === ')') depth -= 1;
        index += 1;
      } while (depth > 0 && index < text.length);
    } else {
      out += text[index];
      index += 1;
    }
  }
  return out;
}

// The colours a value writes, as [r, g, b] (and its alpha where written).
const HEX = /#([0-9a-f]{3,8})(?![0-9a-f])/gi;
const RGB = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?/gi;
function colours(value) {
  value = resolvePaletteColors(value);
  const found = [];
  for (const [, hex] of value.matchAll(HEX)) {
    const full =
      hex.length < 6 ? [...hex.slice(0, 3)].map((c) => c + c).join('') : hex;
    found.push([0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)));
  }
  for (const [, r, g, b] of value.matchAll(RGB))
    found.push([Number(r), Number(g), Number(b)]);
  return found;
}
// The app's cyans, by name or by number, and the oranges and ambers.
const ACCENT_NAME =
  /var\(--(?:accent|gev-tool-on|cockpit-accent|voice-panel-accent|primary-fill)\b/;
const isCyan = ([r, g, b]) => r < 170 && g > 180 && b > 200;
// Not the reds of a danger tone (#ff7272), which sit below in green.
const isOrange = ([r, g, b]) => r > 200 && g > 140 && g < 226 && b < 150;
const isDark = ([r, g, b]) => r + g + b < 120;
const cyan = (value) => ACCENT_NAME.test(value) || colours(value).some(isCyan);
const orange = (value) => colours(value).some(isOrange);

// What says "this one" on the control a rule styles: ARIA's states, and the
// state classes the views toggle.
const STATE =
  /\[aria-(?:pressed|selected|checked)=["']?true|\[aria-current(?!=["']?false)|\.(?:active|is-active|is-on|is-live|is-selected|selected|on|current)(?![\w-])|--(?:on|selected|active|current|pressed)(?![\w-])/;
/** The state a selector's subject is in, if it is one a control shows. */
function selectedState(selector) {
  const compound = subject(selector);
  if (compound.includes('::')) return null;
  return without(without(compound, ':not'), ':has').match(STATE)?.[0] ?? null;
}

// The selected look's three tokens, by the property that takes each.
const TOKEN = {
  color: 'var(--selected-text)',
  background: 'var(--selected-fill)',
  border: 'var(--selected-border)',
};
function kindOf(property) {
  if (property === 'color') return 'color';
  if (/^background(-color)?$/.test(property)) return 'background';
  if (
    /^border(-(top|right|bottom|left|inline|block)(-(start|end))?)?(-color)?$/.test(
      property,
    )
  )
    return 'border';
  return null;
}

/**
 * Each declaration in `css` that colours a selected state on its own: with a
 * cyan or an orange it writes itself, where the kit's token goes.
 */
function ownSelectedLooks(css) {
  const found = [];
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      if (!selectedState(selector)) continue;
      for (const [property, value] of rule.declarations) {
        const kind = kindOf(property);
        if (!kind || !(cyan(value) || orange(value))) continue;
        const rest = value.replace(TOKEN[kind], '');
        if (value.includes(TOKEN[kind]) && !cyan(rest) && !orange(rest))
          continue;
        found.push(
          `${selector} { ${property}: ${resolvePaletteColors(value)} }`,
        );
      }
    }
  return found;
}

/**
 * Each rule in `css` that fills with the accent under a dark label: the main
 * action's look, which only the kit's primary button wears.
 */
function ownFills(css) {
  const found = [];
  for (const rule of rules(css)) {
    const value = (name) =>
      rule.declarations.find(([property]) => property === name)?.[1] ?? '';
    const fill = resolvePaletteColors(
      value('background') || value('background-color'),
    );
    const solid =
      /^(?:var\(--(?:accent|primary-fill|cockpit-accent)\)|#[0-9a-f]{3,6})$/i.test(
        fill,
      ) && cyan(fill);
    if (solid && colours(value('color')).some(isDark))
      for (const selector of rule.selectors)
        found.push(`${selector} { background: ${fill} }`);
    else if (/var\(--primary-/.test(JSON.stringify(rule.declarations)))
      for (const selector of rule.selectors)
        found.push(`${selector} { uses the primary tokens }`);
  }
  return found;
}

// Filled marks that are not controls, and selected states coloured by
// something other than selection. Each is named with its reason, and the
// tests below drop an entry that goes.
const NOT_A_MAIN_ACTION = {
  'src/ui/styles/first-run.css': [
    // The welcome's Next: PR #2076 owns the welcome and makes it the kit's
    // primary button.
    '.first-run-enter { background: #30c2e0 }',
  ],
  'src/ui/styles/stories.css': [
    '#gev-stories .fh-filter b { background: var(--accent) }', // the count of filters on, a badge
  ],
};
const NOT_THE_SELECTED_LOOK = {
  'src/ui/styles/cockpit.css': [
    // The pitch scale's tick at the current pitch: an instrument's reading.
    '.cockpit-pitch-rail span.active { color: var(--cockpit-accent) }',
  ],
  'src/ui/styles/first-run.css': [
    // The welcome's chosen mode (the app's one orange selection) and its
    // progress dots: PR #2076 owns the welcome and moves them to the tokens.
    "[aria-pressed='true'] { border-color: rgba(48, 194, 224, 0.75) }",
    "[aria-pressed='true'] { border-color: rgba(255, 173, 114, 0.85) }",
    "[aria-pressed='true']:hover { border-color: rgba(255, 173, 114, 0.85) }",
    "[aria-pressed='true']:focus-visible { border-color: rgba(255, 173, 114, 0.85) }",
  ]
    .map((line) => `.first-run-missions button${line}`)
    .concat('.first-run-dots li.on { background: #30c2e0 }'),
  'src/ui/styles/radio.css': [
    // The local receiver's card is amber throughout (its own palette).
    '.sdr-radio-card button:where(:not(.ui-toggle)).active { border-color: #ffd27a }',
  ],
  'src/ui/styles/stories.css': [
    // A pager's dot: the dot itself is the mark.
    "#gev-stories .pg-dots button[aria-current='true'] { background: var(--accent) }",
  ],
  'src/ui/styles/street-level.css': [
    // A provider's chips are keyed with the provider's colour (chip.css).
    "[data-layer-id='street-level'] .data-toggle-chip[data-chip-color].active { color: var(--chip-color, var(--accent)) }",
    "[data-layer-id='street-level'] .data-toggle-chip[data-chip-color].active { border-color: var(--chip-color, var(--accent)) }",
    "[data-layer-id='street-level'] .data-toggle-chip[data-chip-color].active { background: color-mix(in srgb, var(--chip-color, var(--accent)) 14%, transparent) }",
  ],
  'src/ui/styles/voice-cost.css': [
    // The premium voice tier is amber because it costs more: a warning.
    "[aria-pressed='true'] { color: #ffd27a }",
    "[aria-pressed='true'] { border-color: rgba(255, 210, 122, 0.55) }",
    "[aria-pressed='true'] { background: rgba(255, 210, 122, 0.12) }",
  ].map((line) => `.gev-voice-tier-btn${line}`),
};

const views = () =>
  sourceFiles(['.vue']).filter((file) => !file.startsWith('src/ui/kit/'));
const stylesheets = () => [
  ...sourceFiles(['.css']).map((file) => [file, read(file)]),
  ...sourceFiles(['.vue']).map((file) => [
    file,
    [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1])
      .join('\n'),
  ]),
];

/** `found` without what `allowed` names; fails on an entry no longer found. */
function unexplained(found, allowed) {
  const left = new Set(
    Object.entries(allowed).flatMap(([file, lines]) =>
      lines.map((line) => `${file}: ${line}`),
    ),
  );
  const out = found.filter((entry) => !left.delete(entry));
  assert.deepEqual([...left], [], 'an exception that is gone leaves the list');
  return out;
}

test('the scans find a second main action, a fill and a selected look of its own', () => {
  assert.equal(
    primaries(
      `<template><UiButton variant="primary">A</UiButton><UiButton :variant="lead ? 'primary' : 'ghost'">B</UiButton><UiButton variant="action">C</UiButton><!-- variant="primary" --></template><script>const v = 'variant="primary"';</script>`,
    ),
    2,
  );

  assert.deepEqual(
    ownFills(
      `.save-btn { background: var(--accent); color: #001820; }
       #x .go:hover { background-color: #36dcff; color: #06141b }
       .mine { border-color: var(--primary-fill) }
       .dot { background: var(--accent) }
       .bar { background: #00d4ff; color: #fff }
       .tint { background: rgba(0, 212, 255, 0.12); color: #000 }`,
    ),
    [
      '.save-btn { background: var(--accent) }',
      '#x .go:hover { background-color: #36dcff }'.replace('-color', ''),
      '.mine { uses the primary tokens }',
    ],
  );

  const found = (css) => ownSelectedLooks(css);
  assert.deepEqual(
    found(
      `.seg[aria-checked='true'] { background: var(--accent); color: #000; }
       .mode.is-selected { border-color: #ff9f43; color: #ffb547 }
       .tab[aria-selected="true"] { color: #7af0ff; border-bottom-color: rgba(54, 220, 255, 0.6) }
       #x .row.active:hover { background: rgba(0, 212, 255, 0.08) }
       .step[aria-current='step'] { border: 1px solid var(--accent) }
       .item--on { color: var(--gev-tool-on) }
       .pick.on { background: color-mix(in srgb, var(--selected-fill), #00d4ff) }`,
    ),
    [
      ".seg[aria-checked='true'] { background: var(--accent) }",
      '.mode.is-selected { border-color: #ff9f43 }',
      '.mode.is-selected { color: #ffb547 }',
      '.tab[aria-selected="true"] { color: #7af0ff }',
      '.tab[aria-selected="true"] { border-bottom-color: rgba(54, 220, 255, 0.6) }',
      '#x .row.active:hover { background: rgba(0, 212, 255, 0.08) }',
      ".step[aria-current='step'] { border: 1px solid var(--accent) }",
      '.item--on { color: var(--gev-tool-on) }',
      '.pick.on { background: color-mix(in srgb, var(--selected-fill), #00d4ff) }',
    ],
  );
  // The tokens, a state's neutral colours, what sits inside a selected
  // control, and a control that is not in a state are not a look of its own.
  assert.deepEqual(
    found(
      `.tab[aria-selected='true'] { color: var(--selected-text); border-color: var(--selected-border); background: var(--selected-fill) }
       .seg.active { box-shadow: inset 0 0 0 1px var(--selected-border); border: 1px solid var(--selected-border) }
       .row.active { color: #fff; background: rgba(255, 255, 255, 0.08); border-color: transparent }
       .row.active .dot { background: var(--accent) }
       .row.active::before { color: var(--accent) }
       .row:has(.x.active) { color: var(--accent) }
       .btn:not(.active):hover { color: var(--accent) }
       .pin.is-on { color: #ff5c6c }
       .btn[aria-pressed='false'], .btn[aria-current='false'] { color: var(--accent) }
       .onward, .reaction { color: var(--accent) }`,
    ),
    [],
  );
});

test('a view has one main action', () => {
  const counts = {};
  for (const file of views()) {
    const count = primaries(read(file));
    if (count > 1) counts[file] = count;
  }
  assert.deepEqual(
    counts,
    Object.fromEntries(
      Object.entries(SEVERAL_PRIMARIES).map(([file, [count]]) => [file, count]),
    ),
    'one variant="primary" a view: the others are ordinary actions',
  );
  // The scan knows the sites.
  for (const file of [
    'src/ui/views/LayerPanelsView.vue',
    'src/ui/views/panels/ChatPanel.vue',
    'src/ui/views/stories/StoriesHeader.vue',
  ])
    assert.equal(primaries(read(file)), 1, file);
});

test('the main action is filled with the accent, and only the kit draws that', () => {
  const kit = rules(read(PRIMARY_CSS));
  const body = (selector) =>
    Object.fromEntries(
      kit.find((rule) => rule.selectors.includes(selector))?.declarations ?? [],
    );
  const primary = body('.ui-button.ui-button--primary:not(:disabled)');
  assert.equal(primary.background, 'var(--primary-fill)');
  assert.equal(primary['border-color'], 'var(--primary-fill)');
  assert.equal(primary.color, 'var(--primary-text)');
  const root = body(':root');
  assert.equal(root['--primary-fill'], 'var(--accent)');
  assert.ok(colours(root['--primary-text']).every(isDark));

  const found = [];
  for (const [file, css] of stylesheets())
    if (file !== PRIMARY_CSS)
      for (const line of ownFills(css)) found.push(`${file}: ${line}`);
  assert.deepEqual(
    unexplained(found, NOT_A_MAIN_ACTION),
    [],
    'a main action is a UiButton variant="primary"; nothing else is filled with the accent',
  );
});

test('selected has one look: the kit’s tokens, never a fill or an orange', () => {
  // The tokens: accent text and outline, and a tint, not a fill.
  const tokens = Object.fromEntries(
    rules(read(SELECTED_CSS)).find((rule) => rule.selectors.includes(':root'))
      .declarations,
  );
  assert.deepEqual(tokens, {
    '--selected-text': 'var(--accent)',
    '--selected-border': 'var(--accent)',
    '--selected-fill': 'var(--color-selected-tint)',
  });
  // Only the kit defines them; no other sheet points them elsewhere.
  for (const [file, css] of stylesheets())
    if (file !== SELECTED_CSS)
      assert.doesNotMatch(css, /--selected-(?:text|border|fill)\s*:/, file);

  // The kit's own controls wear them.
  const all = stylesheets().flatMap(([, css]) => rules(css));
  for (const selector of [
    ".ui-segmented__item[aria-checked='true']",
    '.ui-button--chip.ui-button--pressed',
    '.ui-button--action.ui-button--pressed:not(:disabled)',
    '.ui-rail__item--on',
  ]) {
    const rule = all.find((entry) => entry.selectors.includes(selector));
    const written = Object.fromEntries(rule.declarations);
    assert.equal(written.color, TOKEN.color, selector);
    assert.equal(written.background, TOKEN.background, selector);
  }

  const found = [];
  let states = 0;
  for (const [file, css] of stylesheets()) {
    if (file === TOGGLE_CSS) continue;
    states += rules(css).filter((rule) =>
      rule.selectors.some(selectedState),
    ).length;
    for (const line of ownSelectedLooks(css)) found.push(`${file}: ${line}`);
  }
  assert.ok(states > 80, 'the scan finds the selected states');
  assert.deepEqual(
    unexplained(found, NOT_THE_SELECTED_LOOK),
    [],
    'a selected state takes its colours from selected.css: var(--selected-text), var(--selected-border), var(--selected-fill)',
  );
});
