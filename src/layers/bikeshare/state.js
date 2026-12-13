export function createState() {
  return {
    /** @type {object|null} The viewer the layer draws on. */
    _viewer: null,
    /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
    _panel: null,
    /** Draw set of the station dots (`drawOf(viewer).points`), or null. */
    _stationSet: null,
    /** Covered cities' markers, shown above the activation height, or null. */
    _coverageSet: null,
    /** The shell's camera action for a marker's flight (`attachShellServices`), or null. */
    _runNavigation: null,
    /** Draw set of the selected station's highlight dot, or null. */
    _selectedSet: null,
    _enabled: false,
    /** Whether Smart Layers currently owns the layer (lightweight automatic mode). */
    _autoManaged: false,
    /**
     * Set when Smart Layers releases automatic ownership without promotion
     * (e.g. during retirement dissolve) so subsequent cap clears, timers, or
     * polls do not flash manual presentation or start new requests until
     * explicitly promoted, re-adopted, or re-enabled.
     */
    _unpromotedRelease: false,
    /** @type {{ maxStations?: number }|null} Optional controller volume cap override. */
    _volumeCap: null,
    _cameraDebounceTimer: null,
    /** @type {(() => void)|null} */
    _cameraChangedOff: null,
    /** Hysteresis flag for altitude-based activation. */
    _altitudeGateEnabled: false,
    /** @type {Promise<void>|null} The proximity check the last enable() started. */
    _enabling: null,
    /** Incremented on each proximity check so stale async work can bail out. */
    _proximityGeneration: 0,
    /** @type {Set<string>} */
    _activeCityIds: new Set(),
    /** @type {Map<string, { stationKeys: Set<string> }>} Rendered station keys per city. */
    _cityRuntime: new Map(),
    /** @type {Map<string, Map<string, Object>>} cityId -> stationId -> StationInfo. */
    _stationInfoCache: new Map(),
    /** @type {Map<string, { timestamp: number, statusMap: Map<string, Object> }>} */
    _statusCache: new Map(),
    /** @type {Map<string, { promise: Promise, controller: AbortController }>} */
    _inFlightInfo: new Map(),
    /** @type {Map<string, { promise: Promise, controller: AbortController }>} */
    _inFlightStatus: new Map(),
    /** @type {Map<string, Object>} Render records keyed by "cityId:stationId". */
    _stationRenderMap: new Map(),
    /** @type {(() => void)|null} */
    _clickSubscription: null,
    /** @type {string|null} */
    _selectedKey: null,
    _count: 0,
    /** Timestamp (ms) of the last successful status update. */
    _lastUpdate: null,
    _loadingOps: 0,
    /**
     * @type {Set<string>} Per city: one retired feed must not fail the
     * layer; getStats() (controls.js) reports failed only when nothing is left
     * to draw.
     */
    _failedCityIds: new Set(),
    _limitWarned: false,
  };
}

/** Whether the layer is currently in automatic mode (including unpromoted retirement). */
export function isAutoSession(layerState) {
  return Boolean(layerState._autoManaged || layerState._unpromotedRelease);
}
