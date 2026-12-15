import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PanelLayoutController,
  isStructuralRailMutation,
  railSizeTargets,
} from './panelLayoutController.js';

/** A ResizeObserver whose callback the test calls for an observed element. */
class FakeResizeObserver {
  static all = [];
  constructor(callback) {
    this.callback = callback;
    this.targets = new Set();
    FakeResizeObserver.all.push(this);
  }
  observe(element) {
    this.targets.add(element);
  }
  unobserve(element) {
    this.targets.delete(element);
  }
  disconnect() {
    this.targets.clear();
  }
  resize(element, { width = 100, height = 50 } = {}) {
    assert.ok(this.targets.has(element), 'the element is observed');
    this.callback([{ target: element, contentRect: { width, height } }], this);
  }
}

// Both stacks as the shell builds them, with a panel each, its content, a
// rail scroller, and the credits the left column also watches.
const MARKUP = `
  <div id="left-panel-stack">
    <nav class="gev-panel-rail"><button>Layers</button></nav>
    <section id="data-panel" data-panel-id="data-panel">
      <div class="panel-glow"></div>
      <div class="data-panel-inner">
        <div class="panel-header"><span class="panel-title">DATA LAYERS</span></div>
        <div id="data-toggles">
          <div class="data-toggle-item" data-layer-id="flights">
            <span class="layer-count">9,812</span>
          </div>
        </div>
      </div>
    </section>
  </div>
  <aside id="right-context-rail">
    <section id="global-context-panel" data-panel-id="global-context-panel">
      <div class="global-context-panel-inner">
        <div class="panel-header"><span class="panel-title">CONTEXT</span></div>
        <div class="context-body">
          <div class="context-scroll" data-rail-scroller>
            <div class="context-card"><span class="updated">5 s ago</span></div>
          </div>
        </div>
      </div>
    </section>
  </aside>
  <section id="pp-toggles" data-panel-id="pp-toggles">
    <div class="pp-header">VISUAL</div>
    <div class="pp-panel-body"></div>
  </section>
  <div id="gev-credits"><span class="credit">Map data</span></div>
`;

/** Lay out both stacks with fakes, then count every layout scheduled. */
async function controllerFixture(t) {
  const previous = {
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  FakeResizeObserver.all = [];
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  document.body.innerHTML = MARKUP;
  const controller = new PanelLayoutController({
    readHud: () => ({ visible: true, variant: 'tactical' }),
    scheduleCockpitLayout() {},
    presentPanel() {},
    readDisplayScrollTop: () => 0,
  });
  controller._initLeftPanelAdaptiveLayout();
  controller._initRightPanelAdaptiveLayout();
  const [left, right] = FakeResizeObserver.all;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  // Moving Visual into the left column is itself reported after this task.
  await settle();
  const layouts = { left: 0, right: 0 };
  // The observers call these by name: count what they schedule from here on.
  controller._scheduleLeftPanelLayout = () => layouts.left++;
  controller._scheduleRightPanelLayout = () => layouts.right++;
  t.after(() => {
    controller.destroy();
    document.body.innerHTML = '';
    Object.assign(globalThis, previous);
  });
  return {
    controller,
    layouts,
    left,
    right,
    $: (selector) => document.querySelector(selector),
    // MutationObserver records arrive after the current task.
    settle,
  };
}

test('a text change in a panel lays neither rail out', async (t) => {
  const f = await controllerFixture(t);
  // A count rewritten in place (textContent swaps the text node).
  f.$('.layer-count').textContent = '10,204';
  // An "N s ago" written into its text node.
  f.$('.updated').firstChild.data = '6 s ago';
  // A status line gaining and losing its text.
  const note = f.$('.context-card');
  note.append(document.createTextNode(' (stale)'));
  note.lastChild.remove();
  // A comment, as Vue leaves for a v-if that shows nothing.
  f.$('#data-toggles').append(document.createComment('v-if'));
  await f.settle();
  assert.deepEqual(f.layouts, { left: 0, right: 0 });
});

test('an element added or removed, or an observed attribute, lays its rail out', async (t) => {
  const f = await controllerFixture(t);
  const row = document.createElement('div');
  row.className = 'data-toggle-item';
  f.$('#data-toggles').append(row);
  await f.settle();
  assert.deepEqual(f.layouts, { left: 1, right: 0 });
  assert.ok(f.left.targets.has(row), 'the new row is observed for its size');

  row.remove();
  await f.settle();
  assert.deepEqual(f.layouts, { left: 2, right: 0 });
  assert.equal(f.left.targets.has(row), false, 'a removed row is let go');

  f.$('.context-card').append(document.createElement('p'));
  await f.settle();
  assert.deepEqual(f.layouts, { left: 2, right: 1 });

  f.$('#global-context-panel').classList.add('collapsed');
  await f.settle();
  assert.deepEqual(f.layouts, { left: 2, right: 2 });

  f.$('#data-panel').classList.add('collapsed');
  await f.settle();
  assert.deepEqual(f.layouts, { left: 3, right: 2 });
});

test('text in the credits still lays the left rail out', async (t) => {
  const f = await controllerFixture(t);
  f.$('#gev-credits .credit').textContent = 'Map data, imagery';
  await f.settle();
  assert.deepEqual(f.layouts, { left: 1, right: 0 });
});

test('a size the ResizeObserver reports lays its rail out', async (t) => {
  const f = await controllerFixture(t);
  // The panel, its content and the scroller's content: a text change that
  // resizes any of them still lays the rail out, even with the panel held at
  // its allocated height.
  for (const selector of [
    '#data-panel',
    '.data-panel-inner',
    '#data-toggles',
    '.data-toggle-item',
  ])
    f.left.resize(f.$(selector));
  assert.deepEqual(f.layouts, { left: 4, right: 0 });
  for (const selector of [
    '#global-context-panel',
    '.global-context-panel-inner',
    '.context-body',
    '.context-card',
  ])
    f.right.resize(f.$(selector));
  assert.deepEqual(f.layouts, { left: 4, right: 4 });
});

test('panel content that changes only its width lays nothing out', async (t) => {
  const f = await controllerFixture(t);
  // A progress fill whose width animates, with a constant height.
  const row = f.$('.data-toggle-item');
  f.left.resize(row, { width: 10, height: 20 });
  assert.deepEqual(f.layouts, { left: 1, right: 0 }, 'first seen');
  for (const width of [30, 60, 90]) f.left.resize(row, { width, height: 20 });
  assert.deepEqual(f.layouts, { left: 1, right: 0 });
  f.left.resize(row, { width: 90, height: 34 });
  assert.deepEqual(f.layouts, { left: 2, right: 0 }, 'a new height');
  // A panel and the stack move the lanes by their width as well.
  for (const selector of ['#data-panel', '#left-panel-stack']) {
    f.left.resize(f.$(selector), { width: 300, height: 20 });
    f.left.resize(f.$(selector), { width: 320, height: 20 });
  }
  assert.deepEqual(f.layouts, { left: 6, right: 0 });
});

test('Visual, moved into the left column, is observed with its content', async (t) => {
  const f = await controllerFixture(t);
  const visual = f.$('#pp-toggles');
  assert.equal(visual.parentElement.id, 'left-panel-stack');
  await f.settle();
  for (const element of [visual, ...visual.children])
    assert.ok(f.left.targets.has(element));
  // The right column keeps observing it by name, as before.
  assert.ok(f.right.targets.has(visual));
});

test('the rail is no size target, nor are panel glows', () => {
  document.body.innerHTML = MARKUP;
  const targets = railSizeTargets(document.getElementById('left-panel-stack'));
  assert.equal(targets.has(document.querySelector('.gev-panel-rail')), false);
  assert.equal(targets.has(document.querySelector('.panel-glow')), false);
  assert.ok(targets.has(document.querySelector('.layer-count').parentElement));
  document.body.innerHTML = '';
});

test('only elements and observed attributes count as structural', () => {
  const text = { nodeType: 3 },
    comment = { nodeType: 8 },
    element = { nodeType: 1 };
  const childList = (addedNodes, removedNodes = []) => ({
    type: 'childList',
    addedNodes,
    removedNodes,
  });
  assert.equal(isStructuralRailMutation({ type: 'characterData' }), false);
  assert.equal(isStructuralRailMutation(childList([text], [text])), false);
  assert.equal(isStructuralRailMutation(childList([comment])), false);
  assert.equal(isStructuralRailMutation(childList([text], [element])), true);
  assert.equal(isStructuralRailMutation(childList([element])), true);
  assert.equal(
    isStructuralRailMutation({ type: 'attributes', attributeName: 'class' }),
    true,
  );
});
