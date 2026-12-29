// Visual has one name and one look picker, and a keyboard shortcut is hinted
// at one way: the kit's key box (UiKbd, kbd.css). No template writes a key as
// plain text or as a `<kbd>` of its own, no stylesheet outside the kit
// restyles a key box, and "Display" is not a name a person reads: the panel
// is Visual on the main page and in Cockpit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');
const KIT_CSS = 'src/ui/styles/kbd.css';
const KIT_COMPONENT = 'src/ui/kit/UiKbd.vue';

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

/** The template block: everything outside script, style and comments. */
const template = (source) =>
  source
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
// An opening tag's attributes; quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;

// A key named in text: Esc and the modifier keys, by name or by symbol, and
// the words the Cockpit's old hint line spelt keys with.
const KEY =
  /\b(?:ESC|Esc)\b|[⌘⌥⇧⌃]|\b(?:Ctrl|CTRL|Cmd|CMD)\b|\b(?:Shift|Alt|Option)\s*\+|\b(?:ARROWS|HOME)\b/;

/**
 * What a template writes about keys: each `<kbd>` of its own, and each piece
 * of text (a text node, or a string in a `{{ }}`) that names a key outside a
 * UiKbd. A tag's attributes are not text: a tip may say "Esc cancels".
 */
function keyText(source) {
  const markup = template(source);
  const own = (
    markup.match(new RegExp(`<kbd(?![\\w-])${ATTRS}>`, 'g')) ?? []
  ).map((tag) => tag.replace(/\s+/g, ' '));
  const text = markup
    .replace(
      new RegExp(`<UiKbd(?![\\w-])${ATTRS}>[\\s\\S]*?</UiKbd>`, 'g'),
      ' ',
    )
    .replace(new RegExp(`</?[A-Za-z][\\w-]*${ATTRS}>`, 'g'), '\n');
  const plain = [];
  for (const line of text.split('\n')) {
    const said = line
      .replace(/\{\{([\s\S]*?)\}\}/g, (_, expression) =>
        [...expression.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g)]
          .map((match) => match[1] ?? match[2])
          .join(' '),
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (KEY.test(said)) plain.push(said.slice(0, 80));
  }
  return { own, plain };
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
  // A `:not(...)` names what the rule leaves alone.
  return selector.slice(start).replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');
}

// What makes a key box look as it does. Placing it (position, margin,
// order), hiding it and fading it are a feature's to say.
const LOOK =
  /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|padding(?:-[a-z-]+)?|border(?:-[a-z-]+)?|background(?:-color|-image)?|box-shadow|color|font(?:-[a-z-]+)?|letter-spacing|text-transform|line-height)$/;

/**
 * Each declaration in `css` that restyles a key box: a rule whose subject is
 * a `kbd`, `.ui-kbd` or one of `names` (the classes views write on a UiKbd).
 */
function restyled(css, names) {
  const found = [];
  const named = new RegExp(
    `(?:^|[^\\w-])kbd(?![\\w-])|\\.ui-kbd(?![\\w-])${names
      .map((name) => `|\\${name}(?![\\w-])`)
      .join('')}`,
  );
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      if (!named.test(subject(selector))) continue;
      for (const [property, value] of rule.declarations)
        if (LOOK.test(property))
          found.push(`${selector} { ${property}: ${value} }`);
    }
  return found;
}

/** The classes the views write on a UiKbd, as selectors. */
const keyClasses = () => [
  ...new Set(
    views().flatMap((file) =>
      [
        ...template(read(file)).matchAll(
          new RegExp(`<UiKbd(?![\\w-])(${ATTRS})>`, 'g'),
        ),
      ].flatMap((match) =>
        (match[1].match(/(?<![:\w-])class="([^"]*)"/)?.[1] ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .map((name) => `.${name}`),
      ),
    ),
  ),
];

/** The English messages the code translates: `t()`, `msg()` and `tn()`. */
function messages(source) {
  const STRING = String.raw`(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)")`;
  return [
    ...source.matchAll(new RegExp(`\\b(?:t|msg|tn)\\(\\s*${STRING}`, 'g')),
  ].map((match) => match[1] ?? match[2]);
}
// "Display" as a panel's name, or as what the Cockpit's Visual panel holds.
const DISPLAY_NAME =
  /^display$|\bdisplay (?:panel|options|settings|controls)\b|\bcockpit display\b/i;

// Key hints in text that stay, each with its reason; the test drops an entry
// that goes.
const PLAIN = {
  // PR #2076 owns these two views; it moves their hints to the key box.
  'src/ui/views/ProviderSettingsView.vue': ['ESC to close'],
  'src/ui/views/WelcomeView.vue': ['SKIP · ESC'],
};

test('the scans find a key in text, a kbd of its own and a restyled key box', () => {
  const found = keyText(
    `<script setup>const exit = t('ESC EXIT');</script>
     <template>
       <p class="hint">{{ t('ESC to close') }}</p>
       <span>Press ⌘K</span>
       <small>{{ mac ? 'Cmd + K' : "Ctrl+K" }}</small>
       <kbd class="mine">Esc</kbd>
       <button :title="t('Stop (Esc)')" aria-keyshortcuts="Escape">{{ t('Stop') }}</button>
       <UiKbd class="hint__key">Esc</UiKbd><b>{{ t('to end') }}</b>
       <UiKbd>{{ t('Home', { context: 'key' }) }}</UiKbd>
       <p>{{ t('ENTER KEYHOLE') }} · {{ t('Home page') }} · {{ t('Escape room') }}</p>
     </template>`,
  );
  assert.deepEqual(found.own, ['<kbd class="mine">']);
  assert.deepEqual(found.plain, [
    'ESC to close',
    'Press ⌘K',
    'Cmd + K Ctrl+K',
    'Esc',
  ]);

  const scan = (css) => restyled(css, ['.hint__key']);
  assert.deepEqual(
    scan(
      `.guide kbd { padding: 0 4px; border-radius: 2px }
       #app .ui-kbd { font-size: 11px }
       .hint__key { color: red; position: absolute }
       @media (pointer: coarse) { kbd { height: 24px } }`,
    ),
    [
      '.guide kbd { padding: 0 4px }',
      '.guide kbd { border-radius: 2px }',
      '#app .ui-kbd { font-size: 11px }',
      '.hint__key { color: red }',
      'kbd { height: 24px }',
    ],
  );
  // Placing a key box, hiding it, and a rule that only names it in passing.
  assert.deepEqual(
    scan(
      `.hint__key { position: absolute; top: 3px; inset-inline-end: 3px; margin: 0; opacity: 0.7 }
       .field:focus-within > .ui-kbd { display: none }
       .field :is(input, .hint__key) { visibility: hidden }
       .x :not(.ui-chip, .ui-kbd) { font-size: 12px }
       .ui-kbd-row { height: 30px }
       .ui-kbd + span { color: red }`,
    ),
    [],
  );

  assert.deepEqual(
    messages(
      `t('DISPLAY') msg("Display") t('Expand Cockpit display options') msg('Display panel') t('Visual') t('{fps} fps at your display\\'s rate')`,
    ).filter((message) => DISPLAY_NAME.test(message)),
    ['DISPLAY', 'Display', 'Expand Cockpit display options', 'Display panel'],
  );
});

test('a shortcut hint is a UiKbd: no template writes a key as text or a kbd of its own', () => {
  const own = [];
  const plain = [];
  const unused = new Set(
    Object.entries(PLAIN).flatMap(([file, lines]) =>
      lines.map((line) => `${file}: ${line}`),
    ),
  );
  let boxes = 0;
  for (const file of views()) {
    const source = read(file);
    boxes += (template(source).match(/<UiKbd(?![\w-])/g) ?? []).length;
    if (file === KIT_COMPONENT) continue;
    const found = keyText(source);
    for (const tag of found.own) own.push(`${file}: ${tag}`);
    for (const line of found.plain) {
      const entry = `${file}: ${line}`;
      if (unused.delete(entry) || PLAIN[file]?.includes(line)) continue;
      plain.push(entry);
    }
  }
  // The scan knows the sites: the search fields, the Omnibar, the look
  // tiles, the Cockpit's keys and its exit, the guide.
  assert.ok(boxes >= 10, `the scan finds the key boxes (${boxes})`);
  assert.deepEqual(own, [], 'use UiKbd from src/ui/kit');
  assert.deepEqual(
    plain,
    [],
    'put the key in a UiKbd beside the word, not in the text',
  );
  assert.deepEqual(
    [...unused],
    [],
    'an exception that is gone leaves the list',
  );
  // The kit's box is a kbd with the kit's class and nothing of a caller's.
  assert.match(
    template(read(KIT_COMPONENT)),
    /<template>\s*<kbd class="ui-kbd"><slot \/><\/kbd>\s*<\/template>/,
  );
});

test('no stylesheet outside the kit restyles a key box', () => {
  const names = keyClasses();
  // The scan knows the sites.
  for (const name of ['.omnibar-kbd', '.visual-presets__key'])
    assert.ok(names.includes(name), name);
  const found = [];
  const sheets = [
    ...sourceFiles(['.css'])
      .filter((file) => file !== KIT_CSS)
      .map((file) => [file, read(file)]),
    ...views().map((file) => [
      file,
      [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
        .map((match) => match[1])
        .join('\n'),
    ]),
  ];
  for (const [file, css] of sheets)
    for (const line of restyled(css, names)) found.push(`${file}: ${line}`);
  assert.deepEqual(
    found,
    [],
    'the key box is the kit’s (kbd.css); a feature rule places or hides it',
  );
  // The kit's rule is the one box: a border, a fixed height, the mono face.
  const kit = rules(read(KIT_CSS));
  assert.deepEqual(
    kit.map((rule) => rule.selectors),
    [['.ui-kbd'], [':root .ui-kbd']],
  );
  assert.match(
    read(KIT_CSS),
    /@media \(pointer: coarse\)\s*\{\s*:root \.ui-kbd\s*\{\s*display: none;/,
  );
  const box = Object.fromEntries(kit[0].declarations);
  assert.equal(box.height, '18px');
  assert.equal(box['min-width'], '18px');
  assert.match(box.border, /^1px solid /);
  assert.equal(box.font, '500 10px/1 var(--font-mono)');
});

test('the panel is Visual on the main page and in Cockpit, with one look picker', () => {
  // No message names it Display.
  const named = [];
  for (const file of sourceFiles(['.vue', '.js']).filter(
    (name) => !name.startsWith('src/i18n/') && !/\.test\.m?js$/.test(name),
  ))
    for (const message of messages(read(file)))
      if (DISPLAY_NAME.test(message)) named.push(`${file}: ${message}`);
  assert.deepEqual(named, [], 'the panel’s name is Visual');

  // Cockpit's panel takes its name and rail icon from the main rail's entry
  // for Visual, and shows the Visual panel's own controls in its slots.
  const cockpit = read('src/ui/views/panels/CockpitUtilityControls.vue');
  assert.match(cockpit, /PANEL_RAIL_ITEMS\['pp-toggles'\]/);
  assert.match(cockpit, /t\(VISUAL\.label, \{ context: VISUAL\.context \}\)/);
  assert.match(template(cockpit), /<UiIcon :name="VISUAL\.icon"/);
  assert.match(
    read('src/ui/panelRailCatalog.js'),
    /'pp-toggles': \{ icon: 'palette', label: msg\('VISUAL'\), context: 'panel' \}/,
  );
  assert.match(
    template(read('src/ui/views/panels/DisplayPanel.vue')),
    /:title="t\('VISUAL', \{ context: 'panel' \}\)"/,
  );
  const slots = [
    ...template(cockpit).matchAll(/data-cockpit-display-slot="([\w-]+)"/g),
  ].map((match) => match[1]);
  assert.deepEqual(slots, [
    'look',
    'parameters',
    'hud',
    'detection',
    'models3d',
  ]);

  // One look picker: the tiles (VisualLooks), drawn once and teleported to
  // Cockpit's slot. Nothing else offers the looks, and the Cockpit HUD has
  // no switcher.
  const tiles = views().filter((file) =>
    /data-style=/.test(template(read(file))),
  );
  assert.deepEqual(tiles, ['src/ui/views/panels/VisualLooks.vue']);
  const looks = template(read(tiles[0]));
  assert.match(
    looks,
    /<Teleport :to="target \?\? 'body'" :disabled="!target">/,
  );
  assert.match(looks, /<UiKbd class="visual-presets__key"/);
  assert.match(looks, /:aria-keyshortcuts="preset\.key"/);
  for (const file of views())
    assert.doesNotMatch(read(file), /cockpit-vision-/, file);
});

test('a touch screen shows neither a key nor the words that explain one', () => {
  assert.match(
    read('src/ui/styles/kbd.css'),
    /@media \(pointer: coarse\) \{\s*:root :is\(\.ui-kbd, \.cockpit-help, \.gev-guide-keys\) \{\s*display: none;/,
  );
});

test('the arrow keys keep their order in a right-to-left page', () => {
  assert.match(
    template(read('src/ui/views/CockpitView.vue')),
    /<span class="cockpit-help__keys" dir="ltr"><UiKbd translate="no">←<\/UiKbd>/,
  );
});
