import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

/**
 * Smart Layers UI state for the Data Layers panel switch and `AUTO` chips.
 * Owned by `createSmartLayersPresenter` (`src/ui/smartLayersPresenter.js`).
 */
export const useSmartLayersStore = defineStore('gev-smart-layers', () => {
  const available = ref(false);
  const enabled = ref(false);
  const autoIds = shallowRef(new Set());

  let actions = null;
  let token = 0;

  function connect(nextActions) {
    actions = nextActions || null;
    token += 1;
    available.value = Boolean(actions);
    if (!actions) {
      enabled.value = false;
      autoIds.value = new Set();
    }
    return token;
  }

  function detach(ownerToken) {
    if (ownerToken !== token) return;
    actions = null;
    available.value = false;
    enabled.value = false;
    autoIds.value = new Set();
  }

  function publish({ enabled: nextEnabled, autoActiveIds }) {
    enabled.value = Boolean(nextEnabled);
    autoIds.value = new Set(autoActiveIds || []);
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
    connect,
    detach,
    publish,
    setEnabled,
    pin,
  };
});
