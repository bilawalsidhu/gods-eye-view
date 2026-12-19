// Pure HUD summary response helpers (still shared with the server route) plus
// IntelHUD's deterministic Multi-INT Fusion Bus provenance behavior.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './testSupport/stubMgrs.mjs';
import { hudReadouts } from './testSupport/hudReadouts.mjs';
import { fakeCameraPort } from './testSupport/fakeCameraPort.mjs';
import { toDegrees as deg } from './geo/index.js';
import {
  hudSummaryHasEnglish,
  hudSummaryInput,
  hudSummaryLayerContext,
} from './hudSummaryResponse.js';

const { IntelHUD } = await import('./hud.js');

for (const [locale, summary] of [
  ['ja', '東京上空のstale航空情報'],
  ['ja', '東京上空のLive Flights'],
  ['zh-CN', '北京航班stale数据'],
  ['ru', 'Остин Live-Flights частично'],
  ['he', 'תל אביב stale טיסות'],
]) {
  test(`English flush against other text is an echo: ${summary}`, () => {
    assert.ok(hudSummaryHasEnglish(summary, locale, ['stale', 'Live Flights']));
  });
}

test('English inside a longer Latin word is not an echo', () => {
  assert.ok(!hudSummaryHasEnglish('Datos stalesque', 'es', ['stale']));
});

test('hudSummaryInput prefixes non-English locale instructions cleanly', () => {
  const input = hudSummaryInput({
    locale: 'ru',
    enabledLayerLabels: ['Рейсы онлайн'],
  });
  assert.match(input, /^Summary language: Russian \(ru\)\./);
  assert.doesNotMatch(input, /Live Flights/);
});

test('hudSummaryLayerContext preserves enabled layers and worst feed provenance', () => {
  const ctx = hudSummaryLayerContext([
    {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 4, partial: true, source: 'opensky' },
    },
    { id: 'cctv', name: 'CCTV', enabled: false, stats: { count: 0 } },
  ]);
  assert.deepEqual(ctx.enabledLayerLabels, ['Live Flights']);
  assert.equal(ctx.feedProvenance.overall, 'partial');
});

test('IntelHUD Fusion Bus surfaces partial, stale, and syncing layer provenance deterministically', (t) => {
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
  t.mock.timers.enable({ apis: ['setInterval'] });

  let layers = [
    {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { loading: true, count: 0 },
    },
    {
      id: 'ais-live-vessels',
      name: 'Live AIS Vessels',
      enabled: true,
      stats: { loading: true, count: 0 },
    },
  ];
  const hud = new IntelHUD(
    {},
    {
      camera: fakeCameraPort({
        pose: { lat: deg(0.53), lon: deg(-1.7), height: 600 },
      }).port,
      publish,
    },
  );
  t.after(() => {
    hud.destroy();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });

  hud.attachDataManager({ getAll: () => layers });
  assert.equal(elements.get('hud-summary').textContent, '▸ FUSION: SYNCING…');

  layers = [
    {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 25, lastUpdate: Date.now() },
    },
    {
      id: 'ais-live-vessels',
      name: 'Live AIS Vessels',
      enabled: true,
      stats: { count: 4, stale: true, lastUpdate: Date.now() - 600_000 },
    },
  ];
  hud._updateCameraData();
  assert.equal(
    elements.get('hud-summary').textContent,
    '▸ FUSION: ADS-B · AIS · AIS 10M AGO',
  );
});
