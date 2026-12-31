/**
 * The orbital view's map overlay, as data: hairline country outlines and
 * coastlines, upright callouts for the countries, seas, islands and cities in
 * view, and the land ahead on the ground track, all from the bundled Natural
 * Earth packs (`src/data/local_data/natural_earth/`). No network, no renderer
 * and no DOM here: `src/ui/cockpitOrbitalGeoOverlay.js` feeds it the camera
 * and the renderer's projection and paints what it returns.
 *
 * The work a frame does is bounded: outlines are split into short paths with
 * a bounding cap each, so one dot product drops a path out of view or over
 * the horizon; a path in view is projected in one batch and traced at screen
 * resolution (a vertex under `MIN_SEGMENT_PX` from the last one drawn is
 * skipped), from a coarse copy (`COARSE_STEP_M`) once a pixel covers more
 * than `COARSE_MPP_M` of ground, and a far one (`FAR_STEP_M`) for a view of
 * the whole disc. Everything is in Earth-fixed coordinates, so
 * the antimeridian needs nothing but the seams Natural Earth cuts along it.
 */
import { WGS84, fromDegreesInto } from '../geo/ellipsoid.js';
import {
  EARTH_RADIUS_KM,
  destinationPoint,
  pointInRing,
} from '../geoDistance.js';
import {
  insideAperture,
  TUBE_ANCHOR_CULL_RADIUS,
  TUBE_OVERLAY_CLIP_RADIUS,
  warpScenePixel,
} from '../styles/sensorWarp.js';
import { hypot2, hypot3 } from '../geo/vector.js';

/** Vertices closer than this on screen to the last one drawn are skipped. */
export const MIN_SEGMENT_PX = 1.25;

/** Sample long chords before bending them through the lens, in scene CSS pixels. */
const WARP_STEP_PX = 28;
const MAX_WARP_STEPS = 128;

/** Ground spacing of the coarse copy of each outline, metres. */
export const COARSE_STEP_M = 20_000;

/** Ground metres a pixel covers above which the coarse copy is drawn. */
export const COARSE_MPP_M = 2_500;

/** Ground spacing of the far copy, for a whole-disc view, metres. */
export const FAR_STEP_M = 60_000;

/** Ground metres a pixel covers above which the far copy is drawn. */
export const FAR_MPP_M = 8_000;

/** Vertices a path holds at most, so culling stays tight on long coasts. */
export const PATH_MAX_POINTS = 160;

/** At most this many callouts in view at once. */
export const LABEL_LIMIT = 12;

/** How far along the ground track the land ahead is looked for, km. */
export const LANDFALL_MAX_KM = 2_000;

/** The step the land ahead is looked for in, km; refined by bisection. */
export const LANDFALL_STEP_KM = 12;

const EARTH_RADIUS_M = EARTH_RADIUS_KM * 1000;
const A = WGS84.radii.x;
const B = WGS84.radii.z;
const DEG = Math.PI / 180;
/** Square degrees of a grid cell in the land index. */
const CELL_DEG = 10;

/** Marine classes named on the map; oceans are left to the banner. */
const SEA_KINDS = new Set(['sea', 'gulf', 'strait', 'channel', 'sound', 'bay']);
const ISLAND_KINDS = new Set(['Island', 'Island group']);

// --- Building the pack ----------------------------------------------------

/**
 * Whether the edge from `a` to `b` ([lon, lat]) is a cut Natural Earth made
 * rather than a coast or border: along the antimeridian, where a feature
 * that crosses it is split, or along a pole, where Antarctica closes.
 */
export function isSeamEdge(a, b) {
  return (
    (Math.abs(a[0]) >= 179.999 && Math.abs(b[0]) >= 179.999) ||
    (Math.abs(a[1]) >= 89.999 && Math.abs(b[1]) >= 89.999)
  );
}

/**
 * An open ring ([lon, lat][]) as the open polylines to draw: the whole ring
 * closed back to its start, or, where it has seams, the runs between them.
 * @returns {Array<Array<[number, number]>>}
 */
export function ringPolylines(ring) {
  const n = ring?.length ?? 0;
  if (n < 2) return [];
  const seams = [];
  for (let i = 0; i < n; i += 1)
    if (isSeamEdge(ring[i], ring[(i + 1) % n])) seams.push(i);
  if (!seams.length) return [[...ring, ring[0]]];
  const lines = [];
  // Start just after a seam and walk the ring once round.
  const start = (seams[0] + 1) % n;
  let line = [ring[start]];
  for (let k = 1; k <= n; k += 1) {
    const i = (start + k - 1) % n;
    const j = (start + k) % n;
    if (isSeamEdge(ring[i], ring[j])) {
      if (line.length > 1) lines.push(line);
      line = [ring[j]];
    } else line.push(ring[j]);
  }
  if (line.length > 1) lines.push(line);
  return lines;
}

const scratchPoint = { x: 0, y: 0, z: 0 };

/** Packed ECEF `x, y, z` on the ellipsoid for [lon, lat] points. */
function packEcef(points) {
  const out = new Float64Array(points.length * 3);
  points.forEach(([lon, lat], i) => {
    fromDegreesInto(lon, lat, 0, scratchPoint);
    out[i * 3] = scratchPoint.x;
    out[i * 3 + 1] = scratchPoint.y;
    out[i * 3 + 2] = scratchPoint.z;
  });
  return out;
}

/** Every `stepM` of chord along packed positions, both ends kept. */
export function decimatePacked(positions, stepM) {
  const n = positions.length / 3;
  if (n <= 2) return positions;
  const keep = [0];
  let last = 0;
  const step2 = stepM * stepM;
  for (let i = 1; i < n - 1; i += 1) {
    const dx = positions[i * 3] - positions[last * 3];
    const dy = positions[i * 3 + 1] - positions[last * 3 + 1];
    const dz = positions[i * 3 + 2] - positions[last * 3 + 2];
    if (dx * dx + dy * dy + dz * dz >= step2) {
      keep.push(i);
      last = i;
    }
  }
  keep.push(n - 1);
  if (keep.length === n) return positions;
  const out = new Float64Array(keep.length * 3);
  keep.forEach((index, k) => {
    out[k * 3] = positions[index * 3];
    out[k * 3 + 1] = positions[index * 3 + 1];
    out[k * 3 + 2] = positions[index * 3 + 2];
  });
  return out;
}

/**
 * The cap that bounds packed positions: its centre as a unit vector and its
 * angular radius from the Earth's centre, radians.
 */
export function boundingCap(positions) {
  const n = positions.length / 3;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < n; i += 1) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const m = hypot3(x, y, z) || 1;
    sx += x / m;
    sy += y / m;
    sz += z / m;
  }
  const m = hypot3(sx, sy, sz);
  if (!(m > 1e-9)) return { x: 1, y: 0, z: 0, radius: Math.PI };
  sx /= m;
  sy /= m;
  sz /= m;
  let minDot = 1;
  for (let i = 0; i < n; i += 1) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const dot = (x * sx + y * sy + z * sz) / (hypot3(x, y, z) || 1);
    if (dot < minDot) minDot = dot;
  }
  return { x: sx, y: sy, z: sz, radius: Math.acos(Math.max(-1, minDot)) };
}

/** A polyline ([lon, lat][]) as drawable paths of at most PATH_MAX_POINTS. */
function pathsOf(line) {
  const paths = [];
  for (let start = 0; start < line.length - 1; start += PATH_MAX_POINTS - 1) {
    const chunk = line.slice(start, start + PATH_MAX_POINTS);
    if (chunk.length < 2) break;
    const positions = packEcef(chunk);
    paths.push({
      positions,
      coarse: decimatePacked(positions, COARSE_STEP_M),
      far: decimatePacked(positions, FAR_STEP_M),
      cap: boundingCap(positions),
    });
  }
  return paths;
}

/**
 * A ring's longitudes made continuous across the antimeridian (each within
 * 180° of the one before), so planar measures work on it.
 */
function unwrapRing(ring) {
  const out = [];
  let previous = null;
  for (const [lon, lat] of ring) {
    let x = lon;
    if (previous !== null) x -= 360 * Math.round((x - previous) / 360);
    out.push([x, lat]);
    previous = x;
  }
  return out;
}

/** Approximate area of a ring, km² (planar degrees, shrunk by latitude). */
export function ringAreaKm2(ring) {
  const flat = unwrapRing(ring);
  let sum = 0;
  let latSum = 0;
  for (let i = 0, j = flat.length - 1; i < flat.length; j = i, i += 1) {
    sum += (flat[j][0] - flat[i][0]) * (flat[j][1] + flat[i][1]);
    latSum += flat[i][1];
  }
  const meanLat = flat.length ? latSum / flat.length : 0;
  return (Math.abs(sum) / 2) * Math.cos(meanLat * DEG) * 111.32 * 111.32;
}

const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Where to write a ring's name: the middle of the widest span across it on
 * a few lines of latitude through its body, so a crescent or an L-shaped
 * country is labelled on land rather than at a centroid outside it.
 * @returns {{lon: number, lat: number}|null}
 */
export function labelPoint(ring) {
  if (!ring || ring.length < 3) return null;
  const flat = unwrapRing(ring);
  let south = Infinity;
  let north = -Infinity;
  let cx = 0;
  let cy = 0;
  let area = 0;
  for (let i = 0, j = flat.length - 1; i < flat.length; j = i, i += 1) {
    const [x0, y0] = flat[j];
    const [x1, y1] = flat[i];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
    south = Math.min(south, y1);
    north = Math.max(north, y1);
  }
  if (Math.abs(area) < 1e-12) return null;
  cx /= 3 * area;
  cy /= 3 * area;
  const span = north - south;
  const lines = [
    cy,
    south + span * 0.35,
    south + span * 0.5,
    south + span * 0.65,
  ];
  let best = null;
  for (const lat of lines) {
    const xs = [];
    for (let i = 0, j = flat.length - 1; i < flat.length; j = i, i += 1) {
      const [x0, y0] = flat[j];
      const [x1, y1] = flat[i];
      if (y0 > lat === y1 > lat) continue;
      xs.push(x0 + ((lat - y0) / (y1 - y0)) * (x1 - x0));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // Wider spans, then those nearer the centroid's latitude, win.
      const width =
        (xs[k + 1] - xs[k]) * Math.cos(lat * DEG) * (lat === cy ? 1.15 : 1);
      if (!best || width > best.width)
        best = { width, lon: (xs[k] + xs[k + 1]) / 2, lat };
    }
  }
  return best
    ? { lon: wrap(best.lon), lat: best.lat }
    : { lon: wrap(cx), lat: cy };
}

/** A callout at a point, with its Earth-fixed position. */
function labelAt(kind, name, point, extra) {
  fromDegreesInto(point.lon, point.lat, 0, scratchPoint);
  return {
    kind,
    name,
    lon: point.lon,
    lat: point.lat,
    x: scratchPoint.x,
    y: scratchPoint.y,
    z: scratchPoint.z,
    ...extra,
  };
}

/**
 * A ring ready for point tests: its box, [west, south, east, north], and,
 * for one that crosses the antimeridian, its longitudes made continuous
 * (`jumps`). A polar ring whose edges run along ±180 would collapse when
 * made continuous, and is tested as stored.
 */
function indexedRing(ring) {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  let jumps = false;
  for (let i = 0; i < ring.length; i += 1) {
    const [lon, lat] = ring[i];
    if (i > 0 && Math.abs(lon - ring[i - 1][0]) > 180) jumps = true;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const box = [west, south, east, north];
  if (!jumps) return { ring, box, jumps: false };
  const flat = unwrapRing(ring);
  let low = Infinity;
  let high = -Infinity;
  for (const [x] of flat) {
    low = Math.min(low, x);
    high = Math.max(high, x);
  }
  return high - low < 180
    ? { ring: flat, box, jumps: true }
    : { ring, box, jumps: false };
}

/** File an indexed ring under every CELL_DEG cell its box touches. */
function fileInCells(cells, entry) {
  const [west, south, east, north] = entry.box;
  const fromX = Math.floor((entry.jumps ? -180 : west) / CELL_DEG);
  const toX = Math.floor((entry.jumps ? 180 - CELL_DEG : east) / CELL_DEG);
  for (
    let cy = Math.floor(south / CELL_DEG);
    cy <= Math.floor(north / CELL_DEG);
    cy += 1
  )
    for (let cx = fromX; cx <= toX; cx += 1) {
      const key = `${cx}:${cy}`;
      const list = cells.get(key);
      if (list) list.push(entry);
      else cells.set(key, [entry]);
    }
}

/**
 * The land, indexed by CELL_DEG cells, for point tests along the track: each
 * country part's outer ring (lakes and enclaves count as land), and each
 * named island's rings.
 */
function buildLandIndex(land, islands) {
  const cells = new Map();
  for (const country of land)
    for (const part of country.parts || []) {
      const ring = part?.[0];
      if (ring?.length >= 3)
        fileInCells(cells, { country, ...indexedRing(ring) });
    }
  const islandCells = new Map();
  for (const island of islands)
    fileInCells(islandCells, { island, ...indexedRing(island.ring) });
  return { cells, islandCells };
}

/** Whether an indexed ring holds a point. */
function ringHolds(entry, lat, lon) {
  const [west, south, east, north] = entry.box;
  if (lat < south || lat > north) return false;
  if (!entry.jumps) {
    if (lon < west || lon > east) return false;
    return pointInRing(entry.ring, lat, lon);
  }
  // A ring across the antimeridian, unwrapped: try the point both ways.
  const reference = entry.ring[0][0];
  const shifted = lon - 360 * Math.round((lon - reference) / 360);
  return pointInRing(entry.ring, lat, shifted);
}

function indexedAt(cells, lat, lon) {
  const key = `${Math.floor(wrap(lon) / CELL_DEG)}:${Math.floor(lat / CELL_DEG)}`;
  for (const entry of cells.get(key) || [])
    if (ringHolds(entry, lat, wrap(lon))) return entry;
  return null;
}

/**
 * Build the overlay's pack from the decoded packs.
 * @param {{land?: Array<{name: string, countryCode: string|null,
 *   parts: Array<Array<Array<[number, number]>>>}>,
 *   water?: Array<{name: string, kind: string, parts: Array<Array<Array<[number, number]>>>}>,
 *   places?: Array<[string, number, number, number, number]>,
 *   regions?: Array<{name: string, featurecla: string,
 *   polygons: Array<Array<[number, number]>>}>}} packs `land` and `water`
 *   as `placePolygons()` gives them, `places` as `populatedPlaces()` does,
 *   `regions` the features of `regions.json` (islands are taken from it).
 */
export function buildGeoPack({
  land = [],
  water = [],
  places = [],
  regions = [],
} = {}) {
  const paths = [];
  const labels = [];
  const countryNames = new Set();
  for (const country of land) {
    const parts = country.parts || [];
    for (const part of parts)
      for (const line of ringPolylines(part?.[0])) paths.push(...pathsOf(line));
    // The name goes on the largest part.
    let largest = null;
    for (const part of parts) {
      const area = ringAreaKm2(part?.[0] || []);
      if (!largest || area > largest.area) largest = { ring: part[0], area };
    }
    const point = largest && labelPoint(largest.ring);
    if (!point) continue;
    countryNames.add(String(country.name).toLowerCase());
    labels.push(
      labelAt('country', country.name, point, {
        countryCode: country.countryCode ?? null,
        sizeKm: Math.sqrt(largest.area),
      }),
    );
  }
  for (const sea of water) {
    if (sea.kind === 'ocean') continue;
    let largest = null;
    for (const part of sea.parts || []) {
      const area = ringAreaKm2(part?.[0] || []);
      if (!largest || area > largest.area) largest = { ring: part[0], area };
    }
    const point = largest && labelPoint(largest.ring);
    if (point)
      labels.push(
        labelAt('sea', sea.name, point, { sizeKm: Math.sqrt(largest.area) }),
      );
  }
  const islands = [];
  for (const region of regions) {
    if (!ISLAND_KINDS.has(region.featurecla) || !region.name) continue;
    // An island that is a country is named as the country.
    if (countryNames.has(String(region.name).toLowerCase())) continue;
    let largest = null;
    for (const ring of region.polygons || []) {
      const area = ringAreaKm2(ring || []);
      if (!largest || area > largest.area) largest = { ring, area };
    }
    if (!largest) continue;
    for (const ring of region.polygons || [])
      if (ring?.length >= 3) islands.push({ name: region.name, ring });
    const point = labelPoint(largest.ring);
    if (point)
      labels.push(
        labelAt('island', region.name, point, {
          sizeKm: Math.sqrt(largest.area),
        }),
      );
  }
  for (const row of places) {
    const [name, lat, lon, scalerank, rankMax] = row;
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    labels.push(
      labelAt('city', name, { lon, lat }, { scalerank, rankMax: rankMax ?? 0 }),
    );
  }
  return { paths, labels, landIndex: buildLandIndex(land, islands) };
}

// --- The view -------------------------------------------------------------

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * The camera as the overlay reads it.
 * @param {{position: {x: number, y: number, z: number},
 *   direction: {x: number, y: number, z: number}, fovy: number,
 *   aspectRatio: number}} pose The camera port's pose.
 * @param {number} widthPx Canvas width, CSS pixels.
 * @param {number} heightPx Canvas height, CSS pixels.
 * @returns {object|null} Null without a usable pose or canvas.
 */
export function geoViewOf(pose, widthPx, heightPx) {
  const eye = pose?.position;
  const direction = pose?.direction;
  if (!eye || !direction || !(widthPx > 0) || !(heightPx > 0)) return null;
  const fovy = Number.isFinite(pose.fovy) && pose.fovy > 0 ? pose.fovy : 1;
  const aspect =
    Number.isFinite(pose.aspectRatio) && pose.aspectRatio > 0
      ? pose.aspectRatio
      : widthPx / heightPx;
  const eyeR = hypot3(eye.x, eye.y, eye.z);
  if (!(eyeR > EARTH_RADIUS_M)) return null;
  const tanHalf = Math.tan(fovy / 2);
  // How far the view's centre ray runs to the ground (a sphere is enough
  // for a scale), or to the limb when it misses.
  const b = dot(eye, direction);
  const c = eyeR * eyeR - EARTH_RADIUS_M * EARTH_RADIUS_M;
  const disc = b * b - c;
  const groundM = disc >= 0 && b < 0 ? -b - Math.sqrt(disc) : Math.sqrt(c);
  const halfDiag = Math.atan(tanHalf * hypot2(1, aspect));
  const discRadius = Math.asin(EARTH_RADIUS_M / eyeR);
  return {
    eye: { x: eye.x, y: eye.y, z: eye.z },
    eyeUnit: { x: eye.x / eyeR, y: eye.y / eyeR, z: eye.z / eyeR },
    // Normal of the ellipsoid's horizon plane in Earth-fixed coordinates.
    horizonNormal: {
      x: eye.x / (A * A),
      y: eye.y / (A * A),
      z: eye.z / (B * B),
    },
    eyeR,
    direction: { x: direction.x, y: direction.y, z: direction.z },
    halfDiag,
    discInCone:
      halfDiag > discRadius && -b / eyeR >= Math.cos(halfDiag - discRadius),
    // Geocentric angle from the point under the eye to its horizon.
    horizon: Math.acos(Math.min(1, EARTH_RADIUS_M / eyeR)),
    widthPx,
    heightPx,
    mppM: (groundM * 2 * tanHalf) / heightPx,
  };
}

/** Whether a cap (unit centre, angular radius) may show in the view. */
export function capInView(cap, view) {
  // Over the horizon, all of it.
  const gamma = Math.acos(Math.max(-1, Math.min(1, dot(cap, view.eyeUnit))));
  if (gamma - cap.radius > view.horizon + 0.002) return false;
  if (view.discInCone || cap.radius > Math.PI / 3) return true;
  // Outside the camera's cone.
  const vx = cap.x * EARTH_RADIUS_M - view.eye.x;
  const vy = cap.y * EARTH_RADIUS_M - view.eye.y;
  const vz = cap.z * EARTH_RADIUS_M - view.eye.z;
  const distance = hypot3(vx, vy, vz) || 1;
  const theta = Math.acos(
    Math.max(
      -1,
      Math.min(
        1,
        (vx * view.direction.x +
          vy * view.direction.y +
          vz * view.direction.z) /
          distance,
      ),
    ),
  );
  const chord = 2 * EARTH_RADIUS_M * Math.sin(cap.radius / 2);
  const alpha = Math.asin(Math.min(1, chord / distance));
  return theta - alpha < view.halfDiag;
}

/** Whether a point on the ellipsoid faces the eye (not over the horizon). */
export function facesEye(x, y, z, view) {
  const n = view.horizonNormal;
  return x * n.x + y * n.y + z * n.z > 1;
}

/**
 * Trace the outlines in view into `sink` (a 2D canvas context, or anything
 * with `moveTo` and `lineTo`), in CSS pixels offset by `offsetX`/`offsetY`.
 * @param {{paths: object[]}} pack
 * @param {object} view `geoViewOf`.
 * @param {(source: Float64Array, out: Float32Array) => void} projectMany
 *   The query port's batch projection (NaN behind the eye).
 * @param {{moveTo: Function, lineTo: Function}} sink
 * @param {{offsetX?: number, offsetY?: number, sensor?: object,
 *   scratch?: {out: Float32Array, pixel?: {x: number, y: number}}}} [options]
 * @returns {{paths: number, points: number, segments: number}}
 */
export function traceGeoPaths(pack, view, projectMany, sink, options = {}) {
  const { offsetX = 0, offsetY = 0, sensor } = options;
  const scratch = options.scratch ?? { out: new Float32Array(0) };
  const pixel = sensor?.warp ? (scratch.pixel ??= { x: 0, y: 0 }) : null;
  const detail =
    view.mppM > FAR_MPP_M
      ? 'far'
      : view.mppM > COARSE_MPP_M
        ? 'coarse'
        : 'positions';
  const minSeg2 = MIN_SEGMENT_PX * MIN_SEGMENT_PX;
  // Clip projected segments to a slight viewport pad so long borders crossing
  // the screen at high zoom (e.g. 8×) still draw even when both endpoints fall
  // outside the viewport.
  // The warped picture only samples pixels inside the source texture.
  const pad = pixel ? 0 : 2;
  const clipMinX = -pad;
  const clipMinY = -pad;
  const clipMaxX = view.widthPx + pad;
  const clipMaxY = view.heightPx + pad;
  const stats = { paths: 0, points: 0, segments: 0 };
  for (const path of pack.paths) {
    if (!capInView(path.cap, view)) continue;
    const source = path[detail];
    const n = source.length / 3;
    if (scratch.out.length < n * 2) {
      scratch.out = new Float32Array(Math.max(n * 2, 512));
      scratch.views = [];
    }
    // Keep the query's exact-size output views across frames.
    const views = (scratch.views ??= []);
    const out = (views[n] ??= scratch.out.subarray(0, n * 2));
    projectMany(source, out);
    stats.paths += 1;
    stats.points += n;
    let penDown = false;
    let hasPrev = false;
    let prevX = 0;
    let prevY = 0;
    let prevInside = false;
    for (let i = 0; i < n; i += 1) {
      const sx = out[i * 2];
      const sy = out[i * 2 + 1];
      const valid =
        Number.isFinite(sx) &&
        Number.isFinite(sy) &&
        facesEye(source[i * 3], source[i * 3 + 1], source[i * 3 + 2], view);
      if (!valid) {
        hasPrev = false;
        penDown = false;
        continue;
      }
      const inside =
        sx >= clipMinX && sx <= clipMaxX && sy >= clipMinY && sy <= clipMaxY;
      if (!hasPrev) {
        hasPrev = true;
        prevX = sx;
        prevY = sy;
        prevInside = inside;
        continue;
      }
      const dx = sx - prevX;
      const dy = sy - prevY;
      // Skip tiny interior steps when already inside the viewport.
      if (dx * dx + dy * dy < minSeg2 && i < n - 1 && prevInside) {
        continue;
      }
      // Liang-Barsky clip of segment (prevX, prevY) → (sx, sy) to viewport box.
      let x0 = prevX;
      let y0 = prevY;
      let x1 = sx;
      let y1 = sy;
      let visible = true;
      if (!prevInside || !inside) {
        let t0 = 0;
        let t1 = 1;
        for (let edge = 0; edge < 4; edge += 1) {
          const p = edge === 0 ? -dx : edge === 1 ? dx : edge === 2 ? -dy : dy;
          const q =
            edge === 0
              ? prevX - clipMinX
              : edge === 1
                ? clipMaxX - prevX
                : edge === 2
                  ? prevY - clipMinY
                  : clipMaxY - prevY;
          if (p === 0) {
            if (q < 0) {
              visible = false;
              break;
            }
          } else {
            const r = q / p;
            if (p < 0) {
              if (r > t1) {
                visible = false;
                break;
              }
              if (r > t0) t0 = r;
            } else {
              if (r < t0) {
                visible = false;
                break;
              }
              if (r < t1) t1 = r;
            }
          }
        }
        x0 = prevX + t0 * dx;
        y0 = prevY + t0 * dy;
        x1 = prevX + t1 * dx;
        y1 = prevY + t1 * dy;
      }
      if (visible) {
        // A run continues exactly when the previous segment ended at its
        // original vertex inside the viewport.
        if (pixel) {
          const dx = x1 - x0;
          const dy = y1 - y0;
          const length2 = dx * dx + dy * dy;
          const steps =
            length2 <= WARP_STEP_PX * WARP_STEP_PX
              ? 1
              : Math.min(
                  MAX_WARP_STEPS,
                  Math.ceil(Math.sqrt(length2) / WARP_STEP_PX),
                );
          for (let step = penDown ? 1 : 0; step <= steps; step += 1) {
            pixel.x = x0 + (step / steps) * dx;
            pixel.y = y0 + (step / steps) * dy;
            warpScenePixel(
              pixel,
              view.widthPx,
              view.heightPx,
              sensor.k1,
              sensor.k2,
            );
            if (step === 0) sink.moveTo(pixel.x + offsetX, pixel.y + offsetY);
            else sink.lineTo(pixel.x + offsetX, pixel.y + offsetY);
          }
          stats.segments += steps;
        } else {
          if (!penDown) sink.moveTo(x0 + offsetX, y0 + offsetY);
          sink.lineTo(x1 + offsetX, y1 + offsetY);
          stats.segments += 1;
        }
      }
      penDown = visible && inside;
      prevX = sx;
      prevY = sy;
      prevInside = inside;
    }
  }
  return stats;
}

// --- Callouts -------------------------------------------------------------

/**
 * The most prominent city rank (Natural Earth scalerank) named at a ground
 * scale, or -1 for none: only capitals and megacities from far out, towns
 * once a pixel covers a few hundred metres.
 */
export function cityRankLimit(mppM) {
  if (mppM > 6_000) return -1;
  if (mppM > 2_500) return 1;
  if (mppM > 1_000) return 3;
  if (mppM > 400) return 5;
  if (mppM > 150) return 7;
  return 9;
}

/** Selection precedence and the type size and tracking in cockpitOrbital.css. */
const KIND_RULES = Object.freeze({
  landfall: { order: 0, fontPx: 10.5, tracking: 0.2 },
  country: { order: 1, minPx: 40, fontPx: 13, tracking: 0.32 },
  sea: { order: 2, minPx: 70, fontPx: 11.5, tracking: 0.36 },
  island: { order: 3, minPx: 10, maxPx: 900, fontPx: 10.5, tracking: 0.22 },
  city: { order: 4, fontPx: 10.5, tracking: 0.16 },
});
const COMPACT_COUNTRY_TYPE = { fontPx: 12, tracking: 0.24 };
const DEFAULT_TYPE = { fontPx: 11, tracking: 0.22 };

/** The upright callout including its tracking, shadow and any dot or diamond. */
export function labelBox(kind, name, x, y, compact = false) {
  const smallCountry = compact && kind === 'country';
  const { fontPx, tracking } = smallCountry
    ? COMPACT_COUNTRY_TYPE
    : (KIND_RULES[kind] ?? DEFAULT_TYPE);
  const width = String(name).toUpperCase().length * (0.6 + tracking) * fontPx;
  // A city's ring starts 3px left of its anchor, with the text 5px past it.
  const left = kind === 'city' ? x - 3 : x - width / 2;
  const right = kind === 'city' ? x + 8 + width : x + width / 2;
  // The landfall diamond sits above the text, rather than alongside it.
  const top = kind === 'landfall' ? y - 7 : y - fontPx / 2;
  const bottom = kind === 'landfall' ? y + 8 + fontPx : y + fontPx / 2;
  return { left: left - 4, right: right + 4, top: top - 3, bottom: bottom + 4 };
}

const overlaps = (a, b) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Place one callout in display pixels, both at selection and between selections. */
export function placeGeoLabel(label, view, project, options, placed) {
  if (!facesEye(label.x, label.y, label.z, view)) return null;
  const scene = project(label);
  const { widthPx: w, heightPx: h } = view;
  if (!scene || !(scene.x >= 0 && scene.x <= w && scene.y >= 0 && scene.y <= h))
    return null;
  const { sensor, keepOut, margin = 14 } = options;
  const screen = { x: scene.x, y: scene.y };
  if (sensor?.warp) warpScenePixel(screen, w, h, sensor.k1, sensor.k2);
  const { x, y } = screen;
  if (sensor?.tube && !insideAperture(x, y, w, h, TUBE_ANCHOR_CULL_RADIUS))
    return null;
  if (
    keepOut &&
    label.kind !== 'landfall' &&
    hypot2(x - keepOut.x, y - keepOut.y) < keepOut.r
  )
    return null;
  const name = options.textOf?.(label) ?? label.name;
  const box = labelBox(label.kind, name, x, y, options.compact);
  if (
    box.left < margin ||
    box.top < margin ||
    box.right > w - margin ||
    box.bottom > h - margin
  )
    return null;
  if (sensor?.tube) {
    // The farthest corner from the tube centre bounds all four corners.
    const farX =
      Math.abs(box.left - w / 2) > Math.abs(box.right - w / 2)
        ? box.left
        : box.right;
    const farY =
      Math.abs(box.top - h / 2) > Math.abs(box.bottom - h / 2)
        ? box.top
        : box.bottom;
    if (!insideAperture(farX, farY, w, h, TUBE_OVERLAY_CLIP_RADIUS))
      return null;
  }
  if (
    options.excludeRects?.some((rect) => overlaps(rect, box)) ||
    placed.some((other) => overlaps(other.box, box))
  )
    return null;
  return { label, x, y, box };
}

/**
 * The callouts to show in the view: in view and facing the eye, large enough
 * on screen for their kind (cities by rank for the scale), clear of the
 * nadir cross and of each other, in precedence order (the land ahead, then
 * countries by size, seas, islands, cities by rank), at most `limit`.
 * @param {{labels: object[]}} pack
 * @param {object} view `geoViewOf`.
 * @param {(position: {x: number, y: number, z: number}) => ({x: number, y: number}|null)} project
 * @param {{limit?: number, extra?: object[], keepOut?: {x: number, y: number, r: number}|null,
 *   excludeRects?: Array<{left: number, right: number, top: number, bottom: number}>,
 *   sensor?: object, textOf?: Function, compact?: boolean, margin?: number}} [options] `extra` callouts (the land ahead) are
 *   placed first.
 * @returns {Array<{label: object, x: number, y: number}>}
 */
export function selectGeoLabels(pack, view, project, options = {}) {
  const { limit = LABEL_LIMIT, extra = [] } = options;
  const rankLimit = cityRankLimit(view.mppM);
  const candidates = [];
  const consider = (label) => {
    const rule = KIND_RULES[label.kind];
    if (!rule) return;
    if (label.kind === 'city') {
      if (!(label.scalerank <= rankLimit)) return;
    } else if (label.kind !== 'landfall') {
      const sizePx = (label.sizeKm * 1000) / view.mppM;
      if (sizePx < rule.minPx || (rule.maxPx && sizePx > rule.maxPx)) return;
    }
    // Cheap first: over the horizon or far outside the cone.
    const ux = label.x / EARTH_RADIUS_M;
    const uy = label.y / EARTH_RADIUS_M;
    const uz = label.z / EARTH_RADIUS_M;
    if (
      ux * view.eyeUnit.x + uy * view.eyeUnit.y + uz * view.eyeUnit.z <
      Math.cos(view.horizon) - 0.01
    )
      return;
    candidates.push(label);
  };
  for (const label of extra) consider(label);
  for (const label of pack.labels) consider(label);
  candidates.sort((a, b) => {
    const order = KIND_RULES[a.kind].order - KIND_RULES[b.kind].order;
    if (order) return order;
    if (a.kind === 'city')
      return a.scalerank - b.scalerank || (b.rankMax ?? 0) - (a.rankMax ?? 0);
    return (b.sizeKm ?? 0) - (a.sizeKm ?? 0);
  });
  const placed = [];
  for (const label of candidates) {
    if (placed.length >= limit) break;
    const screen = placeGeoLabel(label, view, project, options, placed);
    if (screen) placed.push(screen);
  }
  return placed.map(({ label, x, y }) => ({ label, x, y }));
}

// --- The land ahead -------------------------------------------------------

/**
 * The land at a point, or null: the country (and island, when one is named)
 * whose outline holds it.
 * @returns {{name: string, countryCode: string|null, island: string|null}|null}
 */
export function landAt(pack, lat, lon) {
  const entry = indexedAt(pack.landIndex.cells, lat, lon);
  if (!entry) return null;
  const island = indexedAt(pack.landIndex.islandCells, lat, lon);
  return {
    name: entry.country.name,
    countryCode: entry.country.countryCode ?? null,
    island: island ? island.island.name : null,
  };
}

/**
 * The first land along the ground track from a point over water, within
 * `maxKm`: where it is, how far, and in how long at the ground speed. Null
 * over land, without a track, or with no land in range.
 * @param {object} pack `buildGeoPack`.
 * @param {{latitude: number, longitude: number, bearingDeg: number,
 *   altitudeM?: number, velocityMps?: number, groundSpeedMps?: number|null}} subject
 * @param {{maxKm?: number, stepKm?: number}} [options]
 * @returns {{name: string, countryCode: string|null, island: string|null,
 *   distanceKm: number, etaS: number|null, lat: number, lon: number}|null}
 */
export function landfallAhead(pack, subject, options = {}) {
  const { maxKm = LANDFALL_MAX_KM, stepKm = LANDFALL_STEP_KM } = options;
  const {
    latitude,
    longitude,
    bearingDeg,
    altitudeM,
    velocityMps,
    groundSpeedMps,
  } = subject || {};
  if (![latitude, longitude, bearingDeg].every(Number.isFinite)) return null;
  if (landAt(pack, latitude, longitude)) return null;
  const at = (km) =>
    destinationPoint(latitude, longitude, bearingDeg, km * 1000);
  let previousKm = 0;
  for (let km = stepKm; km <= maxKm; km += stepKm) {
    const point = at(km);
    if (!landAt(pack, point.lat, point.lon)) {
      previousKm = km;
      continue;
    }
    // Close in on the coast between the last point at sea and this one.
    let lowKm = previousKm;
    let highKm = km;
    for (let i = 0; i < 6; i += 1) {
      const midKm = (lowKm + highKm) / 2;
      const mid = at(midKm);
      if (landAt(pack, mid.lat, mid.lon)) highKm = midKm;
      else lowKm = midKm;
    }
    const coast = at(highKm);
    const land =
      landAt(pack, coast.lat, coast.lon) ?? landAt(pack, point.lat, point.lon);
    // The island outlines differ a little from the country's coast: name
    // the island from a point a few km inland when the coast misses it.
    if (land && !land.island) {
      const inland = at(highKm + Math.min(5, stepKm / 2));
      land.island = landAt(pack, inland.lat, inland.lon)?.island ?? null;
    }
    // Prefer Earth-relative horizontal ground speed from SGP4; fall back to
    // circular-orbit inertial scaling only when callers omit it.
    const groundMps =
      Number.isFinite(groundSpeedMps) && groundSpeedMps > 0
        ? groundSpeedMps
        : Number.isFinite(velocityMps) && velocityMps > 0
          ? velocityMps *
            (EARTH_RADIUS_M /
              (EARTH_RADIUS_M + (Number.isFinite(altitudeM) ? altitudeM : 0)))
          : null;
    return {
      ...land,
      distanceKm: highKm,
      etaS: groundMps ? (highKm * 1000) / groundMps : null,
      lat: coast.lat,
      lon: wrap(coast.lon),
    };
  }
  return null;
}

/**
 * A countdown as `T−M:SS`, or `T−H:MM:SS` from an hour.
 * @param {number} seconds
 */
export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return h ? `T−${h}:${pad(m)}:${pad(s)}` : `T−${m}:${pad(s)}`;
}

/** The land-ahead callout drawn at its coast, for `selectGeoLabels`. */
export function landfallLabel(landfall, name) {
  if (!landfall) return null;
  return labelAt(
    'landfall',
    name,
    { lon: landfall.lon, lat: landfall.lat },
    {},
  );
}
