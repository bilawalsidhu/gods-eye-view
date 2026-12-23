// Context's test manager initialises a layer on its first enable. The list
// presence (Recent Imagery's section in Inspect) follows on the next frame,
// as it does in the layer's readout.
import {
  imageryInInspect,
  listForLayer,
  setContextListPresence,
} from '../ui/contextLists.js';

export const PRESENCE_DELAY_MS = 16;

export function fakeLayerManager(t, rows, { viewer = null } = {}) {
  const listeners = new Set();
  const activityListeners = new Set();
  const switched = [];
  const timers = new Set();
  t.after(() => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    imageryInInspect.value = false;
  });
  const announce = (change) => {
    for (const listener of listeners) listener(change);
  };
  const announceActivity = (change) => {
    for (const listener of activityListeners) listener(change);
  };
  const manager = {
    viewer,
    layers: new Map(rows.map((row) => [row.id, row])),
    isEnabled: (id) => Boolean(manager.layers.get(id)?.enabled),
    getAll: () => rows.slice(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeActivity(listener) {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
    async setEnabled(id, enabled, { origin = 'programmatic' } = {}) {
      switched.push({ id, enabled, origin });
      const entry = manager.layers.get(id);
      if (enabled && !entry.initialized) {
        entry.module.init?.(manager.viewer, { panel: { invalidate() {} } });
        entry.initialized = true;
      }
      entry.enabled = Boolean(enabled);
      if (enabled) entry.module.enable?.(manager.viewer);
      else entry.module.disable?.(manager.viewer);
      announce({ type: 'visibility', layerId: id, enabled, origin });
      const list = listForLayer(id);
      if (list || id === 'recent-imagery') {
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (list)
            setContextListPresence(list, enabled ? { count: null } : null);
          else imageryInInspect.value = Boolean(enabled);
        }, PRESENCE_DELAY_MS);
        timers.add(timer);
      }
      return true;
    },
  };
  return { manager, announce, announceActivity, switched };
}
