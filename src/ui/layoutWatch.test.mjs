import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createLayoutWatch } from './layoutWatch.js';

/**
 * Observers a test drives: `deliver(node)` runs the callback of every
 * observer watching `node`, as the browser would after a change.
 */
function fakeObservers(window) {
  const made = [];
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Map();
      made.push(this);
    }
    observe(target, options) {
      this.targets.set(target, options);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  window.ResizeObserver = class extends FakeObserver {};
  window.MutationObserver = class extends FakeObserver {};
  return {
    made,
    watching: (node) => made.filter((observer) => observer.targets.has(node)),
    deliver(node) {
      for (const observer of made)
        if (observer.targets.has(node)) observer.callback([], observer);
    },
  };
}

function page() {
  const window = new Window({ width: 1200, height: 800 });
  const doc = window.document;
  doc.body.innerHTML =
    '<main><aside id="stack"><nav id="rail"><b id="item"></b></nav></aside>' +
    '<section id="other"><i id="inner"></i></section></main>';
  const observers = fakeObservers(window);
  const changes = { count: 0 };
  const watch = createLayoutWatch(window, () => (changes.count += 1));
  const el = (id) => doc.getElementById(id);
  // happy-dom leaves the animation fields off its events: set them here.
  const fire = (target, type, fields) => {
    const event = new window.Event(type, { bubbles: true });
    for (const [key, value] of Object.entries(fields))
      Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
  };
  return { window, doc, observers, changes, watch, el, fire };
}

test('a watched box is reported changed by its own and its ancestors’ size, attributes and children', () => {
  const p = page();
  const rail = p.el('rail');
  p.watch.watch(rail);
  assert.equal(p.watch.cacheable, true);
  // Size and attributes of the rail and every ancestor up to the root
  // element, and the rail's content.
  for (const node of [p.el('stack'), p.doc.body, p.doc.documentElement])
    assert.equal(p.observers.watching(node).length, 2, node.tagName);
  assert.equal(p.observers.watching(rail).length, 3);
  for (const node of [rail, p.el('stack'), p.doc.body]) {
    const before = p.changes.count;
    p.observers.deliver(node);
    assert.ok(p.changes.count > before, node.tagName);
  }
  // Its own content is watched in depth; a sibling's is not.
  const content = p.observers.made.find(
    (observer) => observer.targets.get(rail)?.subtree,
  );
  assert.deepEqual(content.targets.get(rail), {
    childList: true,
    characterData: true,
    subtree: true,
  });
  assert.equal(p.observers.watching(p.el('other')).length, 0);
  // Watching again observes nothing twice.
  const counts = p.observers.made.map((observer) => observer.targets.size);
  p.watch.watch(rail);
  assert.deepEqual(
    p.observers.made.map((observer) => observer.targets.size),
    counts,
  );
});

test('a resize, and a scroll of the page or an ancestor, report a change; a scroll elsewhere does not', () => {
  const p = page();
  p.watch.watch(p.el('rail'));
  p.window.dispatchEvent(new p.window.Event('resize'));
  assert.equal(p.changes.count, 1);
  p.doc.dispatchEvent(new p.window.Event('scroll'));
  assert.equal(p.changes.count, 2);
  p.el('stack').dispatchEvent(new p.window.Event('scroll'));
  assert.equal(p.changes.count, 3);
  p.el('other').dispatchEvent(new p.window.Event('scroll'));
  assert.equal(p.changes.count, 3);
});

test('a transition on the element or an ancestor moves its box until it ends', () => {
  const p = page();
  const rail = p.el('rail');
  p.watch.watch(rail);
  assert.equal(p.watch.moving(rail), false);
  p.fire(p.el('stack'), 'transitionrun', { propertyName: 'top' });
  assert.equal(p.watch.moving(rail), true);
  assert.equal(p.changes.count, 1);
  p.fire(rail, 'animationstart', { animationName: 'slide' });
  p.fire(p.el('stack'), 'transitionend', { propertyName: 'top' });
  assert.equal(p.watch.moving(rail), true, 'its own animation still runs');
  p.fire(rail, 'animationcancel', { animationName: 'slide' });
  assert.equal(p.watch.moving(rail), false);
  assert.equal(p.changes.count, 4);
});

test('a descendant moves the box only by a property that can size it', () => {
  const p = page();
  const rail = p.el('rail');
  const item = p.el('item');
  p.watch.watch(rail);
  for (const propertyName of [
    'background-color',
    'color',
    'box-shadow',
    'opacity',
  ])
    p.fire(item, 'transitionrun', { propertyName });
  assert.equal(p.watch.moving(rail), false);
  assert.equal(p.changes.count, 0);
  p.fire(item, 'transitionrun', { propertyName: 'width' });
  assert.equal(p.watch.moving(rail), true);
  p.fire(item, 'transitionend', { propertyName: 'width' });
  assert.equal(p.watch.moving(rail), false);
});

test('pseudo-elements and unrelated elements never move the box', () => {
  const p = page();
  const rail = p.el('rail');
  p.watch.watch(rail);
  p.fire(rail, 'animationstart', {
    animationName: 'pulse',
    pseudoElement: '::after',
  });
  p.fire(p.el('inner'), 'transitionrun', { propertyName: 'top' });
  assert.equal(p.watch.moving(rail), false);
  assert.equal(p.changes.count, 0);
});

test('an animation already running when the watch starts moves the box', () => {
  const p = page();
  const rail = p.el('rail');
  p.doc.getAnimations = () => [
    {
      effect: { target: p.el('stack') },
      playState: 'running',
      animationName: 'pulse',
    },
    { effect: { target: p.el('inner') }, playState: 'running' },
    {
      effect: { target: rail },
      playState: 'paused',
      transitionProperty: 'top',
    },
  ];
  p.watch.watch(rail);
  assert.equal(p.watch.moving(rail), true);
  p.fire(p.el('stack'), 'animationend', { animationName: 'pulse' });
  assert.equal(p.watch.moving(rail), false);
});

test('an animated element taken out of the page stops counting', () => {
  const p = page();
  const rail = p.el('rail');
  p.watch.watch(rail);
  const stack = p.el('stack');
  p.fire(stack, 'transitionrun', { propertyName: 'top' });
  assert.equal(p.watch.moving(rail), true);
  stack.remove();
  assert.equal(p.watch.moving(rail), false);
});

test('disconnect stops every report', () => {
  const p = page();
  p.watch.watch(p.el('rail'));
  p.watch.disconnect();
  assert.ok(p.observers.made.every((observer) => !observer.targets.size));
  p.window.dispatchEvent(new p.window.Event('resize'));
  p.fire(p.el('stack'), 'transitionrun', { propertyName: 'top' });
  assert.equal(p.changes.count, 0);
});

test('without the observers nothing is cacheable', () => {
  const window = new Window();
  window.ResizeObserver = undefined;
  const watch = createLayoutWatch(window, () => {});
  assert.equal(watch.cacheable, false);
  assert.equal(watch.moving(window.document.body), true);
});
