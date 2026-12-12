import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';

test('clearing the wind reading with the keyboard keeps focus in the Wind controls', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  let result = {
    id: 'reading',
    label: 'WIND AT 10°N 20°E',
    lines: [{ id: 'wind', text: '12 km/h from NW' }],
    clear: { params: { inspect: false } },
  };
  const panel = new LayerPanel({
    getLayers: () => [
      {
        id: 'wind',
        name: 'Wind',
        enabled: true,
        showInTogglePanel: true,
        stats: {},
      },
    ],
    isEnabled: () => true,
    setLayerParams: () => {
      result = null;
    },
    hasRowControls: () => true,
    getRowControls: () => ({
      readout: true,
      summary: {
        actions: [
          { id: 'read-wind', label: 'Read wind', params: { inspect: true } },
        ],
        result,
      },
    }),
  });
  try {
    panel.mount(container);
    const row = container.querySelector('[data-layer-id="wind"]');
    const clear = row.querySelector('[data-chip-id="clear-result"]');
    clear.focus();
    assert.equal(document.activeElement, clear);
    clear.click();
    panel._refreshTogglePanel();
    await nextTick();
    await nextTick();
    assert.equal(row.querySelector('[data-chip-id="clear-result"]'), null);
    const active = document.activeElement;
    assert.ok(
      active && active !== document.body && row.contains(active),
      `focus left the Wind controls: ${active?.tagName} ${active?.getAttribute?.('data-chip-id') ?? ''}`,
    );
  } finally {
    panel.destroy();
    container.remove();
  }
});
