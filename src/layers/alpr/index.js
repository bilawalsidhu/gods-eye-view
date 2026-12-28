import { isFollowing } from '../../data/followed.js';
import { createUnavailableRetry } from '../../data/unavailableRetry.js';
import { isUnavailableCapability } from '../../sources/capability.js';
import {
  cameraOf,
  drawCapabilitiesOf,
  drawOf,
  findCredits,
  findFrame,
} from '../../render/rendererOf.js';
import {
  LAYER_ID,
  CONTEXT_PICK_WAIT_MS,
  REQUEST_DEBOUNCE_MS,
  QUERY_REUSE_MS,
  ALPR_COLOR,
  ALPR_CITY_PREFIX,
  ALPR_CITY_FLY_HEIGHT_M,
} from './policy.js';
import {
  citiesFromCellsInSlices,
  createCityMarkers,
} from '../streetLevel/cityMarkers.js';
import {
  snapAlprBox,
  boxContains,
  validateAlprSnapshot,
  alprCredit,
} from './model.js';
import { createAlprPresentation } from './presentation.js';
import { MARKER_IMAGE, alprDisplayId } from './visuals.js';
import {
  ALPR_ATLAS_CITY_DOT_PX,
  alprIconPosition,
  alprMarkers,
  createAlprMarkerSet,
} from './markerState.js';
import { stableSampleHash } from '../../data/detectionCohort.js';
import {
  atlasPosePitch,
  createAtlasStemAnimator,
  ATLAS_TIER_CHANGED_THRESHOLD,
} from '../../data/atlasMarkers.js';
import { t, tn, msg } from '../../i18n/index.js';

const COMPASS_8 = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);

let instances = 0;

/**
 * Own one layer's requests, records, display and viewer subscriptions.
 * A source fetches a bounded box with an AbortSignal and resolves
 * { records, stale, saturated }, optionally with `coverage` (the bounds its
 * records fully cover, reused for later views inside it) and `zoom` (their
 * tile precision; `source.detailZoom(box)` names the zoom a view needs). Records use stable string ids and latitude /
 * longitude in degrees; optional directionDeg is a compass bearing [0, 360).
 * Manufacturer, operator, cameraType and model are optional display fields;
 * model only selects a vendored datasheet line (modelSpecs.js), never shown
 * as text.
 * Source label and attribution { name, description, text, href } identify the
 * actual provider; href must be HTTPS. `text` and `href` are its credit, in
 * the "Data attribution" list while the layer is on. Provider payload parsing
 * stays in source.
 * Context services remove obsolete records with
 * removeEntityContextsForLayer(layerId, { retainIds: Set<string> }), preserving
 * retained selection without dispatching a new selection event.
 */
export function createAlprCamerasLayer({
  source,
  services,
  presentation = null,
} = {}) {
  if (typeof source?.fetch !== 'function')
    throw new TypeError('ALPR requires a camera source');
  const { governorRequestRender } = services.render;
  const groundUnder = (record) => {
    const floor = services.groundFloor?.cachedGroundFloor?.(
      record.latitude,
      record.longitude,
    );
    return Number.isFinite(floor) ? floor : null;
  };

  const { registerPickOwner, unregisterPickOwner } = services.picking;

  const state = {
    services,
    viewer: null,
    /** The camera markers, drawn as one icon set. */
    markers: createAlprMarkerSet({
      atlas: presentation?.atlas ?? null,
      // Cameras arriving where none was drawn grow their stems from the
      // ground, however long the view has been waiting for them.
      onPopulate: () => {
        atlasStems.reset();
        readStems();
      },
    }),
    /** The source's credit while the layer is on: its Off. */
    creditOff: null,
    enabled: false,
    /** Whether the city dots show: zoomed out, until cameras load. */
    citiesShown: false,
    records: [],
    recordById: new Map(),
    selectedId: null,
    // A Context pick waiting for its marker to draw.
    pendingSelect: null,
    coverageAt: null,
    runNavigation: null,
    lastUpdate: null,
    error: null,
    status: 'idle',
    stale: false,
    /** Whether the query hit QUERY_LIMIT — the view likely holds more cameras than shown. */
    saturated: false,
    /** Whether a tile of the last load was refused or failed. */
    partial: false,
    /** When the provider hold last reported ends (ms); 0 when none. */
    holdUntil: 0,
    loading: false,
    abort: null,
    pendingQueryBox: null,
    retryTimer: null,
    retryDelayMs: 0,
    retryAt: 0,
    retrying: false,
    moveEndRemove: null,
    /** Off of the camera `changed` listener that re-tiers atlas markers. */
    tierChangedRemove: null,
    /** Off of the frame hook that eases the atlas markers' stems. */
    stemFrameRemove: null,
    postRenderRemove: null,
    lastAnchorSampleAt: 0,
    clickSubscription: null,
    debounceTimer: null,
    /** Snapped box of the last successful query; a view still inside it reuses its records. */
    lastQueryBox: null,
    /** Extract zoom of the accepted records (null for sources without tiles). */
    lastQueryZoom: null,
    /** Increments whenever the displayed camera set changes (QA stability probe). */
    renderRevision: 0,
    /** Cameras in view beyond the render cap. */
    renderSaturated: false,
  };
  const {
    initOverlay,
    destroyOverlay,
    refreshOverlayCohort,
    viewportBox,
    clearRendered,
    renderRecords,
    focusNearest,
    selectRecord,
    clearSelection,
    updateSelectedAnchor,
    installInteraction,
    prepareFloors,
    followView,
  } = createAlprPresentation({ state, services, source });

  // Zoomed out past the cameras' range, a dot marks each city with cameras;
  // a click flies down to where they load.
  const cityMarkers = createCityMarkers({
    state,
    flyTo: (fly) => (state.runNavigation ? state.runNavigation(fly) : fly()),
    own: {
      prefix: ALPR_CITY_PREFIX,
      setPrefix: `${LAYER_ID}:`,
      // An atlas presentation marks each city with its flat rose glow dot.
      get icon() {
        return state.markers.atlasCityIcon ?? MARKER_IMAGE;
      },
      get iconSize() {
        return state.markers.atlasCityIcon ? ALPR_ATLAS_CITY_DOT_PX : 28;
      },
      flyHeight: ALPR_CITY_FLY_HEIGHT_M,
      countField: 'cameras',
      shown: () => state.enabled && state.citiesShown,
      load: async (pack, signal) => {
        const { cells, partial, retryAfterSec } = await source.coverage(signal);
        signal.throwIfAborted();
        state.coverageAt = Date.now();
        return {
          cities: await citiesFromCellsInSlices(cells, pack.cells, signal),
          partial,
          retryAfterSec,
        };
      },
    },
  });
  /** A click on a city dot flies there; whether it was one. */
  state.onCityClick = (event) => {
    // Only while the dots show: a camera click goes on untouched.
    if (typeof source.coverage !== 'function' || !cityMarkers.shownCount())
      return false;
    const hit = event.drawHit ?? event.windowHit?.(9, 9)?.drawHit;
    if (!cityMarkers.ownsHit(hit) || cityMarkers.cityOf(hit.id) === null)
      return false;
    cityMarkers.handlePick(hit.id);
    return true;
  };

  function setAlprStatus(status, error = null) {
    if (state.status === status && state.error === error) return;
    state.status = status;
    state.error = error;
    // The dots stay until the cameras of the view have loaded, so the count
    // never drops to 0 while a request is in flight.
    if (status === 'zoom-in') state.citiesShown = true;
    else if (status !== 'loading') state.citiesShown = false;
    if (typeof source.coverage === 'function') cityMarkers.update();
    governorRequestRender('alpr-status');
  }

  const retry = createUnavailableRetry(state, () => loadCameras());

  /** Whether accepted records already answer `box` without a request. */
  function canReuse(box) {
    const detailZoom = source.detailZoom?.(box) ?? null;
    return Boolean(
      state.lastQueryBox &&
      boxContains(state.lastQueryBox, box) &&
      (state.lastQueryZoom == null ||
        detailZoom == null ||
        state.lastQueryZoom >= detailZoom - 1) &&
      state.lastUpdate &&
      Date.now() - state.lastUpdate < QUERY_REUSE_MS &&
      !state.stale &&
      state.status !== 'unavailable',
    );
  }

  /** Whether an upstream backoff or provider hold is currently active. */
  function cooldownActive() {
    const now = Date.now();
    return Boolean(
      (state.retryAt > now && state.retryTimer) || state.holdUntil > now,
    );
  }

  /** The stem every glow head draws, eased toward the view's. */
  const atlasStems = createAtlasStemAnimator();
  /**
   * Ease the atlas markers' stems and tier one step toward the view's, each
   * frame and as the camera moves, by the same eye-height curve as the other
   * Atlas layers: no stem above the metro tier, a glow head on a stem that
   * grows as the view descends (flat straight down) and sinks back into the
   * ground on the approach to the street tier, where the flat camera badge
   * takes over. A stem that reaches its next baked length redraws every
   * marker once, from cached sprites; anything else writes nothing.
   * @returns {boolean} Whether the markers were redrawn.
   */
  function restem() {
    if (!readStems()) return false;
    state.markers.flush();
    return true;
  }

  /**
   * Ease the stems one step and hand the markers the stem and tier to draw
   * at their next flush.
   * @returns {boolean} Whether what the markers draw changed.
   */
  function readStems() {
    if (!state.enabled || !state.viewer) return false;
    const nowMs = performance.now();
    const pose = cameraOf(state.viewer).pose();
    atlasStems.step(pose?.height, atlasPosePitch(pose), nowMs);
    const viewChanged = state.markers.setAtlasView(
      atlasStems.units,
      atlasStems.street,
      atlasStems.badgeScale,
      atlasStems.badgeAlpha,
    );
    const selectChanged = state.markers.stepAtlasSelection(
      nowMs,
      atlasStems.factor,
      atlasStems.units,
    );
    return viewChanged || selectChanged;
  }

  /**
   * Each frame: ease the stems and any selection collapse, repaint the
   * close-in overlay when they changed, and ask for the next frame only while
   * still moving.
   */
  function stemFrame() {
    if (!state.enabled || !state.markers.atlas) return;
    if (restem()) followView();
    if (state.markers.atlasSelectionAnimating)
      governorRequestRender('atlas-select');
    else if (atlasStems.animating) governorRequestRender('alpr-stems');
  }

  function scheduleLoad() {
    if (!state.enabled) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    // A view the accepted tiles already cover is a local filter: show it now.
    // Zooming out past detail range also exits any city-level cooldown at once.
    const box = viewportBox(state.viewer);
    if (!box || canReuse(box)) {
      loadCameras();
      return;
    }
    // Recompute the close-in overlay cohort from retained records right away
    // on moveEnd, before any fetch debounce or floor wait.
    refreshOverlayCohort();
    // Strictly honor any active cooldown/backoff gate on camera settle: do not
    // cancel or bump the countdown or fire a new upstream fetch while cooling
    // down. When the scheduled retry fires, it reads the current viewport.
    if (cooldownActive()) {
      const now = Date.now();
      if (!state.retryTimer && state.holdUntil > now) {
        retry.schedule(state.holdUntil - now, { grow: false });
      }
      return;
    }
    retry.clear({ resetBackoff: false });
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      if (!cooldownActive()) loadCameras();
    }, REQUEST_DEBOUNCE_MS);
  }

  async function loadCameras() {
    if (!state.enabled || !state.viewer) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    retry.clear({ resetBackoff: false });
    const box = viewportBox(state.viewer);
    if (!box) {
      state.abort?.abort();
      state.abort = null;
      state.pendingQueryBox = null;
      state.loading = false;
      state.retrying = false;
      retry.clear();
      renderRecords();
      setAlprStatus('zoom-in');
      return;
    }
    // A settled view still inside the last snapped query box, with fresh
    // records, needs no new request: tiny pans and orbits
    // otherwise became distinct upstream fetches against the shared proxy. Any
    // request still in flight was for a viewport the user has since left, so it
    // is aborted rather than allowed to replace the records that already cover
    // this view. Failed queries never replace the last successful box.
    // Reuse also needs the accepted records to be precise enough for this view:
    // one zoom coarser than the view would pick is a few metres, never more.
    if (canReuse(box)) {
      if (state.abort) {
        state.abort.abort();
        state.abort = null;
        state.pendingQueryBox = null;
        state.loading = false;
      }
      renderRecords();
      state.retrying = false;
      setAlprStatus(state.markers.size ? 'ready' : 'empty');
      return;
    }
    // A move inside an in-flight query must not abort and restart that query.
    if (state.abort && boxContains(state.pendingQueryBox, box)) {
      // The accepted records may cover only part of the new view. Re-filtering
      // them during floor preparation creates an intermediate marker set.
      return;
    }
    const queryBox = snapAlprBox(box);
    state.abort?.abort();
    const requestAbort = new AbortController();
    state.abort = requestAbort;
    state.pendingQueryBox = queryBox;
    state.loading = true;
    state.retrying = state.status === 'unavailable' || state.retryDelayMs > 0;
    setAlprStatus('loading');
    // Keep the current markers until the new view's records land, so a still
    // camera sees one update instead of old records re-filtered, then new ones.
    try {
      const snapshot = await source.fetch(queryBox, requestAbort.signal);
      if (
        requestAbort.signal.aborted ||
        state.abort !== requestAbort ||
        !state.enabled
      )
        return;
      if (snapshot.zoomIn) {
        state.records = [];
        state.recordById.clear();
        state.noCoverage = false;
        state.lastQueryBox = null;
        state.lastQueryZoom = null;
        state.partial = false;
        // No cameras were read: no read time either.
        state.lastUpdate = null;
        retry.clear();
        renderRecords();
        setAlprStatus('zoom-in');
        return;
      }
      const { records, stale, saturated } = validateAlprSnapshot(snapshot);
      // Resolve marker floors (bounded wait, warm cells answer at once) so new
      // markers are placed on the floor instead of clamped then moved.
      await prepareFloors(records);
      if (
        requestAbort.signal.aborted ||
        state.abort !== requestAbort ||
        !state.enabled
      )
        return;
      state.noCoverage = snapshot.noCoverage === true;
      state.records = records;
      state.recordById = new Map(records.map((r) => [r.id, r]));
      state.lastUpdate = Date.now();
      state.stale = stale;
      // Saturated when the QUERY truncated; the render cap is judged against
      // the cameras in view (renderSaturated). Either way the row says so.
      state.saturated = saturated;
      state.partial = snapshot.partial === true;
      // A provider hold leaves gaps. A retry must fetch the missing tiles.
      const waitMs = (Number(snapshot.retryAfterSec) || 0) * 1000;
      state.lastQueryBox = waitMs
        ? null
        : snapshot.coverage && boxContains(snapshot.coverage, queryBox)
          ? snapshot.coverage
          : queryBox;
      state.lastQueryZoom = Number.isInteger(snapshot.zoom)
        ? snapshot.zoom
        : null;
      retry.clear();
      if (waitMs) retryAfterRefusal(snapshot.retryAfterSec);
      else state.holdUntil = 0;
      // Stale and saturated are independent facts; a cached response that also
      // hit the cap must still warn about coverage, not just about freshness.
      renderRecords();
      setAlprStatus(state.markers.size ? (stale ? 'stale' : 'ready') : 'empty');
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        requestAbort.signal.aborted ||
        state.abort !== requestAbort ||
        !state.enabled
      )
        return;
      state.stale = Boolean(state.lastUpdate);
      setAlprStatus(
        'unavailable',
        error?.message || msg('Camera source temporarily unavailable'),
      );
      if (!isUnavailableCapability(error))
        retryAfterRefusal(error?.retryAfterSec);
    } finally {
      if (state.abort === requestAbort) {
        state.abort = null;
        state.pendingQueryBox = null;
        state.loading = false;
        state.retrying = false;
        governorRequestRender('alpr-status');
      }
    }
  }

  /** Retry after a refusal: inside a hold already known, at its end without growing the backoff; otherwise a new hold (or failure) grows it. */
  function retryAfterRefusal(retryAfterSec) {
    const waitMs = (Number(retryAfterSec) || 0) * 1000;
    const now = Date.now();
    if (waitMs > 0 && now < state.holdUntil) {
      retry.schedule(waitMs, { grow: false });
      return;
    }
    state.holdUntil = waitMs > 0 ? now + waitMs : 0;
    retry.schedule(waitMs);
  }

  const detectResult = [];
  const detectPool = [];

  const alprCamerasLayer = {
    id: LAYER_ID,
    name: 'ALPR Cameras',
    icon: 'speed_camera',
    /** The row's swatch: the colour the cameras are drawn in. */
    getMapSwatch: () => [
      {
        color:
          state.markers.atlasAccents?.accent ??
          (!state.markers.icons && presentation?.atlas?.accent
            ? presentation.atlas.accent
            : ALPR_COLOR),
      },
    ],
    // English in layer state; the layer row translates it.
    source: source.label || msg('Mapped camera locations'),
    updateInterval: 0,
    attachShellServices(shellServices) {
      state.runNavigation =
        typeof shellServices?.runNavigation === 'function'
          ? shellServices.runNavigation
          : null;
    },
    init(viewer, { panel } = {}) {
      if (state.viewer) throw new Error('ALPR layer is already initialized');
      state.notify = () => panel?.invalidate?.();
      state.viewer = viewer;
      state.markers.attach(
        drawOf(viewer).icons({
          id: `${LAYER_ID}:${++instances}:markers`,
          show: state.enabled,
          // Cold-floor placeholders clamp to terrain only so GPU icons never
          // trigger city-wide Cesium depth passes; the overlay owns close-in sampling.
          clampTo: 'terrain',
        }),
        { gpuLod: drawCapabilitiesOf(viewer).has('iconTrueSize') },
      );
      const onMoveEnd = state.markers.atlas
        ? () => {
            restem();
            scheduleLoad();
          }
        : scheduleLoad;
      state.moveEndRemove = cameraOf(viewer).on('moveEnd', onMoveEnd);
      // The tier follows the view while it moves, not only once it settles.
      if (state.markers.atlas)
        state.tierChangedRemove = cameraOf(viewer).on(
          'changed',
          () => {
            restem();
            // The close-in overlay follows too: a camera's badge and wedge
            // draw on arrival and through an orbit, not once it stops.
            if (state.enabled) followView();
          },
          { threshold: ATLAS_TIER_CHANGED_THRESHOLD },
        );
      state.postRenderRemove =
        findFrame(viewer)?.on('postRender', () => updateSelectedAnchor()) ??
        null;
      if (state.markers.atlas)
        state.stemFrameRemove =
          findFrame(viewer)?.on('preRender', stemFrame) ?? null;
      initOverlay();
      installInteraction(viewer);
    },
    enable() {
      if (state.enabled) return;
      state.enabled = true;
      const credit = alprCredit(source.attribution);
      if (credit)
        state.creditOff = findCredits(state.viewer)?.addStatic(credit) ?? null;
      registerPickOwner(
        LAYER_ID,
        (id) => state.recordById.has(id) || cityMarkers.cityOf(id) !== null,
      );
      state.markers.icons.show = true;
      if (state.markers.atlas) {
        // Switched on: stems grow out of the ground from nothing.
        atlasStems.reset();
        restem();
      }
      if (typeof source.coverage === 'function')
        cityMarkers.attach(state.viewer);
      // DataLayerManager calls update() right after enable(); it owns the first fetch.
    },
    disable() {
      state.enabled = false;
      state.pendingSelect = null;
      cityMarkers.detach();
      state.creditOff?.();
      state.creditOff = null;
      unregisterPickOwner(LAYER_ID);
      retry.clear();
      state.holdUntil = 0;
      // A partial read is not reused as a whole one: the next enable asks again.
      if (state.partial) {
        state.lastQueryBox = null;
        state.lastQueryZoom = null;
      }
      state.partial = false;
      clearTimeout(state.debounceTimer);
      state.abort?.abort();
      state.abort = null;
      state.pendingQueryBox = null;
      state.loading = false;
      state.retrying = false;
      if (state.markers.icons) state.markers.icons.show = false;
      state.markers.resetAtlasSelection();
      clearSelection();
      clearRendered();
      setAlprStatus('idle');
    },
    update() {
      return loadCameras();
    },
    destroy(viewer = state.viewer) {
      state.creditOff?.();
      state.creditOff = null;
      source.destroy?.();
      this.disable();
      cityMarkers.destroy();
      destroyOverlay();
      state.moveEndRemove?.();
      state.moveEndRemove = null;
      state.tierChangedRemove?.();
      state.tierChangedRemove = null;
      state.stemFrameRemove?.();
      state.stemFrameRemove = null;
      state.postRenderRemove?.();
      state.postRenderRemove = null;
      state.clickSubscription?.();
      state.clickSubscription = null;
      clearRendered();
      state.markers.dispose();
      state.records = [];
      state.recordById = new Map();
      state.lastQueryBox = null;
      state.lastQueryZoom = null;
      state.lastUpdate = null;
      state.error = null;
      state.status = 'idle';
      state.stale = false;
      state.saturated = false;
      state.partial = false;
      state.viewer = null;
    },
    getRowControls() {
      const count = state.markers.size;
      return {
        chips: [
          {
            id: 'find-camera',
            label: t('Show nearest'),
            title: isFollowing(state.viewer)
              ? t(
                  'Stop following the current object before navigating to a camera',
                )
              : t('Move to the nearest loaded camera and show its details'),
            disabled: !state.enabled || !count || isFollowing(state.viewer),
            onClick: focusNearest,
          },
        ],
        legend: [
          {
            label: t('Camera badges'),
            color: state.markers.atlasAccents?.accent ?? ALPR_COLOR,
            count,
            blurb: state.markers.atlasAccents
              ? t(
                  'Cameras glow on fine stems and become badges close in; a selected camera gains focus brackets. Wedges illustrate mapped direction, not measured coverage. Nearby cameras may be outside the screen.',
                )
              : t(
                  'Cyan cameras turn coral when selected. Wedges illustrate mapped direction, not measured coverage. Nearby cameras may be outside the screen.',
                ),
          },
        ],
      };
    },
    /** List cities in wide views and loaded cameras in detail views. */
    getViewRecords(maxCount = Infinity) {
      return (
        alprCamerasLayer.getCities()?.slice(0, maxCount) ??
        alprCamerasLayer.getAnalystRecords(maxCount)
      );
    },
    /** Snapshot loaded cameras as JSON-safe records for analyst queries. */
    getAnalystRecords(maxCount = Infinity) {
      // City mode lists no individual cameras, including while the next
      // detail request is pending. Keep the cache for zooming back in.
      if (!state.enabled || state.citiesShown) return [];
      const result = [];
      for (const record of state.records || []) {
        if (result.length >= maxCount) break;
        if (
          !Number.isFinite(record.latitude) ||
          !Number.isFinite(record.longitude)
        )
          continue;
        // Most cameras share an operator, so the map label uses this reference.
        const displayId = alprDisplayId(record);
        result.push({
          id: record.id,
          name: displayId,
          // The ground under it, so a flight frames it above the surface
          // rather than at sea level (inside a hill or the 3D city).
          altitudeM: groundUnder(record),
          lat: record.latitude,
          lon: record.longitude,
          ref: record.ref ?? null,
          operator: record.operator ?? null,
          manufacturer: record.manufacturer ?? null,
          cameraType: record.cameraType ?? null,
          directionDeg: Number.isFinite(record.directionDeg)
            ? record.directionDeg
            : null,
        });
      }
      return result;
    },
    /**
     * Select a loaded camera as a click on its marker does (highlight, label,
     * card); a Context pick calls it. Whether it is selected.
     */
    selectById(id) {
      if (!state.enabled || id == null) return false;
      const key = String(id);
      state.pendingSelect = null;
      if (state.selectedId === key || selectRecord(key)) return true;
      if (state.selectedId) clearSelection();
      state.pendingSelect = {
        id: key,
        since: services.context.getSelectedEntityContext()?.id ?? null,
        until: Date.now() + CONTEXT_PICK_WAIT_MS,
      };
      return false;
    },
    /** Drop a Context pick still waiting for its marker when its card leaves. */
    cancelPendingSelect(id) {
      if (id != null && state.pendingSelect?.id === String(id))
        state.pendingSelect = null;
    },
    /** Whether this camera is selected on the map. */
    isSelected(id) {
      return (
        id != null &&
        state.selectedId !== null &&
        state.selectedId === String(id)
      );
    },
    /** Let go of the selected camera when its card closes. */
    clearSelection() {
      state.pendingSelect = null;
      if (state.selectedId) clearSelection();
    },
    ...cityMarkers.layerMethods(() => state.enabled),
    /** While the city dots show, Context lists those cities. */
    getInspectorContextPoints() {
      const cities = alprCamerasLayer.getCities();
      return cities ? { points: cities, recordForPoint: (p) => p } : undefined;
    },
    getContextRecord(id) {
      return state.enabled ? cityMarkers.contextRecord(id) : undefined;
    },
    /**
     * Detection-overlay seam: exposes ONLY currently rendered ALPR camera
     * carriers (`state.markers`) as pooled fixture records (`type: 'ALPR'`,
     * `tier: 'fixture'`), respecting zoom gating and the 1,500-marker render cap.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = {}) {
      detectResult.length = 0;
      if (!state.enabled || state.markers.size === 0) return detectResult;
      // `ambientDetection: false`: no camera is detectable, so no direction
      // pills or counts crowd the map; the selected camera's badge brackets
      // and its card (anchored clear of the badge head) mark it instead.
      if (presentation?.ambientDetection === false) return detectResult;
      const total = state.markers.size;
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : total;
      const threshold =
        maxCount >= total
          ? 0x100000000
          : Math.floor((0x100000000 * maxCount) / total);
      for (const carrier of state.markers.values()) {
        if (!carrier || carrier.show === false) continue;
        const marker = alprMarkers.read(carrier);
        if (!marker || marker.shown === false) continue;
        const record = marker.record;
        if (!record) continue;
        const pos = alprIconPosition(carrier);
        if (!pos) continue;
        const isSelected = record.id === state.selectedId;
        if (
          !isSelected &&
          threshold < 0x100000000 &&
          stableSampleHash('alpr-cameras', record.id) >= threshold
        ) {
          continue;
        }
        let metric = record._detMetric;
        if (metric === undefined) {
          if (Number.isFinite(record.directionDeg)) {
            const idx =
              Math.round((((record.directionDeg % 360) + 360) % 360) / 45) % 8;
            metric = COMPASS_8[idx];
          } else if (
            typeof record.operator === 'string' &&
            record.operator.trim()
          ) {
            metric = record.operator.trim();
          } else {
            metric = '';
          }
          record._detMetric = metric;
        }
        const slot = detectResult.length;
        let obj = detectPool[slot];
        if (!obj) {
          obj = {
            sourceId: '',
            position: null,
            id: 'ALPR',
            metric: '',
            type: 'ALPR',
            tier: 'fixture',
            skipLabel: false,
          };
          detectPool[slot] = obj;
        }
        obj.sourceId = record._detSourceId ??= String(record.id);
        obj.position = pos;
        obj.id = 'ALPR';
        obj.metric = metric;
        obj.type = 'ALPR';
        obj.tier = 'fixture';
        obj.skipLabel = isSelected;
        detectResult.push(obj);
        if (detectResult.length >= maxCount) break;
      }
      return detectResult;
    },
    getStats() {
      const cities = state.enabled ? cityMarkers.shownCount() : null;
      const base = {
        count: state.markers.size,
        countLabel:
          state.enabled && !state.noCoverage && state.status !== 'zoom-in'
            ? Number.isInteger(state.onScreen)
              ? tn(
                  state.markers.size,
                  '{count} nearby · {onScreen} on screen',
                  '{count} nearby · {onScreen} on screen',
                  { onScreen: state.onScreen },
                )
              : tn(state.markers.size, '{count} nearby', '{count} nearby')
            : '',
        noCoverage: Boolean(state.noCoverage),
        lastUpdate: state.lastUpdate,
        stale: state.stale,
        // A copy the proxy served past its life carries no time of its own,
        // and lastUpdate is when it arrived: its age is unknown (Cached).
        ...(state.stale && { dataAt: null }),
        saturated: state.saturated || state.renderSaturated,
        partial: state.partial,
        renderRevision: state.renderRevision,
        onScreen: state.onScreen ?? null,
        shown: state.markers.size,
        error: state.error,
        status: state.status,
        loading: state.loading,
        retryAt: state.retryAt,
        retrying: state.retrying,
        retryInSec: state.retryAt
          ? Math.max(0, Math.ceil((state.retryAt - Date.now()) / 1000))
          : 0,
        loadingLabel: state.loading
          ? state.retrying
            ? t('retrying mapped ALPR cameras')
            : t('loading mapped ALPR cameras')
          : state.noCoverage
            ? t('No ALPR data for this area — US and Canada only')
            : state.status === 'zoom-in'
              ? t('Zoom in to load mapped cameras')
              : [
                  state.stale ? t('Showing cached locations') : '',
                  state.saturated || state.renderSaturated
                    ? t('Coverage limited — zoom in')
                    : '',
                  state.status === 'empty'
                    ? t('No ALPR data for this area')
                    : '',
                  state.status === 'ready' && state.onScreen === 0
                    ? t('None on screen — nearby cameras are outside the view')
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
      };
      if (!cities) return base;
      return {
        ...base,
        count: cities,
        countNoun: t('Cities'),
        countLabel: '',
        noCoverage: false,
        lastUpdate: state.coverageAt,
        stale: false,
        saturated: false,
        partial: false,
        recordsRevision: `cities:${cities}:${cityMarkers.revision()}`,
        shown: 0,
        error: null,
        onScreen: null,
        loadingLabel: state.loading
          ? base.loadingLabel
          : tn(
              cities,
              '{count} city with mapped cameras — click it to fly in',
              '{count} cities with mapped cameras — click one to fly in',
            ),
      };
    },
  };
  return alprCamerasLayer;
}
export {
  snapAlprBox,
  boxContains,
  isAlprSurveillanceType,
  normalizeAlprNode,
  buildOverpassQuery,
} from './model.js';
export {
  QUERY_LIMIT,
  MAX_RENDERED,
  QUERY_SNAP_DEGREES,
  QUERY_REUSE_MS,
} from './policy.js';
export { createOverpassAlprSource, createAlprTileSource } from './source.js';
