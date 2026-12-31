import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { holdLeftPanelEdge, panelEdge, togglePanelEdge } from './panelEdge.js';

test('left panels held beside their rail go back over it once let go', (t) => {
  const over = (side) =>
    document.body.classList.contains(`panels-edge-${side}`);
  t.after(() => {
    holdLeftPanelEdge(false);
    for (const side of ['left', 'right'])
      if (panelEdge.value[side]) togglePanelEdge(side);
  });
  togglePanelEdge('left');
  togglePanelEdge('right');
  assert.deepEqual([over('left'), over('right')], [true, true]);
  holdLeftPanelEdge(true);
  assert.deepEqual([over('left'), over('right')], [false, true]);
  assert.equal(panelEdge.value.left, true, 'the setting stands');
  holdLeftPanelEdge(false);
  assert.equal(over('left'), true);
});
