// Data Layers weather rows keep the cyclone geometry status and cone legend,
// and the Wind "does not follow history" warning, that the Weather panel
// showed.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

async function mountRow(id, controls) {
  const { LayerPanel } = await import('./layerPanel.js');
  const container = document.body.appendChild(document.createElement('div'));
  const panel = new LayerPanel({
    getLayers: () => [
      { id, name: id, enabled: true, showInTogglePanel: true, stats: {} },
    ],
    isEnabled: () => true,
    hasRowControls: () => true,
    getRowControls: () => controls,
  });
  panel.mount(container);
  const row = container.querySelector(`[data-layer-id="${id}"]`);
  return {
    text: row?.textContent ?? '',
    titles: [...(row?.querySelectorAll('[title]') ?? [])]
      .map((node) => node.getAttribute('title'))
      .join(' | '),
    done() {
      panel.destroy();
      container.remove();
    },
  };
}

test('a selected NHC storm row says why its cone is missing and what the cone means', async () => {
  const geometry = 'Track/cone awaiting advisory 12';
  const legend = 'Center-track uncertainty cone';
  const row = await mountRow('weather-cyclones', {
    readout: true,
    summary: {
      actions: [],
      lines: [
        { id: 'position', text: 'Position as of 06:00' },
        { id: 'geometry', text: geometry, muted: true },
      ],
      status: geometry,
    },
    legendCategorical: true,
    legend: [
      { label: 'Advisory center / forecast track', color: '#7fe6ed' },
      { label: legend, color: '#7fe6ed44' },
    ],
  });
  try {
    assert.ok(
      row.text.includes(geometry) || row.titles.includes(geometry),
      `geometry status missing from the row: ${JSON.stringify(row.text)}`,
    );
    assert.ok(
      row.text.includes(legend) || row.titles.includes(legend),
      `cone legend missing from the row: ${JSON.stringify(row.text)}`,
    );
  } finally {
    row.done();
  }
});

test('Wind on a historical clock keeps its does-not-follow-history warning', async () => {
  const warning = 'Forecast · does not follow history';
  const row = await mountRow('wind', {
    readout: true,
    summary: {
      settings: [],
      actions: [],
      lines: [{ id: 'history', text: warning }],
    },
  });
  try {
    assert.ok(
      row.text.includes(warning) || row.titles.includes(warning),
      `history warning missing from the Wind row: ${JSON.stringify(row.text)}`,
    );
  } finally {
    row.done();
  }
});

test('the Ocean Currents row shows its provenance, caveats and history note', async () => {
  // The layer's own controls, so the test fails if its line ids drift.
  const { createOceanCurrentsLayer } =
    await import('../layers/oceanCurrents/index.js');
  const noop = () => {};
  let imageryError = null;
  const layer = createOceanCurrentsLayer({
    feed: {
      getSnapshot: async () => ({
        tier: 'regional',
        cycle: { validIso: '2026-10-16T06:00:00.000Z' },
        grid: { nx: 2, ny: 2, lo1: -75, la1: 39, dx: 5, dy: 5 },
        noData: -9999,
        speed: { medianMs: 0.3, p95Ms: 0.6, maxMs: 1.2, validCells: 4 },
        provenance: {
          kind: 'mixed',
          ageLabel: '2 h old',
          rmseMs: 0.07,
          caveats: ['No tides.'],
        },
        u: new Float32Array(4).fill(0.3),
        v: new Float32Array(4),
      }),
    },
    clock: { getState: () => ({ mode: 'history' }), subscribe: () => noop },
    cameraOf: () => null,
    createRendering: () => ({
      attach: noop,
      start: noop,
      stop: noop,
      clear: noop,
      destroy: noop,
      setField: noop,
      setOptions: noop,
      getDiagnostics: () => ({ imageryError }),
    }),
  });
  const viewer = { container: {} };
  layer.init(viewer);
  layer.enable();
  await layer.update(viewer);
  const row = await mountRow('ocean-currents', layer.getRowControls());
  try {
    for (const text of [
      'Does not follow history',
      '2 h old',
      '0.07 m/s',
      'No tides.',
    ])
      assert.ok(row.text.includes(text), `${text} missing: ${row.text}`);
    imageryError = 'Globe field image unavailable';
    assert.equal(layer.getRowControls().summary.status, imageryError);
    assert.equal(layer.getStats().error, imageryError);
  } finally {
    row.done();
    layer.destroy();
  }
});
