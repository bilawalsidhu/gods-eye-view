import assert from 'node:assert/strict';
import test from 'node:test';

import { VisualSettings } from './visualSettings.js';

function row() {
  const classes = new Set();
  return {
    classList: {
      contains: (name) => classes.has(name),
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
    },
  };
}

test('the HUD window reset row appears and hides with the HUD', async (t) => {
  const priorDocument = globalThis.document;
  globalThis.document = {
    documentElement: { dataset: {} },
    getElementById: () => null,
  };
  t.after(() => {
    globalThis.document = priorDocument;
  });
  const hud = { visible: true };
  const hudLayoutRow = row();
  const hudWindowsRow = row();
  const owner = new VisualSettings({
    viewer: { scene: { fog: { enabled: false } } },
    services: {
      governorRequestRender() {},
      holdContinuousRender() {},
      releaseContinuousRender() {},
    },
    elements: {
      _hudBtn: row(),
      _hudLayoutRow: hudLayoutRow,
      _hudWindowsRow: hudWindowsRow,
    },
    operations: {},
    readHud: () => hud,
  });
  owner._scheduleAdaptivePanelLayout = () => {};

  owner._updateHudButtonState();
  assert.equal(
    hudWindowsRow.classList.contains('visible'),
    true,
    'the reset row is shown with a visible HUD, so its button is reachable',
  );
  assert.equal(hudLayoutRow.classList.contains('visible'), true);

  hud.visible = false;
  owner._updateHudButtonState();
  assert.equal(hudWindowsRow.classList.contains('visible'), false);
  assert.equal(hudLayoutRow.classList.contains('visible'), false);
  owner.destroy();
});
