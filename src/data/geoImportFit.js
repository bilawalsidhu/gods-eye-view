/**
 * Fitting a file over the import's limits: its first shapes that fit, or all
 * of its shapes with less detail. Simplifying is Douglas–Peucker on each line
 * and ring, measured in metres on the ground, with one detail step for the
 * whole file: the smallest that brings it under the point limit.
 */
import { MAX_IMPORT_ENTITIES } from './geoImportShared.js';

/** Metres per degree of latitude (and of longitude at the equator). */
const METRES_PER_DEGREE = 111_195;

/** Positions and map objects of one GeoJSON geometry, without checks. */
function geometrySize(geometry) {
  let positions = 0;
  let entities = 0;
  const stack = [geometry];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'GeometryCollection') {
      for (const part of node.geometries ?? []) stack.push(part);
      continue;
    }
    entities += node.type?.startsWith('Multi')
      ? (node.coordinates?.length ?? 0)
      : 1;
    const coords = [node.coordinates];
    while (coords.length) {
      const c = coords.pop();
      if (!Array.isArray(c)) continue;
      if (typeof c[0] === 'number') positions += 1;
      else for (let i = 0; i < c.length; i++) coords.push(c[i]);
    }
  }
  return { positions, entities };
}

/**
 * How many of a FeatureCollection's first features, taken whole and in
 * order, fit every limit, or 0 when those hold no point. Counts as
 * `countGeoJsonGeometry` does: a feature without geometry is one map object,
 * a multipart one a map object per part.
 * @param {object} geojson
 * @param {{maxPositions: number, maxEntities?: number, maxFeatures?: number}} limits
 * @returns {number}
 */
export function firstFittingFeatures(
  geojson,
  {
    maxPositions,
    maxEntities = MAX_IMPORT_ENTITIES,
    maxFeatures = MAX_IMPORT_ENTITIES,
  },
) {
  if (geojson?.type !== 'FeatureCollection') return 0;
  let positions = 0;
  let entities = 0;
  let count = 0;
  for (const feature of geojson.features) {
    if (count >= maxFeatures) break;
    const size = feature.geometry
      ? geometrySize(feature.geometry)
      : { positions: 0, entities: 1 };
    if (
      positions + size.positions > maxPositions ||
      entities + size.entities > maxEntities
    )
      break;
    positions += size.positions;
    entities += size.entities;
    count += 1;
  }
  // First shapes without a point between them would draw nothing.
  return positions ? count : 0;
}

/**
 * Call `visit(path, closed)` for every line and ring, and `point()` for every
 * lone position, in one fixed order: planning and simplifying must walk the
 * file the same way.
 */
function walkPaths(geojson, visit, point) {
  const stack = [geojson];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'FeatureCollection')
      for (let i = node.features.length - 1; i >= 0; i--)
        stack.push(node.features[i]);
    else if (node.type === 'Feature') stack.push(node.geometry);
    else if (node.type === 'GeometryCollection')
      for (let i = node.geometries.length - 1; i >= 0; i--)
        stack.push(node.geometries[i]);
    else if (node.type === 'Point') point(1);
    else if (node.type === 'MultiPoint') point(node.coordinates.length);
    else if (node.type === 'LineString') visit(node, null, false);
    else if (node.type === 'MultiLineString')
      for (let i = 0; i < node.coordinates.length; i++)
        visit(node.coordinates, i, false);
    else if (node.type === 'Polygon')
      for (let i = 0; i < node.coordinates.length; i++)
        visit(node.coordinates, i, true);
    else if (node.type === 'MultiPolygon')
      for (const rings of node.coordinates)
        for (let i = 0; i < rings.length; i++) visit(rings, i, true);
  }
}

/** The path `visit` names: the owner's coordinates, or one of its items. */
const pathOf = (owner, index) =>
  index === null ? owner.coordinates : owner[index];

/** Distance from (px, py) to the segment (ax, ay)–(bx, by). */
function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  let t = length ? ((px - ax) * dx + (py - ay) * dy) / length : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx - px;
  const y = ay + t * dy - py;
  return Math.sqrt(x * x + y * y);
}

let scratch = new Float64Array(0);

/**
 * Each point's Douglas–Peucker weight in metres, written into `weights`:
 * the point stays at a detail step below its weight. A point's weight is its
 * distance from its segment, capped by its parent's weight (a point is only
 * tried once its parent stays). Ends weigh Infinity, as do a ring's first,
 * farthest and next farthest points: a ring keeps four points (three
 * corners and its closing point), so it never collapses away.
 * @param {Array<number[]>} path
 * @param {boolean} closed A polygon ring.
 * @param {Float64Array} weights At least `path.length` long.
 */
function pathWeights(path, closed, weights) {
  const n = path.length;
  for (let i = 0; i < n; i++) weights[i] = 0;
  weights[0] = Infinity;
  weights[n - 1] = Infinity;
  if (n <= (closed ? 4 : 2)) {
    weights.fill(Infinity, 0, n);
    return;
  }
  if (scratch.length < n * 2) scratch = new Float64Array(n * 2);
  let latitude = 0;
  for (let i = 0; i < n; i++) latitude += path[i][1];
  const kx = Math.cos(((latitude / n) * Math.PI) / 180) * METRES_PER_DEGREE;
  for (let i = 0; i < n; i++) {
    scratch[i * 2] = path[i][0] * kx;
    scratch[i * 2 + 1] = path[i][1] * METRES_PER_DEGREE;
  }
  const farthest = (from, to) => {
    let best = -1;
    let at = -1;
    const ax = scratch[from * 2];
    const ay = scratch[from * 2 + 1];
    const bx = scratch[to * 2];
    const by = scratch[to * 2 + 1];
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(
        scratch[i * 2],
        scratch[i * 2 + 1],
        ax,
        ay,
        bx,
        by,
      );
      if (d > best) {
        best = d;
        at = i;
      }
    }
    return [at, best];
  };
  // Segments still to split, three numbers each: from, to, parent weight.
  const stack = [];
  if (closed) {
    // The point farthest from the first, then the farther of the two halves'
    // own farthest points: with the first and closing points, four corners.
    const [far] = farthest(0, n - 1);
    weights[far] = Infinity;
    const [left, leftD] = far > 1 ? farthest(0, far) : [-1, -1];
    const [right, rightD] = far < n - 2 ? farthest(far, n - 1) : [-1, -1];
    const forced = leftD >= rightD ? left : right;
    weights[forced] = Infinity;
    stack.push(0, far, Infinity, far, n - 1, Infinity);
  } else stack.push(0, n - 1, Infinity);
  while (stack.length) {
    const parent = stack.pop();
    const to = stack.pop();
    const from = stack.pop();
    if (to - from < 2) continue;
    const [at, d] = farthest(from, to);
    const weight = weights[at] === Infinity ? Infinity : Math.min(d, parent);
    weights[at] = weight;
    // Under a point of weight 0 every point weighs 0, as it already does: a
    // run standing still or lying on its chord is not split point by point.
    if (weight === 0) continue;
    stack.push(from, at, weight, at, to, weight);
  }
}

/**
 * The detail step that brings a file under `maxPositions`, or null when no
 * step can (its points and the four corners every ring keeps are already
 * more). Reads the file; changes nothing.
 * @param {object} geojson
 * @param {{maxPositions: number}} limits
 * @returns {{tolerance: number, positions: number}|null} `tolerance` in
 *   metres; `positions`, the points left after `simplifyGeoJson` with it.
 */
export function simplifyToFit(geojson, { maxPositions }) {
  let total = 0;
  walkPaths(
    geojson,
    (owner, index) => (total += pathOf(owner, index).length),
    (count) => (total += count),
  );
  const weights = new Float64Array(total);
  let finite = 0;
  let kept = 0;
  let longest = 0;
  walkPaths(
    geojson,
    (owner, index) =>
      (longest = Math.max(longest, pathOf(owner, index).length)),
    () => {},
  );
  const path = new Float64Array(longest);
  walkPaths(
    geojson,
    (owner, index, closed) => {
      const coords = pathOf(owner, index);
      pathWeights(coords, closed, path);
      for (let i = 0; i < coords.length; i++)
        if (path[i] === Infinity) kept += 1;
        else weights[finite++] = path[i];
    },
    (count) => (kept += count),
  );
  if (kept > maxPositions) return null;
  const room = maxPositions - kept;
  if (finite <= room) return { tolerance: 0, positions: kept + finite };
  const sorted = weights.subarray(0, finite).sort();
  // Points weighing more than the step stay: at most `room` of them.
  const tolerance = sorted[finite - 1 - room];
  let above = 0;
  for (let i = finite - room; i < finite; i++)
    if (sorted[i] > tolerance) above++;
  return { tolerance, positions: kept + above };
}

/**
 * Simplify every line and ring of a file in place: the points weighing more
 * than `tolerance` metres stay (see `pathWeights`). Points are left alone.
 * @param {object} geojson
 * @param {number} tolerance Metres.
 * @returns {number} The points left.
 */
export function simplifyGeoJson(geojson, tolerance) {
  let positions = 0;
  let weights = new Float64Array(0);
  walkPaths(
    geojson,
    (owner, index, closed) => {
      const coords = pathOf(owner, index);
      if (weights.length < coords.length)
        weights = new Float64Array(coords.length);
      pathWeights(coords, closed, weights);
      const kept = coords.filter((_, i) => weights[i] > tolerance);
      if (index === null) owner.coordinates = kept;
      else owner[index] = kept;
      positions += kept.length;
    },
    (count) => (positions += count),
  );
  return positions;
}

/**
 * A detail step as people read it: rounded up to two figures, in whole
 * metres (263 m reads 270 m).
 * @param {number} tolerance Metres.
 * @returns {number}
 */
export function roundedTolerance(tolerance) {
  if (!(tolerance > 0)) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(tolerance)) - 1);
  return Math.max(1, Math.ceil(tolerance / step - 1e-9) * step);
}
