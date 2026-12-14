// Layout rules written for long translations must not change the English
// rendering: every rule checked here has no `html:not([lang='en'])` guard,
// so it applies to English too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = (name) => readFileSync(join(here, name), 'utf8');

/** Declarations of every rule whose (unguarded) selector list is `selector`. */
function unguardedRules(source, selector) {
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const want = norm(selector);
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(source))) {
    // The captured "selector" may carry the tail of a preceding block
    // (comments, an @media prelude); keep what follows the last `}` or `*/`.
    const raw = m[1].split(/\*\/|\}/).pop();
    const sel = norm(raw);
    if (sel === want && !sel.includes("html:not([lang='en'])")) out.push(m[2]);
  }
  return out;
}

function declaration(block, prop) {
  const m = block.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].replace(/\s+/g, ' ').trim() : undefined;
}

test('the layer toggle keeps one width (38px); its status is a chip beside it', () => {
  // The toggle only reads ON or OFF, so a status word never widens it.
  const [toggle] = unguardedRules(css('toggle.css'), '.ui-toggle');
  assert.ok(toggle);
  assert.equal(declaration(toggle, 'min-width'), '38px');
  const [status] = unguardedRules(css('radio.css'), '.data-toggle-status');
  assert.ok(status);
  assert.equal(declaration(status, 'white-space'), 'nowrap');
});

test('Directions steps keep one line with an ellipsis in English', () => {
  const [rule] = unguardedRules(css('radio.css'), '.data-row-list-text');
  assert.ok(rule);
  assert.equal(declaration(rule, 'white-space'), 'nowrap');
  assert.equal(declaration(rule, 'text-overflow'), 'ellipsis');
});

test('layer icons sit in a fixed box in English too, so every name starts at one x', () => {
  const [rule] = unguardedRules(
    css('radio.css'),
    '.data-toggle-left .data-icon',
  );
  assert.ok(rule);
  assert.equal(declaration(rule, 'width'), '18px');
  assert.equal(declaration(rule, 'flex'), 'none');
});

test('count-line layout is not reachable from an unguarded selector', () => {
  const source = css('radio.css');
  assert.equal(
    unguardedRules(source, '.data-toggle-row--count-line .data-count').length,
    0,
  );
});

test('cockpit number separators keep the English cell width', () => {
  assert.equal(
    unguardedRules(css('cockpit.css'), '.cockpit-roll-token.is-separator')
      .length,
    0,
  );
});

test('Bhote Koshi callout keeps its English footer layout', () => {
  const source = css('bhote-koshi.css');
  const [strong] = unguardedRules(
    source,
    '.bhote-embedded-callout footer strong',
  );
  assert.equal(declaration(strong, 'white-space'), 'nowrap');
  const [link] = unguardedRules(source, '.bhote-embedded-callout footer a');
  assert.equal(declaration(link, 'grid-row'), '1 / span 2');
});

test('SCENES actions stay on one line in English', () => {
  assert.equal(
    unguardedRules(css('scenes.css'), '#scene-panel .scene-controls .scene-btn')
      .length,
    0,
  );
  const [select] = unguardedRules(css('scenes.css'), '#scene-select');
  assert.equal(declaration(select, 'white-space'), undefined);
});

test('Display and parameter rows keep their English layout', () => {
  const source = css('controls.css');
  assert.equal(
    unguardedRules(source, '.pp-slider-row > .pp-slider-mini-label').length,
    0,
  );
  assert.equal(unguardedRules(source, '#param-sliders').length, 0);
  const [row] = unguardedRules(source, '.param-slider-row');
  assert.equal(declaration(row, 'display'), 'flex');
});

test('rail setting rows keep the 56px English label column', () => {
  const source = css('weather.css');
  assert.equal(unguardedRules(source, '.rail-card-settings').length, 0);
  const [row] = unguardedRules(source, '.rail-card-setting');
  assert.equal(
    declaration(row, 'grid-template-columns'),
    '56px minmax(0, 1fr)',
  );
});

test('cockpit brief cycle uses the kit size in every language', () => {
  const source = css('cockpit.css');
  assert.equal(unguardedRules(source, '#cockpit-brief-auto').length, 0);
  assert.equal(unguardedRules(source, '.cockpit-brief-actions > *').length, 0);
});

test('the count-line class is set only outside English', async () => {
  const { setLocale } = await import('../../i18n/index.js');
  const { presentLayerCount } = await import('../layerPanel.js');
  const classes = () =>
    presentLayerCount({ countLabel: '693 nearby · 93 on screen' }).countLine;
  try {
    setLocale('en');
    assert.equal(classes(), false);
    setLocale('es');
    assert.equal(classes(), true);
  } finally {
    setLocale('en');
  }
});

test('Recent Imagery readout keeps its English layout', () => {
  const source = css('recent-imagery.css');
  const one = (selector) => {
    const rules = unguardedRules(source, selector);
    assert.equal(rules.length, 1, selector);
    return rules[0];
  };
  // The SHOW chip shares its row with the reserved B half.
  assert.equal(
    unguardedRules(
      source,
      ".recent-imagery-readout:not([data-mode='ab']) .ri-card-chips .ri-chip[data-slot='a']",
    ).length,
    0,
  );
  assert.equal(
    unguardedRules(
      source,
      ".recent-imagery-readout:not([data-mode='ab']) .ri-card-chips .ri-chip[data-slot='b']",
    ).length,
    0,
  );
  // Slot rows: their own fixed 44px tag column, no subgrid.
  const selections = unguardedRules(
    source,
    '.recent-imagery-readout .ri-selection',
  );
  assert.equal(selections.length, 2);
  const [selection, touch] = selections;
  assert.equal(declaration(selection, '--slot-height'), '24px');
  assert.equal(declaration(touch, '--slot-height'), 'var(--tap-area-roomy)');
  assert.match(
    source,
    /@media \(pointer: coarse\)\s*\{\s*\.recent-imagery-readout \.ri-selection\s*\{\s*--slot-height: var\(--tap-area-roomy\)/,
  );
  assert.equal(declaration(selection, 'grid-template-columns'), undefined);
  assert.equal(declaration(selection, 'column-gap'), undefined);
  assert.equal(
    declaration(one('.recent-imagery-readout .ri-mode'), 'grid-column'),
    undefined,
  );
  const slot = one('.recent-imagery-readout .ri-slot');
  assert.equal(
    declaration(slot, 'grid-template-columns'),
    '44px minmax(0, 1fr) 24px',
  );
  assert.equal(declaration(slot, 'grid-column'), undefined);
  assert.equal(declaration(slot, 'min-height'), 'var(--slot-height)');
  assert.equal(
    declaration(one('.recent-imagery-readout .ri-slot-tag'), 'padding'),
    undefined,
  );
  // Opacity / SWAP / export row: fixed English columns.
  assert.equal(
    declaration(
      one('.recent-imagery-readout .ri-controls'),
      'grid-template-columns',
    ),
    '76px minmax(0, 1fr) 40px 128px',
  );
  const label = one('.recent-imagery-readout .ri-opacity-label');
  assert.equal(declaration(label, 'flex-wrap'), undefined);
  assert.equal(declaration(label, 'gap'), '4px');
  assert.equal(declaration(label, 'line-height'), undefined);
  const swap = one('.recent-imagery-readout .ri-swap');
  assert.equal(declaration(swap, 'width'), '40px');
  assert.equal(declaration(swap, 'min-width'), undefined);
});

test('CCTV control buttons stay on one line in English', () => {
  assert.equal(
    unguardedRules(css('cctv.css'), '.cctv-controls .scene-btn').length,
    0,
  );
});
