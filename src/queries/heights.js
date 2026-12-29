/**
 * @module queries/heights
 * @description The one place the app's height queries go: how high the
 * rendered surface or the terrain is under a point, now or after streaming,
 * asked of the renderer's query port (`src/render/contract/query.d.ts`).
 *
 * `now()` answers from what is already loaded and may return `null`: tiles
 * not streamed yet, no depth support (below), no renderer, a point off
 * screen. Every
 * caller treats that as a miss, holding its last value or placing first and
 * patching when `batch()` resolves. `batch()` and `clampBatch()` answer null
 * per point they miss, and reject when the query itself fails (a tile
 * request error, a destroyed scene), so a caller can tell a failure from
 * points that are merely uncovered.
 *
 * What the renderer cannot answer is a miss: without depth textures (its
 * `sampleHeight` capability) the Cesium renderer answers no `'surface'` or
 * `'tiles'` height; `now()` still answers `'terrain'` from the globe's
 * loaded tiles, while `batch()` misses there too.
 *
 * `against` picks the surface: `'surface'` is what is drawn (tiles, the
 * globe, and draw sets drawn as ground), `'terrain'` the terrain alone,
 * `'tiles'` the tiles alone. `exclude` lists draw set ids to see through, of
 * those drawn with `includeInHeightQueries`; every other draw set is seen
 * through already.
 */
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { distance, dot, toDegrees } from '../geo/vector.js';
import { findGlobe, findQuery, rendererOf } from '../render/rendererOf.js';

/** @typedef {'surface'|'terrain'|'tiles'} HeightSurface */
/**
 * A point in degrees, or in radians as `longitude`/`latitude` (a
 * cartographic).
 * @typedef {{lon: number, lat: number}|{longitude: number, latitude: number}} HeightPoint
 */
/**
 * @typedef {object} HeightOptions
 * @property {HeightSurface} [against] Default `'surface'`.
 * @property {string[]} [exclude] Draw set ids to see through.
 */

/** @type {WeakMap<object, HeightService>} host -> service */
const services = new WeakMap();

/** `supported()` answers, shared so a per-frame check allocates nothing. */
const SUPPORT = [
  Object.freeze({ surface: false, clamp: false }),
  Object.freeze({ surface: true, clamp: true }),
];

const NO_OPTIONS = Object.freeze({});

/** Plain finite metres, or null. */
const metres = (height) => (Number.isFinite(height) ? height : null);

/** Finite `x, y, z`. */
const finite = (p) =>
  Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.z);

/**
 * The point in degrees, or null. Degrees go through `result` unless the
 * point is already in degrees.
 * @param {HeightPoint} point
 * @param {{lon: number, lat: number}} result
 * @returns {{lon: number, lat: number}|null}
 */
function degreesOf(point, result) {
  if (Number.isFinite(point?.longitude) && Number.isFinite(point?.latitude)) {
    result.lon = toDegrees(point.longitude);
    result.lat = toDegrees(point.latitude);
    return result;
  }
  const lon = Number(point?.lon);
  const lat = Number(point?.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (lon === point.lon && lat === point.lat) return point;
  result.lon = lon;
  result.lat = lat;
  return result;
}

/** The port's options, with only what the caller gave. */
function portOptions({ against, exclude } = NO_OPTIONS, extra) {
  const options = { ...extra };
  if (against !== undefined) options.against = against;
  if (exclude?.length) options.exclude = exclude;
  return options;
}

/**
 * @typedef {object} HeightService
 * @property {(point: HeightPoint, options?: HeightOptions) => number|null} now
 *   Height in metres above the ellipsoid from what is loaded, or null.
 * @property {(position: {x: number, y: number, z: number}, options?: {exclude?: string[]}) => {x: number, y: number, z: number}|null} clampNow
 *   `position` (ECEF) moved onto the drawn surface along the ellipsoid
 *   normal, or null.
 * @property {(points: HeightPoint[], options?: HeightOptions & {ellipsoidMisses?: boolean}) => Promise<Array<number|null>>} batch
 *   Heights once the most detailed data has loaded; null per miss. A failed
 *   query rejects. With `ellipsoidMisses`, an answer from the bare
 *   ellipsoid (no terrain loaded there, or none at all) is a miss too.
 * @property {(positions: Array<{x: number, y: number, z: number}>, options?: {exclude?: string[]}) => Promise<Array<{x: number, y: number, z: number}|null>>} clampBatch
 *   Clamped copies of `positions`; null per miss, rejecting as `batch` does.
 * @property {() => {surface: boolean, clamp: boolean}} supported
 *   Whether the drawn surface can be queried at all (the renderer's
 *   `sampleHeight` capability); a renderer bound to nothing is asked anyway.
 */

/**
 * The height service of the renderer that draws `host` (the scene object
 * the caller holds, a viewer), made on first use. The query port is looked
 * up on each query, so a renderer bound later answers.
 * @param {object} host
 * @returns {HeightService}
 */
export function heightsOf(host) {
  let service = services.get(host);
  if (!service) {
    service = createHeights(host);
    services.set(host, service);
  }
  return service;
}

/**
 * The loaded height of the ground drawn at `point`: terrain while the globe is
 * shown, otherwise what is drawn (Google 3D hides the globe, and its terrain
 * answers nothing). Null or undefined when it cannot say. Without the globe
 * each call is a synchronous scene sample, too costly for every frame.
 * @param {object|undefined} host
 * @param {HeightPoint} point
 * @returns {number|null|undefined}
 */
export function loadedSurfaceHeight(host, point) {
  if (!host) return undefined;
  const heights = heightsOf(host);
  return findGlobe(host)?.isGlobeVisible?.() === true
    ? heights.now(point, { against: 'terrain' })
    : heights.supported().surface
      ? heights.now(point)
      : undefined;
}

/** Google 3D is drawn in place of the globe. */
const globeHidden = (host) => findGlobe(host)?.isGlobeVisible?.() === false;

/**
 * The ground height a view's frame is tested at (`viewFrameOf`), one rule for
 * every count of what is in view. Google 3D draws roofs and trees too, so with
 * the globe hidden the shared ground floor, where ground records are drawn,
 * comes first. A cell not loaded yet is asked for, and `waitedM` stands in,
 * else what is drawn.
 * @param {object|undefined} host
 * @param {{lon: number, lat: number}} at Degrees.
 * @param {{cachedGroundFloor: Function, warmGroundFloor: Function}} [floors]
 * @param {number|null} [waitedM] The height used until the cell loads: what
 *   `loadViewGround` answered, or one read from the screen.
 * @returns {number|null|undefined}
 */
export function viewGroundHeight(host, at, floors, waitedM = null) {
  if (floors && globeHidden(host)) {
    const floor = floors.cachedGroundFloor(at.lat, at.lon);
    if (Number.isFinite(floor)) return floor;
    floors.warmGroundFloor([at]);
    if (Number.isFinite(waitedM)) return waitedM;
  }
  return loadedSurfaceHeight(host, at);
}

/**
 * Whether the camera kept its view while a floor loaded: moved less than 2 km,
 * more than a followed aircraft covers in one wait, and turned less than about
 * 25 degrees. Compared at the eye: over high ground the points a slanted view
 * asks for lie kilometres apart.
 */
const sameView = (a, b) =>
  Boolean(a && b) &&
  distance(a.position, b.position) < 2000 &&
  dot(a.direction, b.direction) > 0.9;

/**
 * Load the ground floor cells `viewGroundHeight` reads for one view, for a
 * caller that can wait. At most two bounded waits: the height at the first
 * centre can move it into another cell. Returns at once with the globe shown
 * or every cell loaded, and stops at the first deadline or when `signal`
 * aborts. Answers the last floor it waited for, for a camera that moves on
 * meanwhile to a cell not loaded yet, or null when it has left that view.
 * @param {object|undefined} host
 * @param {(groundAt: Function) => {position: object, direction: object}|null} frameOn
 *   Builds the frame of the view as it is now, or null, asking `groundAt` for
 *   each height (`viewFrameOf`).
 * @param {{cachedGroundFloor: Function, resolveGroundFloorCellsBounded: Function}} [floors]
 * @param {AbortSignal|null} [signal]
 * @returns {Promise<number|null>}
 */
export async function loadViewGround(host, frameOn, floors, signal = null) {
  if (!floors || !globeHidden(host)) return null;
  let waitedM = null;
  for (let pass = 0; pass < 2; pass++) {
    const cold = [];
    const asked = frameOn((at) => {
      const floor = floors.cachedGroundFloor(at.lat, at.lon);
      if (!Number.isFinite(floor)) cold.push(at);
      return floor;
    });
    if (!cold.length) break;
    const { late } = await floors.resolveGroundFloorCellsBounded(cold, {
      signal,
    });
    const now = frameOn(() => null);
    // The centre of the view is asked for first.
    waitedM = sameView(asked, now)
      ? (floors.cachedGroundFloor(cold[0].lat, cold[0].lon) ?? waitedM)
      : null;
    if (late || signal?.aborted) break;
  }
  return waitedM;
}

function createHeights(host) {
  const query = () => findQuery(host);
  /** The port for an asynchronous query: a destroyed scene fails it. */
  const asyncQuery = () => {
    if (host?.isDestroyed?.()) throw new Error('This scene has been destroyed');
    return query();
  };
  const scratch = { lon: 0, lat: 0 };

  const service = {
    now(point, options = NO_OPTIONS) {
      const port = query();
      const at = degreesOf(point, scratch);
      if (!port || !at) return null;
      try {
        return metres(port.sampleHeightNow(at, portOptions(options)));
      } catch {
        return null;
      }
    },

    clampNow(position, { exclude } = NO_OPTIONS) {
      const at = finite(position) ? toLonLatH(position) : null;
      if (!at) return null;
      const { lon, lat } = at;
      const height = service.now({ lon, lat }, { exclude });
      return height === null ? null : fromDegrees(lon, lat, height);
    },

    async batch(points, options = NO_OPTIONS) {
      const at = points.map((point) => {
        const degrees = degreesOf(point, { lon: 0, lat: 0 });
        return degrees && { lon: degrees.lon, lat: degrees.lat };
      });
      const valid = at.filter(Boolean);
      const port = asyncQuery();
      if (!valid.length || !port) return at.map(() => null);
      const samples = await port.sampleHeight(
        valid,
        portOptions(options, { mostDetailed: true }),
      );
      let next = 0;
      return at.map((point) => {
        if (!point) return null;
        const sample = samples[next++];
        if (options.ellipsoidMisses && sample?.source === 'ellipsoid')
          return null;
        return metres(sample?.height);
      });
    },

    async clampBatch(positions, { exclude } = NO_OPTIONS) {
      // Copies taken now, so a caller changing its positions while the
      // query runs cannot shift the answers.
      const at = positions.map((p) =>
        finite(p) ? { x: p.x, y: p.y, z: p.z } : null,
      );
      const valid = at.filter(Boolean);
      const port = asyncQuery();
      if (!valid.length || !port) return at.map(() => null);
      const clamped = await port.clampToSurface(
        valid,
        portOptions({ exclude }),
      );
      let next = 0;
      return at.map((p) => {
        if (!p) return null;
        const result = clamped[next++];
        return finite(result) ? result : null;
      });
    },

    supported() {
      const capabilities = rendererOf(host)?.capabilities;
      if (!capabilities) return SUPPORT[+Boolean(query())];
      return SUPPORT[+capabilities.has('sampleHeight')];
    },
  };
  return service;
}
