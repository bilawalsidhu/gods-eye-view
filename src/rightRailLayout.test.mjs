import './testSupport/registerDom.mjs';
import {
  isRailScrollerMutation,
  layoutRightPanelRail,
} from './ui/rightPanelRail.js';
import { PanelLayoutController } from './ui/panelLayoutController.js';
import { readStylesheet } from './testSupport/readStylesheet.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('desktop side rails hide collapsed panels in every HUD layout, never on phones or beside Cockpit', () => {
  const right = readFileSync(
    new URL('./ui/rightPanelRail.js', import.meta.url),
    'utf8',
  );
  const left = readFileSync(
    new URL('./ui/leftPanelRail.js', import.meta.url),
    'utf8',
  );
  const css = readStylesheet(new URL('../style.css', import.meta.url));
  for (const ui of [right, left]) {
    assert.match(
      ui,
      /const isMobile = windowRef\.matchMedia\(MOBILE_SHELL_MEDIA_QUERY\)\.matches/,
    );
    assert.match(
      ui,
      /if \(exclusive && panel\.classList\.contains\('collapsed'\)\)\s*panel\.setAttribute\('aria-hidden', 'true'\)/,
    );
    assert.doesNotMatch(ui, /hud\.variant === 'cyber'/);
  }
  assert.match(right, /const exclusive = !isMobile;/);
  // Cockpit keeps its collapsed Data Layers strip, which its layout aligns to;
  // phones return before this, with their own full-width stack.
  assert.match(
    left,
    /const exclusive =\s*!documentRef\?\.body\?\.classList\?\.contains\('cockpit-mode'\);/,
  );
  assert.match(
    css,
    /#right-context-rail\.layout-exclusive > \[data-panel-id\]\.collapsed \{/,
  );
  assert.match(
    css,
    /#left-panel-stack\.layout-exclusive > \[data-panel-id\]\.collapsed \{/,
  );
});

test('the right column keeps room under Context for the dock and the mini player', () => {
  const source = readFileSync(
    new URL('./ui/rightPanelRail.js', import.meta.url),
    'utf8',
  );
  assert.match(source, /stack\.dataset\.cornerReserve/);
  assert.match(source, /const safeBottom = layout\.safeBottom - reserve;/);
  // In the column the dock is that room, not an obstacle the column stops
  // above.
  const controller = readFileSync(
    new URL('./ui/panelLayoutController.js', import.meta.url),
    'utf8',
  );
  assert.match(
    controller,
    /'\.context-corner:not\(\.context-corner--column\)'/,
  );
});

test('a lone panel lines up with the left column when it fits, else reaches up under the top-right row, over the rail gutter, and drops its edge switch', () => {
  const source = readFileSync(
    new URL('./ui/rightPanelRail.js', import.meta.url),
    'utf8',
  );
  // Level with the left column while nothing is docked and it fits there;
  // up under the top-right row otherwise, leaving that with a margin.
  assert.match(source, /let layout = layoutFrom\(alignedTop\);/);
  assert.match(
    source,
    /reserve === 0 && naturalHeight \+ margin <= layout\.maxHeight/,
  );
  assert.match(source, /if \(!fitsAligned\) layout = layoutFrom\(0\);/);
  const controller = readFileSync(
    new URL('./ui/panelLayoutController.js', import.meta.url),
    'utf8',
  );
  assert.match(controller, /'#gev-stories \.gs-entry'/);
  const css = readFileSync(
    new URL('./ui/styles/panel-edge.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /#right-context-rail:has\(\.ui-rail--sole-open\)\s*> \.panel-collapsible:not\(\.collapsed\)\s*\.panel-header\s*\.ui-panel-edge\.panel-edge-btn \{\s*display: none;/,
  );
});

test('the sole-open Context lane reserves its outer gutter in both reading directions', () => {
  const stack = document.createElement('div');
  stack.innerHTML =
    '<nav class="ui-rail--sole-open"></nav><section data-panel-id id="global-context-panel"></section>';
  stack.style.setProperty('--panel-rail-clearance', '48px');
  stack.getBoundingClientRect = () => ({ left: 100, right: 400 });
  const obstacle = document.createElement('div');
  const gap = 12;
  const originalDirection = document.documentElement.dir;
  try {
    for (const [direction, outer, inner] of [
      ['ltr', 420, 80],
      ['rtl', 80, 420],
    ]) {
      document.documentElement.dir = direction;
      for (const [x, expectedTop] of [
        [outer, 350 + gap],
        [inner, 260],
      ]) {
        obstacle.getBoundingClientRect = () => ({
          left: x,
          right: x + 5,
          top: 300,
          bottom: 350,
          width: 5,
          height: 50,
        });
        layoutRightPanelRail({
          stack,
          obstacles: [obstacle],
          windowRef: {
            innerHeight: 1000,
            matchMedia: () => ({ matches: false }),
          },
          hud: { visible: true, variant: 'minimal' },
          readDisplayScrollTop: () => 0,
          getComputedStyle: (node) => ({
            display: 'block',
            opacity: '1',
            getPropertyValue: (key) => node.style.getPropertyValue(key),
          }),
        });
        assert.equal(
          Number(stack.dataset.safeTop),
          expectedTop,
          direction + ' x=' + x,
        );
      }
    }
  } finally {
    document.documentElement.dir = originalDirection;
  }
});

/** An open Context panel, its scroller as tall as the column gives it and its
 * contents `content` tall (a scroller inside it has no box, as Context's
 * `display: contents` body), with how often the column was lifted to measure. */
function contextColumn(content) {
  const stack = document.createElement('div');
  stack.innerHTML =
    '<nav class="ui-rail--sole-open"></nav><section data-panel-id id="global-context-panel"><div data-rail-scroller><p>1</p><div data-rail-scroller></div></div></section>';
  const panel = stack.querySelector('section');
  const scroller = stack.querySelector('[data-rail-scroller]');
  const c = { stack, panel, scroller, content, room: 400, measured: 0 };
  const chrome = 50;
  const inner = scroller.querySelector('[data-rail-scroller]');
  const lifted = () => stack.hasAttribute('data-rail-measuring');
  const define = (node, key, get) =>
    Object.defineProperty(node, key, { configurable: true, get });
  define(scroller, 'clientHeight', () =>
    lifted() ? c.content : Math.min(c.room, c.content),
  );
  define(scroller, 'scrollHeight', () =>
    Math.max(c.content, scroller.clientHeight),
  );
  define(inner, 'clientHeight', () => 0);
  define(inner, 'scrollHeight', () => 0);
  define(panel, 'scrollHeight', () => scroller.clientHeight + chrome);
  panel.getBoundingClientRect = () => ({ height: panel.scrollHeight });
  stack.getBoundingClientRect = () => ({ left: 100, right: 400 });
  const setAttribute = stack.setAttribute.bind(stack);
  stack.setAttribute = (name, value) => {
    if (name === 'data-rail-measuring') c.measured++;
    setAttribute(name, value);
  };
  c.pass = (contentsOnly) =>
    layoutRightPanelRail({
      stack,
      obstacles: [],
      windowRef: { innerHeight: 1000, matchMedia: () => ({ matches: false }) },
      hud: { visible: true, variant: 'minimal' },
      onCollapse() {},
      readDisplayScrollTop: () => 0,
      contentsOnly,
      getComputedStyle: (node) => ({
        display: 'block',
        opacity: '1',
        getPropertyValue: (key) => node.style.getPropertyValue(key),
      }),
    });
  /** The column as laid out. */
  c.laid = () => ({
    ...stack.dataset,
    style: stack.getAttribute('style'),
    panel: panel.getAttribute('style'),
  });
  return c;
}

test('contents that change in a panel they run past are not measured again, and it is laid out as if they were', () => {
  const kept = contextColumn(2_000);
  const measured = contextColumn(2_000);
  kept.pass(false);
  measured.pass(false);
  assert.equal(kept.measured, 1);
  for (const content of [2_022, 1_400, 700, 3_000]) {
    kept.content = content;
    measured.content = content;
    kept.pass(true);
    measured.pass(false);
    assert.deepEqual(kept.laid(), measured.laid(), `${content}`);
    assert.equal(kept.laid().requiredHeight, `${content + 50}.0`);
  }
  assert.equal(kept.measured, 1);
  assert.equal(measured.measured, 5);
});

test('contents that fit their panel, or did, are measured, and so is any other change', () => {
  const c = contextColumn(2_000);
  c.pass(true);
  assert.equal(c.measured, 1, 'never measured');
  c.content = 300;
  c.pass(true);
  assert.equal(c.measured, 2, 'they fit now');
  assert.equal(c.laid().requiredHeight, '350.0');
  c.content = 2_000;
  c.pass(true);
  assert.equal(c.measured, 3, 'they fitted before');
  c.pass(false);
  assert.equal(c.measured, 4, 'more than they changed');
});

test('a change inside a scroller is told from one to it or around it', () => {
  const { panel, scroller } = contextColumn(100);
  const row = scroller.firstChild;
  const inside = (type, target) => isRailScrollerMutation({ type, target });
  assert.equal(inside('childList', scroller), true);
  assert.equal(inside('childList', row), true);
  assert.equal(inside('characterData', row.firstChild), true);
  assert.equal(inside('attributes', row), true);
  assert.equal(inside('attributes', scroller), false);
  assert.equal(inside('attributes', panel), false);
  assert.equal(inside('childList', panel), false);
});

test('a pass is for contents only when nothing else changed since the last', (t) => {
  const frames = [];
  const { requestAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = (run) => frames.push(run);
  t.after(() => {
    globalThis.requestAnimationFrame = requestAnimationFrame;
  });
  const passes = [];
  const controller = Object.assign(
    Object.create(PanelLayoutController.prototype),
    {
      destroyed: false,
      _rightPanelStack: document.createElement('div'),
      _rightStackLayoutFrame: null,
      _rightStackChanged: true,
      _syncRightPanelAdaptiveLayout: ({ contentsOnly }) =>
        passes.push(contentsOnly),
      _settlePanelRoom() {},
    },
  );
  const pass = (...asks) => {
    for (const ask of asks) controller._scheduleRightPanelLayout(ask);
    assert.equal(frames.length, 1, 'one pass a frame');
    frames.pop()();
    return passes.at(-1);
  };
  const contents = { contentsOnly: true };
  assert.equal(pass(contents), false, 'the first pass measures');
  assert.equal(pass(contents, contents), true);
  assert.equal(pass(undefined, contents), false);
  assert.equal(pass(contents, undefined), false, 'joined by another change');
  assert.equal(pass(contents), true, 'which the pass before took in');
});
