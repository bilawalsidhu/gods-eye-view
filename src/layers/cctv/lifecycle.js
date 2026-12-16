import { heldCameraIds } from '../../data/heldCameras.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { distance, dot } from '../../geo/vector.js';
import { greatCircleKm } from '../../geoDistance.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findGlobe,
} from '../../render/rendererOf.js';
import {
  CCTV_AMBIENT_CARD_FADE_END_M,
  CCTV_OVERLAY_SOURCE_ID,
} from '../../data/cctvCards.js';
import { GIZMO_ID_PREFIX } from '../../data/cctvGizmo.js';
import { ownsCctvPick } from './pickIds.js';
import { inputFor } from '../../input/dispatcher.js';
import { ATLAS_TIER_CHANGED_THRESHOLD } from '../../data/atlasMarkers.js';
import {
  GROUND_PRIOR_INIT_WAIT_MS,
  CALIBRATION_RANGE_FLOOR_M,
  VIEW_MOTION_REFRESH_MS,
  VIEW_MOTION_MIN_MOVE_FRACTION,
  VIEW_MOTION_MIN_TURN_DEG,
  VIEW_MOTION_COST_FACTOR,
} from './policy.js';

const MIN_TURN_COS = Math.cos((VIEW_MOTION_MIN_TURN_DEG * Math.PI) / 180);

export function createLifecycle({
  state: layerState,
  services,
  parts,
  source,
  presentation = null,
}) {
  const { activateCctvCameraFromWorldClick } = services.activation;
  const {
    resolvePickId,
    registerPickOwner,
    unregisterPickOwner,
    clickCard,
    registerClickClaim,
    unregisterClickClaim,
  } = services.picking;
  const { onFocusTargetAppear } = services.focus;
  const { releaseContinuousRender } = services.render;

  /**
   * The settled-view pass: thin the icons, queue the newly visible geometry,
   * reselect cards, and tell subscribers when the shown
   * set changed since they were last told, including by motion passes.
   */
  function settleView() {
    const changed = parts.rendering.refreshHorizonCulling();
    noteViewPose();
    parts.geometryQueue.enqueueViewGeometry();
    parts.cards.refreshAmbientCards();
    parts.projection?.startProjectionLoop?.();
    if (changed || layerState._viewUnpublished) {
      layerState._viewUnpublished = false;
      parts.presentation.notifyListeners();
    }
  }

  /** Records the camera pose the last view pass ran at. */
  function noteViewPose() {
    const pose = findCamera(layerState._viewer)?.pose();
    if (!pose) return;
    layerState._viewPose = {
      position: pose.position,
      direction: pose.direction,
    };
  }

  /**
   * Whether the camera moved or turned enough since the last view pass to
   * change what is on screen. A camera that tracks or flies without settling
   * would otherwise rerun the full pass on every tick.
   */
  function viewPoseChanged() {
    const now = findCamera(layerState._viewer)?.pose();
    const pose = layerState._viewPose;
    if (!pose || !now) return true;
    // An eye with no geographic position (the earth's centre) has no height.
    const height = Math.max(1, Number.isFinite(now.height) ? now.height : 0);
    const moved = distance(now.position, pose.position);
    if (moved > height * VIEW_MOTION_MIN_MOVE_FRACTION) return true;
    return dot(now.direction, pose.direction) < MIN_TURN_COS;
  }

  function viewMotionTick() {
    if (!layerState._enabled) return;
    const now = performance.now();
    const pass = layerState._viewMotionPass;
    if (pass && now - pass.at < pass.ms * VIEW_MOTION_COST_FACTOR) return;
    if (!viewPoseChanged()) return;
    if (parts.rendering.refreshHorizonCulling())
      layerState._viewUnpublished = true;
    noteViewPose();
    if (layerState._cardIds.size > 0) {
      const height = findCamera(layerState._viewer)?.pose()?.height;
      if (Number.isFinite(height) && height > CCTV_AMBIENT_CARD_FADE_END_M) {
        parts.cards.refreshAmbientCards();
      }
    }
    parts.geometryQueue.enqueueViewGeometry();
    layerState._viewMotionPass = { at: now, ms: performance.now() - now };
  }

  /**
   * The Atlas stems follow the view: each frame, and on the camera's
   * `changed` event, ease them one step toward the view's stem and run the
   * view pass now when they reached their next baked length or the street
   * tier changed, instead of at the next motion tick or settle. Between
   * those it reads the pose and returns. While the stems are still easing it
   * asks for the next frame; once they have arrived it asks for nothing.
   */
  function atlasTierTick() {
    if (!layerState._enabled) return;
    const pose = findCamera(layerState._viewer)?.pose();
    if (!pose) return;
    if (parts.rendering.atlasTierChanged(pose)) {
      if (parts.rendering.refreshHorizonCulling())
        layerState._viewUnpublished = true;
      noteViewPose();
      parts.geometryQueue.enqueueViewGeometry();
    }
    if (parts.rendering.atlasSelectionAnimating?.())
      services.render.governorRequestRender?.('atlas-select');
    else if (parts.rendering.atlasStemsAnimating())
      services.render.governorRequestRender?.('cctv-stems');
  }

  function startViewMotionTimer() {
    if (layerState._viewMotionTimer) return;
    layerState._viewMotionTimer = setInterval(
      viewMotionTick,
      VIEW_MOTION_REFRESH_MS,
    );
  }

  function stopViewMotionTimer() {
    clearInterval(layerState._viewMotionTimer);
    layerState._viewMotionTimer = 0;
  }

  /**
   * Listen for the camera's moves on the viewer's camera port: hover picking
   * pauses while it moves, and the view pass reruns on an interval until the
   * move ends, then once more. A re-init against a new viewer moves the
   * listeners to its camera; one against the same viewer keeps them.
   */
  function attachViewListeners() {
    const globe = findGlobe(layerState._viewer);
    if (layerState._surfaceListenerGlobe !== globe) {
      layerState._surfaceListener?.();
      layerState._surfaceListener = null;
      layerState._surfaceListenerGlobe = globe;
    }
    if (!layerState._surfaceListener && globe?.on) {
      // Refresh drawn heights when terrain finishes loading or the surface changes.
      let version = globe.surfaceVersion?.();
      let terrainPending = globe.isSettled?.('terrain') === false ? 1 : 0;
      layerState._surfaceListener = globe.on('progress', (progress) => {
        const next = globe.surfaceVersion?.();
        const loaded = progress?.terrainPending === 0 && terrainPending !== 0;
        const swapped = next !== version;
        version = next;
        terrainPending = progress?.terrainPending ?? terrainPending;
        if (
          (loaded || swapped) &&
          layerState._enabled &&
          !layerState._cameraMoving
        )
          settleView();
      });
    }
    const viewCamera = findCamera(layerState._viewer);
    if (
      layerState._viewListenerCamera &&
      layerState._viewListenerCamera !== viewCamera
    ) {
      layerState._horizonCullListener?.();
      layerState._moveStartListener?.();
      layerState._atlasTierListener?.();
      layerState._atlasFrameListener?.();
      layerState._horizonCullListener = null;
      layerState._moveStartListener = null;
      layerState._atlasTierListener = null;
      layerState._atlasFrameListener = null;
      layerState._cameraMoving = false;
    }
    layerState._viewListenerCamera = viewCamera;
    if (!layerState._horizonCullListener && viewCamera) {
      // Ambient cards piggyback the same settle event: moveEnd-driven
      // reselection only, never per frame (refreshAmbientCards no-ops while
      // the layer is disabled).
      layerState._horizonCullListener = viewCamera.on('moveEnd', () => {
        layerState._cameraMoving = false;
        stopViewMotionTimer();
        parts.navigation.reopenNearestCamera();
        settleView();
      });
    }
    if (presentation?.atlas && !layerState._atlasTierListener && viewCamera) {
      layerState._atlasTierListener = viewCamera.on('changed', atlasTierTick, {
        threshold: ATLAS_TIER_CHANGED_THRESHOLD,
      });
      layerState._atlasFrameListener =
        findFrame(layerState._viewer)?.on('preRender', atlasTierTick) ?? null;
    }
    if (!layerState._moveStartListener && viewCamera) {
      // Item B: hover picking pauses while the camera is in motion. A long
      // move (cockpit flight, a drag) never settles, so the view pass also
      // reruns on an interval until it does.
      layerState._moveStartListener = viewCamera.on('moveStart', () => {
        layerState._cameraMoving = true;
        // Release any hover-pinned camera card as soon as the camera moves so
        // it never rides across the map or up into high-altitude views.
        if (layerState._hoverCardId) {
          parts.hover?.clearHoverCard?.();
          parts.cards?.pushAmbientCardEntries?.();
        }
        // enable() starts it for a move already under way.
        if (layerState._enabled) startViewMotionTimer();
      });
    }
  }

  /** Drop the move listeners; nothing reports the end of a move after it. */
  function detachViewListeners() {
    layerState._surfaceListener?.();
    layerState._surfaceListener = null;
    layerState._surfaceListenerGlobe = null;
    layerState._horizonCullListener?.();
    layerState._horizonCullListener = null;
    layerState._moveStartListener?.();
    layerState._moveStartListener = null;
    layerState._atlasTierListener?.();
    layerState._atlasTierListener = null;
    layerState._atlasFrameListener?.();
    layerState._atlasFrameListener = null;
    layerState._cameraMoving = false;
    layerState._viewListenerCamera = null;
    stopViewMotionTimer();
  }

  /** Resets all module-scoped runtime state to initial values. */

  function clearRuntimeState() {
    parts.geometryQueue.stopGeometryLoadQueue();
    stopViewMotionTimer();
    // Idempotent — also covers a re-init without a prior destroy().
    parts.cards.teardownAmbientCards();
    parts.projection.clearProjectionOverlay();
    // An activation probe still to answer lands on none of these records.
    for (const record of layerState._records || [])
      if (record) record.probeToken = (record.probeToken || 0) + 1;
    layerState._records = [];
    layerState._catalogLoaded = false;
    layerState._recordById = new Map();
    layerState._cameraWalk = null;
    layerState._viewRecords = [];
    layerState._coverageVisibleIds = new Set();
    layerState._neighborCountCache = null;
    layerState._coverageCohort = null;
    layerState._viewUnpublished = false;
    layerState._viewPose = null;
    layerState._viewMotionPass = null;
    layerState._healthById = new Map();
    layerState._count = 0;
    layerState._lastUpdate = null;
    layerState._lastHealthSyncAt = 0;
    layerState._lastError = null;
    layerState._lastFocusStyleAt = 0;
    layerState._activeFocusStyleCount = 0;
    // The applied-regime tracker is record-set-scoped — a fresh init
    // recomputes it against the then-current scene.
    layerState._lastAppliedRegime = null;
    layerState._glowBand = -1;
    layerState._glowCellLevel = -1;
    layerState._glowBucketCache = null;
    layerState._glowClusters = new Map();
    layerState._feedTallyCache = null;
  }
  const methods = {
    /**
     * Initializes the CCTV layer: loads camera sources, builds the catalog,
     * restores calibration from localStorage, creates camera icons, sets up click
     * handling, and performs initial health sync. Coverage entities stay lazy.
     * @param {object} viewer - The viewer.
     */
    async init(viewer, { panel = null } = {}) {
      layerState._panel = panel;
      layerState._sourceAbort?.abort();
      const sourceAbort = new AbortController();
      layerState._sourceAbort = sourceAbort;
      if (typeof document !== 'undefined')
        document.addEventListener(
          'visibilitychange',
          parts.cards.handleVisibilityChange,
        );
      layerState._viewer = viewer;
      // Cameras in use (a docked one playing) keep their records until the
      // new catalog's replace them.
      const inUse = heldCameraIds();
      const held = [...(layerState._recordById?.values() ?? [])].filter(
        (record) => inUse.has(record.camera.id),
      );
      clearRuntimeState();
      for (const record of held)
        layerState._recordById.set(record.camera.id, record);
      layerState._enabled = false;
      layerState._activeCameraId = null;
      layerState._autoHopSuspended = false;
      layerState._openingCameraProvisional = false;
      layerState._lastHopAt = 0;
      layerState._lastViewContext = '';
      layerState._calibrationById = parts.calibration.loadCalibrationStore();

      parts.rendering.createCameraIcons(layerState._viewer);

      const sources = await parts.catalog.loadCameraSources();
      const catalogFromSources = parts.catalog.buildCatalogFromSources(sources);
      const catalog = catalogFromSources.length
        ? catalogFromSources
        : parts.catalog.seedCatalog();

      // Viewshed color identity: golden-angle hue over the id-SORTED catalog
      // index — deterministic across sessions for a stable catalog, maximally
      // separated for neighboring cameras.
      const hueIndexById = new Map(
        catalog
          .map((camera) => camera.id)
          .sort()
          .map((id, index) => [id, index]),
      );

      for (const camera of catalog) {
        const savedEntry = layerState._calibrationById.get(camera.id);
        if (savedEntry) {
          // Entries saved before the range floor dropped (no rangeFloorM)
          // keep their effective range by re-basing rangeScale once.
          const values =
            savedEntry.rangeFloorM === CALIBRATION_RANGE_FLOOR_M
              ? savedEntry.values
              : parts.calibration.migrateRangeScaleForFloor(
                  savedEntry.values,
                  camera.rangeM,
                );
          savedEntry.values = values;
          savedEntry.rangeFloorM = CALIBRATION_RANGE_FLOOR_M;
          camera.calibration = parts.calibration.normalizeCalibration(values);
          camera.calSource = savedEntry.source;
        }
        parts.model.ensureCameraPose(camera);
      }

      // Batch the cameras without a shipped ground height through the Re:Earth
      // ellipsoidal ground-prior resolver (asking for a whole catalog of tens of
      // thousands passes its rate limit, and every other layer's ground lookups
      // then fail with it; network-cached — NOT a scene query; the catalog's orthometric
      // groundElevationM feeds the geoid fallback chain). Bounded wait: a warm
      // proxy cache resolves in milliseconds, so records are normally built
      // WITH their prior (correct first paint in every regime); a cold/slow
      // upstream loses the race and the batch applies post-hoc via
      // applyLateGroundPriors instead of hanging init.
      const priorsPromise = parts.ground.resolveGroundPriors(catalog);
      let priorWaitTimer = 0;
      const priors = await Promise.race([
        priorsPromise,
        new Promise((resolve) => {
          priorWaitTimer = setTimeout(
            () => resolve(null),
            GROUND_PRIOR_INIT_WAIT_MS,
          );
        }),
      ]).finally(() => {
        clearTimeout(priorWaitTimer);
      });
      sourceAbort.signal.throwIfAborted();

      for (let i = 0; i < catalog.length; i++) {
        const camera = catalog[i];
        // Ellipsoidal ground prior: the shipped height, else the batch's (null
        // while it is still in flight). Geometry falls back to the catalog
        // value only until the batch lands.
        const groundPrior =
          parts.ground.shippedGroundPrior(camera) || priors?.[i] || null;
        // Cheap first-pass altitude from the ellipsoidal prior (catalog value
        // only as the pre-prior fallback) — the staggered geometry queue
        // refines with sampled tile heights after enable so the init path
        // never raycasts the scene once per camera.
        const priorGround = Number.isFinite(groundPrior?.ellipsoid)
          ? groundPrior.ellipsoid
          : Number(camera.groundElevationM) || 0;
        camera.absoluteHeightM = priorGround + camera.mountHeightM;
        const position = fromDegrees(
          camera.lon,
          camera.lat,
          camera.absoluteHeightM,
        );
        const record = {
          camera,
          position,
          coverageEntities: [],
          projection: null,
          // Regime-aware ground resolution state.
          //   groundPrior — { ellipsoid, source } from the Re:Earth batch,
          //     shipped (precomputed) until a globe stack asks for it, or
          //     drawn-terrain with its read conditions for an unanswered camera.
          //   groundResolved  — PER-REGIME one-shot latch (regime key →
          //     boolean): true once this record's resolution completed for that
          //     regime; such records are excluded from the completion pass so
          //     their geometry freezes. Re-armed only on a genuine pose change,
          //     explicit user select/move, or a surface-regime change — never
          //     on the 10s timer.
          //   groundSamples   — PER-REGIME resolved ground (regime key →
          //     metres): the accepted one-shot scene sample in google-3d, the
          //     mirrored prior in terrain-globe. Kept across re-arms as the
          //     "has ever resolved" memory for the mid-stream guard.
          //   frustumPositions — cached Cartesians for pure recomputes (so
          //     plane placement never re-derives geometry it already has).
          groundPrior,
          groundResolved: {},
          groundSamples: {},
          frustumGeometry: null,
          frustumPositions: null,
          // Activation obstruction probe result: effective-range clamp so
          // the far-cap plane never clips into the tiles. Null = unclamped.
          // Reset + re-probed on every activation; cleared when the user takes
          // the range slider (slider overrides the clamp).
          probeClampRangeM: null,
          // Viewshed: per-camera color identity + the volume primitive handle
          // (exists only in viewshed mode for the visible set). The colours
          // are made from the hue when first drawn (`recordViewshedColors`):
          // a few cameras show a viewshed, and every camera's made at load
          // were megabytes for a large catalog.
          viewshedHueIndex: hueIndexById.get(camera.id) ?? 0,
          viewshedColors: null,
          viewshedVolume: null,
          viewshedActiveTint: false,
        };
        layerState._records.push(record);
        layerState._recordById.set(camera.id, record);
        parts.rendering.addCameraIcon(record);
      }

      layerState._count = layerState._records.length;
      layerState._catalogLoaded = true;
      layerState._releasedPositions = null;
      layerState._glowBucketCache = null;
      layerState._feedTallyCache = null;
      layerState._panel?.invalidate();
      // No camera is picked here: enable() opens on the one nearest the
      // viewer, unless restored params selected one first.

      // If the prior batch lost init's bounded race, apply it post-hoc
      // when it lands (pure recomputes — applyLateGroundPriors guards against
      // a torn-down/re-inited catalog).
      if (!priors) {
        const initRecords = layerState._records.slice();
        priorsPromise
          .then((late) => {
            if (late) parts.ground.applyLateGroundPriors(initRecords, late);
          })
          .catch(() => {});
      }

      // Track the surface regime used for initial geometry. src/app/scene.js
      // dispatches this CustomEvent when the map stack changes. The handler
      // ignores switching, error and same-regime emissions.
      layerState._lastAppliedRegime = parts.ground.currentSurfaceRegime();
      if (!layerState._mapStackListener && typeof window !== 'undefined') {
        layerState._mapStackListener = () =>
          parts.ground.handleMapStackChanged();
        window.addEventListener(
          'gev:map-stack-changed',
          layerState._mapStackListener,
        );
      }

      // Horizon-cull on camera settle (pairs with the icons' always-on-top
      // drawing) + one initial pass so the first paint is already culled.
      attachViewListeners();
      // A resize or rotation changes what is on screen without moving the
      // camera.
      const canvas = canvasOf(layerState._viewer);
      if (layerState._viewResizeCanvas !== canvas) {
        // A re-init against a new viewer observes its canvas instead.
        layerState._viewResizeObserver?.disconnect();
        layerState._viewResizeObserver = null;
        layerState._viewResizeCanvas = null;
      }
      if (
        !layerState._viewResizeObserver &&
        typeof ResizeObserver === 'function' &&
        canvas
      ) {
        let frame = 0;
        layerState._viewResizeObserver = new ResizeObserver(() => {
          if (frame || !layerState._enabled) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            if (layerState._enabled) settleView();
          });
        });
        layerState._viewResizeObserver.observe(canvas);
        layerState._viewResizeCanvas = canvas;
      }
      parts.rendering.refreshHorizonCulling();

      const input = inputFor(layerState._viewer);
      layerState._clickSubscription?.();
      const unsubscribeClick = parts.selection.bindCctvWorldClickGesture(
        input,
        (event) => {
          if (!layerState._enabled) return;
          const picked = event.topHit;
          // The card or label painted on top takes the click, read once per
          // click so every layer agrees: a live card of ours acts whatever
          // is drawn under it; another layer's is that layer's click.
          const top = clickCard?.(event) ?? null;
          if (top && top.sourceId !== CCTV_OVERLAY_SOURCE_ID) return;
          if (top) {
            if (presentation?.markerMode === 'glow') {
              const cluster = layerState._glowClusters?.get(top.entryId);
              if (cluster && cluster.count > 1 && cluster.cell) {
                parts.navigation.zoomToCell(cluster.cell);
                return;
              }
            }
            // A card of ours that is going away is still not the scene.
            if (layerState._recordById.has(top.entryId))
              activateCctvCameraFromWorldClick(
                top.entryId,
                parts.selection.setActiveCamera,
              );
            return;
          }
          const cameraId = parts.selection.extractPickedCameraId(event.hit);
          if (cameraId) {
            if (presentation?.markerMode === 'glow') {
              const cluster = layerState._glowClusters?.get(cameraId);
              if (cluster && cluster.count > 1 && cluster.cell) {
                parts.navigation.zoomToCell(cluster.cell);
                return;
              }
            }
            activateCctvCameraFromWorldClick(
              cameraId,
              parts.selection.setActiveCamera,
            );
            return;
          }
          // Any identified scene object owns this click even if its layer
          // does not register a shared pick predicate. This keeps selectable
          // siblings ahead of the CCTV selection while ID-less globe, terrain
          // and tile surfaces remain eligible for empty-space deselection.
          if (resolvePickId(picked) !== null) return;
          if (
            parts.selection.cctvEmptyClickDeselects(picked, {
              activeCameraId: layerState._activeCameraId,
              calibrationMode: layerState._calibrationMode,
            })
          ) {
            parts.selection.deactivateActiveCamera();
          }
        },
      );
      // Item B: hover summons a card on a cardless camera icon.
      const unsubscribeHover = input.onPointer('move', (movement) =>
        parts.hover.handleHoverMove(movement?.endPosition),
      );
      layerState._clickSubscription = () => {
        unsubscribeClick();
        unsubscribeHover();
      };

      await parts.health.syncHealthState(true);
      // Health ranks crowded cells: thin again now that it has arrived (a
      // no-op unless enable() ran while health was loading).
      if (parts.rendering.refreshHorizonCulling()) {
        parts.geometryQueue.enqueueViewGeometry();
        parts.cards.refreshAmbientCards();
      }
      parts.rendering.refreshCoverageStyles();
      parts.presentation.notifyListeners();
      console.log('[Data:CCTV] Initialized with', layerState._count, 'cameras');
    },

    /**
     * Enables the layer: shows entities, starts the projection loop, and kicks
     * the staggered geometry-load queue. Heavy work (per-camera ground
     * sampling) is deferred/batched so the frame budget never collapses at
     * enable time.
     */
    enable() {
      layerState._enabled = true;
      layerState._lastUpdate = Date.now();
      // Pick-ownership: camera icons use the camera id directly;
      // coverage polyline entities use `cctv-<cameraId>-<role>` entity ids.
      registerPickOwner('cctv', (pickedId) =>
        ownsCctvPick(pickedId, layerState._recordById, GIZMO_ID_PREFIX),
      );
      registerClickClaim?.('cctv', parts.selection.countClickCard);
      if (
        layerState._autoManaged &&
        layerState._openingCameraProvisional &&
        layerState._activeCameraId
      ) {
        // A prior manual session left behind an unchosen provisional camera.
        // Drop it before resolving activeRecord so Auto Layers starts clean.
        const provisionalRecord = layerState._recordById.get(
          layerState._activeCameraId,
        );
        layerState._activeCameraId = null;
        layerState._openingCameraProvisional = false;
        layerState._openingWithheld = true;
        layerState._autoHopSuspended = true;
        if (provisionalRecord) {
          provisionalRecord.activationDone = false;
          parts.geometry?.clearProbeClampOnDeactivation?.(
            provisionalRecord,
            (previous) => {
              parts.geometry.applyFrustumGeometry(
                previous,
                parts.ground.groundAltFor(previous),
              );
            },
          );
        }
      } else if (!layerState._activeCameraId && layerState._records.length) {
        if (layerState._autoManaged) {
          // Smart Layers switched the layer on: nobody asked for a camera.
          layerState._openingWithheld = true;
          layerState._autoHopSuspended = true;
        } else {
          seedOpeningCamera();
        }
      }
      const activeRecord = parts.selection.getActiveRecord();
      const allowProjectionNow =
        Boolean(activeRecord) &&
        (parts.model?.isExplicitActiveCamera?.(activeRecord.camera.id) ||
          parts.model?.isPrefetchAltitudeAllowed?.() !== false);
      if (allowProjectionNow) {
        parts.projection.ensureProjectionRuntime(activeRecord);
        parts.frames.refreshProjectionImage(activeRecord, true);
      }
      // Switched on: Atlas stems grow out of the ground from nothing.
      parts.rendering.resetAtlasStems?.();
      parts.rendering.refreshHorizonCulling();
      // Re-enabled mid-flight: moveStart has already fired.
      if (layerState._cameraMoving) startViewMotionTimer();
      parts.geometryQueue.startGeometryLoadQueue();
      parts.rendering.refreshCoverageStyles();
      parts.projection.startProjectionLoop();
      // The projection loop self-stops when idle; a focus target appearing
      // (user starts tracking a contact) is the one edge it can't see while
      // stopped, so re-arm on it. Removed on disable.
      layerState._removeFocusAppearListener?.();
      layerState._removeFocusAppearListener = onFocusTargetAppear(() =>
        parts.projection.startProjectionLoop(),
      );
      // Ambient card tier: shared host source + initial selection pass (which
      // arms the frame pacer only when street-zoom ambient cards or an active
      // card actually exist; moveEnd drives every later reselection).
      layerState._cctvOverlayHost.setVisible(CCTV_OVERLAY_SOURCE_ID, true);
      parts.cards.refreshAmbientCards();
      parts.presentation.notifyListeners();
    },

    /** Disables the layer: hides entities, stops the projection loop and load queue. */
    disable() {
      layerState._enabled = false;
      unregisterPickOwner('cctv');
      unregisterClickClaim?.('cctv');
      // ADJUST mode does not survive a layer toggle — predictable re-entry.
      layerState._calibrationMode = false;
      releaseContinuousRender('cctv-adjust');
      layerState._gizmo?.setEnabled(false);
      layerState._removeFocusAppearListener?.();
      layerState._removeFocusAppearListener = null;
      parts.projection.stopProjectionLoop();
      parts.geometryQueue.stopGeometryLoadQueue();
      stopViewMotionTimer();
      // Ambient cards tear down COMPLETELY on disable:
      // source entries, pacer timer, in-flight handlers, and caches.
      parts.cards.teardownAmbientCards();
      parts.rendering.resetAtlasSelection?.();
      parts.rendering.hideCctvVisuals();
      parts.rendering.hideViewIcons();
      // Nothing is in view while the layer is off.
      layerState._viewRecords = [];
      parts.presentation.notifyListeners();
    },

    /**
     * Frees what `init` made while the layer is off: the catalog and its
     * records, icons, coverage and draw sets, click and view listeners. Its
     * subscribers and panel stay; the layer manager runs `init` again before
     * the next enable (`releaseMemoryNeedsInit`).
     * @returns {boolean} False while the layer is on.
     */
    releaseMemory() {
      if (layerState._enabled) return false;
      layerState._sourceAbort?.abort();
      layerState._sourceAbort = null;
      layerState._clickSubscription?.();
      layerState._clickSubscription = null;
      detachViewListeners();
      layerState._viewResizeObserver?.disconnect();
      layerState._viewResizeObserver = null;
      layerState._viewResizeCanvas = null;
      if (layerState._gizmo) {
        layerState._gizmo.destroy();
        layerState._gizmo = null;
      }
      parts.projection.stopProjectionLoop();
      parts.cards.teardownAmbientCards();
      parts.geometry.destroyCoverageEntities();
      parts.rendering.resetAtlasSelection?.();
      parts.rendering.destroyCameraIcons();
      parts.drawSets.dispose();
      // Where the cameras are, as [lat, lon] pairs: whether a place has
      // cameras is still answered (`hasCamerasNear`), so Smart Layers does
      // not load the catalog again to ask.
      const records = layerState._records;
      const positions = new Float64Array(records.length * 2);
      let count = 0;
      for (const record of records) {
        const cam = record?.camera;
        if (!cam || !Number.isFinite(cam.lat) || !Number.isFinite(cam.lon))
          continue;
        positions[count * 2] = cam.lat;
        positions[count * 2 + 1] = cam.lon;
        count++;
      }
      const catalogKnown = layerState._catalogLoaded;
      // A docked camera plays with the layer off: its record stays.
      const held = [];
      for (const id of heldCameraIds()) {
        const record = layerState._recordById.get(id);
        if (record) held.push(record);
      }
      clearRuntimeState();
      // Released again before a new catalog: the positions known stay.
      if (catalogKnown)
        layerState._releasedPositions = positions.subarray(0, count * 2);
      for (const record of held)
        layerState._recordById.set(record.camera.id, record);
      layerState._activeCameraId = null;
      layerState._autoHopSuspended = false;
      layerState._openingCameraProvisional = false;
      parts.presentation.notifyListeners();
      return true;
    },

    releaseMemoryNeedsInit: true,

    /**
     * Tears down the layer: destroys click handler, projection loop, coverage
     * entities, icons, and clears all runtime state and subscribers. It
     * releases what init attached, whichever viewer it is handed.
     */
    destroy() {
      layerState._panel = null;
      layerState._sourceAbort?.abort();
      if (typeof document !== 'undefined')
        document.removeEventListener(
          'visibilitychange',
          parts.cards.handleVisibilityChange,
        );
      unregisterPickOwner('cctv');
      unregisterClickClaim?.('cctv');
      if (layerState._mapStackListener && typeof window !== 'undefined') {
        window.removeEventListener(
          'gev:map-stack-changed',
          layerState._mapStackListener,
        );
        layerState._mapStackListener = null;
      }
      detachViewListeners();
      layerState._viewResizeObserver?.disconnect();
      layerState._viewResizeObserver = null;
      layerState._viewResizeCanvas = null;
      if (layerState._gizmo) {
        layerState._gizmo.destroy();
        layerState._gizmo = null;
      }
      layerState._calibrationMode = false;
      releaseContinuousRender('cctv-adjust');
      layerState._clickSubscription?.();
      layerState._clickSubscription = null;
      parts.projection.stopProjectionLoop();
      parts.geometryQueue.stopGeometryLoadQueue();
      parts.cards.teardownAmbientCards();
      parts.geometry.destroyCoverageEntities();
      parts.rendering.resetAtlasSelection?.();
      parts.rendering.destroyCameraIcons();
      parts.drawSets.dispose();
      clearRuntimeState();
      layerState._releasedPositions = null;
      layerState._viewer = null;
      layerState._enabled = false;
      layerState._activeCameraId = null;
      layerState._autoHopSuspended = false;
      layerState._openingCameraProvisional = false;
      layerState._openingWithheld = false;
      // Clear existing subscribers rather than replacing the Set —
      // replacing would silently orphan any unsubscribe() closures
      layerState._listeners.clear();
    },
  };

  /** The layer's own opening camera: the one nearest the view, nobody's choice. */
  function seedOpeningCamera() {
    layerState._activeCameraId = parts.navigation.openingCameraId();
    layerState._autoHopSuspended = false;
    layerState._openingCameraProvisional = true;
    layerState._openingWithheld = false;
  }

  /**
   * Smart Layers says whether it, not the person, has the layer on. While it
   * does, the layer opens no camera of its own, so cameras that arrived with
   * the view show no monitor plane, frustum, active icon or header for a
   * camera nobody chose. A camera the person picks is opened as ever. When
   * the person explicitly keeps/pins the layer on (`{ promote: true }`), the
   * withheld opening camera is restored; ending Smart Layers ownership on a
   * layer toggle-off, Smart Layers off, Clear All, or retirement leaves no
   * camera selected and starts no projection or video.
   * @param {boolean} flag
   * @param {{ promote?: boolean }} [options]
   */
  function setAutoManaged(flag, { promote = false } = {}) {
    const next = flag === true;
    const promoteWithheld =
      !next &&
      promote &&
      layerState._openingWithheld === true &&
      !layerState._activeCameraId;
    if (next === layerState._autoManaged && !promoteWithheld) return;
    layerState._autoManaged = next;
    if (!layerState._enabled) return;
    if (next) {
      if (layerState._openingCameraProvisional && layerState._activeCameraId) {
        parts.selection.deactivateActiveCamera();
        layerState._openingWithheld = true;
      } else if (layerState._cardIds?.size) {
        parts.cards.refreshAmbientCards();
      }
      parts.rendering.refreshHorizonCulling?.();
      return;
    }
    if (!promote || !layerState._records.length) {
      parts.rendering.refreshHorizonCulling?.();
      return;
    }
    if (!layerState._openingWithheld || layerState._activeCameraId) {
      parts.rendering.refreshHorizonCulling?.();
      parts.cards.refreshAmbientCards();
      return;
    }
    seedOpeningCamera();
    const activeRecord = parts.selection.getActiveRecord();
    const allowProjectionNow =
      layerState._showProjection &&
      Boolean(activeRecord) &&
      (parts.model?.isExplicitActiveCamera?.(activeRecord.camera.id) ||
        parts.model?.isPrefetchAltitudeAllowed?.() !== false);
    if (allowProjectionNow) {
      parts.projection.ensureProjectionRuntime(activeRecord);
      parts.frames.refreshProjectionImage(activeRecord, true);
    }
    parts.rendering.refreshHorizonCulling?.();
    parts.rendering.refreshCoverageStyles();
    parts.cards.refreshAmbientCards();
    parts.projection.startProjectionLoop();
    parts.presentation.notifyListeners();
  }

  /**
   * Whether the loaded camera catalog has any camera within `radiusKm` of
   * `(lat, lon)`. Returns `null` while the catalog has not loaded yet.
   *
   * @param {number} lat
   * @param {number} lon
   * @param {number} [radiusKm=25]
   * @returns {boolean|null}
   */
  function hasCamerasNear(lat, lon, radiusKm = 25) {
    const released = layerState._catalogLoaded
      ? null
      : layerState._releasedPositions;
    if (!layerState._catalogLoaded && !released) return null;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !Number.isFinite(radiusKm) ||
      radiusKm < 0
    )
      return false;
    const latMargin = radiusKm / 111 + 0.1;
    const point = { lat, lon };
    if (released) {
      for (let i = 0; i < released.length; i += 2) {
        const camLat = released[i];
        if (Math.abs(camLat - lat) > latMargin) continue;
        if (
          greatCircleKm(point, { lat: camLat, lon: released[i + 1] }) <=
          radiusKm
        )
          return true;
      }
      return false;
    }
    for (const record of layerState._records) {
      const cam = record?.camera;
      if (!cam || !Number.isFinite(cam.lat) || !Number.isFinite(cam.lon))
        continue;
      if (Math.abs(cam.lat - lat) > latMargin) continue;
      if (greatCircleKm(point, { lat: cam.lat, lon: cam.lon }) <= radiusKm)
        return true;
    }
    return false;
  }

  return {
    attachViewListeners,
    detachViewListeners,
    hasCamerasNear,
    setAutoManaged,
    methods,
  };
}
