import assert from 'node:assert/strict';
import test from 'node:test';
import { VisualSettings } from './visualSettings.js';

test('revealing parameters keeps keyboard focus in view but scrolls for a pointer pick', () => {
  const frames = [];
  const reveals = [];
  const tile = { scrollIntoView: (options) => reveals.push(options) };
  const header = { getBoundingClientRect: () => ({ bottom: 60 }) };
  let keyboard = true;
  const panel = {
    scrollTop: 10,
    querySelector(selector) {
      if (selector === '.pp-header-row') return header;
      if (selector === '.visual-presets__style:focus-visible' && keyboard)
        return tile;
      return null;
    },
  };
  const reveal = () => {
    VisualSettings.prototype._revealStyleParameters.call({
      _parameters: {},
      _ppToggles: panel,
      _sliderPanel: { getBoundingClientRect: () => ({ top: 510 }) },
      _lifetime: { frame: (callback) => frames.push(callback) },
      _presentPanel() {},
      setPanelCollapsed() {},
    });
    while (frames.length) frames.shift()();
  };
  reveal();
  assert.deepEqual(reveals, [{ block: 'nearest', inline: 'nearest' }]);
  assert.equal(panel.scrollTop, 10);
  keyboard = false;
  reveal();
  assert.equal(reveals.length, 1);
  assert.equal(panel.scrollTop, 452);
});
