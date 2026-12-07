import {
  createCableReferenceSweepGate,
  createCableOverlayPublisher,
} from './overlay.js';

export function createState({ sweepClock, overlayHost }) {
  return {
    _viewer: null,
    _enabled: false,
    _loading: false,
    _loaded: false,
    _count: 0,
    _error: null,
    _lastUpdate: null,
    _loadingLabel: '',
    _abort: null,
    /** Monotonic load-ownership token; every load() start claims a new one. */
    _loadGeneration: 0,
    /**
     * The layer's draw sets, made at init: cable and landing lines (draped),
     * pins (flush glowing coastal micro-nodes), fills (polygons), stems and
     * reference points (bounded close-zoom + selection cohort only).
     */
    _sets: null,
    /** Set ids this layer made, for matching picks. */
    _setIds: new Set(),
    /** What each drawn item is, by set id then item id (picks fly to it). */
    _picks: new Map(),
    /** Drawn surface items, culled by their feature's reference each sweep. */
    _surfaceItems: [],
    /** Fetched JSON kept across disable/enable (see releaseDrawing). */
    _cachedCableJson: null,
    _cachedLandingJson: null,
    _referenceRecords: [],
    /** Bounded set of reference records whose stems are currently materialized. */
    _activeStemRecords: new Set(),
    /** Active stem/reference ids (including optional selected stretch stem). */
    _activeStemIds: new Set(),
    /** Close-zoom candidate records with valid named labels (for live stem sync). */
    _closeStemCandidates: [],
    /** Whether the latest sweep had more close-zoom candidates than `CABLE_STEM_MAX_COUNT`. */
    _closeStemCapOverflow: false,
    /** Records whose label was placed below its anchor; kept flush until next sweep to avoid oscillation. */
    _stemSuppressedIds: new Set(),
    /** Consecutive frames an already-active stem saw a transient null paintRect (prevents 1-frame collapse). */
    _stemMissCounts: new Map(),
    /** Last camera eye synced for continuous active-stem height tracking. */
    _lastActiveStemEye: null,
    /** Last selected-stretch stem tip ECEF so unchanged orbital sweeps skip upserts. */
    _selectedAnchorTip: null,
    /** Whether any drawn line uses a glow material (supports live set alpha). */
    _hasGlowLines: false,
    /** Last eye log-height and set alpha applied to `sets.lines` (hysteresis). */
    _lastLineAlphaLogH: NaN,
    _lastLineAlpha: 1,
    /** The cable or landing point a click named, or null. */
    _selected: null,
    _clickSubscription: null,
    /** Off for the name card's side of the one map selection. */
    _selectionYield: null,
    _preRenderRemover: null,
    _moveEndRemover: null,
    _mapStackRemover: null,
    /** What ground lines drape on; refined from live scene state at init. */
    _clampTo: 'both',
    _referenceLabelCount: 0,
    _referenceSweepGate: createCableReferenceSweepGate({ now: sweepClock }),
    _overlayPublisher: createCableOverlayPublisher({ host: overlayHost }),
    /** Reused winner→entry scratch so a sweep allocates no arrays. */
    _publishScratch: [],
    /**
     * Last published cohort signature (ids + quantized priorities). A parked
     * camera reproduces the same winners every sweep; skipping the identical
     * republish keeps the host from requesting a render per publish. Tip
     * positions need no republish either: the host reprojects the same
     * mutable Cartesians on every painted frame.
     */
    _lastPublishedIds: [],
    _lastPublishedPriorities: [],
    _lastPublishedCount: -1,
  };
}
