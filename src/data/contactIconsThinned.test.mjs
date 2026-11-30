import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from './aircraftIconLayer.js';

/** A draw set that keeps the last item written for each id. */
function fakeDrawSet() {
  const items = new Map();
  return {
    id: 'fake',
    show: true,
    items,
    upsert(list) {
      for (const item of list) items.set(item.id, item);
    },
    remove(ids) {
      for (const id of ids) items.delete(id);
    },
    clear: () => items.clear(),
    dispose() {},
  };
}

function icon(id) {
  return {
    id,
    pos: { x: 1, y: 2, z: 3 },
    motion: { kind: 'hold', courseDeg: 0 },
    course: 0,
    size: [20, 20],
    scale: 1,
    show: true,
  };
}

test('a thinned icon is not drawn and not shown, whatever its item says', () => {
  const set = fakeDrawSet();
  const icons = createContactIcons(set);
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.flush();
  assert.equal(icons.thinned('a'), true);
  assert.equal(icons.shown('a'), false);
  assert.equal(set.items.get('a').show, false);
  // Its own item is untouched, so the layer's show state survives.
  assert.equal(icons.item('a').show, true);

  icons.setThinned('a', false);
  icons.flush();
  assert.equal(icons.shown('a'), true);
  assert.equal(set.items.get('a').show, true);
});

test('thinning and the time-drawn mask hide an icon independently', () => {
  const set = fakeDrawSet();
  const icons = createContactIcons(set);
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.setUnseen('a', true);
  icons.setThinned('a', false);
  icons.flush();
  assert.equal(set.items.get('a').show, false, 'still unseen');
  icons.setUnseen('a', false);
  icons.flush();
  assert.equal(set.items.get('a').show, true);
});

test('an update to a thinned icon keeps it hidden', () => {
  const set = fakeDrawSet();
  const icons = createContactIcons(set);
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.update('a', { course: 90 });
  icons.flush();
  assert.equal(set.items.get('a').show, false);
  assert.equal(set.items.get('a').course, 90);
});

test('a removed icon forgets that it was thinned', () => {
  const icons = createContactIcons(fakeDrawSet());
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.remove('a');
  icons.put(icon('a'));
  assert.equal(icons.thinned('a'), false);
  assert.equal(icons.shown('a'), true);
});
