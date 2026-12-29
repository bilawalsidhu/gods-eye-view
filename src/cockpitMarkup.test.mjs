import { renderApplicationHtml } from './testSupport/applicationHtml.mjs';
import { readStylesheet } from './testSupport/readStylesheet.mjs';
import { createVisionState } from './ui/cockpitInstrumentState.js';
import { COCKPIT_VISION_MODES } from './cockpitVisionPolicy.js';
import { createBriefState } from './ui/cockpitBriefPages.js';
import { publishBriefView, setBriefAutoRotate } from './ui/cockpitBriefing.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const html = await renderApplicationHtml(
  fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'),
);
const css = readStylesheet(path.join(ROOT, 'style.css'));

test('Cockpit has one reset action beside its bottom exit path', () => {
  assert.doesNotMatch(html, /id="cockpit-quick-entry"/);
  assert.doesNotMatch(html, /id="cockpit-exit"/);
  // The exit button's attributes, in whatever order the button renders them.
  const exit = html.match(
    /<button\b(?=[^>]*\sid="map-view-switch")([^>]*)>([\s\S]*?)<\/button>/,
  );
  assert.ok(exit, 'Cockpit exit is missing');
  assert.match(exit[1], /\saria-label="Exit cockpit view"/);
  assert.match(exit[1], /\saria-keyshortcuts="Escape"/);
  assert.match(exit[2], /close_fullscreen[\s\S]*?EXIT COCKPIT/);
  const topCenterActions = html.match(
    /<nav id="top-center-actions"[\s\S]*?<\/nav>/,
  );
  assert.ok(topCenterActions, 'Top-center globe actions are missing');
  assert.match(
    topCenterActions[0],
    /id="clear-selected-layers"[\s\S]*?id="share-btn"[\s\S]*?id="tilt-map-view"[\s\S]*?id="north-up-view"[\s\S]*?id="reset-globe-view"/,
  );
  assert.equal(
    (html.match(/id="clear-selected-layers"/g) || []).length,
    1,
    'Clear Layers must have one DOM owner',
  );
  assert.equal(
    (html.match(/id="reset-globe-view"/g) || []).length,
    1,
    'Reset Globe must have one DOM owner',
  );
  assert.equal(
    (html.match(/id="cockpit-reset-globe"/g) || []).length,
    1,
    'Cockpit Reset must have one DOM owner',
  );
  const viewSwitcher = html.match(/<nav id="view-switcher"[\s\S]*?<\/nav>/);
  assert.ok(viewSwitcher, 'View switcher is missing');
  assert.doesNotMatch(
    viewSwitcher[0],
    /id="reset-globe-view"/,
    'map-only reset must stay outside Cockpit',
  );
  // The reset button's attributes, in whatever order the button renders them.
  const reset = viewSwitcher[0].match(
    /<button\b(?=[^>]*\sid="cockpit-reset-globe")([^>]*)>([\s\S]*?)<\/button>/,
  );
  assert.ok(reset, 'Cockpit Reset is missing from the view switcher');
  assert.match(reset[1], /\stype="button"/);
  assert.match(reset[1], /\saria-label="Reset cockpit to full globe view"/);
  assert.match(reset[1], /\shidden(?=[\s>=]|$)/);
  assert.match(reset[2], /public[\s\S]*?RESET/);
  assert.ok(
    viewSwitcher[0].indexOf('id="map-view-switch"') > reset.index,
    'Cockpit Reset must sit before the exit button',
  );
});

test('Cockpit heading tape leaves the bottom exit row unobstructed', () => {
  const compass = html.match(
    /<div class="cockpit-compass"[\s\S]*?<div class="cockpit-position-readout">/,
  );
  assert.ok(compass, 'Cockpit compass markup is missing');
  assert.match(compass[0], /id="cockpit-speed-value"/);
  assert.match(compass[0], /id="cockpit-heading-value"/);
  assert.match(compass[0], /id="cockpit-altitude-value"/);
  assert.match(compass[0], /id="cockpit-compass-tape"/);
  assert.doesNotMatch(html, /cockpit-compass-label|>TRACK<\/span>/);
});

test('each Cockpit vision mode lights one look tile, and the HUD has no switcher of its own', () => {
  assert.deepEqual(
    COCKPIT_VISION_MODES.map((mode) => createVisionState(mode).style),
    ['normal', 'thermal', 'surveillance', 'retro', 'noir', 'anime'],
  );
  assert.doesNotMatch(html, /cockpit-vision-/);
  // The look tiles go first in Cockpit's Visual panel.
  assert.match(
    html,
    /id="cockpit-display-panel"[^>]*>\s*<div[^>]*data-cockpit-display-slot="look"/,
  );
});

test('Cockpit owns a focused shared Display portal and compact Radio controls', () => {
  assert.match(
    html,
    /id="cockpit-display-toggle-btn"[^>]*aria-controls="cockpit-display-panel"/,
  );
  assert.match(
    html,
    /id="cockpit-display-toggle-btn"[^>]*><span class="ui-icon material-symbols-outlined"[^>]*>arrow_left<\/span><\/button>/,
  );
  assert.match(
    html,
    /data-cockpit-launcher="display"[\s\S]*?id="cockpit-display-toggle-btn"/,
  );
  assert.match(html, /data-cockpit-display-slot="hud"/);
  assert.match(
    html,
    /data-cockpit-display-slot="parameters"[\s\S]*?data-cockpit-display-slot="detection"[\s\S]*?data-cockpit-display-slot="models3d"/,
  );
  assert.doesNotMatch(html, /data-cockpit-display-slot="presets"/);
  assert.match(
    html,
    /<button\b(?=[^>]*\bid="clear-selected-layers")[^>]*aria-label="Clear selected data layers"/,
  );
  assert.match(
    html,
    /<button\b(?=[^>]*\bid="reset-globe-view")[^>]*aria-label="Reset to full globe view"/,
  );
  assert.equal(
    (html.match(/id="hud-toggle"/g) || []).length,
    1,
    'HUD control must have one stateful DOM owner',
  );
  assert.equal(
    (html.match(/id="detection-toggle"/g) || []).length,
    1,
    'Detection control must have one stateful DOM owner',
  );
  assert.equal(
    (html.match(/id="models3d-toggle"/g) || []).length,
    1,
    '3D control must have one stateful DOM owner',
  );
  assert.doesNotMatch(html, /id="cockpit-(?:hud|detection|models3d)-toggle"/);
  assert.match(
    html,
    /id="cockpit-radio-toggle-btn"[^>]*aria-controls="cockpit-radio-panel"/,
  );
  assert.match(
    html,
    /id="cockpit-radio-toggle-btn"[^>]*><span class="ui-icon material-symbols-outlined"[^>]*>arrow_left<\/span><\/button>/,
  );
  assert.match(
    html,
    /data-cockpit-launcher="radio"[\s\S]*?id="cockpit-radio-toggle-btn"/,
  );
  const cockpitRadio = html.match(
    /id="cockpit-radio-panel"[\s\S]*?<\/div>\s*<\/div>\s*<div class="cockpit-utility-rail/,
  );
  assert.ok(cockpitRadio, 'Cockpit compact Radio controls are missing');
  assert.doesNotMatch(cockpitRadio[0], /radio-filter|radio-tuner/);
  assert.doesNotMatch(
    html,
    /id="stack-panel"/,
    'the retired Map Stack panel must not remain in Cockpit layout',
  );
});

test('Visual orders Parameters below Detection, 3D below them, and Clean UI above the Effects', () => {
  const display = html.match(/id="pp-toggles"[\s\S]*?id="clean-view-exit"/);
  assert.ok(display, 'Display markup is missing');
  assert.match(
    display[0],
    /id="detection-toggle"[\s\S]*?id="param-slider-panel"[\s\S]*?id="models3d-toggle"[\s\S]*?id="scope-toggle"[\s\S]*?id="clean-view-toggle"[\s\S]*?class="pp-section-heading">Effects<[\s\S]*?id="celestial-toggle"/,
  );
  assert.equal(
    (html.match(/id="param-slider-panel"/g) || []).length,
    1,
    'Parameters must have one DOM owner',
  );
  // The markup places Parameters below Detection; nothing re-homes it.
  assert.match(
    html,
    /id="detection-toggle"[\s\S]*?id="param-slider-panel"[\s\S]*?id="models3d-toggle"/,
  );
});

test('Cockpit Display portals shared HUD, Detection, Parameters, and 3D controls', () => {
  assert.equal((html.match(/class="visual-presets"/g) || []).length, 1);
  assert.equal((html.match(/id="param-slider-panel"/g) || []).length, 1);
  assert.match(
    html,
    /data-cockpit-display-slot="parameters"[\s\S]*?data-cockpit-display-slot="detection"[\s\S]*?data-cockpit-display-slot="models3d"/,
  );
});

test('cockpit route direction uses self-contained vector artwork, not a font ligature', () => {
  const match = html.match(/<div id="cockpit-route-direction"[\s\S]*?<\/div>/);
  assert.ok(match, 'cockpit route-direction markup is missing');
  assert.match(match[0], /<svg class="cockpit-route-chevron"/);
  assert.match(match[0], /<path d="[^"]+"/);
  assert.doesNotMatch(match[0], />navigation</);
  assert.doesNotMatch(match[0], /material-icons-round/);
});

test('cockpit weather control is off before JavaScript restores an explicit opt-in', () => {
  const match = html.match(
    /<button[^>]*\sid="cockpit-weather-toggle"[\s\S]*?<\/button>/,
  );
  assert.ok(match, 'cockpit weather toggle markup is missing');
  assert.match(match[0], /aria-label="Cockpit weather effects"/);
  assert.match(match[0], /aria-pressed="false"/);
  // The kit toggle: it reads OFF and nothing else.
  assert.match(match[0], /class="[^"]*\bui-toggle\b[^"]*"/);
  assert.match(match[0], />OFF<\/button>$/);
});

test('cockpit summary presents the focused item as Contact', () => {
  const match = html.match(/<aside id="cockpit-context"[\s\S]*?<\/aside>/);
  assert.ok(match, 'cockpit Contact summary is missing');
  assert.match(match[0], /aria-label="Contact cockpit summary"/);
  assert.match(
    match[0],
    /class="cockpit-card-kicker cockpit-context-kicker">CONTACT</,
  );
  assert.match(match[0], /aria-label="Contact navigation"/);
  assert.match(
    match[0],
    /aria-label="Previous — prior visited contact in the 250 km window"/,
  );
  assert.match(
    match[0],
    /aria-label="Next — nearest unvisited contact in the 250 km window"/,
  );
  assert.match(match[0], /aria-label="Collapse Contact panel"/);
  assert.doesNotMatch(match[0], />GLOBAL CONTEXT</);
});

test('Cockpit Contact navigation omits the redundant Focus camera action', () => {
  assert.match(html, /id="cockpit-context-previous"/);
  assert.match(html, /id="cockpit-context-next"/);
  assert.doesNotMatch(html, /id="cockpit-context-focus"/);
});

test('Global Context has no Contacts control, and Space Missions no panel of its own', () => {
  assert.match(html, /id="global-context-panel"/);
  assert.doesNotMatch(html, /id="global-context-flights-btn"/);
  assert.doesNotMatch(html, /id="global-context-missions-btn"/);
  // Space Missions' list is a tab in Context.
  assert.doesNotMatch(html, /id="space-missions-panel"/);
});

test('cockpit briefing cycle control names the setting separately from the state', () => {
  const match = html.match(
    /<button[^>]*\sid="cockpit-brief-auto"[\s\S]*?<\/button>/,
  );
  assert.ok(match, 'cockpit briefing cycle toggle is missing');
  assert.match(match[0], /aria-label="Automatic page cycling"/);
  assert.match(match[0], /role="switch"/);
  assert.match(match[0], /aria-checked="false"/);
  assert.match(
    match[0],
    /title="Cycle briefing pages automatically every 9 seconds \(Signals → News → Local\)\./,
  );

  // The controller presents the state and its help, the tooltip.
  const views = [];
  const owner = {
    brief: createBriefState(),
    publishBrief: (view) => views.push(view),
    publishBriefView,
    startBriefRotation() {},
    stopBriefRotation() {},
  };
  setBriefAutoRotate.call(owner, true);
  assert.equal(views.at(-1).autoRotate, true);
  assert.equal(views.at(-1).autoRotate, true);
  assert.match(views.at(-1).autoHelp, /^Stop automatic page cycling\./);
  setBriefAutoRotate.call(owner, false);
  assert.equal(views.at(-1).autoRotate, false);
  assert.match(views.at(-1).autoHelp, /^Cycle briefing pages automatically/);
});

test('Contact folded for one Cockpit left panel comes back only once neither is open', async () => {
  const { PanelChrome } = await import('./ui/panelChrome.js');
  const previous = globalThis.document;
  const panels = {};
  globalThis.document = { getElementById: (id) => panels[id] ?? null };
  const panel = (...classes) => ({
    classList: { contains: (name) => classes.includes(name) },
  });
  try {
    const otherOpen = (id) =>
      PanelChrome.prototype._otherCockpitLeftPanelOpen(id);
    panels['data-panel'] = panel('collapsed');
    assert.equal(
      otherOpen('utilities-panel'),
      false,
      'Data Layers closed: restore',
    );
    panels['data-panel'] = panel('collapsed', 'layout-auto-collapsed');
    assert.equal(
      otherOpen('utilities-panel'),
      true,
      'Data Layers comes back: keep Contact folded',
    );
    panels['data-panel'] = panel();
    assert.equal(
      otherOpen('utilities-panel'),
      true,
      'Data Layers open: keep it folded',
    );
  } finally {
    globalThis.document = previous;
  }
});

test('Cockpit hides the whole bottom-right corner row and the Stories entry', () => {
  // Power up, the language picker and the Stories button go together, as
  // the top row and the dock do; none is left half shown or pushed off screen.
  assert.match(
    css,
    /body\.cockpit-mode #corner-actions,[^{]*\{\s*display: none;\s*\}/,
  );
  assert.match(
    css,
    /body\.cockpit-mode #gev-stories \.gs-entry,\s*body\.cockpit-mode #gev-stories \.gs-pop\s*\{\s*display: none;\s*\}/,
  );
  assert.match(css, /body\.cockpit-mode #key-setup-chip,/);
  assert.doesNotMatch(
    css,
    /body\.cockpit-mode[^{,]*(?:#corner-actions|\.locale-picker|\.gs-entry)[^{,]*\{[^}]*display:\s*(?:flex|block|inline)/,
    'no cockpit rule brings part of the corner back',
  );
  assert.doesNotMatch(
    css,
    /bottom: max\(clamp\(22px, 4vh, 42px\), 3\.5rem\)/,
    'the readout no longer steps up for a picker the cockpit hides',
  );
});

test('the Cockpit keyboard hint and position readout clear the map credits', () => {
  const REM = 16;
  const CREDIT_HEIGHT_PX = 28;
  const CLEARANCE_PX = 8;
  // From 1200px the credit row sits on the bottom edge.
  const edgeCredit = css.match(
    /body:not\(\.ui-clean-view\):not\(\.recording-mode\) #cesium-credits,[\s\S]*?\{\s*right: auto;\s*bottom: ([\d.]+)rem;/,
  );
  assert.ok(edgeCredit, 'the bottom-edge credit row is where it was');
  const wide = css.match(
    /@media \(min-width: 1200px\) \{\s*body\.cockpit-mode :is\(\.cockpit-help, \.cockpit-position-readout\) \{\s*bottom: ([\d.]+)rem;\s*\}\s*\}/,
  );
  assert.ok(wide, 'the hint steps above the credit row from 1200px');
  const creditTop = Number(edgeCredit[1]) * REM + CREDIT_HEIGHT_PX;
  assert.ok(Number(wide[1]) * REM - creditTop >= CLEARANCE_PX);
  // Below 1200px the credits sit at 2vh + 5rem, over the hint's own place
  // (at most 42px up, two 12px lines tall) at every height the phone and
  // laptop sizes reach.
  assert.match(
    css,
    /@media \(max-width: 1199px\) \{\s*body:not\(\.ui-clean-view\):not\(\.recording-mode\) #cesium-credits,[\s\S]*?bottom: calc\(2vh \+ 5rem \+ var\(--world-timeline-lift, 0px\)\);/,
  );
  assert.match(css, /\.cockpit-help \{[^}]*bottom: clamp\(22px, 4vh, 42px\);/);
  for (const height of [500, 720, 844, 900]) {
    const creditBottom = 0.02 * height + 5 * REM;
    const hintTop = Math.min(42, Math.max(22, 0.04 * height)) + 2 * 12;
    assert.ok(creditBottom - hintTop >= CLEARANCE_PX, `at ${height}px tall`);
  }
});

test('Cockpit holds back routine loading lines but never a failure, retry or missing key', () => {
  // Routine states (loading, LOAD COMPLETE, acquiring) wait for Cockpit to
  // close: in orbit they sat under CURRENTLY OVER.
  assert.match(
    css,
    /body\.cockpit-mode\s*#global-loading-status:not\(\s*:is\(\s*\[data-state='error'\],\s*\[data-state='key-required'\],\s*\[data-state='retry'\],\s*\[data-state='last-known'\]\s*\)\s*\)\s*\{\s*display: none !important;\s*\}/,
  );
  // Nothing in Cockpit hides the line outright.
  assert.doesNotMatch(
    css,
    /body\.cockpit-mode[^{]*#global-loading-status(?![:\w-])[^{]*\{[^}]*display:\s*none/,
  );
  // What still shows sits over the Cockpit HUD (z-index 145), clears the
  // aircraft roll arc, and in orbit sits below CURRENTLY OVER rather than on it.
  const cockpitRule = css.match(
    /body\.cockpit-mode #global-loading-status \{[^}]*top: calc\(clamp\(62px, 9vh, 90px\) \+ (\d+)px\);\s*z-index: (\d+);\s*\}/,
  );
  assert.ok(cockpitRule, 'the Cockpit places the line clear of the roll arc');
  assert.ok(Number(cockpitRule[1]) >= 64);
  assert.ok(Number(cockpitRule[2]) > 145);
  const orbitRule = css.match(
    /body\.cockpit-orbit #global-loading-status \{\s*top: calc\(clamp\(18px, 3vh, 34px\) \+ (\d+)px\);\s*\}/,
  );
  assert.ok(orbitRule, 'orbit moves it down');
  const banner = css.match(
    /\.cockpit-orbital-over \{[^}]*top: clamp\(18px, 3vh, 34px\);/,
  );
  assert.ok(banner, 'CURRENTLY OVER sits level with the topline');
  // The banner is one 12px line with 4px padding and a border: under 30px.
  assert.ok(Number(orbitRule[1]) >= 30);
});

test('in orbit the Intel HUD corners read at full size; other cockpits keep the visor scale', () => {
  // The aircraft cockpit and bridge keep the subordinate 0.78 corners.
  assert.match(
    css,
    /body\.cockpit-mode #intel-hud \.hud-top-left,\s*body\.cockpit-mode #intel-hud \.hud-bottom-left \{[^}]*transform: scale\(0\.78\);/,
  );
  assert.match(
    css,
    /body\.cockpit-mode #intel-hud \.hud-summary \{\s*font-size: 9px;\s*\}/,
  );
  // Orbit lifts them to full size and contrast, scoped to body.cockpit-orbit.
  assert.match(
    css,
    /body\.cockpit-orbit #intel-hud\.active \{\s*opacity: 0\.9\d;\s*\}/,
  );
  const corners = css.match(
    /body\.cockpit-orbit #intel-hud :is\(\.hud-top-left, \.hud-top-right\) \{\s*top: clamp\((\d+)px, (\d+)vh, (\d+)px\);\s*transform: none;\s*\}/,
  );
  assert.ok(corners, 'full-size top corners in orbit');
  const summary = css.match(
    /body\.cockpit-orbit #intel-hud \.hud-summary \{\s*font-size: (\d+)px;/,
  );
  assert.ok(summary && Number(summary[1]) >= 11, 'a readable region line');
  // CURRENTLY OVER (one line, under 30px) ends above the corners at every
  // height from a short laptop to a tall monitor.
  const [, low, vh, high] = corners.map(Number);
  for (const height of [600, 720, 900, 1080, 1440]) {
    const top = Math.min(34, Math.max(18, 0.03 * height)) + 50;
    const corner = Math.min(high, Math.max(low, (vh / 100) * height));
    assert.ok(corner - (top + 30) >= 4, `at ${height}px tall`);
  }
  // No orbit rule reaches the aircraft cockpit's HUD.
  assert.doesNotMatch(
    css,
    /body\.cockpit-mode[^{,]*\.hud-summary \{\s*font-size: 1\dpx/,
  );
});

test('the orbital map overlay stays under the reticle and readouts and never takes the pointer', () => {
  assert.match(
    css,
    /\.cockpit-orbital-geo,\s*\.cockpit-orbital-geo-labels \{[^}]*position: absolute;[^}]*inset: 0;[^}]*pointer-events: none;/,
  );
  assert.match(css, /\.cockpit-orbital-geo-label \{[^}]*translate: -50% -50%;/);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.cockpit-orbital-geo-label \{\s*animation: none;/,
  );
});
