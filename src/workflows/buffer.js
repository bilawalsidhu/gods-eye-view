/**
 * A workflow run's buffer: its area's outline grown (or shrunk) by some
 * kilometres, so a lake's run covers its shore too.
 *
 * The outline is projected to a plane in metres about its own centre
 * (azimuthal equidistant, true to distance from that centre), offset there
 * with round corners, and projected back. Over an area up to 1,000 km across
 * the projection is off by under a percent. The geometry library loads only
 * when a buffer is asked for.
 */

import { BUFFER_LIMITS } from './bufferRules.js';

export { BUFFER_LIMITS };

const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;
/**
 * How far a rounded corner may stray from a true arc, in metres: a share of
 * the distance, so a small disc is still round, up to 50 m.
 */
const ARC_TOLERANCE_M = 50;
const ARC_TOLERANCE_SHARE = 0.002;
/** The most vertices a buffered outline keeps. */
const MAX_VERTICES = 4000;
/**
 * Points an outline is worked out from. One over `THIN_ABOVE` is thinned
 * first: by the corner tolerance, then twice that and so on, up to
 * `THIN_MAX_SHARE` of the distance. One still over `MAX_POINTS` is refused;
 * each separate ring, line or point counts as `PART_POINTS` more, for the
 * round shape it grows into.
 */
const THIN_ABOVE = 5000;
const THIN_MAX_SHARE = 0.02;
const MAX_POINTS = 60_000;
const PART_POINTS = 2;
/** The most work (`joinWork`) an area's parts may be to join. */
const MAX_JOIN_WORK = 5e7;
/** Edges grown as one piece, and pieces joined at a time (`bandOf`). */
const PIECE_EDGES = 64;
const JOIN_AT_ONCE = 8;
/** Clipper keeps two decimals: centimetres. */
const PRECISION = 2;

let library = null;
const clipper = () => (library ??= import('clipper2-ts'));

const finitePair = (p) =>
  Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * `outline`'s points as [lon, lat] pairs, per polygon and ring; `line` when
 * they are open paths (a line's pieces, or one-point paths for points),
 * which grow into corridors and discs.
 */
function partsOf(outline) {
  const { type, coordinates } = outline ?? {};
  if (type === 'Point') return { line: true, parts: [[[coordinates]]] };
  if (type === 'MultiPoint')
    return { line: true, parts: [coordinates.map((point) => [point])] };
  if (type === 'LineString') return { line: true, parts: [[coordinates]] };
  if (type === 'MultiLineString') return { line: true, parts: [coordinates] };
  if (type === 'Polygon') return { line: false, parts: [coordinates] };
  if (type === 'MultiPolygon') return { line: false, parts: coordinates };
  throw new TypeError(`Cannot buffer a ${type ?? 'missing'} outline`);
}

/**
 * The plane about the outline's centre: `to` maps [lon, lat] to {x, y} in
 * metres, `from` maps back. Longitudes are first unwrapped about the first
 * point, so a shape across ±180° stays one piece.
 */
function planeFor(parts) {
  const first = parts[0]?.[0]?.[0];
  if (!finitePair(first)) throw new TypeError('The outline has no points');
  const anchor = first[0];
  const unwrap = (lon) => lon + 360 * Math.round((anchor - lon) / 360);
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const rings of parts)
    for (const ring of rings)
      for (const point of ring) {
        if (!finitePair(point))
          throw new TypeError('The outline has a point that is not a number');
        const lon = unwrap(point[0]);
        west = Math.min(west, lon);
        east = Math.max(east, lon);
        south = Math.min(south, point[1]);
        north = Math.max(north, point[1]);
      }
  const lon0 = ((west + east) / 2) * RAD;
  const lat0 = ((south + north) / 2) * RAD;
  const sin0 = Math.sin(lat0);
  const cos0 = Math.cos(lat0);
  const to = ([lonDeg, latDeg]) => {
    const lat = latDeg * RAD;
    const dLon = unwrap(lonDeg) * RAD - lon0;
    const cosC = sin0 * Math.sin(lat) + cos0 * Math.cos(lat) * Math.cos(dLon);
    const c = Math.acos(Math.max(-1, Math.min(1, cosC)));
    const k = c === 0 ? 1 : c / Math.sin(c);
    return {
      x: EARTH_RADIUS_M * k * Math.cos(lat) * Math.sin(dLon),
      y:
        EARTH_RADIUS_M *
        k *
        (cos0 * Math.sin(lat) - sin0 * Math.cos(lat) * Math.cos(dLon)),
    };
  };
  const from = ({ x, y }) => {
    const rho = Math.hypot(x, y);
    if (rho === 0) return [wrap(lon0 / RAD), lat0 / RAD];
    const c = rho / EARTH_RADIUS_M;
    const sinC = Math.sin(c);
    const cosC = Math.cos(c);
    const lat = Math.asin(cosC * sin0 + (y * sinC * cos0) / rho);
    const lon =
      lon0 + Math.atan2(x * sinC, rho * cos0 * cosC - y * sin0 * sinC);
    return [wrap(lon / RAD), lat / RAD];
  };
  return { to, from };
}

const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Drop a ring's closing point: Clipper's paths are implicitly closed. */
const open = (ring) => {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return ring.length > 1 && a[0] === b[0] && a[1] === b[1]
    ? ring.slice(0, -1)
    : ring;
};

/** An outline with more points than a buffer can be worked out for. */
export class TooManyPointsError extends Error {
  constructor() {
    super('The outline has too many points for this buffer');
    this.name = 'TooManyPointsError';
  }
}

/**
 * `path` without the points a straight line passes within `tolerance` metres
 * of; its first and last stay. One pass, whatever the shape: from the last
 * point kept, a wedge of the directions that pass every point since narrows
 * until the next point is outside it, or turns back.
 */
function thinned(path, tolerance) {
  if (path.length < 3) return path;
  const kept = [path[0]];
  let from;
  let axis;
  let low;
  let high;
  let reach;
  const restart = (point) => {
    from = point;
    axis = null;
    low = -Math.PI;
    high = Math.PI;
    reach = 0;
  };
  /** Narrow the wedge to `point`; false when it is outside it. */
  const passes = (point) => {
    const dx = point.x - from.x;
    const dy = point.y - from.y;
    const far = Math.hypot(dx, dy);
    // This close to the point kept, any direction passes it.
    if (far <= tolerance && reach <= tolerance) return true;
    const angle = Math.atan2(dy, dx);
    axis ??= angle;
    const turn = Math.atan2(Math.sin(angle - axis), Math.cos(angle - axis));
    if (turn < low || turn > high || far < reach - tolerance) return false;
    const half = Math.asin(Math.min(1, tolerance / far));
    low = Math.max(low, turn - half);
    high = Math.min(high, turn + half);
    reach = Math.max(reach, far);
    return true;
  };
  restart(path[0]);
  for (let i = 1; i < path.length; i += 1) {
    if (passes(path[i])) continue;
    kept.push(path[i - 1]);
    restart(path[i - 1]);
    passes(path[i]);
  }
  kept.push(path[path.length - 1]);
  return kept;
}

/**
 * How much work joining `rings` is: over every point's height, the edges
 * that cross it. A coast of 250,000 points has a few million; one of 20,000
 * teeth, each as tall as the shape, has 200 million and takes seconds.
 */
function joinWork(rings) {
  const heights = Float64Array.from(
    rings.flatMap((ring) => ring.map(({ y }) => y)),
  ).sort();
  const rankOf = (y) => {
    let low = 0;
    let high = heights.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (heights[middle] < y) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  let work = 0;
  for (const ring of rings) {
    let last = rankOf(ring[ring.length - 1].y);
    for (const { y } of ring) {
      const rank = rankOf(y);
      work += Math.abs(rank - last);
      last = rank;
    }
  }
  return work;
}

/** `paths` thinned until they are few enough to grow by `delta` metres. */
function fewEnough(paths, delta, tolerance) {
  const total = (list) => list.reduce((n, path) => n + path.length, 0);
  let few = paths;
  for (
    let by = tolerance;
    total(few) > THIN_ABOVE && by <= Math.abs(delta) * THIN_MAX_SHARE;
    by *= 2
  )
    few = paths.map((path) => {
      const thin = thinned(path, by);
      // A ring needs three points; a smaller one stays as it is.
      return thin.length < 3 ? path : thin;
    });
  if (total(few) + few.length * PART_POINTS > MAX_POINTS)
    throw new TooManyPointsError();
  return few;
}

/**
 * Everything within `d` metres of the lines `paths`, as areas that may still
 * overlap: the caller's own step joins them. They are grown a few
 * edges at a time and neighbours joined first: grown whole, an outline whose
 * parts all come to overlap (2,000 islets by 50 km) takes minutes.
 */
function bandOf(paths, d, { grow, join }) {
  const pieces = [];
  for (const path of paths)
    for (let i = 0; i === 0 || i < path.length - 1; i += PIECE_EDGES)
      pieces.push(path.slice(i, i + PIECE_EDGES + 1));
  const cell = (value) => Math.floor(value / (4 * d));
  pieces.sort(
    ([a], [b]) => cell(a.x) - cell(b.x) || cell(a.y) - cell(b.y) || a.x - b.x,
  );
  let areas = pieces.map((piece) => grow([piece]));
  while (areas.length > JOIN_AT_ONCE) {
    const joined = [];
    for (let i = 0; i < areas.length; i += JOIN_AT_ONCE)
      joined.push(join(areas.slice(i, i + JOIN_AT_ONCE).flat()));
    areas = joined;
  }
  return areas.flat();
}

/** Points as GeoJSON will hold them: each ring repeats its first at the end. */
const countOf = (paths) => paths.reduce((n, path) => n + path.length + 1, 0);

/**
 * `outline` grown by `km` (shrunk when negative).
 * @param {{type: 'Polygon'|'MultiPolygon'|'LineString'|'MultiLineString'|'Point'|'MultiPoint', coordinates: Array}} outline
 *   GeoJSON in [lon, lat]; a point grows into a disc, each piece of a line
 *   into a corridor.
 * @param {number} km Not 0; a line or a point takes only a positive buffer.
 * @returns {Promise<{type: 'Polygon'|'MultiPolygon', coordinates: Array} | null>}
 *   Null when the shrink leaves nothing.
 */
export async function bufferOutline(outline, km) {
  if (!Number.isFinite(km) || km === 0)
    throw new TypeError(`A buffer needs a distance, not ${km}`);
  const { line, parts } = partsOf(outline);
  if (line && km < 0) throw new TypeError(`A ${outline.type} cannot be shrunk`);
  const { to, from } = planeFor(parts);
  const {
    ClipType,
    EndType,
    FillRule,
    JoinType,
    PolyTreeD,
    areaD,
    booleanOpDWithPolyTree,
    differenceD,
    inflatePathsD,
    simplifyPathsD,
    unionD,
  } = await clipper();
  const delta = km * 1000;
  const arcTolerance = Math.min(
    ARC_TOLERANCE_M,
    Math.abs(delta) * ARC_TOLERANCE_SHARE,
  );
  const band = (paths) =>
    bandOf(paths, Math.abs(delta), {
      grow: (piece) =>
        inflatePathsD(
          piece,
          Math.abs(delta),
          JoinType.Round,
          EndType.Round,
          2,
          PRECISION,
          arcTolerance,
        ),
      join: (areas) => unionD(areas, FillRule.NonZero, PRECISION),
    });
  let grown;
  if (line) {
    grown = band(
      fewEnough(
        parts[0].map((path) => path.map(to)),
        delta,
        arcTolerance,
      ),
    );
  } else {
    // Each polygon's outer ring counter-clockwise and its holes clockwise,
    // so the parts add up under the non-zero rule whatever order they came in.
    const paths = [];
    for (const rings of parts)
      rings.forEach((ring, i) => {
        const path = open(ring).map(to);
        if (path.length < 3) return;
        const outer = i === 0;
        if (areaD(path) > 0 !== outer) path.reverse();
        paths.push(path);
      });
    if (!paths.length) return null;
    if (joinWork(paths) > MAX_JOIN_WORK) throw new TooManyPointsError();
    // Joined before thinning: parts that share a border, each thinned its own
    // way, would come apart along it, and a shrink would eat into the gap.
    const joined = unionD(paths, FillRule.NonZero, PRECISION);
    const few = fewEnough(joined, delta, arcTolerance);
    // Thinned rings may cross by the tolerance; joined again when they were.
    const solid =
      few === joined ? joined : unionD(few, FillRule.Positive, PRECISION);
    if (!solid.length) return null;
    // Grown, the area and what is near its edge; shrunk, the area without it.
    const edge = band(solid.map((ring) => [...ring, ring[0]]));
    grown =
      delta > 0
        ? unionD([...solid, ...edge], FillRule.NonZero, PRECISION)
        : differenceD(solid, edge, FillRule.NonZero, PRECISION);
  }
  // Fewer vertices when there are too many: drop those closer than
  // `epsilon` to the line through their neighbours, doubling it until it fits.
  for (
    let epsilon = 10;
    countOf(grown) > MAX_VERTICES && epsilon < 1e6;
    epsilon *= 2
  )
    grown = simplifyPathsD(grown, epsilon, true);
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(
    ClipType.Union,
    grown,
    null,
    tree,
    FillRule.NonZero,
    PRECISION,
  );
  const ringOf = (path) => {
    const ring = path.map(from);
    ring.push(ring[0]);
    return ring;
  };
  const polygons = [];
  // An outer ring's children are its holes; a hole's children are islands,
  // each a polygon of its own.
  const collect = (node) => {
    for (let i = 0; i < node.count; i += 1) {
      const outer = node.child(i);
      const rings = [ringOf(outer.poly)];
      for (let j = 0; j < outer.count; j += 1) {
        const hole = outer.child(j);
        rings.push(ringOf(hole.poly));
        collect(hole);
      }
      polygons.push(rings);
    }
  };
  collect(tree);
  if (!polygons.length) return null;
  return polygons.length === 1
    ? { type: 'Polygon', coordinates: polygons[0] }
    : { type: 'MultiPolygon', coordinates: polygons };
}

/** The outline types each kind of run area may carry. */
const OUTLINE_TYPES = {
  point: ['Point', 'MultiPoint'],
  line: ['LineString', 'MultiLineString'],
  polygon: ['Polygon', 'MultiPolygon'],
};

/** A run scope's outline: its own, or one drawn through its positions. */
function scopeOutline(scope) {
  if (OUTLINE_TYPES[scope.geometry]?.includes(scope.outline?.type))
    return scope.outline;
  const ring = scope.positions.map(({ lat, lon }) => [lon, lat]);
  if (scope.geometry === 'point')
    return { type: 'Point', coordinates: ring[0] };
  return scope.geometry === 'line'
    ? { type: 'LineString', coordinates: ring }
    : { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
}

/**
 * A run's area grown (or shrunk) by `km`: a copy of `scope` whose `outline`
 * is the buffered shape and whose `positions` run round its outer rings, as
 * a drawn area's do (src/app/workflows.js drawnScopeOf). `buffer` keeps the
 * distance and the outline it grew from.
 * @param {{kind: 'aoi', geometry: string, positions: Array<{lat: number, lon: number}>, outline?: object}} scope
 * @param {number} km
 * @returns {Promise<object | null>} Null when the shrink leaves nothing.
 */
export async function bufferedScope(scope, km) {
  const original = scopeOutline(scope);
  const outline = await bufferOutline(original, km);
  if (!outline) return null;
  const outers =
    outline.type === 'Polygon'
      ? [outline.coordinates[0]]
      : outline.coordinates.map((polygon) => polygon[0]);
  return {
    ...scope,
    geometry: 'polygon',
    outline,
    positions: outers.flatMap((ring) =>
      ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    ),
    buffer: { km, original },
  };
}
