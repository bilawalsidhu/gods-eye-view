import assert from 'node:assert/strict';
import postcss from 'postcss';
import { fileURLToPath } from 'node:url';
import { parse } from 'vue/compiler-sfc';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { resolvePaletteColors } from '../../testSupport/cssPalette.mjs';

const names = new Set(
  `
  aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue
  blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk
  crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki
  darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue
  dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite
  gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
  lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen
  lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen
  linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple
  mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
  midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab
  orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip
  peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue
  slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise
  violet wheat white whitesmoke yellow yellowgreen
`
    .trim()
    .split(/\s+/),
);

const ROOT = new URL('../../../', import.meta.url);
const PALETTE = 'src/ui/styles/tokens.css';
const read = (file) => readFileSync(new URL(file, ROOT), 'utf8');
const selector = (text) => text?.replace(/\s+/g, ' ');

function files(directory, extension) {
  return readdirSync(new URL(directory + '/', ROOT), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const file = directory + '/' + entry.name;
    if (entry.isDirectory()) return files(file, extension);
    return file.endsWith(extension) ? [file] : [];
  });
}

// SVG images cannot inherit the embedding element's custom properties.
// The mask's black stroke encodes alpha. The other images carry their own
// paint in the select chevron, checkmark, and Stories artwork.
const EMBEDDED_PAINT = [
  [
    'ai-chat.css',
    ".gev-chat-message[data-role='user'] small::after",
    'mask',
    'black',
  ],
  [
    'checkbox.css',
    '.ui-checkbox__input:checked',
    'background-image',
    '#031018',
  ],
  [
    'form-field.css',
    '.ui-select',
    'background-image',
    'rgba(255,255,255,0.62)',
  ],
  ['stories.css', '#gev-stories', '--gs-thumb-ph', 'rgba(232,234,237,0.5)'],
  ['stories.css', '#gev-stories', '--gs-thumb-ph', '#00d4ff'],
  ['stories.css', '#gev-stories', '--gs-thumb-ph', '#04070a'],
  ['stories.css', '#gev-stories', '--gs-thumb-ph', '#04070a'],
  ['stories.css', '#gev-stories .pin .pin-thumb::after', 'background', 'white'],
  [
    'stories.css',
    '#gev-stories .pin .pin-thumb::after',
    'background',
    '#001820',
  ],
  [
    'stories.css',
    "#gev-stories .pin[aria-pressed='true'] .pin-thumb::after",
    'background',
    'white',
  ],
];

// Street Level uses each provider's brand hue, adjusted for contrast where
// its color is foreground text or the background behind a navigation glyph.
const PROVIDER_ROLES = [
  ['--sl-kartaview', '#635bff'],
  ['--sl-kartaview-text', '#8f8aff'],
  ['--sl-panoramax', '#ff6f00'],
  ['--sl-panoramax-fill', '#b84e00'],
].map(([property, color]) => [
  'street-level.css',
  '.sl-viewer-root, .sl-viewer-wrap',
  property,
  color,
]);

const BRAND_PAINT = [
  ...PROVIDER_ROLES,
  [
    'street-level.css',
    "[data-layer-id='street-level'] .data-toggle-chip.active[data-chip-id='sl-provider-kartaview']",
    'color',
    '#8f8aff',
  ],
];

// The Context bar uses categorical data colors shared by the bars and key.
const CONTEXT_TONES = [
  '#36dcff',
  '#4be3a0',
  '#ffb547',
  '#c89bff',
  '#b6f04a',
  '#f2e35c',
  '#5f8bff',
].map((color, tone) => [
  'entity-card.css',
  `.view-context__bar [data-tone='${tone}'], .view-context__bar-key [data-tone='${tone}']::before`,
  'background',
  color,
]);

const signature = (file, rule, property, color, embedded) =>
  JSON.stringify([file, selector(rule), property, color, embedded]);
const allowances = () =>
  [
    ...EMBEDDED_PAINT.map((entry) => [...entry, true]),
    ...[...BRAND_PAINT, ...CONTEXT_TONES].map((entry) => [...entry, false]),
  ].map(([file, ...rest]) => signature('src/ui/styles/' + file, ...rest));

const channelName = /^--color-[\w-]+-rgb$/;
const roleName = /^--color-[\w-]+$/;
const maxBaseColors = 40;

function inspectPalette(css) {
  const bases = new Map();
  const roles = [];
  const defined = new Set();
  const violations = [];
  postcss.parse(css).walkDecls((decl) => {
    if (defined.has(decl.prop))
      violations.push(`duplicate palette property ${decl.prop}`);
    defined.add(decl.prop);
    if (!roleName.test(decl.prop)) {
      violations.push(`unexpected palette property ${decl.prop}`);
    } else if (channelName.test(decl.prop)) {
      const channels = decl.value.split(/\s+/);
      if (
        channels.length !== 3 ||
        channels.some((part) => !/^\d+$/.test(part) || Number(part) > 255)
      ) {
        violations.push(`${decl.prop} must contain one sRGB triplet`);
      } else {
        bases.set(decl.prop, channels.map(Number).join(' '));
      }
    } else {
      roles.push(decl);
    }
  });
  const roleNames = new Set(roles.map((decl) => decl.prop));
  for (const { prop, value } of roles) {
    const target = value.match(triplet)?.[1];
    const alias = value.match(/^var\((--color-[\w-]+)\)$/)?.[1];
    if (!bases.has(target) && !roleNames.has(alias))
      violations.push(`${prop} must reference a base color or role`);
  }
  if (bases.size > maxBaseColors)
    violations.push(
      `${bases.size} base colors exceeds the ceiling of ${maxBaseColors}`,
    );
  return { bases, roles, violations };
}

const number = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const alpha = String.raw`(?:\s*\/\s*${number}%?)?\s*`;
const triplet = new RegExp(
  String.raw`^rgb\(\s*var\((--color-[\w-]+-rgb)\)${alpha}\)$`,
  'i',
);
const palette = inspectPalette(read(PALETTE));
const alphaMix = (value) => {
  const [space, ...operands] = postcss.list.comma(value.slice(10, -1));
  return (
    /^in srgb$/i.test(space) &&
    operands.length === 2 &&
    operands.filter((operand) => /^transparent(?:\s+[\d.]+%)?$/i.test(operand))
      .length === 1
  );
};

const CSS_TOKEN =
  /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)]*)\s*\)|#[\w-]+|[\w-]+\(?/gi;

function* rawColors(value) {
  for (const match of value.matchAll(CSS_TOKEN)) {
    const token = match[0].toLowerCase();
    if (/^url\(\s*["']?data:image\/svg\+xml/i.test(token)) {
      const svg = match[0].replace(/(?:%[0-9a-f]{2})+/gi, (escaped) =>
        decodeURIComponent(escaped),
      );
      for (const [, , paint] of svg.matchAll(
        /\b(?:fill|stroke|stop-color|flood-color|lighting-color)\s*=\s*(['"])(.*?)\1/gi,
      )) {
        for (const { color } of rawColors(paint))
          yield { color, embedded: true };
      }
    } else if (
      /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/.test(token) ||
      names.has(token)
    ) {
      yield { color: match[0], embedded: false };
    } else if (
      /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\($/.test(token)
    ) {
      let depth = 1;
      let end = match.index + token.length;
      while (depth && end < value.length) {
        if (value[end] === '(') depth++;
        if (value[end] === ')') depth--;
        end++;
      }
      const color = value.slice(match.index, end);
      const allowed =
        token === 'color-mix('
          ? alphaMix(color)
          : palette.bases.has(color.match(triplet)?.[1]);
      if (!allowed) yield { color, embedded: false };
    }
  }
}

function inspect(file, css, allowed, startLine = 0) {
  const found = [];
  if (file === PALETTE) return found;
  const root = postcss.parse(css, { from: fileURLToPath(new URL(file, ROOT)) });
  function check(node, rule, property, value) {
    for (const { color, embedded } of rawColors(value)) {
      const permitted = allowed.indexOf(
        signature(file, rule, property, color, embedded),
      );
      if (permitted >= 0) allowed.splice(permitted, 1);
      else
        found.push(
          `${file}:${startLine + node.source.start.line} ${property}: ${color}`,
        );
    }
  }
  root.walkDecls((decl) => {
    if (channelName.test(decl.prop))
      found.push(
        `${file}:${startLine + decl.source.start.line} define ${decl.prop} in the palette`,
      );
    check(decl, decl.parent.selector, decl.prop, decl.value);
  });
  root.walkAtRules('supports', (rule) =>
    check(rule, '', '@supports', rule.params),
  );
  return found;
}

function inspectVue(file, source, allowed) {
  const { descriptor, errors } = parse(source, { filename: file });
  assert.deepEqual(errors, [], file);
  return descriptor.styles.flatMap((style) =>
    inspect(file, style.content, allowed, style.loc.start.line - 1),
  );
}

test('the palette stays within 40 base colors', () => {
  assert.deepEqual(palette.violations, []);
  const excess = Array.from(
    { length: 41 },
    (_, i) => `--color-test-${i}-rgb: ${i} 0 0;`,
  );
  assert.deepEqual(inspectPalette(`:root { ${excess.join(' ')} }`).violations, [
    '41 base colors exceeds the ceiling of 40',
  ]);
});

function channels(value) {
  const resolved = resolvePaletteColors(value);
  if (/^#[\da-f]{6}$/i.test(resolved))
    return resolved
      .slice(1)
      .match(/../g)
      .map((hex) => parseInt(hex, 16));
  const match = resolved.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/);
  assert.ok(match, value);
  assert.ok(Number(match[4]) <= 1, value);
  return match.slice(1).map(Number);
}

test('all palette roles resolve and status colors stay distinct', () => {
  assert.equal(palette.bases.size, 39);
  for (const { prop } of palette.roles) channels('var(' + prop + ')');
  const statuses = [
    'on',
    'feed-stale',
    'feed-degraded',
    'feed-unavailable',
    'warning',
    'danger',
  ];
  const colors = statuses.map((name) =>
    resolvePaletteColors('var(--color-' + name + ')'),
  );
  assert.equal(new Set(colors).size, statuses.length);
});

function over(value, background) {
  const [r, g, b, alpha = 1] = channels(value);
  return [r, g, b].map((c, i) => c * alpha + background[i] * (1 - alpha));
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('OFF and unavailable stay legible on glass over white terrain', () => {
  const glass = over(
    'var(--color-surface-glass)',
    channels('var(--color-white)'),
  );
  const fill = over('var(--color-off-fill)', glass);
  // The background paints under the border, which has to clear both edges.
  const edge = over('var(--color-off-border)', fill);
  const contrast = (light, dark) =>
    (luminance(light) + 0.05) / (luminance(dark) + 0.05);
  assert.ok(contrast(edge, glass) >= 3);
  assert.ok(contrast(edge, fill) >= 3);
  assert.ok(contrast(over('var(--color-off-text)', fill), fill) >= 4.5);

  const radio = postcss.parse(read('src/ui/styles/radio.css'));
  const unavailable = radio.nodes.find(
    (rule) =>
      rule.selector === ".data-toggle-status[data-status='unavailable']",
  );
  const property = (name) =>
    unavailable.nodes.find((node) => node.prop === name).value;
  const backing = over(property('background'), glass);
  assert.ok(contrast(over(property('color'), backing), backing) >= 4.5);
});

test('UI styles use the shared color palette', () => {
  const allowed = allowances();
  const violations = [
    ...['style.css', ...files('src/ui/styles', '.css')].flatMap((file) =>
      inspect(file, read(file), allowed),
    ),
    ...files('src', '.vue').flatMap((file) =>
      inspectVue(file, read(file), allowed),
    ),
  ];
  assert.deepEqual(violations, [], 'use a palette role for each UI color');
  assert.deepEqual(allowed, [], 'remove unused color exceptions');
});

test('the color guard detects one-offs and accepts palette variants', () => {
  const css = `
    #fff { content: "#fff red"; color: currentColor; background: transparent }
    .allowed { color: rgb(var(--color-accent-rgb) / 0.2) }
    .allowed { color: color-mix(in srgb, var(--color-accent) 20%, transparent) }
    /* #abc is a comment */
    .one-off { color: #aabbccdd }
    .one-off { background: linear-gradient(rgba(1, 2, 3, 0.4), rebeccapurple) }
    @media (prefers-contrast: more) { .one-off { --fallback: hsl(15 40% 50%) } }
    .one-off { color: rgb(calc(var(--color-accent-r) + 1) var(--color-accent-g) var(--color-accent-b)) }
    .one-off { color: color-mix(in srgb, var(--color-accent) 20%, var(--color-white)) }
  `;
  assert.deepEqual(inspect('sample.css', css, []), [
    'sample.css:6 color: #aabbccdd',
    'sample.css:7 background: rgba(1, 2, 3, 0.4)',
    'sample.css:7 background: rebeccapurple',
    'sample.css:8 --fallback: hsl(15 40% 50%)',
    'sample.css:9 color: rgb(calc(var(--color-accent-r) + 1) var(--color-accent-g) var(--color-accent-b))',
    'sample.css:10 color: color-mix(in srgb, var(--color-accent) 20%, var(--color-white))',
  ]);
  assert.deepEqual(
    inspectVue(
      'Sample.vue',
      `<template><p /></template>
    <style scoped>
      p { border-color: var(--color-border-rest, orange) }
    </style>`,
      [],
    ),
    ['Sample.vue:3 border-color: orange'],
  );
});
