import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { installRailEdgeScroll } from './railEdgeScroll.js';

// A page with a left and a right rail of three items each, laid out by hand:
// happy-dom does no layout, so boxes and the clock are stubbed.
function page({ rtl = false } = {}) {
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

test('centre moves never inspect the DOM and edge moves share one frame', (t) => {
  const p = page();
  t.after(p.remove);
  const frames = new Map();
  let next = 0;
  p.window.requestAnimationFrame = (fn) => {
    frames.set(++next, fn);
    return next;
  };
  p.window.cancelAnimationFrame = (id) => frames.delete(id);
  const move = (x) => {
    const event = new p.window.PointerEvent('pointermove', { bubbles: true });
    Object.defineProperties(event, {
      clientX: { value: x },
      clientY: { value: 250 },
    });
    p.doc.body.dispatchEvent(event);
  };
  const lookup = t.mock.method(p.doc, 'querySelector');
  const boxes = [p.left, p.right].map((rail) =>
    t.mock.method(rail, 'getBoundingClientRect'),
  );
  const visible = t.mock.fn(() => true);
  p.left.checkVisibility = p.right.checkVisibility = visible;
  const width = t.mock.getter(p.doc.documentElement, 'clientWidth');
  for (let x = 800; x < 810; x++) move(x);
  assert.deepEqual(
    [lookup, ...boxes, visible, width].map((fn) => fn.mock.callCount()),
    [0, 0, 0, 0, 0],
  );
  assert.equal(frames.size, 0);
  move(20);
  move(800);
  assert.equal(
    frames.size,
    0,
    'returning to the centre drops the pending edge',
  );
  for (let x = 10; x < 20; x++) move(x);
  move(1580);
  assert.equal(frames.size, 1);
  assert.ok(boxes.every((fn) => fn.mock.callCount() === 0));
  frames.values().next().value();
  assert.ok(p.right.classList.contains('ui-rail--edge-hot'));
  assert.ok(!p.left.classList.contains('ui-rail--edge-hot'));
});

test('rail geometry follows direction changes, visibility and viewport resize', async (t) => {
  const p = page();
  t.after(p.remove);
  const leftBox = p.left.getBoundingClientRect;
  p.left.getBoundingClientRect = p.right.getBoundingClientRect;
  p.right.getBoundingClientRect = leftBox;
  p.doc.documentElement.dir = 'rtl';
  await new Promise((resolve) => setTimeout(resolve, 0));
  p.wheel(20, 120);
  assert.deepEqual(p.clicks, ['right-1']);
  p.advance(1000);
  p.doc.body.classList.add('ui-clean-view');
  assert.equal(p.wheel(20, 120).defaultPrevented, false);
  p.doc.body.classList.remove('ui-clean-view');
  Object.defineProperty(p.doc.documentElement, 'clientWidth', { value: 1200 });
  p.left.getBoundingClientRect = () => ({
    ...leftBox(),
    left: 1150,
    right: 1190,
  });
  p.window.dispatchEvent(new p.window.Event('resize'));
  p.wheel(1180, 120);
  assert.deepEqual(p.clicks, ['right-1', 'left-1']);
});
