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
  alprAtlasHeadRisePx,
  alprIconPosition,
  alprMarkers,
} from './markerState.js';
import { atlasUpAxis } from '../../data/atlasMarkers.js';
import { horizonFrom } from '../../geo/horizon.js';
import { cameraOf, canvasOf, findQuery } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';

/** Change (CSS px) in an atlas callout's clearance that republishes it. */
const ATLAS_CLEARANCE_EPSILON_PX = 0.75;
/**
 * The fixed point up the selected marker's vertical (m) whose projection,
 * with its anchor's, tells a moved view from a still one.
 */
const ATLAS_HEAD_WATCH_M = 20;
/**
 * How far up the vertical (m) the head's lift is measured: at least
 * `ATLAS_HEAD_WATCH_M` and a fraction of the eye distance, as the overlay
 * measures a stem's lean (`overlay.js` `stemScreenAngle`).
 */
const ATLAS_HEAD_PROBE_FRACTION = 0.05;
/** Projected moves (CSS px) under this leave the selected head as it was. */
const ATLAS_HEAD_STILL_PX = 1e-3;
/** `updateSelectedAnchor`'s options when none are given: every frame's. */
const ANCHOR_DEFAULTS = Object.freeze({});

/**
 * A point written in place every frame. Its own class, not a plain
 * `{x, y, z}` literal: literal shapes are shared app-wide, and one that ever
 * held a non-number boxes every number stored into it, so each write would
 * allocate. A class keeps its fields numeric.
 */
class ScratchPoint {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.z = 0.5;
  }
}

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
    // A new placement (floor resolved, surface or coordinate change) places
    // the readout anchor again.
    marker.displayHeightPosition = null;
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
          marker.displayHeight = null;
          marker.displayHeightPosition = null;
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
      // The card's callout anchors on what is drawn: an atlas badge's head,
      // up its stem from the ground point the follow camera frames.
      if (markers.atlas)
        entityRecord(carrier).visualPosition = () => atlasHeadOf(carrier);
      entityRecord(carrier).labelModel = {
        title: alprDisplayId(record),
        details: alprLabelDetails(record, source),
        accent: cssRgb(markers.atlasAccents?.accent ?? ALPR_COLOR),
        cardStyle: 'tactical',
        selected: true,
        // An atlas badge's callout anchors on its head (`visualPosition`),
        // up its stem: a straight cardinal tick stops just outside the focus
        // brackets on whichever side the card stands (`syncAtlasCallout`
        // keeps that clearance as the badge scales). The classic flat badge
        // keeps its elbow leader around the badge.
        leaderStyle: markers.atlas ? 'straight' : 'elbow',
        leaderAnimationMs: 440,
        leaderAnimationStartedAt: selected ? selectionStartedAt : 0,
        leaderDrawRatio: 0.68,
        // Measured for the selected marker only; selecting one measures it.
        anchorRadiusPx: markers.atlas
          ? selected
            ? atlasCalloutClearance(carrier)
            : 0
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
    // Published once, below, with whatever the anchor update changed.
    updateSelectedAnchor({ publish: false });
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
    // The callout's clearance before the card first publishes it.
    syncAtlasCallout(carrier, false);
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
   * The selected atlas badge's head as last measured, and what it was
   * measured from: the marker, its sprite, and the projections of its ground
   * anchor and of a fixed point up its vertical. A frame that projects them
   * where they were reuses it, allocating nothing.
   */
  const atlasHead = {
    carrier: null,
    sprite: null,
    anchor: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
    anchorPx: { x: Number.NaN, y: Number.NaN },
    watchPx: { x: Number.NaN, y: Number.NaN },
    eastPx: { x: Number.NaN, y: Number.NaN },
    position: null,
    clearance: 0,
  };
  /** Scratch: the point up the vertical, and projections, reused. */
  const headProbe = new ScratchPoint();
  const headAnchorPx = new ScratchPoint();
  const headWatchPx = new ScratchPoint();
  const headEastPx = new ScratchPoint();
  const headNearPx = new ScratchPoint();
  const headFarPx = new ScratchPoint();
  /** Each record's local vertical and local east, computed once. */
  const headUpAxes = new WeakMap();
  const headEastAxes = new WeakMap();

  function upAxisFor(record) {
    let up = headUpAxes.get(record);
    if (!up) {
      up = atlasUpAxis(record.longitude, record.latitude);
      headUpAxes.set(record, up);
    }
    return up;
  }

  function eastAxisFor(record) {
    let east = headEastAxes.get(record);
    if (!east) {
      const lon = (record.longitude * Math.PI) / 180;
      east = Object.freeze({ x: -Math.sin(lon), y: Math.cos(lon), z: 0 });
      headEastAxes.set(record, east);
    }
    return east;
  }

  /** `anchor` moved `metres` along the unit `axis`, projected into `out`. */
  function projectUp(query, anchor, axis, metres, out) {
    headProbe.x = anchor.x + axis.x * metres;
    headProbe.y = anchor.y + axis.y * metres;
    headProbe.z = anchor.z + axis.z * metres;
    return query.project(headProbe, out);
  }

  const near = (a, b) =>
    Math.abs(a.x - b.x) < ATLAS_HEAD_STILL_PX &&
    Math.abs(a.y - b.y) < ATLAS_HEAD_STILL_PX;

  /**
   * Measure the selected atlas badge `carrier` now, or keep the last measure
   * when the view projects it where it was: its anchor, a fixed point up its
   * vertical, and a fixed point east along the ground (which a zoom straight
   * down onto a centred marker moves when the other two stay put). The badge is drawn at its icon
   * position (`alprIconPosition`, as the overlay paints it), scaled by its
   * eye distance (`markerScale`), its head `alprAtlasHeadRisePx` up the
   * projected vertical. The head is the point up the vertical that projects
   * there: a line projects with s(t) = k t / (1 + c t) on screen, and two
   * samples of it fix k and c, so the lift is exact under perspective too.
   * @returns {boolean} Whether there is a head (an atlas badge on screen).
   */
  function measureAtlasHead(carrier) {
    const head = atlasHead;
    const record = alprMarkers.read(carrier)?.record;
    const anchor = carrier ? alprIconPosition(carrier) : null;
    const sprite = markers.atlas ? markers.atlasSprite(true) : null;
    const query = state.viewer && sprite ? findQuery(state.viewer) : null;
    if (!record || !anchor || !query) return false;
    const up = upAxisFor(record);
    const anchorPx = query.project(anchor, headAnchorPx);
    const watchPx =
      anchorPx && projectUp(query, anchor, up, ATLAS_HEAD_WATCH_M, headWatchPx);
    const eastPx =
      watchPx &&
      projectUp(
        query,
        anchor,
        eastAxisFor(record),
        ATLAS_HEAD_WATCH_M,
        headEastPx,
      );
    // The east point only tells a moved view from a still one: one behind
    // the eye (the eye just beside the marker) is a miss, not a lost head.
    if (!anchorPx || !watchPx) {
      head.carrier = null;
      head.position = null;
      return false;
    }
    if (
      head.carrier === carrier &&
      head.sprite === sprite &&
      head.anchor.x === anchor.x &&
      head.anchor.y === anchor.y &&
      head.anchor.z === anchor.z &&
      near(anchorPx, head.anchorPx) &&
      near(watchPx, head.watchPx) &&
      eastPx &&
      near(eastPx, head.eastPx)
    )
      return true;
    head.carrier = carrier;
    head.sprite = sprite;
    head.anchor.x = anchor.x;
    head.anchor.y = anchor.y;
    head.anchor.z = anchor.z;
    head.anchorPx.x = anchorPx.x;
    head.anchorPx.y = anchorPx.y;
    head.watchPx.x = watchPx.x;
    head.watchPx.y = watchPx.y;
    head.eastPx.x = eastPx ? eastPx.x : Number.NaN;
    head.eastPx.y = eastPx ? eastPx.y : Number.NaN;
    const eye = cameraOf(state.viewer).pose()?.position;
    const distM = eye ? distance(eye, anchor) : 0;
    const scale = markerScale(Number.isFinite(distM) ? distM : 0);
    // A stemmed sprite turns with its projected vertical (as the GPU icon
    // and `overlay.js` turn it), and its square brackets with it.
    const dx = watchPx.x - anchorPx.x;
    const dy = watchPx.y - anchorPx.y;
    const turned =
      sprite.stemUnits && dx * dx + dy * dy >= ATLAS_HEAD_STILL_PX ** 2;
    head.clearance = alprAtlasCalloutClearancePx(
      sprite,
      scale,
      turned ? Math.atan2(dx, -dy) : 0,
    );
    const lift = liftFor(
      query,
      anchor,
      anchorPx,
      up,
      alprAtlasHeadRisePx(sprite, scale),
      distM,
    );
    head.position =
      lift > 0
        ? {
            x: anchor.x + up.x * lift,
            y: anchor.y + up.y * lift,
            z: anchor.z + up.z * lift,
          }
        : anchor;
    return true;
  }

  /**
   * How far up the vertical (m) the point lies that projects `risePx` from
   * `anchorPx` along the projected vertical; 0 for no rise, or when the
   * vertical projects to a point (straight down: no stem is drawn there).
   */
  function liftFor(query, anchor, anchorPx, up, risePx, distM) {
    if (!(risePx > 0)) return 0;
    const reach = Math.max(
      ATLAS_HEAD_WATCH_M,
      Number.isFinite(distM) ? distM * ATLAS_HEAD_PROBE_FRACTION : 0,
    );
    const a = projectUp(query, anchor, up, reach, headNearPx);
    if (!a) return 0;
    const dx = a.x - anchorPx.x;
    const dy = a.y - anchorPx.y;
    const s1 = Math.hypot(dx, dy);
    if (s1 < ATLAS_HEAD_STILL_PX) return 0;
    const linear = (risePx * reach) / s1;
    const b = projectUp(query, anchor, up, reach * 2, headFarPx);
    if (!b) return linear;
    // The second sample along the first's direction: s1 = k r / (1 + c r),
    // s2 = 2 k r / (1 + 2 c r).
    const s2 = ((b.x - anchorPx.x) * dx + (b.y - anchorPx.y) * dy) / s1;
    if (!(Math.abs(s1 - s2) > 1e-9)) return linear;
    const c = (s2 - 2 * s1) / (2 * reach * (s1 - s2));
    const k = s1 / reach + c * s1;
    const denominator = k - c * risePx;
    if (!(denominator > 0) || !Number.isFinite(c)) return linear;
    return risePx / denominator;
  }

  /**
   * The selected atlas badge's head (ECEF), where its readout's callout
   * anchors; null without one, and the card reads the display position.
   */
  function atlasHeadOf(carrier) {
    return measureAtlasHead(carrier) && atlasHead.carrier === carrier
      ? atlasHead.position
      : null;
  }

  /**
   * The selected atlas callout's clearance (CSS px) from its badge's head
   * now: just past the focus brackets at the badge's distance scale
   * (`alprAtlasCalloutClearancePx`), the same on every side.
   */
  function atlasCalloutClearance(carrier) {
    return measureAtlasHead(carrier) ? atlasHead.clearance : 0;
  }

  /**
   * Keep the selected atlas callout's tick just outside its badge's
   * brackets as the badge scales: a change past a fraction of a pixel
   * updates the readout's clearance and, with `publish`, republishes it; an
   * unchanged view writes and publishes nothing.
   * @returns {boolean} Whether the clearance changed.
   */
  function syncAtlasCallout(carrier, publish) {
    if (!markers.atlas || !carrier) return false;
    const labelModel = readEntityRecord(carrier)?.labelModel;
    if (!labelModel || !measureAtlasHead(carrier)) return false;
    const next = atlasHead.clearance;
    if (
      Math.abs(next - (labelModel.anchorRadiusPx ?? 0)) <=
      ATLAS_CLEARANCE_EPSILON_PX
    )
      return false;
    labelModel.anchorRadiusPx = next;
    if (publish) services.overlays?.refreshReadout?.(carrier);
    return true;
  }

  /**
   * Keep the selected marker's readout anchor where the marker is drawn.
   * @param {object} [options]
   * @param {boolean} [options.allowDepth] Whether a depth sample may run.
   * @param {boolean} [options.publish] Whether a changed callout republishes
   *   the readout now; a caller that publishes it anyway passes false.
   */
  function updateSelectedAnchor(options = ANCHOR_DEFAULTS) {
    const { allowDepth = true, publish = true } = options;
    if (!state.enabled || !state.selectedId) return;
    const selected = getSelectedEntityContext();
    if (selected?.id !== state.selectedId) {
      clearSelection();
      return;
    }
    const carrier = markers.get(state.selectedId);
    const record = state.recordById.get(state.selectedId);
    const marker = alprMarkers.read(carrier);
    syncAtlasCallout(carrier, publish);
    if (marker?.canvasPosition || marker?.surfacePosition) {
      marker.displayPosition = marker.canvasPosition ?? marker.surfacePosition;
      return;
    }
    if (!carrier || !record) return;
    // When the overlay paint lane is active, it owns close-in bounded depth
    // refinement (with selection prioritized first); populate an immediate
    // floor/terrain readout anchor here without triggering a depth pass.
    if (marker?.selectedSurfaceChecked && marker?.displayPosition) return;
    if (overlay.hasLane() || !allowDepth) {
      // A placed marker on its resolved floor keeps its readout anchor until
      // it is placed again: a still frame reads no ground height.
      if (
        !marker?.clamped &&
        marker?.displayPosition &&
        marker.displayPosition === marker.displayHeightPosition
      )
        return;
      applyDisplayHeight(carrier, record, fastGroundHeight(record));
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
        applyDisplayHeight(carrier, record, depthSample);
        return;
      }
      // Keep fallback anchor eligible for bounded retries until depth answers.
      alprMarkers.write(carrier).selectedDepthMisses = misses + 1;
    }
    applyDisplayHeight(carrier, record, fastGroundHeight(record));
  }

  /**
   * Place the selected marker's readout anchor at `height` (m) over its
   * camera. The height it was placed from is kept with the position, so a
   * frame resolving the same height over the same position builds nothing;
   * any other write of the position (a coordinate change, the overlay's
   * surface anchor) makes the next one place it again.
   */
  function applyDisplayHeight(carrier, record, height) {
    if (height === null) return;
    const marker = alprMarkers.write(carrier);
    if (
      marker.displayPosition &&
      marker.displayPosition === marker.displayHeightPosition &&
      marker.displayHeight === height
    )
      return;
    const next = fromDegrees(record.longitude, record.latitude, height);
    const shown = marker.displayPosition;
    if (!shown || distance(next, shown) > 0.1) {
      marker.displayPosition = next;
      governorRequestRender('alpr-anchor');
    }
    marker.displayHeight = height;
    marker.displayHeightPosition = marker.displayPosition;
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
