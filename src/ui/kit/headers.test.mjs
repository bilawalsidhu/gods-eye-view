// Panels have one header, one collapse button and one close button, all the
// kit's: UiPanelHeader (title · actions · placement · collapse · close),
// UiCollapseButton (a minus) and UiCloseButton (one size, one look). No view
// builds a panel header of its own, no template writes a text glyph (×, −,
// ▶, ▸) for a close or a collapse, and no stylesheet outside the kit sizes
// or boxes a header button or the close button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaletteColors } from '../../testSupport/cssPalette.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');
// Where the kit draws the header's buttons and the close button.
const KIT_CSS = [
  'src/ui/styles/panel-header.css',
  'src/ui/styles/close-button.css',
  'src/ui/styles/panel-edge.css',
  'src/ui/styles/button-size.css',
];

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
// An opening tag's attributes; quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const TAG = new RegExp(String.raw`<(/?)([A-Za-z][\w-]*)(${ATTRS})>`, 'g');
const tidy = (tag) => tag.replace(/\s+/g, ' ').slice(0, 130);
/** A written (not bound) attribute's value. */
const attribute = (attrs, name) =>
  attrs.match(new RegExp(`(?<![:\\w-])${name}="([^"]*)"`))?.[1];
/** The classes and ids a tag writes, as selectors. */
const namesOf = (attrs) => [
  ...(attribute(attrs, 'class') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => `.${name}`),
  ...[...(attrs.match(/:class="([^"]*)"/)?.[1] ?? '').matchAll(/'([\w -]+)'/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter((name) => name && !/^(active|is-on|is-reserved)$/.test(name))
    .map((name) => `.${name}`),
  ...(attribute(attrs, 'id') ? [`#${attribute(attrs, 'id')}`] : []),
];

// A panel's title bar is the kit's. These are headings of something else,
// or frames left as they are; each is named with its reason, and the test
// drops an entry that goes.
const OWN_HEADINGS = {
  'bhote-event-header':
    'the event overlay’s banner: a name and a status, not a panel bar',
  'cockpit-card-header':
    'the cockpit cards keep their instrument frame (a kicker over the title; two rows on the briefing); their buttons are the kit’s',
  'cockpit-context-header':
    'the cockpit Contact card (see cockpit-card-header)',
  'cockpit-radar-header':
    'the cockpit bridge radar card (see cockpit-card-header)',
  'cockpit-signal-header':
    'the cockpit briefing card (see cockpit-card-header)',
  'data-library-header':
    'the Data Library dialog: PR #2076 owns it (UiDialogHeader)',
  'first-run-header': 'the welcome: PR #2076 owns it',
  'gev-credits-header': 'Data attribution: PR #2076 owns it',
  'gev-voice-card-header':
    'the reply card’s kicker line, inside the voice panel',
  'gev-voice-error-header': 'an error notice’s heading line',
  'gev-voice-panel-header':
    'the voice panel’s tab bar (back, tabs); its minimise and close are the kit’s',
  'key-setup-header': 'the keys dialog: PR #2076 owns it',
  'mission-replay-speed-header': 'a slider’s label and value',
  'radio-tuner-header': 'the tuner dial’s band and value readout',
  'rail-card-header': 'a card’s title row, inside a panel',
  'rail-card-result-header': 'a reading’s label inside a card',
};
const HEADING_CLASS = /^[\w-]*(?:-|__)header(?:-row)?$/;

/** What a template writes about panel headers. */
function headerSites(source) {
  const own = [];
  const direct = [];
  const closes = [];
  const collapses = [];
  const stack = [];
  for (const [tag, closing, name, attrs] of template(source).matchAll(TAG)) {
    const selfClosed = attrs.trimEnd().endsWith('/');
    if (closing) {
      const at = stack.findLastIndex((open) => open.name === name);
      if (at >= 0) stack.length = at;
      continue;
    }
    const classes = (attribute(attrs, 'class') ?? '').split(/\s+/);
    // The kit header may carry a feature class that places it.
    if (name !== 'UiPanelHeader') {
      for (const one of classes)
        if (HEADING_CLASS.test(one) || /^(ui-)?panel-header$/.test(one))
          own.push(one);
    }
    if (name === 'UiPanelToggle' || name === 'UiPanelEdge')
      direct.push(tidy(tag));
    if (
      name === 'PanelCollapseButton' &&
      !stack.some((open) => open.name === 'UiPanelHeader')
    )
      direct.push(tidy(tag));
    const site = {
      names: namesOf(attrs),
      around: stack.flatMap((o) => o.names),
    };
    if (name === 'UiCloseButton') closes.push(site);
    if (name === 'UiCollapseButton' || name === 'PanelCollapseButton')
      collapses.push(site);
    if (!selfClosed && !/^(?:img|input|br|hr)$/i.test(name))
      stack.push({ name, names: namesOf(attrs) });
  }
  return { own, direct, closes, collapses };
}

// A text glyph standing in for a close or a collapse: the whole content of a
// button or a summary.
const GLYPH_BUTTON = new RegExp(
  String.raw`<(UiButton|UiCloseButton|button|summary)\b${ATTRS}>\s*(?:\{\{\s*['"])?[×✕✖−–▶▸◀◂▾▴▲▼+]\s*(?:['"]\s*\}\})?\s*</\1>`,
  'g',
);
const textGlyphs = (source) =>
  [...template(source).matchAll(GLYPH_BUTTON)].map((match) => tidy(match[0]));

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
        value.join(':').replace(/\s+/g, ' ').trim(),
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

/** A selector's compounds, split at its top-level combinators. */
function compounds(selector) {
  const out = [''];
  let depth = 0;
  for (const char of selector) {
    if ('(['.includes(char)) depth += 1;
    if (')]'.includes(char)) depth -= 1;
    if (depth === 0 && ' >+~'.includes(char)) out.push('');
    else out[out.length - 1] += char;
  }
  return out.filter(Boolean);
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
const has = (text, names) =>
  names.some((name) =>
    new RegExp(`${name.replace(/[.#]/g, '\\$&')}(?![\\w-])`).test(text),
  );
/** The compounds that say where a rule's subject sits (see toggles.test.mjs). */
function parents(parts) {
  const before = parts.at(-2) ?? '';
  const list = before.match(/^:(?:is|where)\(([\s\S]*)\)$/)?.[1];
  return list
    ? selectorList(list).map((selector) => compounds(selector).at(-1) ?? '')
    : [before];
}

/**
 * A selector whose subject is a list (`.a :is(.b button, input)`) as the
 * selectors it stands for (`.a .b button`, `.a input`), so each is read on
 * its own.
 */
function alternatives(selector) {
  const parts = compounds(selector);
  const list = parts.at(-1)?.match(/^:(?:is|where)\(([\s\S]*)\)$/)?.[1];
  if (!list) return [selector];
  const lead = selector.slice(0, selector.lastIndexOf(parts.at(-1)));
  return selectorList(list).map((one) => `${lead}${one}`);
}

// What makes a button's size, corners and box, which only the kit sets; for
// the close button its colour too. A feature rule places it: position,
// margin, order, a grid cell, or hides it.
const BOX =
  /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|padding(?:-[a-z-]+)?|border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?(?:-(?:width|style|color))?|border(?:-[a-z]+)*-radius|background(?:-color|-image)?|box-shadow|font|font-size)$/;
const KIT_NAMES = [
  '.ui-close-button',
  '.ui-collapse-button',
  '.ui-panel-edge',
  '.panel-collapse-btn',
];

/**
 * Each declaration in `css` that sizes, boxes or (for a close button)
 * colours one of the kit's header buttons. `closes` and `collapses` are the
 * classes and ids the views write on them; `around` the elements they sit
 * in, where a rule for every `button` reaches them too.
 */
function oneOffs(css, { closes, collapses, around }) {
  const found = [];
  for (const rule of rules(css))
    for (const selector of rule.selectors.flatMap(alternatives)) {
      const parts = compounds(selector);
      const compound = parts.at(-1);
      if (compound.includes('::')) continue;
      const subject = without(without(compound, ':not'), ':has');
      const close = has(subject, ['.ui-close-button', ...closes]);
      const named = close || has(subject, [...KIT_NAMES, ...collapses]);
      const reached =
        /^button(?![\w-])/.test(subject) &&
        parents(parts).some((parent) => has(without(parent, ':not'), around)) &&
        !/:not\([^()]*\.ui-button--icon/.test(compound);
      if (!named && !reached) continue;
      for (const [property, value] of rule.declarations)
        if (BOX.test(property) || (close && property === 'color'))
          found.push(
            `${selector} { ${property}: ${resolvePaletteColors(value)} }`,
          );
    }
  return found;
}

const views = () =>
  sourceFiles(['.vue']).filter((file) => !file.startsWith('src/ui/kit/'));
const stylesheets = () => [
  ...sourceFiles(['.css'])
    .filter((file) => !KIT_CSS.includes(file))
    .map((file) => [file, read(file)]),
  ...sourceFiles(['.vue']).map((file) => [
    file,
    [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1])
      .join('\n'),
  ]),
];

// The views PR #2076 owns, whose closes still pass the retired props.
const RETIRED_CLOSE_PROPS = [
  'src/ui/views/ProviderSettingsView.vue',
  'src/ui/credits/CreditsView.vue',
];

// Size rules that stay, each with its reason; the last test drops an entry
// that goes.
const ALLOWED = {
  // The kit's icon button skin, which the collapse button wears twice: as a
  // UiButton variant="icon" and by its hook class (kitStyles pins the pair).
  'src/ui/styles/controls.css': [
    '.panel-collapse-btn { border: 1px solid rgba(255, 255, 255, 0.12) }',
    '.panel-collapse-btn { background: rgba(255, 255, 255, 0.03) }',
    '.panel-collapse-btn:hover { border-color: var(--glass-border-hover) }',
    '.panel-collapse-btn:hover { background: rgba(255, 255, 255, 0.07) }',
  ],
  // The two dialogs PR #2076 owns still size and box their close buttons;
  // it moves them to the kit's (their views write the classes).
  'src/ui/styles/library.css': [
    '.data-library-close { min-width: 30px }',
    '.data-library-close { font-size: 16px }',
  ],
  'src/ui/styles/panel-surfaces.css': [
    '{ min-width: 0 }',
    '{ min-height: 30px }',
    '{ max-width: 100% }',
    '{ padding: 5px 8px }',
    '{ border: 1px solid var(--glass-border) }',
    '{ border-radius: var(--btn-radius) }',
    '{ background: var(--bg-dark) }',
    '{ color: var(--text-primary) }',
    '{ font: inherit }',
    ":hover:not(:disabled):not([aria-disabled='true']) { border-color: var(--glass-border-hover) }",
    ":hover:not(:disabled):not([aria-disabled='true']) { background: var(--accent-dim) }",
    "[aria-invalid='true'] { color: var(--panel-surface-error) }",
    "[aria-invalid='true'] { border-color: var(--panel-surface-error) }",
  ].map(
    (line) => `.panel-surface-control${line.startsWith('{') ? ' ' : ''}${line}`,
  ),
  'src/ui/styles/provider-settings.css': [
    ' { padding: 0.15rem }',
    ' { color: rgb(var(--color-text-cool-rgb) / 0.6) }',
    ' { border: 1px solid transparent }',
    ' { border-radius: 0.3rem }',
    ':hover { color: rgb(var(--color-text-tint-rgb) / 0.95) }',
    ':hover { border-color: rgba(54, 220, 255, 0.5) }',
    ':focus-visible { color: rgb(var(--color-text-tint-rgb) / 0.95) }',
    ':focus-visible { border-color: rgba(54, 220, 255, 0.5) }',
  ].map((line) => resolvePaletteColors(`.key-setup-close${line}`)),
};

test('the scans find a header of its own, a text glyph and a restyled button', () => {
  const sites = headerSites(
    `<template><div class="my-panel"><div class="panel-header"><span>T</span><UiPanelToggle target="x" /></div><header class="tool-header"><UiPanelEdge /><UiCloseButton id="x-close" class="tool-close" label="Close" /></header><UiPanelHeader class="pp-header-row" title="T"><template #collapse><PanelCollapseButton target="x" /></template></UiPanelHeader><PanelCollapseButton target="y" /><UiCollapseButton id="collapse-y" :expanded="open" label="Collapse" /></div></template>`,
  );
  assert.deepEqual(sites.own, ['panel-header', 'tool-header']);
  assert.equal(sites.direct.length, 3);
  assert.deepEqual(sites.closes, [
    {
      names: ['.tool-close', '#x-close'],
      around: ['.my-panel', '.tool-header'],
    },
  ]);
  assert.deepEqual(
    sites.collapses.map((site) => site.names),
    [[], [], ['#collapse-y']],
  );

  for (const markup of [
    '<template><UiButton class="x" @click="close">×</UiButton></template>',
    '<template><button type="button" :aria-label="l"> − </button></template>',
    `<template><UiButton>{{ '▶' }}</UiButton></template>`,
    '<template><summary class="fold">▸</summary></template>',
  ])
    assert.equal(textGlyphs(markup).length, 1, markup);
  for (const markup of [
    '<template><UiCloseButton label="Close" /></template>',
    '<template><span>−10</span><UiButton>+ Add</UiButton></template>',
    '<template><!-- <button>×</button> --><p>4×</p></template>',
  ])
    assert.equal(textGlyphs(markup).length, 0, markup);

  const scan = (css) =>
    oneOffs(css, {
      closes: ['.tool-close', '#x-close'],
      collapses: ['#collapse-y'],
      around: ['.tool-header'],
    });
  assert.deepEqual(
    scan(
      `.tool-close { width: 30px; height: 30px; color: #fff; margin-inline-start: auto; }
       #app .ui-close-button:hover { background: rgba(255, 255, 255, 0.1) }
       @media (pointer: coarse) { #x-close { min-height: 44px } }
       #collapse-y { border-radius: 50%; color: red }
       .panel-collapse-btn { padding: 2px }
       .tool-header button { width: 2rem; border: 0 }
       #app :is(.tool-header button, input[type='number']) { min-height: 2rem }`,
    ),
    [
      '.tool-close { width: 30px }',
      '.tool-close { height: 30px }',
      '.tool-close { color: #fff }',
      '#app .ui-close-button:hover { background: rgba(255, 255, 255, 0.1) }',
      '#x-close { min-height: 44px }',
      '#collapse-y { border-radius: 50% }',
      '.panel-collapse-btn { padding: 2px }',
      '.tool-header button { width: 2rem }',
      '.tool-header button { border: 0 }',
      '#app .tool-header button { min-height: 2rem }',
    ],
  );
  // Placing a button, hiding it, and a rule that leaves the kit's glyph
  // buttons out are not a look of its own.
  assert.deepEqual(
    scan(
      `.tool-close { position: absolute; top: 4px; inset-inline-end: 4px; margin: 0; order: 3; flex: none; }
       body.mobile-shell .panel-collapse-btn { display: none }
       .tool-header button:not(.ui-button--icon) { width: 2rem }
       .elsewhere button { height: 30px }
       .tool-close-row { height: 40px }
       #collapse-y { color: red }`,
    ),
    [],
  );
});

test('every panel header is the kit’s UiPanelHeader', () => {
  const own = new Set();
  const direct = [];
  let headers = 0;
  for (const file of views()) {
    const source = read(file);
    headers += (template(source).match(/<UiPanelHeader\b/g) ?? []).length;
    const sites = headerSites(source);
    for (const one of sites.own) own.add(one);
    // PanelCollapseButton itself wraps the kit's toggle.
    if (file !== 'src/ui/rail/PanelCollapseButton.vue')
      for (const tag of sites.direct) direct.push(`${file}: ${tag}`);
  }
  assert.ok(headers >= 3, 'the scan finds the kit headers');
  assert.deepEqual(
    direct,
    [],
    'the placement switch and the collapse button belong in a UiPanelHeader',
  );
  assert.deepEqual(
    [...own].sort(),
    Object.keys(OWN_HEADINGS).sort(),
    'a panel’s title bar is a UiPanelHeader; another kind of heading is named in OWN_HEADINGS with its reason',
  );
});

test('the kit header has one order, one collapse glyph and one close', () => {
  // title · badge · rule · actions · placement · collapse · close.
  const header = template(read('src/ui/kit/UiPanelHeader.vue'));
  const order = [
    'name="lead"',
    'name="title"',
    'name="badge"',
    'panel-divider',
    'name="actions"',
    '<UiPanelEdge',
    'name="collapse"',
    'name="close"',
    '<UiCloseButton',
  ].map((part) => header.indexOf(part));
  assert.ok(
    order.every(
      (at, index) => at >= 0 && (index === 0 || at > order[index - 1]),
    ),
    `the header's parts are in order: ${order}`,
  );
  // Every collapse is a minus (a plus where a layout still shows what is
  // collapsed, to open it); the state is aria-expanded.
  const collapse = template(read('src/ui/kit/UiCollapseButton.vue'));
  assert.match(collapse, /:name="props\.expanded \? 'remove' : 'add'"/);
  assert.equal(collapse.match(/<UiIcon\b/g).length, 1);
  assert.match(collapse, /variant="icon"/);
  assert.match(collapse, /:aria-expanded=/);
  assert.match(collapse, /:aria-controls=/);
  assert.match(
    template(read('src/ui/kit/UiPanelToggle.vue')),
    /<UiCollapseButton\b/,
  );
  // The close is the small glyph button with the close symbol, and takes no
  // size or look from its caller.
  const closeSource = read('src/ui/kit/UiCloseButton.vue');
  assert.match(template(closeSource), /variant="icon"/);
  assert.match(template(closeSource), /name="close" :size="16"/);
  assert.doesNotMatch(
    template(closeSource),
    /props\.(glyph|bare)|:size="(?!16)/,
  );
  // No view asks for another size or kind of close. The two views PR #2076
  // owns still pass the retired glyph and bare, which do nothing.
  const asked = [];
  for (const file of views())
    for (const [tag] of template(read(file)).matchAll(
      /<UiCloseButton\b(?:[^>"']|"[^"]*"|'[^']*')*>/g,
    )) {
      const retired = RETIRED_CLOSE_PROPS.includes(file) ? '' : '|glyph|bare';
      if (new RegExp(`\\s:?(?:size|variant${retired})\\b`).test(tag))
        asked.push(`${file}: ${tag.replace(/\s+/g, ' ').slice(0, 100)}`);
    }
  assert.deepEqual(asked, [], 'UiCloseButton has one size and one look');

  // The placement switch shows its mode: its glyph turns a quarter while
  // pressed, with no animation for a person who asked for less motion. The
  // collapse glyph never turns, and no panel collapses to its header.
  const css = read('src/ui/styles/panel-header.css');
  const kit = rules(css);
  const body = (selector) =>
    Object.fromEntries(
      kit.find((rule) => rule.selectors.includes(selector))?.declarations ?? [],
    );
  assert.equal(
    body(".ui-panel-edge[aria-pressed='true'] .material-symbols-outlined")
      .transform,
    'rotate(90deg)',
  );
  assert.doesNotMatch(css, /ui-collapse-button|\.folded/);
  assert.match(
    css.replace(/\s+/g, ' '),
    /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.ui-panel-edge \.material-symbols-outlined \{ transition: none; \}/,
  );
  assert.match(
    template(read('src/ui/kit/UiPanelEdge.vue')),
    /:aria-pressed="String\(on\)"/,
  );
});

test('no template writes a text glyph for a close or a collapse', () => {
  const found = [];
  for (const file of sourceFiles(['.vue']))
    for (const tag of textGlyphs(read(file))) found.push(`${file}: ${tag}`);
  assert.deepEqual(found, [], 'use UiCloseButton or UiCollapseButton');
});

test('no stylesheet sizes or boxes a header button or the close button', () => {
  const sites = views().map((file) => headerSites(read(file)));
  const names = (kind) => [
    ...new Set(sites.flatMap((site) => site[kind].flatMap((one) => one.names))),
  ];
  const around = [
    ...new Set(
      sites.flatMap((site) =>
        [...site.closes, ...site.collapses].flatMap((one) => one.around),
      ),
    ),
  ];
  const closes = names('closes');
  // The scan knows the sites.
  for (const name of ['#gev-chat-close', '.entity-card__close'])
    assert.ok(closes.includes(name), name);
  const found = [];
  const unused = new Set(
    Object.entries(ALLOWED).flatMap(([file, lines]) =>
      lines.map((line) => `${file}: ${line}`),
    ),
  );
  for (const [file, css] of stylesheets())
    for (const line of oneOffs(css, {
      closes,
      collapses: names('collapses'),
      around,
    })) {
      const entry = `${file}: ${line}`;
      if (unused.delete(entry) || ALLOWED[file]?.includes(line)) continue;
      found.push(entry);
    }
  assert.deepEqual(
    found,
    [],
    'a feature class places a header button or a close button; the kit draws it',
  );
  assert.deepEqual(
    [...unused],
    [],
    'an exception that is gone leaves the list',
  );
});
