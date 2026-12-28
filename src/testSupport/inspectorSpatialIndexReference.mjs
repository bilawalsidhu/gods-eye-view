// The inspector spatial index as it was before its columns: one position
// object per point in arrays held by Maps of cells. Kept only as the
// reference the columnar index is compared with, answer for answer.
import { EARTH_RADIUS_KM } from '../geoDistance.js';
import { unitVector } from '../geo/vector.js';
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  CONTEXT_STATIC,
} from '../data/contextGeometry.js';
import { preparedContextArea, recordPosition } from '../data/entityContext.js';

const longitude = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
const longitudeSpan = ({ west, east }) =>
  east >= west ? east - west : 360 + east - west;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const hasGeometry = (point) =>
  Boolean(
    point?.[CONTEXT_AREA] || point?.[CONTEXT_LINES] || point?.parts?.length,
  );

const FINE = 10;
const cellScale = (bounds) =>
  bounds.every(
    (rect) => longitudeSpan(rect) <= 5 && rect.north - rect.south <= 5,
  )
    ? FINE
    : 1;
const cellKey = (x, y) => y * 360 * FINE + x;
const cellIndex = (value, offset, scale, max) =>
  clamp(Math.floor((value + offset) * scale), 0, max * scale - 1);

function addToCell(cells, key, point) {
  const cell = cells.get(key);
  if (cell) cell.push(point);
  else cells.set(key, [point]);
}

function* cellsInBounds(cells, rect, scale) {
  const minY = cellIndex(rect.south, 90, scale, 180);
  const maxY = cellIndex(rect.north, 90, scale, 180);
  const west = cellIndex(rect.west, 180, scale, 360);
  const east = cellIndex(rect.east, 180, scale, 360);
  const maxX = 360 * scale - 1;
  const ranges =
    rect.west <= rect.east
      ? [[west, east]]
      : [
          [west, maxX],
          // Both edges of a nearly global viewport can fall in the same cell.
          [0, Math.min(east, west - 1)],
        ];
  for (let y = minY; y <= maxY; y++)
    for (const [start, end] of ranges)
      for (let x = start; x <= end; x++) {
        const cell = cells.get(cellKey(x, y));
        if (cell) yield cell;
      }
}

/** Bounds of records that say their geometry never changes (CONTEXT_STATIC). */
const staticBounds = new WeakMap();

function geometryBounds(point, anchor) {
  if (point?.[CONTEXT_STATIC] === true) {
    let box = staticBounds.get(point);
    if (!box) {
      box = measureGeometryBounds(point, anchor);
      staticBounds.set(point, box);
    }
    return box;
  }
  return measureGeometryBounds(point, anchor);
}

// Include every position the exact reader can use: the record anchor, isolated
// parts, drawn paths and polygon interiors. Wrapped paths have conservative bounds.
function measureGeometryBounds(point, anchor) {
  let west = Infinity,
    east = -Infinity,
    south = Infinity,
    north = -Infinity;
  function include(w, s, e, n) {
    if (!(w <= e && s <= n)) return;
    west = Math.min(west, w);
    east = Math.max(east, e);
    south = Math.min(south, s);
    north = Math.max(north, n);
  }
  if (anchor) include(anchor.lon, anchor.lat, anchor.lon, anchor.lat);
  for (const part of point.parts ?? []) {
    const at = recordPosition(part);
    if (at) include(at.lon, at.lat, at.lon, at.lat);
  }
  for (const path of point[CONTEXT_LINES] ?? []) {
    const b = path.bounds;
    include(b.west, b.south, b.east, b.north);
  }
  if (point[CONTEXT_AREA])
    for (const part of preparedContextArea(point[CONTEXT_AREA])?.parts ?? [])
      include(...part.bbox);
  if (west <= -180 || east >= 180) {
    west = -180;
    east = 180;
  }
  return { west, east, south, north };
}

function overlapsGeometry(box, rect) {
  return (
    box.south <= rect.north &&
    box.north >= rect.south &&
    (rect.west <= rect.east
      ? box.west <= rect.east && box.east >= rect.west
      : box.east >= rect.west || box.west <= rect.east)
  );
}

/** Built from a layer snapshot. Geometry is retained for the existing intersection reader. */
export function createReferenceInspectorSpatialIndex() {
  const coarse = new Map();
  const fine = new Map();
  const geometry = [];
  // Use larger cells for wide features so one long path cannot fill the fine grid.
  const geometryGrids = new Map();
  const positions = new WeakMap();
  const boxes = new WeakMap();
  let count = 0;
  function* positionCells(bounds) {
    const scale = cellScale(bounds);
    const cells = scale === FINE ? fine : coarse;
    const seen = bounds.length > 1 ? new Set() : null;
    for (const rect of bounds)
      for (const cell of cellsInBounds(cells, rect, scale)) {
        if (seen?.has(cell)) continue;
        seen?.add(cell);
        yield cell;
      }
  }

  return {
    positionOf(point) {
      return positions.get(point);
    },
    /** The bounds a record with geometry was indexed under, or undefined. */
    boxOf(point) {
      return boxes.get(point);
    },
    get pointOnly() {
      return geometry.length === 0;
    },
    get count() {
      return count;
    },
    add(point) {
      const at = recordPosition(point);
      // A static record with known bounds has geometry: not read again.
      if (
        (point?.[CONTEXT_STATIC] === true && staticBounds.has(point)) ||
        hasGeometry(point)
      ) {
        const box = geometryBounds(point, at);
        boxes.set(point, box);
        const entry = { point, box, order: geometry.length };
        geometry.push(entry);
        if (box.west <= box.east && box.south <= box.north) {
          const span = Math.max(box.east - box.west, box.north - box.south);
          const scale = span <= 1 ? 1 : span <= 10 ? 0.1 : 1 / 90;
          if (!geometryGrids.has(scale)) geometryGrids.set(scale, new Map());
          const grid = geometryGrids.get(scale);
          for (
            let y = cellIndex(box.south, 90, scale, 180);
            y <= cellIndex(box.north, 90, scale, 180);
            y++
          )
            for (
              let x = cellIndex(box.west, 180, scale, 360);
              x <= cellIndex(box.east, 180, scale, 360);
              x++
            )
              addToCell(grid, cellKey(x, y), entry);
        }
        count++;
        return;
      }
      if (!at) return;
      unitVector(at.lat, at.lon, at);
      at.point = point;
      positions.set(point, at);
      const lon = at.lon === 180 ? at.lon : longitude(at.lon);
      const x = cellIndex(lon, 180, FINE, 360);
      const y = cellIndex(at.lat, 90, FINE, 180);
      addToCell(fine, cellKey(x, y), at);
      addToCell(
        coarse,
        cellKey(Math.floor(x / FINE), Math.floor(y / FINE)),
        at,
      );
      count++;
    },
    positionCells,
    /** The equatorial diagonal bounds the distance between any two points in a cell. */
    *cellsByDistance(bounds, distance) {
      const cellKm =
        (Math.SQRT2 * Math.PI * EARTH_RADIUS_KM) / (180 * cellScale(bounds)) +
        0.01;
      const ordered = Array.from(positionCells(bounds), (cell) => ({
        cell,
        minKm: Math.max(0, distance(cell[0]) - cellKm),
      }));
      ordered.sort((a, b) => a.minKm - b.minKm);
      yield* ordered;
    },
    *points(bounds) {
      for (const cell of positionCells(bounds))
        for (const at of cell) yield at.point;
      if (!geometry.length) return;
      if (
        bounds.some(
          (r) =>
            r.west === -180 &&
            r.east === 180 &&
            r.south === -90 &&
            r.north === 90,
        )
      ) {
        for (const entry of geometry) yield entry.point;
        return;
      }
      const matches = new Set();
      for (const rect of bounds)
        for (const [scale, grid] of geometryGrids)
          for (const cell of cellsInBounds(grid, rect, scale))
            for (const entry of cell)
              if (overlapsGeometry(entry.box, rect)) matches.add(entry);
      // Preserve source order, including ties and features present in multiple cells.
      for (const entry of [...matches].sort((a, b) => a.order - b.order))
        yield entry.point;
    },
  };
}
