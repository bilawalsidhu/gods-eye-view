// One icon system: Material Symbols, drawn by the kit's UiIcon. A layer's
// `icon`, a Data Library entry's `icon` and every glyph a view names is a
// Material Symbols name the page loads (index.html's `icon_names` subset),
// and no view or UI module puts an emoji or a pictographic symbol where an
// icon goes: the operating system draws those, each its own way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAWN_ICONS } from './drawnIcons.js';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

/** Every file under src with one of `extensions`, as repo-relative paths. */
function sourceFiles(extensions, directory = SRC_ROOT) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'locales' && entry.name !== 'testSupport')
        files.push(...sourceFiles(extensions, absolute));
    } else if (
      extensions.some((extension) => entry.name.endsWith(extension)) &&
      !entry.name.includes('.test.')
    )
      files.push(path.relative(REPO_ROOT, absolute).split(path.sep).join('/'));
  }
  return files.sort();
}

/** The `icon_names` list index.html asks the icon font for, in its order. */
function subset() {
  const match = /Material\+Symbols\+Outlined[^"]*[?&]icon_names=([^"&]+)/.exec(
    read('index.html'),
  );
  assert.ok(match, 'index.html requests Material Symbols with icon_names');
  return match[1].split(',');
}

const NAME = /^[a-z][a-z0-9_]*$/;
// An opening tag's attributes, quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const ICON_TAG = new RegExp(String.raw`<(?:UiIcon|EntityMark)\b${ATTRS}>`, 'g');

/** The glyph names a source names for UiIcon, as `[name, where]`. */
function namedIcons(file, source) {
  const found = [];
  for (const [tag] of source.matchAll(ICON_TAG)) {
    const fixed = /(?<![:\w-])(?:name|icon)="([^"]*)"/.exec(tag)?.[1];
    if (fixed !== undefined)
      found.push([fixed, `${file}: ${tag.slice(0, 60)}`]);
    // A bound name: the string literals its expression can return.
    const bound = /(?<![\w-]):(?:name|icon)="([^"]*)"/.exec(tag)?.[1] ?? '';
    for (const [, literal] of bound.matchAll(/\?\s*'([^']*)'|:\s*'([^']*)'/g))
      if (literal !== undefined) found.push([literal, `${file}: ${bound}`]);
    for (const [, , literal] of bound.matchAll(/\?\s*'([^']*)'|:\s*'([^']*)'/g))
      if (literal !== undefined) found.push([literal, `${file}: ${bound}`]);
  }
  // An `icon` a module hands to a view: `icon: 'layers'`, `icon = 'x'` (a
  // default), and both arms of `icon: on ? 'pause' : 'play_arrow'`. A
  // template attribute (`icon="…"`, no space before the quote) is not one.
  const property =
    /\b(?:icon|toggleIcon)(?::\s*|\s=\s|\s\?\?\s)(?:[\w.$?!()\s]+\?\s*)?'([^'\n]*)'(?:\s*:\s*'([^'\n]*)')?/g;
  for (const match of source.matchAll(property))
    for (const literal of [match[1], match[2]])
      if (literal !== undefined)
        found.push([literal, `${file}: ${match[0].replace(/\s+/g, ' ')}`]);
  return found;
}

// `icon` fields that are not a UiIcon glyph, by file.
const NOT_A_GLYPH = {
  // A news category's mark is an SVG path the map sprite is drawn from.
  'src/layers/news/model.js': /^M[\d .A-Za-z-]+$/,
};

// Pictographs: emoji, and the symbol blocks that were used as icons. Not
// arrows in running text, maths, typographic marks or letters.
const PICTOGRAPH_RANGES = [
  [0x1f1e6, 0x1f1ff], // regional indicators (flags)
  [0x2300, 0x23ff], // technical symbols (a position mark, a key cap)
  [0x25a0, 0x25ff], // geometric shapes (squares, circles, triangles)
  [0x2600, 0x27bf], // miscellaneous symbols and dingbats
  [0x2b00, 0x2bff], // stars and large shapes
];
const TEXT_RANGES = [
  [0x2190, 0x21ff], // arrows, as text has them
];
// Copyright, registered, trade mark, and the doubled marks and the
// information sign Unicode also lists as pictographic.
const TEXT_MARKS = [0xa9, 0xae, 0x2122, 0x203c, 0x2049, 0x2139];
const within = (ranges, code) =>
  ranges.some(([from, to]) => code >= from && code <= to);
/** Whether one character is drawn as a picture rather than read as text. */
function isPictograph(char) {
  const code = char.codePointAt(0);
  if (TEXT_MARKS.includes(code) || within(TEXT_RANGES, code)) return false;
  return (
    /\p{Extended_Pictographic}/u.test(char) || within(PICTOGRAPH_RANGES, code)
  );
}
/** The pictographs in `text`, each once. */
function pictographs(text) {
  const decoded = text.replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, code) =>
    String.fromCodePoint(
      code[0].toLowerCase() === 'x'
        ? parseInt(code.slice(1), 16)
        : Number(code),
    ),
  );
  return [...new Set([...decoded].filter(isPictograph))];
}
/** A source without its comments, which may draw what they describe. */
const uncommented = (source) =>
  source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

// Pictographs that stay, each for a reason this change does not remove.
const KEPT = {
  // Text painted on the globe's canvas (vehicle and station cards, labels),
  // where the icon font is not drawn.
  'src/data/transitFeeds.js': '🚌🚎🚊🚋🚇🚝🚆🚞🚡⛴🚏',
  'src/layers/rail/policy.js': '🚆',
  'src/layers/bikeshare/selection.js': '🚲⚠',
  'src/layers/firms/model.js': '▲',
  // HUD telemetry readout line prefixes (▲ LOCK, ▸ FUSION).
  'src/hudTelemetry.js': '▲▸',
  // Marks inside a translated or data string, not an icon of their own: a
  // set end (A ✓), a failed load (Starlink ⚠, ✕), a trend (▲ ▼), a severity
  // bar (■ □), a menu breadcrumb ("Edit ▸ Runs on").
  'src/layers/directions/index.js': '✓',
  'src/layers/satellites/controls.js': '⚠',
  'src/layers/wildlifeSightings/controls.js': '✕',
  'src/layers/news/model.js': '▲▼',
  'src/layers/earthquakes/model.js': '■□',
  'src/ui/recentImagery.js': '▸',
  // The Bhote Koshi story's own panel words its buttons with a mark
  // (▶ PLAY, ◉ CINEMATIC) in 13 catalogs.
  'src/data/bhoteKoshiEvent.js': '▶◉■',
  'src/ui/views/panels/BhoteKoshiPanel.vue': '⌖',
  // A key cap, as the keyboard prints it.
  'src/ui/views/panels/Omnibar.vue': '⌘',
  // A key's tier in the keys dialog: the README's colour legend (metered or
  // paid, free), a mark beside the name and not an icon.
  'src/keySetup.js': '🔴🟡',
};

test('the scan finds an emoji or a symbol used as an icon', () => {
  assert.deepEqual(pictographs('<span>🛰️ Satellites</span>'), ['🛰']);
  assert.deepEqual(pictographs("icon: '◎', label: '▣ ✈'"), ['◎', '▣', '✈']);
  assert.deepEqual(pictographs('<b>&#x1F517;</b> &#9881;'), ['🔗', '⚙']);
  assert.deepEqual(pictographs(uncommented('a // ◀ folds it\nb /* ✕ */')), []);
  // Text is not an icon: arrows, maths, typography, letters of any script.
  assert.deepEqual(
    pictographs('A → B ↗ 3 × 4 − 1 ‹ › · … • © ® ™ ± ° µ ½ Ⅱ é 日本 ‑ “x”'),
    [],
  );
  // A name is one, and nothing else.
  const names = (source) => namedIcons('x.vue', source).map(([name]) => name);
  assert.deepEqual(names('<UiIcon name="close" :size="null" />'), ['close']);
  assert.deepEqual(
    names(`<UiIcon :name="open ? 'arrow_right' : 'arrow_left'" />`),
    ['arrow_right', 'arrow_left'],
  );
  assert.deepEqual(names("const row = { icon: '🚗' };"), ['🚗']);
  assert.deepEqual(names("icon: on ? 'pause' : 'play_arrow',"), [
    'pause',
    'play_arrow',
  ]);
  assert.deepEqual(names("icon = 'location_on',"), ['location_on']);
});

test('the icon font subset is one sorted list of glyph names', () => {
  const names = subset();
  assert.deepEqual(names, [...new Set(names)].sort(), 'sorted, each once');
  for (const name of names) assert.match(name, NAME);
});

test('a drawn icon is a shape the font does not already have here', () => {
  const names = subset();
  for (const [name, path] of Object.entries(DRAWN_ICONS)) {
    assert.match(name, NAME);
    assert.equal(names.includes(name), false, `${name} is in icon_names`);
    assert.match(path, /^M[\d .LZ-]+$/);
  }
});

test('every icon a source names is a glyph the page loads or a drawn one', () => {
  const loaded = new Set([...subset(), ...Object.keys(DRAWN_ICONS)]);
  const wrong = [];
  for (const file of sourceFiles(['.vue', '.js', '.mjs']))
    for (const [name, where] of namedIcons(file, uncommented(read(file)))) {
      if (NOT_A_GLYPH[file]?.test(name)) continue;
      if (!NAME.test(name)) wrong.push(`not a Material Symbols name: ${where}`);
      else if (!loaded.has(name)) wrong.push(`not in icon_names: ${where}`);
    }
  assert.deepEqual(wrong, []);
});

test('every Data Library entry names a Material Symbol the page loads', () => {
  const loaded = new Set(subset());
  const wrong = [];
  for (const file of sourceFiles(['.json']).filter((name) =>
    name.startsWith('src/library/entries/'),
  )) {
    const { icon } = JSON.parse(read(file));
    if (icon !== undefined && !loaded.has(icon)) wrong.push(`${file}: ${icon}`);
  }
  assert.deepEqual(wrong, []);
  // The defaults an entry without one takes (manifest.js).
  for (const name of ['map', 'category']) assert.ok(loaded.has(name), name);
});

test('no view or UI module draws an emoji or a pictographic symbol', () => {
  const found = {};
  for (const file of sourceFiles(['.vue', '.js', '.mjs', '.css', '.html'])) {
    const chars = pictographs(uncommented(read(file)));
    if (chars.length) found[file] = chars.join('');
  }
  const index = pictographs(uncommented(read('index.html')));
  assert.deepEqual(index, [], 'index.html');
  assert.deepEqual(
    Object.fromEntries(Object.entries(found).sort()),
    Object.fromEntries(Object.entries(KEPT).sort()),
    'use a UiIcon with a Material Symbols name (and add it to icon_names)',
  );
});
