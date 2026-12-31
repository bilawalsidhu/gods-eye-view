import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaletteColors } from '../testSupport/cssPalette.mjs';
import { isCyberMapThemeActive, isCyberSonarActive } from '../cyberSonar.js';
import { placeContextDockTop } from './contextDockTop.js';
import { readStylesheet } from '../testSupport/readStylesheet.mjs';
import { styleFixture } from '../testSupport/styleFixture.mjs';

const flat = (value) => value.replace(/\s+/g, '');
const floorOf = (style) => flat(style.getPropertyValue('--context-dock-floor'));
const readCss = (name) =>
  readStylesheet(new URL(`./styles/${name}.css`, import.meta.url));

function fixture(t) {
  document.documentElement.style.cssText =
    '--context-dock-width: 400px; --tactical-hud-bottom: 40px';
  document.body.className = 'panels-edge-right';
  const css = styleFixture(
    t,
    [
      'tokens',
      'foundation',
      'overlays',
      'locale-picker',
      'provider-settings',
      'stories-entry',
      'layers',
      'context-dock',
      'panel-edge',
      'rail-split',
    ],
    `
    <div id="style-indicator"></div>
    <div id="gev-stories"><button class="gs-entry"></button></div>
    <div id="intel-hud" data-variant="tactical"><div class="hud-bottom-right"></div></div>
    <div id="corner-actions">
      <button id="key-setup-chip"><span class="material-symbols-outlined"></span></button>
      <button class="corner-picker-button"><span class="corner-picker-icon"></span></button>
    </div>
    <div id="right-context-rail"><section id="global-context-panel">
      <div class="global-context-panel-inner"></div><div class="panel-glow"></div>
    </section></div>`,
  );
  t.after(() => {
    document.documentElement.removeAttribute('style');
    document.documentElement.classList.remove('hud-tactical-active');
    document.body.className = '';
  });
  return css;
}

test('the expanded Context column clears the top row and fills the remaining height', (t) => {
  const css = fixture(t);
  document.body.classList.add('context-docked');
  const dock = css('#right-context-rail');
  const rowBottom =
    parseFloat(css('#style-indicator').top) +
    parseFloat(css('.gs-entry').height);
  assert.ok(parseFloat(dock.top) >= rowBottom + 8);
  // Only the corner chips need room here.
  assert.equal(floorOf(dock), 'max(0px,0px,3.375rem)');
  assert.equal(
    flat(dock.height),
    `calc(${window.innerHeight}px-${dock.top}-max(0px,0px,54px))`,
  );
});

test('expanded Context reserves the readout and corner insets only in desktop mode', (t) => {
  const css = fixture(t);
  document.body.classList.add('context-docked');
  document.documentElement.classList.add('hud-tactical-active');
  const bottom = css('.hud-bottom-right').bottom;
  assert.equal(bottom, '40px');
  assert.equal(
    floorOf(css('#right-context-rail')),
    `max(${bottom},0px,3.375rem)`,
  );
  for (const mode of [
    'mobile-shell',
    'cockpit-mode',
    'scene-playback-mode',
    'ui-clean-view',
    'recording-mode',
  ]) {
    document.body.classList.add(mode);
    assert.equal(floorOf(css('#right-context-rail')), 'max(0px,0px,0px)', mode);
    document.body.classList.remove(mode);
  }
});

// Happy DOM reads media queries when a sheet is added, so each height gets
// its own fixture.
function atHeight(t, height, width = 1280) {
  const { innerWidth, innerHeight } = window;
  window.happyDOM.setViewport({ width, height });
  t.after(() =>
    window.happyDOM.setViewport({ width: innerWidth, height: innerHeight }),
  );
}

test('the compact Context column cuts top padding so its header starts in view', (t) => {
  atHeight(t, 240, 800);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  document
    .getElementById('right-context-rail')
    .classList.add('context-dock-compact');
  assert.equal(css('.global-context-panel-inner').paddingTop, '4px');
});

test('expanded Context clears the overlapping Tactical corner as AIS grows and direction changes', (t) => {
  atHeight(t, 900);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  const root = document.documentElement;
  root.classList.add('hud-tactical-active', 'has-omnibar', 'dock-has-voice');
  t.after(() => {
    root.classList.remove('has-omnibar', 'dock-has-voice');
    root.removeAttribute('dir');
    document.body.removeAttribute('style');
  });
  const hud = document.querySelector('#intel-hud');
  hud.classList.add('active');
  const right = hud.querySelector('.hud-bottom-right');
  const left = hud.appendChild(document.createElement('div'));
  left.className = 'hud-bottom-left';
  let height = 42;
  const corner = (x, h) => ({
    left: x,
    right: x + 200,
    width: 200,
    height: h,
    top: 846 - h,
    bottom: 846,
  });
  right.getBoundingClientRect = () => corner(1044, height);
  left.getBoundingClientRect = () => corner(36, 64);
  const rail = document.getElementById('right-context-rail');
  rail.getBoundingClientRect = () => {
    const x = root.dir === 'rtl' ? 0 : 880;
    // Happy DOM resolves the variables but does not lay out max().
    const floor = floorOf(css('#right-context-rail'));
    const inset = parseFloat(floor.slice('max('.length));
    return {
      left: x,
      right: x + 400,
      width: 400,
      bottom: 900 - Math.max(54, inset),
    };
  };
  const check = (readout) => {
    placeContextDockTop(document);
    assert.equal(
      rail.getBoundingClientRect().bottom,
      readout.getBoundingClientRect().top - 8,
    );
  };
  check(right);
  height = 110;
  check(right);
  root.dir = 'rtl';
  check(left);
  left.hidden = true;
  placeContextDockTop(document);
  assert.equal(rail.getBoundingClientRect().bottom, 846);
});

const HUD_EXCLUDED_MODES = [
  'mobile-shell',
  'cockpit-mode',
  'scene-playback-mode',
  'ui-clean-view',
  'recording-mode',
];

function computedDisplay(height, body, sheets, html, selector) {
  const cleanups = [];
  const own = { after: (fn) => cleanups.push(fn) };
  atHeight(own, height);
  document.body.className = body;
  try {
    const css = styleFixture(own, sheets, html);
    return css(selector).display;
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup();
    document.body.className = '';
  }
}

test('in a desktop window 640px tall or less the HUD is not displayed', () => {
  const display = (height, body = '') =>
    computedDisplay(
      height,
      body,
      ['overlays', 'rail-split', 'omnibar-dock'],
      `<div id="command-dock"><div id="gev-voice-control"></div></div>
      <div id="intel-hud" class="active" data-variant="tactical"
        data-hud-style="dual-reg"></div>`,
      '#intel-hud',
    );
  assert.equal(display(575), 'none');
  assert.equal(display(640), 'none');
  assert.notEqual(display(641), 'none');
  assert.notEqual(display(720), 'none');
  // Important, over the Omnibar layout's own display: grid, which Happy DOM
  // does not read (it is nested).
  assert.match(
    flat(readCss('overlays')),
    /@media\(max-height:640px\)\{body:not\([^)]*\)#intel-hud\{display:none!important;\}/,
  );
  // The phone shell, Cockpit, Story playback, clean view and recording lay
  // the HUD out themselves.
  for (const body of HUD_EXCLUDED_MODES)
    assert.notEqual(display(575, body), 'none', body);

  // Display > HUD shows the short-window note only while the HUD is hidden.
  const noteDisplay = (height, body = '') =>
    computedDisplay(
      height,
      body,
      ['visual-panel', 'overlays'],
      '<output id="hud-short-window-note" class="pp-hud-short-note"></output>',
      '#hud-short-window-note',
    );
  assert.equal(noteDisplay(575), 'block');
  assert.equal(noteDisplay(640), 'block');
  assert.equal(noteDisplay(641), 'none');
  for (const body of HUD_EXCLUDED_MODES)
    assert.equal(noteDisplay(575, body), 'none', `note hidden in ${body}`);
});

for (const height of [575, 641]) {
  test(`at 1280×${height} Sonar follows the HUD's display without changing its setting`, (t) => {
    atHeight(t, height);
    const css = styleFixture(
      t,
      ['overlays'],
      '<div id="intel-hud" class="active"></div>',
    );
    const root = { dataset: { cyberSonar: 'on' } };
    const displayed = css('#intel-hud').display !== 'none';
    assert.equal(displayed, height > 640);
    for (const hudActive of [undefined, true]) {
      const options = { root, hudActive, reducedMotion: false };
      assert.equal(
        isCyberMapThemeActive(options),
        displayed,
        'map highlighting',
      );
      assert.equal(isCyberSonarActive(options), displayed, 'sweep');
    }
    assert.equal(root.dataset.cyberSonar, 'on');
  });
}

test('at 1280×600 expanded Context clears the corner chips with Tactical hidden', (t) => {
  atHeight(t, 600);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  document.documentElement.classList.add('hud-tactical-active');
  assert.equal(css('#intel-hud').display, 'none');
  const chip = (button, icon) => {
    const style = css(button);
    return (
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth) +
      icon
    );
  };
  const row =
    parseFloat(css('#corner-actions').insetBlockEnd) * 16 +
    Math.max(
      chip('#key-setup-chip', parseFloat(css('#key-setup-chip span').fontSize)),
      chip(
        '.corner-picker-button',
        parseFloat(css('.corner-picker-icon').height),
      ),
    );
  const dock = css('#right-context-rail');
  const inset =
    parseFloat(
      getComputedStyle(document.body).getPropertyValue(
        '--context-dock-corner-clear',
      ),
    ) * 16;
  assert.ok(inset > row, `corner inset ${inset}px must clear ${row}px`);
  assert.equal(floorOf(dock), 'max(0px,0px,3.375rem)');
});

test('fractional viewport heights above the HUD cutoff keep the Tactical inset', (t) => {
  atHeight(t, 640.5);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  document.documentElement.classList.add('hud-tactical-active');
  assert.equal(floorOf(css('#right-context-rail')), 'max(40px,0px,3.375rem)');
});

test('at 750px the desktop corner chips stack above the bottom edge', (t) => {
  atHeight(t, 600, 750);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  assert.equal(css('#corner-actions').flexDirection, 'column');
  assert.equal(floorOf(css('#right-context-rail')), 'max(0px,0px,8.4rem)');
});

test('expanded Context clears the dock at 800×320 and keeps a control on resize to 800×240', (t) => {
  atHeight(t, 320, 800);
  const css = fixture(t);
  document.body.classList.add('context-docked');
  const { floor } = geometry({
    width: 800,
    height: 320,
    omnibar: true,
    timeline: true,
  });
  document.body.style.setProperty(
    '--context-dock-timeline-clear',
    `${floor}px`,
  );
  t.after(() =>
    document.body.style.removeProperty('--context-dock-timeline-clear'),
  );
  const dock = css('#right-context-rail');
  const top = parseFloat(dock.top);
  assert.equal(
    flat(dock.height),
    `calc(320px-${top}px-max(0px,${floor}px,54px))`,
  );
  const available = window.innerHeight - floor - top;
  const used = Math.max(available, parseFloat(dock.minHeight));
  assert.ok(
    top + used <= window.innerHeight - floor,
    'Context ends above the dock',
  );
  assert.equal(css('.global-context-panel-inner').overflowY, 'auto');

  // Even with a single 16px credit line the dock takes 168px here.
  window.happyDOM.setViewport({ width: 800, height: 240 });
  document.body.style.setProperty('--context-dock-timeline-clear', '168px');
  const compact = css('#right-context-rail');
  const height = Math.max(
    window.innerHeight - parseFloat(compact.top) - 168,
    parseFloat(compact.minHeight),
  );
  assert.ok(height >= 28 + 2 * (4 + 1), `only ${height}px for the header`);
  assert.ok(parseFloat(compact.top) + height <= window.innerHeight);
});

test('the column counts the readout, timeline and corner chips once', () => {
  const css = readCss('context-dock');
  const column = /body\.context-docked #right-context-rail \{([^}]*)\}/.exec(
    css,
  )?.[1];
  assert.ok(column);
  assert.match(
    flat(column),
    /--context-dock-floor:max\(var\(--context-dock-bottom,0px\),var\(--context-dock-timeline-clear,0px\),var\(--context-dock-corner-clear,0px\)\);/,
  );
  assert.match(flat(column), /bottom:var\(--context-dock-floor\)!important;/);
  assert.match(
    flat(column),
    /height:calc\(100vh-var\(--context-dock-top\)-var\(--context-dock-floor\)\)!important;/,
  );
  // The lift is never added to the readout inset: that is the double count
  // the Omnibar's narrow Tactical inset would make, since it counts it too.
  assert.doesNotMatch(
    css,
    /--context-dock-bottom[^;]*\+\s*var\(--world-timeline-lift/,
  );
});

const omni = readCss('omnibar-dock');
const bar = readCss('world-timeline');
const context = readCss('context-dock');

test('the dock, timeline and Context use the same bottom offsets', () => {
  const plainDock = readCss('command-dock');
  // 1rem, the one-line attribution (28px), 6px, then the dock's 4px.
  assert.match(
    omni,
    /--omnibar-credits-clear: calc\(1rem \+ var\(--credit-line-height, 28px\) \+ 6px\);/,
  );
  assert.match(
    omni,
    /--omnibar-dock-bottom: calc\(var\(--omnibar-credits-clear\) \+ 4px\);/,
  );
  assert.match(
    omni,
    /#world-timeline \{\s*bottom: var\(--omnibar-dock-bottom\);\s*width: var\(--omnibar-dock-width\);/,
  );
  assert.match(
    omni,
    /#command-dock \{[^}]*bottom: var\(--omnibar-dock-raised\);[^}]*height: 56px;/,
  );

  // omnibar-dock.css's narrow Tactical inset, which context-dock.css's
  // narrow clearance repeats.
  const inset = 'calc(var(--omnibar-dock-raised) + 56px + 4px)';
  assert.ok(omni.includes(`--tactical-hud-bottom: ${inset};`));
  const narrowRule =
    /@media \(max-width: 1119px\) \{([\s\S]*?)\n\}/.exec(context)?.[1] ?? '';
  assert.ok(
    flat(narrowRule).includes(`--context-dock-timeline-clear:${flat(inset)};`),
  );

  assert.match(
    plainDock,
    /#command-dock \{[^}]*bottom: calc\(74px \+ var\(--world-timeline-lift, 0px\)\);/,
  );
  assert.match(bar, /#world-timeline \{[^}]*bottom: 74px;/);
  assert.match(
    flat(context),
    /--context-dock-timeline-clear:calc\(74px\+var\(--world-timeline-lift,0px\)\);/,
  );
});

const barLift = Number(
  /body:is\(\.has-world-timeline \*, #world-timeline\) \{\s*--world-timeline-lift: (\d+)px;/.exec(
    bar,
  )[1],
);
const barHeight = Number(
  /#world-timeline \{[^}]*?height: (\d+)px;/.exec(bar)[1],
);

function clampedWidth(text, name) {
  const [, min, vw, max] = new RegExp(
    `${name}: clamp\\((\\d+)px, (\\d+)vw, (\\d+)px\\)`,
  ).exec(text);
  return (width) =>
    Math.min(Number(max), Math.max(Number(min), (width * vw) / 100));
}
const contextWidth = clampedWidth(context, '--context-dock-width');
const omnibarWidth = clampedWidth(omni, '--omnibar-dock-width');

/**
 * The column's floor, and the tops of the World Timeline and the dock with
 * the column's span, as the stylesheets place them at `width` (px from the
 * bottom of the screen; the dock and the bar are centred).
 */
function geometry({ width, height = 900, omnibar, tactical, timeline }) {
  const lift = timeline ? barLift : 0;
  const columnWidth = contextWidth(width);
  const columnLeft = width - columnWidth;
  const narrow = width <= 1119;
  let dock;
  let barBox = null;
  let readout = 0;
  let clear = 0;
  if (omnibar) {
    const floor = 16 + 28 + 6 + 4;
    const raised = floor + lift;
    const dockWidth = omnibarWidth(width);
    dock = {
      left: (width - dockWidth) / 2,
      right: (width + dockWidth) / 2,
      top: raised + 56,
    };
    if (timeline)
      barBox = { left: dock.left, right: dock.right, top: floor + barHeight };
    if (tactical && height > 640) readout = narrow ? raised + 60 : 54;
    if (narrow) clear = raised + 60;
  } else {
    const floor = width <= 720 ? 8 : width <= 1199 ? height * 0.02 : 74;
    const barWidth =
      width >= 1200
        ? Math.min(820, width - 44 * 16)
        : Math.min(820, width - 24);
    if (timeline) {
      barBox = {
        left: (width - barWidth) / 2,
        right: (width + barWidth) / 2,
        top: floor + barHeight,
      };
      clear = Math.max(74, floor) + lift;
    }
    if (tactical && height > 640)
      readout = width >= 1200 ? 54 : height * 0.02 + 78;
  }
  return {
    columnLeft,
    floor: Math.max(readout, clear, width < 768 ? 96 : 54),
    dock,
    bar: barBox,
  };
}

for (const [width, height] of [
  [720, 900],
  [721, 900],
  [1199, 600],
  [1200, 600],
]) {
  test(`the plain timeline follows the responsive dock floor at ${width}×${height}`, (t) => {
    atHeight(t, height, width);
    const css = styleFixture(
      t,
      ['command-dock', 'world-timeline', 'context-dock'],
      '<div id="command-dock"></div><div id="world-timeline"></div>',
    );
    const g = geometry({ width, height, timeline: true });
    const bottom = css('#world-timeline').bottom;
    assert.equal(css('#command-dock').bottom, `calc(${bottom} + 0px)`);
    assert.equal(g.bar.top, parseFloat(bottom) + barHeight);
    assert.ok(
      g.floor >= g.bar.top,
      `column floor ${g.floor}px covers bar at ${g.bar.top}px`,
    );
  });
}

test('expanded Context clears the World Timeline and the Omnibar dock, Tactical on or off, counting the lift once', () => {
  for (const width of [960, 1024, 1100, 1119, 1120, 1280, 1440, 1920]) {
    for (const omnibar of [true, false]) {
      for (const tactical of [false, true]) {
        for (const timeline of [false, true]) {
          const at = `${width}px omnibar=${omnibar} tactical=${tactical} timeline=${timeline}`;
          const g = geometry({ width, omnibar, tactical, timeline });
          const under = (box) => box && box.right > g.columnLeft;
          if (under(g.bar))
            assert.ok(g.floor >= g.bar.top, `${at}: covers the bar`);
          if (omnibar && under(g.dock))
            assert.ok(g.floor >= g.dock.top, `${at}: covers the dock`);
        }
      }
    }
  }
  // From 1120px the Omnibar dock and the bar pass beside the column, so the
  // column just clears the corner chips or the readout there.
  const wide = geometry({
    width: 1120,
    omnibar: true,
    tactical: false,
    timeline: true,
  });
  assert.ok(wide.bar.right <= wide.columnLeft);
  assert.equal(wide.floor, 54);
  const narrow = geometry({
    width: 1119,
    omnibar: true,
    tactical: false,
    timeline: true,
  });
  assert.ok(narrow.bar.right > narrow.columnLeft);
});

test('expanding Context cancels its gutter shift and keeps the panel finish', (t) => {
  const css = fixture(t);
  const finish = () =>
    ['background', 'border', 'borderRadius', 'boxShadow'].map(
      (property) => css('.global-context-panel-inner')[property],
    );
  const ordinary = finish();
  const glow = () =>
    ['display', 'background', 'opacity', 'boxShadow'].map(
      (property) => css('.panel-glow')[property],
    );
  const ordinaryGlow = glow();
  assert.match(css('#global-context-panel').transform, /translate/);
  document.body.classList.add('context-docked');
  // Rebuild the subtree so Happy DOM recomputes deeply nested styles.
  const rail = document.querySelector('#right-context-rail');
  rail.replaceWith(rail.cloneNode(true));
  const column = css('#right-context-rail');
  assert.ok(['0px', '0'].includes(column.right));
  assert.equal(column.width, '400px');
  assert.equal(css('#global-context-panel').width, '100%');
  assert.equal(css('#global-context-panel').transform, 'none');
  assert.equal(css('.global-context-panel-inner').height, '100%');
  assert.deepEqual(finish(), ordinary);
  assert.deepEqual(glow(), ordinaryGlow);
});

test('Context keeps its header in view while its cards scroll, with the search field under it', (t) => {
  const css = styleFixture(
    t,
    ['tokens', 'controls', 'context-dock'],
    `<section id="global-context-panel" class="ui-panel panel-collapsible">
      <div class="global-context-panel-inner ui-scroll">
        <div class="ui-panel__head panel-header"></div>
        <div class="cyber-panel-body ui-scroll"><div class="context-search"></div></div>
        <div class="context-mini-foot"></div>
      </div>
    </section>`,
  );
  const head = css('.panel-header');
  const search = css('.context-search');
  assert.equal(head.position, 'sticky');
  assert.equal(head.top, '0px');
  // Cards scroll under it, so it is painted like the radio foot.
  assert.equal(head.backgroundColor, css('.context-mini-foot').backgroundColor);
  // ...and over the panel's top padding, where cards would show above it.
  assert.match(head.boxShadow, /\b0(px)? -24px 0(px)? 24px\b/);
  assert.match(
    resolvePaletteColors(head.boxShadow),
    /rgba\(12, 12, 20, 0\.96\)/,
  );
  assert.ok(Number(head.zIndex) > Number(search.zIndex));
  // The search field stops right under the header instead of behind it.
  assert.equal(search.position, 'sticky');
  assert.equal(search.top, head.minHeight);
  assert.notEqual(search.top, '0px');
  // A card scrolled into view by the keyboard stops below both of them.
  const padding = css('.global-context-panel-inner').scrollPaddingTop;
  assert.ok(padding.startsWith(`calc(${head.minHeight} + 14px`), padding);
  assert.match(padding, /34px/);
});

test('without its search field, Context scrolls a focused card just below the header', (t) => {
  const css = styleFixture(
    t,
    ['tokens', 'controls', 'context-dock'],
    `<section id="global-context-panel" class="ui-panel panel-collapsible">
      <div class="global-context-panel-inner ui-scroll">
        <div class="ui-panel__head panel-header"></div>
        <div class="cyber-panel-body ui-scroll"></div>
      </div>
    </section>`,
  );
  const padding = css('.global-context-panel-inner').scrollPaddingTop;
  assert.ok(
    padding.startsWith(`calc(${css('.panel-header').minHeight} + 14px`),
    padding,
  );
  assert.doesNotMatch(padding, /34px/);
});

test('a layer card reserves the folded height while loading or empty', (t) => {
  const css = styleFixture(
    t,
    ['entity-card'],
    '<div class="view-context__cards"><div class="layer-card"></div></div>',
  );
  const card = css('.layer-card');
  assert.equal(card.getPropertyValue('min-block-size'), '5.1375rem');
  assert.equal(card.boxSizing, 'border-box');
});

test('the place name reserves two lines and clamps longer names there', (t) => {
  const css = styleFixture(
    t,
    ['entity-card', 'context-dock', 'mobile-shell'],
    '<h3 class="view-context__title view-context__title--place"><span>This view</span></h3>',
  );
  const name = css('.view-context__title--place > span');
  const lineHeight = Number(name.lineHeight);
  assert.ok(lineHeight > 0, name.lineHeight);
  assert.equal(name.getPropertyValue('block-size'), `${2 * lineHeight}em`);
  assert.equal(name.getPropertyValue('line-clamp'), '2');
  assert.equal(name.overflow, 'hidden');
});

test('the idle Overhead range is dimmed and point weather reserves its loaded height', (t) => {
  const css = styleFixture(
    t,
    ['entity-card'],
    '<div class="view-context__radius--idle"></div><div class="view-context__weather-point"></div>',
  );
  const range = css('.view-context__radius--idle');
  assert.equal(range.opacity, '0.4');
  assert.notEqual(range.visibility, 'hidden');
  const point = css('.view-context__weather-point');
  assert.equal(point.getPropertyValue('min-block-size'), '4.33125rem');
});
