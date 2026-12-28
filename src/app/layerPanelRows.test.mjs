/**
 * The layer panel repaints only the rows that changed, and makes only those
 * rows (`getLayerRow`, lifecycle.js) instead of every layer's
 * (`getAll`): what it shows is what it showed when it made them all, and a
 * paint of one changed row among many makes one row. The allocation test
 * runs in a predictable V8 of its own (testSupport/predictableV8.mjs).
 */
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import { LayerPanel } from '../ui/layerPanel.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';

const LAYERS = 40;

/** A manager of `LAYERS` layers whose counts the test moves. */
function managerOf() {
  const manager = new DataLayerManager({});
  const counts = new Float64Array(LAYERS);
  for (let i = 0; i < LAYERS; i++)
    manager.register({
      id: `layer-${i}`,
      name: `Layer ${i}`,
      icon: '*',
      source: i % 3 ? 'Source' : undefined,
      showInTogglePanel: i % 7 !== 6,
      requiresKeyId: i % 5 === 0 ? 'key' : undefined,
      getMapSwatch: i % 4 === 0 ? () => ['#abcdef'] : undefined,
      getStats: () => ({
        count: counts[i],
        lastUpdate: 1_700_000_000_000 + counts[i],
        ...(i % 6 === 0 ? { status: 'error', error: 'down' } : {}),
      }),
    });
  for (let i = 0; i < LAYERS; i += 2)
    manager.layers.get(`layer-${i}`).enabled = true;
  return { manager, counts };
}

/** A panel over `manager` that makes every row for each paint, as before. */
function wholePanel(manager) {
  return new LayerPanel({
    getLayers: () => manager.getAll(),
    isEnabled: (id) => manager.isEnabled(id),
    setEnabled: () => {},
    setLayerParams: () => {},
    getRowControls: () => null,
    hasRowControls: () => false,
  });
}

test('a layer row made alone is the row getAll makes, and none for a layer not there', () => {
  const { manager, counts } = managerOf();
  counts[3] = 12;
  const all = manager.getAll();
  assert.equal(all.length, LAYERS);
  for (const row of all) assert.deepEqual(manager.getLayerRow(row.id), row);
  assert.equal(manager.getLayerRow('missing'), null);
});

test('the panel shows what it showed making every row, through changes to some rows and all', () => {
  const { manager, counts } = managerOf();
  const ours = document.body.appendChild(document.createElement('div'));
  const theirs = document.body.appendChild(document.createElement('div'));
  manager.buildTogglePanel(ours);
  const whole = wholePanel(manager);
  whole.mount(theirs);
  const panel = manager._layerPanel;
  try {
    assert.ok(panel._getLayer, 'the app panel makes rows alone');
    assert.equal(ours.innerHTML, theirs.innerHTML);
    for (let step = 0; step < 30; step++) {
      const changed = [(step * 7) % LAYERS, (step * 13 + 5) % LAYERS];
      for (const i of changed) counts[i] += step + 1;
      if (step % 9 === 4) {
        // A layer turned on: every row is painted anew.
        manager.layers.get(`layer-${step}`).enabled = true;
        panel.invalidate();
        whole.invalidate();
      } else
        for (const i of changed) {
          panel.invalidate(`layer-${i}`);
          whole.invalidate(`layer-${i}`);
        }
      panel.paintPending();
      whole.paintPending();
      assert.equal(ours.innerHTML, theirs.innerHTML, `step ${step}`);
    }
  } finally {
    whole.destroy();
    manager._presentation.destroy();
    document.body.replaceChildren();
  }
});

const PAINTS = 200;

/** The bytes lifecycle.js makes for each paint of one changed row. */
async function rowBytesPerPaint(panelOf) {
  const { manager, counts } = managerOf();
  const container = document.body.appendChild(document.createElement('div'));
  const panel = panelOf(manager, container);
  try {
    const paint = (k) => {
      const i = (k * 7) % LAYERS;
      counts[i] += 1;
      panel.invalidate(`layer-${i}`);
      panel.paintPending();
    };
    for (let k = 0; k < PAINTS; k++) paint(k);
    const sampled = await sampleAllocations(
      () => {
        for (let k = 0; k < PAINTS; k++) paint(k);
      },
      { file: '/data/lifecycle.js' },
    );
    return sampled.bytes / PAINTS;
  } finally {
    panel.destroy();
    document.body.replaceChildren();
  }
}

const allocationTest = predictableTests(
  import.meta.url,
  'layer panel rows: the allocation tests pass in a predictable V8',
);

allocationTest(
  'a paint of one changed row makes that row, not every layer’s',
  async () => {
    const alone = await rowBytesPerPaint((manager, container) => {
      manager.buildTogglePanel(container);
      return manager._layerPanel;
    });
    const whole = await rowBytesPerPaint((manager, container) => {
      const panel = wholePanel(manager);
      panel.mount(container);
      return panel;
    });
    // Every row made is at least a row and its stats: a paint of all of
    // them makes many times what a paint of one does.
    assert.ok(whole > 10 * alone, `${alone} B alone, ${whole} B every row`);
    assert.ok(alone > 0, 'the changed row is made');
  },
);
