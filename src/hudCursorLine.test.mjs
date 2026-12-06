// The Intel HUD's cursor line: the point under the mouse in the bottom-left
// corner, and the "lat, lon" text the P key copies.
//
// hud.js imports `mgrs`, which Node's ESM loader cannot read named exports
// from, so a module hook swaps it for a stub before the import (the same
// setup as hudPageVisibility.test.mjs). The stub refuses the poles, as MGRS
// does past 84°N and 80°S.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { hudReadouts } from './testSupport/hudReadouts.mjs';
import { fakeCameraPort } from './testSupport/fakeCameraPort.mjs';

const MGRS_STUB_URL = 'gev-test-stub:mgrs-cursor';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'mgrs') return { url: MGRS_STUB_URL, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === MGRS_STUB_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source:
          'export function forward([, lat]) { if (lat > 84) throw new Error("polar"); return "14RPU20834847"; }\nexport default { forward };\n',
      };
    }
    return next(url, context);
  },
});

const { IntelHUD } = await import('./hud.js');

function makeHud() {
  const { elements, publish } = hudReadouts();
  const hud = new IntelHUD({}, { publish, camera: fakeCameraPort().port });
  hud._visible = true;
  return { hud, line: () => elements.get('hud-cursor').textContent };
}

test('the cursor line shows the point under the mouse and hides without one', () => {
  const { hud, line } = makeHud();
  try {
    assert.equal(line(), '', 'no line before the mouse is over the ground');
    assert.equal(hud.cursorText(), null);
    hud.setCursor({ lat: 30.262134, lon: -97.748006 });
    assert.equal(line(), 'CURSOR 30.26213, -97.74801 · 14R PU 2083 4847');
    assert.equal(hud.cursorText(), '30.26213, -97.74801');
    hud.setCursor({ lat: 85.5, lon: 10 });
    assert.equal(line(), 'CURSOR 85.50000, 10.00000', 'no MGRS past 84°N');
    hud.setCursor(null);
    assert.equal(line(), '');
    assert.equal(hud.cursorText(), null);
  } finally {
    hud.destroy();
  }
});

test('a hidden HUD has no point to copy', () => {
  const { hud } = makeHud();
  try {
    hud.setCursor({ lat: 1, lon: 2 });
    hud.hide();
    assert.equal(hud.cursorText(), null);
    hud.show();
    assert.equal(hud.cursorText(), '1.00000, 2.00000');
  } finally {
    hud.destroy();
  }
});
