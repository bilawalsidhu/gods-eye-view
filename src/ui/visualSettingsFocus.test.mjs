import assert from 'node:assert/strict';
import test from 'node:test';
import { VisualSettings } from './visualSettings.js';

test('revealing parameters keeps keyboard focus in view but scrolls for a pointer pick', () => {
  const frames = [];
  const reveals = [];
  const tile = { scrollIntoView: (options) => reveals.push(options) };
  let keyboard = true;
  // The body scrolls; the panel around it does not.
  const body = {
    scrollTop: 10,
    getBoundingClientRect: () => ({ top: 60 }),
    querySelector(selector) {
      if (selector === '.visual-presets__style:focus-visible' && keyboard)
        return tile;
      return null;
    },
  };
  const panel = {
    querySelector: (selector) => (selector === '.pp-panel-body' ? body : null),
  };
  const reveal = () => {
    VisualSettings.prototype._revealStyleParameters.call({
      _parameters: {},
      _ppToggles: panel,
      _sliderPanel: { getBoundingClientRect: () => ({ top: 510 }) },
      _lifetime: { frame: (callback) => frames.push(callback) },
      _presentPanel() {},
      setPanelCollapsed(id, collapsed, options) {
        assert.equal(options.uncover, false, 'chat stays open over the panel');
      },
    });
    while (frames.length) frames.shift()();
  };
  reveal();
  assert.deepEqual(reveals, [{ block: 'nearest', inline: 'nearest' }]);
  assert.equal(body.scrollTop, 10);
  keyboard = false;
  reveal();
  assert.equal(reveals.length, 1);
  assert.equal(body.scrollTop, 452);
});
