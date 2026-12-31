import { t, tn } from '../i18n/index.js';

/**
 * Manual whiteboard drawing: the pure half.
 *
 * The voice whiteboard resolves NAMES to geometry. This module is for the other
 * way in: a person clicks the vertices themselves. It holds a draw session (the
 * shape being drawn and its vertices), decides when a shape is finishable, and
 * turns a finished session into the SAME annotation spec the engine already
 * accepts (`type: area | route | pin`, geometry supplied, `manual: true`), so a
 * hand-drawn mark renders, persists, de-dups and clears exactly like a spoken
 * one. Two shapes are areas drawn by dragging rather than by clicks: a
 * rectangle (its two opposite corners, edges along meridians and parallels)
 * and a freehand outline (the pointer's samples, thinned and smoothed into a
 * curve when it is finished).
 *
 * A vertex is a lon/lat and nothing more. The world renderer drapes every mark
 * onto the photoreal surface (`clampToGround` + `CESIUM_3D_TILE`), so there is
 * no such thing as a vertex at a height here: the height under the click is
 * used for the live preview and is deliberately dropped at finish.
 *
 * No Cesium, no DOM — importable under `node --test`. The Cesium/DOM half is
 * `drawTool.js`.
 */

import { greatCircleMeters } from '../geoDistance.js';
import { hypot2, wrapLongitude } from '../geo/vector.js';
import { uncrossedRing } from '../data/areaGeometry.js';
import { formatAreaText, formatDistanceText } from '../data/distanceFormat.js';

export const DRAW_SHAPES = Object.freeze([
  'area',
  'rect',
  'free',
  'line',
  'pin',
]);
export const MIN_VERTICES = Object.freeze({
  area: 3,
  rect: 2,
  free: 3,
  line: 2,
  pin: 1,
});
/** The shapes that finish as an area. */
export const AREA_SHAPES = new Set(['area', 'rect', 'free']);
/** Samples a freehand stroke keeps before it is thinned at finish. */
export const MAX_FREEHAND_SAMPLES = 4096;
/** Chaikin passes that round a freehand outline's corners. */
const FREEHAND_SMOOTHING = 2;
/**
 * Hard ceiling on vertices in one shape. Every vertex is a live preview entity
 * and a position in the finished geometry, so a stuck mouse button or a script
 * must not be able to grow one shape without limit.
 */
export const MAX_VERTICES = 512;
/** Two clicks closer than this are one vertex: a double-click to finish must not add a stray point. */
const MIN_VERTEX_SEPARATION_M = 0.5;
/** A line shorter than this, or an area thinner than this, is a mis-click rather than a shape. */
const MIN_PATH_LENGTH_M = 1;
const MIN_AREA_M2 = 1;

/** @param {string} shape @returns {'area'|'rect'|'free'|'line'|'pin'} */
export function normalizeShape(shape) {
  const s = String(shape || '').toLowerCase();
  if (s === 'line' || s === 'path' || s === 'route') return 'line';
  if (s === 'pin' || s === 'point' || s === 'marker') return 'pin';
  if (s === 'rect' || s === 'rectangle' || s === 'box') return 'rect';
  if (s === 'free' || s === 'freehand' || s === 'lasso') return 'free';
  return 'area';
}

/** Whether a shape is drawn by pressing and dragging rather than by clicks. */
export function isDragShape(shape) {
  return shape === 'rect' || shape === 'free';
}

/** @param {string} [shape] @returns {{shape: 'area'|'rect'|'free'|'line'|'pin', vertices: Array<{lon:number, lat:number, height?:number}>}} */
export function createDrawSession(shape = 'area') {
  return { shape: normalizeShape(shape), vertices: [] };
}

/** Great-circle distance in metres between two {lon, lat} points. */
function greatCircleM(a, b) {
  return greatCircleMeters(a, b);
}

/**
 * Add a vertex. A vertex that is not a finite lon/lat is refused; one within
 * MIN_VERTEX_SEPARATION_M of the previous vertex is treated as the same click
 * (the second half of a double-click) and refused as a duplicate. A pin holds
 * exactly one vertex: a later click moves it.
 * @returns {{added: boolean, reason?: 'invalid'|'duplicate'}}
 */
export function addVertex(
  session,
  vertex,
  { minSeparationM = MIN_VERTEX_SEPARATION_M } = {},
) {
  if (!session || !isFiniteCoordinate(vertex))
    return { added: false, reason: 'invalid' };
  const v = {
    lon: vertex.lon,
    lat: vertex.lat,
    height: Number.isFinite(vertex.height) ? vertex.height : 0,
  };
  if (session.shape === 'pin') {
    session.vertices = [v];
    return { added: true };
  }
  // A rectangle is its first corner and the one opposite, which moves.
  if (session.shape === 'rect' && session.vertices.length >= 2) {
    session.vertices = [session.vertices[0], v];
    return { added: true };
  }
  const cap = session.shape === 'free' ? MAX_FREEHAND_SAMPLES : MAX_VERTICES;
  if (session.vertices.length >= cap) return { added: false, reason: 'full' };
  const last = session.vertices[session.vertices.length - 1];
  if (last && greatCircleM(last, v) < minSeparationM)
    return { added: false, reason: 'duplicate' };
  session.vertices.push(v);
  return { added: true };
}

/** A usable click position: finite, and on the globe rather than past its edges. */
export function isFiniteCoordinate(vertex) {
  if (!vertex) return false;
  const { lon, lat } = vertex;
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    Math.abs(lon) <= 180 &&
    Math.abs(lat) <= 90
  );
}

/** Remove the last vertex. @returns {boolean} whether one was removed */
export function removeLastVertex(session) {
  if (!session?.vertices?.length) return false;
  session.vertices.pop();
  return true;
}

/**
 * Why a session can or cannot become an annotation.
 * - `too-few`: not enough vertices yet.
 * - `degenerate`: enough vertices, but they describe nothing — three collinear
 *   points enclose no area, and a line that doubles back on itself has no
 *   length. Drawing one of those and calling it a mark would put an invisible
 *   entity on the board that the person cannot see, select or explain.
 * @returns {'ok'|'too-few'|'degenerate'|'invalid'}
 */
export function finishReason(session) {
  if (!session || !Array.isArray(session.vertices)) return 'invalid';
  if (session.vertices.some((vertex) => !isFiniteCoordinate(vertex)))
    return 'invalid';
  if (session.vertices.length < (MIN_VERTICES[session.shape] || 1))
    return 'too-few';
  if (
    session.shape === 'line' &&
    pathLengthM(session.vertices) < MIN_PATH_LENGTH_M
  )
    return 'degenerate';
  if (
    AREA_SHAPES.has(session.shape) &&
    ringAreaM2(areaVertices(session)) < MIN_AREA_M2
  )
    return 'degenerate';
  return 'ok';
}

/**
 * The outline an area shape stands for: the clicked vertices, a rectangle's
 * four corners, or a freehand stroke thinned and smoothed.
 * @returns {Array<{lon:number, lat:number}>}
 */
export function areaVertices(session) {
  const vertices = session?.vertices ?? [];
  if (session?.shape === 'rect')
    return vertices.length >= 2
      ? rectangleRing(vertices[0], vertices[vertices.length - 1])
      : [];
  if (session?.shape === 'free') return freehandRing(vertices);
  return vertices;
}

/**
 * A rectangle's four corners from two opposite ones, edges along meridians
 * and parallels. The longitudes are the corners' own, so a rectangle across
 * the antimeridian spans it the short way, as its measure does.
 */
export function rectangleRing(a, b) {
  return [
    { lon: a.lon, lat: a.lat },
    { lon: b.lon, lat: a.lat },
    { lon: b.lon, lat: b.lat },
    { lon: a.lon, lat: b.lat },
  ];
}

/**
 * A freehand stroke as a closed outline: thinned to the points that shape it
 * (Douglas-Peucker, to half a percent of its size), then its corners rounded
 * (Chaikin), at most MAX_VERTICES points. A stroke that runs over its own start
 * loses the small loop it makes there: an outline that crosses itself is no area.
 * @param {Array<{lon:number, lat:number}>} samples
 */
export function freehandRing(samples) {
  const points = (samples ?? []).filter(isFiniteCoordinate);
  if (points.length < 3) return points.map(({ lon, lat }) => ({ lon, lat }));
  const ring = unwrapLongitudes(points);
  const lat0 = ring.reduce((sum, v) => sum + v.lat, 0) / ring.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 111320;
  let xy = ring.map((v) => [v.lon * kx, v.lat * ky]);
  const xs = xy.map(([x]) => x);
  const ys = xy.map(([, y]) => y);
  const size = hypot2(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
  xy = simplifyPath(xy, Math.max(1, size * 0.005));
  for (let pass = 0; pass < FREEHAND_SMOOTHING && xy.length >= 3; pass += 1)
    xy = chaikinClosed(xy);
  if (xy.length > MAX_VERTICES) {
    const step = xy.length / MAX_VERTICES;
    xy = Array.from(
      { length: MAX_VERTICES },
      (_, i) => xy[Math.floor(i * step)],
    );
  }
  const outline = closeRing(xy.map(([x, y]) => [x / kx, y / ky]));
  return uncrossedRing(outline)
    .slice(0, -1)
    .map(([lon, lat]) => ({
      lon: rewrapLongitude(lon),
      lat: Math.max(-90, Math.min(90, lat)),
    }));
}

/** Douglas-Peucker on an open path of [x, y] metres, keeping both ends. */
function simplifyPath(points, tolerance) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const [ax, ay] = points[from];
    const [bx, by] = points[to];
    const dx = bx - ax;
    const dy = by - ay;
    const length = hypot2(dx, dy);
    let worst = -1;
    let worstAt = -1;
    for (let i = from + 1; i < to; i += 1) {
      const [px, py] = points[i];
      const distance = length
        ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / length
        : hypot2(px - ax, py - ay);
      if (distance > worst) {
        worst = distance;
        worstAt = i;
      }
    }
    if (worst > tolerance) {
      keep[worstAt] = 1;
      stack.push([from, worstAt], [worstAt, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** One Chaikin pass over a closed ring: each corner cut at a quarter. */
function chaikinClosed(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    out.push(
      [0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by],
      [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by],
    );
  }
  return out;
}

/** @returns {boolean} whether the session can become an annotation right now */
export function canFinish(session) {
  return finishReason(session) === 'ok';
}

/** Length of an open path in metres. */
export function pathLengthM(vertices) {
  let m = 0;
  for (let i = 1; i < (vertices?.length || 0); i += 1)
    m += greatCircleM(vertices[i - 1], vertices[i]);
  return m;
}

/**
 * The same vertices with longitudes made CONTINUOUS relative to the first one,
 * so planar maths does not tear at the antimeridian. A small shape straddling
 * 180° has longitudes like [179.999, -179.999]; subtracting those raw gives
 * 359.998° of width instead of 0.002°, which is how a 25,000 m² rectangle
 * measured 4,461 km² and reported its centre on the Greenwich meridian.
 *
 * Values may leave the [-180, 180] range on purpose — that is what "continuous"
 * means. Re-wrap with `rewrapLongitude` before handing one back as a coordinate.
 * @param {Array<{lon:number, lat:number}>} vertices
 */
export function unwrapLongitudes(vertices) {
  if (!vertices?.length) return [];
  const reference = vertices[0].lon;
  return vertices.map((vertex) => {
    let lon = vertex.lon;
    while (lon - reference > 180) lon -= 360;
    while (lon - reference < -180) lon += 360;
    return { ...vertex, lon };
  });
}

/** A continuous longitude brought back into [-180, 180]. */
export function rewrapLongitude(lon) {
  if (!Number.isFinite(lon)) return lon;
  // A value already in range is returned UNCHANGED rather than pushed through
  // the modulo, which is only exact in binary for some inputs: 0.0005 came back
  // as 0.0004999999999881766. The seam is the only place the arithmetic is
  // needed, so it is the only place that pays for it.
  if (lon >= -180 && lon < 180) return lon;
  const value = wrapLongitude(lon);
  return Object.is(value, -0) ? 0 : value;
}

/** Planar shoelace area of a ring in square metres (local metre grid; fine at whiteboard scale). */
export function ringAreaM2(vertices) {
  if (!vertices || vertices.length < 3) return 0;
  const ring = unwrapLongitudes(vertices);
  const lat0 = ring.reduce((s, v) => s + v.lat, 0) / ring.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 111320;
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    twice += a.lon * kx * (b.lat * ky) - b.lon * kx * (a.lat * ky);
  }
  return Math.abs(twice) / 2;
}

/** Vertex-average centroid of a ring, {lon, lat}, safe across the antimeridian. */
export function ringCentroid(vertices) {
  if (!vertices?.length) return null;
  const ring = unwrapLongitudes(vertices);
  return {
    lon: rewrapLongitude(ring.reduce((s, v) => s + v.lon, 0) / ring.length),
    lat: ring.reduce((s, v) => s + v.lat, 0) / ring.length,
  };
}

/** Distance or area, formatted for a label suffix. */
export function formatMeasure(session) {
  if (!session) return '';
  if (session.shape === 'line') {
    return formatDistanceText(pathLengthM(session.vertices)) ?? '';
  }
  if (AREA_SHAPES.has(session.shape))
    return formatAreaText(ringAreaM2(areaVertices(session))) ?? '';
  return '';
}

/**
 * The annotation spec for a finished session, in the shape `annotationEngine.annotate()`
 * takes. Null when the session cannot finish. Geometry is supplied outright and
 * `manual: true` tells the engine to skip name resolution.
 *
 * The per-vertex height from the click is dropped here, deliberately and in one
 * place: the world renderer drapes areas and routes onto the photoreal surface,
 * so a height carried this far would be discarded further downstream instead,
 * silently. What the person gets is the outline they drew, lying on the
 * surface under it.
 * @param {object} session
 * @param {{label?: string, color?: string}} [opts]
 */
export function finishSpec(session, { label = '', color = 'primary' } = {}) {
  if (!canFinish(session)) return null;
  const text = String(label || '').trim();
  const pts = (
    AREA_SHAPES.has(session.shape) ? areaVertices(session) : session.vertices
  ).map((v) => [v.lon, v.lat]);
  if (AREA_SHAPES.has(session.shape)) {
    // CLOSED explicitly. A polygon fill closes itself, but the outline beside it
    // is a polyline, and an open ring draws every edge except the one back to
    // the first vertex — the shape reads as a shape with one side missing.
    return {
      type: 'area',
      manual: true,
      ring: closeRing(pts),
      label: text || null,
      color,
      // How it was drawn (area, rect, free), for the words that name it.
      drawnAs: session.shape,
    };
  }
  if (session.shape === 'line') {
    return {
      type: 'route',
      manual: true,
      path: pts,
      label: text || null,
      color,
    };
  }
  const [lon, lat] = pts[0];
  return {
    type: 'pin',
    manual: true,
    latitude: lat,
    longitude: lon,
    label: text || null,
    color,
  };
}

/** A ring whose last position repeats its first, so an outline has no gap. */
export function closeRing(pairs) {
  if (!Array.isArray(pairs) || pairs.length < 3) return pairs;
  const [firstLon, firstLat] = pairs[0];
  const [lastLon, lastLat] = pairs[pairs.length - 1];
  if (firstLon === lastLon && firstLat === lastLat) return pairs;
  return [...pairs, [firstLon, firstLat]];
}

/** One line of guidance for the person drawing, by state. */
export function drawHint(session) {
  if (!session) return t('Pick a shape, then click the map.');
  const n = session.vertices.length;
  if (session.shape === 'rect') {
    if (n === 0)
      return t('Drag a box, or click two opposite corners. Esc cancels.');
    if (n === 1) return t('Click the opposite corner. Esc cancels.');
  }
  if (session.shape === 'free') {
    if (n === 0)
      return t('Press and drag round the area; let go to finish. Esc cancels.');
    if (finishReason(session) !== 'ok')
      return t('Keep the button down and draw round the area.');
    return t('{measure} · let go to finish.', {
      measure: formatMeasure(session),
    });
  }
  if (session.shape === 'pin')
    return n
      ? t('Enter to place the point, Esc to cancel.')
      : t('Click where the point goes.');
  const need = MIN_VERTICES[session.shape] - n;
  if (need > 0)
    return tn(need, 'Click {count} more point.', 'Click {count} more points.');
  if (finishReason(session) === 'degenerate') {
    if (session.shape === 'rect')
      return t('That box has no area — drag further.');
    return session.shape === 'area'
      ? t('Those points are in a line — move one off it to enclose an area.')
      : t('That line has no length — click somewhere further away.');
  }
  const full =
    n >= MAX_VERTICES
      ? t(' · {max}-point limit reached', { max: MAX_VERTICES })
      : '';
  return t(
    '{measure} · double-click or Enter to finish, Backspace undoes, Esc cancels.{full}',
    { measure: formatMeasure(session), full },
  );
}
