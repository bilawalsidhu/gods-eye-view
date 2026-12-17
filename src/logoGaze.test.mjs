import test from 'node:test';
import assert from 'node:assert/strict';

import { installVueDom } from './testSupport/vueDom.mjs';
import { calculateLogoGaze, initLogoGaze } from './logoGaze.js';

const rect = { left: 100, top: 50, width: 80, height: 40 };

test('logo gaze is neutral when the cursor is centered', () => {
  assert.deepEqual(calculateLogoGaze(140, 70, rect), { x: 0, y: 0 });
});

test('logo gaze follows direction and caps at the requested offset', () => {
  const gaze = calculateLogoGaze(1140, 70, rect, 28);
  assert.ok(Math.abs(gaze.x - 28) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze uses the more visible default travel', () => {
  const gaze = calculateLogoGaze(1140, 70, rect);
  assert.ok(Math.abs(gaze.x - 34) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze ramps proportionally inside the full-gaze distance', () => {
  const gaze = calculateLogoGaze(300, 70, rect, 28);
  assert.ok(Math.abs(gaze.x - 14) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze preserves diagonal direction while staying bounded', () => {
  const gaze = calculateLogoGaze(640, 570, rect, 28);
  assert.ok(Math.abs(Math.hypot(gaze.x, gaze.y) - 28) < 1e-9);
  assert.ok(gaze.x > 0);
  assert.ok(gaze.y > 0);
});

test('logo gaze fails closed for invalid geometry', () => {
  assert.deepEqual(calculateLogoGaze(10, 10, { ...rect, width: 0 }), {
    x: 0,
    y: 0,
  });
  assert.deepEqual(calculateLogoGaze(Number.NaN, 10, rect), { x: 0, y: 0 });
});

/** A page with one gaze logo, its observers and frames driven by the test. */
function gazePage(t, markup) {
  const unregister = installVueDom();
  document.body.innerHTML = markup;
  const logo = document.querySelector('[data-logo-gaze]');
  let box = rect;
  const bounds = t.mock.method(logo, 'getBoundingClientRect', () => box);
  let visible = true;
  logo.checkVisibility = () => visible;
  const observers = [];
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) {
      this.targets.add(target);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  window.ResizeObserver = class extends FakeObserver {};
  window.MutationObserver = class extends FakeObserver {};
  const frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  window.cancelAnimationFrame = () => {};
  window.fetch = async () => ({
    ok: true,
    text: async () =>
      '<svg xmlns="http://www.w3.org/2000/svg"><g id="globe"/><g id="globe_cage"/></svg>',
  });
  const remove = initLogoGaze();
  t.after(() => {
    remove();
    unregister();
  });
  return {
    logo,
    bounds,
    setBox: (next) => (box = next),
    hide: () => (visible = false),
    /** What the browser reports after `node` changed. */
    changed(node) {
      for (const observer of observers)
        if (observer.targets.has(node)) observer.callback([], observer);
    },
    move(clientX, clientY) {
      window.dispatchEvent(
        new PointerEvent('pointermove', { clientX, clientY }),
      );
    },
    /** Run frames until the gaze settles. */
    settle() {
      for (let i = 0; frames.length && i < 1000; i++) frames.shift()();
    },
    globe: () => logo.querySelector('#globe')?.getAttribute('transform'),
  };
}

const transformFor = (x, y, box) => {
  const gaze = calculateLogoGaze(x, y, box);
  return `translate(${gaze.x.toFixed(2)} ${gaze.y.toFixed(2)})`;
};

test('pointer moves read the logo box once, until its layout changes', (t) => {
  const p = gazePage(
    t,
    '<header id="bar"><h1><span data-logo-gaze></span></h1></header>',
  );
  for (let x = 300; x < 310; x++) p.move(x, 70);
  assert.equal(p.bounds.mock.callCount(), 1);
  const header = document.getElementById('bar');
  // Each thing that can move the box makes the next move read it again.
  const reread = (change) => {
    const before = p.bounds.mock.callCount();
    change();
    p.move(320, 70);
    p.move(321, 70);
    return p.bounds.mock.callCount() - before;
  };
  assert.equal(
    reread(() => p.changed(p.logo)),
    1,
    'its own size or attributes',
  );
  assert.equal(
    reread(() => p.changed(header)),
    1,
    'an ancestor',
  );
  assert.equal(
    reread(() => window.dispatchEvent(new Event('resize'))),
    1,
    'the viewport',
  );
  assert.equal(
    reread(() => {}),
    0,
    'nothing changed',
  );
});

test('while an ancestor transitions the box is read on every move', (t) => {
  const p = gazePage(
    t,
    '<header id="bar"><h1><span data-logo-gaze></span></h1></header>',
  );
  const header = document.getElementById('bar');
  const transition = (type) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'propertyName', { value: 'top' });
    header.dispatchEvent(event);
  };
  p.move(300, 70);
  transition('transitionrun');
  p.move(300, 70);
  p.bounds.mock.resetCalls();
  for (let x = 300; x < 305; x++) p.move(x, 70);
  assert.equal(p.bounds.mock.callCount(), 5);
  transition('transitionend');
  p.bounds.mock.resetCalls();
  for (let x = 300; x < 305; x++) p.move(x, 70);
  assert.equal(p.bounds.mock.callCount(), 1, 'read once more, then kept');
});

test('the gaze aims from the box where it is now', async (t) => {
  const p = gazePage(
    t,
    '<header id="bar"><h1><span data-logo-gaze></span></h1></header>',
  );
  for (let i = 0; i < 10 && !p.globe(); i++) await Promise.resolve();
  assert.ok(p.globe(), 'the inline logo loaded');
  p.move(300, 70);
  p.settle();
  assert.equal(p.globe(), transformFor(300, 70, rect));
  const moved = { left: 500, top: 50, width: 80, height: 40 };
  p.setBox(moved);
  p.changed(p.logo);
  p.move(300, 70);
  p.settle();
  assert.equal(p.globe(), transformFor(300, 70, moved));
});

test('a hidden loader logo is neither measured nor turned', async (t) => {
  const p = gazePage(
    t,
    '<div id="loading-screen"><span data-logo-gaze></span></div>',
  );
  for (let i = 0; i < 10 && !p.globe(); i++) await Promise.resolve();
  p.move(300, 70);
  p.settle();
  const shown = p.globe();
  p.hide();
  p.changed(document.getElementById('loading-screen'));
  p.move(600, 400);
  p.bounds.mock.resetCalls();
  for (let x = 600; x < 610; x++) p.move(x, 400);
  p.settle();
  assert.equal(p.bounds.mock.callCount(), 0);
  assert.equal(p.globe(), shown);
});
