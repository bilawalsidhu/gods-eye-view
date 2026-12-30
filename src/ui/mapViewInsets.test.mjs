import test from 'node:test';
import assert from 'node:assert/strict';

import { mapViewInsets } from './mapViewInsets.js';

const panel = (left, top, width, height, style = {}) => ({
  style: { display: 'block', visibility: 'visible', ...style },
  getBoundingClientRect: () => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  }),
});

const docWith = (panels) => ({
  querySelectorAll: () => panels,
  defaultView: { getComputedStyle: (element) => element.style },
});

const canvas = { left: 0, top: 0, right: 1600, bottom: 900 };

test('mapViewInsets counts each open panel against the edge cheapest to keep clear of', () => {
  const insets = mapViewInsets(
    canvas,
    docWith([
      panel(8, 60, 360, 800), // left rail
      panel(1220, 60, 372, 820), // Context on the right
      panel(650, 820, 300, 64), // voice dock along the bottom
    ]),
  );
  assert.deepEqual(insets, { left: 368, right: 380, top: 0, bottom: 80 });
});

test('a phone sheet counts against the bottom, not the side it nearly spans', () => {
  const phone = { left: 0, top: 0, right: 390, bottom: 844 };
  const insets = mapViewInsets(phone, docWith([panel(10, 280, 370, 496)]));
  assert.deepEqual(insets, { left: 0, right: 0, top: 0, bottom: 564 });
});

test('mapViewInsets skips hidden, empty and off-canvas panels', () => {
  const insets = mapViewInsets(
    canvas,
    docWith([
      panel(8, 60, 360, 800, { display: 'none' }),
      panel(8, 60, 360, 800, { visibility: 'hidden' }),
      panel(1220, 60, 0, 820),
      panel(1700, 60, 300, 800),
    ]),
  );
  assert.deepEqual(insets, { left: 0, right: 0, top: 0, bottom: 0 });
  assert.deepEqual(mapViewInsets(canvas, null), {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  });
});

test('chat beside the dock counts as a panel over the map', () => {
  const asked = [];
  mapViewInsets(canvas, {
    ...docWith([]),
    querySelectorAll: (selector) => {
      asked.push(selector);
      return [];
    },
  });
  // Open at either height; the minimized bar is part of the dock's line.
  assert.match(
    asked[0],
    /\[data-beside-dock\]:not\(\[data-beside-dock='bar'\]\)/,
  );
});
