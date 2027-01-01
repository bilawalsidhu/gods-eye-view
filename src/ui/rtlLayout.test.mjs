// Right-to-left layout pins: chrome that mirrors in Arabic must mirror on
// both sides of a pair, or one half lands on the other or off the screen.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sheet = (name) =>
  readFileSync(new URL(`./styles/${name}`, import.meta.url), 'utf8');

/** The declarations of the first standalone rule whose selector is exactly `selector`. */
function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  for (const match of css.matchAll(pattern)) {
    const before = css.slice(0, match.index).trimEnd();
    if (!before.endsWith(',')) return match[1];
  }
  assert.fail(`no rule for ${selector}`);
}

test('the panel rails stay on the outer side of their stacks in right-to-left', () => {
  const layers = sheet('layers.css');
  // Each rail is placed by its screen-side edge; a physical side would put
  // it over the panels once the stacks swap sides.
  const left = ruleBody(layers, '.gev-panel-rail--left');
  assert.match(
    left,
    /inset-inline-start: calc\(-1 \* var\(--panel-rail-clearance\)\);/,
  );
  assert.doesNotMatch(left, /(?:^|\s)(?:left|right):/);
  const right = ruleBody(layers, '.gev-panel-rail--right');
  assert.match(
    right,
    /inset-inline-end: calc\(-1 \* var\(--panel-rail-clearance\)\);/,
  );
  assert.doesNotMatch(right, /(?:^|\s)(?:left|right):/);
  // Their tips open toward the middle of the screen.
  const kit = sheet('kit.css');
  assert.match(
    ruleBody(kit, '.ui-tooltip__tip--right'),
    /inset-inline-start: calc\(100% \+ 10px\);/,
  );
  assert.match(
    ruleBody(kit, '.ui-tooltip__tip--left'),
    /inset-inline-end: calc\(100% \+ 10px\);/,
  );
});

test('phone top-bar actions mirror with the logo', () => {
  const mobile = sheet('mobile-shell.css');
  const actions = ruleBody(mobile, 'body.mobile-shell #top-center-actions');
  assert.match(actions, /inset-inline-start: auto;/);
  assert.match(
    actions,
    /inset-inline-end: calc\(var\(--mobile-inline-end-inset\) \+ 12px\);/,
  );
  assert.doesNotMatch(actions, /(?:^|\s)right:/);
  const corner = ruleBody(mobile, 'body.mobile-shell #corner-actions');
  assert.match(
    corner,
    /inset-inline-end: calc\(var\(--mobile-inline-end-inset\) \+ 12px\);/,
  );
  assert.doesNotMatch(corner, /(?:^|\s)right:/);
  // A landscape notch is on the left or right: start and end follow it.
  assert.match(
    ruleBody(mobile, 'body.mobile-shell:dir(rtl)'),
    /--mobile-inline-start-inset: var\(--mobile-right-inset\);\s*--mobile-inline-end-inset: var\(--mobile-left-inset\);/,
  );
});

test('position counters read as a number pair in right-to-left', () => {
  const counters =
    /html\[dir='rtl'\]\s*:is\(([^)]*\[data-role='beat-index'\][^)]*)\)\s*\{([^}]*)\}/.exec(
      sheet('rtl.css'),
    );
  assert.ok(counters, 'no left-to-right counter rule in rtl.css');
  assert.match(counters[1], /#cockpit-brief-position/);
  assert.match(counters[2], /direction: ltr;/);
});

test('names and sizes in the Areas list and the outline bar keep their own order in right-to-left', () => {
  const rule =
    /html\[dir='rtl'\]\s*:is\(([^)]*\.areas-row__name[^)]*)\)\s*\{([^}]*)\}/.exec(
      sheet('rtl.css'),
    );
  assert.ok(rule, 'no rule for the names in the Areas list in rtl.css');
  for (const name of [
    '.areas-row__size',
    '.areas-group__title',
    '.gev-anno-hud-label',
  ])
    assert.ok(rule[1].includes(name), name);
  assert.match(rule[2], /unicode-bidi: plaintext;/);
  assert.match(
    ruleBody(
      sheet('rtl.css'),
      "html[dir='rtl'] .areas-group__fold .areas-group__title",
    ),
    /text-align: right;/,
  );
});

test('the texts of a result card stand at the side of the page, whatever their own direction', () => {
  // A start value would follow each text's own dir, and only wrapped texts show it.
  assert.match(
    ruleBody(sheet('ai-chat.css'), '.gev-chat-result'),
    /text-align: left;/,
  );
  assert.match(
    ruleBody(sheet('voice-card.css'), '.gev-voice-card-result'),
    /text-align: left;/,
  );
  assert.match(
    ruleBody(
      sheet('rtl.css'),
      "html[dir='rtl'] :is(.gev-chat-result, .gev-voice-card-result)",
    ),
    /text-align: right;/,
  );
});

test('select chevrons and legend ranges follow the field and the ramp in right-to-left', () => {
  const field = sheet('form-field.css');
  assert.match(ruleBody(field, '.ui-select'), /padding-inline-end: 24px;/);
  assert.match(
    ruleBody(field, '.ui-select--small'),
    /padding-inline: 6px 20px;/,
  );
  // No dropdown sets its own padding, so the chevron's room is the kit's.
  for (const [name, selector] of [
    ['radio.css', '.sdr-gain-row select'],
    ['voice-card.css', '#gev-voice-timeout-select'],
  ])
    assert.doesNotMatch(ruleBody(sheet(name), selector), /padding/);
  const rtl = sheet('rtl.css');
  assert.match(
    ruleBody(rtl, "html[dir='rtl'] .ui-select"),
    /background-position: left 8px center;/,
  );
  assert.match(
    ruleBody(rtl, "html[dir='rtl'] .ui-select--small"),
    /background-position: left 6px center;/,
  );
  assert.match(
    ruleBody(rtl, "html[dir='rtl'] .rail-card-scale"),
    /direction: ltr;/,
  );
});

test('Radio and camera controls in Context keep their sense in right-to-left', () => {
  const rtl = sheet('rtl.css');
  // The local receiver's seek pair keeps down on the left, as the SDR card's.
  assert.match(
    rtl,
    /html\[dir='rtl'\] :is\(\.sdr-seek-row, \.radio-stations__seek, \.radio-tuner\) \{\s*direction: ltr;/,
  );
  const player = readFileSync(
    new URL('./views/panels/LocalReceiverPlayer.vue', import.meta.url),
    'utf8',
  );
  assert.match(
    player,
    /<span class="radio-stations__seek"[^>]*>\s*<UiButton[^>]*seekSdr', -1\)[\s\S]*?seekSdr', 1\)/,
  );
  // A row's Previous and Next chevrons point the other way.
  assert.match(
    rtl,
    /\.data-toggle-chip:is\(\s*\[data-chip-icon='chevron_left'\],\s*\[data-chip-icon='chevron_right'\]\s*\)\s*\.ui-icon \{\s*transform: scaleX\(-1\);/,
  );
  const chips = readFileSync(
    new URL('./rail/RailChips.vue', import.meta.url),
    'utf8',
  );
  assert.match(chips, /:data-chip-icon="chip\.icon \|\| undefined"/);
  // So do the radio player's Previous and Next skip glyphs.
  assert.match(
    rtl,
    /\.radio-mini__controls\s*:is\(\[data-chip-icon='skip_previous'\], \[data-chip-icon='skip_next'\]\)\s*\.ui-icon \{\s*transform: scaleX\(-1\);/,
  );
  const mini = readFileSync(
    new URL('./views/panels/RadioMiniPlayer.vue', import.meta.url),
    'utf8',
  );
  assert.match(mini, /data-chip-icon="skip_previous"[^>]*@click="step\(-1\)"/);
  assert.match(mini, /data-chip-icon="skip_next"[^>]*@click="step\(1\)"/);
  // A camera card's expand button sits at the end, clear of the paused chip
  // at the start.
  const card = sheet('entity-card.css');
  const expand = ruleBody(card, '.cctv-preview__expand');
  assert.match(expand, /inset-inline-end: 6px;/);
  assert.doesNotMatch(expand, /(^|\s)(left|right):/);
  assert.match(ruleBody(card, '.paused-chip'), /inset-inline-start:/);
});

test('a Data Layers row slider keeps its ticks over their values in right-to-left', () => {
  // The ticks sit at a physical left: --at; a native range runs right to
  // left under dir=rtl, so both run left to right instead.
  assert.match(
    ruleBody(sheet('radio.css'), '.data-toggle-slider-tick'),
    /(?:^|\s)left: var\(--at\);/,
  );
  assert.match(
    sheet('rtl.css'),
    /html\[dir='rtl'\]\s+\.data-toggle-slider\s+:is\(\.data-toggle-slider-input, \.data-toggle-slider-ticks\) \{\s*direction: ltr;\s*\}/,
  );
});

test("the back arrows of 'All runs' and 'All areas' point back in right-to-left", () => {
  const css = sheet('entity-card.css');
  assert.match(
    css,
    /:root\[dir='rtl'\]\s+:is\(\.run-detail__back, \.area-page__back\)\s+\.material-symbols-outlined\s*\{\s*transform: scaleX\(-1\);/,
  );
});

test('a long result row name is cut at its own end, whichever way the page reads', () => {
  // The ellipsis goes to the end side of the box that is cut: the <bdi> takes
  // the name's direction, the label around it takes the page's.
  const name = ruleBody(sheet('voice-card.css'), '.gev-result-row-label > bdi');
  assert.match(name, /display: block;/);
  assert.match(name, /width: fit-content;/);
  assert.match(name, /max-width: 100%;/);
  assert.match(name, /overflow: hidden;/);
  assert.match(name, /text-overflow: ellipsis;/);
});
