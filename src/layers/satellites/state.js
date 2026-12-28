import { DEFAULT_SATELLITE_CLASSES } from './classes.js';
import { worldClock, worldTimeFor } from '../../time/worldClock.js';

export function createState({ services }) {
  const { setOverlayEntries, setOverlaySourceVisible, clearOverlaySource } =
    services.overlays;
  const state = {};

  state.DEFAULT_OVERLAY_HOST = Object.freeze({
    setEntries: setOverlayEntries,
    setVisible: setOverlaySourceVisible,
    clearSource: clearOverlaySource,
  });

  state._overlayHost = state.DEFAULT_OVERLAY_HOST;

  // Satellite catalog: { noradId → { name, satrec, group, line1, line2,
  // satelliteClass, ucs, satcat } } — class, UCS and SATCAT records from
  // src/layers/satellites/classes.js and the sources the update read.

  /**
   * The satellite catalog, NORAD id → entry. Readers use `get`, `has`,
   * `size`, `forEach`, `values()`, `entries()` and `for…of`.
   *
   * An entry read from the catalog is valid until the next read or step of
   * the catalog: the next `get`, or the next entry of a `forEach`, `for…of`
   * or `values()` walk. A catalog may hold its entries in arrays and answer
   * every read with one reused view. So keep the NORAD id, not the entry,
   * and read again by id; read the fields needed before anything that may
   * read the catalog (another entry, a class or style check, the tracked
   * sample), and never keep an entry in a Map, Set, closure, record, cache
   * or answer, or across a frame or an `await`. An entry's `satrec`,
   * `sensor` (a sensors.js pack entry), `groups` and the `cockpitIdentity`
   * written on it may be kept: the catalog keeps those objects alive an id.
   * Its other object fields (`ucs`, `satcat`) are read with the entry.
   * src/testSupport/leasedCatalog.mjs is such a catalog, and
   * catalogLifetime.test.mjs runs the layer's tests against it.
   * @type {Map<number, object>}
   */
  state._catalog = new Map();

  /** The draw sets (`{points, tracked, rings}`), owned by the rendering part. */
  state._sets = null;

  state._points = new Map();
  // noradId → the point item its dot is drawn from (the rendering part's)
  /** Stable lightweight records reused by the detection overlay between updates. */

  state._detectionObjects = new Map();
  /** The array getDetectableObjects fills and returns on every call. */
  state._detectionResult = [];

  // noradId → { base, gmstAtBake, item }, owned by the rendering part: base
  // is the ring baked in ECEF at gmstAtBake; the preRender tick turns it to
  // current GMST (rigid Z-rotation, WS-D1) into the line item drawn.

  state._orbitPaths = new Map();

  state._count = 0;

  state._lastUpdate = null;
  state._countCompletedAt = null;

  /** @type {string|null} Surfaced fatal feed error (e.g. CelesTrak unreachable). */

  state._lastError = null;

  /** @type {number} Number of CelesTrak groups unavailable in the latest partial refresh. */

  state._partialFailedCount = 0;

  // Cache provenance belongs to admitted core and dense records separately.
  state._coreStale = false;
  // How current the SATCAT records behind the classes are: null before any
  // read, then 'current' | 'stale' | 'unavailable' (see ingestion.js).
  state._satcatState = null;
  // When _satcatState was last set (Date.now()); a current read is kept
  // SATCAT_KEEP_MS (src/layers/satellites/ingestion.js).
  state._satcatReadAtMs = Number.NEGATIVE_INFINITY;
  /** Group paths whose SATCAT endpoint returned 400/404 (bounded suppression). */
  state._satcatUnsupportedGroups = new Set();
  state._denseStale = false;
  state._coreCountIncomplete = false;
  state._denseFallback = false;

  state._activeUpdateControllers = new Set();

  state._denseLoadController = null;

  state._viewer = null;

  state._preRenderListener = null;

  state._lastPropagation = 0;

  // The world time of the last frame that reckoned the points (motion.js),
  // NaN before the first.
  state._lastReckonMs = NaN;

  state._lastRingRotation = 0;

  state._lastFocusUpdate = 0;

  /** Points whose animated emphasis remains outside the 1.0 deadband. */

  state._activeFocusCount = 0;

  state._enabled = false;

  // Click-to-track state

  state._trackedNorad = null;
  /**
   * The station the tracked satellite is docked to, by both orbits compared
   * (tracking.js: when tracking begins, once a second, and after a catalog
   * rebuild): its NORAD number, or null.
   */
  state._trackedDockedToStation = null;

  state._pendingTrackingRestore = null;

  state._trackingIntentGeneration = 0;

  state._trackingRefreshEpoch = 0;

  state._lastTrackingRefreshOutcome = {
    epoch: 0,
    status: 'unavailable',
    failedGroups: [],
  };

  state._trackedEntity = null;
  /** The FollowTarget the camera follows the tracked satellite with. */
  state._followTarget = null;

  state._clickSubscription = null;

  /** @type {(() => void)|null} follow-changed listener disposer (cross-layer untrack) */

  state._trackedEntityChangedRemove = null;

  // Runtime params (DataLayerManager.setLayerParams path)

  state._params = {
    catalog: 'core',
    showPoints: true,
    showOrbits: true,
    // Which satellite classes show (src/layers/satellites/classes.js). Starlink
    // follows `catalog`: its points exist only in dense mode.
    classes: { ...DEFAULT_SATELLITE_CLASSES },
  };
  // 'core' | 'dense'

  /** SATCAT records (object type, status, owner) by NORAD id, last update. */
  state._satcat = new Map();

  /** The UCS pack by NORAD id, once loaded; null until then or if it failed. */
  state._ucs = null;

  /** The imaging-sensor index, once loaded; null until then or if it failed. */
  state._sensors = null;

  state._coreIds = [];
  // norad ids of non-dense catalog entries, round-robin order

  state._coreCursor = 0;
  // next non-dense id to re-propagate in expanded round-robin mode

  /** Canonical GNSS constellation currently highlighted from tracked selection, or null. */
  state._constellationHighlight = null;

  state._denseIds = [];
  // norad ids of dense extras, round-robin order

  state._denseCursor = 0;
  // next dense id to re-propagate

  state._denseLoadToken = 0;
  // invalidates in-flight dense loads on mode flip/reload

  state._denseLoadPromise = null;

  /**
   * Dense-load lifecycle: 'idle' → 'loading' → 'ready' | 'failed'.
   * The catalog param flips synchronously but the Starlink shell arrives over
   * seconds and can fail outright (CelesTrak 502s this feed regularly), so the
   * row chip reports THIS, not the param. An active chip must mean dense points
   * are actually on screen.
   */

  state._denseStatus = 'idle';

  /** @type {string|null} Why the last dense load failed, for the chip tooltip. */

  state._denseError = null;

  /** Bumped on every bulk catalog mutation; keys the row-legend tally cache. */

  state._catalogRevision = 0;

  state._classTallyCache = { revision: -1, counts: null };

  /** @type {(() => void)|null} Manager callback: "this layer's row controls changed". */

  /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
  state._panel = null;
  /** Moves when the positions worker answers (positionsClient.js). */
  state._nearbyRevision = 0;

  /** @type {Set<number>} NORAD ids co-located with the tracked satellite. */

  state._dockedCompanions = new Set();

  state._lastDockedScanMs = Number.NEGATIVE_INFINITY;

  // Per-frame cache for the tracked satellite (WS-D2): dot, host readout, camera, and
  // getTrackedInfo all read one SGP4 sample per rendered frame, keyed on
  // the rendered-frame number, so they never diverge in epoch.

  state._trackedFrameNumber = -1;

  state._trackedFrameGeo = null;
  // { longitude, latitude, altitude } or null

  // The matching ECEF sample; the rendering part creates it.
  state._trackedFrameCartesian = null;

  /** Optional deterministic clock used only by the production-frame test seam. */

  state._trackedFrameNowForTest = null;

  // Cockpit orbital-view hold (cockpitSubject.js): the NORAD id the Cockpit
  // camera rides, and what the hold hid so release restores exactly that.

  state._cockpitSubjectNorad = null;

  state._cockpitHiddenPoints = new Set();

  state._cockpitHiddenPath = null;

  state._cockpitHiddenDot = false;

  /** The time satellites are propagated to, in epoch ms. */

  state.now = worldTimeFor('satellites');

  /** The catalog changed, so the time satellites can be shown at may have. */

  state.coverageChanged = () => worldClock.coverageChanged();

  /** Update the explicit model only when the rounded altitude line changes. */
  /** Epoch of the last shared-context refresh for the tracked satellite. */

  state._contextRefreshedAtMs = 0;

  state._lookupTleText = null;

  /** A WeakRef to `_lookupTleText`'s parsed entries (`lookupTleEntries`). */
  state._lookupTleEntries = null;
  return state;
}
