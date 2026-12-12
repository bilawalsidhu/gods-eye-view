export const SMART_LAYERS_STORAGE_KEY = 'gev:smart-layers:v1';

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Read the persisted Smart Layers switch. Absent, unknown or unreadable values
 * default to enabled (`true`); only `'0'` turns it off.
 *
 * @param {Pick<Storage, 'getItem'>|null} [storage]
 * @returns {boolean}
 */
export function readSmartLayersEnabled(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return true;
  try {
    return storage.getItem(SMART_LAYERS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Persist the Smart Layers switch (`'1'` or `'0'`). Storage failures are
 * swallowed so private browsing and locked storage never break the toggle.
 *
 * @param {boolean} enabled
 * @param {Pick<Storage, 'setItem'>|null} [storage]
 */
export function writeSmartLayersEnabled(enabled, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(SMART_LAYERS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // storage unavailable
  }
}
