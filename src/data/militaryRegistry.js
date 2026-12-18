

const MIL_POLL_INTERVAL_MS = 60000;

/** @type {Set<string>} Lowercase ICAO24 hexes known to be military. */
const _milIcaos = new Set();
/** @type {boolean} True while the dedicated military layer is enabled. */
let _militaryLayerActive = false;
/** @type {Set<(active: boolean) => void>} Fired on active-state TRANSITIONS. */
const _activeChangeListeners = new Set();
/** @type {number} Epoch ms of the last registry refresh (any source). */
let _lastRefreshMs = 0;
/** @type {boolean} A self-poll fetch is in flight. */
let _polling = false;

/**
 * True when the dedicated military layer currently renders these aircraft
 * (the flights layer should suppress duplicates rather than restyle them).
 * @returns {boolean}
 */
export function isMilitaryLayerActive() {
  return _militaryLayerActive;
}

/**
 * Marks the dedicated military layer enabled/disabled. On a TRANSITION
 * (value actually changed) the registered change listeners fire so the
 * flights layer can reconcile its duplicates immediately instead of waiting
 * out its 30 s poll (pre-ship audit M2).
 * @param {boolean} active - Whether the military layer renders.
 * @returns {void}
 */
export function setMilitaryLayerActive(active) {
  const next = !!active;
  if (next === _militaryLayerActive) return;
  _militaryLayerActive = next;
  for (const listener of _activeChangeListeners) {
    try {
      listener(next);
    } catch {

    }
  }
}

/**
 * Subscribes to military-layer active-state transitions (fired only when the
 * value changes, AFTER the new state is committed).
 * @param {(active: boolean) => void} listener - Change callback.
 * @returns {() => void} Unsubscribe function.
 */
export function onMilitaryLayerActiveChange(listener) {
  if (typeof listener !== 'function') return () => {};
  _activeChangeListeners.add(listener);
  return () => _activeChangeListeners.delete(listener);
}

/**
 * Replaces/extends the known-military set from a fresh poll.
 * Adds only — transient dropouts from one poll must not declassify an
 * aircraft mid-session (the set stays small: a few hundred hexes).
 * @param {Iterable<string>} icaos - ICAO24 hexes from a /v2/mil response.
 * @returns {void}
 */
export function registerMilitaryIcaos(icaos) {
  for (const icao of icaos || []) {
    const hex = String(icao || '').trim().toLowerCase();
    if (hex) _milIcaos.add(hex);
  }
  _lastRefreshMs = Date.now();
}

/**
 * Whether an aircraft is known military.
 * @param {string} icao24 - ICAO24 hex (any case).
 * @returns {boolean}
 */
export function isMilitaryIcao(icao24) {
  return _milIcaos.has(String(icao24 || '').toLowerCase());
}

/**
 * Refreshes the registry from /api/adsblol/mil when stale — used by the
 * flights layer so classification works while the military layer is off
 * (the military layer's own polls keep it fresh otherwise). The dev proxy
 * caches upstream responses, so this is nearly free.
 * @returns {void} Fire-and-forget; failures leave the current set intact.
 */
export function refreshMilitaryRegistryIfStale() {
  if (_militaryLayerActive) return;
  if (_polling || (Date.now() - _lastRefreshMs) < MIL_POLL_INTERVAL_MS) return;
  _polling = true;
  (async () => {
    try {
      const response = await fetch('/api/adsblol/mil', { signal: AbortSignal.timeout(10000) });
      if (!response.ok) return;
      const data = await response.json();
      const aircraft = Array.isArray(data?.ac) ? data.ac : [];
      registerMilitaryIcaos(aircraft.map((entry) => entry?.hex));
    } catch {

    } finally {
      _polling = false;
    }
  })();
}
