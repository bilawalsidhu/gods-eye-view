import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PanelRoom } from './panelRoom.js';

/** Two sides with one open panel each, in a window of `size.width`. */
function sides({ width = 768, rtl = false } = {}) {
  document.body.innerHTML = `
    <div id="left"><section data-panel-id="layers"></section></div>
    <div id="right"><section data-panel-id="context"></section></div>`;
  const left = document.getElementById('left');
  const right = document.getElementById('right');
  const [layers] = left.children;
  const [context] = right.children;
  const size = { width };
  const box = (panel, start, wide) => {
    panel.getBoundingClientRect = () => {
      if (panel.classList.contains('collapsed'))
        return { left: 0, right: 0, width: 0 };
      const from = start();
      const across = wide();
      const at = rtl ? size.width - from - across : from;
      return { left: at, right: at + across, width: across };
    };
  };
  const reach = { layers: 288 };
  box(
    layers,
    () => 100,
    () => reach.layers,
  );
  box(
    context,
    () => size.width - 52 - 330,
    () => 330,
  );
  const room = new PanelRoom();
  const present = (panel, { collapsed, auto }) => {
    panel.classList.toggle('collapsed', collapsed);
    panel.classList.toggle('accordion-collapsed', auto === 'accordion');
  };
  const open = (panel) => !panel.classList.contains('collapsed');
  return {
    left,
    right,
    layers,
    context,
    size,
    reach,
    present,
    room,
    settle: (latest = null) =>
      room.settle({ left, right, width: size.width, latest, present }),
    shown: () => [open(layers), open(context)],
  };
}

test('with room for both, both stay open', () => {
  const f = sides({ width: 1024 });
  f.settle(f.left);
  assert.deepEqual(f.shown(), [true, true]);
});

for (const rtl of [false, true])
  test(`without room, the panel opened last stays (${rtl ? 'right to left' : 'left to right'})`, () => {
    const a = sides({ rtl });
    a.settle(a.left);
    assert.deepEqual(a.shown(), [true, false]);
    const b = sides({ rtl });
    b.settle(b.right);
    assert.deepEqual(b.shown(), [false, true]);
  });

test('both open as the page starts: Context stays', () => {
  const f = sides();
  f.settle();
  assert.deepEqual(f.shown(), [false, true]);
});

test('the folded panel returns when the other closes', () => {
  const f = sides();
  f.settle(f.right);
  f.present(f.context, { collapsed: true, auto: null });
  f.settle(f.right);
  assert.deepEqual(f.shown(), [true, false]);
});

test('the folded panel returns when the window has room, and not before', () => {
  const f = sides();
  f.settle(f.right);
  f.size.width = 777;
  f.settle(f.right);
  assert.deepEqual(f.shown(), [false, true]);
  f.size.width = 778;
  f.settle(f.right);
  assert.deepEqual(f.shown(), [true, true]);
  f.settle(f.right);
  assert.deepEqual(f.shown(), [true, true], 'and it stays');
});

test('opening the folded panel folds the other', () => {
  const f = sides();
  f.settle(f.right);
  f.present(f.layers, { collapsed: false, auto: null });
  f.settle(f.left);
  assert.deepEqual(f.shown(), [true, false]);
});

test('a folded panel the person then closes stays closed', () => {
  const f = sides();
  f.settle(f.right);
  f.present(f.layers, { collapsed: true, auto: null });
  f.present(f.context, { collapsed: true, auto: null });
  f.settle(f.right);
  assert.deepEqual(f.shown(), [false, false]);
});

test('a narrower panel taking the place of the one that stayed lets the other back', () => {
  const f = sides({ width: 800 });
  f.reach.layers = 360;
  f.settle(f.left);
  assert.deepEqual(f.shown(), [true, false]);
  assert.equal(f.room.holds(f.context), true);
  f.reach.layers = 288;
  f.settle(f.left);
  assert.deepEqual(f.shown(), [true, true]);
});

test('another panel opened beside a folded one is settled in its place', () => {
  const f = sides();
  f.settle(f.right);
  const visual = document.createElement('section');
  visual.setAttribute('data-panel-id', 'visual');
  visual.getBoundingClientRect = () =>
    visual.classList.contains('collapsed')
      ? { left: 0, right: 0, width: 0 }
      : { left: 100, right: 388, width: 288 };
  f.left.append(visual);
  f.settle(f.right);
  assert.equal(visual.classList.contains('collapsed'), true);
  assert.deepEqual(f.shown(), [false, true]);
});
