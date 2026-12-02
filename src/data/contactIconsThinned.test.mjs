import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from './aircraftIconLayer.js';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';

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
  const draw = fakeDrawPort();
  const icons = createContactIcons(draw.icons({ id: 'thinned' }));
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.flush();
  assert.equal(icons.thinned('a'), true);
  assert.equal(icons.shown('a'), false);
  assert.equal(draw.set('thinned').items.get('a').show, false);
  // Its own item is untouched, so the layer's show state survives.
  assert.equal(icons.item('a').show, true);

  icons.setThinned('a', false);
  icons.flush();
  assert.equal(icons.shown('a'), true);
  assert.equal(draw.set('thinned').items.get('a').show, true);
});

test('thinning and the time-drawn mask hide an icon independently', () => {
  const draw = fakeDrawPort();
  const icons = createContactIcons(draw.icons({ id: 'thinned' }));
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.setUnseen('a', true);
  icons.setThinned('a', false);
  icons.flush();
  assert.equal(draw.set('thinned').items.get('a').show, false, 'still unseen');
  icons.setUnseen('a', false);
  icons.flush();
  assert.equal(draw.set('thinned').items.get('a').show, true);
});

test('an update to a thinned icon keeps it hidden', () => {
  const draw = fakeDrawPort();
  const icons = createContactIcons(draw.icons({ id: 'thinned' }));
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.update('a', { course: 90 });
  icons.flush();
  assert.equal(draw.set('thinned').items.get('a').show, false);
  assert.equal(draw.set('thinned').items.get('a').course, 90);
});

test('a removed icon forgets that it was thinned', () => {
  const draw = fakeDrawPort();
  const icons = createContactIcons(draw.icons({ id: 'thinned' }));
  icons.put(icon('a'));
  icons.setThinned('a', true);
  icons.remove('a');
  icons.put(icon('a'));
  assert.equal(icons.thinned('a'), false);
  assert.equal(icons.shown('a'), true);
});
