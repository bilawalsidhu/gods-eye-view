import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bubbleLines, bubblePath, placeBubble } from './speechBubble.js';

test('a label is read as a name and one fact', () => {
  for (const [label, name, fact] of [
    ['Tokyo Skytree, 634 m', 'Tokyo Skytree', '634 m'],
    ['LX Factory · opened 2008', 'LX Factory', 'opened 2008'],
    ['برج خليفة، 828 م', 'برج خليفة', '828 م'],
    ['Port of Sines', 'Port of Sines', null],
    ['Hall of 1,000 columns', 'Hall of 1,000 columns', null],
  ])
    assert.deepEqual(bubbleLines(label), { name, fact });
  assert.equal(bubbleLines('x'.repeat(120)).name.length, 48);
});

test('the bubble stands above and right of the thing, or where there is room', () => {
  const size = { width: 160, height: 46 };
  const view = { width: 390 };
  assert.deepEqual(placeBubble({ x: 100, y: 300 }, size, view), {
    x: 120,
    y: 230,
  });
  assert.deepEqual(placeBubble({ x: 300, y: 300 }, size, view), {
    x: 120,
    y: 230,
  });
  assert.deepEqual(placeBubble({ x: 100, y: 40 }, size, view), {
    x: 120,
    y: 64,
  });
});

test('the tail points at the thing from the side that faces it', () => {
  const points = (tip) =>
    bubblePath(160, 46, tip)
      .match(/L -?[\d.]+ -?[\d.]+/g)
      .map((step) => step.slice(2).split(' ').map(Number));
  const has = (tip, test) =>
    assert.ok(points(tip).some(test), JSON.stringify(tip));
  has({ x: -20, y: 70 }, ([x, y]) => x < 0 && y > 46);
  has({ x: 80, y: -30 }, ([, y]) => y < 0);
  has({ x: -30, y: 20 }, ([x, y]) => x < 0 && y > 0 && y < 46);
  has({ x: 200, y: 20 }, ([x]) => x > 160);
  assert.ok(
    points({ x: 80, y: 20 }).every(
      ([x, y]) => x >= 0 && x <= 160 && y >= 0 && y <= 46,
    ),
  );
});
