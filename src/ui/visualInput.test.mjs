import assert from 'node:assert/strict';
import test from 'node:test';
// Generated parameter rows render through Vue: styleParameters.test.mjs.
import { bindApplicationShortcuts } from './visualInput.js';

class Element {
  constructor(tagName = 'DIV', ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
  }
  addEventListener(type, listener, capture) {
    assert.notEqual(
      capture,
      true,
      'these controls must not preempt capture-phase surfaces',
    );
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type, event = {}) {
    for (const listener of [...(this.listeners.get(type) || [])])
      listener(event);
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  append(...children) {
    this.children.push(...children);
  }
  appendChild(child) {
    this.children.push(child);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  matches() {
    return ['INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName);
  }
}

function shortcuts() {
  const documentRef = new Element();
  const calls = [];
  const names = [
    'setStyle',
    'toggleHud',
    'toggleOrbit',
    'toggleCleanView',
    'toggleLayers',
    'cycleDetection',
    'toggleCctv',
    'copyCursorPoint',
    'toggleNorthLock',
  ];
  const actions = Object.fromEntries(
    names.map((name) => [name, (...args) => calls.push([name, ...args])]),
  );
  const controller = bindApplicationShortcuts({ documentRef, actions });
  const press = (key, target = new Element(), rest = {}) =>
    documentRef.emit('keydown', { key, target, ...rest });
  return { documentRef, calls, controller, press };
}

test('number keys select the six styles in the one mode order', () => {
  const f = shortcuts();
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', 'Space'])
    f.press(key);
  // Normal, FLIR, NVG, CRT, Noir, Anime.
  assert.deepEqual(
    f.calls,
    ['normal', 'thermal', 'surveillance', 'retro', 'noir', 'anime'].map(
      (style) => ['setStyle', style],
    ),
  );
});

test('letter shortcuts retain uppercase handling and existing actions', () => {
  const f = shortcuts();
  for (const key of ['H', 'o', 'V', 'f', 'D', 'c']) f.press(key);
  assert.deepEqual(
    f.calls,
    [
      'toggleHud',
      'toggleOrbit',
      'toggleCleanView',
      'toggleLayers',
      'cycleDetection',
      'toggleCctv',
    ].map((name) => [name]),
  );
});

for (const tag of ['INPUT', 'SELECT', 'TEXTAREA']) {
  test(`${tag} retains native editing`, () => {
    const f = shortcuts();
    for (const key of ['1', 'h', 'o', 'v', 'f', 'd', 'c', 'Escape'])
      f.press(key, new Element(tag));
    assert.deepEqual(f.calls, []);
  });
}

test('a held key still repeats its shortcut, and Shift is not a chord', () => {
  const f = shortcuts();
  f.press('h', new Element(), { repeat: true });
  f.press('C', new Element(), { shiftKey: true });
  assert.deepEqual(f.calls, [['toggleHud'], ['toggleCctv']]);
});

test('P copies the point under the mouse once per press, not while held', () => {
  const f = shortcuts();
  f.press('p');
  f.press('P', new Element(), { shiftKey: true });
  f.press('p', new Element(), { repeat: true });
  f.press('p', new Element('INPUT'));
  f.press('p', new Element(), { ctrlKey: true });
  assert.deepEqual(f.calls, [['copyCursorPoint'], ['copyCursorPoint']]);
});

test('Shift+N toggles north-lock once per press while plain N is left alone', () => {
  const f = shortcuts();
  f.press('n');
  f.press('N', new Element(), { shiftKey: true });
  f.press('N', new Element(), { shiftKey: true, repeat: true });
  f.press('N', new Element('INPUT'), { shiftKey: true });
  f.press('N', new Element(), { shiftKey: true, ctrlKey: true });
  assert.deepEqual(f.calls, [['toggleNorthLock']]);
});

test('browser and system chords on a shortcut key run no shortcut', () => {
  const f = shortcuts();
  for (const modifier of ['metaKey', 'ctrlKey', 'altKey'])
    for (const key of ['1', '6', 'h', 'o', 'v', 'f', 'd', 'c', 'C'])
      f.press(key, new Element(), { [modifier]: true });
  // Copying (Cmd+C, Ctrl+C) used to turn CCTV on and open the nearest camera.
  assert.deepEqual(f.calls, []);
  f.press('c');
  assert.deepEqual(f.calls, [['toggleCctv']]);
});

test('destroy synchronously removes shortcuts and a replacement binds once', () => {
  const f = shortcuts();
  f.controller.destroy();
  f.controller.destroy();
  f.press('h');
  assert.deepEqual(f.calls, []);
  assert.equal(f.documentRef.listeners.get('keydown').size, 0);
  const replacement = bindApplicationShortcuts({
    documentRef: f.documentRef,
    actions: { toggleHud: () => f.calls.push('new') },
  });
  f.press('h');
  assert.deepEqual(f.calls, ['new']);
  replacement.destroy();
});
