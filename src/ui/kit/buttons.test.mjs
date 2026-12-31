// Buttons in the four side panels (Data Layers, Visual, Utilities, Authoring)
// take one of four named heights and one of two corner radii, as tokens
// (button-size.css), through UiButton's `size`. No other stylesheet gives one
// a height, a corner or a font of its own, and none is left in the browser's
// font.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

const SIZES_CSS = 'src/ui/styles/button-size.css';
// Stylesheets that are the kit's own: the sizes, the chips (chips.test.mjs),
// the touch targets (taps.test.mjs) and the action surface the sizes sit on.
const KIT_CSS = [
  SIZES_CSS,
  'src/ui/styles/chip.css',
  'src/ui/styles/action-button.css',
  'src/ui/styles/tap-area.css',
];

const HEIGHTS = {
  compact: '20px',
  small: '24px',
  regular: '32px',
  large: '40px',
};
const RADII = {
  '--button-radius-small': 'calc(6px * var(--corner-scale))',
  '--button-radius': 'calc(8px * var(--corner-scale))',
};

// The components that draw the four panels and their rows.
const PANEL_VIEWS = [
  'src/ui/views/LayerPanelsView.vue',
  'src/ui/views/SceneShotList.vue',
  'src/ui/views/panels/DisplayPanel.vue',
  'src/ui/views/panels/VisualPresets.vue',
  'src/ui/views/panels/DrawControls.vue',
  'src/ui/views/panels/GeoImport.vue',
  'src/ui/views/panels/WorkflowsSection.vue',
  'src/ui/views/panels/LayerFinder.vue',
  'src/ui/views/panels/LayerSectionIndex.vue',
  'src/ui/views/panels/DataLibraryBrowse.vue',
  'src/ui/layerPanel/LayerRows.vue',
  'src/ui/rail/RailRowList.vue',
];
const PANEL_ROOTS = [
  '#data-panel',
  '#pp-toggles',
  '#utilities-panel',
  '#scene-panel',
];

// Controls in those panels that are not a sized button, and why.
const NOT_SIZED = {
  'layer-section-index__tick':
    'a section marker: a 2px line, not a button face',
  'data-auto-chip':
    'the dashed AUTO marker on a Smart Layer row, which keeps its own look',
  'data-row-list-item': 'a line of a list in a layer row, not a button face',
};
// Some of these classes are worn in other parts of the app too (the Context
// panel's header, the cockpit's display panel, the Street Level viewer). A
// rule that names another part by id, or one of these, is not about a side
// panel.
const ELSEWHERE = ['.sl-viewer-tools'];
/** Whether a selector's ancestors put it in a side panel, by the ids there. */
const inSidePanel = (scope) =>
  [...scope.matchAll(/#([\w-]+)/g)].some(
    ([id, name]) => PANEL_ROOTS.includes(id) || panelIds().has(name),
  );
let ids;
/** The ids the panel views write in their templates. */
const panelIds = () =>
  (ids ??= new Set(
    PANEL_VIEWS.flatMap((file) =>
      [...template(read(file)).matchAll(/(?<![:\w-])id="([\w-]+)"/g)].map(
        (match) => match[1],
      ),
    ),
  ));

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
  return out.map((selector) => selector.replace(/\s+/g, ' ').trim());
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

/** The template block: everything outside script and style. */
const template = (source) =>
  source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '');
// An opening tag's attributes, quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const BUTTON_TAG = new RegExp(
  String.raw`<(UiButton|UiCloseButton|button)\b${ATTRS}>`,
  'g',
);
/** The class names a tag writes, in `class` and in a literal `:class`. */
const classesOf = (tag) =>
  [
    ...(tag.match(/(?<![:\w-])class="([^"]*)"/)?.[1].split(/\s+/) ?? []),
    ...[
      ...(tag.match(/:class="([^"]*)"/)?.[1] ?? '').matchAll(/'([\w-]+)'/g),
    ].map((match) => match[1]),
  ].filter(Boolean);
/** The buttons each panel view writes: its tag and its classes. */
const panelButtons = () =>
  PANEL_VIEWS.flatMap((file) =>
    (template(read(file)).match(BUTTON_TAG) ?? []).map((tag) => ({
      file,
      tag: tag.replace(/\s+/g, ' '),
      classes: classesOf(tag),
    })),
  );

// What makes a button's size, which only the kit sets.
const HEIGHT = ['height', 'min-height', 'block-size', 'min-block-size'];
const FONT = ['font', 'font-family', 'font-size'];
/** Whether a declaration gives a button a size of its own. */
function ownsSize([property, value]) {
  const plain = value.replace(/\s*!important$/, '');
  if (HEIGHT.includes(property))
    return !/^(auto|var\(--button-height-[a-z]+\))$/.test(plain);
  // A button joined to others in one frame has no corner there: 0.
  if (property === 'border-radius')
    return !plain
      .split(' ')
      .every((part) => /^(0|var\(--button-radius(-small)?\))$/.test(part));
  // Room above and below makes a button taller than its size; the kit's own
  // is 2px.
  if (property === 'padding' || property === 'padding-block')
    return !/^[0-2](px)?$/.test(plain.split(' ')[0]);
  return [...FONT, 'line-height'].includes(property);
}

/**
 * Each declaration in `css` that sizes one of `names` (button classes) on its
 * own, unless the selector names another part of the app; a bare `button`
 * counts inside a panel.
 */
function oneOffs(css, names) {
  const found = [];
  const named = (compound, list) =>
    list.some((name) =>
      new RegExp(`\\.${name}(?![\\w-])`).test(
        compound.replace(/:not\([^()]*\)/g, ''),
      ),
    );
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      const parts = compounds(selector);
      const subject = parts.at(-1);
      if (subject.includes('::')) continue;
      const scope = parts.slice(0, -1).join(' ');
      const inPanel = inSidePanel(scope);
      const elsewhere =
        (/#[\w-]+/.test(scope) && !inPanel) ||
        ELSEWHERE.some((part) => scope.includes(part));
      const isButton =
        named(subject, names) ||
        (/^button(?![\w-])/.test(subject) &&
          (inPanel || /layer-finder/.test(scope)));
      if (!isButton || elsewhere || named(subject, Object.keys(NOT_SIZED)))
        continue;
      for (const declaration of rule.declarations.filter(ownsSize))
        found.push(`${selector} { ${declaration.join(': ')} }`);
    }
  return found;
}

test('the scan finds a button with a size of its own', () => {
  const found = (css) => oneOffs(css, ['my-btn', 'scene-btn']);
  assert.deepEqual(found('.my-btn { height: 30px; color: red; }'), [
    '.my-btn { height: 30px }',
  ]);
  assert.deepEqual(found('#scene-panel .my-btn:hover { border-radius: 7px }'), [
    '#scene-panel .my-btn:hover { border-radius: 7px }',
  ]);
  assert.deepEqual(
    found('@media (width < 9px) { .my-btn { font: 10px Arial } }'),
    ['.my-btn { font: 10px Arial }'],
  );
  assert.deepEqual(found('#data-panel .menu button { font-size: 11px }'), [
    '#data-panel .menu button { font-size: 11px }',
  ]);
  assert.deepEqual(found('.scene-btn { min-height: 31px }'), [
    '.scene-btn { min-height: 31px }',
  ]);
  assert.deepEqual(found('#draw-group .my-btn { padding: 8px 10px }'), [
    '#draw-group .my-btn { padding: 8px 10px }',
  ]);
  // Placing or colouring a button, a named size, a joined corner, a part of
  // a button, and a shared class in another part of the app are all fine.
  for (const css of [
    '.my-btn { width: 100%; padding-inline: 8px; margin: 0; color: red; }',
    '.my-btn { min-height: var(--button-height-large); height: auto; }',
    '.my-btn { border-radius: var(--button-radius) var(--button-radius) 0 0; }',
    '.my-btn { border-radius: 0 !important; }',
    '.my-btn .ui-icon { font-size: 15px; }',
    '.my-btn::before { height: 2px; border-radius: 2px; }',
    '#render-failure .scene-btn { min-height: 44px; font-size: 11px; }',
    '.sl-viewer-tools .scene-btn { font-size: 11px; }',
    'button:where(:not(.my-btn)) { font: inherit }',
  ])
    assert.deepEqual(found(css), [], css);
});

test('four heights and two corner radii, as tokens the kit sizes wear', () => {
  const kit = rules(read(SIZES_CSS));
  const tokens = Object.fromEntries(
    kit
      .filter((rule) => rule.selectors.includes(':root'))
      .flatMap((rule) => rule.declarations),
  );
  for (const [size, height] of Object.entries(HEIGHTS))
    assert.equal(tokens[`--button-height-${size}`], height, size);
  for (const [token, radius] of Object.entries(RADII))
    assert.equal(tokens[token], radius, token);
  assert.deepEqual(
    Object.keys(tokens)
      .filter((name) => /height|radius/.test(name))
      .sort(),
    [
      ...Object.keys(HEIGHTS).map((size) => `--button-height-${size}`),
      ...Object.keys(RADII),
    ].sort(),
    'no further height or radius',
  );
  // Each size wears its own height and the radius of its half of the scale.
  const value = (selector, property) =>
    kit
      .filter((rule) => rule.selectors.includes(selector))
      .flatMap((rule) => rule.declarations)
      .filter(([name]) => name === property)
      .at(-1)?.[1];
  for (const [size, selector, radius] of [
    ['compact', '.ui-button--compact:where(:not(.ui-button--chip))', '-small'],
    ['small', '.ui-button--small', '-small'],
    ['regular', '.ui-button--regular', ''],
    ['large', '.ui-button--large', ''],
  ]) {
    assert.equal(value(selector, 'min-height'), `var(--button-height-${size})`);
    assert.equal(
      value(selector, 'border-radius'),
      `var(--button-radius${radius})`,
    );
    assert.equal(value(selector, 'font-family'), 'var(--font-mono)');
  }
  // The square glyph buttons are the small size on both sides.
  for (const selector of [
    '.ui-button--icon',
    '.panel-collapse-btn',
    '.ui-panel-edge',
  ]) {
    assert.equal(value(selector, 'width'), 'var(--button-height-small)');
    assert.equal(value(selector, 'height'), 'var(--button-height-small)');
    assert.equal(
      value(selector, 'border-radius'),
      'var(--button-radius-small)',
    );
  }
  // The kit's sizes write no height or radius but the tokens.
  for (const rule of kit)
    for (const [property, written] of rule.declarations)
      if ([...HEIGHT, 'width', 'border-radius'].includes(property))
        assert.match(
          written,
          /^var\(--button-/,
          `${rule.selectors}: ${property}`,
        );
  // The sizes load after the action surface they resize.
  const entry = read('style.css');
  assert.ok(
    entry.indexOf('action-button.css') < entry.indexOf('button-size.css') &&
      entry.indexOf('button-size.css') < entry.indexOf('controls.css'),
  );
});

test('every button in the four side panels names a size', () => {
  const unsized = [];
  for (const { file, tag, classes } of panelButtons()) {
    assert.doesNotMatch(tag, /^<button\b/, `${file}: a hand-written button`);
    const size = tag.match(/\bsize="([a-z]+)"/)?.[1];
    // AUTO uses the compact chip pair on the layer row pin toggle.
    if (
      file === 'src/ui/layerPanel/LayerRows.vue' &&
      classes.includes('data-auto-chip')
    ) {
      assert.match(tag, /@click="onPin\(item\.id\)"/);
      assert.match(tag, /\bvariant="chip"/);
      assert.equal(size, 'compact');
    }
    // A chip, an icon button and the close button (an icon button) each
    // have one size.
    if (/\bvariant="(chip|icon)"/.test(tag) || /^<UiCloseButton\b/.test(tag))
      continue;
    if (classes.some((name) => name in NOT_SIZED)) {
      assert.equal(size, undefined, `${file}: ${tag}`);
      continue;
    }
    if (!(size in HEIGHTS)) unsized.push(`${file}: ${tag.slice(0, 120)}`);
  }
  assert.deepEqual(unsized, [], 'give it size="compact|small|regular|large"');
  // Each exception is still there to be one.
  const seen = new Set(panelButtons().flatMap((button) => button.classes));
  for (const name of Object.keys(NOT_SIZED)) assert.ok(seen.has(name), name);
});

test('no stylesheet gives a side panel button a height, corner or font of its own', () => {
  const names = [
    ...new Set([
      // A chip's classes are chips.test.mjs's to check.
      ...panelButtons()
        .filter(({ tag }) => !/\bvariant="chip"/.test(tag))
        .flatMap((button) => button.classes),
      'panel-collapse-btn',
      'pp-collapse-btn',
      'ui-panel-edge',
      'ui-button--icon',
      ...Object.keys(HEIGHTS).map((size) => `ui-button--${size}`),
    ]),
  ].filter((name) => !name.startsWith('ui-chip') && name !== 'active');
  const found = [];
  const sources = [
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
  for (const [file, css] of sources)
    for (const line of oneOffs(css, names)) found.push(`${file}: ${line}`);
  assert.deepEqual(found, [], 'use UiButton size, or a --button-* token');
});

test('every control inherits the app font, never the browser’s', () => {
  // Zero specificity: any rule that names a font still wins.
  const rule = rules(read(SIZES_CSS)).find((entry) =>
    entry.selectors.includes(':where(button, input, select, textarea)'),
  );
  assert.ok(rule, 'the rule is there');
  assert.deepEqual(rule.declarations, [['font-family', 'inherit']]);
});
