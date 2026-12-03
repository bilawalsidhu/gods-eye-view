import test from 'node:test';
import assert from 'node:assert/strict';
import { cockpitLauncherFocusTarget } from './cockpitLauncherFocus.js';

const element = (shown) => ({ getClientRects: () => (shown ? [{}] : []) });

function doc(toggle, rail) {
  return {
    getElementById: (id) => (id === 'cockpit-radio-toggle-btn' ? toggle : null),
    querySelector: (selector) =>
      selector === '[data-cockpit-rail-item="radio"]' ? rail : null,
  };
}

test('a closed launcher returns focus to its shown toggle', () => {
  const toggle = element(true);
  assert.equal(
    cockpitLauncherFocusTarget(doc(toggle, element(false)), 'radio'),
    toggle,
  );
});

test('behind the desktop rail, focus goes to the rail item', () => {
  const rail = element(true);
  assert.equal(
    cockpitLauncherFocusTarget(doc(element(false), rail), 'radio'),
    rail,
  );
  const held = element(false);
  assert.equal(
    cockpitLauncherFocusTarget(doc(null, rail), 'radio', held),
    rail,
  );
});
