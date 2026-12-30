/**
 * What makes the left rail lay itself out again: a layer row's count or
 * status changing its words does not, a row changing its size does.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { coverStartPanels, startColumn } from './coveredStartPanels.js';
import { PanelLayoutController } from './panelLayoutController.js';

function rail() {
  const window = new Window();
  const { document } = window;
  document.body.innerHTML = `<div id="left-panel-stack"><div id="data-panel" data-panel-id="data-panel"><div class="data-panel-inner"><div id="data-toggles"></div></div></div></div>`;
  const list = document.getElementById('data-toggles');
  const addRow = () => {
    const row = document.createElement('div');
    row.className = 'data-toggle-row';
    row.innerHTML =
      '<div class="data-toggle-head"><div class="data-toggle-meta"><span>10 live</span></div></div><div class="data-toggle-controls"><span>All</span></div>';
    list.append(row);
    return row;
  };
  const row = addRow();
  const frames = [];
  const sizes = new Set();
  let resized = null;
  let mutated = null;
  const followed = [];
  const globals = {
    window,
    document,
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame() {},
    ResizeObserver: class {
      constructor(callback) {
        resized = callback;
      }
      observe(element) {
        sizes.add(element);
      }
      unobserve(element) {
        sizes.delete(element);
      }
      disconnect() {
        sizes.clear();
      }
    },
    MutationObserver: class {
      constructor(callback) {
        mutated = callback;
      }
      observe(element, options) {
        followed.push({ element, options });
      }
      disconnect() {}
    },
  };
  const saved = Object.fromEntries(
    Object.keys(globals).map((key) => [key, globalThis[key]]),
  );
  Object.assign(globalThis, globals);
  let layouts = 0;
  const owner = new PanelLayoutController({
    readHud: () => {
      layouts++;
      return { visible: true, variant: 'tactical' };
    },
    scheduleCockpitLayout() {},
    presentPanel() {},
    readDisplayScrollTop: () => 0,
  });
  owner._initLeftPanelAdaptiveLayout();
  const settle = () => {
    layouts = 0;
    // The right rail follows the left one: only the left one's count here.
    owner._scheduleRightPanelLayout = () => {};
    while (frames.length) frames.shift()();
    return layouts;
  };
  return {
    row,
    addRow,
    sizes,
    followed,
    settle,
    layouts: () => layouts,
    owner,
    mutate: (...records) => mutated(records),
    resize: () => resized([]),
    async close() {
      owner.destroy();
      Object.assign(globalThis, saved);
      await window.happyDOM.close();
    },
  };
}

const textOf = (row) => ({
  type: 'childList',
  target: row.querySelector('.data-toggle-meta span'),
});

test("a row's words changing lays nothing out; its size changing does", async () => {
  const r = rail();
  try {
    assert.equal(r.settle(), 1);
    r.mutate(textOf(r.row));
    assert.equal(r.settle(), 0);
    const { firstChild } = textOf(r.row).target;
    r.mutate({ type: 'characterData', target: firstChild });
    assert.equal(r.settle(), 0);
    assert.ok(r.sizes.has(r.row.querySelector('.data-toggle-head')));
    r.resize();
    assert.equal(r.settle(), 1);
  } finally {
    await r.close();
  }
});

test('anything else in the rail still lays it out', async () => {
  const r = rail();
  try {
    r.settle();
    const head = r.row.querySelector('.data-toggle-head');
    const controls = r.row.querySelector('.data-toggle-controls span');
    for (const record of [
      { type: 'attributes', attributeName: 'class', target: head },
      { type: 'childList', target: controls },
      { type: 'childList', target: r.row.parentElement },
    ]) {
      r.mutate(textOf(r.row), record);
      assert.equal(r.settle(), 1, `${record.type} ${record.target.className}`);
    }
  } finally {
    await r.close();
  }
});

test('a new row lays out until its size is watched, and one gone is let go', async () => {
  const r = rail();
  try {
    r.settle();
    const added = r.addRow();
    const head = added.querySelector('.data-toggle-head');
    r.mutate(textOf(added));
    assert.equal(r.settle(), 1);
    assert.ok(r.sizes.has(head));
    r.mutate(textOf(added));
    assert.equal(r.settle(), 0);
    added.remove();
    r.mutate({ type: 'childList', target: r.row.parentElement });
    r.settle();
    assert.ok(!r.sizes.has(head));
  } finally {
    await r.close();
  }
});

test('the World Timeline coming or going lays the rail out', async () => {
  const r = rail();
  try {
    r.settle();
    const root = r.row.ownerDocument.documentElement;
    const follow = r.followed.find(({ element }) => element === root);
    assert.deepEqual(follow?.options, {
      attributes: true,
      attributeFilter: ['class'],
    });
    r.mutate({ type: 'attributes', attributeName: 'class', target: root });
    assert.equal(r.settle(), 1);
  } finally {
    await r.close();
  }
});

test('the left stack lines up with chat while they share a column', async () => {
  const r = rail();
  try {
    r.settle();
    const stack = r.row.ownerDocument.getElementById('left-panel-stack');
    startColumn.value = { top: 97, bottom: 431, start: 36, width: 394 };
    assert.match(stack.style.getPropertyValue('--left-stack-x'), /36px/);
    assert.equal(stack.style.width, '394px');
    assert.equal(
      stack.style.getPropertyValue('--side-panel-min-expanded-width'),
      '394px',
    );
    assert.equal(stack.style.getPropertyValue('--start-column-width'), '394px');
    assert.equal(r.settle(), 1);
    const before = r.layouts();
    const finished = [];
    stack.getAnimations = () => [
      {
        effect: { target: stack },
        finish: () => finished.push(r.layouts() - before),
      },
    ];
    startColumn.value = null;
    // At once: chat measures the panels as it leaves the column.
    assert.equal(r.layouts(), before + 1);
    assert.deepEqual(finished, [0, 1], 'measured and shown in place');
    assert.equal(stack.style.getPropertyValue('--left-stack-x'), '');
    assert.equal(stack.style.width, '');
    assert.equal(r.settle(), 1);
  } finally {
    startColumn.value = null;
    await r.close();
  }
});

test('panels chat uncovers in the same column are measured again', async () => {
  const r = rail();
  try {
    startColumn.value = { top: 97, bottom: 431, start: 36, width: 394 };
    const uncovered = coverStartPanels(() => {});
    r.settle();
    const stack = r.row.ownerDocument.getElementById('left-panel-stack');
    const finished = [];
    const easing = (target, transitionProperty) => ({
      effect: { target },
      transitionProperty,
      finish: () => finished.push(transitionProperty),
    });
    stack.getAnimations = () => [
      easing(r.row, 'visibility'),
      easing(r.row, 'color'),
    ];
    // Their content was hidden, and measured as empty.
    uncovered();
    assert.equal(r.settle(), 1);
    assert.deepEqual([...new Set(finished)], ['visibility']);
  } finally {
    startColumn.value = null;
    await r.close();
  }
});
