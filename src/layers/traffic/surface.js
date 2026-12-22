import { phaseTiming } from '../../sources/phaseTiming.js';
import { DOT_HEIGHT_OFFSET, MAX_WAYPOINTS_PER_ROAD } from './policy.js';
import { heightsOf } from '../../queries/heights.js';
import { fromDegreesInto, toLonLatH } from '../../geo/ellipsoid.js';
import { distanceSquared } from '../../geo/vector.js';
import {
  approxDistanceKm,
  approxDistanceM,
} from '../../data/approxDistance.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findGlobe,
  findQuery,
} from '../../render/rendererOf.js';
/**
 * What heights are sampled against now: the globe port's surface identity,
 * which changes when the base, terrain or photoreal route is swapped or the
 * globe is shown or hidden, and never on camera moves or tile loads. A
 * renderer without one (`surfaceIdentity`) names a single surface (0), so
 * cached heights live as long as the layer's cache.
 * @param {object|undefined} viewer
 * @returns {number}
 */
export function trafficSurfaceKey(viewer) {
  return findGlobe(viewer)?.surfaceVersion?.() ?? 0;
}

/**
 * Whether the drawn surface has loaded what is in view: the globe's terrain
 * while it is shown, otherwise the shown 3D tiles (false with neither).
 * @param {object|undefined} viewer
 */
function surfaceTilesReady(viewer) {
  return findGlobe(viewer)?.isSettled('surface') === true;
}

/** Whether the globe surface is drawn (else tiles alone are). */
const globeShown = (viewer) => findGlobe(viewer)?.isGlobeVisible?.() === true;

/** The camera's view and projection now, when the renderer reports them. */
function cameraMatrices(viewer) {
  const camera = findCamera(viewer);
  return typeof camera?.matrices === 'function'
    ? (camera.matrices() ?? null)
    : null;
}

const sameMatrix = (a, b) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

const renderedFrames = new WeakMap();
/** Observe completed frames only while an enabled traffic consumer owns them. */
export function observeTrafficSurface(viewer) {
  const frame = findFrame(viewer);
  if (!frame || !cameraMatrices(viewer)) return () => {};
  let rendered = renderedFrames.get(viewer);
  if (!rendered) {
    rendered = { view: null, projection: null, owners: 0 };
    renderedFrames.set(viewer, rendered);
    rendered.remove = frame.on('postRender', () => {
      const matrices = cameraMatrices(viewer);
      rendered.view = matrices?.view ?? null;
      rendered.projection = matrices?.projection ?? null;
      rendered.surface = trafficSurfaceKey(viewer);
      rendered.ready = surfaceTilesReady(viewer);
    });
  }
  rendered.owners++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--rendered.owners === 0) {
      rendered.remove();
      renderedFrames.delete(viewer);
    }
  };
}

/**
 * The completed frame drawn from the camera as it is now, of the surface
 * drawn now; null when the camera has moved or the surface changed since.
 * Without a frame port or camera matrices, the surface's readiness alone.
 */
function currentRenderedFrame(viewer) {
  if (!findFrame(viewer)) return { ready: surfaceTilesReady(viewer) };
  const matrices = cameraMatrices(viewer);
  if (!matrices) return { ready: surfaceTilesReady(viewer) };
  const frame = renderedFrames.get(viewer);
  return frame?.view &&
    frame.surface === trafficSurfaceKey(viewer) &&
    sameMatrix(frame.view, matrices.view) &&
    sameMatrix(frame.projection, matrices.projection)
    ? frame
    : null;
}

/**
 * Whether the frame being drawn has its surface loaded, read while it
 * finishes (from a frame-port `postRender` listener). It answers what the
 * rendered-frame observer is recording for this same frame, which a frame
 * listener may run before.
 */
function drawnSurfaceReady(viewer) {
  return surfaceTilesReady(viewer);
}

/** Only a completed render of this camera can certify cached surface heights. */
export function trafficSurfaceReady(viewer) {
  return currentRenderedFrame(viewer)?.ready === true;
}

/**
 * The surface reads here over what `viewer` draws, through its renderer's
 * ports.
 * @param {object|undefined} viewer
 */
export function viewerRoadSurface(viewer) {
  return {
    drawnReady: () => drawnSurfaceReady(viewer),
    ready: () => trafficSurfaceReady(viewer),
    prepare: (roads, ...rest) => prepareRoadSurfaces(roads, viewer, ...rest),
    loadedHeight: (location) => loadedSurfaceHeight(viewer, location),
  };
}

/**
 * Ground-floor reads for one synchronous loop: the ground service's
 * `floorReader()` when it has one, else each read asks the service.
 */
export function floorReaderOf(ground) {
  return (
    ground?.floorReader?.() ??
    ((lat, lon) => ground?.cachedGroundFloor?.(lat, lon))
  );
}

/** Preserve bends and insert height samples at most 150 m apart, splitting long roads. */
export function roadSurfaceChunks(coordinates) {
  const chunks = [];
  let chunk = [coordinates[0]];
  let chunkMetres = 0;
  for (let i = 1; i < coordinates.length; i++) {
    const a = coordinates[i - 1],
      b = coordinates[i];
    const metres = approxDistanceKm(a[1], a[0], b[1], b[0]) * 1000;
    const steps = Math.max(1, Math.ceil(metres / 150));
    for (let j = 1; j <= steps; j++) {
      const point =
        j === steps
          ? b
          : [
              a[0] + ((b[0] - a[0]) * j) / steps,
              a[1] + ((b[1] - a[1]) * j) / steps,
            ];
      const stepMetres = metres / steps;
      if (chunk.length > 1 && chunkMetres + stepMetres > 600) {
        chunks.push(chunk);
        chunk = [chunk.at(-1)];
        chunkMetres = 0;
      }
      chunk.push(point);
      chunkMetres += stepMetres;
      if (chunk.length === MAX_WAYPOINTS_PER_ROAD) {
        chunks.push(chunk);
        chunk = [point];
        chunkMetres = 0;
      }
    }
  }
  if (chunk.length > 1) chunks.push(chunk);
  return chunks;
}

/** Height stations remain at most 150 m apart without sampling every short bend. */
export function roadHeightStations(coords) {
  const distances = [0];
  const indices = [0];
  let anchor = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1],
      b = coords[i];
    const metres = approxDistanceKm(a[1], a[0], b[1], b[0]) * 1000;
    distances.push(distances[i - 1] + metres);
    if (distances[i] - distances[anchor] > 150.001 && i - 1 > anchor) {
      anchor = i - 1;
      indices.push(anchor);
    }
  }
  if (indices.at(-1) !== coords.length - 1) indices.push(coords.length - 1);
  return { indices, distances };
}

const validHeight = (height) =>
  Number.isFinite(height) && Math.abs(height) <= 9000;

/**
 * One loaded-surface height at a point, for the view-height estimate road
 * selection starts from: terrain while the globe is shown, otherwise what is
 * drawn where the renderer can sample it (draw sets, the layer's own dots
 * among them, are seen through). Undefined when it cannot say.
 * @param {object|undefined} viewer
 * @param {{lon: number, lat: number}} location Degrees.
 * @returns {number|null|undefined}
 */
export function loadedSurfaceHeight(viewer, location) {
  if (!viewer) return undefined;
  const heights = heightsOf(viewer);
  return globeShown(viewer)
    ? heights.now(location, { against: 'terrain' })
    : heights.supported().surface
      ? heights.now(location)
      : undefined;
}

/**
 * Reuse the rendered depth buffer instead of drawing a new pick frustum per
 * station. Iteration corrects the projection's height estimate. A depth hit
 * is accepted only at this road coordinate (2 m), never on a foreground roof
 * or hillside projected onto a different geographic point. The query port's
 * depth pick answers against tiles and terrain, never the translucent dots.
 * `rendered` is the completed frame of this camera, as `prepareRoadSurfaces`
 * read it for its current slice.
 */
export function renderedRoadHeight(
  viewer,
  lon,
  lat,
  estimate,
  rendered = currentRenderedFrame(viewer),
  maxAttempts = 4,
) {
  const query = findQuery(viewer);
  const canvas = canvasOf(viewer);
  if (!query || !rendered || !canvas?.clientWidth) return undefined;
  let height = validHeight(estimate) ? estimate : 0;
  const point = { x: 0, y: 0, z: 0 };
  const attempts = Math.max(1, Math.min(4, maxAttempts | 0));
  for (let attempt = 0; attempt < attempts; attempt++) {
    fromDegreesInto(lon, lat, height, point);
    const screen = query.project(point);
    if (
      !screen ||
      !(screen.x >= 0) ||
      !(screen.y >= 0) ||
      screen.x >= canvas.clientWidth ||
      screen.y >= canvas.clientHeight
    )
      return undefined;
    let hit;
    try {
      hit = query.pickPosition(screen.x, screen.y);
    } catch {
      return undefined;
    }
    if (!hit) return undefined;
    const location = toLonLatH(hit);
    if (!location || !validHeight(location.height)) return undefined;
    if (approxDistanceM(location, { lat, lon }) <= 2) return location.height;
    height = location.height;
  }
  return undefined;
}

// Per-viewer, coordinate-keyed LRU. Never writes raw samples into shared ground floors.
const sceneCaches = new WeakMap();

/**
 * Level-of-detail band for a point seen from the camera: log2 of the
 * camera-to-point distance in 100 m steps. Streamed meshes refine roughly
 * one level per halving of distance, so a sample taken from a higher band
 * came from coarser geometry than the view now shows.
 */
export function detailBand(cameraLon, cameraLat, cameraHeight, lon, lat) {
  if (!Number.isFinite(cameraHeight)) return 0;
  const dx = (lon - cameraLon) * Math.cos((lat * Math.PI) / 180) * 111320;
  const dy = (lat - cameraLat) * 111320;
  const distance = Math.sqrt(dx * dx + dy * dy + cameraHeight * cameraHeight);
  return Math.max(0, Math.floor(Math.log2(distance / 100)));
}
// Yield across a paint boundary when visible so dense G6 road-clamping batches
// never starve requestAnimationFrame / camera motion via continuation priority.
const nextSlice = () =>
  globalThis.document?.visibilityState === 'visible' &&
  typeof globalThis.requestAnimationFrame === 'function'
    ? new Promise((resolve) => globalThis.requestAnimationFrame(resolve))
    : new Promise((resolve) => setTimeout(resolve, 0));

/** Each camera's eye as `eyeMoved` last saw it: position x, y, z, then direction x, y, z. */
const lastEyes = new WeakMap();
/** How often the eye is looked at while heights are measured or wait, ms. */
export const EYE_LOOK_MS = 100;
// What counts as the eye standing still. At some poses the camera drifts by
// a rounding error every frame (see `watchCameraMotion` in
// renderGovernor.js): within these it has not moved.
const EYE_POSITION_TOLERANCE_M = 1e-3;
const EYE_DIRECTION_TOLERANCE = 1e-9;

/**
 * Whether the eye has moved since this was last asked, unless it follows
 * something: a follow moves the eye the whole time, and roads are placed
 * under it as they come. Reads the pose once.
 * @param {object|null|undefined} camera The renderer's camera port.
 * @returns {boolean}
 */
export function eyeMoved(camera) {
  if (!camera || camera.followed) return false;
  const pose = camera.pose?.();
  const position = pose?.position;
  const direction = pose?.direction;
  if (!position || !direction) return false;
  let last = lastEyes.get(camera);
  const first = last === undefined;
  if (first) {
    last = new Float64Array(6);
    lastEyes.set(camera, last);
  }
  const moved =
    !first &&
    (Math.abs(last[0] - position.x) > EYE_POSITION_TOLERANCE_M ||
      Math.abs(last[1] - position.y) > EYE_POSITION_TOLERANCE_M ||
      Math.abs(last[2] - position.z) > EYE_POSITION_TOLERANCE_M ||
      Math.abs(last[3] - direction.x) > EYE_DIRECTION_TOLERANCE ||
      Math.abs(last[4] - direction.y) > EYE_DIRECTION_TOLERANCE ||
      Math.abs(last[5] - direction.z) > EYE_DIRECTION_TOLERANCE);
  last[0] = position.x;
  last[1] = position.y;
  last[2] = position.z;
  last[3] = direction.x;
  last[4] = direction.y;
  last[5] = direction.z;
  return moved;
}

/**
 * Wait until the eye has held still for `EYE_LOOK_MS` (or follows
 * something), or for at most `EYE_WAIT_MAX_MS`: a height read while it
 * moves is a GPU read for a point the next frames draw elsewhere, and roads
 * already placed stay drawn where they are meanwhile. An eye that never
 * rests (an orbit, a route flown along the streets) has heights measured
 * a look's worth (`EYE_LOOK_MS`) at a time between waits. A timer, not a
 * frame, so a hidden tab still wakes it and an aborted pass ends.
 */
export const EYE_WAIT_MAX_MS = 1000;
async function eyeAtRest(camera, signal) {
  const start = performance.now();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, EYE_LOOK_MS));
    signal?.throwIfAborted();
    if (!eyeMoved(camera)) return;
    if (performance.now() - start >= EYE_WAIT_MAX_MS) return;
  }
}

/** Prepare only admitted roads in bounded slices; locally missing surfaces defer that road. */
export async function prepareRoadSurfaces(
  roads,
  viewer,
  ground,
  signal,
  {
    onReady,
    onMetrics,
    frameBudgetMs = 4,
    revalidate = false,
    maxAttempts = 4,
  } = {},
) {
  // Cached heights are only as good as the surface and detail they came
  // from: a provider switch drops them all, and a point now seen from a
  // closer band than its sample is re-sampled against the finer mesh.
  const surface = trafficSurfaceKey(viewer);
  let cache = sceneCaches.get(viewer);
  if (!cache || cache.surface !== surface) {
    cache = { surface, heights: new Map() };
    sceneCaches.set(viewer, cache);
  }
  // Where the eye is, for each sample's detail band: read again after a
  // wait for the eye to stand still (it stands elsewhere then).
  let cameraLon, cameraLat, cameraHeight;
  const readEye = () => {
    const eye = findCamera(viewer)?.pose()?.position;
    const cameraAt = eye ? toLonLatH(eye) : null;
    cameraLon = cameraAt ? cameraAt.lon : 0;
    cameraLat = cameraAt ? cameraAt.lat : 0;
    cameraHeight = cameraAt ? cameraAt.height : NaN;
  };
  readEye();
  const heights = heightsOf(viewer);
  const start = performance.now();
  const metrics = {
    sampleCount: 0,
    sampleMs: 0,
    cacheHits: 0,
    depthHits: 0,
    roads: roads.length,
    pending: 0,
    maxSliceMs: 0,
  };
  let sliceStart = performance.now();
  let sliceSamples = 0;
  // What the view holds can only change between slices (no frame draws
  // within one), so each slice reads it once.
  let rendered, settled, globe;
  const readView = () => {
    rendered = currentRenderedFrame(viewer);
    settled = rendered?.ready === true;
    globe = globeShown(viewer);
  };
  readView();
  // Whether the user moves the eye: looked at every `EYE_LOOK_MS` while
  // heights are measured.
  const camera = findCamera(viewer);
  let lookedAt = -Infinity;
  let eyeRestless = false;
  const location = { lon: 0, lat: 0 };
  const ready = [],
    pending = [];
  for (const road of roads) {
    let resolved = true;
    let settledRoad = true;
    const { indices, distances } = roadHeightStations(road.coords);
    const stationHeights = new Array(road.coords.length);
    for (const i of indices) {
      signal?.throwIfAborted();
      // The eye is looked at every `EYE_LOOK_MS`: one that moved is read
      // again, so a known height is taken only at the band it is seen at
      // now.
      if (performance.now() - lookedAt >= EYE_LOOK_MS) {
        eyeRestless = eyeMoved(camera);
        if (eyeRestless) {
          readView();
          readEye();
        }
        lookedAt = performance.now();
      }
      const [lon, lat] = road.coords[i];
      const key = `${lon.toFixed(6)},${lat.toFixed(6)}`;
      const cached = cache.heights.get(key);
      const known = () => {
        band = detailBand(cameraLon, cameraLat, cameraHeight, lon, lat);
        return cached &&
          (!revalidate || cached.refined) &&
          (cached.settled || !settled) &&
          band >= cached.band
          ? cached.height
          : undefined;
      };
      let band;
      let height = known();
      // Measured only with the eye at rest: while the user moves it, the
      // pass waits (a follow does not count as a move); a height already
      // known is placed meanwhile. After the wait, what is known is asked
      // again from where the eye came to rest.
      if (height === undefined && eyeRestless) {
        await eyeAtRest(camera, signal);
        readView();
        readEye();
        eyeRestless = false;
        lookedAt = performance.now();
        sliceStart = lookedAt;
        sliceSamples = 0;
        height = known();
      }
      if (height !== undefined) {
        if (!cached.settled) settledRoad = false;
        metrics.cacheHits++;
        cache.heights.delete(key);
        cache.heights.set(key, cached);
      } else {
        if (!settled) settledRoad = false;
        location.lon = lon;
        location.lat = lat;
        const floor = ground?.cachedGroundFloor?.(lat, lon);
        let sampled;
        // A height now reads the locally rendered mesh, not unresolved or
        // offscreen tiles. Global readiness can stay false while this street
        // is usable.
        if (globe) sampled = heights.now(location, { against: 'terrain' });
        else {
          const estimate = toLonLatH(road.waypoints[i])?.height;
          sampled = renderedRoadHeight(
            viewer,
            lon,
            lat,
            estimate,
            rendered,
            maxAttempts,
          );
          if (validHeight(sampled)) metrics.depthHits++;
        }
        if (!globe && !validHeight(sampled) && heights.supported().surface) {
          const sampleStart = performance.now();
          metrics.sampleCount++;
          sliceSamples++;
          // A miss is the local mesh still missing. Draw sets, the dots
          // among them, are seen through.
          sampled = heights.now(location);
          metrics.sampleMs += performance.now() - sampleStart;
        }
        // A shared floor is a safe provisional waypoint, but not permission to
        // display a photoreal road: only local measured mesh heights admit it.
        if (!validHeight(sampled)) {
          // A coarser measured height still beats an unresolved road; the
          // finer sample is retried on the next pass.
          if (cached) height = cached.height;
          else {
            resolved = false;
            height = validHeight(floor) ? floor : 0;
          }
        } else {
          height = validHeight(floor) ? Math.max(sampled, floor) : sampled;
          cache.heights.delete(key);
          cache.heights.set(key, {
            height,
            settled,
            band,
            refined: revalidate,
          });
          while (cache.heights.size > 40000)
            cache.heights.delete(cache.heights.keys().next().value);
        }
      }
      stationHeights[i] = height;
      const elapsed = performance.now() - sliceStart;
      // Yield immediately after a synchronous 3D-tile `sampleHeight` mini-render
      // so interactive camera drag/zoom never chains multiple pick passes in one frame.
      if (elapsed >= frameBudgetMs || sliceSamples >= 1) {
        metrics.maxSliceMs = Math.max(metrics.maxSliceMs, elapsed);
        // Before the first local mesh exists, give its tile/worker tasks the
        // normal queue priority instead of repeatedly probing an empty scene.
        await nextSlice();
        readView();
        sliceStart = performance.now();
        sliceSamples = 0;
      }
    }
    let station = 1;
    for (let i = 0; i < road.coords.length; i++) {
      while (station < indices.length - 1 && i > indices[station]) station++;
      const a = indices[station - 1],
        b = indices[station];
      const span = distances[b] - distances[a];
      const t = span > 0 ? (distances[i] - distances[a]) / span : 0;
      const height =
        stationHeights[a] + (stationHeights[b] - stationHeights[a]) * t;
      const [lon, lat] = road.coords[i];
      const floor = ground?.cachedGroundFloor?.(lat, lon);
      fromDegreesInto(
        lon,
        lat,
        (validHeight(floor) ? Math.max(height, floor) : height) +
          DOT_HEIGHT_OFFSET,
        road.waypoints[i],
      );
    }
    for (let i = 0; i < road.segmentDist.length; i++)
      road.segmentDist[i] = Math.sqrt(
        distanceSquared(road.waypoints[i], road.waypoints[i + 1]),
      );
    road.surfaceReady = resolved;
    road.surfaceSettled = settledRoad;
    if (resolved) {
      ready.push(road);
      onReady?.(road);
    } else pending.push(road);
  }
  metrics.pending = pending.length;
  metrics.maxSliceMs = Math.max(
    metrics.maxSliceMs,
    performance.now() - sliceStart,
  );
  phaseTiming('surface', start, metrics);
  onMetrics?.(metrics);
  signal?.throwIfAborted();
  return { ready, pending, metrics };
}
