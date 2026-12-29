// Chips share one look (chip.css). A read-only chip is a UiChip; a chip that
// presses is a UiButton with variant="chip", or Core's layer-row chip
// (.data-toggle-chip), which shares its rules. No other stylesheet gives a
// chip its own height, corners, font or case.
import postcss from 'postcss';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const KIT_CSS = 'src/ui/styles/chip.css';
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

/** Each style rule of `css`, inside at-rules and nested rules too. */
function rules(css) {
  const out = [];
  postcss.parse(css).walkRules((rule) => {
    const declarations = rule.nodes
      .filter((node) => node.type === 'decl')
      .map((node) => [
        node.prop.toLowerCase(),
        node.value + (node.important ? ' !important' : ''),
      ]);
    const parent = rule.parent;
    out.push({
      selectors: rule.selectors.map((s) => s.replace(/\s+/g, ' ').trim()),
      declarations,
      coarse:
        parent.type === 'atrule' &&
        parent.name === 'media' &&
        parent.params === '(pointer: coarse)',
    });
  });
  return out;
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

// A class or id named as a chip: `.ui-chip`, `.news-chip--official`,
// `.ui-button--chip`, `#key-setup-chip`. Not a row of chips (`.fh-chips`) or
// a part of one (`.data-toggle-chip-swatch`).
const CHIP_NAME = /[.#][\w-]*chip(?:--[\w-]+)?(?![\w-])/gi;
/**
 * The chip names in the compound a selector styles: none for a chip's parts
 * (`::before`), nor for what a selector leaves out (`:not(.ui-chip)`).
 */
function chipNames(selector) {
  const compound = subject(selector).replace(/:not\([^()]*\)/g, '');
  return compound.includes('::') ? [] : (compound.match(CHIP_NAME) ?? []);
}

// What makes a chip's look, which only chip.css sets. A feature rule may
// still pin a chip to one of the three heights, or let one that wraps grow.
const LOOK = ['font', 'font-family', 'font-size', 'text-transform'];
const CORNERS = ['border-radius'];
const HEIGHT = ['height', 'min-height', 'block-size', 'min-block-size'];
const HEIGHTS = ['16px', '20px', '24px', 'auto'];
function ownsLook([property, value]) {
  if (HEIGHT.includes(property)) return !HEIGHTS.includes(value);
  return LOOK.includes(property) || CORNERS.includes(property);
}

// Only clipped Imagery controls need a physical 32px box in tap-area.css.
const IMAGERY_CHIPS = new Set([
  '.recent-imagery-readout .ri-card-chips .ri-chip',
  '.view-context__imagery #ri-controls :is(.ri-swap, .ri-exports .data-toggle-chip)',
]);

/** Each declaration, outside chip.css, that gives a chip a look of its own. */
function oneOffs(css, file) {
  const found = [];
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      const names = chipNames(selector);
      if (!names.length) continue;
      for (const declaration of rule.declarations.filter(ownsLook)) {
        const [property, value] = declaration;
        if (
          file === 'src/ui/styles/tap-area.css' &&
          rule.coarse &&
          IMAGERY_CHIPS.has(selector) &&
          property === 'min-height' &&
          value === 'var(--tap-area)'
        )
          continue;
        found.push({ selector, names, declaration: declaration.join(': ') });
      }
    }
  return found;
}

// Surfaces named "chip" that HAL-1378 left as they were: status readouts and
// buttons that are not the small squared label this file is about. A chip
// that joins the family leaves this list, which the last test keeps honest.
const NOT_IN_THE_FAMILY = [
  '#key-setup-chip', // the dock's keys button
  '#traffic-sync-chip', // loading readouts on the map
  '#cctv-sync-chip',
  '.paused-chip', // the paused badge over a camera still
  '.omnibar-strip__chip', // the Omnibar's place shortcuts
  '.tchip', // Stories' timestamp links
];
// The one height a chip takes beyond the three sizes: a 36px target on a touch
// screen, for the filter strip of Radio and Cameras.
const TOUCH_TARGET = /\.city-filter__chip\)? \{ min-block-size: 36px \}$/;

const styleSources = () => [
  ...sourceFiles(['.css'])
    .filter((file) => file !== KIT_CSS)
    .map((file) => [file, read(file)]),
  ...sourceFiles(['.vue']).map((file) => [
    file,
    [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1])
      .join('\n'),
  ]),
];

test('the scan finds a chip with a look of its own', () => {
  const found = (css) => oneOffs(css).map((entry) => entry.declaration);
  assert.deepEqual(found('.promo-chip { font: 10px Arial; color: red; }'), [
    'font: 10px Arial',
  ]);
  assert.deepEqual(
    found('@media (width < 9px) { #x .a-chip:hover { height: 28px; } }'),
    ['height: 28px'],
  );
  assert.deepEqual(
    found('.x { color: red; & .ui-button--chip { border-radius: 4px; } }'),
    ['border-radius: 4px'],
  );
  assert.deepEqual(found('.b:where(.ui-chip--selected) { font-size: 1em }'), [
    'font-size: 1em',
  ]);
  assert.deepEqual(found('button:where(:not(.a-chip)) { font: inherit }'), []);
  // Placing or keying a chip, and styling its row or its parts, is fine.
  for (const css of [
    '.a-chip { flex: none; padding: 0 4px; color: red; height: 20px; }',
    '.a-chip { min-height: 24px; height: auto; }',
    '.a-chips { height: 40px; border-radius: 8px; }',
    '.a-chip-swatch { height: 6px; border-radius: 50%; }',
    '.a-chip::before { height: 7px; border-radius: 50%; }',
    '.a-chip .ui-icon { font-size: 15px; }',
  ])
    assert.deepEqual(found(css), [], css);
});

test('only the coarse Imagery targets may use the kit tap height', () => {
  const file = 'src/ui/styles/tap-area.css';
  for (const target of IMAGERY_CHIPS) {
    const block = `${target} { min-height: var(--tap-area); }`;
    const coarse = `@media (pointer: coarse) { ${block} }`;
    assert.deepEqual(oneOffs(coarse, file), []);
    for (const css of [
      block,
      coarse.replace('coarse', 'fine'),
      coarse.replace('min-height', 'height'),
      coarse.replace('var(--tap-area)', '32px'),
      coarse.replace(target, '.other-chip'),
    ]) {
      assert.equal(oneOffs(css, file).length, 1, css);
    }
    assert.equal(oneOffs(coarse, 'src/ui/styles/layers.css').length, 1);
  }
});

test('the two kinds of chip share one shape and type, in three sizes', () => {
  const kit = rules(read(KIT_CSS));
  const value = (rule, property) =>
    rule.declarations.find(([name]) => name === property)?.[1];
  const base = kit.filter((rule) => rule.selectors.includes('.ui-chip'));
  assert.equal(base.length, 1);
  assert.deepEqual(base[0].selectors, [
    '.ui-chip',
    '.news-chip',
    '.ui-button--chip',
    '.data-toggle-chip',
  ]);
  assert.equal(value(base[0], 'min-height'), '16px');
  assert.equal(value(base[0], 'border-radius'), '3px');
  assert.equal(value(base[0], 'font'), '400 8px/1.2 var(--font-mono)');
  assert.equal(value(base[0], 'text-transform'), 'uppercase');
  // The other two sizes, and the only other rules that set a height or a font.
  const sized = kit.filter((rule) =>
    rule.declarations.some(([name]) =>
      [...HEIGHT, ...LOOK, ...CORNERS].includes(name),
    ),
  );
  assert.deepEqual(
    sized.map((rule) => rule.selectors),
    [
      base[0].selectors,
      ['.ui-button--chip', '.data-toggle-chip'],
      ['.data-toggle-controls .data-toggle-chip:where(:not(.chip-icon))'],
      ['.ui-button--chip:where(:not(.ui-button--compact))'],
    ],
  );
  assert.deepEqual(
    sized
      .slice(1)
      .map((rule) => [value(rule, 'min-height'), value(rule, 'font-size')]),
    [
      ['20px', '9px'],
      ['16px', '8px'],
      ['24px', '10px'],
    ],
  );
});

test('a chip has one selected look: the kit’s cyan outline with a tint', () => {
  const kit = rules(read(KIT_CSS));
  const selected = kit.filter((rule) =>
    rule.selectors.includes('.ui-button--chip.ui-button--pressed'),
  );
  assert.equal(selected.length, 1);
  assert.deepEqual(selected[0].selectors, [
    '.ui-chip--selected',
    '.ui-button--chip.ui-button--pressed',
    ".ui-button--chip[aria-selected='true']",
    '.data-toggle-chip.active',
  ]);
  // The selected look's tokens (selected.css; looks.test.mjs).
  assert.deepEqual(selected[0].declarations, [
    ['border-color', 'var(--selected-border)'],
    ['background', 'var(--selected-fill)'],
    ['color', 'var(--selected-text)'],
  ]);
  // A filled accent is a dialog's main action, never a chip.
  for (const [file, css] of [[KIT_CSS, read(KIT_CSS)], ...styleSources()])
    for (const rule of rules(css))
      for (const selector of rule.selectors.filter(
        (entry) => chipNames(entry).length,
      ))
        assert.ok(
          !rule.declarations.some(
            ([name, filled]) =>
              name.startsWith('background') &&
              /^(var\(--accent\)|#00d4ff)$/i.test(filled),
          ),
          `${file}: ${selector} is filled with the accent`,
        );
});

/** The template block: everything outside script and style. */
const template = (source) =>
  source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '');
// An opening tag's attributes, quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const OPENING_TAG = new RegExp(String.raw`<[A-Za-z][\w-]*\b${ATTRS}>`, 'g');

// Each group of chips: where it is drawn, what marks its tags, how many there
// are, and the kit piece each must be.
const PRESSABLE = /^<UiButton\b(?![\s\S]*\bsize=)[\s\S]*\bvariant="chip"/;
const COMPACT =
  /^<UiButton\b(?=[\s\S]*\bsize="compact")[\s\S]*\bvariant="chip"/;
const READ_ONLY = /^<UiChip\b/;
const GROUPS = [
  // The six of HAL-1378.
  [
    'map sources',
    'src/ui/views/panels/VisualPresets.vue',
    'visual-presets__chip"',
    1,
    PRESSABLE,
  ],
  [
    'scene tags',
    'src/ui/views/LayerPanelsView.vue',
    'scene-tag-chip"',
    1,
    COMPACT,
  ],
  [
    'radio and camera filters',
    'src/ui/views/panels/CityFilterChips.vue',
    'city-filter__chip',
    2,
    PRESSABLE,
  ],
  [
    'radio categories',
    'src/ui/views/panels/RadioStations.vue',
    'city-filter__chip',
    1,
    PRESSABLE,
  ],
  [
    'Stories categories',
    'src/ui/views/stories/ExploreScreen.vue',
    'toggleChip(',
    2,
    PRESSABLE,
  ],
  ['Context tabs', 'src/ui/views/ContextView.vue', 'role="tab"', 7, PRESSABLE],
  // Data Layers: a row's chips are Core's layer-row chip, which shares the
  // compact pressable chip's rules; a chosen filter is that chip, selected.
  [
    'layer filters',
    'src/ui/views/panels/LayerFinder.vue',
    'layer-finder__chip',
    3,
    COMPACT,
  ],
  [
    'run cluster toggle',
    'src/ui/views/panels/RunDetail.vue',
    'run-detail__cluster-toggle',
    1,
    COMPACT,
  ],
  [
    'run pass group pill',
    'src/ui/views/panels/RunPassList.vue',
    'run-passes__group-pill',
    1,
    COMPACT,
  ],
  // Read-only.
  [
    'voice result count',
    'src/ui/views/panels/VoiceResultRows.vue',
    'data-result-count',
    1,
    READ_ONLY,
  ],
  [
    'voice feed status',
    'src/ui/views/panels/VoiceCard.vue',
    'class="gev-voice-card-chip"',
    1,
    READ_ONLY,
  ],
  [
    'hazard severity',
    'src/ui/views/panels/HazardSummary.vue',
    'quake-summary__class',
    1,
    READ_ONLY,
  ],
  [
    'live run',
    'src/ui/views/panels/RunDetail.vue',
    'run-detail__live',
    1,
    READ_ONLY,
  ],
  [
    'live run',
    'src/ui/views/panels/RunsPanel.vue',
    'workflow-runs__live',
    1,
    READ_ONLY,
  ],
  [
    'live run',
    'src/ui/views/panels/AreaPage.vue',
    'workflow-runs__live',
    1,
    READ_ONLY,
  ],
  [
    'story kind',
    'src/ui/views/stories/ExploreScreen.vue',
    'story-kind',
    1,
    READ_ONLY,
  ],
  [
    'story kind',
    'src/ui/views/stories/StoryScreen.vue',
    'story-kind',
    1,
    READ_ONLY,
  ],
  [
    'suggested layers',
    'src/ui/views/panels/SuggestedLayers.vue',
    'view-context__suggest-item"',
    1,
    READ_ONLY,
  ],
];

test('each group of chips is drawn with the kit', () => {
  for (const [name, file, mark, count, kit] of GROUPS) {
    const tags = (template(read(file)).match(OPENING_TAG) ?? []).filter((tag) =>
      tag.includes(mark),
    );
    assert.equal(tags.length, count, `${name}: ${file} has ${count} tags`);
    for (const tag of tags)
      assert.match(tag, kit, `${name}: ${tag.replace(/\s+/g, ' ')}`);
  }
});

test('no stylesheet gives a chip a look of its own', () => {
  const legacy = new Set();
  const found = [];
  for (const [file, css] of styleSources())
    for (const { selector, names, declaration } of oneOffs(css, file)) {
      const known = names.filter((name) => NOT_IN_THE_FAMILY.includes(name));
      for (const name of known) legacy.add(name);
      if (known.length) continue;
      const line = `${file}: ${selector} { ${declaration} }`;
      if (!TOUCH_TARGET.test(line)) found.push(line);
    }
  assert.deepEqual(found, [], 'wear UiChip or UiButton variant="chip"');
  assert.deepEqual([...legacy].sort(), [...NOT_IN_THE_FAMILY].sort());
});
