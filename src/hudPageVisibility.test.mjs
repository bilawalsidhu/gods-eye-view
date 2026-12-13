// The HUD's 250 ms telemetry readout skips ticks in a hidden page, except in
// an inline panel, whose host may report it hidden while it is on screen.
//
// hud.js imports `mgrs`, which Node's ESM loader cannot read named exports
// from, so a module hook swaps it for a stub before the import (the same
// setup as hudAltitudeDatum.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hudReadouts } from './testSupport/hudReadouts.mjs';
import { registerHooks } from 'node:module';
import { fakeCameraPort } from './testSupport/fakeCameraPort.mjs';
import { toDegrees as deg } from './geo/index.js';

const MGRS_STUB_URL = 'gev-test-stub:mgrs';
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
          'export function forward() { return "10SEG55776339"; }\nexport default { forward };\n',
      };
    }
    return next(url, context);
  },
});

const { IntelHUD } = await import('./hud.js');

function installHiddenPage() {
  const { elements, publish } = hudReadouts();
  const previousDocument = globalThis.document;
  globalThis.document = {
    hidden: true,
    visibilityState: 'hidden',
    getElementById: (id) => elements.get(id) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const viewer = {};
  return {
    alt: () => elements.get('hud-alt').textContent,
    viewer,
    publish,
    restore() {
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
    },
  };
}

test('the HUD readout pauses in a hidden page but keeps updating in an inline panel', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = installHiddenPage();
  let hud;
  try {
    hud = new IntelHUD(page.viewer, {
      publish: page.publish,
      camera: fakeCameraPort({
        pose: { lat: deg(0.7), lon: deg(-1.2), height: 500 },
      }).port,
    });
    hud._visible = true;

    t.mock.timers.tick(250);
    assert.equal(
      page.alt(),
      'ALT: --m   SUN: --° EL',
      'a hidden page skips the telemetry tick',
    );

    globalThis.GEV_EMBED_INLINE = true;
    t.mock.timers.tick(250);
    assert.match(
      page.alt(),
      /^ALT: 500m/,
      'an inline panel reported hidden keeps its readout updating',
    );
  } finally {
    delete globalThis.GEV_EMBED_INLINE;
    hud?.destroy();
    page.restore();
  }
});

test('the HUD 1 s timestamp and 800 ms REC blink intervals skip ticks while the page is hidden', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = installHiddenPage();
  let hud;
  let tsUpdates = 0;
  let blinkUpdates = 0;
  try {
    hud = new IntelHUD(page.viewer, {
      publish: (patch) => {
        if ('timestamp' in patch) tsUpdates += 1;
        if ('recShown' in patch) blinkUpdates += 1;
        return page.publish(patch);
      },
      camera: fakeCameraPort({
        pose: { lat: deg(0.7), lon: deg(-1.2), height: 500 },
      }).port,
    });
    hud._visible = true;
    hud._recording = true;
    tsUpdates = 0;
    blinkUpdates = 0;

    t.mock.timers.tick(3000);
    assert.equal(tsUpdates, 0, '1 s timestamp interval skips while hidden');
    assert.equal(blinkUpdates, 0, '800 ms REC blink skips while hidden');

    globalThis.document.hidden = false;
    globalThis.document.visibilityState = 'visible';
    t.mock.timers.tick(1000);
    assert.ok(tsUpdates >= 1, 'timestamp resumes once visible');
    assert.ok(blinkUpdates >= 1, 'REC blink resumes once visible');
  } finally {
    hud?.destroy();
    page.restore();
  }
});
