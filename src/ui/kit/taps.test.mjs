// The kit targets at least 32px each way on touch screens. These checks
// cover declarations. A browser must also check clipping and ownership
// along shared edges. The kit gives the area (tap-area.css) with an
// invisible `::after` around a button, and the area's height for a segment,
// a dropdown, a search box and a slider. No stylesheet sizes a control under
// the area for a coarse pointer, and a button's `::after` is the kit's: a
// feature that draws with it, or keeps a button's position static, is named
// in the kit rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');
const KIT_CSS = 'src/ui/styles/tap-area.css';
const TAP_AREA = 32;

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
const views = () => sourceFiles(['.vue']);
/** Each stylesheet and each SFC's style blocks, as `[file, css]`. */
const stylesheets = () => [
  ...sourceFiles(['.css']).map((file) => [file, read(file)]),
  ...views().map((file) => [
    file,
    [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1])
      .join('\n'),
  ]),
];

/** The template block: everything outside script, style and comments. */
const template = (source) =>
  source
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
// An opening tag's attributes; quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;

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

/**
 * Each style rule of `css` with the at-rules around it: `{ selectors,
 * declarations, at }`. A rule nested in another (`&[data-x] { }`) is a rule
 * of its own.
 */
function rules(css) {
  const out = [];
  const walk = (text, at) => {
    let own = '';
    let depth = 0;
    let start = 0;
    let open = 0;
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === '{') {
        if (depth === 0) open = index;
        depth += 1;
      } else if (text[index] === '}') {
        depth -= 1;
        if (depth !== 0) continue;
        const head = text.slice(start, open);
        const cut = head.lastIndexOf(';') + 1;
        own += head.slice(0, cut);
        const prelude = head.slice(cut).trim();
        const body = text.slice(open + 1, index);
        if (prelude.startsWith('@')) own += walk(body, [...at, prelude]);
        else {
          const declarations = walk(body, at)
            .split(';')
            .map((line) => line.split(':'))
            .filter((parts) => parts.length > 1)
            .map(([property, ...value]) => [
              property.trim().toLowerCase(),
              value.join(':').replace(/\s+/g, ' ').trim(),
            ]);
          out.push({ selectors: selectorList(prelude), declarations, at });
        }
        start = index + 1;
      }
    }
    return own + text.slice(start);
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), []);
  return out;
}

/** A selector's last compound: what the rule styles. */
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
/** `text` without each `:not(...)`: what a rule leaves alone. */
const withoutNot = (text) =>
  text.replace(/:not\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');

// The kit's controls, by class, and the elements that are controls.
const KIT_CONTROL =
  /\.(?:ui-(?:button|toggle|select|segmented__item|rail__item|panel-edge|close-button|collapse-button|search-field)|gev-quantitative-slider)(?![\w])/;
const CONTROL_ELEMENT =
  /(?:^|[\s>+~(,])(?:button|a|input|select|summary|textarea)(?![\w-])/;
const CONTROL_TAGS =
  'UiButton|UiCloseButton|UiToggle|UiCollapseButton|PanelCollapseButton|UiSelect|UiSlider|UiSearchField|button|a|select|input';
const BUTTON_TAGS =
  'UiButton|UiCloseButton|UiToggle|UiCollapseButton|PanelCollapseButton';

/** The classes and ids the templates write on tags named in `tags`. */
function namesOn(tags, sources) {
  const names = new Set();
  const tag = new RegExp(`<(?:${tags})(?![\\w-])(${ATTRS})>`, 'g');
  for (const source of sources)
    for (const [, attrs] of template(source).matchAll(tag)) {
      const written = attrs.match(/(?<![:\w-])class="([^"]*)"/)?.[1] ?? '';
      for (const name of written.split(/\s+/).filter(Boolean))
        names.add(`.${name}`);
      for (const [, bound] of (
        attrs.match(/:class="([^"]*)"/)?.[1] ?? ''
      ).matchAll(/'([\w -]+)'/g))
        for (const name of bound.split(/\s+/).filter(Boolean))
          names.add(`.${name}`);
      const id = attrs.match(/(?<![:\w-])id="([\w-]+)"/)?.[1];
      if (id) names.add(`#${id}`);
    }
  // A state a control passes through is not its name.
  for (const state of ['.active', '.is-on', '.is-current', '.visible', '.open'])
    names.delete(state);
  return [...names];
}
const has = (text, names) =>
  names.some((name) =>
    new RegExp(`${name.replace(/[.#]/g, '\\$&')}(?![\\w-])`).test(text),
  );

const SIZE = /^(?:(?:min|max)-)?(?:width|height|inline-size|block-size)$/;
const SMALL_TOKEN = /var\(--button-height-(?:compact|small)\)/;
/** Whether a size's value is under the tap area: a length, or a small token. */
function small(value) {
  const plain = value.replace(/\s*!important$/, '');
  if (SMALL_TOKEN.test(plain)) return true;
  const px = plain.match(/^(\d+(?:\.\d+)?)px$/);
  return Boolean(px) && Number(px[1]) < TAP_AREA;
}

/**
 * Each declaration in `css` that, for a coarse pointer, sizes a control (or
 * its `::before`/`::after`, a hit area) under the tap area. `names` are the
 * classes and ids the views write on controls.
 */
function undersized(css, names) {
  const found = [];
  for (const rule of rules(css)) {
    // An area is only used for a coarse pointer, wherever it is set.
    const area = rule.declarations.some(([name]) => name === '--tap-area-tall');
    if (!area && !rule.at.some((at) => /pointer:\s*coarse/.test(at))) continue;
    for (const selector of rule.selectors) {
      const end = subject(selector);
      // A slider's thumb and a placeholder are not what a finger lands on.
      if (/::(?!before|after)/.test(end)) continue;
      const plain = withoutNot(end);
      if (
        !KIT_CONTROL.test(plain) &&
        !CONTROL_ELEMENT.test(` ${plain}`) &&
        !has(plain, names)
      )
        continue;
      for (const [property, value] of rule.declarations)
        if (
          property === '--tap-area-tall'
            ? small(value) || value === '100%'
            : SIZE.test(property) && small(value)
        )
          found.push(`${selector} { ${property}: ${value} }`);
    }
  }
  return found;
}

/**
 * What a stylesheet does to a button that the kit's `::after` cannot live
 * with: it draws with the button's `::after` itself, or sets the button's
 * position static (the area is placed against the button). `names` are the
 * classes and ids the views write on buttons. Each is the name found.
 */
function claimed(css, names) {
  const found = new Set();
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      const end = subject(selector);
      const owner = names.find((name) => has(withoutNot(end), [name]));
      if (!owner) continue;
      const sets = (property, value) =>
        rule.declarations.some(
          ([name, written]) => name === property && value.test(written),
        );
      if (/::after/.test(end) && sets('content', /./)) found.add(owner);
      if (!/::/.test(end) && sets('position', /^static\b/)) found.add(owner);
    }
  return [...found];
}

/** The kit sheet's rules for a coarse pointer. */
const kitRules = () =>
  rules(read(KIT_CSS)).filter((rule) =>
    rule.at.some((at) => /^@media \(pointer: coarse\)$/.test(at)),
  );
const declared = (rule) => Object.fromEntries(rule?.declarations ?? []);
/** The buttons the kit rule leaves out, by name. */
function leftOut() {
  const area = kitRules().find((rule) =>
    rule.selectors.some((selector) => selector.endsWith('::after')),
  );
  const list = area.selectors[0].match(/:where\(:not\(([^)]*)\)\)/)[1];
  return list.split(',').map((name) => name.trim());
}

test('the scans find an undersized control and a button that claims its ::after', () => {
  const scan = (css) => undersized(css, ['.tool-btn', '#tool-go']);
  assert.deepEqual(
    scan(
      `.tool-btn { height: 20px }
       @media (pointer: coarse) {
         .tool-btn { height: 28px; min-width: 24px; width: 100% }
         #tool-go::after { height: 30px }
         .panel a { min-height: var(--button-height-small) }
         .tool-btn { --tap-area-tall: 10px }
         .ui-select { height: 24px !important }
         body.phone { &[data-sheet] .ui-toggle { max-height: 20px } }
       }
       @media (max-width: 600px) and (pointer: coarse) { .x > button { block-size: 31.5px } }`,
    ),
    [
      '.tool-btn { height: 28px }',
      '.tool-btn { min-width: 24px }',
      '#tool-go::after { height: 30px }',
      '.panel a { min-height: var(--button-height-small) }',
      '.tool-btn { --tap-area-tall: 10px }',
      '.ui-select { height: 24px !important }',
      '&[data-sheet] .ui-toggle { max-height: 20px }',
      '.x > button { block-size: 31.5px }',
    ],
  );
  // The area or more, a size that is not a length, what is not a control, a
  // slider's thumb, and a control a rule only passes through.
  assert.deepEqual(
    scan(
      `@media (pointer: coarse) {
         .tool-btn { min-height: 44px; height: var(--tap-area); width: 32px }
         .tool-row { height: 20px }
         .tool-btn .icon { width: 16px }
         .ui-select::-webkit-slider-thumb, input::placeholder { height: 18px }
         .tool-btn:not(.ui-button--icon) + span { height: 12px }
       }`,
    ),
    [],
  );

  assert.deepEqual(
    claimed(
      `.tool-btn::after { content: ''; position: absolute }
       #dock #tool-go { position: static }
       .tool-btn::before { content: '' }
       .tool-btn::after { opacity: 0.5 }
       .other::after { content: '' }
       .tool-row .tool-btn { position: relative }`,
      ['.tool-btn', '#tool-go'],
    ),
    ['.tool-btn', '#tool-go'],
  );
});

test('on a touch screen the kit reserves at least 32px', () => {
  const css = read(KIT_CSS);
  // The area's two sizes are set once, here, and never under their floor:
  // no rule here or in another stylesheet sets them again.
  const sizes = (source) =>
    [...source.matchAll(/(--tap-area(?:-roomy)?):\s*([^;]+);/g)].map(
      (match) => `${match[1]}: ${match[2].trim()}`,
    );
  const [floor, roomy, ...again] = sizes(css);
  assert.deepEqual(again, []);
  assert.ok(
    Number(floor.match(/^--tap-area: (\d+)px$/)?.[1]) >= TAP_AREA,
    floor,
  );
  assert.ok(
    Number(roomy.match(/^--tap-area-roomy: (\d+)px$/)?.[1]) >= 44,
    roomy,
  );
  for (const [file, sheet] of stylesheets())
    if (file !== KIT_CSS) assert.deepEqual(sizes(sheet), [], file);
  assert.match(
    read('style.css'),
    /@import '\.\/src\/ui\/styles\/tap-area\.css';\s*$/,
  );

  // A button's area is its ::after: centred on it, never smaller than the
  // button, and at least the tap area each way.
  const kit = kitRules();
  const area = kit.find((rule) =>
    rule.selectors.some((selector) => selector.endsWith('::after')),
  );
  for (const name of [
    '.ui-button',
    '.ui-panel-edge',
    '.ui-rail__item',
    'a.ui-chip',
  ])
    assert.ok(area.selectors[0].includes(name), name);
  assert.deepEqual(declared(area), {
    position: 'absolute',
    inset: '50% auto auto 50%',
    width: 'max(100%, var(--tap-area-wide, var(--tap-area)))',
    height: 'max(100%, var(--tap-area-tall, var(--tap-area)))',
    transform: 'translate(-50%, -50%)',
    content: "''",
  });
  // The area is placed against the button.
  const placed = kit.find((rule) => declared(rule).position === 'relative');
  assert.equal(placed.selectors[0], area.selectors[0].replace(/::after$/, ''));
  // Every button is a UiButton, the panel edge switch or a rail item (a
  // chip that is a link is the one other control that takes the area).
  assert.match(
    template(read('src/ui/kit/UiButton.vue')),
    /class="ui-button ui-focus"|:class="\[\s*'ui-button'|class="ui-button/,
  );
  for (const file of ['UiToggle', 'UiCloseButton', 'UiCollapseButton'])
    assert.match(template(read(`src/ui/kit/${file}.vue`)), /<UiButton\b/, file);
  assert.match(
    template(read('src/ui/kit/UiPanelEdge.vue')),
    /class="ui-panel-edge /,
  );
  assert.match(
    template(read('src/ui/kit/UiRail.vue')),
    /class="ui-rail__item"/,
  );

  // What takes no ::after is the area's height itself.
  const rule = (selector) =>
    declared(kit.find((one) => one.selectors.includes(selector)));
  assert.equal(
    rule('.ui-segmented .ui-segmented__item')['min-height'],
    'var(--tap-area)',
  );
  assert.equal(
    rule('.ui-dialog-close')['--tap-area-wide'],
    'var(--tap-area-roomy)',
  );
  assert.equal(rule('.ui-select')['min-height'], 'var(--tap-area)');
  for (const cell of [
    '.layer-finder__menu button',
    '.view-context__tile-pages > button',
    '.recent-imagery-readout .ri-card-chips > [data-slot]',
    '.news-legend summary',
    '.data-library-meta a',
  ])
    assert.equal(rule(cell)['min-height'], 'var(--tap-area)', cell);
  assert.equal(
    rule('.view-context__tile-pages > button')['min-width'],
    'var(--tap-area)',
  );
  const imagery = rule(
    '#ri-controls :is(.ri-swap, .ri-exports [data-action-id])',
  );
  assert.equal(imagery['min-width'], 'var(--tap-area)');
  assert.equal(imagery['min-height'], 'var(--tap-area)');
  assert.equal(rule(".data-toggle-chip-run[role='group']")['row-gap'], '12px');
  assert.equal(
    rule('.recent-imagery-readout .ri-slot [data-unpin]')['--tap-area-tall'],
    'var(--tap-area)',
  );
  assert.equal(
    rule('.ui-search-field')['min-height'],
    'calc(var(--tap-area) + 2px)',
  );
  assert.equal(rule('.gev-quantitative-slider').height, 'var(--tap-area)');
  assert.match(
    template(read('src/ui/kit/UiSegmented.vue')),
    /class="ui-segmented__item /,
  );
  // The sheet gives areas and no look (kitStyles.test.mjs leaves it out).
  assert.doesNotMatch(
    css.replace(/\/\*[\s\S]*?\*\//g, ''),
    /(?:^|[\s;{])(?:background|border|color|box-shadow|outline|opacity|font)[\w-]*\s*:/,
  );
  // Nothing in the kit sheet is under the area for a coarse pointer.
  assert.deepEqual(undersized(css, []), []);
});

// The few drawn under it, each with an area of its own or no room for one.
const ALLOWED = [
  // Two pinned pictures' buttons, one right under the other.
  'src/ui/styles/recent-imagery.css: .recent-imagery-readout .ri-unpin { --tap-area-tall: 28px }',
  // Drawn 24px high; the kit's ::after is its area.
  'src/ui/styles/toggle.css: body:not(.mobile-shell) .ui-toggle { min-height: 24px }',
  // A column of ticks at the panel's edge, one right under the next.
  'src/ui/styles/touch-targets.css: body:not(.mobile-shell) .layer-section-index__tick { --tap-area-tall: 100% }',
  'src/ui/styles/touch-targets.css: body:not(.mobile-shell) .layer-section-index__tick { width: 24px }',
  'src/ui/styles/touch-targets.css: body:not(.mobile-shell) .layer-section-index__tick { height: 24px }',
];

test('no stylesheet sizes a control under the tap area for a coarse pointer', () => {
  const names = namesOn(
    CONTROL_TAGS,
    views().map((file) => read(file)),
  );
  // The scan knows the sites.
  for (const name of ['.data-toggle-btn', '#map-view-switch', '.live-step'])
    assert.ok(names.includes(name), name);
  const found = [];
  let coarse = 0;
  for (const [file, css] of stylesheets()) {
    if (/pointer:\s*coarse/.test(css)) coarse += 1;
    for (const line of undersized(css, names)) {
      const entry = `${file}: ${line}`;
      found.push(entry);
    }
  }
  assert.ok(coarse >= 8, 'the scan finds the coarse-pointer rules');
  assert.deepEqual(
    found,
    ALLOWED,
    'on a touch screen a control answers over 32px (tap-area.css)',
  );
});

test('a button’s ::after is the kit’s tap area: a feature that claims it is named', () => {
  const names = namesOn(
    BUTTON_TAGS,
    views().map((file) => read(file)),
  );
  const found = new Set();
  for (const [file, css] of stylesheets())
    if (file !== KIT_CSS)
      for (const name of claimed(css, names)) found.add(name);
  // The logo's radio waves and the attribution trigger's own area are an
  // ::after; the dock's voice and chat buttons keep a static position.
  assert.deepEqual(
    [...found].sort(),
    leftOut().sort(),
    'leave the button out of the kit rule by name (tap-area.css), or draw with ::before',
  );
});
