import test from 'node:test';
import assert from 'node:assert/strict';

const { DataLayerManager } =
  await import('../testSupport/dataLayerManager.mjs');
const LS = await import('./layerState.js');
const { LayerStateCoordinator } = await import('./layerStateCoordinator.js');
const { createRecentImageryLayer } =
  await import('../layers/recentImagery/index.js');
const T = await import('../layers/recentImagery/testDoubles.mjs');

function memoryStorage(initial) {
  const values = new Map([[LS.LAYER_STATE_STORAGE_KEY, initial]]);
  return {
    writes: [],
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem(key, value) {
      values.set(key, value);
      this.writes.push([key, value]);
    },
  };
}

function stubLayer(id) {
  return {
    id,
    name: id,
    icon: '',
    source: 't',
    async init() {
      return true;
    },
    async enable() {
      return true;
    },
    async update() {
      return true;
    },
    async disable() {
      return true;
    },
  };
}

test('dropping an unavailable shared pin leaves the saved layer state alone', async () => {
  const catalog = T.fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: T.fakeRenderer(),
    thumbnails: T.fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
  });
  const manager = new DataLayerManager({});
  for (const id of LS.REGISTERED_LAYER_IDS)
    manager.register(id === 'recent-imagery' ? layer : stubLayer(id));
  manager.finalizeRegistrations(LS.LAYER_STATE_REGISTRY);
  layer.attachDataManager(manager);

  const local = LS.createDefaultLayerState();
  local.enabledLayerIds = ['traffic'];
  const storage = memoryStorage(LS.serializeStoredLayerState(local));
  const coordinator = new LayerStateCoordinator(
    manager,
    { setLayerStateProvider() {}, onLayerStateChange() {} },
    { storage },
  );
  const share = LS.createDefaultLayerState();
  share.enabledLayerIds = ['recent-imagery'];
  share.options['recent-imagery'] = {
    ...share.options['recent-imagery'],
    west: -9780000,
    south: 3020000,
    east: -9770000,
    north: 3030000,
    a: 'S30:2026-07-01',
  };
  try {
    await Promise.race([
      coordinator.start({ shareLayerState: share }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    // The pinned day is older than the catalog window: its own day is
    // searched, and the catalog no longer has it.
    catalog.searches
      .at(-1)
      .resolve({ candidates: [T.candidate('S30', '2026-09-18')], errors: [] });
    await T.settle();
    catalog.searches
      .find((search) => search.request.days === 1)
      .resolve({ candidates: [], errors: [] });
    await T.settle();
    assert.equal(layer.getParams().a, null);
    assert.equal(storage.writes.length, 0, 'no user action, no write');
    const stored = LS.parseStoredLayerState(
      storage.getItem(LS.LAYER_STATE_STORAGE_KEY),
    );
    assert.deepEqual(stored.enabledLayerIds, ['traffic']);
  } finally {
    coordinator.destroy();
    await manager.destroyAll();
  }
});
