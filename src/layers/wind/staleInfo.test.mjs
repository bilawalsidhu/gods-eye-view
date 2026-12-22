import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../../i18n/index.js';
import { createWindLayer } from './index.js';

test('a cached wind forecast says how old its run is in the UI language', async () => {
  const rendering = Object.fromEntries(
    ['attach', 'start', 'stop', 'clear', 'destroy', 'setField'].map((n) => [
      n,
      () => {},
    ]),
  );
  rendering.getDiagnostics = () => ({});
  const layer = createWindLayer({
    feed: {
      getSnapshot: async () => ({
        model: 'gfs',
        grid: { nx: 2, ny: 2 },
        cycle: {
          runIso: '2026-09-14T12:00:00Z',
          validIso: '2026-09-14T18:00:00Z',
        },
        stale: true,
        reason: 'Wind upstream unavailable',
      }),
    },
    createRendering: () => rendering,
  });
  layer.init({ container: {} });
  layer.enable();
  await layer.update();
  // The issue time's age, read on a fixed clock: 3 h after the run.
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-09-14T15:00:00Z');
  try {
    const info = layer.getRowControls().info;
    assert.match(info, /Issued: 2026-09-14 12:00 UTC · 3 h ago(\n|$)/);
    assert.doesNotMatch(info, /STALE/);
    for (const [locale, word] of [
      ['es', 'hace 3 h'],
      ['ru', '3 ч назад'],
    ]) {
      setLocale(locale);
      assert.match(layer.getRowControls().info, new RegExp(word));
    }
  } finally {
    Date.now = realNow;
    setLocale('en');
    layer.destroy();
  }
});
