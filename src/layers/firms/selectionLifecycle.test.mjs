import test from 'node:test';
import assert from 'node:assert/strict';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { createModel } from './model.js';
import { createFirmsState } from './state.js';
import { createIngestion } from './ingestion.js';
import { createLifecycle } from './lifecycle.js';
import { createQueries } from './queries.js';
import { createSelection } from './selection.js';

const RAW = [
  {
    lat: 0.01,
    lon: 0,
    frp: 120,
    acqDate: '2026-12-01',
    acqTime: '1200',
    satellite: 'N',
  },
  {
    lat: 0.02,
    lon: 0,
    frp: 4,
    acqDate: '2026-12-01',
    acqTime: '1201',
    satellite: 'N',
  },
];

function harness() {
  const layerState = createFirmsState({
    services: {},
    config: { id: 'firms' },
  });
  layerState._initialized = true;
  layerState._enabled = true;
  const events = [];
  const contextEntities = new Map();
  const context = {
    selectEntityContext() {},
    clearSelectedEntityContextForLayer: (id, opts) =>
      events.push(opts?.evicted ? 'evicted' : 'cleared'),
    getContextStore: () => ({ entities: contextEntities }),
    registerEntityContext(_entity, meta) {
      contextEntities.set(meta.id, meta);
    },
  };
  let payload = { fires: RAW };
  const components = {
    model: createModel({ layerState, services: { anchors: {} } }),
    rendering: {
      renderCurrentLod() {},
      holdFireNews() {},
      resetShownMemo() {},
      releaseFireNews() {},
      announceFires() {},
    },
    cards: { rebuildAmbientLabels() {} },
  };
  components.model.firePosition = () => ({ x: 0, y: 0, z: 0 });
  components.ingestion = createIngestion({
    layerState,
    services: { context },
    components,
    config: { id: 'firms' },
    feed: { getSnapshot: async () => payload },
  });
  components.selection = createSelection({
    layerState,
    services: { picking: {}, focus: { requestWorldFocus() {} }, context },
    components,
    config: { id: 'firms', name: 'Fires' },
  });
  const queries = createQueries({
    layerState,
    components,
    config: { id: 'firms' },
  });
  components.queries = queries;
  const { methods } = queries;
  return {
    layerState,
    methods,
    components,
    events,
    contextEntities,
    setPayload: (p) => {
      payload = p;
    },
  };
}

async function weakSelectedAbove50() {
  const h = harness();
  await h.components.ingestion.loadHeatmap();
  const weak = h.layerState._allFires.find((f) => f.frp === 4);
  h.components.selection.selectFire(weak);
  h.methods.setParams({ minFrp: 50 });
  assert.ok(
    h.layerState._fires.includes(weak),
    'kept while selected (intended)',
  );
  return { h, weakKey: fireDetectionKey(weak) };
}

test('clearing the selection drops the weak fire from the shown set', async () => {
  const { h, weakKey } = await weakSelectedAbove50();
  h.components.selection.clearFireSelection();
  const shownKeys = h.layerState._fires.map(fireDetectionKey);
  assert.equal(shownKeys.includes(weakKey), false, `still shown: ${shownKeys}`);
  assert.equal(h.layerState._count, 1);
});

test('a refresh with the same detection keeps the selection (no eviction)', async () => {
  const { h, weakKey } = await weakSelectedAbove50();
  h.setPayload({ fires: RAW.map((r) => ({ ...r })) });
  await h.components.ingestion.loadHeatmap();
  assert.deepEqual(h.events, [], 'no eviction emitted');
  assert.equal(
    h.layerState._selectedFire && fireDetectionKey(h.layerState._selectedFire),
    weakKey,
  );
});

test('a Context pick selects a detection by its key and moves the selection from the one before', async () => {
  const h = harness();
  await h.components.ingestion.loadHeatmap();
  const strong = h.layerState._allFires.find((f) => f.frp === 120);
  const weak = h.layerState._allFires.find((f) => f.frp === 4);
  const { pickById, isSelected } = h.components.selection;
  assert.equal(pickById(fireDetectionKey(strong)), true);
  assert.equal(h.layerState._selectedFire, strong);
  assert.equal(pickById(fireDetectionKey(weak)), true);
  assert.equal(isSelected(fireDetectionKey(weak)), true);
  assert.equal(h.methods.getSelectedInfo()?.frp, 4);
  assert.equal(pickById('firms:9.0000:9.0000:0:N'), false);
  assert.equal(h.layerState._selectedFire, weak);
});

test('a Context pick of a detection the filter hides draws it and finds its record', async () => {
  const h = harness();
  let renders = 0;
  h.components.rendering.renderCurrentLod = () => renders++;
  await h.components.ingestion.loadHeatmap();
  h.methods.setParams({ minFrp: 200 });
  assert.equal(h.layerState._fires.length, 0, 'the filter hides both');
  const weak = h.layerState._allFires.find((f) => f.frp === 4);
  const key = fireDetectionKey(weak);
  const before = renders;
  assert.equal(h.components.selection.pickById(key), true);
  assert.ok(h.layerState._fires.includes(weak), 'shown past the filter');
  assert.ok(renders > before, 'drawn again');
  assert.notEqual(h.methods.getContextRecord(key), null);
  h.components.selection.clearFireSelection();
  assert.equal(h.layerState._fires.length, 0);
  assert.equal(h.methods.getContextRecord(key), null);
});

test('HAL-1704: releaseMemory clears seenMemo, rendering caches, and snapshot stats even after getSeenRecords + failed reload', async () => {
  const h = harness();
  let renderingReset = 0;
  h.components.rendering.removeDetectionCollections = () => {};
  h.components.rendering.resetCaches = () => {
    renderingReset += 1;
  };
  h.components.selection.removeClickHandler = () => {};
  h.components.viewport = {
    removeMoveEndWatcher() {},
    removeLodWatcher() {},
  };
  const lifecycle = createLifecycle({
    layerState: h.layerState,
    services: {
      picking: { unregisterPickOwner() {} },
      context: { clearSelectedEntityContextForLayer() {} },
    },
    components: h.components,
    config: {
      id: 'firms',
      overlayHost: { clearSource() {}, setVisible() {} },
    },
  });

  await h.components.ingestion.loadHeatmap();
  h.components.selection.refreshContextRegistrations(h.layerState._fires);
  assert.equal(
    h.contextEntities.size,
    2,
    'Context store holds registered fires',
  );
  const seenBefore = h.methods.getSeenRecords();
  assert.equal(seenBefore.length, 2, 'Context read populates seenMemo');
  assert.equal(h.layerState._count, 2);
  assert.equal(h.layerState._totalCount, 2);
  assert.notEqual(h.layerState._lastUpdate, null);

  lifecycle.methods.disable();
  assert.equal(lifecycle.methods.releaseMemory(), true);
  assert.equal(renderingReset, 1);
  assert.equal(
    h.contextEntities.size,
    0,
    'releaseMemory clears shared Context registrations',
  );
  assert.equal(h.layerState._count, 0);
  assert.equal(h.layerState._totalCount, 0);
  assert.equal(h.layerState._lastUpdate, null);

  // Re-enable without a successful snapshot (simulating failed reload):
  // neither getSeenRecords() nor stats may report discarded detections.
  h.layerState._enabled = true;
  assert.deepEqual(
    h.methods.getSeenRecords(),
    [],
    'seenMemo does not retain detections across releaseMemory',
  );
  assert.equal(h.methods.getStats().count, 0);
  assert.equal(h.methods.getStats().total, 0);
  assert.equal(h.methods.getStats().lastUpdate, null);
});
