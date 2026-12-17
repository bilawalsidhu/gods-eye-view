import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { installRailEdgeScroll } from './railEdgeScroll.js';

// A page with a left and a right rail of three items each, laid out by hand:
// happy-dom does no layout, so boxes and the clock are stubbed.
function page({ rtl = false, before = () => {} } = {}) {
  const window = new Window({ width: 1600, height: 900 });
  const doc = window.document;
  let now = 1000;
  const timers = new Map();
  let nextTimer = 1;
  window.performance.now = () => now;
  window.setTimeout = (fn, ms) => {
    const id = nextTimer++;
    timers.set(id, { fn, at: now + ms });
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
  Object.defineProperty(doc.documentElement, 'clientWidth', {
    configurable: true,
    get: () => 1600,
  });
  const box = (el, left, top, width, height) => {
    el.getBoundingClientRect = () => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    Object.defineProperty(el, 'offsetWidth', { get: () => width });
  };
  const clicks = [];
  const rail = (name, left) => {
    const el = doc.createElement('div');
    el.className = `ui-rail ui-rail--${name}`;
    box(el, left, 200, 40, 120);
    for (let i = 0; i < 3; i++) {
      const item = doc.createElement('button');
      item.className = 'ui-rail__item';
      item.dataset.railItem = `${name}-${i}`;
      item.setAttribute('aria-pressed', i === 0 ? 'true' : 'false');
      box(item, left + 4, 204 + i * 40, 32, 32);
      item.addEventListener('click', () => {
        clicks.push(item.dataset.railItem);
        for (const other of el.children)
          other.setAttribute('aria-pressed', String(other === item));
      });
      el.append(item);
    }
    doc.body.append(el);
    return el;
  };
  // In a right-to-left language the left stack's rail is on the right edge.
  const left = rail('left', rtl ? 1550 : 10);
  const right = rail('right', rtl ? 10 : 1550);
  before(window);
  const remove = installRailEdgeScroll(doc);
  const wheel = (
    x,
    deltaY,
    { deltaMode = 0, target = doc.body, y = 250 } = {},
  ) => {
    // happy-dom leaves clientX/clientY off these events, so they are set by hand.
    const at = (event) => {
      Object.defineProperty(event, 'clientX', { value: x });
      Object.defineProperty(event, 'clientY', { value: y });
      return event;
    };
    target.dispatchEvent(
      at(new window.PointerEvent('pointermove', { bubbles: true })),
    );
    const event = at(
      new window.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY,
        deltaMode,
      }),
    );
    target.dispatchEvent(event);
    return event;
  };
  const advance = (ms) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.fn();
    }
  };
  return { window, doc, left, right, clicks, wheel, advance, remove };
}

test('a wheel in the left strip steps that rail and keeps the globe from zooming', () => {
  const p = page();
  const event = p.wheel(20, 120);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(p.clicks, ['left-1']);
  p.remove();
});

test('a line-based mouse wheel steps one panel per notch', () => {
  const p = page();
  p.wheel(20, 3, { deltaMode: 1 });
  p.advance(600);
  p.wheel(20, 3, { deltaMode: 1 });
  assert.deepEqual(p.clicks, ['left-1', 'left-2']);
  p.remove();
});

test('a rail hidden by clean view or recording leaves the wheel to the globe', () => {
  const p = page();
  p.left.checkVisibility = () => false;
  const event = p.wheel(20, 120);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);
  p.remove();
});

test('right to left: the wheel at each screen edge steps the rail on that edge', () => {
  const p = page({ rtl: true });
  p.wheel(1580, 120);
  p.advance(600);
  p.wheel(20, 120);
  assert.deepEqual(p.clicks, ['left-1', 'right-1']);
  p.remove();
});

test('after a step, the wheel goes back to the page once the coasting is over', () => {
  const p = page();
  p.wheel(20, 120);
  // The pointer moves off the strip while the gesture still coasts.
  let event;
  for (let i = 0; i < 20; i++) {
    p.advance(100);
    event = p.wheel(800, 30);
  }
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(p.clicks, ['left-1']);
  p.remove();
});

test('a held step is dropped when the pointer leaves the strip, even if it comes back', () => {
  const p = page();
  p.wheel(20, 120);
  p.advance(250);
  p.wheel(20, -120); // turns round: a second step, held for the gap
  p.wheel(800, 0); // leaves the strip
  p.wheel(20, 0); // and returns before the gap ends
  p.advance(600);
  assert.deepEqual(p.clicks, ['left-1']);
  p.remove();
});

test('removing it stops edge scrolling', () => {
  const p = page();
  p.remove();
  const event = p.wheel(20, 120);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);
});

test('a sideways move mid-swipe neither turns the gesture round nor steps again', () => {
  const p = page();
  p.wheel(20, 60);
  p.advance(50);
  const sideways = p.wheel(20, 0);
  p.advance(50);
  p.wheel(20, 40); // the same swipe coasting on
  assert.equal(sideways.defaultPrevented, false);
  assert.deepEqual(p.clicks, ['left-1']);
  p.remove();
});

test('an open dialog near the edge keeps its own wheel', () => {
  const p = page();
  const dialog = p.doc.createElement('dialog');
  p.doc.body.append(dialog);
  const event = p.wheel(20, 120, { target: dialog });
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);
  p.remove();
});

test('a wheel in the left strip above or below the rail box does not step or preventDefault', () => {
  const p = page();
  const above = p.wheel(20, -120, { y: 50 });
  const below = p.wheel(20, -120, { y: 800 });
  assert.equal(above.defaultPrevented, false);
  assert.equal(below.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);
  p.remove();
});

test('with no panel open, a wheel in the margin beside the rail does not step, while a wheel on the rail itself still steps', () => {
  const p = page();
  for (const item of p.left.children)
    item.setAttribute('aria-pressed', 'false');

  // Margin beside the rail (target is body, not inside the rail): ignored.
  const marginEvent = p.wheel(56, -120, { y: 250, target: p.doc.body });
  assert.equal(marginEvent.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);

  // Directly on the rail itself: still steps (wheel-up wraps to last item).
  const onRailEvent = p.wheel(25, -120, { y: 250, target: p.left });
  assert.equal(onRailEvent.defaultPrevented, true);
  assert.deepEqual(p.clicks, ['left-2']);
  p.remove();
});

/** Layout observers the test reports through, as the browser would. */
function fakeObservers(window) {
  const made = [];
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      made.push(this);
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
  return {
    changed(node) {
      for (const observer of made)
        if (observer.targets.has(node)) observer.callback([], observer);
    },
  };
}

/** A page whose layout reads are counted, and pointer moves at (x, y). */
function countedPage(t, options) {
  let observers;
  const p = page({
    ...options,
    before: (window) => (observers = fakeObservers(window)),
  });
  t.after(p.remove);
  const reads = {
    lookups: t.mock.method(p.doc, 'querySelector'),
    boxes: [p.left, p.right].map((rail) =>
      t.mock.method(rail, 'getBoundingClientRect'),
    ),
    width: t.mock.getter(p.doc.documentElement, 'clientWidth'),
  };
  const counts = () => [
    reads.lookups.mock.callCount(),
    ...reads.boxes.map((fn) => fn.mock.callCount()),
    reads.width.mock.callCount(),
  ];
  const move = (x, y = 250) => {
    const event = new p.window.PointerEvent('pointermove', { bubbles: true });
    Object.defineProperties(event, {
      clientX: { value: x },
      clientY: { value: y },
    });
    p.doc.body.dispatchEvent(event);
  };
  const hot = () =>
    [p.left, p.right]
      .filter((rail) => rail.classList.contains('ui-rail--edge-hot'))
      .map((rail) => rail.className.match(/ui-rail--(left|right)/)[1]);
  return { ...p, observers, counts, move, hot };
}

test('moves across the middle of the screen read no layout', (t) => {
  const p = countedPage(t);
  p.move(20); // the first move reads the rails
  p.move(400);
  const before = p.counts();
  for (let x = 100; x < 1500; x += 50) p.move(x);
  assert.deepEqual(p.counts(), before);
  assert.deepEqual(p.hot(), []);
});

test('moves along an edge reuse the rails’ boxes until their layout changes', (t) => {
  const p = countedPage(t);
  p.move(20);
  assert.deepEqual(p.hot(), ['left']);
  const before = p.counts();
  for (let y = 210; y < 300; y += 10) p.move(20, y);
  assert.deepEqual(p.counts(), before);
  // Changing rails places the highlight (its own reads), and no more.
  p.move(1580);
  assert.deepEqual(p.hot(), ['right']);
  // The left rail moves down: what it reports makes the next move read it.
  const box = p.left.getBoundingClientRect();
  p.left.getBoundingClientRect = () => ({
    ...box,
    top: 500,
    bottom: 620,
  });
  p.observers.changed(p.left);
  p.move(20, 250);
  assert.deepEqual(p.hot(), [], 'beside where it was');
  p.move(20, 550);
  assert.deepEqual(p.hot(), ['left'], 'beside where it is');
});

test('while a rail’s stack moves, each edge move reads the rails again', (t) => {
  const p = countedPage(t);
  p.move(20);
  const transition = (type) => {
    const event = new p.window.Event(type, { bubbles: true });
    Object.defineProperty(event, 'propertyName', { value: 'top' });
    p.doc.body.dispatchEvent(event);
  };
  transition('transitionrun');
  p.move(20);
  const during = p.counts();
  p.move(21);
  p.move(22);
  assert.ok(p.counts()[1] >= during[1] + 2, 'read on each move');
  transition('transitionend');
  p.move(23);
  const after = p.counts();
  p.move(24);
  p.move(25);
  assert.deepEqual(p.counts(), after, 'kept again once it ends');
});

test('the wheel decides from where the rails are now, reported or not', (t) => {
  const p = countedPage(t);
  p.move(20, 250);
  assert.deepEqual(p.hot(), ['left']);
  // The rail moves away with no report yet: the wheel beside where it was is
  // the globe's.
  const box = p.left.getBoundingClientRect();
  p.left.getBoundingClientRect = () => ({ ...box, top: 500, bottom: 620 });
  const wheel = new p.window.WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY: 120,
  });
  Object.defineProperties(wheel, {
    clientX: { value: 20 },
    clientY: { value: 250 },
  });
  p.doc.body.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, false);
  assert.deepEqual(p.clicks, []);
  assert.deepEqual(p.hot(), []);
});

test('a window resize reads the viewport width again', (t) => {
  const p = countedPage(t, { rtl: false });
  p.move(20);
  // The window narrows and the right rail comes with its edge.
  Object.defineProperty(p.doc.documentElement, 'clientWidth', {
    configurable: true,
    get: () => 1200,
  });
  const box = p.right.getBoundingClientRect();
  p.right.getBoundingClientRect = () => ({
    ...box,
    left: 1150,
    right: 1190,
  });
  p.window.dispatchEvent(new p.window.Event('resize'));
  p.move(1180);
  assert.deepEqual(p.hot(), ['right']);
});

test('a rail added to the page later is found by the next move along its edge', (t) => {
  const p = countedPage(t);
  p.right.remove();
  p.move(1580);
  assert.deepEqual(p.hot(), []);
  p.doc.body.append(p.right);
  p.move(1580);
  assert.deepEqual(p.hot(), ['right']);
});
