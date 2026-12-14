import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePaletteColors } from '../testSupport/cssPalette.mjs';
import { styleFixture } from '../testSupport/styleFixture.mjs';

function fixture(t) {
  document.documentElement.style.cssText =
    '--context-dock-width: 400px; --tactical-hud-bottom: 40px';
  document.body.className = 'panels-edge-right';
  const css = styleFixture(
    t,
    [
      'tokens',
      'foundation',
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
  assert.equal(dock.bottom, '0px');
  assert.equal(
    dock.height.replaceAll(' ', ''),
    `calc(${window.innerHeight}px-${dock.top}-0px)`,
  );
});

test('expanded Context shares the active desktop readout inset and otherwise reaches the viewport floor', (t) => {
  const css = fixture(t);
  document.body.classList.add('context-docked');
  document.documentElement.classList.add('hud-tactical-active');
  const bottom = css('.hud-bottom-right').bottom;
  assert.equal(bottom, '40px');
  assert.equal(css('#right-context-rail').bottom, bottom);
  for (const mode of [
    'mobile-shell',
    'cockpit-mode',
    'scene-playback-mode',
    'ui-clean-view',
    'recording-mode',
  ]) {
    document.body.classList.add(mode);
    assert.equal(css('#right-context-rail').bottom, '0px', mode);
    document.body.classList.remove(mode);
  }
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
