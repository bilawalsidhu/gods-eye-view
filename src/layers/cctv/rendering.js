import { createCountMarkers } from './countMarkers.js';
import { addCellCamera, createCameraCell } from '../../data/cctvCellCounts.js';
import { isHeadingEstimated } from './headingConfidence.js';
import {
  MONITOR_OCCLUDE_BL,
  MONITOR_OCCLUDE_BR,
  MONITOR_OCCLUDE_TL,
  MONITOR_OCCLUDE_TR,
  MONITOR_OCCLUDE_VOLUME,
  monitorPlaneFrame,
  monitorPlaneOcclusionMask,
  monitorPlaneOcclusionMaskXYZ,
} from './geometry.js';
import {
  ACTIVE_CAMERA_COLOR,
  CAMERA_ICON,
  CAMERA_ICON_PX,
  CAMERA_LOD_SWITCH_PX,
  CCTV_HOLLOW_DOT_ICON,
  CCTV_SOLID_DOT_ICON,
  CCTV_STILL_CRISP_ICON,
  CCTV_STILL_GLOW_ICON,
  CCTV_UNKNOWN_CRISP_ICON,
  CCTV_UNKNOWN_RING_ICON,
  CCTV_VIDEO_CRISP_ICON,
  CCTV_VIDEO_GLOW_ICON,
  COUNT_MERGE_GAP_PX,
  GLOW_BAND_CITY_MAX_MARKS,
  GLOW_BAND_CITY_MIN_SEP_PX,
  GLOW_BAND_MACRO_CELL_PX,
  GLOW_BAND_REGIONAL_CELL_PX,
  VIEW_SITE_M,
  IDLE_CAMERA_ICON,
  IDLE_CAMERA_COLOR,
  LIVE_CAMERA_COLOR,
  UNKNOWN_CAMERA_COLOR,
  ACTIVE_COVERAGE_CENTER,
  IDLE_COVERAGE_CENTER_MUTED,
  ACTIVE_COVERAGE_CENTER_DEPTHFAIL,
  ACTIVE_COVERAGE_EDGE,
  IDLE_COVERAGE_EDGE_MUTED,
  ACTIVE_COVERAGE_EDGE_DEPTHFAIL,
  IDLE_COVERAGE_COLOR,
  VIEW_CELL_PX,
  VIEW_ICON_MARGIN,
  VIEW_MIN_CELL_M,
  VIEW_SITE_SPREAD_PX,
  VIEW_GROUND_READS,
  resolveGlowAltitudeBand,
} from './policy.js';
import { createIconBook } from '../../render/motion/iconBook.js';
import { createCctvAtlasStyles } from './atlasStyles.js';
import { frustumVolumeGeometryData } from '../../data/cctvViewshed.js';
import {
  canvasOf,
  drawCapabilitiesOf,
  drawOf,
  findCamera,
  findGlobe,
  findQuery,
} from '../../render/rendererOf.js';
import { heightsOf } from '../../queries/heights.js';
import {
  fromDegrees,
  fromDegreesInto,
  toLonLatH,
  WGS84,
} from '../../geo/ellipsoid.js';
import { eastNorthUp } from '../../geo/frames.js';
import { poseProjector } from '../../geo/frustum.js';
import { horizonFrom } from '../../geo/horizon.js';
import { add, distance, dot, scale, sub } from '../../geo/vector.js';

const CAMERA_NEAR_LOD = Object.freeze({
  near: IDLE_CAMERA_ICON,
  switchPx: CAMERA_LOD_SWITCH_PX,
});
const STILL_ICON_STYLE = Object.freeze({
  image: CCTV_SOLID_DOT_ICON,
  imageLod: CAMERA_NEAR_LOD,
  color: IDLE_CAMERA_COLOR,
});
const UNKNOWN_ICON_STYLE = Object.freeze({
  image: CCTV_HOLLOW_DOT_ICON,
  imageLod: CAMERA_NEAR_LOD,
  color: UNKNOWN_CAMERA_COLOR,
});
const LIVE_ICON_STYLE = Object.freeze({
  image: CCTV_SOLID_DOT_ICON,
  imageLod: CAMERA_NEAR_LOD,
  color: LIVE_CAMERA_COLOR,
});
const ACTIVE_ICON_STYLE = Object.freeze({
  image: CAMERA_ICON,
  imageLod: undefined,
  color: ACTIVE_CAMERA_COLOR,
});
const STREET_VIDEO_STYLE = Object.freeze({
  image: IDLE_CAMERA_ICON,
  imageLod: undefined,
  color: LIVE_CAMERA_COLOR,
});
const STREET_STILL_STYLE = Object.freeze({
  image: IDLE_CAMERA_ICON,
  imageLod: undefined,
  color: IDLE_CAMERA_COLOR,
});
const STREET_UNKNOWN_STYLE = Object.freeze({
  image: IDLE_CAMERA_ICON,
  imageLod: undefined,
  color: UNKNOWN_CAMERA_COLOR,
});
/** Pre-allocated opaque white RGBA tint for baked WebGL glow sprites. */
const WHITE_COLOR = Object.freeze([1, 1, 1, 1]);

function glowSpriteForKind(kind, crisp) {
  if (crisp) {
    if (kind === 'video') return CCTV_VIDEO_CRISP_ICON;
    if (kind === 'still') return CCTV_STILL_CRISP_ICON;
    return CCTV_UNKNOWN_CRISP_ICON;
  }
  if (kind === 'video') return CCTV_VIDEO_GLOW_ICON;
  if (kind === 'still') return CCTV_STILL_GLOW_ICON;
  return CCTV_UNKNOWN_RING_ICON;
}

function majorityFeedKind(videoCount, stillCount, unknownCount) {
  if (videoCount > 0 && videoCount >= stillCount && videoCount >= unknownCount)
    return 'video';
  if (stillCount > 0 && stillCount >= unknownCount) return 'still';
  return 'unknown';
}

function feedKindPriority(kind) {
  if (kind === 'video') return 2;
  if (kind === 'still') return 1;
  return 0;
}

/** An RGBA colour with another alpha. */
const withAlpha = (color, alpha) => [color[0], color[1], color[2], alpha];

/** Icon sets made so far, by every layer: set ids unique to each. */
let iconSets = 0;

/** A point's coordinates, as an item keeps them. */
const copyPoint = (p) => ({ x: p.x, y: p.y, z: p.z });

/** Whether two points are the same, coordinate for coordinate. */
const samePoint = (a, b) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;

/** Degrees to radians. */
const toRadians = (degrees) => (degrees * Math.PI) / 180;

const CAMERA_SCALE_BY_DISTANCE = Object.freeze({
  near: 350,
  nearValue: 1.25,
  far: 4_000_000,
  farValue: 0.42,
});
const makeStreetGlowStyle = (style, scale) =>
  Object.freeze({
    show: true,
    image: style.image,
    imageLod: undefined,
    color: style.color,
    scale,
    scaleByDistance: CAMERA_SCALE_BY_DISTANCE,
    fadeByDistance: undefined,
  });
const STREET_ACTIVE_GLOW_STYLE = makeStreetGlowStyle(ACTIVE_ICON_STYLE, 1.25);
const STREET_VIDEO_GLOW_STYLE = makeStreetGlowStyle(STREET_VIDEO_STYLE, 1.0);
const STREET_STILL_GLOW_STYLE = makeStreetGlowStyle(STREET_STILL_STYLE, 1.0);
const STREET_UNKNOWN_GLOW_STYLE = makeStreetGlowStyle(
  STREET_UNKNOWN_STYLE,
  1.0,
);
/**
 * Pure GPU oblique distance-scaling and alpha-fade curves for WebGL CCTV glow
 * dots (Bands 1 & 2). Evaluated in IconSetPrimitive's vertex shader so steady-
 * altitude panning requires ZERO per-frame JS scale/color writes.
 */
const GLOW_BAND1_SCALE_BY_DISTANCE = Object.freeze({
  near: 300_000,
  nearValue: 1.0,
  far: 8_000_000,
  farValue: 0.8,
});
const GLOW_BAND1_FADE_BY_DISTANCE = Object.freeze({
  near: 2_000_000,
  nearValue: 1.0,
  far: 8_500_000,
  farValue: 0.65,
});
const GLOW_BAND2_SCALE_BY_DISTANCE = Object.freeze({
  near: 25_000,
  nearValue: 1.0,
  far: 900_000,
  farValue: 0.52,
});
const GLOW_BAND2_FADE_BY_DISTANCE = Object.freeze({
  near: 120_000,
  nearValue: 1.0,
  far: 900_000,
  farValue: 0.38,
});
const EMPTY_GLOW_CLUSTERS = new Map();
const GLOW_HIDE_FIELDS = Object.freeze({ show: false });

/**
 * The translucent frustum volume of one camera, as a mesh item: the same 5
 * points the wireframe draws (frustumVolumeGeometryData), in the
 * east-north-up frame at the mount. Unlit flat colour, both faces visible
 * (the viewer is routinely inside or behind a cone); its set is never
 * pickable (clicks fall through to the icon/wireframe/plane, whose pick
 * semantics are established).
 * @param {string} id - Item id.
 * @param {Object} positions - frustumCartesians shape.
 * @param {number[]} color - Per-camera fill colour (already alpha'd).
 */
function frustumVolumeItem(id, positions, color, show = true) {
  const { positions: flat, indices } = frustumVolumeGeometryData(positions);
  const origin = positions.mount;
  const frame = eastNorthUp(origin);
  const local = new Float32Array(flat.length);
  for (let i = 0; i < flat.length; i += 3) {
    const dx = flat[i] - origin.x;
    const dy = flat[i + 1] - origin.y;
    const dz = flat[i + 2] - origin.z;
    local[i] = dx * frame.x.x + dy * frame.x.y + dz * frame.x.z;
    local[i + 1] = dx * frame.y.x + dy * frame.y.y + dz * frame.y.z;
    local[i + 2] = dx * frame.z.x + dy * frame.z.y + dz * frame.z.z;
  }
  return {
    id,
    origin: { x: origin.x, y: origin.y, z: origin.z },
    positions: local,
    indices,
    color,
    flat: true,
    show: show !== false,
  };
}

/** Occlusion bit for one frustum corner ray handle (0 for the cap border). */
function rayOcclusionBit(entity) {
  if (entity?.role !== 'edge' || typeof entity.id !== 'string') return 0;
  if (entity.id.endsWith('-ray-tl')) return MONITOR_OCCLUDE_TL;
  if (entity.id.endsWith('-ray-tr')) return MONITOR_OCCLUDE_TR;
  if (entity.id.endsWith('-ray-br')) return MONITOR_OCCLUDE_BR;
  if (entity.id.endsWith('-ray-bl')) return MONITOR_OCCLUDE_BL;
  return 0;
}

export function createRendering({
  state: layerState,
  services,
  parts,
  source,
  presentation = null,
}) {
  /**
   * Atlas stems and street badges, when the presentation opts in and the
   * viewer's icons can draw them (set with the icons, `createCameraIcons`).
   */
  let atlas = null;
  /** Whether the icon set draws the GPU icon extras (WebGL 2). */
  let iconExtras = true;
  /** Glow styles without the fields WebGL 1 icons refuse, by style. */
  const webgl1Styles = new WeakMap();
  /**
   * A glow style as this viewer's icons can draw it: on WebGL 1 without its
   * `fadeByDistance`, which the GPU icons there refuse (the whole write would
   * fail), cached per style so a steady pan reuses it.
   */
  function drawableGlowStyle(style) {
    if (iconExtras || !style?.fadeByDistance) return style;
    let plain = webgl1Styles.get(style);
    if (!plain) {
      plain = Object.freeze({ ...style, fadeByDistance: undefined });
      webgl1Styles.set(style, plain);
    }
    return plain;
  }
  /**
   * The catalog's camera icons: an icon draw set, and the book the layer reads
   * them back from (`render/motion/iconBook.js`), each item a camera by its id.
   * Cameras hold still, so each item's motion is a hold at its mount. Items
   * draw depth-test-free because a finite depth-test distance hides
   * ground-anchored icons under the coarse far-LOD photoreal mesh. The set
   * culls the far side of the globe and refreshHorizonCulling thins the rest.
   * The set stacks under the other sprite layers (`spriteDrawOrder`).
   * @param {object} viewer The layer's viewer.
   * @returns {string} The icon set's id.
   */
  function createCameraIcons(viewer) {
    // A re-init against a new viewer replaces the icons; the old ones go.
    destroyCameraIcons();
    // Axis-turned icons and distance fades need the GPU icon extras WebGL 2
    // brings.
    iconExtras = drawCapabilitiesOf(viewer).has('iconTrueSize');
    atlas = createCctvAtlasStyles(presentation, cctvVisualFeedKind, iconExtras);
    const set = drawOf(viewer).icons({
      id: `cctv:${++iconSets}:icons`,
      horizonCull: true,
      // Hidden until enable() has thinned and culled them
      // (refreshHorizonCulling, then refreshCoverageStyles shows the set):
      // shown from the start, every camera in the catalogue drew while the
      // layer waited on its health check.
      show: false,
      drawOrder: services.sprites?.spriteDrawOrder?.('cctv') ?? 0,
    });
    // Columns of no rows put the set's host in the scene now, rather than
    // with its first camera.
    set.setColumns?.({ ids: [] });
    layerState._icons = createIconBook(set);
    // Glow-dot mode renders every CCTV mark natively in WebGL with zero
    // 2D-canvas cluster numerals on the globe.
    layerState._counts =
      presentation?.markerMode === 'glow'
        ? null
        : createCountMarkers(
            services.overlays?.registerWorldOverlayPaintLane,
            `cctv:${iconSets}:counts`,
            refreshViewFromCounts,
            services.overlays?.keyholeAlpha,
            presentation?.countMarkers,
          );
    return set.id;
  }

  /** Let the icon draw set go, whichever viewer the caller tears down. */
  function destroyCameraIcons() {
    layerState._icons?.dispose();
    layerState._icons = null;
    layerState._counts?.dispose();
    layerState._counts = null;
  }

  /** The icon item a camera record draws, idle and shown, at its position. */
  function cameraIconItem(record) {
    const id = record.camera.id;
    const glowMode = presentation?.markerMode === 'glow';
    if (glowMode) record.viewGrouped = true;
    return {
      id,
      pos: copyPoint(record.spreadPosition ?? record.position),
      ...cameraIconStyleFor(record),
      size: [CAMERA_ICON_PX, CAMERA_ICON_PX],
      scale: 1,
      scaleByDistance: glowMode ? undefined : CAMERA_SCALE_BY_DISTANCE,
      disableDepthTest: Infinity,
      motion: { kind: 'hold' },
      meta: { layer: 'cctv', id },
      show: !glowMode,
    };
  }

  /**
   * A camera's icon item with `fields` changed, to write with the pass's
   * others in one go (`writeCameraIcons`); null when none of them changes
   * or it has no icon, so a large catalog writes only what changed.
   */
  function patchedCameraIcon(id, fields) {
    const item = layerState._icons?.item(id);
    if (!item) return null;
    for (const key in fields)
      if (item[key] !== fields[key]) return { ...item, ...fields };
    return null;
  }

  /** Write a pass's changed icons, in one write to the set. */
  function writeCameraIcons(items) {
    if (items.length) layerState._icons?.putMany(items);
  }

  /** Add a camera record's icon, idle and shown, once it has a position. */
  function addCameraIcon(record) {
    const icons = layerState._icons;
    if (!icons || !record.position) return;
    icons.put(cameraIconItem(record));
  }

  /** Hold a camera's icon at its record's current position. */
  function moveCameraIcon(record) {
    const icons = layerState._icons;
    if (!icons || !record.position) return;
    // A camera drawn beside its mount mates keeps its offset from the mount.
    if (record.spreadOffset)
      record.spreadPosition = add(record.position, record.spreadOffset);
    const pos = record.spreadPosition ?? record.position;
    const item = icons.item(record.camera.id);
    // A camera whose icon waited for a position is drawn now.
    if (!item) {
      icons.put(cameraIconItem(record));
      return;
    }
    if (samePoint(item.pos, pos)) return;
    icons.put({ ...item, pos: copyPoint(pos) });
  }

  /**
   * Presentation-only classification of a camera's upstream feed kind:
   * - `'video'` when upstream explicitly reports `'video'` (`hls`/`mjpeg`) or
   *   the direct Core feed is a video stream (`isVideoFeedCamera`).
   * - `'still'` when upstream explicitly reports `'still'` (`jpeg_still`).
   * - `'unknown'` when neither is known — never fabricated as still or video.
   *
   * Playback, frame URLs, hover, and projection continue to consult
   * `parts.model.isVideoFeedCamera(camera)` directly so shared JPEG-served
   * cameras retain `feedType: 'image'`.
   */
  function cctvVisualFeedKind(camera) {
    if (camera?.feedKind === 'video' || parts.model.isVideoFeedCamera(camera))
      return 'video';
    if (camera?.feedKind === 'still') return 'still';
    return 'unknown';
  }

  /** Select the sprite, LOD target, and tint together when a camera changes state. */
  function cameraIconStyleFor(record) {
    if (record.camera.id === layerState._activeCameraId)
      return ACTIVE_ICON_STYLE;
    const kind = cctvVisualFeedKind(record.camera);
    if (presentation?.markerMode === 'glow') {
      if (record._glowImage) {
        return {
          image: record._glowImage,
          imageLod: undefined,
          color: record._glowColor ?? WHITE_COLOR,
        };
      }
      return {
        image: glowSpriteForKind(kind, false),
        imageLod: undefined,
        color: WHITE_COLOR,
      };
    }
    if (kind === 'video') return LIVE_ICON_STYLE;
    if (kind === 'still') return STILL_ICON_STYLE;
    return UNKNOWN_ICON_STYLE;
  }

  const {
    focusNowMs,
    getFocusTarget,
    focusPassIsNeeded,
    advanceSpriteFocus,
    focusAlphaNeedsWrite,
    nearFarScalarValueAtDistance,
  } = services.focus;
  const iconScaleAt = (range) =>
    nearFarScalarValueAtDistance?.(CAMERA_SCALE_BY_DISTANCE, range) ?? 1;

  /**
   * Focus modulation rides the layer's existing animation loop; no additional
   * scene listener is installed. Camera and count icons share the fade. Coverage
   * geometry and monitor-plane styling retain their established cadence.
   */

  function refreshCctvFocusStyles(nowMs) {
    nowMs = focusNowMs(nowMs);
    const target = getFocusTarget();
    if (
      !layerState._enabled ||
      !layerState._viewer ||
      !focusPassIsNeeded(target, layerState._activeFocusStyleCount)
    )
      return;
    if (nowMs - layerState._lastFocusStyleAt < 80) return;
    layerState._lastFocusStyleAt = nowMs;
    const query = findQuery(layerState._viewer);
    const eye = findCamera(layerState._viewer)?.pose()?.position;
    if (!query || !eye) return;
    const result = applyCctvFocusDeemphasis({
      records: layerState._records,
      target,
      previousActiveCount: layerState._activeFocusStyleCount,
      nowMs,
      screenPositionFor: (position) => query.project(position),
      cameraDistanceFor: (position) => distance(eye, position),
    });
    layerState._activeFocusStyleCount = result.activeCount;
  }

  /**
   * Apply the gated CCTV focus pass through the set's focus column (the shader
   * multiplies it into the base color's alpha).
   * @param {object} input
   * @param {object} [input.icons] The icon book (defaults to the layer's).
   * @returns {{writes:number,transitioning:boolean,activeCount:number,ran:boolean}}
   */

  function applyCctvFocusDeemphasis({
    records,
    icons = layerState._icons,
    target,
    previousActiveCount = 0,
    nowMs,
    screenPositionFor,
    cameraDistanceFor,
    params,
  }) {
    if (!focusPassIsNeeded(target, previousActiveCount)) {
      return { writes: 0, transitioning: false, activeCount: 0, ran: false };
    }
    let writes = 0;
    let transitioning = false;
    let activeCount = 0;
    /**
     * A changed focus factor for an icon or count. CCTV publishes no tracked
     * focus target, so every icon is ambient.
     */
    function changedFocus(owner, position, shown, width, height, current) {
      const focus = advanceSpriteFocus(owner, {
        // Keep hidden owners in the active count until their dim alpha clears,
        // so the focus pass keeps running while they recover.
        screenPosition: shown && position ? screenPositionFor(position) : null,
        cameraDistance: position ? cameraDistanceFor(position) : Number.NaN,
        nowMs,
        target,
        params,
        spriteHalfWidthPx: width / 2,
        spriteHalfHeightPx: height / 2,
      });
      transitioning ||= focus.transitioning;
      if (focus.active) activeCount++;
      if (!focusAlphaNeedsWrite(current, focus.factor, params)) return null;
      writes++;
      return focus.factor;
    }
    for (const record of records || []) {
      const id = record.camera?.id;
      const item = icons?.item(id);
      if (!item) continue;
      const scale = item.scale ?? 1;
      const factor = changedFocus(
        item.meta,
        record.position,
        item.show !== false,
        item.size[0] * scale,
        item.size[1] * scale,
        icons.focus(id),
      );
      if (factor !== null) icons.setFocus(id, factor);
    }
    const counts = layerState._counts;
    const iconWrites = writes;
    for (const marker of counts?.markers ?? []) {
      const factor = changedFocus(
        marker,
        marker.pos,
        true,
        marker.width,
        marker.height,
        marker.focus,
      );
      if (factor !== null) marker.focus = factor;
    }
    if (writes > iconWrites) counts.requestPaint();
    return { writes, transitioning, activeCount, ran: true };
  }

  /** During camera motion the timer and settle pass refresh the counts. */
  function refreshViewFromCounts() {
    if (!layerState._cameraMoving) refreshHorizonCulling();
  }

  /**
   * Cull far-side cameras on the CPU because the hidden globe writes no depth.
   * Group the rest by ground cell. _viewRecords holds the active camera and
   * every nearby icon outside a count for geometry and cards. Cells smaller
   * than VIEW_MIN_CELL_M do not form groups.
   *
   * Runs on camera settle, throttled during motion, on resize, enable and
   * activation changes — never per frame.
   * @returns {boolean} Whether the shown set changed.
   */

  function refreshHorizonCulling() {
    if (
      !layerState._enabled ||
      !layerState._viewer ||
      !layerState._records.length
    )
      return false;
    const pose = findCamera(layerState._viewer)?.pose();
    if (!pose?.position) return false;
    if (presentation?.markerMode === 'glow') {
      return refreshGlowHorizonCulling(pose);
    }
    const canvas = canvasOf(layerState._viewer);
    const width = canvas?.clientWidth || canvas?.width || 0;
    const height = canvas?.clientHeight || canvas?.height || 0;
    const minX = -width * VIEW_ICON_MARGIN;
    const maxX = width * (1 + VIEW_ICON_MARGIN);
    const minY = -height * VIEW_ICON_MARGIN;
    const maxY = height * (1 + VIEW_ICON_MARGIN);
    // Ground metres one pixel covers per metre of distance from the viewer.
    const fovy = Number.isFinite(pose.fovy) ? pose.fovy : Math.PI / 3;
    const metresPerPixelPerMetre =
      (2 * Math.tan(fovy / 2)) / Math.max(1, height);
    const viewer = pose.position;
    // The renderer's horizon test (geo/horizon.js), inlined: this loop
    // visits every camera in the catalog.
    const inverseRadii = WGS84.oneOverRadii;
    const cx = viewer.x * inverseRadii.x;
    const cy = viewer.y * inverseRadii.y;
    const cz = viewer.z * inverseRadii.z;
    const limbSquared = cx * cx + cy * cy + cz * cz - 1;
    const activeId = layerState._activeCameraId;
    const project = screenProjector(pose, width, height);
    const pass = (layerState._viewPassId = (layerState._viewPassId || 0) + 1);
    const shown = [];
    const cells = new Map();
    const visibleCells = [];
    // Drawn terrain where the globe is the surface. The photoreal stack has
    // no reader, and unloaded tiles return a non-finite height.
    const heights = heightsOf(layerState._viewer);
    const globe = findGlobe(layerState._viewer);
    const groundHeight =
      findQuery(layerState._viewer) && globe?.isGlobeVisible?.() === true
        ? (lon, lat) => heights.now({ lon, lat }, { against: 'terrain' })
        : null;
    const surface = globe?.surfaceVersion?.() ?? 0;
    const terrainSettled = globe?.isSettled?.('terrain') ?? true;
    let groundReads = groundHeight ? VIEW_GROUND_READS : 0;
    let offscreenReads = groundReads / 2;
    let eyeGround;
    const column = { x: 0, y: 0, z: 0 };
    const inReadWindow = (s) =>
      s &&
      s.x >= -width &&
      s.x <= 2 * width &&
      s.y >= -height &&
      s.y <= 2 * height;
    const regrounded = [];
    for (const record of layerState._records) {
      const position = record.position;
      if (!position) continue;
      const vx = position.x * inverseRadii.x - cx;
      const vy = position.y * inverseRadii.y - cy;
      const vz = position.z * inverseRadii.z - cz;
      const vtDotVc = -(vx * cx + vy * cy + vz * cz);
      if (
        limbSquared < 0
          ? vtDotVc > 0
          : vtDotVc > limbSquared &&
            (vtDotVc * vtDotVc) / (vx * vx + vy * vy + vz * vz) > limbSquared
      )
        continue;
      let screen = project(position);
      let range = distance(position, viewer);
      // Missing, unresolved and fallback priors can put a mount kilometres
      // below the terrain, shifting its projection and inflating its cell.
      // Read nearby mounts again from under half the range, on finer terrain
      // after loading, or on a different surface.
      const prior = record.groundPrior;
      const drawn = prior?.source === 'drawn-terrain';
      const unanswered =
        !Number.isFinite(prior?.ellipsoid) || prior.source === 'geoid-fallback';
      if (
        groundReads > 0 &&
        !record.regroundPending &&
        (unanswered ||
          (drawn &&
            (prior.rangeM > 2 * range ||
              prior.surface !== surface ||
              (!prior.settled && terrainSettled))))
      ) {
        let probe = inReadWindow(screen) ? screen : null;
        if (!probe && unanswered) {
          // Its height is a guess. Try the ground under the eye instead.
          if (eyeGround === undefined) {
            const eye = toLonLatH(viewer);
            eyeGround = eye ? (groundHeight(eye.lon, eye.lat) ?? null) : null;
            groundReads--;
          }
          if (Number.isFinite(eyeGround)) {
            fromDegreesInto(
              record.camera.lon,
              record.camera.lat,
              eyeGround + (record.camera.mountHeightM || 0),
              column,
            );
            const at = project(column);
            if (inReadWindow(at)) probe = at;
          }
        }
        const onScreen =
          probe &&
          probe.x >= 0 &&
          probe.x <= width &&
          probe.y >= 0 &&
          probe.y <= height;
        if (probe && groundReads > 0 && (onScreen || offscreenReads > 0)) {
          groundReads--;
          if (!onScreen) offscreenReads--;
          const ground = groundHeight(record.camera.lon, record.camera.lat);
          if (Number.isFinite(ground)) {
            const read = { rangeM: range, surface, settled: terrainSettled };
            if (drawn && Math.abs(ground - prior.ellipsoid) < 1)
              Object.assign(prior, read);
            else if (record.frustumGeometry) {
              // Recomputing geometry writes draw sets after this pass.
              record.regroundPending = true;
              regrounded.push([record, ground, read]);
            } else parts.ground.adoptDrawnGround(record, ground, read);
          }
        }
        // The probe reuses the projector's result, and the mount may have moved.
        screen = project(position);
        range = distance(position, viewer);
      }
      const nearScreen =
        screen &&
        screen.x >= minX &&
        screen.x <= maxX &&
        screen.y >= minY &&
        screen.y <= maxY;
      const cellM = VIEW_CELL_PX * metresPerPixelPerMetre * range;
      if (record.camera.id === activeId) {
        if (!nearScreen) continue;
        record.viewPass = pass;
        shown.push(record);
        continue;
      }
      if (!(cellM >= VIEW_MIN_CELL_M)) {
        if (!nearScreen) continue;
        // Too close to group, but a count beside it can still take it in.
        const cell = createCameraCell(`near:${record.camera.id}`);
        addCellCamera(cell, record.camera);
        cell.iconPx = CAMERA_ICON_PX * iconScaleAt(range);
        cell.winner = record;
        record.viewCell = cell;
        visibleCells.push(cell);
        continue;
      }
      const key = worldCellKey(record, cellM);
      let cell = cells.get(key);
      if (!cell) {
        cell = createCameraCell(key);
        cells.set(key, cell);
      }
      addCellCamera(cell, record.camera);
      if (cell.count === 1) cell.iconPx = CAMERA_ICON_PX * iconScaleAt(range);
      record.viewCell = cell;
      if (!nearScreen) continue;
      if (!cell.winner) {
        visibleCells.push(cell);
        cell.winner = record;
      }
    }
    // Check each mount mate against counts where its icon will be drawn.
    const lone = visibleCells.filter((cell) => cell.count === 1);
    spreadSharedMounts(
      shown.concat(lone.map((cell) => cell.winner)),
      pose,
      metresPerPixelPerMetre,
      pass,
    );
    for (const cell of lone)
      cell.offsetPx =
        cell.winner.spreadPass === pass ? cell.winner.spreadPx : 0;
    // A count stands on the drawn terrain too: its cell may be too far for
    // its cameras to have been read. Marks each lone camera that a count
    // marker beside it has taken in.
    layerState._counts?.update(visibleCells, project, groundHeight);
    for (const cell of visibleCells) {
      const record = cell.winner;
      if (cell.count === 1 && !cell.absorbed) {
        record.viewPass = pass;
        shown.push(record);
      }
    }
    clearActiveOfCounts(project, pose, metresPerPixelPerMetre, pass);
    const writes = [];
    let coverageChanged = false;
    let cardsChanged = false;
    for (const record of layerState._records) {
      const cell = record.viewCell;
      record.viewCell = null;
      const grouped = Boolean(
        cell?.winner && (cell.count > 1 || cell.absorbed),
      );
      if (grouped !== !!record.viewGrouped) {
        const id = record.camera.id;
        coverageChanged ||= layerState._coverageCohort?.has(id);
        cardsChanged ||=
          layerState._cardIds?.has(id) || layerState._hoverCardId === id;
      }
      record.viewGrouped = grouped;
      const fields = { show: record.viewPass === pass };
      if (record.spreadPass === pass) {
        const drawn = layerState._icons?.item(record.camera.id)?.pos;
        if (!drawn || !samePoint(drawn, record.spreadPosition))
          fields.pos = copyPoint(record.spreadPosition);
      } else if (record.spreadPosition) {
        // No longer beside a mount mate: back onto its own position.
        record.spreadOffset = null;
        record.spreadPosition = null;
        fields.pos = copyPoint(record.position);
      }
      const item = patchedCameraIcon(record.camera.id, fields);
      if (item) writes.push(item);
    }
    writeCameraIcons(writes);
    if (regrounded.length) queueMicrotask(() => reground(regrounded));
    const previous = layerState._viewRecords;
    const changed =
      previous.length !== shown.length ||
      previous.some((record) => record.viewPass !== pass);
    if (changed) layerState._viewRecords = shown;
    if (coverageChanged) refreshCoverageStyles();
    else if (layerState._showProjection && activeId) {
      syncProjectionFrustumOcclusion(layerState._recordById?.get(activeId));
    }
    if (cardsChanged) parts.cards.pushAmbientCardEntries();
    return changed;
  }

  /**
   * Resolve the quantized power-of-two world-cell octave level for glow-dot
   * Bands 0, 1, and 2 with +/-0.65 octave hysteresis so steady-altitude panning
   * (including slight terrain/pitch height drift) never flips the bucket table.
   */
  function resolveGlowCellLevel(band, previousBand, cellM) {
    const rawLevel = Math.log2(Math.max(64, cellM));
    const prev = layerState._glowCellLevel;
    if (
      band === previousBand &&
      prev >= 6 &&
      Math.abs(rawLevel - prev) <= 0.65
    ) {
      return prev;
    }
    const next = Math.max(6, Math.round(rawLevel));
    layerState._glowCellLevel = next;
    return next;
  }

  /**
   * Build (or return cached) deterministic world-space cell buckets for glow
   * Bands 0, 1, and 2. Keyed by `(band, level, filterMask, activeKey, catalog)`
   * so steady-altitude panning NEVER re-scans all 27k+ cameras, never swaps
   * cell winners during drag, and allocates zero per-pan bucket/style objects.
   */
  function getGlowWorldBuckets(band, level, filterMask, activeId) {
    const records = layerState._records;
    const activeKey = band === 2 ? activeId || '' : '';
    const cached = layerState._glowBucketCache;
    if (
      cached &&
      cached.band === band &&
      cached.level === level &&
      cached.filterMask === filterMask &&
      cached.activeKey === activeKey &&
      cached.records === records &&
      cached.length === records.length
    ) {
      return cached;
    }

    const filters = layerState._feedFilters;
    const latStep = 2 ** level / 111_320;
    const bucketMap = new Map();
    const buckets = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record.position) continue;
      const kind = cctvVisualFeedKind(record.camera);
      if (filters[kind] === false) continue;
      const { lat, lon, id } = record.camera;
      const row = Math.floor(lat / latStep);
      const rowLat = toRadians((row + 0.5) * latStep);
      const lonStep = latStep / Math.max(0.05, Math.cos(rowLat));
      const col = Math.floor(lon / lonStep);
      const key = `${row}:${col}`;
      const rank = band === 2 && id === activeId ? 99 : feedKindPriority(kind);
      let bucket = bucketMap.get(key);
      if (!bucket) {
        bucket = {
          winner: record,
          winnerRank: rank,
          count: 0,
          videoCount: 0,
          stillCount: 0,
          unknownCount: 0,
          cell: createCameraCell(`glow:${band}:${level}:${key}`),
          style: null,
          summary: null,
        };
        bucketMap.set(key, bucket);
        buckets.push(bucket);
      } else if (
        rank > bucket.winnerRank ||
        (rank === bucket.winnerRank && id < bucket.winner.camera.id)
      ) {
        bucket.winner = record;
        bucket.winnerRank = rank;
      }
      bucket.count++;
      if (kind === 'video') bucket.videoCount++;
      else if (kind === 'still') bucket.stillCount++;
      else bucket.unknownCount++;
      addCellCamera(bucket.cell, record.camera);
    }

    const clustersByWinnerId = new Map();
    for (let i = 0; i < buckets.length; i++) {
      const bucket = buckets[i];
      const winner = bucket.winner;
      const majorityKind = majorityFeedKind(
        bucket.videoCount,
        bucket.stillCount,
        bucket.unknownCount,
      );
      bucket.summary = {
        count: bucket.count,
        videoCount: bucket.videoCount,
        stillCount: bucket.stillCount,
        unknownCount: bucket.unknownCount,
        majorityKind,
        cell: bucket.cell,
      };
      clustersByWinnerId.set(winner.camera.id, bucket.summary);

      if (band === 0) {
        bucket.style = {
          show: true,
          image: glowSpriteForKind(majorityKind, true),
          imageLod: undefined,
          color: WHITE_COLOR,
          scale: 1.0,
          scaleByDistance: undefined,
          fadeByDistance: undefined,
        };
      } else if (band === 1) {
        // Continental 300-7,000 km: gentle count scale 0.90-1.20 by log10(count);
        // GPU scaleByDistance & fadeByDistance handle oblique falloff with zero JS writes.
        const countFactor = Math.min(
          1,
          Math.log10(Math.max(1, bucket.count)) / 2.5,
        );
        bucket.style = {
          show: true,
          image: glowSpriteForKind(majorityKind, false),
          imageLod: undefined,
          color: WHITE_COLOR,
          scale: Math.round((0.9 + countFactor * 0.3) * 20) / 20,
          scaleByDistance: GLOW_BAND1_SCALE_BY_DISTANCE,
          fadeByDistance: GLOW_BAND1_FADE_BY_DISTANCE,
        };
      } else if (bucket.winnerRank === 99) {
        bucket.style = {
          show: true,
          image: CAMERA_ICON,
          imageLod: undefined,
          color: ACTIVE_CAMERA_COLOR,
          scale: 1.15,
          scaleByDistance: undefined,
          fadeByDistance: undefined,
        };
      } else {
        // City 20-300 km: GPU oblique distance scaling (1.0 -> 0.45) & fade (1.0 -> 0.25).
        bucket.style = {
          show: true,
          image: glowSpriteForKind(majorityKind, false),
          imageLod: undefined,
          color: WHITE_COLOR,
          scale: 1.0,
          scaleByDistance: GLOW_BAND2_SCALE_BY_DISTANCE,
          fadeByDistance: GLOW_BAND2_FADE_BY_DISTANCE,
        };
      }
    }

    // Deterministic priority order (active first, highest count, then stable id)
    // so Band 2's 320-mark cap never sorts or reshuffles during pan.
    if (band === 2 && buckets.length > 1) {
      buckets.sort(
        (a, b) =>
          (b.winnerRank === 99 ? 1 : 0) - (a.winnerRank === 99 ? 1 : 0) ||
          b.count - a.count ||
          (a.winner.camera.id < b.winner.camera.id
            ? -1
            : a.winner.camera.id > b.winner.camera.id
              ? 1
              : 0),
      );
    }

    const built = {
      band,
      level,
      filterMask,
      activeKey,
      records,
      length: records.length,
      buckets,
      clustersByWinnerId,
    };
    layerState._glowBucketCache = built;
    return built;
  }

  /**
   * Pure WebGL glow-dot thinning pass (zero 2D-canvas numerals on the globe).
   * Four deterministic altitude bands with +/-10% hysteresis:
   * - Band 0 (> 3,000 km): 1 delicate rimless glow dot per quantized world cell (~20 px).
   * - Band 1 (300 - 3,000 km): 1 rimless glow dot per quantized world cell (~14 px); core scales by log10(count).
   * - Band 2 (25 - 300 km): deterministic world-cell rimless glow dots (~9 px, <= 320 marks)
   *   with GPU oblique distance scaling (1.0 -> 0.52) and fade (1.0 -> 0.38).
   * - Band 3 (< 25 km): street-level camera glyphs + coverage cones + shared-mount spread.
   *
   * Steady-altitude panning reuses the cached world-cell table and diffs only
   * `previous ∪ shown`, eliminating 27k-camera rescans and billboard churn.
   */
  function refreshGlowHorizonCulling(pose) {
    layerState._counts?.hide();
    const canvas = canvasOf(layerState._viewer);
    const width = canvas?.clientWidth || canvas?.width || 0;
    const height = canvas?.clientHeight || canvas?.height || 0;
    const minX = -width * VIEW_ICON_MARGIN;
    const maxX = width * (1 + VIEW_ICON_MARGIN);
    const minY = -height * VIEW_ICON_MARGIN;
    const maxY = height * (1 + VIEW_ICON_MARGIN);
    const fovy = Number.isFinite(pose.fovy) ? pose.fovy : Math.PI / 3;
    const metresPerPixelPerMetre =
      (2 * Math.tan(fovy / 2)) / Math.max(1, height);
    const viewer = pose.position;
    const inverseRadii = WGS84.oneOverRadii;
    const cx = viewer.x * inverseRadii.x;
    const cy = viewer.y * inverseRadii.y;
    const cz = viewer.z * inverseRadii.z;
    const limbSquared = cx * cx + cy * cy + cz * cz - 1;
    const activeId = layerState._activeCameraId;
    const project = screenProjector(pose, width, height);
    const pass = (layerState._viewPassId = (layerState._viewPassId || 0) + 1);
    const previousBand = layerState._glowBand;
    const band = resolveGlowAltitudeBand(pose.height, previousBand);
    layerState._glowBand = band;
    atlas?.beginPass(pose);
    const filters = layerState._feedFilters;
    const filterMask =
      (filters.video !== false ? 1 : 0) |
      (filters.still !== false ? 2 : 0) |
      (filters.unknown !== false ? 4 : 0);

    // Drawn terrain probe when zoomed into city/street bands on a globe stack.
    const heights = heightsOf(layerState._viewer);
    const globe = findGlobe(layerState._viewer);
    const groundHeight =
      band >= 2 &&
      findQuery(layerState._viewer) &&
      globe?.isGlobeVisible?.() === true
        ? (lon, lat) => heights.now({ lon, lat }, { against: 'terrain' })
        : null;
    const surface = globe?.surfaceVersion?.() ?? 0;
    const terrainSettled = globe?.isSettled?.('terrain') ?? true;
    let groundReads = groundHeight ? VIEW_GROUND_READS : 0;
    let offscreenReads = groundReads / 2;
    const regrounded = [];

    const shown = [];
    const focusRange = Math.max(
      25_000,
      Number.isFinite(pose.height) ? pose.height : 50_000,
    );

    if (band <= 2) {
      const cellPx =
        band === 0
          ? GLOW_BAND_MACRO_CELL_PX
          : band === 1
            ? GLOW_BAND_REGIONAL_CELL_PX
            : GLOW_BAND_CITY_MIN_SEP_PX;
      const cellM = cellPx * metresPerPixelPerMetre * focusRange;
      const level = resolveGlowCellLevel(band, previousBand, cellM);
      const cache = getGlowWorldBuckets(band, level, filterMask, activeId);
      layerState._glowClusters = cache.clustersByWinnerId;
      const buckets = cache.buckets;
      const maxMarks = band === 2 ? GLOW_BAND_CITY_MAX_MARKS : Infinity;

      for (let i = 0; i < buckets.length; i++) {
        const bucket = buckets[i];
        const record = bucket.winner;
        const position = record.position;
        if (!position) continue;
        const vx = position.x * inverseRadii.x - cx;
        const vy = position.y * inverseRadii.y - cy;
        const vz = position.z * inverseRadii.z - cz;
        const vtDotVc = -(vx * cx + vy * cy + vz * cz);
        if (
          limbSquared < 0
            ? vtDotVc > 0
            : vtDotVc > limbSquared &&
              (vtDotVc * vtDotVc) / (vx * vx + vy * vy + vz * vz) > limbSquared
        )
          continue;
        let screen = project(position);
        if (
          !screen ||
          screen.x < minX ||
          screen.x > maxX ||
          screen.y < minY ||
          screen.y > maxY
        )
          continue;
        if (band === 2 && groundReads > 0 && !record.regroundPending) {
          const range = distance(position, viewer);
          const prior = record.groundPrior;
          const drawn = prior?.source === 'drawn-terrain';
          const unanswered =
            !Number.isFinite(prior?.ellipsoid) ||
            prior.source === 'geoid-fallback';
          if (
            unanswered ||
            (drawn &&
              (prior.rangeM > 2 * range ||
                prior.surface !== surface ||
                (!prior.settled && terrainSettled)))
          ) {
            const onScreen =
              screen.x >= 0 &&
              screen.x <= width &&
              screen.y >= 0 &&
              screen.y <= height;
            if (onScreen || offscreenReads > 0) {
              groundReads--;
              if (!onScreen) offscreenReads--;
              const ground = groundHeight(record.camera.lon, record.camera.lat);
              if (Number.isFinite(ground)) {
                const read = {
                  rangeM: range,
                  surface,
                  settled: terrainSettled,
                };
                if (drawn && Math.abs(ground - prior.ellipsoid) < 1)
                  Object.assign(prior, read);
                else if (record.frustumGeometry) {
                  record.regroundPending = true;
                  regrounded.push([record, ground, read]);
                } else parts.ground.adoptDrawnGround(record, ground, read);
              }
            }
          }
        }
        record.viewPass = pass;
        const style = atlas
          ? atlas.bucketFields(
              bucket.style,
              record,
              band,
              bucket.summary.majorityKind,
              bucket.winnerRank === 99,
            )
          : drawableGlowStyle(bucket.style);
        record._glowStyle = style;
        record._glowImage = style.image;
        record._glowColor = style.color;
        record._glowScale = style.scale;
        record._glowScaleByDistance = style.scaleByDistance;
        record._glowFadeByDistance = style.fadeByDistance;
        shown.push(record);
        if (shown.length >= maxMarks) break;
      }
    } else {
      // Band 3 (< 20 km): street-level camera glyphs + coverage cone + shared mounts.
      layerState._glowClusters = EMPTY_GLOW_CLUSTERS;
      layerState._glowCellLevel = -1;
      for (const record of layerState._records) {
        const position = record.position;
        if (!position) continue;
        const kind = cctvVisualFeedKind(record.camera);
        if (filters[kind] === false) continue;
        const vx = position.x * inverseRadii.x - cx;
        const vy = position.y * inverseRadii.y - cy;
        const vz = position.z * inverseRadii.z - cz;
        const vtDotVc = -(vx * cx + vy * cy + vz * cz);
        if (
          limbSquared < 0
            ? vtDotVc > 0
            : vtDotVc > limbSquared &&
              (vtDotVc * vtDotVc) / (vx * vx + vy * vy + vz * vz) > limbSquared
        )
          continue;
        const screen = project(position);
        if (
          !screen ||
          screen.x < minX ||
          screen.x > maxX ||
          screen.y < minY ||
          screen.y > maxY
        )
          continue;
        if (groundReads > 0 && !record.regroundPending) {
          const range = distance(position, viewer);
          const prior = record.groundPrior;
          const drawn = prior?.source === 'drawn-terrain';
          const unanswered =
            !Number.isFinite(prior?.ellipsoid) ||
            prior.source === 'geoid-fallback';
          if (
            unanswered ||
            (drawn &&
              (prior.rangeM > 2 * range ||
                prior.surface !== surface ||
                (!prior.settled && terrainSettled)))
          ) {
            const onScreen =
              screen.x >= 0 &&
              screen.x <= width &&
              screen.y >= 0 &&
              screen.y <= height;
            if (onScreen || offscreenReads > 0) {
              groundReads--;
              if (!onScreen) offscreenReads--;
              const ground = groundHeight(record.camera.lon, record.camera.lat);
              if (Number.isFinite(ground)) {
                const read = {
                  rangeM: range,
                  surface,
                  settled: terrainSettled,
                };
                if (drawn && Math.abs(ground - prior.ellipsoid) < 1)
                  Object.assign(prior, read);
                else if (record.frustumGeometry) {
                  record.regroundPending = true;
                  regrounded.push([record, ground, read]);
                } else parts.ground.adoptDrawnGround(record, ground, read);
              }
            }
          }
        }
        record.viewPass = pass;
        shown.push(record);
        const isActive = record.camera.id === activeId;
        const streetStyle = atlas
          ? atlas.streetFields(record, kind, isActive)
          : isActive
            ? STREET_ACTIVE_GLOW_STYLE
            : kind === 'video'
              ? STREET_VIDEO_GLOW_STYLE
              : kind === 'still'
                ? STREET_STILL_GLOW_STYLE
                : STREET_UNKNOWN_GLOW_STYLE;
        record._glowStyle = streetStyle;
        record._glowImage = streetStyle.image;
        record._glowColor = streetStyle.color;
        record._glowScale = streetStyle.scale;
        record._glowScaleByDistance = streetStyle.scaleByDistance;
        record._glowFadeByDistance = streetStyle.fadeByDistance;
      }
      spreadSharedMounts(shown, pose, metresPerPixelPerMetre, pass);
    }

    // Diff ONLY `previous ∪ shown` instead of sweeping all 27k+ records.
    const previous = layerState._viewRecords;
    const writes = [];
    let coverageChanged = false;
    let cardsChanged = false;

    for (let i = 0; i < previous.length; i++) {
      const record = previous[i];
      if (record.viewPass === pass) continue;
      if (!record.viewGrouped) {
        record.viewGrouped = true;
        const id = record.camera.id;
        coverageChanged ||= layerState._coverageCohort?.has(id);
        cardsChanged ||=
          layerState._cardIds?.has(id) || layerState._hoverCardId === id;
      }
      let hideFields = GLOW_HIDE_FIELDS;
      if (record.spreadPosition) {
        record.spreadOffset = null;
        record.spreadPosition = null;
        hideFields = { show: false, pos: copyPoint(record.position) };
      }
      const item = patchedCameraIcon(record.camera.id, hideFields);
      if (item) writes.push(item);
    }

    for (let i = 0; i < shown.length; i++) {
      const record = shown[i];
      if (record.viewGrouped !== false) {
        record.viewGrouped = false;
        const id = record.camera.id;
        coverageChanged ||= layerState._coverageCohort?.has(id);
        cardsChanged ||=
          layerState._cardIds?.has(id) || layerState._hoverCardId === id;
      }
      let fields = record._glowStyle ?? {
        show: true,
        image: record._glowImage,
        imageLod: undefined,
        color: record._glowColor,
        scale: record._glowScale,
        scaleByDistance: record._glowScaleByDistance,
        fadeByDistance: record._glowFadeByDistance,
      };
      // Guard: never write a stemmed axis-rotated sprite in orbital/continental
      // bands (<= 1), preventing stale street-tier sprites from appearing high up.
      if (band <= 1 && fields.rotationMode === 'axis') {
        fields = {
          ...fields,
          image: glowSpriteForKind(
            cctvVisualFeedKind(record.camera),
            band === 0,
          ),
          size: [CAMERA_ICON_PX, CAMERA_ICON_PX],
          anchor: 'center',
          rotationMode: undefined,
          alignedAxis: undefined,
        };
      }
      if (record.spreadPass === pass) {
        const drawn = layerState._icons?.item(record.camera.id)?.pos;
        if (!drawn || !samePoint(drawn, record.spreadPosition))
          fields = { ...fields, pos: copyPoint(record.spreadPosition) };
      } else if (record.spreadPosition) {
        record.spreadOffset = null;
        record.spreadPosition = null;
        fields = { ...fields, pos: copyPoint(record.position) };
      }
      const item = patchedCameraIcon(record.camera.id, fields);
      if (item) writes.push(item);
    }

    writeCameraIcons(writes);
    if (regrounded.length) queueMicrotask(() => reground(regrounded));
    const changed =
      previous.length !== shown.length ||
      previous.some((record) => record.viewPass !== pass);
    if (changed) layerState._viewRecords = shown;
    if (coverageChanged) refreshCoverageStyles();
    else if (layerState._showProjection && activeId) {
      syncProjectionFrustumOcclusion(layerState._recordById?.get(activeId));
    }
    if (cardsChanged) parts.cards.pushAmbientCardEntries();
    return changed;
  }

  /**
   * Cameras that have geometry take the drawn terrain after the pass that
   * read it, then the view is passed again from their new positions.
   */
  function reground(entries) {
    let changed = false;
    for (const [record, ground, read] of entries) {
      record.regroundPending = false;
      changed =
        parts.ground.adoptDrawnGround(record, ground, read) !== null || changed;
    }
    if (!changed) return;
    if (refreshHorizonCulling()) parts.geometryQueue.enqueueViewGeometry();
    parts.presentation.notifyListeners();
  }

  /**
   * Cameras on one mount would draw as one icon with several callouts. Among
   * icon candidates, those within VIEW_SITE_M horizontally get draw positions
   * side by side in id order, `VIEW_SITE_SPREAD_PX` apart on screen. A mate
   * absorbed by a count keeps its place in the row. Geometry and cards stay
   * on the mount.
   */
  function spreadSharedMounts(shown, pose, metresPerPixelPerMetre, pass) {
    const { right, direction, position: eye } = pose;
    if (!right || !direction || shown.length < 2) return;
    const grid = new Map();
    const mounts = [];
    const axes = eastNorthUp(eye);
    for (const record of shown) {
      // Sea-level coordinates compare horizontal distance across longitude
      // and latitude boundaries, including the antimeridian.
      const p = fromDegrees(record.camera.lon, record.camera.lat, 0);
      const col = Math.floor(dot(p, axes.x) / VIEW_SITE_M);
      const row = Math.floor(dot(p, axes.y) / VIEW_SITE_M);
      let mount;
      for (let i = col - 1; !mount && i <= col + 1; i++)
        for (let j = row - 1; !mount && j <= row + 1; j++)
          mount = grid
            .get(`${i}:${j}`)
            ?.find((site) => distance(p, site.p) <= VIEW_SITE_M);
      if (!mount) {
        mount = { p, mates: [] };
        mounts.push(mount);
        const key = `${col}:${row}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(mount);
      }
      mount.mates.push(record);
    }
    for (const { mates } of mounts) {
      if (mates.length < 2) continue;
      mates.sort((a, b) => a.camera.id.localeCompare(b.camera.id));
      for (let i = 0; i < mates.length; i++) {
        const record = mates[i];
        const p = record.position;
        // A pixel's width on the ground grows with depth along the view.
        const depth =
          (p.x - eye.x) * direction.x +
          (p.y - eye.y) * direction.y +
          (p.z - eye.z) * direction.z;
        const px = (i - (mates.length - 1) / 2) * VIEW_SITE_SPREAD_PX;
        record.spreadPx = px;
        const metres = px * metresPerPixelPerMetre * depth;
        record.spreadOffset = scale(right, metres);
        record.spreadPosition = add(p, record.spreadOffset);
        record.spreadPass = pass;
      }
    }
  }

  /** Only counts visible outside the HUD push the active icon aside. */
  function clearActiveOfCounts(project, pose, metresPerPixelPerMetre, pass) {
    const markers = layerState._counts?.markers;
    for (const marker of markers ?? []) marker.besideActive = false;
    if (!layerState._activeCameraId) return;
    const record = layerState._recordById.get(layerState._activeCameraId);
    if (
      record?.viewPass !== pass ||
      !markers?.length ||
      !pose.right ||
      !pose.direction
    )
      return;
    const spread = record.spreadPass === pass;
    const p = spread ? record.spreadPosition : record.position;
    const screen = project(p);
    if (!screen) return;
    const { x, y } = screen;
    const half =
      (CAMERA_ICON_PX * 1.25 * iconScaleAt(distance(p, pose.position))) / 2;
    const spans = [];
    for (const marker of markers) {
      const at = project(marker.pos);
      if (
        !at ||
        Math.abs(y - at.y) >= marker.height / 2 + half + COUNT_MERGE_GAP_PX
      )
        continue;
      marker.besideActive = true;
      if (marker.hudHidden) continue;
      const reach = marker.width / 2 + half + COUNT_MERGE_GAP_PX;
      spans.push([at.x - reach, at.x + reach]);
    }
    // Leave the entire overlapping interval, including an adjacent count.
    spans.sort((a, b) => a[0] - b[0]);
    let left = Infinity,
      right = -Infinity;
    for (const [start, end] of spans) {
      if (start >= right) {
        if (left < x && x < right) break;
        left = start;
        right = end;
      } else right = Math.max(right, end);
    }
    if (!(left < x && x < right)) return;
    const shift = x - left < right - x ? left - x : right - x;
    const depth = dot(sub(p, pose.position), pose.direction);
    const offset = scale(pose.right, shift * metresPerPixelPerMetre * depth);
    record.spreadOffset = spread ? add(record.spreadOffset, offset) : offset;
    record.spreadPosition = add(record.position, record.spreadOffset);
    record.spreadPass = pass;
  }

  /**
   * Canvas coordinates for world positions, from the eye's pose by the
   * renderer's perspective projection (geo/frustum.js): one pose read per
   * pass rather than a renderer projection per point, which dominated the
   * pass on a large catalog. Null behind the eye or before its near plane.
   * A pose with no perspective field of view is projected by the renderer,
   * point by point.
   * @returns {(position: {x: number, y: number, z: number}) =>
   *   ({x: number, y: number}|null)}
   */
  function screenProjector(pose, width, height) {
    if (Number.isFinite(pose.fovy) && Number.isFinite(pose.aspectRatio)) {
      return poseProjector(pose, width, height, layerState._scratchViewScreen);
    }
    const query = findQuery(layerState._viewer);
    return (position) => query?.project(position) ?? null;
  }

  /**
   * A grid cell fixed to the ground: `cellM` rounded up to a power of two
   * metres, so the cell (and its winner) only changes when the camera's
   * distance crosses a doubling: a level pan keeps it, a tilted pan or a zoom
   * can move cameras near the edge of a step to the next one.
   */
  function worldCellKey(record, cellM) {
    const level = Math.ceil(Math.log2(cellM));
    const { lat, lon } = record.camera;
    // A camera's key changes only with the level (or an edited position), so
    // it is kept per level.
    if (
      record.viewCellLevel === level &&
      record.viewCellLat === lat &&
      record.viewCellLon === lon
    )
      return record.viewCellKey;
    const latStep = 2 ** level / 111_320;
    const row = Math.floor(lat / latStep);
    const rowLat = toRadians((row + 0.5) * latStep);
    const lonStep = latStep / Math.max(0.05, Math.cos(rowLat));
    record.viewCellLevel = level;
    record.viewCellLat = lat;
    record.viewCellLon = lon;
    record.viewCellKey = `${level}:${row}:${Math.floor(lon / lonStep)}`;
    return record.viewCellKey;
  }

  /**
   * Hides every per-record CCTV visual without recomputing coverage membership or
   * styles. Disabling makes every visibility branch false, so a direct sweep is
   * sufficient; live viewshed primitives still require explicit destruction.
   *
   * @param {Object[]} records CCTV runtime records.
   * @param {(record: Object) => void} destroyVolume Viewshed teardown callback.
   * @param {string|null} [activeCameraId=null] Active camera whose activation probe must be re-armed.
   */

  function hideCctvRecordVisuals(
    records,
    destroyVolume,
    activeCameraId = null,
  ) {
    for (const record of Array.isArray(records) ? records : []) {
      if (record) {
        record.probeClampRangeM = null;
        // A probe still to answer no longer lands.
        record.probeToken = (record.probeToken || 0) + 1;
        record.frustumOcclusionMask = 0;
        record.frustumOcclusionEye = null;
        record.viewshedOccluded = false;
        if (record.camera?.id === activeCameraId) record.activationDone = false;
      }
      for (const entity of record?.coverageEntities || []) entity.show = false;
      parts.drawSets.writeLines(record?.coverageEntities);
      if (record?.viewshedVolume) destroyVolume?.(record);
      const plane = record?.projection?.plane;
      if (plane?.show) {
        plane.show = false;
        parts.drawSets.writePlane(plane);
      }
    }
  }

  function hideViewIcons() {
    const writes = [];
    for (const record of layerState._viewRecords) {
      record.viewGrouped = true;
      record._glowStyle = null;
      const fields = record.spreadPosition
        ? { show: false, pos: copyPoint(record.position) }
        : GLOW_HIDE_FIELDS;
      record.spreadOffset = record.spreadPosition = null;
      const item = patchedCameraIcon(record.camera.id, fields);
      if (item) writes.push(item);
    }
    writeCameraIcons(writes);
  }

  function hideCctvVisuals() {
    hideCctvRecordVisuals(
      layerState._records,
      destroyViewshedVolume,
      layerState._activeCameraId,
    );
    parts.projection.clearProjectionOverlay();
    if (layerState._icons) layerState._icons.show = false;
    layerState._counts?.hide();
    parts.projection.pauseInactiveProjectionFeeds(null);
  }

  /** Applies coverage visibility/style state and lazily builds eligible sets. */

  /**
   * A shown glow-mode camera's icon fields for the coverage pass: the atlas
   * fields its glow pass chose (or the active badge), else the active glyph,
   * else its glow-band style.
   */
  function glowIconFields(record, showActiveGlyph) {
    if (atlas && record._glowStyle)
      return showActiveGlyph
        ? atlas.activeIconFields(record)
        : record._glowStyle;
    if (showActiveGlyph)
      return {
        ...ACTIVE_ICON_STYLE,
        scale: layerState._glowBand === 3 ? 1.25 : 1.15,
        scaleByDistance:
          layerState._glowBand === 3 ? CAMERA_SCALE_BY_DISTANCE : undefined,
        fadeByDistance: undefined,
      };
    if (record._glowImage)
      return {
        image: record._glowImage,
        imageLod: undefined,
        color: record._glowColor ?? WHITE_COLOR,
        scale: record._glowScale ?? 1.0,
        scaleByDistance: record._glowScaleByDistance,
        fadeByDistance: record._glowFadeByDistance,
      };
    return { ...cameraIconStyleFor(record), scale: 1.0 };
  }

  /** Cache the active monitor plane's ECEF frame for occlusion checks. */
  function ensureMonitorPlaneFrame(record) {
    if (!record) return null;
    if (record.monitorPlaneFrame) return record.monitorPlaneFrame;
    if (!record.frustumGeometry || !record.frustumPositions) return null;
    const frame = monitorPlaneFrame(
      record.camera,
      record.frustumGeometry,
      record.frustumPositions,
    );
    record.monitorPlaneFrame = frame;
    return frame;
  }

  /**
   * Apply a monitor-plane occlusion mask to a camera record's coverage rays and
   * viewshed volume, writing only when visibility actually changes. The monitor
   * cap border (`role === 'cap'`) is never occluded.
   */
  function applyRecordFrustumOcclusion(record, mask, planeShowing) {
    const prevMask = record.frustumOcclusionMask || 0;
    record.frustumOcclusionMask = mask;
    let changed = false;
    const entities = record.coverageEntities || [];
    if (entities.length) {
      const coverageOn = layerState._coverageMode !== 'off';
      const inVisibleSet = Boolean(
        layerState._coverageVisibleIds?.has(record.camera?.id),
      );
      const baseShow = !!(
        layerState._enabled &&
        ((coverageOn && inVisibleSet) || planeShowing)
      );
      let linesChanged = false;
      for (const entity of entities) {
        const bit = planeShowing ? rayOcclusionBit(entity) : 0;
        const nextShow = baseShow && (bit === 0 || (mask & bit) === 0);
        if (entity.show !== nextShow) {
          entity.show = nextShow;
          linesChanged = true;
        }
      }
      if (linesChanged) {
        parts.drawSets.writeLines(entities);
        changed = true;
      }
    }
    const volumeOccluded =
      planeShowing && (mask & MONITOR_OCCLUDE_VOLUME) !== 0;
    if (record.viewshedOccluded !== volumeOccluded) {
      record.viewshedOccluded = volumeOccluded;
      if (record.viewshedItem) {
        parts.drawSets.setVolumeVisible?.(record.viewshedItem, !volumeOccluded);
        changed = true;
      }
    }
    return changed || prevMask !== mask;
  }

  // Float64Array avoids V8 HeapNumber boxing when writing 3 IEEE-754 doubles
  // per tick into the scratch buffer and per-record eye cache.
  const _occlusionEyeScratch = new Float64Array(3);

  function writeCachedOcclusionEye(record, ex, ey, ez, frame) {
    const cachedEye = record.frustumOcclusionEye;
    const cachedVec = record._frustumOcclusionEyeVec;
    if (!cachedVec || !cachedEye) {
      const vec = new Float64Array(3);
      vec[0] = ex;
      vec[1] = ey;
      vec[2] = ez;
      record._frustumOcclusionEyeVec = vec;
      record.frustumOcclusionEye = {
        get x() {
          return vec[0];
        },
        get y() {
          return vec[1];
        },
        get z() {
          return vec[2];
        },
        frame,
      };
    } else {
      cachedVec[0] = ex;
      cachedVec[1] = ey;
      cachedVec[2] = ez;
      if (cachedEye.frame !== frame) cachedEye.frame = frame;
    }
  }

  function clearCachedOcclusionEye(record) {
    record.frustumOcclusionEye = null;
    record._frustumOcclusionEyeVec = null;
  }

  /**
   * Keep the active camera's 4 frustum corner rays and translucent viewshed
   * volume occluded whenever they project across the active monitor video quad
   * from the current viewer eye (front or rear hemisphere). Early-returns on
   * unchanged eye/frame with zero writes or allocations.
   * @param {Object|null} record - Active camera record.
   * @param {{force?: boolean}} [options]
   * @returns {boolean} True when occlusion state or visibility changed.
   */
  function syncProjectionFrustumOcclusion(record, options = null) {
    if (!record || !layerState._viewer) return false;
    const force = Boolean(options?.force);
    const planeShowing = !!(
      layerState._enabled &&
      layerState._showProjection &&
      record.camera?.id === layerState._activeCameraId &&
      !parts.model.isBrowserOverlayCamera(record.camera)
    );
    if (!planeShowing) {
      clearCachedOcclusionEye(record);
      if (!record.frustumOcclusionMask && !record.viewshedOccluded)
        return false;
      return applyRecordFrustumOcclusion(record, 0, false);
    }
    const cameraPort = findCamera(layerState._viewer);
    let ex;
    let ey;
    let ez;
    if (typeof cameraPort?.positionInto === 'function') {
      const filled = cameraPort.positionInto(_occlusionEyeScratch);
      if (!filled) return false;
      ex = _occlusionEyeScratch[0];
      ey = _occlusionEyeScratch[1];
      ez = _occlusionEyeScratch[2];
    } else {
      const eye = cameraPort?.pose()?.position;
      if (!eye) return false;
      ex = eye.x;
      ey = eye.y;
      ez = eye.z;
    }
    const frame = ensureMonitorPlaneFrame(record);
    if (!frame) return false;
    const cachedEye = record.frustumOcclusionEye;
    const cachedVec = record._frustumOcclusionEyeVec;
    if (
      !force &&
      cachedEye &&
      cachedVec &&
      cachedEye.frame === frame &&
      cachedVec[0] === ex &&
      cachedVec[1] === ey &&
      cachedVec[2] === ez
    )
      return false;
    writeCachedOcclusionEye(record, ex, ey, ez, frame);
    const previousMask = force ? 0 : record.frustumOcclusionMask || 0;
    const nextMask = monitorPlaneOcclusionMaskXYZ(
      ex,
      ey,
      ez,
      frame,
      previousMask,
    );
    if (!force && nextMask === (record.frustumOcclusionMask || 0)) return false;
    return applyRecordFrustumOcclusion(record, nextMask, true);
  }

  function refreshCoverageStyles() {
    const activeRecord = parts.selection.getActiveRecord();
    parts.geometry.ensureActiveCoverageEntities(activeRecord);
    const activeId = activeRecord?.camera.id || null;
    const cohort = parts.geometry.buildCoverageVisibleSet(activeRecord);
    layerState._coverageCohort = cohort;
    const coverageVisible = new Set();
    for (const id of cohort) {
      if (!layerState._recordById.get(id)?.viewGrouped) coverageVisible.add(id);
    }
    // Drawn coverage needs geometry too (geometryQueue's working set).
    layerState._coverageVisibleIds = coverageVisible;
    const coverageOn = layerState._coverageMode !== 'off';
    const viewshedOn = layerState._coverageMode === 'viewshed';
    if (coverageOn) {
      parts.geometry.ensureVisibleCoverageEntities(
        layerState._records,
        coverageVisible,
      );
    }
    const viewerEye = findCamera(layerState._viewer)?.pose()?.position ?? null;
    // Only changed icons are written, in one go after the pass, so across a
    // large catalog only the changed rows upload.
    const glowMode = presentation?.markerMode === 'glow';
    const restyled = [];
    for (const record of layerState._records) {
      const isActive = record.camera.id === activeId;
      // In glow mode, hidden records are already `show: false`; skip icon diffing
      // so activation/coverage refreshes never touch 27k+ hidden rows.
      if (!glowMode || !record.viewGrouped) {
        const showActiveGlyph =
          isActive && (!glowMode || layerState._glowBand >= 2);
        const iconFields = glowMode
          ? glowIconFields(record, showActiveGlyph)
          : {
              ...cameraIconStyleFor(record),
              scale: isActive ? 1.25 : 1.0,
            };
        const icon = patchedCameraIcon(record.camera.id, iconFields);
        if (icon) restyled.push(icon);
      }

      if (
        layerState._enabled &&
        isActive &&
        !parts.model.isBrowserOverlayCamera(record.camera) &&
        (parts.model.isExplicitActiveCamera(record.camera.id) ||
          parts.model.isPrefetchAltitudeAllowed()) &&
        (layerState._showProjection ||
          parts.model.isVideoFeedCamera(record.camera))
      ) {
        parts.projection.ensureProjectionRuntime(record);
      }
      // One live plane in the world at a time: only the active camera's
      // far cap carries the monitor plane; idle neighbors get the faint
      // wireframe only.
      const planeShowing = !!(
        layerState._enabled &&
        layerState._showProjection &&
        isActive &&
        !parts.model.isBrowserOverlayCamera(record.camera)
      );

      let occlusionMask = 0;
      if (planeShowing && viewerEye) {
        const frame = ensureMonitorPlaneFrame(record);
        if (frame) {
          occlusionMask = monitorPlaneOcclusionMask(
            viewerEye,
            frame,
            record.frustumOcclusionMask || 0,
          );
          writeCachedOcclusionEye(
            record,
            viewerEye.x,
            viewerEye.y,
            viewerEye.z,
            frame,
          );
        }
      } else {
        clearCachedOcclusionEye(record);
      }
      record.frustumOcclusionMask = occlusionMask;
      const volumeOccluded =
        planeShowing && (occlusionMask & MONITOR_OCCLUDE_VOLUME) !== 0;
      record.viewshedOccluded = volumeOccluded;

      const inVisibleSet = coverageVisible.has(record.camera.id);
      // A synthetic bearing (headingConfidence 'low', no human calibration)
      // draws its wireframe dashed so a guessed facing is visibly provisional
      // rather than rendering identically to a surveyed one.
      const bearingEstimated = isHeadingEstimated(record.camera);
      const baseShow = !!(
        layerState._enabled &&
        ((coverageOn && inVisibleSet) || planeShowing)
      );
      for (const entity of record.coverageEntities || []) {
        // The frustum wireframe is part of the projection representation —
        // force it on for the active camera and let it read through geometry
        // via depthFailMaterial (polylines have no disableDepthTestDistance).
        // Corner rays that project across the active monitor video quad from
        // the current viewpoint (front or rear) stay hidden so wireframe or
        // depth-fail lines never cut across the video feed; the cap border
        // frame always remains shown.
        const bit = planeShowing ? rayOcclusionBit(entity) : 0;
        entity.show = baseShow && (bit === 0 || (occlusionMask & bit) === 0);
        if (!entity.role) continue;
        // Viewshed mode swaps the cyan/green scheme for the camera's own hue so
        // adjacent cones read as distinct coverage claims; the
        // active camera keeps its width/alpha emphasis in both schemes.
        const hue = viewshedOn ? record.viewshedColors || null : null;
        entity.dashed = bearingEstimated;
        if (entity.role === 'cap') {
          entity.color = hue
            ? isActive
              ? hue.lineActive
              : hue.line
            : isActive
              ? ACTIVE_COVERAGE_CENTER
              : IDLE_COVERAGE_CENTER_MUTED;
          entity.widthPx = isActive ? 2.2 : 1.0;
          entity.depthFailColor = planeShowing
            ? hue
              ? withAlpha(hue.line, 0.26)
              : ACTIVE_COVERAGE_CENTER_DEPTHFAIL
            : null;
        } else {
          entity.color = hue
            ? isActive
              ? hue.lineActive
              : withAlpha(hue.line, 0.6)
            : isActive
              ? ACTIVE_COVERAGE_EDGE
              : IDLE_COVERAGE_EDGE_MUTED;
          entity.widthPx = isActive ? 1.8 : 0.9;
          entity.depthFailColor = planeShowing
            ? hue
              ? withAlpha(hue.line, 0.18)
              : ACTIVE_COVERAGE_EDGE_DEPTHFAIL
            : null;
        }
      }
      parts.drawSets.writeLines(record.coverageEntities);

      // Viewshed volume lifecycle: exists iff enabled + viewshed mode + in the
      // visible set. Rebuild on active-tint flips (rare); otherwise leave the
      // primitive alone so idle refreshes never churn geometry.
      const wantVolume = !!(
        layerState._enabled &&
        viewshedOn &&
        inVisibleSet &&
        record.frustumPositions
      );
      if (wantVolume) {
        if (!record.viewshedVolume || record.viewshedActiveTint !== isActive) {
          rebuildViewshedVolume(record, isActive);
        } else if (record.viewshedItem) {
          parts.drawSets.setVolumeVisible?.(
            record.viewshedItem,
            !volumeOccluded,
          );
        }
      } else if (record.viewshedVolume) {
        destroyViewshedVolume(record);
      }

      if (record.projection) {
        parts.projection.setPlaneVisible(record.projection, planeShowing);
      }
    }

    writeCameraIcons(restyled);
    if (layerState._icons) layerState._icons.show = !!layerState._enabled;
    parts.projection.pauseInactiveProjectionFeeds(activeId);
  }

  /**
   * Reports whether the photorealistic tiles the scene draws have finished
   * loading the tiles in view. Shared mesh-floor sampling is gated on this so
   * a one-shot cell never bakes in a miss from still-streaming tiles.
   *
   * Only the photoreal regime (the globe hidden under the tiles) can be
   * ready: on a globe stack the tiles are hidden, and the shared sampler can
   * only inspect tiles that are drawn, so a sample taken against them would
   * silently miss. The tiles' readiness is the globe
   * port's (`isSettled('tiles')`), true as well when no tiles are drawn.
   *
   * @returns {boolean} True when the regime is photoreal and its tiles in
   *   view have loaded.
   */

  function projectionTilesReady() {
    const globe = layerState._viewer ? findGlobe(layerState._viewer) : null;
    if (!globe || globe.isGlobeVisible?.() !== false) return false;
    return globe.isSettled('tiles') === true;
  }

  /**
   * Converts a computeFrustumGeometry result into the ECEF positions the
   * drawn items consume. Fresh objects per call (geometry updates are rare —
   * slider/save/activation — and items must never share scratch objects).
   * @param {Object} geometry - Result of computeFrustumGeometry.
   * @returns {{ mount: object, capCenter: object, tl: object, tr: object,
   *   br: object, bl: object, label: object }} ECEF points with x, y and z.
   */

  function frustumCartesians(geometry) {
    const at = (p) => fromDegrees(p.lon, p.lat, p.alt);
    return {
      mount: at(geometry.mount),
      capCenter: at(geometry.capCenter),
      tl: at(geometry.corners.tl),
      tr: at(geometry.corners.tr),
      br: at(geometry.corners.br),
      bl: at(geometry.corners.bl),
      label: fromDegrees(
        geometry.topCenter.lon,
        geometry.topCenter.lat,
        geometry.topCenter.alt + 1.2,
      ),
    };
  }

  /**
   * Creates the five lines that visualize a camera's pitched frustum: 4
   * corner rays (mount → far-plane corner) + the closed far-plane rectangle,
   * as line handles the layer restyles and then writes to its coverage set.
   * Item ids use the `cctv-<id>-<role>` scheme in pickIds.js:
   * ray-tl / ray-tr / ray-br / ray-bl / cap.
   * @param {Object} record - Camera record.
   * @returns {Object[]} Array of five coverage line handles.
   */

  function buildCoverageEntities(record) {
    const { camera } = record;
    // Prefer the record's already-refined geometry. Lazy creation commonly
    // happens after the staggered ground pass; recomputing from the catalog
    // prior here would regress the camera to its pre-sampled datum.
    let geometry = record.frustumGeometry;
    let positions = record.frustumPositions;
    if (!geometry || !positions) {
      geometry = parts.geometry.computeFrustumGeometry(
        camera,
        parts.ground.groundPriorAltFor(record),
        record.probeClampRangeM,
      );
      positions = frustumCartesians(geometry);
      record.frustumGeometry = geometry;
      record.frustumPositions = positions;
      record.monitorPlaneFrame = monitorPlaneFrame(camera, geometry, positions);
      record.position = positions.mount;
      moveCameraIcon(record);
    }

    const line = (name, role) => ({
      id: `cctv-${camera.id}-${name}`,
      cameraId: camera.id,
      role,
      positions: null,
      widthPx: 1.2,
      color: IDLE_COVERAGE_COLOR,
      dashed: false,
      depthFailColor: null,
      show: true,
    });
    const entities = [
      line('ray-tl', 'edge'),
      line('ray-tr', 'edge'),
      line('ray-br', 'edge'),
      line('ray-bl', 'edge'),
      line('cap', 'cap'),
    ];
    placeCoverageLines(entities, positions);
    parts.drawSets.writeLines(entities);
    return entities;
  }

  /**
   * Put a camera's five coverage line handles on its frustum positions (not
   * written: the caller writes them).
   * @param {Object[]} entities - The record's coverage handles.
   * @param {Object} positions - frustumCartesians shape.
   */
  function placeCoverageLines(entities, positions) {
    if (!(entities?.length >= 5)) return;
    entities[0].positions = [positions.mount, positions.tl];
    entities[1].positions = [positions.mount, positions.tr];
    entities[2].positions = [positions.mount, positions.br];
    entities[3].positions = [positions.mount, positions.bl];
    entities[4].positions = [
      positions.tl,
      positions.tr,
      positions.br,
      positions.bl,
      positions.tl,
    ];
  }

  /**
   * The activation obstruction probe's one ray cast against the scene: the
   * first surface along the ray from `origin`. The layer's own lines, plane
   * and volumes are not ground, so the cast sees through them.
   * @param {{x: number, y: number, z: number}} origin - ECEF ray origin.
   * @param {{x: number, y: number, z: number}} direction - Unit ECEF direction.
   * @returns {Promise<{x: number, y: number, z: number}|null>} Null as well
   *   when the scene cannot cast rays.
   */

  async function obstructionHit(origin, direction) {
    const query = findQuery(layerState._viewer);
    if (!query) return null;
    return query.rayCast({ origin, direction }, { against: 'surface' });
  }

  /**
   * On a globe map, where the activation probe's axis meets the globe's
   * terrain: `{hit}`, `hit` null on a miss. Null when the globe is not shown
   * (the photoreal stack), where only the surface cast counts.
   * @returns {Promise<{hit: object|null}|null>}
   */
  async function terrainHit(origin, direction) {
    const viewer = layerState._viewer;
    if (findGlobe(viewer)?.isGlobeVisible?.() !== true) return null;
    const query = findQuery(viewer);
    if (!query) return null;
    return {
      hit: await query.rayCast({ origin, direction }, { against: 'terrain' }),
    };
  }

  /** Whether there is a query port to cast the activation probe through. */
  function canPickFromRay() {
    return typeof findQuery(layerState._viewer)?.rayCast === 'function';
  }

  /** Removes the layer's coverage lines from the scene. */
  function removeCoverageEntities() {
    parts.drawSets.clearLines();
  }

  /**
   * The camera a pick (a draw-port `Hit`: `event.hit`, `query.pick`)
   * names: an item of the layer's own sets that its record still draws.
   * @param {{set: string, id: string, meta?: object}|null} hit
   * @returns {string|null} Camera ID, or null if the pick is not a CCTV item.
   */

  function extractPickedCameraId(hit) {
    if (!hit || typeof hit.set !== 'string' || typeof hit.id !== 'string')
      return null;

    // A camera icon: its item id is the upstream camera id, so a sibling
    // may legitimately use the same string. A bare id match is not
    // ownership proof: the layer's own icon set must have drawn the pick.
    const icons = layerState._icons;
    if (icons && hit.set === icons.setId)
      return icons.has(hit.id) && layerState._recordById.has(hit.id)
        ? hit.id
        : null;

    // A coverage line or monitor plane: an item of the layer's own sets
    // that its record still draws.
    const role = parts.drawSets.roleOfSet(hit.set);
    if (!role) return null;
    const value = hit.meta?.cameraId;
    const record =
      typeof value === 'string' ? layerState._recordById.get(value) : null;
    if (!record) return null;
    const owns =
      role === 'coverage'
        ? Boolean(record.coverageEntities?.some((h) => h?.id === hit.id))
        : record.projection?.plane?.id === hit.id ||
          layerState._projectionEntities.some(
            (runtime) =>
              runtime?.cameraId === value && runtime.plane?.id === hit.id,
          );
    return owns ? value : null;
  }

  /**
   * The camera whose icon or coverage is under a screen position (CSS px),
   * from one pick; null when none is, or the pick throws.
   * @param {{x: number, y: number}} position
   * @returns {string|null}
   */
  function pickCameraIdAt(position) {
    if (layerState._counts?.pickedCell(position)) return null;
    let hit = null;
    try {
      hit = findQuery(layerState._viewer)?.pick(position.x, position.y) ?? null;
    } catch {
      hit = null;
    }
    return extractPickedCameraId(hit);
  }

  /**
   * Where the ambient cards can go this pass: the canvas size, and the
   * canvas position of a world point on the near side of the horizon (null
   * behind it or off the projection).
   * @returns {{width: number, height: number,
   *   screenOf: (position: object) => ({x: number, y: number}|null)}}
   */
  function cardView() {
    const viewer = layerState._viewer;
    const canvas = canvasOf(viewer);
    const query = findQuery(viewer);
    const eye = findCamera(viewer)?.pose()?.position;
    const horizon = eye ? horizonFrom(eye) : null;
    return {
      width: canvas?.clientWidth || canvas?.width || 0,
      height: canvas?.clientHeight || canvas?.height || 0,
      screenOf: (position) =>
        query && horizon?.isPointVisible(position)
          ? query.project(position)
          : null,
    };
  }

  /**
   * Removes (and destroys) a record's viewshed volume primitive, if any.
   * @param {Object} record - Camera record.
   */

  function destroyViewshedVolume(record) {
    if (!record) return;
    if (record.viewshedVolume)
      parts.drawSets.removeVolume(record.viewshedVolume);
    record.viewshedVolume = null;
    record.viewshedItem = null;
  }

  /**
   * (Re)builds a record's translucent viewshed volume from its CURRENT
   * frustumPositions — the same 5 Cartesians the wireframe draws, so the volume
   * is welded to the cone by construction. Called only where the wireframe
   * already rewrites (style refresh on mode/visible-set/active changes,
   * applyFrustumGeometry on pose edits) — no new update cadence, zero scene
   * queries.
   * @param {Object} record - Camera record.
   * @param {boolean} isActive - Active camera gets the brighter fill.
   */

  function rebuildViewshedVolume(record, isActive) {
    if (
      !layerState._viewer ||
      !record?.frustumPositions ||
      !record.viewshedColors
    ) {
      destroyViewshedVolume(record);
      return;
    }
    const colors = record.viewshedColors;
    const id = `cctv-${record.camera.id}-viewshed`;
    const item = frustumVolumeItem(
      id,
      record.frustumPositions,
      isActive ? colors.fillActive : colors.fill,
      !record.viewshedOccluded,
    );
    // Replaced where it is: the volume draws in the frame its old one did.
    parts.drawSets.writeVolume(item);
    record.viewshedVolume = id;
    record.viewshedItem = item;
    record.viewshedActiveTint = !!isActive;
  }

  return {
    projectionTilesReady,
    frustumCartesians,
    buildCoverageEntities,
    placeCoverageLines,
    obstructionHit,
    terrainHit,
    canPickFromRay,
    removeCoverageEntities,
    extractPickedCameraId,
    pickCameraIdAt,
    cardView,
    destroyViewshedVolume,
    rebuildViewshedVolume,
    createCameraIcons,
    destroyCameraIcons,
    addCameraIcon,
    moveCameraIcon,
    refreshCctvFocusStyles,
    applyCctvFocusDeemphasis,
    refreshHorizonCulling,
    atlasTierChanged: (pose) => atlas?.tierChanged(pose) ?? false,
    /** Whether the Atlas stems or a selection collapse are still animating. */
    atlasStemsAnimating: () => atlas?.animating === true,
    /** Whether a selection collapse/bloom/release is animating. */
    atlasSelectionAnimating: () => atlas?.selectionAnimating === true,
    /** Begin selection collapse for `cameraId` when Atlas styling is active. */
    beginAtlasSelection: (cameraId, onHandoff, options) =>
      atlas?.selectActive(cameraId, onHandoff, options) ?? null,
    /** Attach a deferred flight handoff callback to the active selection. */
    attachAtlasHandoff: (cameraId, onHandoff) =>
      atlas ? atlas.attachHandoff(cameraId, onHandoff) : false,
    /** End active selection so the marker regrows its stem. */
    endAtlasSelection: (cameraId) => atlas?.deselectActive(cameraId),
    /** Cancel any active selection collapse sequence. */
    resetAtlasSelection: () => atlas?.resetSelection(),
    /** Put the Atlas stems back in the ground (the layer was switched on). */
    resetAtlasStems: () => atlas?.resetStems(),
    atlasBadgeHalfPx: (active) => atlas?.badgeHalfPx(active) ?? 0,
    hideCctvRecordVisuals,
    hideViewIcons,
    hideCctvVisuals,
    refreshCoverageStyles,
    syncProjectionFrustumOcclusion,
    cctvVisualFeedKind,
  };
}
