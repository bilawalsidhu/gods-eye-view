import '../../testSupport/registerDom.mjs';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../../i18n/index.js';
import { createFirmsHeatmapLayer } from '../../testSupport/firmsLayer.mjs';
import { LayerPanel } from '../../ui/layerPanel.js';

test('the panel updates the live fire age at the next minute', async () => {
  setLocale('en');
  const now = Date.UTC(2026, 10, 4, 12);
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const id = 'local-firms';
  const firms = createFirmsHeatmapLayer({
    id,
    feed: {
      getSnapshot: async () => ({ fires: [], fetchedAt: now - 150_000 }),
    },
  });
  const layer = {
    id,
    name: 'Active Fires',
    icon: '*',
    source: 'Source',
    enabled: true,
    showInTogglePanel: true,
    get stats() {
      return firms.getStats();
    },
  };
  const panel = new LayerPanel({
    getLayers: () => [layer],
    isEnabled: () => true,
    setEnabled: () => {},
    setLayerParams: () => {},
    hasRowControls: () => true,
    getRowControls: () => firms.getRowControls(),
  });
  const row = () => JSON.stringify(panel._rowViews.get(id));
  try {
    await firms.enable(null);
    panel.mount(document.body.appendChild(document.createElement('div')));
    assert.match(row(), /updated 2m ago/);
    assert.ok(panel._agedRows.has(id));
    mock.timers.tick(31_000);
    panel.paintPending();
    assert.match(row(), /updated 3m ago/);
  } finally {
    panel.destroy();
    firms.destroy(null);
    mock.timers.reset();
    document.body.replaceChildren();
  }
});
