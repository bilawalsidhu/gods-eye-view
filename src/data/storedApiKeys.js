// src/data/storedApiKeys.js
//
// No provider key is compiled into this bundle. A key written here is a key
// published: this file ships to every visitor of the built app, and the
// repository is public. Keys belong where the code that uses them runs:
//
//   * the server reads them from `.env` (ignored by git, documented in
//     `.env.example`) — `TOMTOM_API_KEY` for the traffic tiles,
//     `AISSTREAM_API_KEY` for the vessel socket that `server/ais-relay.mjs`
//     holds, and the rest of the registry in `src/keySetupCore.mjs`;
//   * this module holds only what the operator pastes into Provider Settings,
//     which lands in `localStorage` under the app's origin and never leaves it.

const STORAGE_KEY = 'gev:provider-api-keys';

/** Read only the keys saved from Provider Settings (no built-in defaults). */
export function getStoredApiKeys() {
  let stored = {};
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) stored = JSON.parse(raw);
    }
  } catch {}
  return stored && typeof stored === 'object' ? stored : {};
}

/**
 * The keys configured in Provider Settings.
 *
 * There are no built-in defaults to merge: a provider key belongs in the
 * server's `.env`, where the request that needs it is made, not in a file the
 * browser downloads.
 */
export function getAllApiKeys() {
  return getStoredApiKeys();
}

/** Get one specific API key by env var name. */
export function getApiKey(name, fallback = '') {
  const all = getAllApiKeys();
  return all[name] || fallback;
}

/** Save one or more API keys to localStorage. A null, undefined or blank
 * value REMOVES the entry; with no built-in defaults, that returns the
 * provider to "not configured" and its layer to the keyless rendering. */
export function saveApiKeys(updates) {
  if (!updates || typeof updates !== 'object') return;
  const stored = { ...getStoredApiKeys() };
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined || String(value).trim() === '') {
      delete stored[key];
    } else {
      stored[key] = String(value).trim();
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    }
  } catch {}
}
