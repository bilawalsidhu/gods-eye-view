import { fromDegrees, fromDegreesInto } from '../../geo/ellipsoid.js';
import {
  canvasOf,
  drawOf,
  findCamera,
  findFrame,
  findGlobe,
} from '../../render/rendererOf.js';
import { heightsOf } from '../../queries/heights.js';
import { worldClock } from '../../time/worldClock.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import {
  isTrackingClickGesture,
  isTrackingSelectionGesture,
} from '../../data/trackingClickGesture.js';
import {
  SPATIAL_FACILITY_LOD_SWITCH_PX,
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_SCALE_BY_DISTANCE,
  SPATIAL_STEM_WIDTH_PX,
  attenuatedStemMetrics,
} from '../../data/spatialHierarchy.js';
import { microDotSvg, tacticalBadgeSvg } from '../../data/geojsonPins.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { shouldRecomputeInfraLod } from '../../data/localGeojsonLod.js';
import {
  EARTHQUAKE_OVERLAY_SOURCE_ID,
  EARTHQUAKE_OVERLAY_COHORT_LIMIT,
  EARTHQUAKE_OVERLAY_COLLISION_CAPACITY,
  depthColor,
  depthAccent,
  depthHudAccent,
  depthHudRgba,
  createEarthquakeOverlayEntry,
  selectEarthquakeOverlayCohort,
  mapAnalystRecord,
  earthquakeCoverage,
  earthquakeMarkLabel,
  earthquakeMagnitudeTitle,
  earthquakeZoomLabel,
  earthquakeDiscRadiusM,
  describeEarthquake,
  earthquakeSeverityName,
  earthquakeDepthBandName,
  earthquakeDepthSwatch,
  earthquakeEventLink,
} from './model.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import {
  SPOTLIGHT_MATCH_COLOR_CSS,
  SPOTLIGHT_MATCH_RGBA,
  beginSpotlightReconcile,
  clearSpotlightLayerCount,
  endSpotlightReconcile,
  hasLayerSpotlight,
  isSpotlightHidden,
  isSpotlightHighlighted,
  isSpotlightMatch,
  layerMatchesSpotlightTarget,
  spotlightVisit,
  subscribeSpotlight,
} from '../../data/spotlight.js';
import { msg } from '../../i18n/marker.js';
export * from './model.js';
export { createUsgsEarthquakeSource } from './source.js';

/**
 * The draw sets the discs are drawn in start with this; each layer has its
 * own (`earthquakes:1`, …), so several can share a renderer. Picks name it
 * as `Hit.set`.
 */
const EARTHQUAKE_DISC_SET_ID = 'earthquakes';
const EARTHQUAKES_LAYER_ID = 'earthquakes';
/** The overlay source the clicked quake's detail card is shown in. */
export const EARTHQUAKE_CARD_SOURCE_ID = 'earthquake-card';
/** A disc's item id is this prefix and the event's stable id. */
const PICK_PREFIX = 'earthquake:';
/** Fly-to range per metre of disc radius: 220 km frames an M6 (64 km). */
const EARTHQUAKE_FOCUS_RANGE_PER_RADIUS = 3.5;
/** The selected quake's flat fill, faint under the painted gradient. */
const SELECTED_DISC_ALPHA = 0.04;
const EQ_HEIGHT_OPTS = Object.freeze({});
const EQ_HEIGHT_TERRAIN_OPTS = Object.freeze({ against: 'terrain' });
const EQ_HEIGHT_SAMPLE_MAX_CAM_ALT_M = 1_000_000;
const EQ_HEIGHT_RETRY_MS = 5_000;
const EQ_STEM_MOTION_WALK_MS = 450;
const EQ_STEM_TIP_EPSILON_SQ = 0.25;
const EQ_STEM_ALPHA = 0.78;
/** The pose fields the view's bounds follow from. */
const VIEW_POSE_KEYS = [
  'lon',
  'lat',
  'height',
  'heading',
  'pitch',
  'roll',
  'fovy',
  'aspectRatio',
];
const _heightQueryPoint = { lon: 0, lat: 0 };
let instances = 0;

function copyPoint(p) {
  return { x: p.x, y: p.y, z: p.z };
}

function distanceSquared(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function wideFov(pose) {
  const fovy = Number.isFinite(pose?.fovy) ? pose.fovy : Math.PI / 3;
  const aspect = pose?.aspectRatio;
  return Number.isFinite(aspect) && aspect > 1
    ? 2 * Math.atan(Math.tan(fovy / 2) * aspect)
    : fovy;
}

/**
 * Whether `lon`, `lat` (degrees) lie in `rect`, one that crosses the
 * antimeridian (`west > east`) included.
 * @param {{west: number, south: number, east: number, north: number}|null} rect
 * @param {number} lon
 * @param {number} lat
 * @returns {boolean}
 */
function inGeoRect(rect, lon, lat) {
  if (!rect || !(lat >= rect.south && lat <= rect.north)) return false;
  return rect.west <= rect.east
    ? lon >= rect.west && lon <= rect.east
    : lon >= rect.west || lon <= rect.east;
}

/**
 * Own one earthquake display and its refresh lifecycle.
 *
 * The discs are one renderer draw set (`drawOf(viewer)`), made at `init`.
 * Given a Cesium viewer with no renderer bound, the
 * caller loads the package's `./render/cesium/unbound` export first.
 *
 * Clicking a disc shows that quake's detail card and selects it in the
 * shared context. The application gives the click and selection services;
 * without `input` and `picking` the discs are drawn but take no clicks.
 * @param {object} options
 * @param {object} options.source Snapshot source.
 * @param {object} options.overlayHost World-overlay host.
 * @param {(viewer: object) => {onClick: Function}} [options.input] The
 *   viewer's click dispatcher.
 * @param {{resolvePickId: Function, isOwnedByOtherLayer: Function,
 *   clickCard: Function}} [options.picking] The pick
 *   registry; `clickCard` names the card or label painted on top of a
 *   click, which takes it (the quake card and labels need it to act).
 * @param {{registerEntityContext: Function, selectEntityContext: Function,
 *   clearSelectedEntityContextForLayer: Function,
 *   getContextStore: Function}} [options.context] Shared selection store.
 * @param {{isPointerFree: () => boolean}} [options.pointer]
 * @param {(url: string) => void} [options.openExternal]
 * @param {{requestWorldFocus: (detail: object) => boolean}} [options.focus]
 *   The camera transfer a clicked magnitude label asks for.
 * @param {{show: (target: {id: string, lon: number, lat: number,
 *   heightM?: number, heightAt?: () => number|null, radiusM: number,
 *   color: string}) => void, hide: () => void}} [options.ripples]
 *   The selected quake's animated contour rings.
 * @param {(viewer: object, lon: number, lat: number) => number|null} [options.groundHeight]
 *   The loaded ground height under a point, so the rings sit on the disc
 *   that is draped there; null (or no service) draws them at sea level.
 * @param {object} [options.text] Card formatters (see describeEarthquake).
 */
export function createEarthquakesLayer({
  source,
  overlayHost,
  input = null,
  picking = null,
  context = null,
  pointer = null,
  openExternal = null,
  focus = null,
  ripples = null,
  groundHeight = null,
  text = undefined,
  cardStyle = 'label',
  stemConfig = null,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Earthquakes require a snapshot source');
  if (!overlayHost) throw new TypeError('Earthquakes require an overlay host');
  let _viewer = null;
  let _request = null;
  let _discs = null;
  let _stems = null;
  let _markers = null;
  let _stemMoveEndRemover = null;
  let _stemPreRenderRemover = null;
  let _stemHeightTimer = null;
  let _lastStemWalkMs = Number.NEGATIVE_INFINITY;
  let _lastStemProbeMs = Number.NEGATIVE_INFINITY;
  let _hasStemCameraPos = false;
  const _lastStemCameraPos = { x: 0, y: 0, z: 0 };
  const _scratchBase = { x: 0, y: 0, z: 0 };
  const _scratchTip = { x: 0, y: 0, z: 0 };
  // Persistent height cache across snapshot polls, invalidated on surface
  // change or destroy so periodic refreshes never re-probe resolved quakes.
  const _groundHeights = new Map();
  let _groundSurfaceVersion = undefined;
  const STEM_HEIGHT_BUDGET = 8;
  const STEM_HEIGHT_DRAIN_MS = 80;
  const STEM_HEIGHT_RETRY_BASE_MS = 1_500;
  const STEM_HEIGHT_RETRY_MAX_MS = 30_000;
  const groundHeightKey = (event) =>
    `${event.stableId}|${Number(event.lon).toFixed(5)}|${Number(event.lat).toFixed(5)}`;
  function syncGroundSurfaceVersion() {
    const version = _viewer
      ? findGlobe(_viewer)?.surfaceVersion?.()
      : undefined;
    if (version !== undefined && version !== _groundSurfaceVersion) {
      if (_groundSurfaceVersion !== undefined) {
        _groundHeights.clear();
        for (let i = 0; i < _events.length; i += 1) {
          _events[i]._detHeight = null;
          _events[i]._detHeightMisses = 0;
          _events[i]._detHeightRetryAt = 0;
        }
      }
      _groundSurfaceVersion = version;
    }
  }
  function clearStemHeightTimer() {
    if (_stemHeightTimer !== null) {
      clearTimeout(_stemHeightTimer);
      _stemHeightTimer = null;
    }
  }
  function scheduleStemHeightDrain() {
    if (_stemHeightTimer !== null || !_enabled) return;
    _stemHeightTimer = setTimeout(() => {
      _stemHeightTimer = null;
      if (_enabled && _events.length > 0) refreshStemsForCurrentPose();
    }, STEM_HEIGHT_DRAIN_MS);
    _stemHeightTimer?.unref?.();
  }
  let _count = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;
  // What the discs were drawn from, so analyst reads come from the layer, not the
  // drawing, and the timeline reads its marks ({ mag, time, place, usgsId }).
  let _events = [];
  /** The view's bounds height reads were last checked against, and the
   *  camera pose they were asked at. */
  let _viewRect = null;
  let _viewRectPose = null;
  let _eventsByMag = [];
  const _detectResult = [];
  const _detectPool = [];
  let _uncover = null;
  // The marks last told to the clock, so a refresh with the same strong
  // quakes does not tell it again.
  let _marksKey = null;
  const coverage = () => (_enabled ? earthquakeCoverage(_events) : null);
  const coverageChanged = () => {
    const covered = coverage();
    const key = covered ? JSON.stringify(covered.marks) : null;
    if (key === _marksKey) return;
    _marksKey = key;
    worldClock.coverageChanged();
  };
  // The drawn events by stable id, for clicks; the selected one's id, card
  // and the context record it was published as.
  let _eventById = new Map();
  let _selectedId = null;
  let _selectedCardId = null;
  let _selectedLink = null;
  let _contextId = null;
  let _clickHandler = null;
  const canSelect = () => Boolean(input && picking);
  // The disc whose flat fill is faded while the painter draws its gradient.
  let _fadedDiscId = null;
  let _spotlightUnsub = null;

  /**
   * A quake's disc: filled on the ground, with static axes (re-tessellating
   * clamped ground geometry every frame is what once cost 30 fps). No
   * outline: clamped to the ground, Cesium never drew one. A selected
   * quake's disc is all but clear: the ripples painter fills it with a
   * gradient instead, and the faint fill keeps it pickable.
   */
  function discItem(event, faded = false, dimmed = false, highlighted = false) {
    const radius = earthquakeDiscRadiusM(event.mag);
    const [r, g, b] =
      highlighted && !faded ? SPOTLIGHT_MATCH_RGBA : depthColor(event.depthKm);
    const baseAlpha = faded
      ? SELECTED_DISC_ALPHA
      : highlighted
        ? 0.55
        : event.mag >= 5.0
          ? 0.4
          : 0.3;
    const fillAlpha = dimmed && !faded ? baseAlpha * 0.25 : baseAlpha;
    return {
      id: `${PICK_PREFIX}${event.stableId}`,
      geometry: {
        kind: 'ellipse',
        center: { lon: event.lon, lat: event.lat },
        semiMajor: radius,
        semiMinor: radius,
      },
      fill: [r, g, b, fillAlpha],
      height: 'clampGround',
      clampTo: 'both',
    };
  }

  function markerItem(event, dimmed = false, highlighted = false) {
    const accent = highlighted
      ? SPOTLIGHT_MATCH_COLOR_CSS
      : depthHudAccent(event.depthKm);
    return {
      id: `${PICK_PREFIX}${event.stableId}`,
      pos: copyPoint(event.tip || event.basePos || event.position),
      image: microDotSvg({ fill: accent }),
      imageLod: {
        near: tacticalBadgeSvg({
          glyph: 'earthquake',
          accent,
          glyphColor: accent,
        }),
        switchPx: SPATIAL_FACILITY_LOD_SWITCH_PX,
      },
      size: [SPATIAL_FACILITY_MARKER_SIZE_PX, SPATIAL_FACILITY_MARKER_SIZE_PX],
      scale: 1,
      scaleByDistance: SPATIAL_FACILITY_SCALE_BY_DISTANCE,
      color: [1, 1, 1, dimmed ? 0.25 : 1],
      anchor: 'center',
      disableDepthTest: Number.POSITIVE_INFINITY,
      show: event.visible !== false,
    };
  }

  function stemItem(event, dimmed = false, highlighted = false) {
    const [r, g, b] = highlighted
      ? SPOTLIGHT_MATCH_RGBA
      : depthHudRgba(event.depthKm);
    const base = event.basePos || event.position;
    return {
      id: `${PICK_PREFIX}${event.stableId}`,
      positions: [copyPoint(base), copyPoint(event.tip || base)],
      widthPx: SPATIAL_STEM_WIDTH_PX,
      mode: '3d',
      style: {
        kind: 'solid',
        color: [r, g, b, dimmed ? EQ_STEM_ALPHA * 0.25 : EQ_STEM_ALPHA],
      },
      show: event.visible !== false && event.stemFlush !== true,
    };
  }

  function resolveEventGroundHeight(event, away, budget = null) {
    if (Number.isFinite(event._detHeight)) return event._detHeight;
    const cached = _groundHeights.get(groundHeightKey(event));
    if (Number.isFinite(cached)) {
      event._detHeight = cached;
      if (event._detPos && Math.abs(cached) > 0.5) {
        fromDegreesInto(event.lon, event.lat, cached, event._detPos);
      }
      return cached;
    }
    if (!groundHeight || !_viewer || away > 1_000_000 || !budget) return 0;
    if (budget.viewRect && !inGeoRect(budget.viewRect, event.lon, event.lat)) {
      return 0;
    }
    if (event._detHeightRetryAt > budget.now) return 0;
    if (budget.left <= 0) {
      budget.deferred = true;
      return 0;
    }
    budget.left -= 1;
    try {
      const sampled = groundHeight(_viewer, event.lon, event.lat);
      if (Number.isFinite(sampled) && sampled >= -500 && sampled <= 9000) {
        event._detHeight = sampled;
        event._detHeightMisses = 0;
        event._detHeightRetryAt = 0;
        _groundHeights.set(groundHeightKey(event), sampled);
        if (event._detPos && Math.abs(sampled) > 0.5) {
          fromDegreesInto(event.lon, event.lat, sampled, event._detPos);
        }
        return sampled;
      }
    } catch {
      // Fall back to ellipsoid height 0 while terrain is unavailable.
    }
    const misses = (event._detHeightMisses ?? 0) + 1;
    event._detHeightMisses = misses;
    event._detHeightRetryAt =
      budget.now +
      Math.min(
        STEM_HEIGHT_RETRY_MAX_MS,
        STEM_HEIGHT_RETRY_BASE_MS * 2 ** (misses - 1),
      );
    return 0;
  }

  function sizeEventStem(event, pose, canvasHeight, budget = null) {
    const base = (event.basePos ??= copyPoint(event.position));
    const tip = (event.tip ??= copyPoint(base));
    if (!pose?.position) {
      const baseHeightM = Number.isFinite(event._detHeight)
        ? event._detHeight
        : 0;
      fromDegreesInto(event.lon, event.lat, baseHeightM, _scratchBase);
      const changed =
        event.stemFlush !== true ||
        distanceSquared(base, _scratchBase) > EQ_STEM_TIP_EPSILON_SQ;
      event.stemFlush = true;
      Object.assign(base, _scratchBase);
      Object.assign(tip, _scratchBase);
      return changed;
    }
    const away = Math.sqrt(distanceSquared(pose.position, base));
    const baseHeightM = resolveEventGroundHeight(event, away, budget);
    fromDegreesInto(event.lon, event.lat, baseHeightM, _scratchBase);
    const metrics = attenuatedStemMetrics(
      away,
      wideFov(pose),
      canvasHeight,
      stemConfig ?? undefined,
    );
    fromDegreesInto(
      event.lon,
      event.lat,
      baseHeightM + metrics.heightM,
      _scratchTip,
    );
    const flushChanged = event.stemFlush !== metrics.flush;
    const baseChanged =
      distanceSquared(base, _scratchBase) > EQ_STEM_TIP_EPSILON_SQ;
    if (
      !flushChanged &&
      !baseChanged &&
      distanceSquared(tip, _scratchTip) <= EQ_STEM_TIP_EPSILON_SQ
    ) {
      return false;
    }
    event.stemFlush = metrics.flush;
    Object.assign(base, _scratchBase);
    Object.assign(tip, _scratchTip);
    return true;
  }

  function refreshStemsForCurrentPose({ force = false } = {}) {
    if (!_enabled || !_viewer || !_events.length || (!_stems && !_markers))
      return;
    syncGroundSurfaceVersion();
    const camera = findCamera(_viewer);
    const pose = camera?.pose?.();
    if (!pose?.position) return;
    const canvasHeight = canvasOf(_viewer)?.clientHeight || 1080;
    const budget = {
      left: STEM_HEIGHT_BUDGET,
      now: performance.now(),
      viewRect: camera?.viewRectangle?.() ?? null,
      deferred: false,
    };
    const changedStems = [];
    const changedMarkers = [];
    let anyFlushTransition = false;
    // Prioritize the selected quake so its stem resolves immediately within budget.
    const selected = _selectedId ? _eventById.get(_selectedId) : null;
    if (selected?.visible) {
      const wasFlush = selected.stemFlush === true;
      if (sizeEventStem(selected, pose, canvasHeight, budget) || force) {
        if ((selected.stemFlush === true) !== wasFlush)
          anyFlushTransition = true;
        if (!selected.stemFlush) {
          changedStems.push(
            stemItem(selected, selected.dimmed, selected.highlighted),
          );
        }
        changedMarkers.push(
          markerItem(selected, selected.dimmed, selected.highlighted),
        );
      }
    }
    for (let i = 0; i < _events.length; i += 1) {
      const event = _events[i];
      if (!event.visible || event === selected) continue;
      const wasFlush = event.stemFlush === true;
      if (sizeEventStem(event, pose, canvasHeight, budget) || force) {
        if ((event.stemFlush === true) !== wasFlush) anyFlushTransition = true;
        if (!event.stemFlush) {
          changedStems.push(stemItem(event, event.dimmed, event.highlighted));
        }
        changedMarkers.push(markerItem(event, event.dimmed, event.highlighted));
      }
    }
    if (budget.deferred) scheduleStemHeightDrain();
    Object.assign(_lastStemCameraPos, copyPoint(pose.position));
    _hasStemCameraPos = true;
    if (anyFlushTransition || force) {
      const activeStems = [];
      for (let i = 0; i < _events.length; i += 1) {
        const event = _events[i];
        if (event.visible && !event.stemFlush) {
          activeStems.push(stemItem(event, event.dimmed, event.highlighted));
        }
      }
      _stems?.set?.(activeStems);
    } else if (changedStems.length) {
      _stems?.upsert?.(changedStems);
    }
    if (changedMarkers.length) {
      _markers?.upsert?.(changedMarkers);
    }
  }

  function detachStemListeners() {
    clearStemHeightTimer();
    _stemMoveEndRemover?.();
    _stemMoveEndRemover = null;
    _stemPreRenderRemover?.();
    _stemPreRenderRemover = null;
    _hasStemCameraPos = false;
    _lastStemWalkMs = Number.NEGATIVE_INFINITY;
    _lastStemProbeMs = Number.NEGATIVE_INFINITY;
  }

  function syncStemListeners() {
    if (!_enabled || !_viewer || !_events.length || (!_stems && !_markers)) {
      detachStemListeners();
      return;
    }
    if (!_stemMoveEndRemover) {
      _stemMoveEndRemover =
        findCamera(_viewer)?.on?.('moveEnd', () => {
          if (!_enabled || !_events.length) return;
          _lastStemWalkMs = Number.NEGATIVE_INFINITY;
          _lastStemProbeMs = performance.now();
          refreshStemsForCurrentPose();
        }) ?? null;
    }
    if (!_stemPreRenderRemover) {
      _stemPreRenderRemover =
        findFrame(_viewer)?.on?.('preRender', () => {
          if (!_enabled || !_events.length) return;
          const now = performance.now();
          if (now - _lastStemWalkMs < EQ_STEM_MOTION_WALK_MS) return;
          _lastStemWalkMs = now;
          const pose = findCamera(_viewer)?.pose?.();
          if (!pose?.position) return;
          if (!_hasStemCameraPos) {
            refreshStemsForCurrentPose();
            _lastStemProbeMs = now;
            return;
          }
          const probe = shouldRecomputeInfraLod({
            nowMs: now,
            lastProbeMs: _lastStemProbeMs,
            movedSqM: distanceSquared(pose.position, _lastStemCameraPos),
            cameraHeightM: pose.height,
          });
          _lastStemProbeMs = probe.lastProbeMs;
          if (probe.recompute) refreshStemsForCurrentPose();
        }) ?? null;
    }
  }

  function rebuildDisplay() {
    if (!_discs) return;
    const spotlightTargeted = layerMatchesSpotlightTarget(EARTHQUAKES_LAYER_ID);
    const spotlightDims = hasLayerSpotlight(EARTHQUAKES_LAYER_ID);
    if (spotlightTargeted) beginSpotlightReconcile(EARTHQUAKES_LAYER_ID);

    syncGroundSurfaceVersion();
    const camera = _viewer ? findCamera(_viewer) : null;
    const pose = camera?.pose?.() ?? null;
    const canvasHeight = _viewer
      ? canvasOf(_viewer)?.clientHeight || 1080
      : 1080;
    const budget = pose?.position
      ? {
          left: STEM_HEIGHT_BUDGET,
          now: performance.now(),
          viewRect: camera?.viewRectangle?.() ?? null,
          deferred: false,
        }
      : null;
    const nextDiscs = [];
    const nextStems = [];
    const nextMarkers = [];
    const overlayEntries = [];
    const selected = _selectedId ? _eventById.get(_selectedId) : null;
    if (selected && budget) {
      sizeEventStem(selected, pose, canvasHeight, budget);
    }
    for (let i = 0; i < _events.length; i += 1) {
      const event = _events[i];
      const id = event.stableId;
      const isSelected = id === _selectedId;
      if (spotlightTargeted) spotlightVisit(EARTHQUAKES_LAYER_ID, id, event);
      if (!isSelected && isSpotlightHidden(EARTHQUAKES_LAYER_ID, id, event)) {
        event.visible = false;
        continue;
      }
      const highlighted =
        !isSelected && isSpotlightHighlighted(EARTHQUAKES_LAYER_ID, id, event);
      const dimmed =
        spotlightDims &&
        !isSelected &&
        !isSpotlightMatch(EARTHQUAKES_LAYER_ID, id, event);
      event.visible = true;
      event.highlighted = highlighted;
      event.dimmed = dimmed;
      if (event !== selected || !budget) {
        sizeEventStem(event, pose, canvasHeight, budget);
      }
      nextDiscs.push(
        discItem(event, Boolean(ripples) && isSelected, dimmed, highlighted),
      );
      if (!event.stemFlush) {
        nextStems.push(stemItem(event, dimmed, highlighted));
      }
      nextMarkers.push(markerItem(event, dimmed, highlighted));
      const label = createEarthquakeOverlayEntry({
        id,
        position: event.tip,
        magnitude: event.mag,
        accent: highlighted
          ? SPOTLIGHT_MATCH_COLOR_CSS
          : depthHudAccent(event.depthKm),
        cardStyle,
      });
      if (highlighted) label.emphasis = 'spotlight';
      if (dimmed) label.sourceAlpha = 0.25;
      if (canSelect()) {
        label.interactive = true;
        label.accessibilityLabel = earthquakeZoomLabel(
          { mag: event.mag, place: event.place },
          text,
        );
        label.activate = () => selectAndFocus(id);
      }
      overlayEntries.push(label);
    }
    if (spotlightTargeted) endSpotlightReconcile(EARTHQUAKES_LAYER_ID);

    // Bigger quakes first, so a small quake inside a big one's disc is
    // drawn, and picked, on top of it.
    nextDiscs.sort((a, b) => b.geometry.semiMajor - a.geometry.semiMajor);
    _discs.set(nextDiscs);
    _stems?.set?.(nextStems);
    _markers?.set?.(nextMarkers);
    if (budget?.deferred) scheduleStemHeightDrain();
    if (pose?.position) {
      Object.assign(_lastStemCameraPos, copyPoint(pose.position));
      _hasStemCameraPos = true;
    }
    syncStemListeners();
    if (_enabled) {
      overlayHost.setEntries(
        EARTHQUAKE_OVERLAY_SOURCE_ID,
        selectEarthquakeOverlayCohort(overlayEntries),
        {
          cohortLimit: EARTHQUAKE_OVERLAY_COHORT_LIMIT,
          collisionCapacity: EARTHQUAKE_OVERLAY_COLLISION_CAPACITY,
          moving: false,
        },
      );
    }
  }

  /** Fade one disc's flat fill (and restore the one faded before). */
  function fadeDisc(stableId) {
    if (!_discs) return;
    const next = _eventById.get(stableId);
    if (layerMatchesSpotlightTarget(EARTHQUAKES_LAYER_ID)) {
      _fadedDiscId = ripples && next ? stableId : null;
      rebuildDisplay();
      return;
    }
    if (!ripples || _fadedDiscId === stableId) return;
    const changed = [];
    const before = _eventById.get(_fadedDiscId);
    if (before) changed.push(discItem(before, false));
    if (next) changed.push(discItem(next, true));
    _fadedDiscId = next ? stableId : null;
    if (changed.length) _discs.upsert(changed);
  }

  /** The drawn event a pick id names, or null. */
  function eventOfPickId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    return _eventById.get(pickId.slice(PICK_PREFIX.length)) ?? null;
  }

  /** Context rows use the stable event ID; globe picks use the prefixed ID. */
  function contextEvent(id) {
    const key = String(id ?? '');
    return _eventById.get(key) ?? eventOfPickId(key);
  }

  /** The analyst record of an event, keyed by its stable id. */
  function contextRecord(event) {
    const record = mapAnalystRecord({ ...event, usgsId: event.stableId });
    // The card's lead: the class words (English keys the card translates),
    // the depth band's colour and the USGS page.
    Object.defineProperty(record, 'presentation', {
      enumerable: false,
      value: {
        severity: Number.isFinite(record.magnitude)
          ? earthquakeSeverityName(record.magnitude)
          : '',
        depthBand: Number.isFinite(record.depthKm)
          ? earthquakeDepthBandName(record.depthKm)
          : '',
        depthColor: Number.isFinite(record.depthKm)
          ? depthAccent(record.depthKm)
          : '',
        link: earthquakeEventLink(event.usgsId ?? event.stableId),
      },
    });
    return record;
  }

  /** The drawn event a click's draw hit is on: an item of this layer's sets. */
  function pickedEvent(hit) {
    if (!hit || hit.surface || !_discs) return null;
    if (hit.set !== _discs.id && hit.set !== _markers?.id) return null;
    return eventOfPickId(hit.id);
  }

  /**
   * Show the selected quake's card, context and contours. `user`: a click or
   * a label's activation, which claims the shared selection and runs the
   * contours again; a feed refresh only brings them up to date, so it never
   * takes back a selection made since, nor restarts the animation.
   */
  function publishCard({ user = false } = {}) {
    const event = _selectedId ? _eventById.get(_selectedId) : null;
    if (!_enabled || !event) {
      // A refresh that no longer carries the selected quake evicts it, as
      // other feeds report; anything else is a deliberate clear.
      clearSelection({ evicted: _enabled && Boolean(_selectedId) && !user });
      return;
    }
    const { title, details, link, accessibilityLabel } = describeEarthquake(
      event,
      { ...text, canOpen: Boolean(openExternal) },
    );
    _selectedLink = link && openExternal ? link : null;
    const card = selectedCard({
      id: `earthquake-card:${event.stableId}`,
      // Always hit-testable (the host only hit-tests interactive entries),
      // so a click on a card with no link keeps it rather than falling
      // through to the ground under it and clearing the selection.
      interactive: true,
      title,
      details,
      accent: depthAccent(event.depthKm),
      position: fromDegrees(event.lon, event.lat),
    });
    if (_selectedLink) {
      const target = _selectedLink;
      card.accessibilityLabel = accessibilityLabel;
      card.activate = () => {
        openExternal(target);
        return true;
      };
    } else if (focus?.requestWorldFocus) {
      // No source to open: the card's keyboard action flies to its quake,
      // as a fire card's focuses its fire, so it stays in the action list.
      const stableId = event.stableId;
      card.accessibilityLabel = accessibilityLabel;
      card.activate = () => selectAndFocus(stableId);
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      EARTHQUAKE_CARD_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(EARTHQUAKE_CARD_SOURCE_ID, true);
    publishContext(event, user);
    fadeDisc(event.stableId);
    let heightM = null;
    try {
      heightM = groundHeight?.(_viewer, event.lon, event.lat) ?? null;
    } catch {
      heightM = null;
    }
    ripples?.show?.(
      {
        id: event.stableId,
        lon: event.lon,
        lat: event.lat,
        heightM: Number.isFinite(heightM) ? heightM : 0,
        // Read again as the ground loads: a label's fly-to starts far away.
        heightAt: groundHeight
          ? () => groundHeight(_viewer, event.lon, event.lat)
          : null,
        radiusM: earthquakeDiscRadiusM(event.mag),
        color: depthAccent(event.depthKm),
      },
      { restart: user },
    );
  }

  /**
   * Select the event in the shared context store, so "what's selected"
   * (voice, the Cockpit) answers with it, as a clicked fire does.
   */
  function publishContext(event, select) {
    if (!context) return;
    const id = `${PICK_PREFIX}${event.stableId}`;
    try {
      if (_contextId && _contextId !== id)
        context.getContextStore().entities.delete(_contextId);
      const carrier = { show: true };
      context.registerEntityContext(carrier, {
        id,
        layerId: EARTHQUAKES_LAYER_ID,
        layerName: layer.name,
        source: 'USGS',
        // Hidden with the layer: the context store reads its `show`.
        dataSource: _discs,
        targetPosition: fromDegrees(event.lon, event.lat),
        // i18n-ignore: English entity label, as the analyst records are
        label: `Earthquake · ${earthquakeMarkLabel(event)}`,
        latitude: event.lat,
        longitude: event.lon,
        properties: {
          magnitude: event.mag,
          depthKm: event.depthKm ?? null,
          place: event.place ?? null,
          time: Number.isFinite(event.time)
            ? new Date(event.time).toISOString()
            : null,
          usgsId: event.usgsId ?? null,
        },
      });
      _contextId = id;
      if (select) context.selectEntityContext(carrier);
    } catch {
      // No context store (no window): the card still shows.
    }
  }

  function clearContext({ evicted = false } = {}) {
    if (!context || !_contextId) return;
    try {
      context.clearSelectedEntityContextForLayer(EARTHQUAKES_LAYER_ID, {
        evicted,
      });
      context.getContextStore().entities.delete(_contextId);
    } catch {
      // store unavailable: nothing to clean
    }
    _contextId = null;
  }

  function clearSelection({ evicted = false } = {}) {
    const had = _selectedId || _selectedCardId;
    _selectedId = null;
    _selectedCardId = null;
    _selectedLink = null;
    clearContext({ evicted });
    ripples?.hide?.();
    fadeDisc(null);
    if (had)
      overlayHost.setEntries(
        EARTHQUAKE_CARD_SOURCE_ID,
        [],
        SELECTED_CARD_SOURCE_OPTIONS,
      );
  }

  function installClickHandler() {
    if (!canSelect() || _clickHandler || !_viewer) return;
    // Deliberately NOT registered in the pick-ownership registry, like drone
    // airspace and fire perimeters: siblings yield to owned picks before
    // their own card hit-tests and treat an owned pick as not empty space,
    // so claiming these large discs would make their cards inert and their
    // selections stick anywhere over a quake. Unowned, a disc reads as
    // empty space to them; this handler finds its own discs by draw set.
    // A viewer with no renderer input bound takes no clicks.
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (!_enabled || (pointer && !pointer.isPointerFree())) return;
      // A pan that ends near where it began still raises a click. As for the
      // tracking layers and Context, a press that travelled is a drag, not a
      // pick; opening the source and clearing also need a short press.
      if (!isTrackingSelectionGesture(click.gesture)) return;
      const clean = isTrackingClickGesture(click.gesture);
      // The card or label painted on top takes the click, read once per
      // click so every layer agrees: another layer's is that layer's click
      // (the disc under it is background), and ours acts whatever is drawn
      // under it.
      const top = picking.clickCard(click);
      if (top?.sourceId === EARTHQUAKE_CARD_SOURCE_ID) {
        // The card's action, as its keyboard action: open the source, or
        // with none, fly to the quake.
        if (top.entryId !== _selectedCardId) return;
        if (_selectedLink) {
          if (clean) openExternal(_selectedLink);
        } else if (focus?.requestWorldFocus && _selectedId)
          selectAndFocus(_selectedId);
        return;
      }
      // A magnitude label is what a far view (the whole globe) can click:
      // it selects the quake and flies to it.
      if (top?.sourceId === EARTHQUAKE_OVERLAY_SOURCE_ID) {
        if (_eventById.has(top.entryId)) selectAndFocus(top.entryId);
        return;
      }
      if (top) return;
      // Another layer's pick (an aircraft, a camera, a flight trail) is not
      // empty space and not this layer's: leave the selection alone.
      const hit = click.hit;
      const pickId = picking.resolvePickId(hit);
      if (pickId && picking.isOwnedByOtherLayer(EARTHQUAKES_LAYER_ID, pickId))
        return;
      const event = pickedEvent(hit);
      if (event) {
        _selectedId = event.stableId;
        publishCard({ user: true });
        return;
      }
      if (clean) clearSelection();
    });
  }

  /** Select a drawn quake and show its card. The caller can own the flight. */
  function selectAndFocus(stableId, { center = true } = {}) {
    const event = _eventById.get(stableId);
    if (!_enabled || !event) return false;
    _selectedId = stableId;
    publishCard({ user: true });
    if (!center) return true;
    focus?.requestWorldFocus?.({
      kind: 'earthquake',
      id: `${PICK_PREFIX}${stableId}`,
      label: earthquakeMagnitudeTitle(event.mag),
      position: fromDegrees(event.lon, event.lat),
      // The whole disc in view: the framing's range fits an M6 disc, so only
      // a larger one asks for its own range (the framing stays the floor).
      radiusM: earthquakeDiscRadiusM(event.mag),
      rangeM:
        event.mag > 6
          ? earthquakeDiscRadiusM(event.mag) * EARTHQUAKE_FOCUS_RANGE_PER_RADIUS
          : undefined,
    });
    return true;
  }

  function removeClickHandler() {
    _clickHandler?.();
    _clickHandler = null;
  }

  const layer = {
    id: 'earthquakes',
    name: 'Earthquakes (24h)',
    icon: '🌋',
    /** The row's swatch: the depth bands' colours, shallow to deep. */
    getMapSwatch: earthquakeDepthSwatch,
    source: 'USGS',
    updateInterval: 60000,

    init(viewer) {
      if (_viewer) throw new Error('Earthquake layer is already initialized');
      const draw = drawOf(viewer);
      const idNum = ++instances;
      const eqOrder = spriteDrawOrder('earthquakes');
      _discs = draw.shapes({
        id: `${EARTHQUAKE_DISC_SET_ID}:${idNum}`,
        show: false,
      });
      _stems =
        draw.lines?.({
          id: `${EARTHQUAKE_DISC_SET_ID}:${idNum}:stems`,
          show: false,
          drawOrder: eqOrder,
        }) ?? null;
      _markers =
        draw.icons?.({
          id: `${EARTHQUAKE_DISC_SET_ID}:${idNum}:markers`,
          show: false,
          horizonCull: true,
          drawOrder: eqOrder,
        }) ?? null;
      _viewer = viewer;
      // While on, the strong quakes are marks on the world clock's timeline.
      // Registered once; off, the layer has no time to show.
      _uncover = worldClock.register({ id: 'earthquakes', coverage });
      overlayHost.setVisible(EARTHQUAKE_OVERLAY_SOURCE_ID, false);
      console.log('[Data:Earthquakes] Initialized');
    },

    enable(viewer) {
      _enabled = true;
      // No continuous-render hold: discs are static geometry, and attenuated
      // stems refresh only on camera settle or throttled in-flight poses.
      if (_discs) _discs.show = true;
      if (_stems) _stems.show = true;
      if (_markers) _markers.show = true;
      overlayHost.setVisible(EARTHQUAKE_OVERLAY_SOURCE_ID, true);
      installClickHandler();
      if (!_spotlightUnsub) {
        _spotlightUnsub = subscribeSpotlight(() => {
          if (_enabled && _events.length > 0) rebuildDisplay();
        });
      }
      if (_events.length > 0) rebuildDisplay();
      coverageChanged();
    },

    disable(viewer) {
      _request?.abort();
      _request = null;
      _enabled = false;
      detachStemListeners();
      if (_spotlightUnsub) {
        _spotlightUnsub();
        _spotlightUnsub = null;
      }
      clearSpotlightLayerCount(EARTHQUAKES_LAYER_ID);
      if (_discs) _discs.show = false;
      if (_stems) _stems.show = false;
      if (_markers) _markers.show = false;
      removeClickHandler();
      clearSelection();
      overlayHost.clearSource(EARTHQUAKE_CARD_SOURCE_ID);
      overlayHost.setVisible(EARTHQUAKE_CARD_SOURCE_ID, false);
      overlayHost.clearSource(EARTHQUAKE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(EARTHQUAKE_OVERLAY_SOURCE_ID, false);
      coverageChanged();
    },

    /**
     * Reclaim cached earthquake events and GPU draw-set buffers while the
     * layer is disabled, keeping the draw-set handles alive for clean re-enable.
     */
    releaseMemory() {
      if (_enabled) return false;
      _discs?.clear?.();
      _stems?.clear?.();
      _markers?.clear?.();
      _events = [];
      _eventsByMag = [];
      _detectResult.length = 0;
      _detectPool.length = 0;
      _eventById = new Map();
      _marksKey = null;
      _count = 0;
      _lastUpdate = null;
      return true;
    },

    async update(viewer) {
      if (!_enabled || !_discs) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const rows = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;

        const nextEvents = [];
        let count = 0;

        for (const {
          stableId,
          usgsId,
          lon,
          lat,
          depthKm,
          mag,
          place,
          time,
        } of rows) {
          count++;
          const position = fromDegrees(lon, lat);
          nextEvents.push({
            stableId: String(stableId),
            usgsId,
            mag,
            place,
            time,
            depthKm,
            lon,
            lat,
            position,
          });
        }

        _events = nextEvents;
        _eventsByMag = nextEvents
          .slice()
          .sort((a, b) => (b.mag || 0) - (a.mag || 0));
        _eventById = new Map(
          nextEvents.map((event) => [event.stableId, event]),
        );
        _fadedDiscId =
          ripples && _eventById.has(_selectedId) ? _selectedId : null;
        rebuildDisplay();
        // A selected quake still in the feed keeps its card, refreshed; one
        // that left the 24 h window loses it.
        if (_selectedId) publishCard();
        coverageChanged();

        _count = count;
        _lastUpdate = Date.now();
        _lastError = null;
        console.log(`[Data:Earthquakes] Updated: ${_count} events (M2.5+)`);
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:Earthquakes] Fetch error:', e);
        _lastError = e?.message || msg('Earthquake source unavailable');
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy(viewer = _viewer) {
      _request?.abort();
      _request = null;
      if (_spotlightUnsub) {
        _spotlightUnsub();
        _spotlightUnsub = null;
      }
      clearSpotlightLayerCount(EARTHQUAKES_LAYER_ID);
      detachStemListeners();
      removeClickHandler();
      clearSelection();
      ripples?.dispose?.();
      _viewer = null;
      _enabled = false;
      overlayHost.clearSource(EARTHQUAKE_CARD_SOURCE_ID);
      overlayHost.setVisible(EARTHQUAKE_CARD_SOURCE_ID, false);
      overlayHost.clearSource(EARTHQUAKE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(EARTHQUAKE_OVERLAY_SOURCE_ID, false);
      _discs?.dispose();
      _discs = null;
      _stems?.dispose?.();
      _stems = null;
      _markers?.dispose?.();
      _markers = null;
      _events = [];
      _eventsByMag = [];
      _detectResult.length = 0;
      _eventById = new Map();
      _groundHeights.clear();
      _groundSurfaceVersion = undefined;
      _uncover?.();
      _uncover = null;
      _marksKey = null;
      _count = 0;
      _lastUpdate = null;
      _lastError = null;
    },

    /** Select a quake by its Context record ID or its drawn pick ID. */
    pickById(id, options) {
      const event = contextEvent(id);
      return event ? selectAndFocus(event.stableId, options) : false;
    },

    isSelected(id) {
      const event = contextEvent(id);
      return Boolean(event && event.stableId === _selectedId);
    },

    clearSelection,

    getContextRecord(id) {
      const event = _enabled ? contextEvent(id) : null;
      return event ? contextRecord(event) : null;
    },

    /** Its analyst records are every quake the feed holds, for the nearest beyond the view. */
    listsSeen: true,

    /**
     * Snapshot the layer's in-memory earthquake records as plain JSON-safe
     * objects for the analyst query engine. On-demand only (called at most
     * once per spoken query) — zero per-frame cost, no listeners, no caching.
     * Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000] - Maximum records to return (truncation).
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!_discs || !_enabled || !_events.length) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      return _events.slice(0, limit).map(contextRecord);
    },

    /**
     * Detection-overlay seam: returns pooled seismic records sorted strongest
     * magnitude first, coordinated with the earthquake overlay labels so
     * detection brackets never double-label a quake label or selected card.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = {}) {
      _detectResult.length = 0;
      if (!_enabled || !_eventsByMag.length) return _detectResult;
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : _eventsByMag.length;
      const limit = Math.min(_eventsByMag.length, maxCount);
      const now = Date.now();
      const camera = _viewer ? findCamera(_viewer) : null;
      const pose = camera?.pose?.() ?? null;
      const camHeight = pose?.height ?? null;
      const allowHeightSample = !(
        Number.isFinite(camHeight) && camHeight > EQ_HEIGHT_SAMPLE_MAX_CAM_ALT_M
      );
      // Heights are read only under quakes in view: a read elsewhere draws
      // tiles the view does not show, on every frame it misses. The view's
      // bounds are asked when a quake needs a height, and again only once
      // the camera has moved.
      let inView;
      const viewNow = () => {
        let moved = !_viewRectPose || !pose;
        if (!moved)
          for (const key of VIEW_POSE_KEYS)
            if (_viewRectPose[key] !== pose[key]) {
              moved = true;
              break;
            }
        if (moved) {
          _viewRect = camera?.viewRectangle?.() ?? null;
          if (pose) {
            _viewRectPose ??= {};
            for (const key of VIEW_POSE_KEYS) _viewRectPose[key] = pose[key];
          } else _viewRectPose = null;
        }
        return _viewRect;
      };
      const heights =
        !groundHeight && allowHeightSample && _viewer
          ? heightsOf(_viewer)
          : null;
      const canQuery = heights !== null;
      let heightSamplesLeft = allowHeightSample
        ? groundHeight || canQuery
          ? 4
          : 0
        : 0;
      for (let i = 0; i < limit; i++) {
        const event = _eventsByMag[i];
        const mag = Number(event.mag) || 0;
        if (!event._detPos) {
          const cached = Number.isFinite(event._detHeight)
            ? event._detHeight
            : (_groundHeights.get(groundHeightKey(event)) ?? null);
          event._detPos = fromDegrees(event.lon, event.lat, cached ?? 0);
          event._detHeight = cached;
          event._detHeightMisses ??= 0;
          event._detHeightRetryAt ??= 0;
        }
        // Sample ground height only while unresolved and below 1,000 km
        // altitude; once resolved, cache it forever. After two consecutive
        // misses (off-screen/far-side/unloaded tile), back off per event so
        // synchronous terrain raycasts never stall every detection solve frame.
        if (
          event._detHeight === null &&
          heightSamplesLeft > 0 &&
          !(event._detHeightRetryAt > now) &&
          inGeoRect(
            inView === undefined ? (inView = viewNow()) : inView,
            event.lon,
            event.lat,
          )
        ) {
          heightSamplesLeft--;
          let h = null;
          if (groundHeight) {
            try {
              const sampled = groundHeight(_viewer, event.lon, event.lat);
              if (
                Number.isFinite(sampled) &&
                sampled >= -500 &&
                sampled <= 9000
              ) {
                h = sampled;
              }
            } catch {
              // ignore height query failure
            }
          } else if (canQuery) {
            _heightQueryPoint.lon = event.lon;
            _heightQueryPoint.lat = event.lat;
            try {
              let sampled = heights.now(_heightQueryPoint, EQ_HEIGHT_OPTS);
              if (
                !(
                  Number.isFinite(sampled) &&
                  sampled >= -500 &&
                  sampled <= 9000
                ) &&
                heightSamplesLeft > 0
              ) {
                heightSamplesLeft--;
                sampled = heights.now(
                  _heightQueryPoint,
                  EQ_HEIGHT_TERRAIN_OPTS,
                );
              }
              if (
                Number.isFinite(sampled) &&
                sampled >= -500 &&
                sampled <= 9000
              ) {
                h = sampled;
              }
            } catch {
              // ignore height query failure
            }
          }
          if (h !== null) {
            if (Math.abs(h) > 0.5) {
              fromDegreesInto(event.lon, event.lat, h, event._detPos);
            }
            event._detHeight = h;
            event._detHeightMisses = 0;
            event._detHeightRetryAt = 0;
          } else {
            event._detHeightMisses = (event._detHeightMisses || 0) + 1;
            if (event._detHeightMisses >= 2) {
              event._detHeightRetryAt = now + EQ_HEIGHT_RETRY_MS;
            }
          }
        }
        if (event._detId === undefined) {
          event._detId = `M${mag.toFixed(1)}`;
          event._detDepthText = Number.isFinite(event.depthKm)
            ? `${Math.max(0, Math.round(event.depthKm))}KM`
            : '';
          event._detAgeBucket = Number.NaN;
          event._detMetric = event._detDepthText;
        }
        let olderThanDay = false;
        let ageBucket = -1;
        if (Number.isFinite(event.time)) {
          const ageMs = Math.max(0, now - event.time);
          olderThanDay = ageMs > 86_400_000;
          const ageHours = ageMs / 3_600_000;
          if (ageHours < 1) ageBucket = 0;
          else if (ageHours < 48) ageBucket = Math.round(ageHours);
          else ageBucket = 1000 + Math.round(ageHours / 24);
        }
        if (event._detAgeBucket !== ageBucket) {
          event._detAgeBucket = ageBucket;
          let ageText = '';
          if (ageBucket === 0) ageText = '<1H';
          else if (ageBucket > 0 && ageBucket < 1000) ageText = `${ageBucket}H`;
          else if (ageBucket >= 1000) ageText = `${ageBucket - 1000}D`;
          event._detMetric =
            event._detDepthText && ageText
              ? `${event._detDepthText} · ${ageText}`
              : event._detDepthText || ageText;
        }
        let salience = mag >= 6.5 ? 3 : mag >= 5.5 ? 2 : mag >= 4.5 ? 1 : 0;
        if (olderThanDay && salience > 0) salience -= 1;
        let entry = _detectPool[i];
        if (!entry) {
          entry = {
            sourceId: '',
            position: null,
            lat: 0,
            lon: 0,
            id: '',
            metric: '',
            type: 'QUAKE',
            tier: 'seismic',
            mag: 0,
            magnitude: 0,
            salience: 0,
            cardSourceId: EARTHQUAKE_OVERLAY_SOURCE_ID,
            cardEntryId: '',
            skipLabel: false,
          };
          _detectPool[i] = entry;
        }
        entry.sourceId = event.stableId;
        entry.position = event._detPos;
        entry.lat = event.lat;
        entry.lon = event.lon;
        entry.id = event._detId;
        entry.metric = event._detMetric;
        entry.type = 'QUAKE';
        entry.tier = 'seismic';
        entry.mag = mag;
        entry.magnitude = mag;
        entry.salience = salience;
        entry.cardSourceId = EARTHQUAKE_OVERLAY_SOURCE_ID;
        entry.cardEntryId = event.stableId;
        entry.skipLabel = event.stableId === _selectedId;
        _detectResult.push(entry);
      }
      return _detectResult;
    },

    getStats() {
      return {
        count: _count,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
