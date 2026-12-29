// On/off has two controls, and what turning it on does picks between them:
// - it shows something on the map or the screen, or plays it: the kit's
//   UiToggle, a compact button that reads ON or OFF (toggle.css);
// - it changes how the app behaves: the kit's UiSwitch, a sliding switch
//   (switch.css). Each is named in SWITCHES below with its reason.
// No view shows that state another way (a switch of its own, a checkbox
// standing in for a setting, its own ON/OFF words), the toggle never reads
// anything else (a feed's health is a word in the line under the name), and no
// other stylesheet gives either a height, corners, type or colours of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const KIT_VUE = 'src/ui/kit/UiToggle.vue';
const KIT_SWITCH = 'src/ui/kit/UiSwitch.vue';
const KIT_CSS = 'src/ui/styles/toggle.css';
const SWITCH_CSS = 'src/ui/styles/switch.css';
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
// An opening tag's attributes; quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const TAG = new RegExp(String.raw`<(/?)([A-Za-z][\w-]*)(${ATTRS})>`, 'g');
const tidy = (tag) => tag.replace(/\s+/g, ' ').slice(0, 140);
/** A written (not bound) attribute's value. */
const attribute = (attrs, name) =>
  attrs.match(new RegExp(`(?<![:\\w-])${name}="([^"]*)"`))?.[1];
/** The classes and ids a tag writes, as selectors. */
const namesOf = (attrs) => [
  ...(attribute(attrs, 'class') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => `.${name}`),
  ...[...(attrs.match(/:class="([^"]*)"/)?.[1] ?? '').matchAll(/'([\w-]+)'/g)]
    .map((match) => `.${match[1]}`)
    .filter((name) => !/^\.(active|is-on)$/.test(name)),
  ...(attribute(attrs, 'id') ? [`#${attribute(attrs, 'id')}`] : []),
];

const VOID = /^(?:img|input|br|hr|meta|link|source|track|wbr|col|area)$/i;
/**
 * What a template says about its toggles and switches: each kit tag, whether it
 * is handed content, the names it and a PanelToggleRow give the button, and
 * the names of the elements around it.
 */
function toggleSites(source) {
  const sites = [];
  const stack = [];
  for (const [tag, closing, name, attrs] of template(source).matchAll(TAG)) {
    const selfClosed = attrs.trimEnd().endsWith('/');
    if (closing) {
      const at = stack.findLastIndex((open) => open.name === name);
      if (at >= 0) stack.length = at;
      continue;
    }
    if (['UiToggle', 'UiSwitch', 'PanelToggleRow'].includes(name)) {
      const own =
        name !== 'PanelToggleRow'
          ? namesOf(attrs)
          : attribute(attrs, 'toggle-id')
            ? [`#${attribute(attrs, 'toggle-id')}`]
            : [];
      sites.push({
        tag: tidy(tag),
        kit: name === 'UiToggle',
        selfClosed,
        names: own,
        around: stack.flatMap((open) => open.names),
      });
    }
    if (!selfClosed && !VOID.test(name))
      stack.push({ name, names: namesOf(attrs) });
  }
  return sites;
}

// Other ways a template can show on/off.
const SWITCH =
  /(?:^|\s)(?:(?::|v-bind:)role="\s*'switch'\s*"|role=["']switch["'])/;
const STATE_WORDS = /\bt\(\s*['"](?:ON|OFF)['"]\s*\)/;
// Picks which one of a run's paths the map shows, rather than on or off.
const PICKS_A_PATH = /\bdata-run-action="path"/;
/** A pressed button whose name says to show or hide something. */
const SHOW_HIDE =
  /^<UiButton\b(?=[\s\S]*:pressed=)[\s\S]*\bt\(\s*'(?:Show|Hide)\b/;
/** Each way, other than the kit's two controls, a template shows on/off. */
function otherOnOffs(source) {
  const found = [];
  const markup = template(source);
  for (const [tag] of markup.matchAll(TAG))
    if (SWITCH.test(tag)) found.push(`a switch: ${tidy(tag)}`);
    else if (SHOW_HIDE.test(tag) && !PICKS_A_PATH.test(tag))
      found.push(`a show/hide: ${tidy(tag)}`);
  for (const line of markup.split('\n'))
    if (STATE_WORDS.test(line))
      found.push(`its own ON/OFF words: ${tidy(line.trim())}`);
  return found;
}

// Every sliding switch: a setting that changes how the app behaves. Something
// that is shown or played is a UiToggle. The last test drops an entry that goes.
const SWITCHES = {
  'src/ui/views/panels/SmartLayersSwitch.vue': [
    1,
    'Smart layers: the app picks layers to suit the view',
  ],
  'src/ui/views/panels/CctvTools.vue': [
    1,
    'Hop between cameras: the app moves to the next camera by itself',
  ],
  'src/ui/views/panels/CockpitBriefing.vue': [
    1,
    'Automatic page cycling: the briefing turns its own pages',
  ],
  'src/ui/views/panels/DrawControls.vue': [
    1,
    'Draw: changes what a click on the map does',
  ],
  'src/ui/views/panels/RunSetup.vue': [
    1,
    "a workflow's yes/no options: how it runs",
  ],
  'src/ui/views/panels/SdrCard.vue': [1, 'AMP: how the receiver receives'],
};
const PANEL_ROW = 'src/ui/views/panels/PanelToggleRow.vue';
/** How many sliding switches a template asks for. */
const switchCount = (source) =>
  [...template(source).matchAll(TAG)].filter(
    ([, closing, name, attrs]) =>
      !closing &&
      (name === 'UiSwitch' ||
        (name === 'PanelToggleRow' && /(?:^|[\s:])as-switch\b/.test(attrs))),
  ).length;

// A checkbox picks what a list shows, or records a choice in a dialog. A
// setting that is on or off is a UiToggle or a UiSwitch. Each checkbox left is named here
// with its reason, and the last test drops an entry that goes.
const CHECKBOXES = {
  'src/ui/views/WelcomeView.vue': [
    1,
    '"Don\'t show this again": a choice recorded on the way out of a dialog',
  ],
  'src/ui/views/panels/AreasPanel.vue': [
    4,
    'files, pictures, shapes and moved files in a batch',
  ],
  'src/ui/views/panels/DataLibraryDialog.vue': [
    1,
    '"Only what this instance serves": filters the list under it',
  ],
  'src/ui/views/panels/FileLinesPicker.vue': [
    1,
    "the fields a file's shapes show",
  ],
  'src/ui/views/panels/RunsPanel.vue': [1, 'batch removal'],
  'src/ui/views/panels/SetupPicks.vue': [
    2,
    'workflow set membership: a group, and each of its options',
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
        value.join(':').trim(),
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

/** `text` without what its `:not()` and `:has()` hold, nesting included. */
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
/**
 * The compounds that say where a rule's subject sits: the one before it, or,
 * where that is an `:is()` or `:where()` list, the last of each selector in it.
 */
function parents(parts) {
  const before = parts.at(-2) ?? '';
  const list = before.match(/^:(?:is|where)\(([\s\S]*)\)$/)?.[1];
  return list
    ? selectorList(list).map((selector) => compounds(selector).at(-1) ?? '')
    : [before];
}
const has = (text, names) =>
  names.some((name) =>
    new RegExp(`${name.replace(/[.#]/g, '\\$&')}(?![\\w-])`).test(text),
  );

// What makes the toggle's look, which only toggle.css and the compact button
// size set. A feature rule places the toggle: width, margin, order, grid.
const HEIGHT = ['height', 'min-height', 'max-height', 'block-size'];
const CORNERS = /^border(-[a-z]+)*-radius$/;
const TYPE = [
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'text-transform',
];
const COLOURS =
  /^(color|background(-color|-image)?|border(-(top|right|bottom|left|inline|block)(-(start|end))?)?(-(color|style|width))?|box-shadow|opacity|filter)$/;
const ownsLook = ([property]) =>
  HEIGHT.includes(property) ||
  CORNERS.test(property) ||
  TYPE.includes(property) ||
  COLOURS.test(property);

/**
 * Each declaration in `css` that gives a toggle a look of its own. `names`
 * are the classes and ids the views write on their toggles. `around` are the
 * elements a toggle sits in: a rule for every `button` in one of them reaches
 * the toggle too, unless it leaves the toggle out (`:not(.ui-toggle)`).
 */
function oneOffs(css, { names, around }) {
  const found = [];
  for (const rule of rules(css))
    for (const selector of rule.selectors) {
      const parts = compounds(selector);
      const compound = parts.at(-1);
      if (compound.includes('::')) continue;
      const subject = without(without(compound, ':not'), ':has');
      const named = has(subject, ['.ui-toggle', '.ui-switch', ...names]);
      const reached =
        /^button(?![\w-])/.test(subject) &&
        parents(parts).some((parent) => has(without(parent, ':not'), around)) &&
        !/:not\([^()]*\.ui-toggle, \.ui-switch/.test(compound);
      if (!named && !reached) continue;
      for (const declaration of rule.declarations.filter(ownsLook))
        found.push(`${selector} { ${declaration.join(': ')} }`);
    }
  return found;
}

const views = () =>
  sourceFiles(['.vue']).filter(
    (file) => file !== KIT_VUE && file !== KIT_SWITCH,
  );
const stylesheets = () => [
  ...sourceFiles(['.css'])
    .filter((file) => file !== KIT_CSS && file !== SWITCH_CSS)
    .map((file) => [file, read(file)]),
  ...sourceFiles(['.vue']).map((file) => [
    file,
    [...read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
      .map((match) => match[1])
      .join('\n'),
  ]),
];

test('the scans find another on/off, a toggle with content and a restyled one', () => {
  for (const markup of [
    '<template><button role="switch" :aria-checked="on">A</button></template>',
    `<template><div :role="'switch'" tabindex="0" /></template>`,
    `<template><UiButton :pressed="on">{{ on ? t('ON') : t('OFF') }}</UiButton></template>`,
    `<template><strong>{{ t("OFF") }}</strong></template>`,
    `<template><UiButton :pressed="on" :label="on ? t('Hide {name}', { name }) : t('Show {name}', { name })"><UiIcon name="visibility" /></UiButton></template>`,
  ])
    assert.equal(otherOnOffs(markup).length, 1, markup);
  for (const markup of [
    '<template><UiToggle :pressed="on" label="A" /></template>',
    '<template><UiSwitch :checked="on" label="A" /></template>',
    `<template><UiSelect><option value="on">{{ t('On') }}</option></UiSelect></template>`,
    `<script setup>const word = t('ON');</script><template><p /></template>`,
    '<template><!-- <i role="switch" /> once sat here --><p /></template>',
  ])
    assert.equal(otherOnOffs(markup).length, 0, markup);

  assert.equal(
    switchCount(
      '<template><UiSwitch /><PanelToggleRow as-switch label="A" /><PanelToggleRow /><!-- <UiSwitch /> --></template>',
    ),
    2,
  );

  const sites = toggleSites(
    `<template><div id="card" class="sdr-card"><label class="row"><UiToggle id="amp" :class="['power', state]" :pressed="on" /></label><PanelToggleRow toggle-id="hud-toggle" class="x" /><UiToggle>STALE</UiToggle></div><p class="after" /></template>`,
  );
  assert.deepEqual(
    sites.map((site) => [site.selfClosed, site.names]),
    [
      [true, ['.power', '#amp']],
      [true, ['#hud-toggle']],
      [false, []],
    ],
  );
  assert.deepEqual(sites[0].around, ['.sdr-card', '#card', '.row']);
  assert.deepEqual(sites[2].around, ['.sdr-card', '#card']);

  const scan = (css) =>
    oneOffs(css, { names: ['.power', '#hud-toggle'], around: ['.sdr-card'] });
  assert.deepEqual(
    scan(
      `.power { height: 29px; margin: 0 4px; }
       #x .ui-toggle.active { color: lime }
       @media (width < 9px) { .card #hud-toggle:hover { border-radius: 99px; width: 60px } }
       .sdr-card button { font: 8px/1 monospace; padding: 6px }
       #app .sdr-card > button:hover { color: #fff }
       .sdr-card button:not(.ui-toggle) { height: 9px }
       .x { & .ui-toggle { box-shadow: none; } }`,
    ),
    [
      '.power { height: 29px }',
      '#x .ui-toggle.active { color: lime }',
      '.card #hud-toggle:hover { border-radius: 99px }',
      '.sdr-card button { font: 8px/1 monospace }',
      '#app .sdr-card > button:hover { color: #fff }',
      '.sdr-card button:not(.ui-toggle) { height: 9px }',
      '& .ui-toggle { box-shadow: none }',
    ],
  );
  // Placing a toggle, styling what is around it, a rule that leaves the
  // toggle out and one for the buttons of another part are not a look of its
  // own.
  assert.deepEqual(
    scan(
      `.power { flex: none; min-width: 48px; margin-inline-start: auto; }
       .row:has(> .ui-toggle[aria-pressed='true']) .icon { color: cyan }
       .ui-toggle::after { color: red }
       .sdr-card button:where(:not(.ui-toggle, .ui-switch)) { font: 8px/1 monospace }
       .sdr-card .transport button.active { color: #fff }
       #dock :is(#actions, .sdr-card:not([hidden]) .header) button { height: 2rem }
       .elsewhere button { height: 30px }
       .power-row { height: 40px; color: red }`,
    ),
    [],
  );
});

test('no view shows on/off another way: no drawn switch, no ON/OFF words of its own', () => {
  const found = [];
  for (const file of views())
    for (const line of otherOnOffs(read(file))) found.push(`${file}: ${line}`);
  assert.deepEqual(found, [], 'write a UiToggle or a UiSwitch');
});

test('a sliding switch only changes how the app behaves', () => {
  const counts = {};
  for (const file of views()) {
    const uses = file === PANEL_ROW ? 0 : switchCount(read(file));
    if (uses) counts[file] = uses;
  }
  assert.deepEqual(
    counts,
    Object.fromEntries(
      Object.entries(SWITCHES).map(([file, [uses]]) => [file, uses]),
    ),
    'what is shown or played is a UiToggle; a setting that changes how the app behaves is a UiSwitch, named in SWITCHES with its reason',
  );
});

test('a checkbox does not stand in for an on/off setting', () => {
  const counts = {};
  for (const file of views()) {
    const uses = (template(read(file)).match(/<UiCheckbox\b/g) ?? []).length;
    if (uses) counts[file] = uses;
  }
  assert.deepEqual(
    counts,
    Object.fromEntries(
      Object.entries(CHECKBOXES).map(([file, [uses]]) => [file, uses]),
    ),
    'a setting that is on or off is a UiToggle or a UiSwitch; a checkbox that filters a list or records a choice is named in CHECKBOXES',
  );
});

test('the toggle only ever reads ON or OFF', () => {
  // The kit component writes the two words itself and takes no content.
  const kit = template(read(KIT_VUE));
  assert.doesNotMatch(kit, /<slot\b/);
  assert.match(
    kit.replace(/\s+/g, ' '),
    />\{\{ props\.pressed \? t\('ON'\) : t\('OFF'\) \}\}<\/UiButton/,
  );
  assert.match(kit, /\bsize="compact"/);
  // So every use is an empty tag: a status (STALE, ENABLING) goes beside it.
  const found = [];
  let uses = 0;
  for (const file of views())
    for (const site of toggleSites(read(file))) {
      if (!site.kit) continue;
      uses += 1;
      if (!site.selfClosed) found.push(`${file}: ${site.tag}`);
    }
  assert.ok(uses > 8, 'the scan finds the toggles');
  assert.deepEqual(found, [], 'the status goes beside the toggle');
});

test('the toggle takes its size from the compact button and draws three states', () => {
  const kit = rules(read(KIT_CSS));
  const body = (selector) =>
    kit.find((rule) => rule.selectors.includes(selector))?.declarations ?? [];
  // Its height, corners and type size are the compact button's.
  // On a desktop-sized touch screen it grows to 24px (touchTargets.test.mjs).
  const touch = 'body:not(.mobile-shell) .ui-toggle';
  assert.deepEqual(body(touch), [['min-height', '24px']]);
  for (const rule of kit.filter((r) => !r.selectors.includes(touch)))
    for (const [property] of rule.declarations)
      assert.ok(
        !HEIGHT.includes(property) &&
          !CORNERS.test(property) &&
          !['font', 'font-size', 'font-family'].includes(property),
        `${rule.selectors}: ${property}`,
      );
  const value = (selector, property) =>
    body(selector).find(([name]) => name === property)?.[1];
  // Off is drawn to be pressed; on wears the accent; disabled dims.
  assert.equal(
    value('.ui-toggle', 'border'),
    '1px solid var(--color-off-border)',
  );
  assert.equal(value('.ui-toggle', 'cursor'), 'pointer');
  const on = ".ui-toggle[aria-pressed='true']";
  assert.equal(value(on, 'color'), 'var(--color-on)');
  assert.equal(value(on, 'border-color'), 'var(--color-on)');
  const disabled = ".ui-toggle:is(:disabled, [aria-disabled='true'])";
  assert.equal(value(disabled, 'opacity'), '0.45');
  assert.equal(value(disabled, 'cursor'), 'not-allowed');
  // The kit's rule loads after the sizes it wears and before the features.
  const entry = read('style.css');
  assert.ok(
    entry.indexOf('button-size.css') < entry.indexOf('toggle.css') &&
      entry.indexOf('toggle.css') < entry.indexOf('controls.css'),
  );
});

test('no stylesheet gives a toggle a height, corners, type or colours of its own', () => {
  const sites = views().flatMap((file) => toggleSites(read(file)));
  const names = [...new Set(sites.flatMap((site) => site.names))];
  const around = [...new Set(sites.flatMap((site) => site.around))];
  // The scan knows the sites: the layer rows' toggle and the Visual rows'.
  for (const name of ['.data-toggle-btn', '#hud-toggle', '#draw-toggle'])
    assert.ok(names.includes(name), name);
  const found = [];
  for (const [file, css] of stylesheets())
    for (const line of oneOffs(css, { names, around }))
      found.push(`${file}: ${line}`);
  assert.deepEqual(
    found,
    [],
    'a feature class places a toggle; toggle.css draws it',
  );
});
