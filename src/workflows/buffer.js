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
    inflatePathsD,
    simplifyPathsD,
    unionD,
  } = await clipper();
  const delta = km * 1000;
  const arcTolerance = Math.min(
    ARC_TOLERANCE_M,
    Math.abs(delta) * ARC_TOLERANCE_SHARE,
  );
  let grown;
  if (line) {
    grown = inflatePathsD(
      parts[0].map((path) => path.map(to)),
      delta,
      JoinType.Round,
      EndType.Round,
      2,
      PRECISION,
      arcTolerance,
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
    const solid = unionD(paths, FillRule.NonZero, PRECISION);
    grown = inflatePathsD(
      solid,
      delta,
      JoinType.Round,
      EndType.Polygon,
      2,
      PRECISION,
      arcTolerance,
    );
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
