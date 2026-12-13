import {
  canvasOf,
  drawOf,
  findCamera,
  findFrame,
  findGlobe,
  rendererOf,
} from '../../render/rendererOf.js';
import { poseSignature } from '../../render/camera/poseSignature.js';
import {
  createRenderPace,
  createScreenSpeed,
  paceHzForSpeed,
} from '../../renderPace.js';
import { heightsOf } from '../../queries/heights.js';
import { createCoverageMarkers } from '../../data/coverageMarkers.js';
import {
  fromDegreesInto,
  scaleToGeodeticSurface,
} from '../../geo/ellipsoid.js';
import { horizonFrom } from '../../geo/horizon.js';
import { distanceSquared } from '../../geo/vector.js';
import {
  approxDistanceKm,
  approxDistanceM,
} from '../../data/approxDistance.js';
import {
  PLACED_WAKE_MS,
  applyDisplayCourse,
  drawnVehicle,
  playbackMoving,
  updatePlayback,
} from '../../data/transitMovement.js';
import {
  COLD_CELL_FLUSH_MS,
  COLD_CELL_RETRY_MS,
  TRACK_MAX_GRADE,
  TRACK_PRIOR_ABOVE_M,
  TRACK_PRIOR_BELOW_M,
  TRACK_SAMPLE_GRID,
  TRACK_SAMPLE_MAX_CAMERA_M,
  TRACK_SAMPLE_MAX_AGE_MS,
  TRACK_SAMPLE_MAX_DIST_KM,
  TRACK_SAMPLE_REFRESH_MS,
  TRACK_SAMPLE_RETRY_MS,
  TRACK_SAMPLES_PER_FLUSH,
  TRACK_SETTLE_MPS,
  TRACK_SNAP_M,
  COLD_CELLS_PER_FLUSH,
  FLOOR_CELLS_BURST,
  FLOOR_CELLS_PER_MINUTE,
  FLOOR_WARM_MAX_DIST_KM,
  MARKER_PIXEL_SIZE,
  RAIL_CATEGORY_COLORS,
  RAIL_SCALE_BY_DISTANCE,
  UNSELECTED_TRAIN_ALPHA,
} from './policy.js';
import { placeOnPath } from './pathBinding.js';
import {
  fleetModelSet,
  loadFleetModelSet,
  resolveTransit,
  transitModelSpec,
} from '../../data/fleetModels.js';
import { createFleetModelLayer } from '../../data/fleetModelInstances.js';
import {
  MODEL_HANDOFF_MIN_PREWARM_PX,
  modelHandoffRangeM,
} from '../../data/iconTrueSize.js';
import { groundVehiclePartState } from '../../data/modelPartDrivers.js';
import {
  HEIGHT_SAMPLE_MAX_ALTITUDE_M,
  TIMETABLE_POSITION_ALPHA,
} from '../../data/transitPolicy.js';
import { transitIcon } from '../../data/transitIcons.js';
import {
  registerTransitViews,
  setTransitModelHandoff,
  transitViewQuadDiameterM,
  transitViewRef,
} from '../../data/transitViews.js';

/** How often the trains near enough for a model are gathered again (wall ms). */
const MODEL_CANDIDATES_MS = 500;

const SPRITE_PX = 64;
/** Icon tints (0..1 channels); frozen, so sharing one is safe. */
const FULL_TINT = Object.freeze([1, 1, 1, 1]);
const DIM_TINT = Object.freeze([1, 1, 1, UNSELECTED_TRAIN_ALPHA]);
/** The same, for a train a server placed from its timetable: dimmed. */
const TIMETABLE_TINT = Object.freeze([1, 1, 1, TIMETABLE_POSITION_ALPHA]);
const TIMETABLE_DIM_TINT = Object.freeze([
  1,
  1,
  1,
  UNSELECTED_TRAIN_ALPHA * TIMETABLE_POSITION_ALPHA,
]);

/** A view's tint: its category colour, see-through when dimmed. */
const viewTints = new Map();
function viewTint(category, dim) {
  const key = `${category}|${dim ? 1 : 0}`;
  let tint = viewTints.get(key);
  if (!tint) {
    const hex = RAIL_CATEGORY_COLORS[category] || RAIL_CATEGORY_COLORS.local;
    const n = Number.parseInt(hex.slice(1), 16);
    tint = Object.freeze([
      ((n >> 16) & 255) / 255,
      ((n >> 8) & 255) / 255,
      (n & 255) / 255,
      dim ? UNSELECTED_TRAIN_ALPHA : 1,
    ]);
    viewTints.set(key, tint);
  }
  return tint;
}

/** Layers built so far, so each one's draw set has an id of its own. */
let instances = 0;

/**
 * Draw one category's sprite: a filled disc in the category colour with a
 * dark rim and a white train front. Drawn once per category and reused. A
 * train a server placed from its timetable wears the hollow variant: the
 * disc is an open ring in the category colour, so it never reads as a
 * reported position.
 * @param {string} category
 * @param {boolean} [hollow]
 * @returns {HTMLCanvasElement}
 */
function drawSprite(category, hollow = false) {
  const canvas = document.createElement('canvas');
  canvas.width = SPRITE_PX;
  canvas.height = SPRITE_PX;
  const g = canvas.getContext('2d');
  const c = SPRITE_PX / 2;
  g.beginPath();
  g.arc(c, c, c - 3, 0, Math.PI * 2);
  if (hollow) {
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(10, 14, 20, 0.85)';
    g.stroke();
    g.lineWidth = 6;
    g.strokeStyle =
      RAIL_CATEGORY_COLORS[category] || RAIL_CATEGORY_COLORS.local;
    g.stroke();
  } else {
    g.fillStyle = RAIL_CATEGORY_COLORS[category] || RAIL_CATEGORY_COLORS.local;
    g.fill();
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(10, 14, 20, 0.85)';
    g.stroke();
  }
  g.fillStyle = '#ffffff';
  // Train front: body, windscreen cut out, two lamps.
  g.beginPath();
  g.roundRect(c - 13, c - 14, 26, 28, 6);
  if (hollow) {
    // No disc behind it: a dark edge keeps the front readable on any ground.
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(10, 14, 20, 0.85)';
    g.stroke();
  }
  g.fill();
  g.fillStyle = RAIL_CATEGORY_COLORS[category] || RAIL_CATEGORY_COLORS.local;
  g.fillRect(c - 9, c - 9, 18, 9);
  g.beginPath();
  g.arc(c - 7, c + 7, 2.5, 0, Math.PI * 2);
  g.arc(c + 7, c + 7, 2.5, 0, Math.PI * 2);
  g.fill();
  return canvas;
}

/**
 * Markers, ground height and the per-frame pass for one Rail layer.
 * @param {object} context
 * @returns {object}
 */
export function createRendering({ state, services, parts }) {
  const { governorRequestRender } = services.render;
  const pace = createRenderPace({ owner: 'rail', render: services.render });
  const screenSpeed = createScreenSpeed();
  const paceFrom = { x: 0, y: 0, z: 0 };
  /** How often moving trains' on-screen speed is re-sampled while camera rests (ms). */
  const PACE_READ_MS = 250;
  let paceReadMs = -Infinity;
  let pacePoseSignature = null;
  let pacePxPerSec = 0;
  const {
    cachedGroundFloor,
    warmGroundFloor,
    GROUND_FLOOR_LIFT_M,
    neighborFloorM = null,
    coarseFloorCoord = null,
  } = services.ground;
  const sprites = new Map();
  const terrainPoint = { lon: 0, lat: 0 };
  /** Scratch for the on-line position; place() runs every frame. */
  const pathPoint = { lat: NaN, lon: NaN, bearingDeg: NaN };
  const instance = (instances += 1);

  /**
   * The icon a category draws: one canvas per category, and one hollow one
   * for trains placed from their timetable, reused.
   */
  function spriteFor(category, timetable = false) {
    const key = timetable ? `rail:${category}:timetable` : `rail:${category}`;
    if (!sprites.has(key))
      sprites.set(key, { canvas: drawSprite(category, timetable), key });
    return sprites.get(key);
  }

  // ---------------------------------------------------------------------------
  // Markers: one icon set. Each train's marker is a plain record (its
  // position, whether it shows, its image, size and tint) pushed to the set
  // with the one item object the train keeps, once per frame or task for the
  // markers that changed.

  /** Markers changed since they were last pushed to the set. */
  const dirty = new Set();
  /** Keys of markers to take out of the set at the next push. */
  const removals = [];
  const upserts = [];
  let flushQueued = false;

  /**
   * The train icon set, hidden, at the layer's place in the shared sprite
   * order.
   * @param {object} viewer
   */
  function createMarkers(viewer) {
    destroyMarkers();
    const draw = drawOf(viewer);
    state._icons = draw.icons({
      id: `rail:${instance}`,
      blend: 'translucent',
      show: false,
      drawOrder: services.sprites?.spriteDrawOrder?.('rail') ?? 0,
    });
    // On a renderer that draws view sheets a train with a course is the view
    // of one of its cars from where the eye is, not the round badge; zoomed
    // in, it grows to that car's true size, 3D models on or off.
    const capabilities = rendererOf(viewer)?.capabilities ?? null;
    state._views = registerTransitViews(
      draw,
      capabilities,
      services.fleet?.resolveAsset,
    );
    state._trueSize = capabilities?.has?.('iconTrueSize') === true;
    state._icons.set([]);
    // One marker per covered feed, shown while the camera is too high for
    // trains (viewport.js): the globe shows where the layer has trains.
    state._coverage = createCoverageMarkers({
      viewer,
      id: `rail:${instance}:coverage`,
      layerId: 'rail',
      drawOrder: services.sprites?.spriteDrawOrder?.('rail') ?? 0,
      color: RAIL_CATEGORY_COLORS.national,
      requestRender: governorRequestRender,
      navigation: () => state._runNavigation,
    });
  }

  /** Show or hide the train icons (the layer on or off). */
  function showMarkers(show) {
    if (state._icons) state._icons.show = show;
  }

  /** Drop every marker from the set. */
  function clearMarkers() {
    dirty.clear();
    removals.length = 0;
    state._icons?.clear();
  }

  /** Let the set go. */
  function destroyMarkers() {
    dirty.clear();
    removals.length = 0;
    state._icons?.dispose();
    state._icons = null;
    state._coverage?.dispose();
    state._coverage = null;
  }

  /** The icon item a marker draws as, brought up to date. */
  function itemOf(entry) {
    const marker = entry.marker;
    const item = (entry.iconItem ||= {
      id: entry.key,
      pos: marker.position,
      image: marker.image,
      size: [0, 0],
      scaleByDistance: RAIL_SCALE_BY_DISTANCE,
      color: marker.color,
      show: false,
      disableDepthTest: Infinity,
      meta: { layer: 'rail', key: entry.key },
    });
    item.pos = marker.position;
    item.image = marker.image;
    item.size[0] = marker.width;
    item.size[1] = marker.height;
    item.color = marker.color;
    // A view turns on the ground along the course; a badge stays upright.
    if (marker.view) {
      item.rotationMode = 'course';
      item.course = marker.course;
    } else {
      delete item.rotationMode;
      delete item.course;
    }
    if (marker.trueSizeM > 0) item.trueSizeM = marker.trueSizeM;
    else delete item.trueSizeM;
    item.show = marker.show;
    if (entry.dissolve) item.dissolve = entry.dissolve;
    else delete item.dissolve;
    return item;
  }

  /** Push the markers changed since the last push to the set. */
  function flushMarkers(options) {
    const icons = state._icons;
    if (!icons) {
      dirty.clear();
      removals.length = 0;
      return;
    }
    if (!dirty.size && !removals.length) return;
    for (const entry of dirty) if (entry.marker) upserts.push(itemOf(entry));
    dirty.clear();
    if (removals.length) icons.remove(removals);
    if (upserts.length) icons.upsert(upserts, options);
    removals.length = 0;
    upserts.length = 0;
  }

  /** Note a marker changed; it is pushed this frame, or once this task ends. */
  function touch(entry) {
    if (!entry.marker) return;
    dirty.add(entry);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      flushMarkers();
    });
  }

  /** Show or hide a marker. */
  function setShown(entry, shown) {
    if (!entry.marker || entry.marker.show === shown) return;
    entry.marker.show = shown;
    touch(entry);
  }

  /** Take a train's marker out of the set. */
  function removeMarker(entry) {
    dirty.delete(entry);
    entry.iconItem = null;
    if (!entry.marker) return;
    removals.push(entry.key);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      flushMarkers();
    });
  }

  // The camera's pose and the globe's visibility, read once in a task: a
  // frame asks for them per train. Forgotten when the task ends, and at the
  // start of every frame.
  let viewMemo = null;
  let viewMemoQueued = false;
  function viewOf() {
    if (viewMemo) return viewMemo;
    viewMemo = { pose: undefined, globeShown: undefined };
    if (!viewMemoQueued) {
      viewMemoQueued = true;
      queueMicrotask(() => {
        viewMemoQueued = false;
        viewMemo = null;
      });
    }
    return viewMemo;
  }

  /** The camera port's pose, or null without a camera. */
  function cameraPose() {
    const view = viewOf();
    if (view.pose === undefined)
      view.pose = findCamera(state._viewer)?.pose() ?? null;
    return view.pose;
  }

  /** Whether the globe surface is drawn (not under the photoreal tiles). */
  function globeShown() {
    const view = viewOf();
    if (view.globeShown === undefined)
      view.globeShown = findGlobe(state._viewer)?.isGlobeVisible?.() === true;
    return view.globeShown;
  }

  /** Whether ground matters at this camera (Transit's gate, shared). */
  function nearGround() {
    const height = cameraPose()?.height;
    return !Number.isFinite(height) || height <= HEIGHT_SAMPLE_MAX_ALTITUDE_M;
  }

  /** Kilometres from the camera's subpoint, or Infinity without a camera. */
  function cameraKm(lat, lon) {
    const pose = cameraPose();
    if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon))
      return Infinity;
    return approxDistanceKm(pose.lat, pose.lon, lat, lon);
  }

  /**
   * A number naming the cell of 1/`perDegree` degree that holds a point. A
   * string key would be built for every moving train on every frame.
   */
  function cellKey(lat, lon, perDegree) {
    return (
      Math.round(lat * perDegree) * (362 * perDegree) +
      Math.round(lon * perDegree)
    );
  }

  /**
   * Cells rail may still ask the floor service for: refilled at
   * FLOOR_CELLS_PER_MINUTE, never holding more than FLOOR_CELLS_BURST.
   */
  const floorBudget = { cells: FLOOR_CELLS_BURST, at: Date.now() };
  function takeFloorBudget(wanted) {
    const now = Date.now();
    floorBudget.cells = Math.min(
      FLOOR_CELLS_BURST,
      floorBudget.cells +
        ((now - floorBudget.at) / 60_000) * FLOOR_CELLS_PER_MINUTE,
    );
    floorBudget.at = now;
    const granted = Math.max(
      0,
      Math.min(wanted, Math.floor(floorBudget.cells)),
    );
    floorBudget.cells -= granted;
    return granted;
  }
  /**
   * Floor cells a train (or a stop of the selected trip) reached while they
   * were cold, warmed in small batches off the frame path. `asked`
   * remembers when a cell was last requested, so a frame loop over a cold
   * cell does not re-request it.
   */
  const coldCells = new Map();
  const asked = new Map();
  let coldTimer = null;
  // Track heights on photorealistic tiles, sampled from the rendered mesh at
  // points on the train's own line: the mesh under a draped line is the
  // track bed or the deck. A floor cell's height is taken at the cell's
  // centre, which can be a roof, a cutting's rim or a hillside well above
  // the rails, so it is only the fallback. Keyed by bucket of
  // 1/TRACK_SAMPLE_GRID degree; each sample keeps the camera height it was
  // read from (`camM`, above the floor), when (`at`), and when it was last
  // read again (`readAt`).
  const trackSamples = new Map();
  const trackQueue = new Map();
  const trackAsked = new Map();
  const trackProbe = { lon: 0, lat: 0 };
  /**
   * Whether the photorealistic tiles are drawn alone and have finished
   * streaming for this view: the globe is hidden, and the surface it leaves
   * (the tiles) reports what is in view loaded.
   */
  function tilesLoaded() {
    try {
      const globe = findGlobe(state._viewer);
      return (
        globe?.isGlobeVisible?.() === false &&
        globe.isSettled('surface') === true
      );
    } catch {
      return false; // mid-teardown
    }
  }
  function queueTrackSample(lat, lon, key, priority) {
    const now = Date.now();
    if (now - (trackAsked.get(key) ?? -Infinity) < TRACK_SAMPLE_RETRY_MS)
      return;
    // The floor under it is the gross check against coarse tiles; with no
    // floor yet, wait (the cold-cell queue is warming it). From higher up,
    // the tiles near the camera are coarse.
    const prior = cachedGroundFloor(lat, lon);
    const height = cameraPose()?.height;
    if (
      !Number.isFinite(prior) ||
      !Number.isFinite(height) ||
      height - prior > TRACK_SAMPLE_MAX_CAMERA_M
    )
      return;
    if (trackAsked.size > 8192) trackAsked.clear();
    trackAsked.set(key, now);
    trackQueue.set(key, { lat, lon, priority });
    coldTimer ??= setTimeout(flushColdCells, COLD_CELL_FLUSH_MS);
  }
  function flushTrackSamples() {
    const viewer = state._viewer;
    const heights =
      viewer && !viewer.isDestroyed?.() ? heightsOf(viewer) : null;
    const pose = cameraPose();
    if (
      !trackQueue.size ||
      !heights?.supported().surface ||
      !Number.isFinite(pose?.height) ||
      !Number.isFinite(pose.lat) ||
      !Number.isFinite(pose.lon) ||
      !tilesLoaded()
    ) {
      trackQueue.clear();
      return;
    }
    const camLat = pose.lat;
    const camLon = pose.lon;
    // The layer's own sets are not ground: heights see through them.
    const exclude = state._icons ? [state._icons.id] : undefined;
    const now = performance.now();
    // The selected train first, then the rest in the order they asked.
    const items = [...trackQueue].sort(
      (a, b) => Number(b[1].priority) - Number(a[1].priority),
    );
    trackQueue.clear();
    let sampled = 0;
    for (const [key, point] of items) {
      if (sampled >= TRACK_SAMPLES_PER_FLUSH) break;
      const dKm = approxDistanceKm(camLat, camLon, point.lat, point.lon);
      if (dKm > TRACK_SAMPLE_MAX_DIST_KM) continue;
      const prior = cachedGroundFloor(point.lat, point.lon);
      if (!Number.isFinite(prior)) continue;
      const camM = pose.height - prior;
      if (camM > TRACK_SAMPLE_MAX_CAMERA_M) continue;
      let height;
      try {
        sampled += 1;
        trackProbe.lon = point.lon;
        trackProbe.lat = point.lat;
        height = heights.now(trackProbe, { exclude });
      } catch {
        continue;
      }
      const kept = trackSamples.get(key);
      if (kept) kept.readAt = now;
      if (
        !Number.isFinite(height) ||
        height < prior - TRACK_PRIOR_BELOW_M ||
        height > prior + TRACK_PRIOR_ABOVE_M
      )
        continue;
      // A reading from higher up saw coarser tiles: it replaces one read
      // from lower down only once that one is old.
      if (kept) {
        if (camM > kept.camM && now - kept.at < TRACK_SAMPLE_MAX_AGE_MS)
          continue;
        kept.h = height;
        kept.camM = camM;
        kept.at = now;
      } else trackSamples.set(key, { h: height, camM, at: now, readAt: now });
    }
    if (trackSamples.size > 50_000) trackSamples.clear();
    if (sampled) governorRequestRender('rail-track-height');
  }
  function flushColdCells() {
    coldTimer = null;
    const queued = [...coldCells.values()].sort(
      (a, b) => Number(b.priority) - Number(a.priority) || a.km - b.km,
    );
    coldCells.clear();
    const granted = takeFloorBudget(
      Math.min(queued.length, COLD_CELLS_PER_FLUSH),
    );
    // Cells left over are asked for again after COLD_CELL_RETRY_MS.
    if (granted) warmGroundFloor(queued.slice(0, granted));
    flushTrackSamples();
  }
  /**
   * Queue a cold floor cell for warming. Only cells within
   * FLOOR_WARM_MAX_DIST_KM of the camera are, unless `anyDistance` (the
   * selected trip's stops, which are drawn wherever the camera is).
   */
  function queueColdCell(lat, lon, priority = false, anyDistance = false) {
    if (!nearGround()) return;
    const km = cameraKm(lat, lon);
    if (km > FLOOR_WARM_MAX_DIST_KM && !anyDistance) return;
    const key = cellKey(lat, lon, 1000);
    const now = Date.now();
    if (now - (asked.get(key) ?? -Infinity) < COLD_CELL_RETRY_MS) return;
    if (asked.size > 4096) asked.clear();
    asked.set(key, now);
    coldCells.set(key, { lat, lon, km, priority });
    coldTimer ??= setTimeout(flushColdCells, COLD_CELL_FLUSH_MS);
  }

  /** Layer disabled: drop the queued work and the samples taken so far. */
  function reset() {
    clearTimeout(coldTimer);
    coldTimer = null;
    coldCells.clear();
    asked.clear();
    trackQueue.clear();
    trackAsked.clear();
    trackSamples.clear();
  }

  /** floorHeight's answer, reused by every call: read it before the next. */
  const floorAnswer = { h: 0, q: 0 };
  function answer(h, q) {
    floorAnswer.h = h;
    floorAnswer.q = q;
    return floorAnswer;
  }

  /** The last coarse cell asked for a stop (stops have no entry). */
  const stopCell = { kLat: NaN, kLon: NaN, cell: null };

  /**
   * The point's coarse floor cell, kept on the train (and once for stops)
   * while the point stays in the same 0.001° cell: a train gliding across a
   * cold cell asks the floor service for it once, not every frame.
   * @param {number} lat
   * @param {number} lon
   * @param {object|null} entry
   * @returns {{lat: number, lon: number}}
   */
  function coarseCellOf(lat, lon, entry) {
    const memo = entry
      ? (entry.coarseCell ??= { kLat: NaN, kLon: NaN, cell: null })
      : stopCell;
    const kLat = Math.round(lat * 1000);
    const kLon = Math.round(lon * 1000);
    if (memo.kLat !== kLat || memo.kLon !== kLon) {
      memo.kLat = kLat;
      memo.kLon = kLon;
      memo.cell = coarseFloorCoord(lat, lon);
    }
    return memo.cell;
  }

  /**
   * Height to draw a train at: the rendered terrain under it on a terrain
   * globe, else the shared ground floor (which tracks the photorealistic mesh
   * where one is loaded). Where that cell is not warm yet, a neighbouring
   * cell's floor, else the floor this train last stood on, while the cell is
   * warmed: a train running onto unsampled ground keeps its height instead of
   * dropping to the ellipsoid, which lies tens to hundreds of metres under
   * the photorealistic mesh (about 150 m around Chicago). Only a train with
   * no floor yet, or a stop, stands on the ellipsoid, until its cell is warm.
   * @param {number} lat
   * @param {number} lon
   * @param {{floorM?: number, key?: string}|null} [entry] the train, which
   *   keeps its floor
   * @param {boolean} [stop] a stop of the selected trip: its cell is warmed
   *   first, however far from the camera
   * @returns {{h: number, q: number}} The height, and how good it is: 3 the
   *   rendered terrain, 2 the cell's floor, 1 a neighbouring cell's or the
   *   train's last floor, 0 the ellipsoid. The same object every call.
   */
  function floorHeight(lat, lon, entry = null, stop = false) {
    if (globeShown()) {
      // The loaded terrain under the point: cache work, no request.
      terrainPoint.lon = lon;
      terrainPoint.lat = lat;
      const rendered = heightsOf(state._viewer).now(terrainPoint, {
        against: 'terrain',
      });
      if (Number.isFinite(rendered))
        return answer(rendered + GROUND_FLOOR_LIFT_M, 3);
    }
    const floor = cachedGroundFloor(lat, lon);
    if (Number.isFinite(floor)) {
      if (entry) entry.floorM = floor;
      return answer(floor + GROUND_FLOOR_LIFT_M, 2);
    }
    queueColdCell(
      lat,
      lon,
      stop || (entry !== null && entry.key === state._selectedKey),
      stop,
    );
    const near =
      neighborFloorM && coarseFloorCoord
        ? neighborFloorM(coarseCellOf(lat, lon, entry))
        : null;
    if (Number.isFinite(near)) return answer(near + GROUND_FLOOR_LIFT_M, 1);
    return Number.isFinite(entry?.floorM)
      ? answer(entry.floorM + GROUND_FLOOR_LIFT_M, 1)
      : answer(0, 0);
  }
  function heightFor(lat, lon, entry = null) {
    return floorHeight(lat, lon, entry).h;
  }

  /**
   * Where a stop of the selected trip stands, and how good that height is
   * (floorHeight's quality): a stop read before its cell was warm is read
   * again until it stands on a real floor (routeDisplay.js).
   * @param {number} lat
   * @param {number} lon
   * @returns {{h: number, q: number}}
   */
  function stopHeight(lat, lon) {
    const { h, q } = floorHeight(lat, lon, null, true);
    return { h, q };
  }

  /**
   * The height a train is drawn at. Its target is the track sample under it
   * on photorealistic tiles (else the floor chain of heightFor), and the
   * drawn height moves toward it no faster than a railway climbs:
   * TRACK_MAX_GRADE of the distance moved, plus TRACK_SETTLE_MPS over time.
   * A single high sample (a roof, an overpass) is a bump, cell steps are
   * ramps, and a followed camera rides smoothly. The drawn height snaps when
   * a better source replaces a fallback (quality 0-1 to 2-3, or any floor
   * replacing the ellipsoid, 0 to 1), and after a jump of more than
   * TRACK_SNAP_M.
   * @param {object} entry The train.
   * @param {number} lat
   * @param {number} lon
   * @returns {number}
   */
  function displayHeightFor(entry, lat, lon) {
    const now = performance.now();
    let targetH = NaN;
    let targetQ = 0;
    if (!globeShown() && nearGround()) {
      const key = cellKey(lat, lon, TRACK_SAMPLE_GRID);
      const sampled = trackSamples.get(key);
      if (sampled) {
        targetH = sampled.h + GROUND_FLOOR_LIFT_M;
        targetQ = 3;
      }
      // A sample is read again now and then: from a lower camera, it
      // replaces one read from coarser tiles.
      if (!sampled || now - sampled.readAt >= TRACK_SAMPLE_REFRESH_MS)
        queueTrackSample(lat, lon, key, entry.key === state._selectedKey);
    }
    if (!Number.isFinite(targetH)) {
      const floor = floorHeight(lat, lon, entry);
      targetH = floor.h;
      targetQ = floor.q;
    }
    const prev = entry.drawnHeight;
    let h = targetH;
    if (prev && Number.isFinite(prev.h)) {
      const moved = approxDistanceM(prev, { lat, lon });
      const better =
        (prev.q === 0 && targetQ > 0) || (prev.q <= 1 && targetQ >= 2);
      if (moved <= TRACK_SNAP_M && !better) {
        const dt = Math.max(0, (now - prev.at) / 1000);
        const step = TRACK_MAX_GRADE * moved + TRACK_SETTLE_MPS * dt;
        h = prev.h + Math.max(-step, Math.min(step, targetH - prev.h));
      }
    }
    // Written in place: this runs for every moving train on every frame.
    if (prev) {
      prev.h = h;
      prev.q = targetQ;
      prev.lat = lat;
      prev.lon = lon;
      prev.at = now;
    } else entry.drawnHeight = { h, q: targetQ, lat, lon, at: now };
    return h;
  }

  /** Ask the floor service for the cells under one feed's trains; off the frame path. */
  function warmFloors(feedId) {
    for (const entry of state._trains.values()) {
      if (entry.feedId !== feedId) continue;
      // A parked train's height was read when it was placed; floors warmed
      // since (or finer terrain tiles) land on it here, once per poll. Moving
      // trains re-read their height every frame already.
      if (entry.marker && !state._moving.has(entry)) place(entry);
      const { lat, lon } = entry.record;
      if (!Number.isFinite(cachedGroundFloor(lat, lon)))
        queueColdCell(lat, lon, entry.key === state._selectedKey);
    }
  }

  /**
   * Whether a train is drawn: its category is on, and it is not a copy of a
   * train another feed draws better (dedupe.js).
   */
  function categoryShown(entry) {
    return (
      state._categories[entry.category] !== false && entry.duplicate !== true
    );
  }

  /**
   * Whether a train's icon is drawn: shown, not drawn by its model, and no
   * first-person view rides it (cockpitSubject.js). A held train keeps its
   * playback; only its icon and model hide.
   */
  function markerShown(entry) {
    return (
      categoryShown(entry) &&
      (!entry.modelOwnsVisual || Boolean(entry.dissolve)) &&
      entry.key !== state._cockpitSubjectKey
    );
  }

  /**
   * Whether the train's playback runs: it is drawn, or a first-person view
   * rides it, which keeps it moving, hidden, in a category turned off.
   */
  function playing(entry) {
    return categoryShown(entry) || entry.key === state._cockpitSubjectKey;
  }

  /**
   * A train bound to its railway line is drawn on the line, at the arc its
   * playback has reached; any other train (or a bound train whose reports do
   * not fit the line) is drawn on the time-interpolated straight-line point.
   */
  function place(entry) {
    const sample = entry.sample;
    // Placed by a host-supplied placement, it is drawn where that puts it.
    const onPath =
      !entry.placed &&
      entry.path &&
      placeOnPath(entry.path, sample, entry.segment, pathPoint);
    const lat = onPath
      ? pathPoint.lat
      : Number.isFinite(sample?.lat)
        ? sample.lat
        : entry.record.lat;
    const lon = onPath
      ? pathPoint.lon
      : Number.isFinite(sample?.lon)
        ? sample.lon
        : entry.record.lon;
    const p = entry.marker.position;
    const x = p.x;
    const y = p.y;
    const z = p.z;
    fromDegreesInto(lon, lat, displayHeightFor(entry, lat, lon), p);
    if (p.x !== x || p.y !== y || p.z !== z) touch(entry);
    // A course found or lost changes the image; a view turns with it.
    const marker = entry.marker;
    if (marker.heading !== Number.isFinite(entry.courseDeg)) paint(entry);
    else if (marker.view && marker.course !== entry.courseDeg) {
      marker.course = entry.courseDeg;
      touch(entry);
    }
    setShown(entry, markerShown(entry));
  }

  /**
   * While a train is selected, every other train is drawn see-through; a
   * train placed from its timetable is dimmed besides.
   */
  function tintFor(entry) {
    const dim = state._selectedKey !== null && entry.key !== state._selectedKey;
    if (entry.timetable === true)
      return dim ? TIMETABLE_DIM_TINT : TIMETABLE_TINT;
    return dim ? DIM_TINT : FULL_TINT;
  }

  /**
   * A train's look: on a renderer that draws view sheets, with a course and
   * the fleet set loaded, the view of one car of the model it is drawn as up
   * close (by category and mode, as its 3D model), in its category colour
   * and pointed along its course, the pointed glyph its fallback; else its
   * round badge. Zoomed in, a train with a model grows to the car's true
   * size.
   * @param {object} entry
   * @param {object} marker
   */
  function lookOf(entry, marker) {
    const heading = Number.isFinite(entry.courseDeg);
    // A train placed from its timetable keeps its hollow badge: no view, no
    // true size, so it never reads as a reported position.
    const timetable = entry.timetable === true;
    const set =
      heading && !timetable && (state._views || state._trueSize)
        ? fleetModelSet()
        : null;
    const model = set
      ? resolveTransit(set.types, {
          railCategory: entry.category,
          // A train naming no mode is still a train, never the Transit bus.
          railMode: entry.railMode || 'rail',
        })
      : null;
    const view =
      state._views && model
        ? transitViewRef(
            model.model,
            transitIcon('rail', undefined, {
              heading: true,
            }),
          )
        : null;
    const dim = state._selectedKey !== null && entry.key !== state._selectedKey;
    marker.heading = heading;
    marker.view = view !== null;
    marker.course = view ? entry.courseDeg : undefined;
    marker.image = view ?? spriteFor(entry.category, timetable);
    // Selection dims the other trains; the selected one keeps its size.
    marker.color = view ? viewTint(entry.category, dim) : tintFor(entry);
    marker.trueSizeM =
      state._trueSize && model
        ? transitViewQuadDiameterM(model.model, model.length)
        : 0;
    marker.width = MARKER_PIXEL_SIZE;
    marker.height = MARKER_PIXEL_SIZE;
  }

  function paint(entry) {
    if (!entry.marker) return;
    lookOf(entry, entry.marker);
    entry.marker.show = markerShown(entry);
    touch(entry);
  }

  /** Re-tint every train after the selection appeared, moved or cleared. */
  function paintAll() {
    for (const entry of state._trains.values()) paint(entry);
  }

  function addMarker(entry) {
    const marker = {
      position: { x: 0, y: 0, z: 0 },
      show: false,
    };
    lookOf(entry, marker);
    entry.marker = marker;
    entry.iconItem = null;
    place(entry);
    touch(entry);
    return marker;
  }

  function cancelWake(entry) {
    if (entry?.wakeTimer) clearTimeout(entry.wakeTimer);
    if (entry) entry.wakeTimer = null;
  }

  /**
   * Track whether a train is mid-glide, so the frame pass walks only those. A
   * train parked at a fix whose next segment starts later is woken by a timer
   * at that boundary, not by polling every frame.
   */
  function schedulePlayback(entry) {
    cancelWake(entry);
    if (!entry.marker) return;
    place(entry);
    const sample = entry.sample;
    const moving = playing(entry) && playbackMoving(entry);
    if (moving) {
      state._moving.add(entry);
      return;
    }
    state._moving.delete(entry);
    if (!playing(entry)) return;
    // A train a host-supplied placement holds still is asked again every
    // PLACED_WAKE_MS: it moves on once the placement does.
    const monoNow = performance.now();
    const placedWake = entry.placed === true;
    const boundary = sample?.nextWakeMonoMs;
    const wakeMonoMs = placedWake
      ? Math.min(
          Number.isFinite(boundary) ? boundary : Infinity,
          monoNow + PLACED_WAKE_MS,
        )
      : boundary;
    if (Number.isFinite(wakeMonoMs)) {
      const atBoundary = !placedWake || boundary <= wakeMonoMs;
      entry.wakeTimer = setTimeout(
        () => {
          entry.wakeTimer = null;
          if (!state._enabled || !state._trains.has(entry.key)) return;
          updatePlayback(entry, Date.now(), performance.now());
          schedulePlayback(entry);
          syncRenderHold();
          if (atBoundary || state._moving.has(entry))
            governorRequestRender('rail-motion-boundary');
        },
        Math.max(1, wakeMonoMs - monoNow),
      );
    }
  }

  function isDocumentHidden() {
    const doc = globalThis.document;
    return Boolean(
      doc && (doc.hidden === true || doc.visibilityState === 'hidden'),
    );
  }

  function hasActiveModel() {
    if (!fleetModels) return false;
    if (fleetModels.settling) return true;
    for (const entry of state._moving)
      if (entry.modelOwnsVisual || entry.dissolve) return true;
    return false;
  }

  /**
   * Fastest moving train's on-screen speed (px/s), or null without a full
   * camera pose so the pace falls back to its upper rate.
   */
  function readMovingSpeed(pose) {
    const heightPx = Number(canvasOf(state._viewer)?.clientHeight) || 900;
    if (!screenSpeed.begin(pose, heightPx)) return null;
    for (const entry of state._moving) {
      const pos = entry.marker?.position;
      if (!pos || !screenSpeed.sees(pos)) continue;
      const sample = entry.sample;
      let speedMps = 0;
      if (entry.placed === true) {
        if (Number.isFinite(entry.drawnSpeedMps) && entry.drawnSpeedMps > 0) {
          speedMps = entry.drawnSpeedMps;
        } else if (
          Number.isFinite(sample?.segmentSpeedMps) &&
          sample.segmentSpeedMps > 0
        ) {
          speedMps = sample.segmentSpeedMps;
        } else if (
          Number.isFinite(entry.record?.speedMps) &&
          entry.record.speedMps > 0
        ) {
          speedMps = entry.record.speedMps;
        } else if (entry.placedMoving === true) {
          speedMps = 15;
        }
      } else if (
        Number.isFinite(sample?.segmentSpeedMps) &&
        sample.segmentSpeedMps > 0
      ) {
        speedMps = sample.segmentSpeedMps;
      }
      if (!(speedMps > 0)) continue;
      paceFrom.x = pos.x - speedMps;
      paceFrom.y = pos.y;
      paceFrom.z = pos.z;
      screenSpeed.add(paceFrom, pos);
    }
    return screenSpeed.pxPerSec(1);
  }

  /** Draws a second the moving trains need as the camera stands. */
  function paceHz(nowMs = performance.now()) {
    const pose = cameraPose();
    if (!pose?.position || !pose?.direction || !(pose.fovy > 0))
      return Infinity;
    if (
      state._cockpitSubjectKey !== null ||
      hasActiveModel() ||
      (parts.selection.isSelectedFollowed() &&
        state._moving.has(state._trains.get(state._selectedKey)))
    )
      return Infinity;
    const sig = poseSignature(pose);
    if (sig !== pacePoseSignature || nowMs - paceReadMs >= PACE_READ_MS) {
      pacePoseSignature = sig;
      paceReadMs = nowMs;
      const pxPerSec = readMovingSpeed(pose);
      if (pxPerSec === null) return Infinity;
      pacePxPerSec = pxPerSec;
    }
    return paceHzForSpeed(pacePxPerSec);
  }

  /** Stop the render pace and release any continuous hold or idle timer. */
  function stopPace() {
    pace.stop();
    paceReadMs = -Infinity;
    pacePoseSignature = null;
    pacePxPerSec = 0;
    state._renderHeld = false;
  }

  function syncRenderHold() {
    const working =
      state._enabled && !isDocumentHidden() && state._moving.size > 0;
    if (working) {
      if (!pace.state().running) {
        paceReadMs = -Infinity;
        pacePoseSignature = null;
        pace.start();
      }
      pace.set(paceHz());
      state._renderHeld = pace.state().held;
    } else if (pace.state().running || state._renderHeld) {
      stopPace();
      governorRequestRender('rail-settled');
    }
  }

  /**
   * A test of whether a point on the Earth is on the camera's side of it,
   * from where the camera is now; every point passes without a camera.
   * @returns {(position: {x: number, y: number, z: number}) => boolean}
   */
  function horizonTest() {
    const eye = cameraPose()?.position;
    if (!eye) return () => true;
    const horizon = horizonFrom(eye);
    return (position) => {
      if (!position) return true;
      const surface = scaleToGeodeticSurface(position);
      return !surface || horizon.isPointVisible(surface);
    };
  }

  /**
   * Markers are drawn over the terrain, never behind it, and the selected
   * train is drawn at any distance (viewport.js): from far out, the globe
   * would not hide it on its far side, so this pass does, with its stops.
   */
  function cullSelected() {
    const entry = state._trains.get(state._selectedKey);
    if (!entry?.marker) return;
    const facesCamera = horizonTest();
    setShown(entry, markerShown(entry) && facesCamera(entry.marker.position));
    parts.routes.cullStops(facesCamera);
  }

  function onPreRender() {
    viewMemo = null;
    advanceMoving();
    if (state._enabled && state._selectedKey !== null) cullSelected();
    if (state._enabled) updateModels();
    flushMarkers({ requestRender: false });
    syncRenderHold();
  }

  /** Run the per-frame pass before each render, once. */
  function startFrames(viewer) {
    if (!state._preRenderRemove)
      state._preRenderRemove =
        findFrame(viewer)?.on('preRender', onPreRender) ?? null;
  }

  /** Stop the per-frame pass. */
  function stopFrames() {
    state._preRenderRemove?.();
    state._preRenderRemove = null;
  }

  // Under the DISPLAY rail's 3D toggle, trains near the camera are drawn as
  // the project's procedural fleet models, chosen by category and mode,
  // painted in their category colour where the model marks it, on the
  // aircraft layers' icon-to-model rules (services.fleet). The fleet set
  // loads once, up front, when the layer starts.
  let fleetModels = null;
  /** Items drawn last frame, and the map the next frame's are gathered into. */
  let modelItems = new Map();
  let spareItems = new Map();
  let modelCandidatesAtMs = -Infinity;

  /** Load the fleet set and create the layer's models (on enable). */
  function startModels() {
    const fleet = services.fleet;
    if (!fleet?.policy || !state._viewer) return;
    loadFleetModelSet({ resolveAsset: fleet.resolveAsset }).then(
      restyleForViews,
      () => {
        /* models stay off; trains keep their icons */
      },
    );
    fleetModels ||= createFleetModelLayer({
      viewer: state._viewer,
      display: fleet.display,
      policy: fleet.policy,
      resolveAsset: fleet.resolveAsset,
      partState: vehiclePartState,
    });
  }

  /**
   * Wheels rolling at the speed it is drawn moving at (else its reported
   * one), doors open while it is drawn standing at a stop.
   */
  function vehiclePartState(item, table) {
    return groundVehiclePartState(table, drawnVehicle(item.entry));
  }

  /**
   * Once the fleet set has loaded, draw each train with a course as its car's
   * view, grown to true size (until then it drew its badge): one pass.
   */
  function restyleForViews() {
    if (!(state._views || state._trueSize) || !state._icons) return;
    paintAll();
    governorRequestRender('rail-views');
  }

  /** Hand a train's visual back to its icon. */
  function handBack(entry) {
    if (!entry.modelOwnsVisual && !entry.dissolve) return;
    entry.modelOwnsVisual = false;
    const hadDissolve = Boolean(entry.dissolve);
    entry.dissolve = undefined;
    setShown(entry, markerShown(entry));
    if (hadDissolve) touch(entry);
  }

  function modelItem(entry, set) {
    let item = modelItems.get(entry.key);
    if (!item || item.entry !== entry)
      item = {
        entry,
        pickId: entry.key,
        modelOwnsVisual: false,
        // Markers are drawn this far above the track; a model stands on it.
        groundLiftM: GROUND_FLOOR_LIFT_M,
      };
    const specKey = `${entry.category}|${entry.railMode}`;
    if (item.specKey !== specKey) {
      item.specKey = specKey;
      item.spec = transitModelSpec(set, {
        railCategory: entry.category,
        railMode: entry.railMode || 'rail',
      });
      item.tint =
        RAIL_CATEGORY_COLORS[entry.category] || RAIL_CATEGORY_COLORS.local;
    }
    item.position = entry.marker.position;
    item.headingDeg = Number.isFinite(entry.courseDeg) ? entry.courseDeg : 0;
    // The icon's drawn size, so the model matches the sprite it dissolves from.
    setTransitModelHandoff(item, entry.marker.trueSizeM, entry.marker.width);
    // A train a first-person view rides draws no model: the camera is inside
    // it (cockpitSubject.js).
    item.show = categoryShown(entry) && entry.key !== state._cockpitSubjectKey;
    return item;
  }

  function updateModels() {
    if (!fleetModels) return;
    if (!fleetModels.active() || state._trains.size === 0) {
      if (modelItems.size) {
        for (const item of modelItems.values()) handBack(item.entry);
        modelItems.clear();
        fleetModels.frame(modelItems, performance.now());
      }
      return;
    }
    const set = fleetModelSet();
    const now = performance.now();
    const next = spareItems;
    next.clear();
    if (now - modelCandidatesAtMs >= MODEL_CANDIDATES_MS) {
      modelCandidatesAtMs = now;
      const pose = cameraPose();
      const eye = pose?.position;
      const keepM = services.fleet.policy.keepM;
      const viewportHeight = Number(canvasOf(state._viewer)?.clientHeight) || 0;
      // Cover the longest train (~260 m) down to prewarmPx across any viewport/FOV.
      const angularGatherM = modelHandoffRangeM(
        260,
        MODEL_HANDOFF_MIN_PREWARM_PX,
        pose,
        viewportHeight,
      );
      const gatherM = Math.max(keepM * 1.2, angularGatherM * 1.25, 6_000);
      const limitSq = gatherM * gatherM;
      if (eye)
        for (const entry of state._trains.values()) {
          // A train placed from its timetable keeps its badge (lookOf).
          if (!entry.marker || !categoryShown(entry) || entry.timetable)
            continue;
          if (
            !entry.modelOwnsVisual &&
            distanceSquared(eye, entry.marker.position) > limitSq
          )
            continue;
          next.set(entry.key, modelItem(entry, set));
        }
    } else {
      for (const [key, item] of modelItems)
        if (state._trains.get(key) === item.entry && item.entry.marker)
          next.set(key, modelItem(item.entry, set));
    }
    for (const [key, item] of modelItems)
      if (next.get(key) !== item) handBack(item.entry);
    spareItems = modelItems;
    modelItems = next;
    fleetModels.frame(modelItems, now);
    for (const item of modelItems.values()) {
      const entry = item.entry;
      if (item.modelOwnsVisual) {
        const nextDissolve = item.iconDissolve;
        const dissolveChanged = entry.dissolve !== nextDissolve;
        entry.modelOwnsVisual = true;
        entry.dissolve = nextDissolve;
        setShown(entry, markerShown(entry));
        if (dissolveChanged) touch(entry);
      } else handBack(entry);
    }
    if (fleetModels.settling) governorRequestRender('rail-models');
  }

  /** Drop every model (layer disabled); `destroy` also removes the collection. */
  function stopModels(destroy = false) {
    for (const item of modelItems.values()) {
      item.entry.modelOwnsVisual = false;
      item.entry.dissolve = undefined;
    }
    modelItems.clear();
    spareItems.clear();
    modelCandidatesAtMs = -Infinity;
    if (destroy) {
      fleetModels?.destroy();
      fleetModels = null;
    } else fleetModels?.clear();
  }

  function advanceMoving() {
    if (!state._enabled || state._moving.size === 0) return;
    if (isDocumentHidden()) return;
    const now = Date.now();
    const monoNow = performance.now();
    for (const entry of state._moving) {
      if (!entry.marker) {
        state._moving.delete(entry);
        continue;
      }
      updatePlayback(entry, now, monoNow);
      applyDisplayCourse(entry, monoNow);
      place(entry);
      if (
        entry.sample.phase !== 'playing' ||
        entry.sample.segmentSpeedMps === 0 ||
        (entry.placed === true && entry.placedMoving !== true)
      )
        schedulePlayback(entry);
    }
  }

  /** Re-apply category visibility to every marker after a toggle. */
  function applyCategoryVisibility() {
    for (const entry of state._trains.values()) {
      if (!entry.marker) continue;
      setShown(entry, markerShown(entry));
      schedulePlayback(entry);
    }
    syncRenderHold();
    parts.routes.applyNetwork();
    governorRequestRender('rail-categories');
  }

  return {
    createMarkers,
    showMarkers,
    clearMarkers,
    destroyMarkers,
    removeMarker,
    startFrames,
    stopFrames,
    addMarker,
    paint,
    paintAll,
    heightFor,
    stopHeight,
    displayHeightFor,
    cancelWake,
    schedulePlayback,
    syncRenderHold,
    stopPace,
    _paceStateForTest: () => pace.state(),
    warmFloors,
    applyCategoryVisibility,
    categoryShown,
    reset,
    startModels,
    stopModels,
  };
}
