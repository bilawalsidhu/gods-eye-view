// A search box, a dropdown and a checkbox each have one look, the kit's:
// UiSearchField (search-field.css), UiSelect (form-field.css, `.ui-select`)
// and UiCheckbox (checkbox.css). A template uses the kit component, never a
// bare `<select>` or search or checkbox `<input>`; a feature class may place
// the control, and no other stylesheet gives it a height, corners, a font or
// an arrow of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

// The kit's own files: the components that draw the three controls, and the
// stylesheets that hold their look.
const KIT_COMPONENTS = [
  'src/ui/kit/UiSearchField.vue',
  'src/ui/kit/UiSelect.js',
  'src/ui/kit/UiCheckbox.vue',
];
const KIT_CSS = [
  'src/ui/styles/search-field.css',
  'src/ui/styles/form-field.css',
  'src/ui/styles/checkbox.css',
];
const OMNIBAR = 'src/ui/views/panels/Omnibar.vue';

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

// ── Templates ──────────────────────────────────────────────────────────────

const template = (source) =>
  /<template>[\s\S]*<\/template>/.exec(source)?.[0] ?? '';
const styles = (source) =>
  [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map((match) => match[1])
    .join('\n');
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const tags = (source, name) =>
  source.match(new RegExp(`<${name}(?![\\w-])${ATTRS}>`, 'g')) ?? [];
/** The value of a plain (unbound) attribute of `tag`. */
const attribute = (tag, name) =>
  new RegExp(`[\\s"']${name}="([^"]*)"`).exec(tag)?.[1];

/** Each bare search box, dropdown or checkbox in a Vue template. */
function bareControls(source) {
  const markup = template(source).replace(/<!--[\s\S]*?-->/g, '');
  return [
    ...tags(markup, 'select'),
    ...tags(markup, 'input').filter((tag) =>
      /[\s"']:?(?:type=["']+(?:search|checkbox)|role=["']+searchbox)["']/.test(
        tag,
      ),
    ),
  ];
}

/** Each place a script builds one of the three controls by hand. */
function builtControls(source) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  return (
    code.match(
      /createElement\(\s*['"]select['"]|\bh\(\s*['"]select['"]|<select[\s>]|type\s*[:=]\s*['"](?:search|checkbox)['"]/g,
    ) ?? []
  );
}

const views = () => sourceFiles(['.vue']);
const scripts = () =>
  sourceFiles(['.js']).filter(
    (file) => !/\.test\.js$/.test(file) && !KIT_COMPONENTS.includes(file),
  );

// ── Stylesheets ────────────────────────────────────────────────────────────

/**
 * Each style rule of `css`, inside at-rules too. A nested rule's selectors
 * are joined to its parent's (`&` stands for the parent).
 */
function rules(css) {
  const out = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let at = 0;
  // Reads one block's contents, after its `{`; returns its declarations.
  const block = (parents) => {
    const declarations = [];
    let text = '';
    let quote = '';
    let depth = 0;
    const declare = () => {
      const colon = text.indexOf(':');
      if (colon > 0 && !text.trim().startsWith('@'))
        declarations.push([
          text.slice(0, colon).trim().toLowerCase(),
          text.slice(colon + 1).trim(),
        ]);
      text = '';
    };
    while (at < source.length) {
      const char = source[at++];
      if (quote) {
        if (char === quote) quote = '';
        text += char;
      } else if (char === '"' || char === "'") {
        quote = char;
        text += char;
      } else if (char === '(' || char === ')') {
        depth += char === '(' ? 1 : -1;
        text += char;
      } else if (depth) text += char;
      else if (char === ';') declare();
      else if (char === '}') break;
      else if (char === '{') {
        const prelude = text.trim();
        text = '';
        if (prelude.startsWith('@')) {
          const own = block(parents);
          if (parents && own.length)
            out.push({ selectors: parents, declarations: own });
          continue;
        }
        const selectors = selectorList(prelude).flatMap((selector) =>
          (parents ?? ['']).map((parent) =>
            selector.includes('&')
              ? selector.replaceAll('&', parent)
              : `${parent} ${selector}`.trim(),
          ),
        );
        const rule = { selectors, declarations: [] };
        out.push(rule);
        rule.declarations = block(selectors);
      } else text += char;
    }
    declare();
    return declarations;
  };
  while (at < source.length) block(null);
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

/** A selector as [what leads to it, the compound it styles]. */
function split(selector) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if ('(['.includes(char)) depth += 1;
    if (')]'.includes(char)) depth -= 1;
    if (depth === 0 && ' >+~'.includes(char)) start = index + 1;
  }
  return [selector.slice(0, start), selector.slice(start)];
}

/**
 * The names the templates give the three controls: the classes and ids on a
 * UiSelect (which land on its `<select>`), on a UiSearchField (its frame,
 * and its input through `input-id` and `input-class`), and on a UiCheckbox
 * (its label; the box takes `input-id`). The Omnibar's input and key cap
 * wear the kit's classes on its own frame, so they count as a search box's.
 */
function controlNames(sources) {
  const names = {
    select: new Set(),
    search: new Set(['#gev-omnibar-input', '.omnibar-kbd']),
    checkLabel: new Set(),
    checkBox: new Set(),
  };
  const add = (set, tag, attr, sigil) => {
    for (const name of (attribute(tag, attr) ?? '').split(/\s+/))
      if (name) set.add(sigil + name);
  };
  for (const source of sources) {
    const markup = template(source);
    for (const tag of tags(markup, 'UiSelect')) {
      add(names.select, tag, 'class', '.');
      add(names.select, tag, 'id', '#');
    }
    for (const tag of tags(markup, 'UiSearchField')) {
      add(names.search, tag, 'class', '.');
      add(names.search, tag, 'id', '#');
      add(names.search, tag, 'input-class', '.');
      add(names.search, tag, 'input-id', '#');
    }
    for (const tag of tags(markup, 'UiCheckbox')) {
      add(names.checkLabel, tag, 'class', '.');
      add(names.checkBox, tag, 'input-id', '#');
    }
  }
  return names;
}

const has = (text, names) =>
  [...names].some((name) =>
    new RegExp(`${name.replace(/[.#]/g, '\\$&')}(?![\\w-])`).test(text),
  );
const KIT_CLASS =
  /\.ui-(?:select|search-field(?:__input)?|checkbox__input|kbd)(?![\w])/;
const ELEMENT = (name) => new RegExp(`(?:^|[\\s(,>+~])${name}(?![\\w-])`);
const TYPED = /\[type=['"]?([\w-]+)/;

/**
 * Which control a selector styles, if any: `select`, `search` or `checkbox`.
 * It is the compound after the last combinator that counts, less what it
 * leaves out (`:not(...)`); a control's parts (`::placeholder`) are not it.
 */
function controlOf(selector, names) {
  const [lead, last] = split(selector);
  const compound = last.replace(/:not\([^()]*\)/g, '');
  if (compound.includes('::')) return null;
  const type = TYPED.exec(compound)?.[1];
  if (ELEMENT('select').test(compound) || has(compound, names.select))
    return 'select';
  if (/\.ui-select(?![\w])/.test(compound)) return 'select';
  if (type === 'search' || has(compound, names.search)) return 'search';
  if (/\.ui-(?:search-field(?:__input)?|kbd)(?![\w])/.test(compound))
    return 'search';
  if (type === 'checkbox' || has(compound, names.checkBox)) return 'checkbox';
  if (/\.ui-checkbox__input(?![\w])/.test(compound)) return 'checkbox';
  // A bare `input` under a search box's frame or a checkbox's label.
  if (ELEMENT('input').test(compound) && !type) {
    if (has(lead, names.search)) return 'search';
    if (has(lead, names.checkLabel)) return 'checkbox';
  }
  return null;
}

// What makes a control's look, which only the kit's stylesheets set.
const HEIGHT = ['height', 'min-height', 'max-height', 'block-size'];
const FONT = ['font', 'font-family', 'font-size', 'font-weight'];
const ARROW = [
  'appearance',
  '-webkit-appearance',
  '-moz-appearance',
  'background-image',
  'accent-color',
];
function ownsLook([property, value], control) {
  if (HEIGHT.includes(property) || FONT.includes(property)) return true;
  if (/^border(?:-[\w-]+)?-radius$/.test(property)) return true;
  if (ARROW.includes(property)) return true;
  if (property === 'background' && /url\(/.test(value)) return true;
  // The shorthand resets a dropdown's arrow, whatever it sets.
  if (property === 'background' && control === 'select') return true;
  // A checkbox's box is square: its width is its size.
  return control === 'checkbox' && property === 'width';
}

/** Each declaration that gives one of the three controls a look of its own. */
function oneOffs(css, names) {
  const found = [];
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      const control = controlOf(selector, names);
      if (!control) continue;
      for (const declaration of rule.declarations)
        if (ownsLook(declaration, control))
          found.push(`${selector} { ${declaration.join(': ')} }`);
    }
  return found;
}

// The few rules that may still size one of them, each for its reason.
const ALLOWED = {
  // The one rule that gives every control the app's font.
  'src/ui/styles/button-size.css': [
    ':where(button, input, select, textarea) { font-family: inherit }',
  ],
  // The Arial net of buttons.test.mjs: zero specificity, under the kit's own
  // font, which every dropdown and search box now names.
  'src/ui/styles/button-size.css': [
    ':where(#data-panel, #pp-toggles, #utilities-panel, #scene-panel) :where(button, input, select, textarea) { font-family: inherit }',
  ],
  // A finger's 44px, under `@media (pointer: coarse)`.
  'src/ui/styles/voice-card.css': [
    "#gev-voice-control .gev-voice-panel :is(.gev-voice-panel-header button, select, input[type='number'], .gev-voice-card-dismiss) { min-height: 44px }",
  ],
  'src/ui/styles/voice-cost.css': [
    '#gev-voice-control:has(> .gev-voice-settings-button) .gev-voice-provider-field select { min-height: 44px }',
  ],
  // On touch, 16px text (a smaller field zooms the page when focused), which
  // the small dropdown grows with.
  'src/ui/styles/touch-targets.css': [
    'select { font-size: max(16px, 1em) !important }',
    'body:not(.mobile-shell) .ui-select--small { height: auto }',
    'body:not(.mobile-shell) .ui-select--small { min-height: 24px }',
  ],
};

const stylesheets = () => [
  ...sourceFiles(['.css'])
    .filter((file) => !KIT_CSS.includes(file))
    .map((file) => [file, read(file)]),
  ...views().map((file) => [file, styles(read(file))]),
];

// ── Tests ──────────────────────────────────────────────────────────────────

test('the scan finds a bare control in a template or a script', () => {
  const view = (markup) => `<template>${markup}</template>`;
  assert.equal(
    bareControls(view('<select id="x"><option /></select>')).length,
    1,
  );
  assert.equal(
    bareControls(view('<input type="search" v-model="q" />')).length,
    1,
  );
  assert.equal(bareControls(view('<input type="checkbox" />')).length, 1);
  assert.equal(bareControls(view('<input role="searchbox" />')).length, 1);
  assert.equal(bareControls(view("<input type='search' />")).length, 1);
  assert.equal(bareControls(view(`<input :type="'search'" />`)).length, 1);
  assert.deepEqual(
    bareControls(
      view(
        '<UiSelect id="x" /><UiSearchField label="x" /><UiCheckbox />' +
          '<input type="number" /><input type="text" /><!-- <select> -->',
      ),
    ),
    [],
  );
  assert.equal(builtControls("document.createElement('select')").length, 1);
  assert.equal(builtControls("box.type = 'checkbox';").length, 1);
  assert.equal(builtControls("h('select', {})").length, 1);
  assert.deepEqual(builtControls('// replaces the `<select>`\nrun();'), []);
});

test('the scan finds a control with a look of its own', () => {
  const names = controlNames([
    '<template><UiSelect id="sort" class="fh-sort" />' +
      '<UiSearchField class="fh-search" input-id="q" label="x" />' +
      '<UiCheckbox class="fopt" input-id="tick" /></template>',
  ]);
  const flagged = (css) => oneOffs(css, names).length;
  // By the template's class or id, the element, or the kit's class.
  for (const css of [
    '.fh-sort { height: 28px }',
    '#sort { border-radius: 4px }',
    '.panel select { font: 10px var(--font-mono) }',
    '.panel :is(button, select) { min-height: 30px }',
    '.x .ui-select { appearance: auto }',
    '.fh-sort { background: #000 url(arrow.svg) right center no-repeat }',
    '.fh-search { height: 38px }',
    '.fh-search { border-start-start-radius: 12px }',
    '.fh-search input { font-size: 14px }',
    '#q { font-family: var(--font-mono) }',
    "input[type='search'] { height: 30px }",
    '.x .ui-kbd { font-size: 11px }',
    '.omnibar-kbd { border-radius: 2px }',
    '#gev-omnibar-input { font: 0.82rem var(--font-sans) }',
    '.fopt input { width: 18px }',
    '.fopt input { accent-color: red }',
    '#tick { height: 18px }',
    "input[type='checkbox'] { appearance: auto }",
    '@media (pointer: coarse) { .fh-sort { min-height: 44px } }',
    '.fh-sort { background: none }',
    '.x .ui-search-field__input { font-size: 11px }',
    '.fh-sort { height: 28px; &:hover { color: red } }',
    '.fopt { input { width: 18px } }',
    '.a:is(.b:not(.c), .d) p { color: red } .fh-sort { height: 28px }',
    '.fh-sort { @media (width < 600px) { height: 40px } }',
  ])
    assert.equal(flagged(css), 1, css);
  // A feature class places a control, colours it, or styles what is not it.
  for (const css of [
    '.fh-sort { flex: none; width: 10rem; margin: 0 0 0 auto }',
    '.fh-search { position: sticky; top: 0; background: rgba(0, 0, 0, 0.8) }',
    '.fh-search .ui-kbd { display: none }',
    '.fopt { gap: 6px; font-size: 12px; min-height: 2rem }',
    '.fopt input { margin: 0 0 0 auto }',
    '.panel select { --gev-field-background: #09121b; min-width: 0 }',
    '.fh-search input::placeholder { color: gray }',
    ".panel input[type='number'] { height: 28px; font: inherit }",
    '.panel :is(button, textarea) { font: inherit }',
    '.fh-sorted { height: 28px }',
    'button:not(.fh-sort) { height: 28px }',
  ])
    assert.equal(flagged(css), 0, css);
});

test('every search box, dropdown and checkbox in a template is the kit’s', () => {
  const found = [];
  for (const file of views().filter((view) => !KIT_COMPONENTS.includes(view)))
    for (const tag of bareControls(read(file))) found.push(`${file}: ${tag}`);
  for (const file of scripts())
    for (const built of builtControls(read(file)))
      found.push(`${file}: ${built}`);
  assert.deepEqual(
    found,
    [],
    'use UiSearchField, UiSelect or UiCheckbox from src/ui/kit',
  );
});

test('the kit components draw the control and wear the kit’s class', () => {
  const search = template(read('src/ui/kit/UiSearchField.vue'));
  assert.match(search, /class="ui-search-field"/);
  const [input] = tags(search, 'input');
  assert.match(input, /type="search"/);
  assert.match(input, /class="ui-search-field__input"/);
  assert.match(tags(search, 'kbd')[0], /class="ui-kbd"/);
  const [box] = tags(template(read('src/ui/kit/UiCheckbox.vue')), 'input');
  assert.match(box, /type="checkbox"/);
  assert.match(box, /class="ui-checkbox__input"/);
  assert.match(read('src/ui/kit/UiSelect.js'), /class: \['ui-select',/);
});

test('every search box has the kit’s clear button: the browser’s is hidden', () => {
  const without = [];
  for (const file of views())
    for (const tag of tags(template(read(file)), 'UiSearchField'))
      if (!/\s:?clear-label=/.test(tag)) without.push(file);
  assert.deepEqual(without, [], 'pass `clear-label`');
});

test('the drawn box shows ticked and partly ticked, each with its own mark', () => {
  const mark = (state) =>
    rules(read('src/ui/styles/checkbox.css'))
      .find(({ selectors }) =>
        selectors.includes(`.ui-checkbox__input:${state}`),
      )
      ?.declarations.find(([property]) => property === 'background-image')?.[1];
  assert.match(mark('checked') ?? '', /^url\(/);
  assert.match(mark('indeterminate') ?? '', /^url\(/);
  assert.notEqual(mark('indeterminate'), mark('checked'));
});

test('the Omnibar keeps its frame and wears the kit’s input and key cap', () => {
  const markup = template(read(OMNIBAR));
  const input = tags(markup, 'input').find((tag) =>
    tag.includes('id="gev-omnibar-input"'),
  );
  assert.equal(attribute(input, 'class'), 'ui-search-field__input');
  const caps = tags(markup, 'kbd');
  assert.equal(caps.length, 1);
  assert.ok(attribute(caps[0], 'class').split(' ').includes('ui-kbd'));
});

test('a key cap in a search box is the kit’s: no view writes its own', () => {
  const found = [];
  for (const file of views().filter((view) => view !== OMNIBAR)) {
    const markup = template(read(file));
    for (const match of markup.matchAll(
      /<UiSearchField(?![\w-])[\s\S]*?<\/UiSearchField>/g,
    ))
      if (/<kbd[\s>]/.test(match[0])) found.push(file);
  }
  assert.deepEqual(found, [], 'pass the key as `shortcut`');
});

test('no stylesheet gives a search box, dropdown or checkbox a look of its own', () => {
  const names = controlNames(views().map((file) => read(file)));
  // The scan knows the sites: each kind of control is named somewhere.
  // Few checkboxes are left: an on/off setting is a UiToggle (toggles.test.mjs).
  for (const [kind, least] of [
    ['select', 4],
    ['search', 4],
    ['checkLabel', 2],
  ])
    assert.ok(names[kind].size >= least, kind);
  const found = [];
  const unused = new Set(
    Object.entries(ALLOWED).flatMap(([file, lines]) =>
      lines.map((line) => `${file}: ${line}`),
    ),
  );
  for (const [file, css] of stylesheets())
    for (const line of oneOffs(css, names)) {
      const entry = `${file}: ${line}`;
      if (unused.delete(entry) || ALLOWED[file]?.includes(line)) continue;
      found.push(entry);
    }
  assert.deepEqual(
    found,
    [],
    'the look is the kit’s (search-field.css, form-field.css, checkbox.css); a feature class places the control',
  );
  assert.deepEqual([...unused], [], 'an allowed rule is gone: drop its entry');
});
