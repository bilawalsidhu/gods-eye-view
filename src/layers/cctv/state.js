export function createState({ services }) {
  const {
    clearOverlaySource,
    hitTestWorldOverlay,
    setOverlayEntries,
    setOverlaySourceVisible,
    setSurfaceBracketMaskQuad,
  } = services.overlays;
  const layerState = {};

  // ---------------------------------------------------------------------------
  // Module-scoped mutable state
  // ---------------------------------------------------------------------------

  layerState._viewer = null;

  /** The catalog's camera icons: the icon book over their draw set. */
  layerState._icons = null;
  layerState._counts = null;

  layerState._records = [];

  layerState._catalogLoaded = false;
  // Where the cameras were, [lat, lon] pairs, while the layer's memory is
  // freed (its releaseMemory); null otherwise.
  layerState._releasedPositions = null;

  layerState._recordById = new Map();

  layerState._coverageEntities = [];

  layerState._projectionEntities = [];

  layerState._enabled = false;

  layerState._activeCameraId = null;

  // Advances when a user reselects the already-active camera. The geometry
  // activation remains a no-op, but browser-only camera UI can retry playback.
  layerState._activeCameraReselection = 0;

  layerState._coverageMode = 'on';
  // 'off' | 'on' (wireframes) | 'viewshed' (color-coded volumes)

  layerState._showProjection = true;

  layerState._autoHop = false;

  // True while the active camera is the one enable() opened on and nobody has
  // chosen a camera since: each settled move then re-picks the one nearest
  // the view, so a share flight that lands after enable still opens nearby.

  layerState._openingCameraProvisional = false;
  // True while Smart Layers, not the person, has the layer on. The layer then
  // opens no camera of its own: no monitor plane, frustum or header until a
  // camera is chosen. `_openingWithheld` says an opening camera is owed if the
  // person takes the layer over.
  layerState._autoManaged = false;
  layerState._openingWithheld = false;
  // True during notification of a layer-owned activation such as a timed
  // Auto-hop step, a settled-view re-pick or a restored opening camera.
  layerState._quietActivation = false;

  // An explicit empty-space deselect keeps AUTO HOP configured but prevents its
  // timer from silently choosing a replacement. A later explicit activation or
  // AUTO HOP toggle-on releases the hold.

  layerState._autoHopSuspended = false;

  // Prev/Next walk order and the camera it last reached.
  layerState._cameraWalk = null;
  // Context's Cameras list area, `{lat, lon, radiusKm, order}`, or null.
  layerState._nearbyArea = null;

  layerState._autoHopSec = 18;

  layerState._lastHopAt = 0;

  layerState._lastViewContext = '';

  layerState._clickSubscription = null;

  layerState._count = 0;

  layerState._lastUpdate = null;

  layerState._lastHealthSyncAt = 0;

  layerState._lastError = null;

  layerState._healthById = new Map();

  layerState._calibrationById = new Map();

  layerState._listeners = new Set();

  // Every attached stream (plane and docked camera), and whether the layer
  // holds them paused (pauseStreams/resumeStreams).
  layerState._streams = new Set();
  layerState._streamsPaused = false;
  // Whether the cameras show the past (`showPast`): a host that plays
  // recorded footage at the timeline's time says so.
  layerState._showingPast = false;

  layerState._projectionRaf = 0;

  layerState._removeFocusAppearListener = null;

  layerState._lastFocusStyleAt = 0;

  /** Icons whose animated emphasis remains outside the 1.0 deadband. */

  layerState._activeFocusStyleCount = 0;

  // The view pass's screen-point scratch: its projection writes only x and y.
  layerState._scratchViewScreen = { x: 0, y: 0 };

  // Counts view passes; a record shown by the latest pass carries its number.

  layerState._viewPassId = 0;

  // Records whose icons the last view pass showed (see refreshHorizonCulling):
  // geometry refinement, the tiles-ready completion pass and ambient cards
  // work over these, not the whole catalog.

  layerState._viewRecords = [];

  // The active camera's coverage neighbours, including grouped ones. A
  // grouping change in this cohort requires a coverage refresh.
  layerState._coverageCohort = null;
  // The cohort minus grouped cameras, last drawn by refreshCoverageStyles.
  // These belong to the geometry working set even off screen.
  layerState._coverageVisibleIds = new Set();

  // View pass triggers besides camera settle: an interval while the camera
  // moves, and a canvas resize observer.

  layerState._viewMotionTimer = 0;

  layerState._viewResizeObserver = null;

  layerState._viewResizeCanvas = null;

  // The camera port the moveStart/moveEnd listeners are on.

  layerState._viewListenerCamera = null;
  // Reruns the view pass when terrain loads or the surface changes.
  layerState._surfaceListener = null;
  layerState._surfaceListenerGlobe = null;

  // A motion pass changed the shown set and the settle pass has not yet told
  // subscribers; the camera pose the last view pass ran at.

  layerState._viewUnpublished = false;

  layerState._viewPose = null;

  // { at, ms } — when the last motion pass ran and what it cost.

  layerState._viewMotionPass = null;

  // Retries the view geometry a drain left unresolved, once cells warm.

  layerState._viewGeometryRetryTimer = 0;

  // { key, count } — the active camera's coverage-overlap count, which the
  // summary reads on every notification.

  layerState._neighborCountCache = null;

  // Staggered geometry-load queue state (see startGeometryLoadQueue).

  layerState._geoQueue = [];

  /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
  layerState._panel = null;

  layerState._geoQueueTimer = 0;

  layerState._geoLoading = false;

  layerState._geoLoadTotal = 0;

  layerState._geoLoadDone = 0;

  layerState._geoProgressNotifier = null;

  // One-shot completion latch for shared floor resolution: the enable-time queue
  // can drain while DEM cells or 3D tiles are still loading. The first update()
  // tick that sees projectionTilesReady() re-enqueues unresolved records ONCE;
  // shared mesh cells remain one-shot and idle ticks stay sample-free. Reset by
  // startGeometryLoadQueue so each enable-time drain gets its own completion pass.

  layerState._tilesReadyReenqueued = false;

  // Calibration ADJUST mode: while true, the active camera renders the
  // direct-manipulation gizmo. Reset on layer disable.

  layerState._calibrationMode = false;

  layerState._gizmo = null;

  layerState._lastTransientNotifyAt = 0;

  // Last surface regime the record geometry was recomputed for. The map-stack
  // change listener compares the CURRENT regime (derived live from whether the
  // renderer shows the globe) against this so bing→osm switches (same
  // 'terrain-globe' regime) don't trigger a pointless full-catalog rewrite.

  layerState._lastAppliedRegime = null;

  // Window listener for the 'gev:map-stack-changed' CustomEvent the scene
  // dispatches (removed in destroy).

  layerState._mapStackListener = null;

  // The Off of the camera's moveEnd listener for the horizon-culling pass
  // (called in destroy). Event-driven only — never a per-frame loop, so the
  // zero-steady-state-work invariant holds.

  layerState._horizonCullListener = null;
  // The Off of the camera's `changed` listener that re-tiers Atlas markers
  // as the view crosses a tier (event-driven too: it runs only on a move).
  layerState._atlasTierListener = null;
  layerState._atlasFrameListener = null;

  // Ambient card tier state. The card set is rebuilt only on
  // moveEnd/enable/activation (refreshAmbientCards); frame slots are STABLE
  // objects shared with the overlay host so landed frames appear without an
  // entry rebuild.

  layerState._cardIds = new Set();

  /** @type {Map<string,{misses:number,since:number}>} */

  layerState._cardGraceState = new Map();

  /** @type {Map<string,{frame:*, stamp:number, failCount:number, lastAttemptAt:number}>} */

  layerState._cardFrameSlots = new Map();

  layerState._cardFetchTimer = 0;

  /** In-flight card-frame fetch count (burst allows up to 4, steady is 1). */

  layerState._cardFetchInFlightCount = 0;

  /** @type {Set<HTMLImageElement>} in-flight fetches, detached on teardown. */

  layerState._cardFetchImages = new Set();

  /** @type {Set<string>} camera ids with an in-flight fetch (no double-fetch). */

  layerState._cardFetchPendingIds = new Set();

  layerState._cardFetchCount = 0;

  layerState._cardLastFetchAt = 0;

  layerState._cardMinFetchSpacingMs = null;

  /** Pacer mode telemetry: 'burst' during cold fill, 'steady' after. */

  layerState._cardFetchMode = 'steady';

  layerState.DEFAULT_CCTV_OVERLAY_HOST = Object.freeze({
    clearSource: clearOverlaySource,
    hitTest: hitTestWorldOverlay,
    setEntries: setOverlayEntries,
    setMaskQuad: setSurfaceBracketMaskQuad,
    setVisible: setOverlaySourceVisible,
  });

  layerState._cctvOverlayHost = layerState.DEFAULT_CCTV_OVERLAY_HOST;

  layerState._projectionOverlayOwnerId = null;

  /**
   * Product presentation option. Shipped behavior keeps the active camera's
   * thumbnail absent because its monitor plane is the active representation.
   */

  layerState._activeCameraCardEnabled = false;

  /** Camera id currently holding the hover-summoned pinned card (or null). */

  layerState._hoverCardId = null;

  layerState._hoverReleaseTimer = 0;

  layerState._hoverLastPickAt = 0;

  // True between camera.moveStart and moveEnd — hover picking pauses while the
  // camera is in motion (picks during a flight would fight the reselection).

  layerState._cameraMoving = false;

  // The Off of the camera's moveStart listener.
  layerState._moveStartListener = null;
  layerState._sourceAbort = null;

  // Glow-dot mode: user feed-kind filter pills, hysteresis altitude band,
  // quantized world-cell bucket cache, cluster summaries, and tally cache.
  layerState._feedFilters = { video: true, still: true, unknown: true };
  layerState._glowBand = -1;
  layerState._glowCellLevel = -1;
  layerState._glowBucketCache = null;
  layerState._glowClusters = new Map();
  layerState._feedTallyCache = null;
  return layerState;
}
