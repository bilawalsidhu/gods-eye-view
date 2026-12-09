import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import { isFollowing } from '../../data/followed.js';
import { inputFor } from '../../input/dispatcher.js';
import { isUnderOtherCard } from '../../data/pickRegistry.js';
import { distance, fromDegrees, toLonLatH } from '../../geo/index.js';
import {
  LAYER_ID,
  MAX_VIEWPORT_DEGREES,
  MAX_RENDERED,
  ALPR_COLOR,
  ALPR_SELECTED_COLOR,
  SELECTED_MARKER_ICON_SIZE,
  MARKER_FLOOR_LIFT_M,
} from './policy.js';
import { boxContains, nearestToCentre } from './model.js';
import { msg } from '../../i18n/index.js';
import { createAlprFloorResolver } from './floors.js';
import {
  createAlprOverlay,
  heightUnder,
  isWithinDepthRange,
} from './overlay.js';
import { lookupAlprModelSpec } from './modelSpecs.js';
import { specSummary } from '../cctv/modelSpecs.js';
import {
  alprDisplayId,
  alprLabelDetails,
  markerScale,
  validAlprGroundHeight,
} from './visuals.js';
import { entityRecord, readEntityRecord } from '../../data/entityRecords.js';
import {
  alprAtlasCalloutClearancePx,
  alprIconPosition,
  alprMarkers,
} from './markerState.js';
import { horizonFrom } from '../../geo/horizon.js';
import { cameraOf, canvasOf, findQuery } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';

/** Change (CSS px) in an atlas callout's clearance that republishes it. */
const ATLAS_CLEARANCE_EPSILON_PX = 0.75;

/** A `#rrggbb` colour as `rgb(r,g,b)`, the form the readout card has always had. */
function cssRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
}

export function createAlprPresentation({ state, services, source }) {
  const { governorRequestRender } = services.render;
  const {
    clearSelectedEntityContextForLayer,
    getSelectedEntityContext,
    registerEntityContext,
    removeEntityContextsForLayer,
    selectEntityContext,
  } = services.context;

  const { cachedGroundFloor } = services.groundFloor;
  const markers = state.markers;
  const overlay = createAlprOverlay({
    state,
    services,
    onSurfaceChange: refreshMarkerPlacements,
  });
  let visibleRecords = [];
  let selectionStartedAt = 0;
  /** Markers still clamped while their floor cell resolves (id -> carrier). */
  const clampedMarkers = new Map();
  let floorResolve = null;
  const floors = createAlprFloorResolver(services.groundFloor);

  /**
   * Fast ground elevation under a camera without triggering a Cesium depth
   * render pass: cached floor cell first, else loaded globe terrain.
   */
  function fastGroundHeight(record) {
    let height = cachedGroundFloor(record.latitude, record.longitude);
    if (!validAlprGroundHeight(height))
      height = heightUnder(state, record, 'terrain');
    return validAlprGroundHeight(height) ? height : null;
  }

  /**
   * Marker placement from the cached ground floor (validated mesh or DEM, the
   * ellipsoidal datum every layer shares). Ground clamping on photoreal tiles
   * re-samples every clamped marker whenever a tile streams in, which made a
   * whole-city view stutter while zooming, so it is only the placeholder for
   * a cell that has not resolved yet.
   * @param {{latitude:number, longitude:number}} record Camera.
   * @returns {{position: {x:number, y:number, z:number}, clamped: boolean}} Placement.
   */
  function markerPlacement(record) {
    const floor = cachedGroundFloor(record.latitude, record.longitude);
    const clamped = !validAlprGroundHeight(floor);
    return {
      clamped,
      position: fromDegrees(
        record.longitude,
        record.latitude,
        clamped ? 0 : floor + MARKER_FLOOR_LIFT_M,
      ),
    };
  }

  /** Records the current view would display (viewport box, nearest first when capped). */
  function viewRecords(records) {
    const box = viewportBox(state.viewer);
    if (!box) return { box, visible: [], capped: false };
    let visible = records.filter((record) =>
      boxContains(box, {
        south: record.latitude,
        north: record.latitude,
        west: record.longitude,
        east: record.longitude,
      }),
    );
    const capped = visible.length > MAX_RENDERED;
    if (capped) visible = nearestToCentre(visible, box, MAX_RENDERED);
    return { box, visible, capped };
  }

  /**
   * Resolve the floor cells of the records this view will display, waiting at
   * most the ground service's bounded deadline. Never throws.
   * @param {Array<object>} records Candidate records.
   * @returns {Promise<void>}
   */
  async function prepareFloors(records) {
    const resolve = services.groundFloor.resolveGroundFloorCells;
    if (typeof resolve !== 'function') return;
    const cold = viewRecords(records)
      .visible.filter(
        (record) =>
          !validAlprGroundHeight(
            cachedGroundFloor(record.latitude, record.longitude),
          ),
      )
      .map((record) => ({ lat: record.latitude, lon: record.longitude }));
    if (!cold.length) return;
    try {
      await floors.prepare(cold);
    } catch {
      /* markers fall back to clamping until their floors resolve */
    }
  }

  /**
   * Loaded cameras that project inside the canvas and in front of the globe.
   * "Nearby" spans twice the camera-to-ground range, so a view can hold
   * cameras while none is on screen; the row then says so rather than
   * leaving the user to wait for markers. Runs once per render pass.
   * @returns {number|null} Count, or null without a scene to project into.
   */
  function countOnScreen() {
    const canvas = canvasOf(state.viewer);
    const width = canvas?.clientWidth || canvas?.width;
    const height = canvas?.clientHeight || canvas?.height;
    const query = findQuery(state.viewer);
    if (!query || !width || !height) return null;
    let count = 0;
    try {
      const horizon = horizonFrom(cameraOf(state.viewer).pose().position);
      for (const carrier of markers.values()) {
        const position = alprIconPosition(carrier);
        if (!position || !horizon.isPointVisible(position)) continue;
        const point = query.project(position);
        if (
          point &&
          point.x >= 0 &&
          point.x <= width &&
          point.y >= 0 &&
          point.y <= height
        )
          count += 1;
      }
    } catch {
      // A scene without a usable frame (startup, teardown) cannot answer.
      return null;
    }
    return count;
  }

  /** Write a marker's native placement; the canvas anchor is left alone. */
  function setMarkerPosition(carrier, position, clamped) {
    const marker = alprMarkers.write(carrier);
    marker.position = position;
    marker.clamped = clamped;
    markers.changed(carrier);
  }

  /** Refresh all native placements, including those under canvas badges. */
  function refreshMarkerPlacements() {
    if (!state.enabled || !markers.icons) return;
    clampedMarkers.clear();
    for (const carrier of markers.values()) {
      const { position, clamped } = markerPlacement(
        alprMarkers.read(carrier)?.record,
      );
      setMarkerPosition(carrier, position, clamped);
      if (clamped) clampedMarkers.set(carrier.id, carrier);
    }
    markers.flush();
    resolveClampedFloors();
    governorRequestRender('alpr-surface');
  }

  /** Resolve floors for clamped markers once, then place them in place. */
  function resolveClampedFloors() {
    const resolve = services.groundFloor.resolveGroundFloorCells;
    if (floorResolve || !clampedMarkers.size || typeof resolve !== 'function')
      return;
    const batch = [...clampedMarkers.values()];
    const request = Promise.resolve(
      floors.resolve(
        batch.map((carrier) => {
          const { record } = alprMarkers.read(carrier);
          return { lat: record.latitude, lon: record.longitude };
        }),
      ),
    )
      .catch(() => {})
      .then(() => {
        if (floorResolve !== request) return;
        floorResolve = null;
        if (!state.enabled || !markers.icons) return;
        let moved = false;
        for (const carrier of batch) {
          if (clampedMarkers.get(carrier.id) !== carrier) continue;
          clampedMarkers.delete(carrier.id);
          const record = alprMarkers.read(carrier)?.record;
          const { position, clamped } = markerPlacement(record);
          if (clamped) continue;
          setMarkerPosition(carrier, position, false);
          if (record) overlay.reconcileFloor(record, carrier);
          moved = true;
        }
        // Reconcile any marker depth-sampled before its floor resolved, even
        // if it has already handed back to native rendering.
        for (const carrier of markers.values()) {
          const marker = alprMarkers.read(carrier);
          if (marker?.sampledBeforeFloor != null && marker.record) {
            if (overlay.reconcileFloor(marker.record, carrier)) moved = true;
          }
        }
        if (moved) {
          // A resolved floor can bring a previously cold high-elevation camera
          // inside the 2.5 km close-in range, so refresh the overlay cohort.
          overlay.sync(visibleRecords);
        }
        markers.flush();
        if (moved) governorRequestRender('alpr-floor');
        // Cells that never resolved stay clamped; later renders retry them.
      });
    floorResolve = request;
  }

  function updateAppearance(carrier, selected) {
    alprMarkers.write(carrier).selected = selected;
    markers.changed(carrier);
    const labelModel = readEntityRecord(carrier)?.labelModel;
    if (labelModel) {
      const accents = markers.atlasAccents;
      labelModel.accent = cssRgb(
        accents
          ? selected
            ? accents.selectedAccent
            : accents.accent
          : selected
            ? ALPR_SELECTED_COLOR
            : ALPR_COLOR,
      );
      labelModel.leaderAnimationStartedAt = selected ? selectionStartedAt : 0;
    }
  }

  // The horizon rectangle is unstable during low-angle orbits and can exclude
  // the ground point in the center of the screen. Bound nearby coverage around
  // that point instead; the camera-to-ground range keeps zoom-out queries capped.
  function viewportBox(viewer) {
    if (
      typeof findQuery(viewer)?.pickEllipsoid === 'function' &&
      canvasOf(viewer)
    ) {
      const ground = groundAtViewCentre(viewer);
      if (!ground) return null;
      const range = distance(cameraOf(viewer).pose().position, ground.position);
      const radius = Math.max(1000, 2 * range);
      const latitude = ground.lat;
      const longitude = ground.lon;
      const latSpan = radius / 111000;
      const lonSpan = latSpan / Math.cos((latitude * Math.PI) / 180);
      if (
        !Number.isFinite(latSpan + lonSpan) ||
        2 * Math.max(latSpan, lonSpan) > MAX_VIEWPORT_DEGREES ||
        Math.abs(latitude) + latSpan > 90 ||
        Math.abs(longitude) + lonSpan > 180
      )
        return null;
      return {
        south: latitude - latSpan,
        west: longitude - lonSpan,
        north: latitude + latSpan,
        east: longitude + lonSpan,
      };
    }
    // Rectangle-only viewers retain the same bounded-area contract.
    const rectangle = viewer ? cameraOf(viewer).viewRectangle() : null;
    if (!rectangle) return null;
    const { south, north, west, east } = rectangle;
    if (
      !Number.isFinite(south + north + west + east) ||
      east <= west ||
      north - south > MAX_VIEWPORT_DEGREES ||
      east - west > MAX_VIEWPORT_DEGREES
    )
      return null;
    return { south, west, north, east };
  }

  function clearRendered() {
    floors.cancel();
    floorResolve = null;
    overlay.clear();
    visibleRecords = [];
    clampedMarkers.clear();
    markers.clear();
    removeEntityContextsForLayer(LAYER_ID);
  }

  function renderRecords() {
    const selectedContext = getSelectedEntityContext();
    // Over the render cap, keep the cameras nearest the view centre and say
    // coverage is limited rather than dropping an arbitrary subset.
    const { visible, capped } = viewRecords(state.records);
    state.renderSaturated = capped;
    visibleRecords = visible;
    // A refresh may retain its own selection, never reclaim one cleared or
    // replaced by an aircraft, another layer, or a voice action.
    if (
      selectedContext?.layerId !== LAYER_ID ||
      selectedContext.id !== state.selectedId ||
      !visible.some((record) => record.id === state.selectedId)
    ) {
      state.selectedId = null;
      clearSelectedEntityContextForLayer(LAYER_ID);
    }
    governorRequestRender('alpr-render');
    const visibleIds = new Set(visible.map((record) => record.id));
    let changed = false;
    const gone = [];
    for (const carrier of markers.values())
      if (!visibleIds.has(carrier.id)) gone.push(carrier.id);
    if (gone.length) {
      markers.remove(gone);
      for (const id of gone) clampedMarkers.delete(id);
      changed = true;
    }
    removeEntityContextsForLayer(LAYER_ID, { retainIds: visibleIds });
    for (const record of visible) {
      const existing = markers.get(record.id);
      if (alprMarkers.read(existing)?.record === record) {
        updateAppearance(existing, record.id === state.selectedId);
        continue;
      }
      const selected = record.id === state.selectedId;
      const { position, clamped } = markerPlacement(record);
      // Direction wedges are painted by the overlay for the nearest cameras.
      // Native ground-clamped wedges (a ground polyline plus a classification
      // polygon per camera) cost ~40 ms per frame for 200 downtown cameras on
      // photoreal tiles, so markers stay icons only.
      let carrier = existing;
      // Keep the marker and its icon while its geometry is unchanged.
      // Updating metadata must not rebuild the marker.
      const previous = alprMarkers.read(carrier)?.record;
      if (!carrier) {
        carrier = markers.add(record.id);
        changed = true;
      }
      const marker = alprMarkers.write(carrier);
      if (!existing) {
        marker.position = position;
        marker.clamped = clamped;
      } else {
        if (
          previous.latitude !== record.latitude ||
          previous.longitude !== record.longitude
        ) {
          setMarkerPosition(carrier, position, clamped);
          marker.canvasPosition = null;
          marker.surfacePosition = null;
          marker.surfaceCheckedFor = null;
          marker.sampledBeforeFloor = null;
          marker.selectedSurfaceChecked = false;
          marker.selectedDepthMisses = 0;
          marker.displayPosition = null;
        }
        if (
          previous.latitude !== record.latitude ||
          previous.longitude !== record.longitude ||
          previous.directionDeg !== record.directionDeg
        ) {
          marker.canvasPosition = null;
          marker.wedge = null;
        }
      }
      marker.record = record;
      entityRecord(carrier).trackedId = record.id;
      // The mapped camera datum has no elevation; it is not the clamped marker's
      // visual anchor. Only the selected marker samples the rendered surface,
      // at most once per second, through the renderer's height queries.
      marker.displayPosition ??= null;
      entityRecord(carrier).displayPosition = () => marker.displayPosition;
      entityRecord(carrier).labelModel = {
        title: alprDisplayId(record),
        details: alprLabelDetails(record, source),
        accent: cssRgb(markers.atlasAccents?.accent ?? ALPR_COLOR),
        cardStyle: 'tactical',
        selected: true,
        // An atlas badge stands on a stem above its ground anchor: a straight
        // cardinal tick drops from the callout to just above its focus
        // brackets (`syncAtlasCalloutClearance` keeps that clearance as the
        // badge scales and its stem comes and goes). The classic flat badge
        // keeps its elbow leader around the badge.
        leaderStyle: markers.atlas ? 'straight' : 'elbow',
        leaderAnimationMs: 440,
        leaderAnimationStartedAt: selected ? selectionStartedAt : 0,
        leaderDrawRatio: 0.68,
        anchorRadiusPx: markers.atlas
          ? atlasCalloutClearance(record)
          : SELECTED_MARKER_ICON_SIZE / 2,
        anchorRadiusScale: null,
      };
      updateAppearance(carrier, selected);
      registerEntityContext(carrier, {
        id: record.id,
        layerId: LAYER_ID,
        // Hidden with the layer: the context store reads its `show`.
        dataSource: markers.icons,
        layerName: 'ALPR Cameras',
        // The card's source line, as the label says it.
        source:
          source.attribution?.name === 'OpenStreetMap'
            ? msg('OSM mapped · Public map data')
            : source.attribution?.description ||
              source.label ||
              'Camera source',
        label: msg('ALPR camera'),
        latitude: record.latitude,
        longitude: record.longitude,
        properties: {
          operator: record.operator,
          manufacturer: record.manufacturer,
          spec:
            specSummary(
              lookupAlprModelSpec(record.model, record.manufacturer),
            ) || null,
          cameraType: record.cameraType,
          zone: record.zone,
          directionDeg: record.directionDeg,
          ref: record.ref,
          lastVerified: record.lastVerified,
          osmId: record.osmId,
          sourceTag: record.source,
        },
      });
    }
    if (changed) state.renderRevision += 1;
    state.onScreen = countOnScreen();
    const pending = state.pendingSelect;
    if (pending) {
      if (
        Date.now() > pending.until ||
        (getSelectedEntityContext()?.id ?? null) !== pending.since
      )
        state.pendingSelect = null;
      else if (markers.get(pending.id)) {
        state.pendingSelect = null;
        selectRecord(pending.id);
      }
    }
    for (const carrier of markers.values())
      if (alprMarkers.read(carrier)?.clamped)
        clampedMarkers.set(carrier.id, carrier);
    resolveClampedFloors();
    const selectedCarrier = state.selectedId
      ? markers.get(state.selectedId)
      : null;
    if (!selectedCarrier) state.selectedId = null;
    updateSelectedAnchor();
    overlay.sync(visible);
    markers.flush();
    if (selectedCarrier) services.overlays?.refreshReadout?.(selectedCarrier);
  }

  function focusNearest() {
    if (!state.enabled || !state.viewer || isFollowing(state.viewer))
      return false;
    const port = cameraOf(state.viewer);
    const eye = port.pose().position;
    let nearest = null,
      best = Infinity;
    for (const carrier of markers.values()) {
      const position = alprIconPosition(carrier);
      if (!position) continue;
      const candidate = distance(eye, position);
      if (candidate < best) {
        nearest = carrier;
        best = candidate;
      }
    }
    if (!nearest) return false;
    const record = state.recordById.get(nearest.id);
    // Reuse the accepted surface height, checked readout height, cached floor,
    // or loaded terrain — never force a synchronous depth pass before flying in.
    const nearestMarker = alprMarkers.read(nearest);
    const existingSurface =
      nearestMarker?.surfacePosition ??
      (nearestMarker?.selectedSurfaceChecked
        ? nearestMarker.displayPosition
        : null);
    const height = existingSurface
      ? toLonLatH(existingSurface)?.height
      : fastGroundHeight(record);
    const center = fromDegrees(record.longitude, record.latitude, height ?? 0);
    if (!selectRecord(nearest.id, { deferDepth: true, initialHeight: height }))
      return false;
    port.flyToBounds(
      { center, radius: 30 },
      {
        durationS: 1.2,
        offset: {
          heading: port.pose().heading || 0,
          pitch: -Math.PI / 4,
          range: 800,
        },
      },
    );
    governorRequestRender('alpr-focus');
    return true;
  }

  const MAX_SELECTED_DEPTH_MISSES = 15;

  function selectRecord(id, { deferDepth = false, initialHeight = null } = {}) {
    const carrier = markers.get(id);
    if (!carrier || !state.recordById.has(id)) return false;
    clearSelection();
    state.selectedId = id;
    selectionStartedAt = globalThis.performance?.now?.() ?? Date.now();
    const record = state.recordById.get(id);
    const writable = alprMarkers.write(carrier);
    writable.selectedDepthMisses = 0;
    if (
      deferDepth &&
      initialHeight != null &&
      !writable.canvasPosition &&
      !writable.surfacePosition &&
      !(writable.selectedSurfaceChecked && writable.displayPosition)
    ) {
      writable.displayPosition = fromDegrees(
        record.longitude,
        record.latitude,
        initialHeight,
      );
    }
    updateAppearance(carrier, true);
    state.lastAnchorSampleAt = deferDepth ? Date.now() : 0;
    selectEntityContext(carrier);
    updateSelectedAnchor({ allowDepth: !deferDepth });
    overlay.sync(visibleRecords);
    markers.flush();
    governorRequestRender('alpr-selection');
    return true;
  }

  function clearSelection() {
    const carrier = state.selectedId ? markers.get(state.selectedId) : null;
    const record = state.recordById.get(state.selectedId);
    if (carrier && record) updateAppearance(carrier, false);
    state.selectedId = null;
    selectionStartedAt = 0;
    overlay.sync(visibleRecords);
    markers.flush();
    clearSelectedEntityContextForLayer(LAYER_ID);
    governorRequestRender('alpr-selection');
  }

  /**
   * The selected atlas callout's clearance for `record` now: just above its
   * badge's focus brackets at the badge's distance scale, stemmed or flat as
   * the view draws it (`alprAtlasCalloutClearancePx`).
   */
  function atlasCalloutClearance(record) {
    const sprite = markers.atlasSprite(true);
    const pose = state.viewer ? cameraOf(state.viewer).pose() : null;
    const at = fromDegrees(record.longitude, record.latitude, 0);
    const scale = pose?.position
      ? markerScale(distance(pose.position, at))
      : markerScale(0);
    return sprite ? alprAtlasCalloutClearancePx(sprite, scale) : 0;
  }

  /**
   * Keep the selected atlas callout's tick just above its badge as the view
   * zooms or the stem comes and goes: a change past a fraction of a pixel
   * republishes the readout card, an unchanged view publishes nothing.
   */
  function syncAtlasCalloutClearance(carrier, record) {
    if (!markers.atlas || !carrier || !record) return;
    const labelModel = readEntityRecord(carrier)?.labelModel;
    if (!labelModel) return;
    const next = atlasCalloutClearance(record);
    if (
      Math.abs(next - (labelModel.anchorRadiusPx ?? 0)) <=
      ATLAS_CLEARANCE_EPSILON_PX
    )
      return;
    labelModel.anchorRadiusPx = next;
    services.overlays?.refreshReadout?.(carrier);
  }

  function updateSelectedAnchor({ allowDepth = true } = {}) {
    if (!state.enabled || !state.selectedId) return;
    const selected = getSelectedEntityContext();
    if (selected?.id !== state.selectedId) {
      clearSelection();
      return;
    }
    const carrier = markers.get(state.selectedId);
    const record = state.recordById.get(state.selectedId);
    const marker = alprMarkers.read(carrier);
    syncAtlasCalloutClearance(carrier, record);
    if (marker?.canvasPosition || marker?.surfacePosition) {
      marker.displayPosition = marker.canvasPosition ?? marker.surfacePosition;
      return;
    }
    if (!carrier || !record) return;
    // When the overlay paint lane is active, it owns close-in bounded depth
    // refinement (with selection prioritized first); populate an immediate
    // floor/terrain readout anchor here without triggering a depth pass.
    const applyDisplayHeight = (height) => {
      if (height === null) return;
      const next = fromDegrees(record.longitude, record.latitude, height);
      const shown = marker?.displayPosition;
      if (!shown || distance(next, shown) > 0.1) {
        alprMarkers.write(carrier).displayPosition = next;
        governorRequestRender('alpr-anchor');
      }
    };
    if (marker?.selectedSurfaceChecked && marker?.displayPosition) return;
    if (overlay.hasLane() || !allowDepth) {
      applyDisplayHeight(fastGroundHeight(record));
      return;
    }
    if (Date.now() - state.lastAnchorSampleAt < 1000) return;
    state.lastAnchorSampleAt = Date.now();
    const pose = cameraOf(state.viewer).pose();
    const placed = alprIconPosition(carrier);
    const closeIn = isWithinDepthRange(pose, placed);
    const misses = marker?.selectedDepthMisses ?? 0;
    if (closeIn && misses < MAX_SELECTED_DEPTH_MISSES) {
      const depthSample = heightUnder(state, record);
      if (validAlprGroundHeight(depthSample)) {
        alprMarkers.write(carrier).selectedSurfaceChecked = true;
        applyDisplayHeight(depthSample);
        return;
      }
      // Keep fallback anchor eligible for bounded retries until depth answers.
      alprMarkers.write(carrier).selectedDepthMisses = misses + 1;
    }
    applyDisplayHeight(fastGroundHeight(record));
  }

  function installInteraction(viewer) {
    if (state.clickSubscription) return;
    state.clickSubscription = inputFor(viewer).onClick((event) => {
      if (!state.enabled || cockpitHoldsCamera()) return;
      state.pendingSelect = null;
      // Another layer's card or label painted on top takes the click: the item
      // under it does not act, and the click is not empty space either.
      if (isUnderOtherCard(event)) return;
      if (state.onCityClick?.(event)) return;
      // The painted overlay answers first; the scene is picked only if not.
      const hit = event.drawHit;
      const id =
        overlay.pick(event.screenPosition) ||
        (hit && hit.set === markers.icons?.id ? hit.id : null);
      if (
        id &&
        state.recordById.has(id) &&
        (id !== state.selectedId || getSelectedEntityContext()?.id !== id)
      ) {
        selectRecord(id);
      } else if (state.selectedId) clearSelection();
    });
  }
  return {
    initOverlay: () => overlay.init(),
    destroyOverlay: () => overlay.destroy(),
    refreshOverlayCohort: () => {
      if (visibleRecords.length) overlay.sync(visibleRecords);
    },
    viewportBox,
    clearRendered,
    renderRecords,
    selectRecord,
    focusNearest,
    clearSelection,
    updateSelectedAnchor,
    installInteraction,
    prepareFloors,
  };
}
