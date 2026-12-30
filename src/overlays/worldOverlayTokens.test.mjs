import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DETECTION_THEME_MAP,
  NATIVE_CARD_STYLE,
  NATIVE_CARD_THEME_PLATES,
  mixColorTowardWhite,
  nativeCardPlateForTheme,
  normalizeOverlayColor,
  resolveOverlayThemeKey,
} from './worldOverlayTokens.js';
import { TRANSIT_TIER_KEYS } from '../data/transitPresetStyle.js';

test('every detection theme carries a distinct bracket colour for every transit mode', () => {
  // The detection canvas composites above the post-FX chain, so these are
  // literal screen colours in every preset — the mode signal the sprites
  // lose under NVG and FLIR. A missing key would silently fall back to the
  // theme's line colour and every mode would bracket alike.
  for (const [name, theme] of Object.entries(DETECTION_THEME_MAP)) {
    const seen = new Set();
    for (const key of TRANSIT_TIER_KEYS) {
      const colour = theme.tiers?.[key];
      assert.match(colour || '', /^#[0-9a-f]{6}$/i, `${name} ${key}`);
      if (key !== 'transit_unknown') seen.add(colour.toLowerCase());
    }
    assert.equal(
      seen.size,
      TRANSIT_TIER_KEYS.length - 1,
      `${name}: the five real modes differ`,
    );
  }
});

test('native card tokens expose Cockpit Glass geometry and 0.84 themed plates across all presets', () => {
  assert.equal(NATIVE_CARD_STYLE.radius, 2);
  assert.equal(NATIVE_CARD_STYLE.plateAlpha, 0.84);
  assert.equal(NATIVE_CARD_STYLE.borderColor, '#e8f4ff');
  assert.equal(NATIVE_CARD_STYLE.borderAlpha, 0.18);
  assert.equal(NATIVE_CARD_STYLE.borderWidth, 0.85);
  assert.equal(NATIVE_CARD_STYLE.padX, 8);
  assert.equal(NATIVE_CARD_STYLE.padY, 6);
  assert.equal(NATIVE_CARD_STYLE.minWidth, 132);
  assert.equal(NATIVE_CARD_STYLE.maxWidth, 236);
  assert.equal(NATIVE_CARD_STYLE.lineHeight, 14);
  assert.equal(NATIVE_CARD_STYLE.tickGapPx, 10);
  assert.equal(NATIVE_CARD_STYLE.morphDurationMs, 160);
  assert.equal(NATIVE_CARD_STYLE.detailFadeStartMs, 80);
  assert.equal(NATIVE_CARD_STYLE.detailFadeEndMs, 200);

  for (const [alias, expectedKey] of [
    ['normal', '_default'],
    ['satellite', '_default'],
    ['crt', 'retro'],
    ['retro', 'retro'],
    ['nvg', 'surveillance'],
    ['surveillance', 'surveillance'],
    ['flir', 'thermal'],
    ['thermal', 'thermal'],
    ['noir', 'noir'],
  ]) {
    assert.equal(resolveOverlayThemeKey(alias), expectedKey, alias);
    const plate = nativeCardPlateForTheme(alias);
    assert.equal(plate, NATIVE_CARD_THEME_PLATES[expectedKey]);
    assert.match(plate, /^rgba\(\d+, \d+, \d+, 0\.84\)$/);
  }
});

test('normalizeOverlayColor and mixColorTowardWhite support hex, rgb triplets, and rgb()', () => {
  assert.equal(normalizeOverlayColor('224, 82, 82'), 'rgb(224, 82, 82)');
  assert.equal(normalizeOverlayColor('#39d0ff'), '#39d0ff');
  assert.equal(normalizeOverlayColor(''), '#6be8ff');

  assert.equal(mixColorTowardWhite('#000000', 0.5), 'rgb(128, 128, 128)');
  assert.equal(mixColorTowardWhite('224, 82, 82', 0.28), 'rgb(233, 130, 130)');
  assert.equal(mixColorTowardWhite('#39d0ff', 0.28), 'rgb(112, 221, 255)');
  assert.equal(
    mixColorTowardWhite('rgb(100, 150, 200)', 0),
    'rgb(100, 150, 200)',
  );
});

const MAP_CARDS = readFileSync(
  new URL('../ui/styles/map-cards.css', import.meta.url),
  'utf8',
);
const [[, PROPERTIES], ...THEMES] = [
  ...MAP_CARDS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  ),
].map(([, selector, body]) => [
  selector.trim(),
  new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
      name,
      value.trim(),
    ]),
  ),
]);

/** The tokens as a page with these custom properties loads them. */
async function tokensWith(properties, page) {
  const before = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = { documentElement: {} };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (name) => properties.get(name) ?? '',
  });
  try {
    return await import(`./worldOverlayTokens.js?${page}`);
  } finally {
    Object.assign(globalThis, before);
  }
}

const STYLES = [
  'WORLD_OVERLAY_STYLE',
  'NEWS_CARD_FONTS',
  'CCTV_THUMBNAIL_STYLE',
  'NATIVE_CARD_STYLE',
  'DETECTION_THEME_MAP',
  'NATIVE_CARD_THEME_PLATES',
  'DETECTION_STYLE',
];
const words = (value) => JSON.stringify(value).toLowerCase();

test('the sheet and the defaults without it draw the same cards', async () => {
  const bare = await tokensWith(new Map(), 'bare');
  const page = await tokensWith(PROPERTIES, 'page');
  for (const name of STYLES)
    assert.equal(
      words(page[name]).replaceAll("'", '\\"'),
      words(bare[name]),
      name,
    );
});

test('every property of the sheet changes a card, and none a sensor view', async () => {
  const bare = await tokensWith(PROPERTIES, 'plain');
  const drawn = (tokens) => words(STYLES.map((name) => tokens[name]));
  for (const name of PROPERTIES.keys()) {
    const value = name.endsWith('-rgb')
      ? '1 2 3'
      : name.endsWith('-radius')
        ? '7px'
        : 'Themed';
    const themed = await tokensWith(new Map(PROPERTIES).set(name, value), name);
    assert.notEqual(drawn(themed), drawn(bare), name);
    for (const view of ['retro', 'surveillance', 'thermal'])
      assert.deepEqual(
        themed.DETECTION_THEME_MAP[view],
        bare.DETECTION_THEME_MAP[view],
      );
  }
});

test('a value the canvas could not use keeps the default', async () => {
  const tokens = await tokensWith(
    new Map([
      ['--map-accent-rgb', 'tomato'],
      ['--map-bracket-rgb', '300 1 1'],
      ['--map-card-radius', '1rem'],
    ]),
    'broken',
  );
  assert.equal(tokens.WORLD_OVERLAY_STYLE.accent, '#6be8ff');
  assert.equal(tokens.WORLD_OVERLAY_STYLE.radius, 4);
  assert.match(tokens.DETECTION_THEME_MAP._default.line, /\(0, 244, 255,/);
});

test('a page that changes theme keeps the same objects, with its values', async (t) => {
  const page = new Map(PROPERTIES);
  const before = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
  };
  t.after(() => Object.assign(globalThis, before));
  globalThis.document = { documentElement: {} };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (name) => page.get(name) ?? '',
  });
  const tokens = await import('./worldOverlayTokens.js?switch');
  const card = tokens.WORLD_OVERLAY_STYLE;
  const plate = tokens.NATIVE_CARD_THEME_PLATES._default;
  const old = card.accent;
  let copied = [];
  const off = tokens.onOverlayLook((renewed) => {
    copied = [renewed(old), renewed('#123456')];
  });

  page.set('--map-accent-rgb', '1 2 3').set('--map-glass-rgb', '4 5 6');
  tokens.refreshOverlayLook();
  assert.equal(tokens.WORLD_OVERLAY_STYLE, card);
  assert.equal(card.accent, '#010203');
  assert.deepEqual(copied, ['#010203', '#123456']);
  assert.match(tokens.NATIVE_CARD_THEME_PLATES._default, /^rgba\(4, 5, 6, /);
  assert.match(tokens.GLASS_CALLOUT_THEME_PLATES._default, /^rgba\(4, 5, 6, /);

  off();
  page.set('--map-accent-rgb', PROPERTIES.get('--map-accent-rgb'));
  page.set('--map-glass-rgb', PROPERTIES.get('--map-glass-rgb'));
  tokens.refreshOverlayLook();
  assert.equal(card.accent, old);
  assert.equal(tokens.NATIVE_CARD_THEME_PLATES._default, plate);
  assert.equal(copied[0], '#010203', 'no call after off()');
});

test("a card value copied under any theme comes back as the page's own", async (t) => {
  let page = PROPERTIES;
  const before = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
  };
  t.after(() => Object.assign(globalThis, before));
  globalThis.document = { documentElement: {} };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (name) => page.get(name) ?? '',
  });
  const tokens = await import('./worldOverlayTokens.js?return');
  const accent = tokens.WORLD_OVERLAY_STYLE.accent;
  // The page's own mark, which a layer also has as its data's colour.
  const data = tokens.WORLD_OVERLAY_STYLE.mark;
  let held = [accent, data];
  t.after(
    tokens.onOverlayLook((renewed) => {
      held = held.map(renewed);
    }),
  );
  for (const [selector, properties] of THEMES) {
    page = new Map([...PROPERTIES, ...properties]);
    tokens.refreshOverlayLook();
    assert.deepEqual(held, [tokens.WORLD_OVERLAY_STYLE.accent, data], selector);
  }
  page = PROPERTIES;
  tokens.refreshOverlayLook();
  assert.deepEqual(held, [accent, data]);
});

test('a theme changes only what the sheet has, in a form the canvas takes', () => {
  for (const [selector, properties] of THEMES) {
    assert.match(selector, /^:root\[data-theme='[\w-]+'\]$/);
    for (const [name, value] of properties) {
      assert.ok(PROPERTIES.has(name), `${selector} ${name}`);
      if (name.endsWith('-rgb'))
        assert.ok(
          /^\d+ \d+ \d+$/.test(value) &&
            value.split(' ').every((one) => one <= 255),
          `${selector} ${name}: ${value}`,
        );
      if (name.endsWith('-radius')) assert.match(value, /^\d+px$/);
    }
  }
});
