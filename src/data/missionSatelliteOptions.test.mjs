// Restoring Space Missions alone must still apply the saved Satellites options
// (catalog, class mask) that Missions' dependency will run with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import {
  LAYER_STATE_REGISTRY,
  REGISTERED_LAYER_IDS,
  createDefaultLayerState,
  serializeStoredLayerState,
  LAYER_STATE_STORAGE_KEY,
} from './layerState.js';
import { LayerStateCoordinator } from './layerStateCoordinator.js';

function layer(id) {
  let params =
    id === 'satellites'
      ? {
          catalog: 'core',
          classes: 'sitpd',
          showPoints: false,
          showOrbits: false,
        }
      : null;
  return {
    id,
    name: id,
    icon: '',
    source: 'test',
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
    ...(params
      ? {
          setParams(next = {}) {
            params = { ...params, ...next };
            return true;
          },
          getParams() {
            return { ...params };
          },
        }
      : {}),
  };
}
function manager() {
  const m = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS) m.register(layer(id));
  m.finalizeRegistrations(LAYER_STATE_REGISTRY);
  return m;
}
const sink = () => ({ setLayerStateProvider() {}, onLayerStateChange() {} });
function saved() {
  const s = createDefaultLayerState();
  s.enabledLayerIds = ['rocket-launches'];
  s.options.satellites = {
    ...s.options.satellites,
    catalog: 'dense',
    classes: 'sitp',
  };
  return s;
}

test('stored restore of Missions alone applies the saved satellite options', async () => {
  const m = manager();
  const storage = new Map([
    [LAYER_STATE_STORAGE_KEY, serializeStoredLayerState(saved())],
  ]);
  const c = new LayerStateCoordinator(m, sink(), {
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
  });
  const results = await c.start();
  const sat = results.find((r) => r.layerId === 'satellites');
  const p = m.getLayerParams('satellites');
  assert.equal(
    p.catalog,
    'dense',
    `satellite catalog after restore: ${p.catalog}; appliedOptions=${JSON.stringify(sat.appliedOptions)}`,
  );
  assert.equal(p.classes, 'sitp');
  c.destroy();
});

test('share restore of Missions alone applies the saved satellite options', async () => {
  const m = manager();
  const c = new LayerStateCoordinator(m, sink(), {
    storage: { getItem: () => null, setItem() {} },
  });
  await c.start({ shareLayerState: saved() });
  const p = m.getLayerParams('satellites');
  assert.equal(
    p.catalog,
    'dense',
    `satellite catalog after share restore: ${p.catalog}`,
  );
  assert.equal(p.classes, 'sitp');
  c.destroy();
});

test('control: Satellites enabled itself gets its saved options', async () => {
  const m = manager();
  const s = saved();
  s.enabledLayerIds = ['rocket-launches', 'satellites'];
  const c = new LayerStateCoordinator(m, sink(), {
    storage: { getItem: () => null, setItem() {} },
  });
  await c.start({ shareLayerState: s });
  const p = m.getLayerParams('satellites');
  assert.equal(p.catalog, 'dense');
  assert.equal(p.classes, 'sitp');
  c.destroy();
});
