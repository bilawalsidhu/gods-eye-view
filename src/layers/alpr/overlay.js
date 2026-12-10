import {
  DEPTH_SAMPLE_MAX_DISTANCE_M,
  MAX_CANVAS_FRUSTUMS,
  MARKER_ICON_SIZE,
  OVERLAY_WEDGE_MAX_DISTANCE_M,
  SELECTED_MARKER_ICON_SIZE,
  MARKER_FLOOR_LIFT_M,
  REMEMBERED_SURFACE_ANSWERS,
  SURFACE_BELOW_FLOOR_M,
  SURFACE_ABOVE_FLOOR_M,
} from './policy.js';
import {
  MARKER_IMAGE,
  SELECTED_IMAGE,
  BRACKETS_IMAGE,
  directionWedgePositions,
  markerScale,
  paintDirectionWedge,
  validAlprGroundHeight,
  wedgeDistanceAlpha,
} from './visuals.js';
import {
  ALPR_ATLAS_SELECTED_WIDTH_PX,
  ALPR_ATLAS_WIDTH_PX,
  alprIconPosition,
  alprMarkers,
} from './markerState.js';
import { atlasUpAxis } from '../../data/atlasMarkers.js';
import { fromDegrees, toLonLatH } from '../../geo/index.js';
import { horizonFrom } from '../../geo/horizon.js';
import {
  cameraOf,
  canvasOf,
  findGlobe,
  findQuery,
  rendererOf,
} from '../../render/rendererOf.js';

const MAX_DEPTH_DIST_SQ = DEPTH_SAMPLE_MAX_DISTANCE_M ** 2;
const MAX_OVERLAY_DIST_SQ = OVERLAY_WEDGE_MAX_DISTANCE_M ** 2;
const FRUSTUM_PAD_PX = 60;
/**
 * How far up the local vertical (m) a stem's lean is measured to: at least
 * `STEM_PROBE_M`, and a fraction of the eye distance, so the probe projects
 * to many pixels even off centre in a rolled view (a fixed 20 m probe could
 * project under a pixel and fall into the dead zone).
 */
const STEM_PROBE_M = 20;
const STEM_PROBE_FRACTION = 0.05;
/** Projected leans shorter than this (px) count as straight down. */
const STEM_DEAD_ZONE_PX = 1e-3;
/** Each record's local vertical, computed once. */
const upAxes = new WeakMap();
/** The point up the vertical a lean is measured to, reused by every paint. */
const probe = { x: 0, y: 0, z: 0 };
/** Its projection, written in place by every paint. */
const probeTip = { x: 0, y: 0 };

/**
 * The screen rotation (radians, clockwise) that stands a stemmed sprite,
 * turned about its ground point, along the local vertical at `anchor`, as the
 * GPU icons' axis rotation does; 0 when the vertical projects to a point
 * (straight down).
 * @param {{project: function}} query The renderer's query port.
 * @param {{x: number, y: number, z: number}} anchor Ground anchor, ECEF.
 * @param {{x: number, y: number}} origin `anchor` on screen.
 * @param {{latitude: number, longitude: number}} record The camera.
 * @param {number} [distanceM] Eye-to-anchor distance (m), scaling the probe.
 * @returns {number} Rotation (radians).
 */
export function stemScreenAngle(query, anchor, origin, record, distanceM = 0) {
  let up = upAxes.get(record);
  if (!up) {
    up = atlasUpAxis(record.longitude, record.latitude);
    upAxes.set(record, up);
  }
  const reach = Math.max(
    STEM_PROBE_M,
    Number.isFinite(distanceM) ? distanceM * STEM_PROBE_FRACTION : 0,
  );
  probe.x = anchor.x + up.x * reach;
  probe.y = anchor.y + up.y * reach;
  probe.z = anchor.z + up.z * reach;
  const tip = query.project(probe, probeTip);
  if (!tip) return 0;
  const dx = tip.x - origin.x;
  const dy = tip.y - origin.y;
  if (dx * dx + dy * dy < STEM_DEAD_ZONE_PX * STEM_DEAD_ZONE_PX) return 0;
  return Math.atan2(dx, -dy);
}

/** True when `p` is a real non-origin ECEF camera position. */
export function validCameraEye(p) {
  return (
    Boolean(p) &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.z) &&
    p.x * p.x + p.y * p.y + p.z * p.z > 1
  );
}

/** Squared 3D ECEF distance in m². */
function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Whether `position` is within the close-in depth-sampling range from `pose`. */
export function isWithinDepthRange(pose, position) {
  if (!position || !validCameraEye(pose?.position)) return false;
  return distSq(pose.position, position) <= MAX_DEPTH_DIST_SQ;
}

/**
 * Height under a camera: its terrain, or a depth sample of the drawn surface
 * (a depth render that compiles shaders on first use and ignores the ALPR
 * icons). A miss means tiles are still streaming.
 */
export function heightUnder(state, record, against) {
  const query = findQuery(state.viewer);
  if (!query) return null;
  const point = { lon: record.longitude, lat: record.latitude };
  return against === 'terrain'
    ? query.sampleHeightNow(point, { against: 'terrain' })
    : query.sampleHeightNow(point, { exclude: [state.markers.icons?.id] });
}

const nextAnimationFrame = (step) =>
  typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(step)
    : setTimeout(step, 16);

const cancelNextAnimationFrame = (id) => {
  if (id == null) return;
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  else clearTimeout(id);
};

/** How long (ms) a badge eases from its provisional anchor to its checked one. */
const ANCHOR_REFINE_MS = 220;
/** A resolved neighbour's ground stands in for a camera's within this (degrees). */
const NEIGHBOUR_GROUND_DEGREES = 0.05;

// A sampling step waits at most this long for a frame: a panel whose host
// reports it hidden gets no animation frames, but is still drawn.
const SAMPLING_FALLBACK_MS = 250;

let lanes = 0;

/** Within `epsilon` on every axis. */
const near = (a, b, epsilon) =>
  Math.abs(a.x - b.x) <= epsilon &&
  Math.abs(a.y - b.y) <= epsilon &&
  Math.abs(a.z - b.z) <= epsilon;

function sameRecordIds(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false;
  return true;
}

/** Per-layer presentation on a caller-owned overlay; the icon set remains the fallback. */
export function createAlprOverlay({
  state,
  services,
  onSurfaceChange = () => {},
  requestFrame = nextAnimationFrame,
  cancelFrame = cancelNextAnimationFrame,
}) {
  let lane,
    removeMapListener,
    retryTimer,
    retryUntil = 0;
  let records = [],
    hits = [],
    images = [],
    destroyed = false,
    lastCamera = null,
    lastSelectedId = null,
    viewportWidth = 0,
    viewportHeight = 0,
    samplingStep = null,
    samplingFrameId = null,
    samplingTimer = null;
  /** The last resolved (not provisional) anchor's place and height. */
  let lastGround = null;
  /** A refining badge's screen offset from its checked anchor, per paint. */
  const refineFromPx = { x: 0, y: 0 };
  // Checked depth samples by camera id, with the height each placed its
  // badge at: they outlive the markers, which go when a camera leaves the
  // view or the layer is turned off.
  const surfaceAnswers = new Map();
  /** Cameras whose anchor sample missed: they wait for the others' turn. */
  const missed = new Set();
  const requestPaint = () => {
    if (!destroyed && state.enabled) lane?.requestPaint();
  };
  /**
   * The wedge colour an atlas presentation asks for (its accent, selected or
   * not: selection already paints the wedge brighter), or null for Core's.
   */
  function wedgeRgb() {
    return markers.atlasAccents?.accentRgb ?? null;
  }
  /** Hit targets reused across paints: `hits` holds the first `hitCount`. */
  const hitPool = [];
  /** Record a hit target, reusing a pooled one. */
  function pushHit(id, x, y, radius) {
    let hit = hitPool[hits.length];
    if (!hit) hitPool.push((hit = { id: '', x: 0, y: 0, radius: 0 }));
    hit.id = id;
    hit.x = x;
    hit.y = y;
    hit.radius = radius;
    hits.push(hit);
  }
  /** Painted entries reused across paints, and the list they are painted from. */
  const paintPool = [];
  const paintedList = [];
  /** Screen points written in place by every paint: a cull check, wedge corners. */
  const cullPoint = { x: 0, y: 0 };
  const wedgeLeft = { x: 0, y: 0 };
  const wedgeRight = { x: 0, y: 0 };
  /** Atlas badge image decode entries by sprite, loaded once each. */
  const atlasImages = new Map();
  /** Failed sprites seen during the current paint, evicted once the pass ends. */
  const failedAtlasSprites = new Set();
  /**
   * Look up a sprite's decode state: `{ image }` once loaded, `{ failed: true }`
   * if decode failed (kept visible to every camera in this paint pass and
   * evicted at the end of the pass so later paints can retry cleanly), or
   * `null` while still loading.
   */
  function atlasImageState(sprite, waiting) {
    let entry = atlasImages.get(sprite);
    if (!entry) {
      if (typeof Image === 'undefined') return null;
      const image = new Image();
      entry = { image, failed: false, waiting: Boolean(waiting) };
      image.onload = () => {
        if (atlasImages.get(sprite) !== entry) return;
        requestPaint();
      };
      image.onerror = () => {
        if (atlasImages.get(sprite) !== entry) return;
        entry.failed = true;
        if (entry.waiting) requestPaint();
        else atlasImages.delete(sprite);
      };
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        sprite.image.svg,
      )}`;
      atlasImages.set(sprite, entry);
    } else if (waiting) {
      entry.waiting = true;
    }
    if (entry.failed || (entry.image.complete && !entry.image.naturalWidth)) {
      failedAtlasSprites.add(sprite);
      return { failed: true };
    }
    return entry.image.complete && entry.image.naturalWidth
      ? { image: entry.image }
      : null;
  }
  /**
   * The atlas sprite last painted with its image loaded, plain and selected:
   * what a marker the canvas already draws keeps wearing while the sprite
   * its view asks for next is still loading.
   */
  const paintedAtlas = [null, null];
  /**
   * The atlas sprite and loaded image a marker paints: the view's own once
   * its image has loaded; until then, for a marker the canvas already owns,
   * the one painted last, so a cold sprite (the street badge on the first
   * descent) never hands the marker back to its icon for the frames its
   * image takes to load. On decode failure, returns null so the marker hands
   * back cleanly to its native icon rather than drawing a stale sprite.
   */
  function atlasPaint(sprite, selected, owned) {
    const state = atlasImageState(sprite, owned);
    const kind = selected ? 1 : 0;
    if (state?.image) {
      const painted = (paintedAtlas[kind] ??= {});
      painted.sprite = sprite;
      painted.image = state.image;
      return painted;
    }
    if (state?.failed) return null;
    return owned ? (paintedAtlas[kind] ?? paintedAtlas[0]) : null;
  }

  const markers = state.markers;

  function stopSampling() {
    clearTimeout(retryTimer);
    retryTimer = null;
    clearTimeout(samplingTimer);
    samplingTimer = null;
    if (samplingFrameId != null) {
      cancelFrame(samplingFrameId);
      samplingFrameId = null;
    }
    samplingStep = null;
    missed.clear();
  }

  function nativeVisible(carrier, visible) {
    if (!carrier) return;
    canvasOwned(carrier, !visible);
    setShown(carrier, visible);
  }

  /**
   * Swap a marker between its native look and a faint canvas pick target.
   * The faint icon stays under the canvas badge, at its anchor, so sibling
   * layer handlers recognize ALPR ownership instead of treating the click
   * as empty.
   */
  function canvasOwned(carrier, owned) {
    const marker = alprMarkers.write(carrier);
    if (Boolean(marker.canvasOwned) === owned) return;
    marker.canvasOwned = owned;
    markers.changed(carrier);
  }

  // Changed only on change: the icon is sent again only when it draws
  // differently.
  function setShown(carrier, visible) {
    const marker = alprMarkers.write(carrier);
    if ((marker.shown ?? true) === visible) return;
    marker.shown = visible;
    markers.changed(carrier);
  }

  function resetAnchors() {
    for (const carrier of markers.values()) {
      const marker = alprMarkers.write(carrier);
      const hadSurface = Boolean(marker.surfacePosition);
      marker.canvasPosition = null;
      marker.surfacePosition = null;
      marker.surfaceCheckedFor = null;
      marker.selectedSurfaceChecked = false;
      marker.selectedDepthMisses = 0;
      marker.wedge = null;
      marker.displayPosition = null;
      marker.sampledBeforeFloor = null;
      marker.provisional = false;
      marker.refineFrom = null;
      nativeVisible(carrier, true);
      if (hadSurface) markers.changed(carrier);
    }
    markers.flush();
    state.lastAnchorSampleAt = 0;
    retryUntil = Date.now() + 15000;
    if (records.length > 0) requestPaint();
  }

  function rememberSurface(record, sample, height) {
    surfaceAnswers.delete(record.id);
    surfaceAnswers.set(record.id, {
      latitude: record.latitude,
      longitude: record.longitude,
      sample,
      height,
    });
    if (surfaceAnswers.size > REMEMBERED_SURFACE_ANSWERS)
      surfaceAnswers.delete(surfaceAnswers.keys().next().value);
  }

  function canReadSurface() {
    return (
      Boolean(findQuery(state.viewer)) && (globeShown() || canSampleHeight())
    );
  }

  function viewportSize() {
    const canvas = canvasOf(state.viewer);
    const width = canvas?.clientWidth || canvas?.width || viewportWidth;
    const height = canvas?.clientHeight || canvas?.height || viewportHeight;
    return { width, height };
  }

  function placedPositionFor(record, carrier) {
    const pos = carrier ? alprIconPosition(carrier) : null;
    if (pos) return pos;
    const floor = floorHeightAt(record.latitude, record.longitude);
    return fromDegrees(record.longitude, record.latitude, floor ?? 0);
  }

  /**
   * Project `position` and reject points behind the horizon, behind the eye,
   * or outside the padded viewport rect. Uses `query.project` so off-centre
   * and orthographic frustums stay exact; with `out` the screen point is
   * written into it, so a paint allocates nothing.
   */
  function projectInFrustum(position, query, occluder, width, height, out) {
    if (occluder && !occluder.isPointVisible(position)) return null;
    if (!query) return null;
    const screen = query.project(position, out);
    if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y))
      return null;
    if (
      width > 0 &&
      height > 0 &&
      (screen.x < -FRUSTUM_PAD_PX ||
        screen.x > width + FRUSTUM_PAD_PX ||
        screen.y < -FRUSTUM_PAD_PX ||
        screen.y > height + FRUSTUM_PAD_PX)
    )
      return null;
    return screen;
  }

  /**
   * A cached, remembered, floor or terrain anchor (no depth sample). A camera
   * with none of those yet (a cold floor cell under photoreal tiles, where no
   * terrain is drawn) takes a provisional anchor, so its badge and direction
   * wedge draw at once, through a continuous orbit too: loaded terrain where
   * it answers, else the ground a resolved neighbour stands on, else the
   * ellipsoid. A provisional anchor takes the floor as soon as it resolves
   * and is depth-checked like any other once the camera is still. Where the
   * surface is not known photoreal tiles that can be depth-sampled there is
   * nothing to check it against, so the camera keeps its native badge (null).
   */
  function anchorFor(record, carrier) {
    const marker = alprMarkers.read(carrier);
    const cached = marker?.canvasPosition;
    if (cached && marker.sampledBeforeFloor == null && !marker.provisional)
      return cached;
    const floor = floorHeightAt(record.latitude, record.longitude);
    if (cached && marker.provisional)
      return floor === null
        ? cached
        : setAnchor(record, carrier, floor).canvasPosition;
    // A sample checked before the floor resolved meets its window once it does.
    if (cached)
      return floor === null
        ? cached
        : placeChecked(record, carrier, marker.sampledBeforeFloor, floor)
            .canvasPosition;
    const answer = surfaceAnswers.get(record.id);
    if (
      answer?.latitude === record.latitude &&
      answer.longitude === record.longitude
    )
      return placeChecked(record, carrier, answer.sample, floor, answer.height)
        .canvasPosition;
    // A floor-placed marker anchors where its native badge sits. A marker
    // still waiting for its floor reads the globe's terrain while the globe
    // is drawn (hidden under photoreal tiles, its height is not what shows),
    // or waits for a depth sample in sampleAnchors().
    let height = floor;
    if (height === null && globeShown()) {
      const terrain = heightUnder(state, record, 'terrain');
      if (validAlprGroundHeight(terrain))
        height = terrain + MARKER_FLOOR_LIFT_M;
    }
    if (height !== null)
      return setAnchor(record, carrier, height).canvasPosition;
    // Only under photoreal tiles a depth sample can check later: a scene
    // that cannot sample, or cannot say what it draws, keeps the native
    // badge, as before.
    if (globeVisible() !== false || !canSampleHeight()) return null;
    return setAnchor(record, carrier, provisionalHeight(record), true)
      .canvasPosition;
  }

  /**
   * Where a camera with no floor yet stands for now: loaded terrain, else a
   * resolved neighbour's ground, else the ellipsoid (each with the marker's
   * lift). No depth pass: it runs in a paint, with the camera moving.
   */
  function provisionalHeight(record) {
    const terrain = heightUnder(state, record, 'terrain');
    if (validAlprGroundHeight(terrain)) return terrain + MARKER_FLOOR_LIFT_M;
    if (
      lastGround &&
      Math.abs(lastGround.latitude - record.latitude) <
        NEIGHBOUR_GROUND_DEGREES &&
      Math.abs(lastGround.longitude - record.longitude) <
        NEIGHBOUR_GROUND_DEGREES
    )
      return lastGround.height;
    return MARKER_FLOOR_LIFT_M;
  }

  /**
   * Re-apply the floor window to a checked sample taken before the floor
   * resolved, even if the marker has already handed back to native rendering.
   */
  function reconcileFloor(record, carrier) {
    const marker = alprMarkers.read(carrier);
    if (!marker || marker.sampledBeforeFloor == null) return false;
    const floor = floorHeightAt(record.latitude, record.longitude);
    if (floor === null) return false;
    const sample = marker.sampledBeforeFloor;
    const placed = sampledHeight(sample, floor);
    const next = fromDegrees(record.longitude, record.latitude, placed);
    const writable = alprMarkers.write(carrier);
    writable.surfacePosition = next;
    if (writable.canvasPosition) {
      writable.canvasPosition = next;
      writable.wedge = directionWedgePositions(record, placed, floorHeightAt);
      writable.surfaceCheckedFor = next;
    }
    if (carrier.id === state.selectedId) writable.displayPosition = next;
    writable.sampledBeforeFloor = null;
    rememberSurface(record, sample, placed);
    markers.changed(carrier);
    return true;
  }

  /**
   * Whether the renderer can depth-sample the drawn surface (Cesium needs
   * depth textures).
   */
  function canSampleHeight() {
    const capabilities = rendererOf(state.viewer)?.capabilities;
    return !capabilities || capabilities.has('sampleHeight');
  }

  /** Whether the globe port says its surface is drawn; undefined if it cannot. */
  function globeVisible() {
    return findGlobe(state.viewer)?.isGlobeVisible?.();
  }

  /** Whether the globe surface is drawn; true where the globe port cannot say. */
  function globeShown() {
    return globeVisible() !== false;
  }

  /**
   * Whether the drawn surface is depth-sampled: photoreal tiles, or a scene
   * that cannot say whether it draws a globe.
   */
  function depthSampled() {
    return globeVisible() !== true && canSampleHeight();
  }

  function floorHeightAt(latitude, longitude) {
    const floor = services.groundFloor.cachedGroundFloor(latitude, longitude);
    return validAlprGroundHeight(floor) ? floor + MARKER_FLOOR_LIFT_M : null;
  }

  /**
   * Use the sampled surface within the floor window, or while the floor is
   * unknown. A roof or streaming tile outside the window puts the badge on
   * its floor.
   */
  function sampledHeight(sample, floor) {
    const height = sample + MARKER_FLOOR_LIFT_M;
    return floor === null ||
      (height >= floor - SURFACE_BELOW_FLOOR_M &&
        height <= floor + SURFACE_ABOVE_FLOOR_M)
      ? height
      : floor;
  }

  function setAnchor(record, carrier, height, provisional = false) {
    const marker = alprMarkers.write(carrier);
    // A provisional anchor's badge eases to the checked one that replaces it.
    if (marker.provisional && !provisional && marker.canvasPosition) {
      marker.refineFrom = marker.canvasPosition;
      marker.refineAt = performance.now();
    }
    marker.provisional = provisional;
    if (!provisional) {
      lastGround ??= { latitude: 0, longitude: 0, height: 0 };
      lastGround.latitude = record.latitude;
      lastGround.longitude = record.longitude;
      lastGround.height = height;
    }
    marker.canvasPosition = fromDegrees(
      record.longitude,
      record.latitude,
      height,
    );
    marker.wedge = directionWedgePositions(record, height, floorHeightAt);
    // An anchor that is not a checked depth sample drops the earlier one.
    marker.sampledBeforeFloor = null;
    if (marker.canvasOwned) markers.changed(carrier);
    return marker;
  }

  /**
   * Anchor a camera on its checked depth sample: within the window of a
   * known floor, else at `height`, until the floor resolves. Preserves the
   * checked height on `surfacePosition` so native handoff never jumps.
   */
  function placeChecked(record, carrier, sample, floor, height) {
    const placed = floor === null ? height : sampledHeight(sample, floor);
    const marker = setAnchor(record, carrier, placed);
    marker.surfacePosition = marker.canvasPosition;
    marker.surfaceCheckedFor = marker.canvasPosition;
    marker.sampledBeforeFloor = floor === null ? sample : null;
    markers.changed(carrier);
    rememberSurface(record, sample, placed);
    return marker;
  }

  /** Whether the visible photoreal tiles (or globe) have finished streaming. */
  function surfaceSettled() {
    const globe = findGlobe(state.viewer);
    // The globe's terrain while it is shown, otherwise the shown 3D tiles.
    // A viewer with no globe port cannot say; its samples are still checked
    // against the floor.
    return !globe || globe.isSettled('surface');
  }

  /**
   * Depth-sample or check overlay anchors outside the paint, at most one
   * sample per frame, strictly when the camera is stationary, settled,
   * close-in (<= DEPTH_SAMPLE_MAX_DISTANCE_M), and the marker is in-frustum.
   * Selected camera goes first, then unanchored cameras, then floor checks.
   */
  function sampleAnchors() {
    if (destroyed || !state.enabled || !records.length) {
      stopSampling();
      return;
    }
    const pose = cameraOf(state.viewer).pose();
    if (!validCameraEye(pose?.position)) {
      stopSampling();
      return;
    }
    const still =
      lastCamera &&
      near(pose.position, lastCamera.position, 0.05) &&
      near(pose.direction, lastCamera.direction, 1e-6);
    lastCamera = {
      position: { ...pose.position },
      direction: { ...pose.direction },
    };
    const checkable = Boolean(still && surfaceSettled());
    const canSample = canReadSurface();
    const depth = depthSampled();
    const query = findQuery(state.viewer);
    const horizon = horizonFrom(pose.position);
    const { width, height } = viewportSize();

    const eligibleForSample = (record, carrier, anchor) => {
      const pos = anchor ?? placedPositionFor(record, carrier);
      if (distSq(pose.position, pos) > MAX_DEPTH_DIST_SQ) return false;
      return Boolean(projectInFrustum(pos, query, horizon, width, height));
    };

    let sampled = false,
      pending = false,
      progressed = false,
      moved = false;

    const sampleUnanchored = (record) => {
      const carrier = markers.get(record.id);
      if (!carrier || alprMarkers.read(carrier)?.canvasPosition) return;
      // The floor may have resolved since the paint that found none.
      if (anchorFor(record, carrier)) {
        moved = true;
        return;
      }
      if (!depth || !eligibleForSample(record, carrier, null)) return;
      // Never run a Cesium depth pass while the camera is moving or streaming.
      if (!checkable || sampled || missed.has(record.id)) {
        pending = true;
        return;
      }
      sampled = true;
      const sample = heightUnder(state, record);
      if (validAlprGroundHeight(sample)) {
        placeChecked(
          record,
          carrier,
          sample,
          null,
          sample + MARKER_FLOOR_LIFT_M,
        );
        if (carrier.id === state.selectedId)
          alprMarkers.write(carrier).displayPosition =
            alprMarkers.read(carrier).canvasPosition;
        moved = progressed = true;
      } else {
        missed.add(record.id);
        pending = true;
      }
    };

    const checkAnchored = (record) => {
      const carrier = markers.get(record.id);
      const marker = alprMarkers.read(carrier);
      const anchor = marker?.canvasPosition;
      if (!anchor || !canSample || marker.surfaceCheckedFor === anchor) return;
      if (!eligibleForSample(record, carrier, anchor)) return;
      if (sampled || !checkable || missed.has(record.id)) {
        pending = true;
        return;
      }
      sampled = true;
      let sample = depth ? heightUnder(state, record) : null;
      const fromDepth = validAlprGroundHeight(sample);
      if (!fromDepth && globeShown())
        sample = heightUnder(state, record, 'terrain');
      // Keep the floor visible on a transient miss; retry after tiles finish.
      if (!validAlprGroundHeight(sample)) {
        missed.add(record.id);
        pending = true;
        return;
      }
      progressed = true;
      const anchorHeight = toLonLatH(anchor)?.height;
      const floor = floorHeightAt(record.latitude, record.longitude);
      const target = sampledHeight(sample, floor);
      const placed =
        Math.abs(target - anchorHeight) > 1 ? target : anchorHeight;
      if (placed !== anchorHeight) {
        setAnchor(record, carrier, placed);
        moved = true;
      } else {
        // Corner floor cells may have resolved since the anchor was set.
        const wedge = directionWedgePositions(
          record,
          anchorHeight,
          floorHeightAt,
        );
        if (
          wedge &&
          !(
            marker.wedge &&
            near(wedge[1], marker.wedge[1], 0.01) &&
            near(wedge[2], marker.wedge[2], 0.01)
          )
        ) {
          marker.wedge = wedge;
          moved = true;
        }
      }
      // setAnchor rewrote the same record, so this is the new anchor.
      const checked = marker.canvasPosition;
      marker.surfaceCheckedFor = checked;
      // Only depth answers are kept across handoffs & rebuilds: a drawn
      // globe's terrain is read again as finer tiles load.
      if (fromDepth) {
        marker.surfacePosition = checked;
        marker.sampledBeforeFloor = floor === null ? sample : null;
        markers.changed(carrier);
        rememberSurface(record, sample, placed);
      }
      if (carrier.id === state.selectedId) marker.displayPosition = checked;
    };

    // Give an eligible selected camera first priority across BOTH unanchored
    // and floor-check paths before spending the 1-sample budget elsewhere.
    const selectedRecord = state.selectedId
      ? records.find((r) => r.id === state.selectedId)
      : null;
    if (selectedRecord) {
      sampleUnanchored(selectedRecord);
      checkAnchored(selectedRecord);
    }
    // Cameras with no anchor come next: they are not on the overlay yet.
    for (const record of records) {
      if (record === selectedRecord) continue;
      sampleUnanchored(record);
    }
    for (const record of records) {
      if (record === selectedRecord) continue;
      checkAnchored(record);
    }
    // No sample this frame: the cameras that missed go again on the next one.
    if (!sampled && missed.size) {
      missed.clear();
      progressed = true;
    }
    if (moved) {
      markers.flush();
      requestPaint();
    }
    if (!pending) {
      stopSampling();
      return;
    }
    // The next sample on the next frame; when nothing could be sampled
    // (camera moving, tiles streaming, no floor yet) look again in 250 ms,
    // for 15 s after the view changed. A later paint still queues one.
    if (progressed) scheduleSampling();
    else if (!retryTimer && Date.now() < retryUntil)
      retryTimer = setTimeout(() => {
        retryTimer = null;
        scheduleSampling();
      }, 250);
  }

  function scheduleSampling() {
    if (samplingStep) return;
    // The frame or the fallback timer, whichever comes first, runs it once
    // and cancels the losing handle so callbacks never pile up on hidden tabs.
    const step = (fromFrame) => {
      if (samplingStep !== step) return;
      samplingStep = null;
      clearTimeout(samplingTimer);
      samplingTimer = null;
      if (!fromFrame && samplingFrameId != null) cancelFrame(samplingFrameId);
      samplingFrameId = null;
      sampleAnchors();
    };
    samplingStep = step;
    samplingFrameId = requestFrame(() => step(true));
    samplingTimer = setTimeout(() => step(false), SAMPLING_FALLBACK_MS);
  }

  /**
   * Paint an atlas badge standing on its stem along the local vertical (or
   * centred when flat), and record its head as the hit target.
   */
  function paintAtlasMarker(
    ctx,
    { record, origin, selected, image, sprite, angle, alpha, scale },
  ) {
    const easeScale =
      selected || sprite.stemUnits ? 1 : markers.atlasBadgeScale;
    const easeAlpha =
      selected || sprite.stemUnits ? 1 : markers.atlasBadgeAlpha;
    const width =
      (selected ? ALPR_ATLAS_SELECTED_WIDTH_PX : ALPR_ATLAS_WIDTH_PX) *
      scale *
      easeScale;
    const height = (width * sprite.heightUnits) / 48;
    // Centred on the ground point and turned about it, as the GPU icon is: a
    // stemmed sprite is symmetric about its ground point.
    ctx.save();
    ctx.globalAlpha *= alpha * easeAlpha;
    ctx.translate(origin.x, origin.y);
    ctx.rotate(angle);
    ctx.drawImage(image, -width / 2, -height / 2, width, height);
    ctx.restore();
    const rise = sprite.stemUnits ? height / 2 - width / 2 : 0;
    pushHit(
      record.id,
      origin.x + Math.sin(angle) * rise,
      origin.y - Math.cos(angle) * rise,
      width / 2,
    );
  }

  function paint({ ctx, width, height, keyhole, occluder }) {
    hits.length = 0;
    if (width > 0 && height > 0) {
      viewportWidth = width;
      viewportHeight = height;
    }
    if (!state.enabled || destroyed) return;
    const pose = cameraOf(state.viewer).pose();
    if (!validCameraEye(pose?.position)) {
      for (const record of records) nativeVisible(markers.get(record.id), true);
      markers.flush();
      stopSampling();
      records = [];
      lane?.setActive(false);
      return;
    }
    let waiting = false;
    let inRangeCount = 0;
    const painted = paintedList;
    painted.length = 0;
    const canSample = canReadSurface();
    const query = findQuery(state.viewer);
    for (const record of records) {
      const carrier = markers.get(record.id);
      if (!carrier) continue;
      // Distance cull FIRST, independently of image load readiness, so a cold
      // badge image never deactivates the lane for an in-range view.
      const approx = placedPositionFor(record, carrier);
      const approxDistSq = distSq(pose.position, approx);
      if (approxDistSq > MAX_OVERLAY_DIST_SQ) {
        // Live zoom-out handoff: release back to native GPU icon immediately.
        nativeVisible(carrier, true);
        continue;
      }
      inRangeCount += 1;
      const selected = record.id === state.selectedId;
      // The atlas sprite the GPU icon draws in this view, so the handoff to
      // the canvas changes nothing on screen.
      const wanted = markers.atlasSprite(selected);
      const atlas = wanted
        ? atlasPaint(
            wanted,
            selected,
            Boolean(alprMarkers.read(carrier)?.canvasOwned),
          )
        : null;
      const sprite = atlas?.sprite ?? wanted;
      const image = wanted ? atlas?.image : images[selected ? 1 : 0];
      if (
        !image?.complete ||
        !image.naturalWidth ||
        (!sprite && selected && !images[2]?.naturalWidth)
      ) {
        nativeVisible(carrier, true);
        continue;
      }
      const markerState = alprMarkers.read(carrier);
      const hasAnchor = Boolean(markerState?.canvasPosition);
      if (!hasAnchor) {
        if (
          !projectInFrustum(approx, query, occluder, width, height, cullPoint)
        ) {
          if (markerState?.canvasOwned) setShown(carrier, false);
          continue;
        }
      }
      const anchor = anchorFor(record, carrier);
      if (!anchor) {
        nativeVisible(carrier, true);
        waiting = true;
        continue;
      }
      const anchorDistSq =
        anchor === approx ? approxDistSq : distSq(pose.position, anchor);
      if (anchorDistSq > MAX_OVERLAY_DIST_SQ) {
        nativeVisible(carrier, true);
        continue;
      }
      // Each paint entry keeps its own origin point, reused paint to paint.
      let entry = paintPool[painted.length];
      if (!entry) paintPool.push((entry = { originPoint: { x: 0, y: 0 } }));
      const origin = projectInFrustum(
        anchor,
        query,
        occluder,
        width,
        height,
        entry.originPoint,
      );
      if (!origin) {
        canvasOwned(carrier, true);
        setShown(carrier, false);
        continue;
      }
      const alpha =
        services.overlays.keyholeAlpha?.(origin.x, origin.y, keyhole) ?? 1;
      if (!(alpha > 0)) {
        canvasOwned(carrier, true);
        setShown(carrier, false);
        continue;
      }
      if (
        canSample &&
        anchorDistSq <= MAX_DEPTH_DIST_SQ &&
        alprMarkers.read(carrier)?.surfaceCheckedFor !== anchor
      )
        waiting = true;
      canvasOwned(carrier, true);
      setShown(carrier, true);
      const distM = Math.sqrt(anchorDistSq);
      const wedgeAlpha = wedgeDistanceAlpha(distM);
      const wedge = alprMarkers.read(carrier)?.wedge;
      // A badge whose provisional anchor was just replaced eases across, its
      // wedge with it, instead of jumping.
      let easeX = 0;
      let easeY = 0;
      const refining = alprMarkers.read(carrier);
      if (refining?.refineFrom) {
        const left =
          1 - (performance.now() - refining.refineAt) / ANCHOR_REFINE_MS;
        const from =
          left > 0 ? query.project(refining.refineFrom, refineFromPx) : null;
        if (from) {
          const k = left * left;
          easeX = (from.x - origin.x) * k;
          easeY = (from.y - origin.y) * k;
          origin.x += easeX;
          origin.y += easeY;
          requestPaint();
        } else alprMarkers.write(carrier).refineFrom = null;
      }
      if (wedge && wedgeAlpha > 0.005) {
        const left = query.project(wedge[1], wedgeLeft);
        const right = query.project(wedge[2], wedgeRight);
        if (left && right) {
          left.x += easeX;
          left.y += easeY;
          right.x += easeX;
          right.y += easeY;
          ctx.save();
          ctx.globalAlpha *= alpha * wedgeAlpha;
          paintDirectionWedge(ctx, origin, left, right, selected, wedgeRgb());
          ctx.restore();
        }
      }
      entry.record = record;
      entry.origin = origin;
      entry.selected = selected;
      entry.image = image;
      entry.sprite = sprite;
      entry.angle = sprite?.stemUnits
        ? stemScreenAngle(query, anchor, origin, record, distM)
        : 0;
      entry.alpha = alpha;
      entry.scale = markerScale(distM);
      painted.push(entry);
      if (selected) alprMarkers.write(carrier).displayPosition = anchor;
    }
    // Paint all glyphs after the wedges so one camera's cone cannot wash out another.
    for (const entry of painted) {
      const { record, origin, selected, image, sprite, alpha, scale } = entry;
      if (sprite) {
        paintAtlasMarker(ctx, entry);
        continue;
      }
      const size =
        (selected ? SELECTED_MARKER_ICON_SIZE : MARKER_ICON_SIZE) * scale;
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.drawImage(
        image,
        origin.x - size / 2,
        origin.y - size / 2,
        size,
        size,
      );
      if (selected)
        ctx.drawImage(
          images[2],
          origin.x - size / 2,
          origin.y - size / 2,
          size,
          size,
        );
      ctx.restore();
      pushHit(record.id, origin.x, origin.y, size / 2);
    }
    if (failedAtlasSprites.size) {
      for (const sprite of failedAtlasSprites) atlasImages.delete(sprite);
      failedAtlasSprites.clear();
    }
    markers.flush();
    // All cohort cameras zoomed out past close-in range: release lane & timers.
    if (inRangeCount === 0 && records.length > 0) {
      records = [];
      stopSampling();
      lane?.setActive(false);
      return;
    }
    // Depth samples and surface checks run after the paint, never in it.
    if (waiting && !retryTimer) scheduleSampling();
    else if (!waiting) stopSampling();
  }

  return {
    hasLane() {
      return Boolean(lane);
    },
    reconcileFloor,
    init() {
      destroyed = false;
      removeMapListener = services.overlays?.subscribeMapStack?.((event) => {
        if (event.detail?.status !== 'ready') return;
        // The old surface's answers go even while the layer is off.
        surfaceAnswers.clear();
        if (!state.enabled) return;
        // Same-regime provider changes also invalidate absolute placements.
        onSurfaceChange();
        resetAnchors();
      });
      if (!services.overlays?.registerPaintLane || typeof Image === 'undefined')
        return;
      // The z4 surface lane, on the surface canvas: badges and wedges are
      // map furniture, painted first in the lowest lane (before the lane's
      // own entries, such as ambient camera thumbnails), so every card,
      // label, detection bracket and the selected camera's callout (the
      // tracked lane) paints above them, as CCTV count markers do.
      lane = services.overlays.registerPaintLane('surface-marker', paint, {
        id: `alpr-${++lanes}`,
        active: false,
        target: 'surface',
      });
      images = [MARKER_IMAGE, SELECTED_IMAGE, BRACKETS_IMAGE].map((src) => {
        const image = new Image();
        image.onload = requestPaint;
        image.onerror = requestPaint;
        image.src = src;
        return image;
      });
    },
    sync(visible) {
      if (!lane) return;
      const previous = records;
      const pose = cameraOf(state.viewer).pose();
      const eye = pose?.position;
      if (!state.enabled || !validCameraEye(eye)) {
        for (const record of previous)
          nativeVisible(markers.get(record.id), true);
        if (previous.length) markers.flush();
        records = [];
        hits.length = 0;
        lastSelectedId = state.selectedId;
        stopSampling();
        lane.setActive(false);
        return;
      }
      const query = findQuery(state.viewer);
      const horizon = horizonFrom(eye);
      const { width, height } = viewportSize();
      const candidates = [];
      let selected = null;
      for (const record of visible) {
        const isSelected = record.id === state.selectedId;
        if (!isSelected && !Number.isFinite(record.directionDeg)) continue;
        const carrier = markers.get(record.id);
        const pos = placedPositionFor(record, carrier);
        const dSq = distSq(eye, pos);
        if (dSq > MAX_OVERLAY_DIST_SQ) continue;
        if (!projectInFrustum(pos, query, horizon, width, height)) continue;
        if (isSelected) selected = record;
        else candidates.push({ record, dSq });
      }
      candidates.sort((a, b) => a.dSq - b.dSq);
      records = candidates
        .slice(0, MAX_CANVAS_FRUSTUMS)
        .map((item) => item.record);
      if (selected) {
        if (records.length >= MAX_CANVAS_FRUSTUMS) records.pop();
        records.push(selected);
      }
      // Cameras that leave the cohort go native; those that stay keep the
      // canvas until the next paint, so their icons are not written twice.
      const kept = new Set(records.map((record) => record.id));
      let released = false;
      for (const record of previous) {
        if (!kept.has(record.id)) {
          nativeVisible(markers.get(record.id), true);
          released = true;
        }
      }
      if (records.length === 0) {
        if (released) markers.flush();
        hits.length = 0;
        lastSelectedId = state.selectedId;
        stopSampling();
        lane.setActive(false);
        return;
      }
      const unchanged =
        previous.length > 0 &&
        sameRecordIds(previous, records) &&
        lastSelectedId === state.selectedId;
      lastSelectedId = state.selectedId;
      if (!unchanged) hits.length = 0;
      retryUntil = Date.now() + 15000;
      lane.setActive(true);
      if (!unchanged) requestPaint();
    },
    pick(position) {
      if (!state.enabled || !position) return null;
      let closest,
        distance = Infinity;
      for (const hit of hits) {
        const next = (hit.x - position.x) ** 2 + (hit.y - position.y) ** 2;
        if (next <= hit.radius ** 2 && next <= distance) {
          closest = hit.id;
          distance = next;
        }
      }
      return closest || null;
    },
    clear() {
      stopSampling();
      for (const record of records) nativeVisible(markers.get(record.id), true);
      markers.flush();
      records = [];
      hits.length = 0;
      lastSelectedId = null;
      lane?.setActive(false);
    },
    destroy() {
      this.clear();
      destroyed = true;
      removeMapListener?.();
      removeMapListener = null;
      lane?.unregister();
      lane = null;
      for (const image of [...images, ...atlasImages.values()]) {
        image.onload = null;
        image.onerror = null;
      }
      images = [];
      atlasImages.clear();
      paintedAtlas[0] = paintedAtlas[1] = null;
    },
  };
}
