export function createState({ services }) {
  const state = {};

  Object.assign(state, {
    viewer: null,
    /** The layer's draw sets (`dots`, `outlines`, `fills`) while attached. */
    sets: null,
    enabled: false,
    /** True while Smart Layers, not the person, has this layer on. */
    autoManaged: false,
    records: [],
    recordById: new Map(),
    selectedId: null,
    /**
     * The selected site's record as last seen with a footprint or outline,
     * kept while it stays selected (rendering.js `syncSelectedGeometry`).
     */
    selectedGeometry: null,
    /**
     * The kept record while it stands in the loaded records for the bare
     * points a refresh brought, and those points (selection.js
     * `retainSelected`).
     */
    retained: null,
    /**
     * The selected site's whole-footprint read: its id, abort controller and
     * state (`pending`, `found`, `missing` or `failed`), kept for as long as
     * the site stays selected (selection.js `resolveFootprint`).
     */
    footprintLookup: null,
    lastUpdate: null,
    error: null,
    status: 'idle',
    stale: false,
    /** Whether the upstream truncated at its element cap for the current view. */
    saturated: false,
    loading: false,
    abort: null,
    /** Pending timed retry while status is 'unavailable' (see scheduleUnavailableRetry). */
    retryTimer: null,
    /** Current backoff step for that retry; 0 = next failure starts at the minimum. */
    retryDelayMs: 0,
    retryAt: 0,
    failureReason: null,
    moveEndRemove: null,
    clickSubscription: null,
    timer: null,
    /** Whether the Data Layers row's nearby search is running. */
    nearbySearchBusy: false,
    /** The panels' handle from init: the Data Layers row repaints through it. */
    panel: null,
    /** Contacts subject position; when set, it replaces the camera viewport. */
    contextAnchor: null,
    /** Latest subject centre, independent of the retained tile-fetch anchor. */
    contextPosition: null,
    /** Coverage of the last successful load: viewport, or radius around a subject. */
    coverage: { kind: 'viewport' },
    /**
     * What each drawn record last drew: its geometry key, outline item ids,
     * context carrier, height and selection, for in-place updates.
     */
    renderedKeys: new Map(),
  });
  return state;
}
