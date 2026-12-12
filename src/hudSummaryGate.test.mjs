// Regression guard: IntelHUD never issues passive `/api/openai/hud-summary`
// LLM calls or paid place lookups on mount, show, camera motion, or timers.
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

test('IntelHUD makes zero LLM summary or place-search calls across lifecycle, pans, and 2 minutes of ticks', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { elements, publish } = hudReadouts();
  const previousDocument = globalThis.document;
  globalThis.document = {
    hidden: false,
    visibilityState: 'visible',
    getElementById: (id) => elements.get(id) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };

  let llmCalls = 0;
  let placeCalls = 0;
  const camera = fakeCameraPort({
    pose: { lat: deg(0.53), lon: deg(-1.7), height: 600 },
  });

  const hud = new IntelHUD(
    {},
    {
      camera: camera.port,
      publish,
      placeSearch: {
        nearby: async () => {
          placeCalls += 1;
          return [];
        },
      },
      summaryService: {
        configured: async () => {
          llmCalls += 1;
          return true;
        },
        summarize: async () => {
          llmCalls += 1;
          return { ok: true, status: 200, data: { summary: 'never' } };
        },
      },
    },
  );
  t.after(() => {
    hud.destroy();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });

  hud.setMode('on');
  camera.emit('moveStart');
  t.mock.timers.tick(500);
  camera.emit('moveEnd');
  t.mock.timers.tick(120_000);

  assert.equal(llmCalls, 0, 'passive HUD must never invoke OpenAI hud-summary');
  assert.equal(
    placeCalls,
    0,
    'passive HUD must never invoke paid place search',
  );
  assert.equal(
    elements.get('hud-summary').textContent,
    '▸ BUS: 3D-TILES EO · PASSIVE COLLECT',
  );
});
