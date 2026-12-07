import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';

test('a Units group appearing before Motion keeps focus on Read wind at map center', async () => {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  let units = false;
  const chip = (id, label) => ({ id, label, params: { x: id } });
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
      units = true;
    },
    hasRowControls: () => true,
    getRowControls: () => ({
      readout: true,
      summary: {
        settings: [
          {
            id: 'model',
            label: 'MODEL',
            chips: [chip('model-gfs', 'GFS'), chip('model-ifs', 'ECMWF')],
          },
          {
            id: 'field',
            label: 'FIELD',
            chips: [
              chip('overlay-none', 'None'),
              chip('overlay-speed', 'Speed'),
            ],
          },
          ...(units
            ? [
                {
                  id: 'units',
                  label: 'UNITS',
                  chips: [chip('units-kmh', 'km/h'), chip('units-kn', 'kn')],
                },
              ]
            : []),
          { id: 'motion', label: 'MOTION', chips: [chip('motion', 'Pause')] },
        ],
        actions: [
          {
            id: 'read-wind',
            label: 'Read wind at map center',
            params: { inspect: true },
          },
        ],
      },
    }),
  });
  try {
    panel.mount(container);
    const row = container.querySelector('[data-layer-id="wind"]');
    const read = row.querySelector('[data-chip-id="read-wind"]');
    read.focus();
    assert.equal(document.activeElement, read);
    read.click();
    panel._refreshTogglePanel();
    await nextTick();
    await nextTick();
    assert.ok(
      row.querySelector('[data-chip-id="units-kmh"]'),
      'Units appeared',
    );
    assert.equal(read.isConnected, true, 'the Read wind button node survives');
    assert.equal(
      document.activeElement,
      read,
      `focus moved to ${document.activeElement?.tagName}`,
    );
  } finally {
    panel.destroy();
    container.remove();
  }
});
