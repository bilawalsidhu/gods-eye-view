/**
 * The layers this tab's listener switched off, kept for the tab's own reload.
 *
 * A reload of the app's live address carries no layer switches: Smart Layers'
 * enables are never written to durable layer state, and the passive restore
 * cannot tell a layer the listener switched off from one the address merely
 * omits. The switch itself is therefore recorded here, per tab, so the next
 * document can keep it off without freezing the feeds the mission brings back.
 * Scoped to `sessionStorage`, so it dies with the tab and is never the
 * listener's saved layer state (which stays at `gev:layer-state:v2`).
 */
export const SMART_LAYERS_SESSION_OFF_KEY = 'gev:smart-layers-off:v1';

function defaultSessionStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * The layer ids this tab switched off. Absent, malformed or unreadable values
 * read as none.
 *
 * @param {Pick<Storage, 'getItem'>|null} [storage]
 * @returns {Set<string>}
 */
export function readSessionOffChoices(storage = defaultSessionStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return new Set();
  try {
    const raw = storage.getItem(SMART_LAYERS_SESSION_OFF_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((id) => typeof id === 'string' && id)
        : [],
    );
  } catch {
    return new Set();
  }
}

/**
 * Persist the layer ids this tab switched off. Storage failures are swallowed
 * so private browsing and locked storage never break a switch.
 *
 * @param {Iterable<string>} ids
 * @param {Pick<Storage, 'setItem'>|null} [storage]
 */
export function writeSessionOffChoices(ids, storage = defaultSessionStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  const values = [...ids];
  try {
    if (values.length === 0) {
      if (typeof storage.removeItem === 'function')
        storage.removeItem(SMART_LAYERS_SESSION_OFF_KEY);
      else storage.setItem(SMART_LAYERS_SESSION_OFF_KEY, '[]');
      return;
    }
    storage.setItem(SMART_LAYERS_SESSION_OFF_KEY, JSON.stringify(values));
  } catch {
    // storage unavailable
  }
}
