import { EARTH_RADIUS_KM, greatCircleKm } from '../geoDistance.js';
import { hypot2, unitVector } from '../geo/vector.js';
import { isViewFrame, seenHeightM } from '../geo/viewFrame.js';
import {
  CONTEXT_AREA,
  CONTEXT_FEATURE,
  CONTEXT_LINES,
  CONTEXT_STATIC,
  footprintGroundDistance,
} from '../data/contextGeometry.js';
import { preparedContextArea, recordPosition } from '../data/entityContext.js';
import { formatNumber, t } from '../i18n/index.js';
import { nextBand } from '../data/viewBands.js';

const RAD = Math.PI / 180;

const longitude = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
const longitudeSpan = ({ west, east }) =>
  east >= west ? east - west : 360 + east - west;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function inspectorScopeLabel(scope, radius, item) {
  if (item && scope === 'none') return t('None nearby');
  if (item && scope === 'closest') return t('Closest to {item}', { item });
  if (item && scope === 'nearby')
    return t('Within {n} km of {item}', { n: formatNumber(radius), item });
  if (scope === 'total') return t('Total', { context: 'Inspector scope' });
  if (scope === 'loaded') return t('Loaded', { context: 'Inspector scope' });
  if (scope === 'closest') return t('Closest to view');
  if (scope === 'none') return t('None in view');
  if (scope === 'nearest') return t('In view · nearest first');
  if (scope === 'overhead')
    return t('Overhead within {n} km', { n: formatNumber(radius) });
  if (scope === 'nearby')
    return t('Within {n} km', { n: formatNumber(radius) });
  return scope === 'view' ? t('In view', { context: 'Inspector scope' }) : '';
}

/** At a tilt, ground distance influences scale without turning a low view into a high one. */
export function inspectorViewScale(view) {
  const height = Math.max(0, (view.heightM || 0) / 1000);
  const ground = view.eye ? greatCircleKm(view.eye, view.center) : 0;
  return Math.sqrt(height * hypot2(height, ground));
}

/**
 * The view's tier on the shared zoom ladder (data/viewBands.js), with the
 * shared hysteresis: `globe` is the Globe band, `city` City and District,
 * the bands the HUD and Smart Layers name.
 * @param {{heightM?: number}} view
 * @param {{band?: number}|null} [previous]
 * @returns {{band: number, globe: boolean, city: boolean}}
 */
export function inspectorViewTier(view, previous) {
  const band = nextBand(previous?.band ?? null, view.heightM || 0) ?? 0;
  return { band, globe: band === 0, city: band >= 5 };
}

export function inspectorFootprintSpan(rect) {
  if (!rect) return 0;
  const midLat = (rect.north + rect.south) / 2;
  return (
    RAD *
    EARTH_RADIUS_KM *
    Math.max(
      rect.north - rect.south,
      longitudeSpan(rect) * Math.cos(midLat * RAD),
    )
  );
}

/** Conservative geographic bounds for points within a spherical distance of a rectangle. */
export function expandInspectorBounds(rect, km) {
  const phi = km / EARTH_RADIUS_KM / RAD;
  const south = clamp(rect.south - phi, -90, 90);
  const north = clamp(rect.north + phi, -90, 90);
  const poleward = Math.max(Math.abs(south), Math.abs(north));
  const ratio = Math.sin(phi * RAD) / Math.cos(poleward * RAD);
  const delta = poleward >= 90 || ratio >= 1 ? 180 : Math.asin(ratio) / RAD;
  if (longitudeSpan(rect) + delta * 2 >= 360)
    return { west: -180, east: 180, south, north };
  return {
    west: longitude(rect.west - delta),
    east: longitude(rect.east + delta),
    south,
    north,
  };
}

export function inspectorPointBounds(at, km) {
  return expandInspectorBounds(
    { west: at.lon, east: at.lon, south: at.lat, north: at.lat },
    km,
  );
}

/** Shortest spherical distance to the footprint, including its wrapped meridians. */
export function distanceToInspectorBounds({ lat, lon }, rect) {
  const insideLon =
    (longitude(lon - rect.west) + 360) % 360 <= longitudeSpan(rect);
  if (insideLon)
    return greatCircleKm(
      { lat, lon },
      { lat: clamp(lat, rect.south, rect.north), lon },
    );

  const edge = (meridian) => {
    const delta = longitude(lon - meridian) * RAD;
    const nearest =
      Math.atan2(Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(delta)) /
      RAD;
    // Past 90° of longitude the stationary point is the farthest: an end can be nearer.
    return Math.min(
      ...[clamp(nearest, rect.south, rect.north), rect.south, rect.north].map(
        (edgeLat) =>
          greatCircleKm({ lat, lon }, { lat: edgeLat, lon: meridian }),
      ),
    );
  };
  return Math.min(edge(rect.west), edge(rect.east));
}

/** Choose the actual visible ground edge when the renderer supplies it. */
export function inspectorGroundDistance(view, rect, hemisphere) {
  const eye =
    Number.isFinite(view.eye?.lat) && Number.isFinite(view.eye?.lon)
      ? view.eye
      : view.center;
  if (hemisphere) {
    const horizon =
      Number.isFinite(view.heightM) && view.heightM > 0
        ? EARTH_RADIUS_KM / (EARTH_RADIUS_KM + view.heightM / 1000)
        : 0;
    const limbKm = EARTH_RADIUS_KM * Math.acos(horizon);
    return (at) => Math.max(0, greatCircleKm(eye, at) - limbKm);
  }
  return (
    footprintGroundDistance(view.corners, eye, view.heightM) ??
    ((at) => distanceToInspectorBounds(at, rect))
  );
}

/**
 * How far a record outside the view is, km. The bounds and the horizon also
 * hold ground that the camera's frame leaves out, so with a frame only the
 * view's four ground corners give an edge to measure from. Without that edge
 * the distance starts at the view's centre. `edgeKm` can bound a whole cell
 * or line; `rowKm` is what a row shows: over the ground in view but off
 * screen (an aircraft above the frame) it starts at the centre too, never 0.
 */
export function inspectorOutsideDistance(view, hemisphere) {
  const centreKm = (at) => greatCircleKm(view.center, at);
  let edgeKm = null;
  if (isViewFrame(view.frustum))
    edgeKm = footprintGroundDistance(
      view.corners,
      view.eye ?? view.center,
      view.heightM,
    );
  else if (view.rect && view.groundFootprint !== false)
    edgeKm = inspectorGroundDistance(view, view.rect, hemisphere);
  return edgeKm
    ? { edgeKm, rowKm: (at) => edgeKm(at) || centreKm(at) }
    : { edgeKm: centreKm, rowKm: centreKm };
}

const hasGeometry = (point) =>
  Boolean(
    point?.[CONTEXT_AREA] || point?.[CONTEXT_LINES] || point?.parts?.length,
  );

export function inspectorPointRecord(point) {
  const feature = point?.[CONTEXT_FEATURE];
  return !hasGeometry(point) && (!feature || feature.geometryType === 'Point');
}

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

function addToCell(cells, key, value) {
  const cell = cells.get(key);
  if (cell) cell.push(value);
  else cells.set(key, [value]);
}

/** The cells of a rectangle, row by row and west to east, wrapped at the antimeridian. */
function* cellRanges(rect, scale) {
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
    for (const [start, end] of ranges) yield [y, start, end];
}

function* cellsInBounds(cells, rect, scale) {
  for (const [y, start, end] of cellRanges(rect, scale))
    for (let x = start; x <= end; x++) {
      const cell = cells.get(cellKey(x, y));
      if (cell) yield cell;
    }
}

/** First of `count` ascending keys at or past `key`. */
function lowerBound(keys, count, key) {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (keys[mid] < key) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** A growing list of cell numbers. */
class CellList {
  constructor() {
    this.cells = new Int32Array(64);
    this.count = 0;
  }

  push(cell) {
    if (this.count === this.cells.length) {
      const grown = new Int32Array(this.count * 2);
      grown.set(this.cells);
      this.cells = grown;
    }
    this.cells[this.count++] = cell;
  }
}

/**
 * Lists the packed cells in `bounds`, each once, in the order the grid of
 * cell arrays visited them: by rectangle, row by row, west to east, wrapped
 * at the antimeridian.
 */
function listPackedCells(cells, bounds, scale, list) {
  list.count = 0;
  const seen = bounds.length > 1 ? new Set() : null;
  const { keys, count } = cells;
  for (let r = 0; r < bounds.length; r++) {
    const rect = bounds[r];
    const minY = cellIndex(rect.south, 90, scale, 180);
    const maxY = cellIndex(rect.north, 90, scale, 180);
    const west = cellIndex(rect.west, 180, scale, 360);
    const east = cellIndex(rect.east, 180, scale, 360);
    const wrapped = !(rect.west <= rect.east);
    for (let y = minY; y <= maxY; y++)
      for (let range = 0; range < (wrapped ? 2 : 1); range++) {
        const start = range === 0 ? west : 0;
        // Both edges of a nearly global viewport can fall in the same cell.
        const end = !wrapped
          ? east
          : range === 0
            ? 360 * scale - 1
            : Math.min(east, west - 1);
        const from = cellKey(start, y);
        const to = cellKey(end, y);
        if (!(from <= to)) continue;
        for (
          let cell = lowerBound(keys, count, from);
          cell < count && keys[cell] <= to;
          cell++
        ) {
          if (seen) {
            if (seen.has(cell)) continue;
            seen.add(cell);
          }
          list.push(cell);
        }
      }
  }
  return list;
}

const NO_CELLS = {
  keys: new Int32Array(0),
  starts: new Int32Array(1),
  members: new Int32Array(0),
  count: 0,
};
const RADIX = 12;
const DIGIT = (1 << RADIX) - 1;

/**
 * Point ids grouped by cell key: cells in ascending key order, each a run of
 * `members` from `starts[cell]` to `starts[cell + 1]` with ids in the order
 * they were added. Keys are below 2^24: a stable two-pass radix sort.
 */
function packCells(keys, n) {
  let order = new Int32Array(n);
  let spare = new Int32Array(n);
  const counts = new Int32Array(DIGIT + 2);
  for (let id = 0; id < n; id++) order[id] = id;
  for (let shift = 0; shift < 2 * RADIX; shift += RADIX) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[((keys[i] >> shift) & DIGIT) + 1]++;
    for (let digit = 1; digit <= DIGIT + 1; digit++)
      counts[digit] += counts[digit - 1];
    for (let i = 0; i < n; i++) {
      const id = order[i];
      spare[counts[(keys[id] >> shift) & DIGIT]++] = id;
    }
    [order, spare] = [spare, order];
  }
  let count = 0;
  for (let i = 0; i < n; i++)
    if (i === 0 || keys[order[i]] !== keys[order[i - 1]]) count++;
  const cellKeys = new Int32Array(count);
  const starts = new Int32Array(count + 1);
  for (let i = 0, cell = -1; i < n; i++) {
    const key = keys[order[i]];
    if (cell < 0 || key !== cellKeys[cell]) {
      cellKeys[++cell] = key;
      starts[cell] = i;
    }
  }
  starts[count] = n;
  return { keys: cellKeys, starts, members: order, count };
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

/** Columns per position: latitude, longitude and the unit vector's x, y, z. */
const STRIDE = 5;

/**
 * One cell's points: the ids `ids[start]` to `ids[end - 1]` of `index`, in
 * the order they were added. Iterating it gives each point's position. From
 * `cellsByDistance` it is also its own entry: `{cell, minKm}`.
 */
class InspectorCell {
  constructor(index, ids, start, end, minKm = 0) {
    this.index = index;
    this.ids = ids;
    this.start = start;
    this.end = end;
    this.minKm = minKm;
  }

  get cell() {
    return this;
  }

  get length() {
    return this.end - this.start;
  }

  *[Symbol.iterator]() {
    for (let i = this.start; i < this.end; i++)
      yield this.index.positionAt(this.ids[i]);
  }
}

/**
 * Built from a layer snapshot. Geometry is retained for the existing
 * intersection reader. A point's position lives in typed columns and its
 * cells list ids: the index makes no object per point.
 */
export function createInspectorSpatialIndex() {
  // Position points: columns by id, the record each id was added as, and
  // the last id each record was added under.
  let columns = new Float64Array(0);
  const records = [];
  const ids = new Map();
  // Cells, packed from every position added before a read.
  let packed = 0;
  let fine = NO_CELLS;
  let coarse = NO_CELLS;
  // Records with geometry, in the order added; their cells list that order.
  const geometryPoints = [];
  const geometryBoxes = [];
  // Use larger cells for wide features so one long path cannot fill the fine grid.
  const geometryGrids = new Map();
  const boxes = new WeakMap();
  const unit = { x: 0, y: 0, z: 0 };
  let count = 0;
  let ceilingM = 0;

  function pack() {
    const n = records.length;
    if (packed === n) return;
    // A build is read once it is done: let go of the room left to grow.
    if (columns.length > n * STRIDE) columns = columns.slice(0, n * STRIDE);
    const keys = new Int32Array(n);
    for (let id = 0; id < n; id++) {
      const lon = columns[id * STRIDE + 1];
      keys[id] = cellKey(
        cellIndex(lon === 180 ? lon : longitude(lon), 180, FINE, 360),
        cellIndex(columns[id * STRIDE], 90, FINE, 180),
      );
    }
    fine = packCells(keys, n);
    const row = 360 * FINE;
    for (let id = 0; id < n; id++) {
      const x = keys[id] % row;
      const y = (keys[id] - x) / row;
      keys[id] = cellKey(Math.floor(x / FINE), Math.floor(y / FINE));
    }
    coarse = packCells(keys, n);
    packed = n;
  }

  const cellsFor = (scale) => (scale === FINE ? fine : coarse);
  // The cells of the last `cellRuns`.
  const runs = {
    ids: NO_CELLS.members,
    starts: NO_CELLS.starts,
    cells: null,
    count: 0,
  };
  const runList = new CellList();

  /** The records with geometry a read of `bounds` gives, in their order. */
  function geometryIn(bounds) {
    if (
      bounds.some(
        (r) =>
          r.west === -180 &&
          r.east === 180 &&
          r.south === -90 &&
          r.north === 90,
      )
    )
      return geometryPoints;
    const matches = new Set();
    for (const rect of bounds)
      for (const [scale, grid] of geometryGrids)
        for (const cell of cellsInBounds(grid, rect, scale))
          for (const order of cell)
            if (overlapsGeometry(geometryBoxes[order], rect))
              matches.add(order);
    // Preserve source order, including ties and features present in multiple cells.
    return Array.from(
      [...matches].sort((a, b) => a - b),
      (order) => geometryPoints[order],
    );
  }

  const index = {
    positionOf(point) {
      const id = ids.get(point);
      return id === undefined ? undefined : index.positionAt(id);
    },
    /** The id `positionOf(point)` reads, or -1 for a record without one. */
    idOf(point) {
      return ids.get(point) ?? -1;
    },
    /**
     * The position of the point added as `id`: written into `out` when
     * given (a reader's own, reused from point to point), else made.
     */
    positionAt(id, out) {
      const at = id * STRIDE;
      if (out) {
        out.lat = columns[at];
        out.lon = columns[at + 1];
        out.x = columns[at + 2];
        out.y = columns[at + 3];
        out.z = columns[at + 4];
        out.point = records[id];
        return out;
      }
      // The columns hold no objects: a position is made when read.
      return {
        lat: columns[at],
        lon: columns[at + 1],
        x: columns[at + 2],
        y: columns[at + 3],
        z: columns[at + 4],
        point: records[id],
      };
    },
    /** The dot product of unit vector (x, y, z) and that of point `id`, without making its position. */
    unitDot(id, x, y, z) {
      const at = id * STRIDE;
      return x * columns[at + 2] + y * columns[at + 3] + z * columns[at + 4];
    },
    /** The bounds a record with geometry was indexed under, or undefined. */
    boxOf(point) {
      return boxes.get(point);
    },
    get pointOnly() {
      return geometryPoints.length === 0;
    },
    get count() {
      return count;
    },
    get ceilingM() {
      return ceilingM;
    },
    add(point) {
      ceilingM = Math.max(ceilingM, seenHeightM(point));
      const at = recordPosition(point);
      // A static record with known bounds has geometry: not read again.
      if (
        (point?.[CONTEXT_STATIC] === true && staticBounds.has(point)) ||
        hasGeometry(point)
      ) {
        const box = geometryBounds(point, at);
        boxes.set(point, box);
        const order = geometryPoints.length;
        geometryPoints.push(point);
        geometryBoxes.push(box);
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
              addToCell(grid, cellKey(x, y), order);
        }
        count++;
        return;
      }
      if (!at) return;
      const id = records.length;
      if (columns.length < (id + 1) * STRIDE) {
        const grown = new Float64Array(
          Math.max(columns.length * 2, STRIDE * 1024),
        );
        grown.set(columns);
        columns = grown;
      }
      unitVector(at.lat, at.lon, unit);
      const offset = id * STRIDE;
      columns[offset] = at.lat;
      columns[offset + 1] = at.lon;
      columns[offset + 2] = unit.x;
      columns[offset + 3] = unit.y;
      columns[offset + 4] = unit.z;
      records.push(point);
      ids.set(point, id);
      count++;
    },
    /** Each position cell in the bounds, once. */
    *positionCells(bounds) {
      pack();
      const scale = cellScale(bounds);
      const cells = cellsFor(scale);
      const list = listPackedCells(cells, bounds, scale, new CellList());
      for (let c = 0; c < list.count; c++)
        yield new InspectorCell(
          index,
          cells.members,
          cells.starts[list.cells[c]],
          cells.starts[list.cells[c] + 1],
        );
    },
    /**
     * `positionCells` without an object per cell: cell `c` of `count` is
     * `ids[starts[cells[c]]]` to `ids[starts[cells[c] + 1] - 1]`. The
     * answer is the index's own, rewritten by its next `cellRuns`.
     */
    cellRuns(bounds) {
      pack();
      const scale = cellScale(bounds);
      const cells = cellsFor(scale);
      listPackedCells(cells, bounds, scale, runList);
      runs.ids = cells.members;
      runs.starts = cells.starts;
      runs.cells = runList.cells;
      runs.count = runList.count;
      return runs;
    },
    /**
     * Position cells nearest first, each `{cell, minKm, ids, start, end}`.
     * The equatorial diagonal bounds the distance between any two points
     * in a cell.
     */
    *cellsByDistance(bounds, distance) {
      const cellKm =
        (Math.SQRT2 * Math.PI * EARTH_RADIUS_KM) / (180 * cellScale(bounds)) +
        0.01;
      pack();
      const scale = cellScale(bounds);
      const cells = cellsFor(scale);
      const list = listPackedCells(cells, bounds, scale, new CellList());
      let first;
      const ordered = new Array(list.count);
      for (let c = 0; c < list.count; c++) {
        const start = cells.starts[list.cells[c]];
        first = index.positionAt(cells.members[start], first);
        ordered[c] = new InspectorCell(
          index,
          cells.members,
          start,
          cells.starts[list.cells[c] + 1],
          Math.max(0, distance(first) - cellKm),
        );
      }
      ordered.sort((a, b) => a.minKm - b.minKm);
      yield* ordered;
    },
    /**
     * The records in the bounds: the position cells' in cell order, then
     * those with geometry in theirs. With `all`, visit every cell in the
     * same grid order. Its iterator reuses one result.
     */
    points(bounds, all = false) {
      // 0 unread, 1 position cells, 2 records with geometry, 3 done.
      let phase = 0;
      let members, starts, list, geometry;
      let c = 0,
        i = 0,
        end = 0,
        g = 0;
      const result = { value: undefined, done: false };
      return {
        next() {
          if (phase === 0) {
            pack();
            const scale = cellScale(bounds);
            const cells = cellsFor(scale);
            ({ members, starts } = cells);
            if (all) end = members.length;
            else list = listPackedCells(cells, bounds, scale, new CellList());
            phase = 1;
          }
          if (phase === 1) {
            while (i >= end && list && c < list.count) {
              i = starts[list.cells[c]];
              end = starts[list.cells[c++] + 1];
            }
            if (i < end) {
              result.value = records[members[i++]];
              return result;
            }
            phase = 2;
            geometry =
              all || !geometryPoints.length
                ? geometryPoints
                : geometryIn(bounds);
          }
          if (phase === 2 && g < geometry.length) {
            result.value = geometry[g++];
            return result;
          }
          phase = 3;
          result.value = undefined;
          result.done = true;
          return result;
        },
        return(value) {
          phase = 3;
          return { value, done: true };
        },
        [Symbol.iterator]() {
          return this;
        },
      };
    },
  };
  return index;
}

/** Load each feed version outside UI reads, and give up promptly when its panel closes. */
export function createInspectorIndexCache({ shown, changed }) {
  const entries = new Map();
  function stop(entry) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  function invalidate(id) {
    const entry = entries.get(id);
    if (entry) stop(entry);
    entries.delete(id);
  }

  function retain(ids) {
    for (const id of entries.keys()) if (!ids.has(id)) invalidate(id);
  }

  function indexFor(id, version, read) {
    const previous = entries.get(id);
    if (
      previous?.version === version &&
      (!previous.failed || Date.now() < previous.retryAt)
    )
      return previous;
    if (previous) stop(previous);
    const current = { version, timer: null, ready: false, failed: false };
    entries.set(id, current);
    const index = createInspectorSpatialIndex();
    let iterator;
    function build() {
      current.timer = null;
      if (!shown() || entries.get(id) !== current) {
        if (entries.get(id) === current) entries.delete(id);
        return;
      }
      try {
        if (!iterator) {
          const { points, source } = read();
          current.source = source;
          iterator = points[Symbol.iterator]();
        }
        const started = performance.now();
        for (let n = 0; n < 2048; n++) {
          const item = iterator.next();
          if (item.done) {
            current.index = index;
            current.ready = true;
            changed();
            return;
          }
          index.add(item.value);
          if ((n & 63) === 63 && performance.now() - started >= 2) break;
        }
        current.timer = setTimeout(build, 0);
      } catch {
        current.failed = true;
        current.retryAt = Date.now() + 4000;
        current.ready = true;
        changed();
      }
    }
    current.timer = setTimeout(build, 0);
    return current;
  }

  return {
    indexFor,
    invalidate,
    retain,
    suspend() {
      for (const [id, entry] of entries) {
        if (entry.ready) continue;
        stop(entry);
        entries.delete(id);
      }
    },
  };
}
