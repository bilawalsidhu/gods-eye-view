import { defineStore } from 'pinia';
import { ref, shallowReactive, shallowRef } from 'vue';

/**
 * Smart Layers UI state for the Data Layers panel switch and `AUTO` chips.
 * Owned by `createSmartLayersPresenter` (`src/ui/smartLayersPresenter.js`).
 */
export const useSmartLayersStore = defineStore('gev-smart-layers', () => {
  const available = ref(false);
  const enabled = ref(false);
  const autoIds = shallowRef(new Set());

  const arrival = shallowReactive(new Map());
  let seq = 0;
  const autoRank = (id) => arrival.get(id) ?? 0;

  let actions = null;
  let token = 0;

  function connect(nextActions) {
    actions = nextActions || null;
    token += 1;
    available.value = Boolean(actions);
    if (!actions) {
      arrival.clear();
      enabled.value = false;
      autoIds.value = new Set();
    }
    return token;
  }

  function detach(ownerToken) {
    if (ownerToken !== token) return;
    arrival.clear();
    actions = null;
    available.value = false;
    enabled.value = false;
    autoIds.value = new Set();
  }

  function publish({
    enabled: nextEnabled,
    autoActiveIds,
    pendingAutoIds = [],
  }) {
    enabled.value = Boolean(nextEnabled);
    const next = new Set(autoActiveIds || []);
    const ranked = new Set([...next, ...pendingAutoIds]);
    for (const id of arrival.keys()) if (!ranked.has(id)) arrival.delete(id);
    for (const id of ranked) if (!arrival.has(id)) arrival.set(id, ++seq);
    autoIds.value = next;
  }

  function setEnabled(next) {
    actions?.setEnabled?.(Boolean(next));
  }

  function pin(layerId) {
    return actions?.pin?.(layerId);
  }

  return {
    available,
    enabled,
    autoIds,
    autoRank,
    connect,
    detach,
    publish,
    setEnabled,
    pin,
  };
});
