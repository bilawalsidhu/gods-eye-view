/**
 * A fire's outer edge, from its pieces' lines. Growth cut from the area
 * around an older piece has its ring along the older piece's line, through
 * the same points (to `STEP`), through points on it, or past points of the
 * older ring that it lacks: that part of the line now runs inside the fire
 * and is left out, so a fire reads as one area with one edge.
 */

/** Points closer than this, degrees (about 10 cm), are one point. */
const STEP = 1e-6;
/** A point within this of a segment, in STEPs, lies on it. */
const ON = 1;
/** The side of a cell of the point index, in ring segments (on average). */
const CELL_SEGMENTS = 2;
const NONE = Object.freeze([]);

/**
 * The segments and points of `pieces`' rings, on a grid of `STEP` from the
 * pieces' south-west corner:
 * - `ownerOf(a, b)`: the piece whose ring runs from `a` to `b` or back, -1
 *   where two pieces' do, or undefined;
 * - `between(a, b)`: the rings' points that lie on the segment from `a` to
 *   `b`, ends apart, in order from `a`, each once;
 * - `covered(a, b, index)`: whether a ring segment of a piece other than
 *   `index` runs along the whole segment from `a` to `b`.
 */
function ringIndex(pieces) {
  let west = Infinity;
  let south = Infinity;
  // The rings' segment lengths, degrees east and north, and their count.
  let length = 0;
  let count = 0;
  for (const { polygons, outline } of pieces) {
    for (const rings of polygons)
      for (const ring of rings)
        for (let i = 0; i < ring.length; i++) {
          const point = ring[i];
          if (point[0] < west) west = point[0];
          if (point[1] < south) south = point[1];
          if (i === 0) continue;
          length += Math.abs(point[0] - ring[i - 1][0]);
          length += Math.abs(point[1] - ring[i - 1][1]);
          count += 1;
        }
    for (const line of outline)
      for (const point of line) {
        if (point[0] < west) west = point[0];
        if (point[1] < south) south = point[1];
      }
  }
  const gridX = (point) => Math.round((point[0] - west) / STEP);
  const gridY = (point) => Math.round((point[1] - south) / STEP);
  const keyOf = (x, y) => x * 2 ** 26 + y;
  const size = Math.max(
    1,
    Math.ceil((CELL_SEGMENTS * length) / STEP / Math.max(1, count)),
  );
  // Each segment under its lower end's key, by its higher end's: its owner.
  const owners = new Map();
  // Each occupied cell holds its points [x, y, point, ...] and their bounds.
  const cells = new Map();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  // Every ring segment under each cell within ON of it: [ax, ay, bx, by,
  // piece, ...].
  const segments = new Map();
  const addSegment = (ax, ay, bx, by, index) => {
    const dx = bx - ax;
    const dy = by - ay;
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / size));
    if (n === 1) {
      // Most segments are shorter than a cell: one box, each cell once.
      const left = Math.floor((Math.min(ax, bx) - ON) / size);
      const right = Math.floor((Math.max(ax, bx) + ON) / size);
      const bottom = Math.floor((Math.min(ay, by) - ON) / size);
      const top = Math.floor((Math.max(ay, by) + ON) / size);
      for (let cx = left; cx <= right; cx++)
        for (let cy = bottom; cy <= top; cy++) {
          const at = keyOf(cx, cy);
          let list = segments.get(at);
          if (!list) segments.set(at, (list = []));
          list.push(ax, ay, bx, by, index);
        }
      return;
    }
    const seen = new Set();
    for (let k = 0; k < n; k++) {
      const x0 = ax + (dx * k) / n;
      const y0 = ay + (dy * k) / n;
      const x1 = ax + (dx * (k + 1)) / n;
      const y1 = ay + (dy * (k + 1)) / n;
      const left = Math.floor((Math.min(x0, x1) - ON) / size);
      const right = Math.floor((Math.max(x0, x1) + ON) / size);
      const bottom = Math.floor((Math.min(y0, y1) - ON) / size);
      const top = Math.floor((Math.max(y0, y1) + ON) / size);
      for (let cx = left; cx <= right; cx++)
        for (let cy = bottom; cy <= top; cy++) {
          const at = keyOf(cx, cy);
          if (seen.has(at)) continue;
          seen.add(at);
          let list = segments.get(at);
          if (!list) segments.set(at, (list = []));
          list.push(ax, ay, bx, by, index);
        }
    }
  };
  for (let index = 0; index < pieces.length; index++)
    for (const rings of pieces[index].polygons)
      for (const ring of rings) {
        let a = 0;
        let px = 0;
        let py = 0;
        let cellKey = NaN;
        let cell = null;
        for (let i = 0; i < ring.length; i++) {
          const x = gridX(ring[i]);
          const y = gridY(ring[i]);
          // A ring's next point is mostly in the same cell.
          const at = keyOf(Math.floor(x / size), Math.floor(y / size));
          if (at !== cellKey) {
            cellKey = at;
            cell = cells.get(at);
            if (!cell) {
              cell = { points: [], minX: x, maxX: x, minY: y, maxY: y };
              cells.set(at, cell);
            }
          }
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
          cell.minX = Math.min(cell.minX, x);
          cell.maxX = Math.max(cell.maxX, x);
          cell.minY = Math.min(cell.minY, y);
          cell.maxY = Math.max(cell.maxY, y);
          cell.points.push(x, y, ring[i]);
          const b = keyOf(x, y);
          if (i > 0 && a !== b) {
            const p = a < b ? a : b;
            const q = a < b ? b : a;
            const to = owners.get(p) ?? owners.set(p, new Map()).get(p);
            const was = to.get(q);
            if (was === undefined) to.set(q, index);
            else if (was !== index) to.set(q, -1);
            addSegment(px, py, x, y, index);
          }
          a = b;
          px = x;
          py = y;
        }
      }
  // Whether the point (x, y) lies within ON of the segment at `list[i]`.
  const onSegment = (list, i, x, y) => {
    const dx = list[i + 2] - list[i];
    const dy = list[i + 3] - list[i + 1];
    const wx = x - list[i];
    const wy = y - list[i + 1];
    const len2 = dx * dx + dy * dy;
    const cross = dx * wy - dy * wx;
    if (cross * cross > ON * ON * len2) return false;
    const dot = dx * wx + dy * wy;
    const slack = ON * Math.sqrt(len2);
    return dot >= -slack && dot <= len2 + slack;
  };
  return {
    ownerOf(from, to) {
      const a = keyOf(gridX(from), gridY(from));
      const b = keyOf(gridX(to), gridY(to));
      return owners.get(a < b ? a : b)?.get(a < b ? b : a);
    },
    between(from, to) {
      const ax = gridX(from);
      const ay = gridY(from);
      const dx = gridX(to) - ax;
      const dy = gridY(to) - ay;
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) return NONE;
      const left = Math.min(ax, ax + dx);
      const right = Math.max(ax, ax + dx);
      const bottom = Math.min(ay, ay + dy);
      const top = Math.max(ay, ay + dy);
      if (
        right < minX - ON ||
        left > maxX + ON ||
        top < minY - ON ||
        bottom > maxY + ON
      )
        return NONE;
      let kept = null;
      const scan = (list) => {
        for (let i = 0; i < list.length; i += 3) {
          const wx = list[i] - ax;
          const wy = list[i + 1] - ay;
          const dot = dx * wx + dy * wy;
          if (dot <= 0 || dot >= len2) continue;
          const cross = dx * wy - dy * wx;
          if (cross * cross > ON * ON * len2) continue;
          (kept ??= []).push([dot, list[i], list[i + 1], list[i + 2]]);
        }
      };
      // The cells within ON of each stretch of the segment a cell long; a
      // longer segment checks only occupied cells whose points it could reach.
      const n = Math.ceil(Math.sqrt(len2) / size);
      if (!(n <= cells.size)) {
        for (const cell of cells.values()) {
          const x0 = cell.minX - ON;
          const x1 = cell.maxX + ON;
          const y0 = cell.minY - ON;
          const y1 = cell.maxY + ON;
          if (right < x0 || left > x1 || top < y0 || bottom > y1) continue;
          // Extremes of the signed cross product over the box.
          const a = dx * (y0 - ay);
          const b = dx * (y1 - ay);
          const c = dy * (x0 - ax);
          const d = dy * (x1 - ax);
          if (
            Math.min(a, b) <= Math.max(c, d) &&
            Math.min(c, d) <= Math.max(a, b)
          )
            scan(cell.points);
        }
      } else
        for (let k = 0; k < n; k++) {
          const x0 = ax + (dx * k) / n;
          const y0 = ay + (dy * k) / n;
          const x1 = ax + (dx * (k + 1)) / n;
          const y1 = ay + (dy * (k + 1)) / n;
          const left = Math.floor((Math.min(x0, x1) - ON) / size);
          const right = Math.floor((Math.max(x0, x1) + ON) / size);
          const bottom = Math.floor((Math.min(y0, y1) - ON) / size);
          const top = Math.floor((Math.max(y0, y1) + ON) / size);
          for (let cx = left; cx <= right; cx++)
            for (let cy = bottom; cy <= top; cy++) {
              const cell = cells.get(keyOf(cx, cy));
              if (cell) scan(cell.points);
            }
        }
      if (!kept) return NONE;
      // A point found twice (in two rings, or two cells) goes once.
      kept.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      return kept
        .filter(
          (p, i) =>
            i === 0 || p[1] !== kept[i - 1][1] || p[2] !== kept[i - 1][2],
        )
        .map((p) => p[3]);
    },
    covered(from, to, index) {
      const ax = gridX(from);
      const ay = gridY(from);
      const bx = gridX(to);
      const by = gridY(to);
      const list = segments.get(
        keyOf(
          Math.floor((ax + bx) / 2 / size),
          Math.floor((ay + by) / 2 / size),
        ),
      );
      if (!list) return false;
      for (let i = 0; i < list.length; i += 5)
        if (
          list[i + 4] !== index &&
          onSegment(list, i, ax, ay) &&
          onSegment(list, i, bx, by)
        )
          return true;
      return false;
    },
  };
}

/**
 * Each piece's lines cut to the fire's outer edge: for each of one fire's
 * `pieces` (`{polygons, outline}`, rings and lines of `[lon, lat]`), the
 * runs of its lines (two points or more each) along no other piece's ring,
 * a line cut where such a ring's points lie on it. A segment along another
 * piece's ring has burned ground on both sides.
 */
export function outerEdges(pieces) {
  if (pieces.length < 2 || !pieces.some(({ polygons }) => polygons.length))
    return pieces.map(({ outline }) => outline);
  const rings = ringIndex(pieces);
  return pieces.map(({ outline }, index) =>
    outline.flatMap((line) => {
      const runs = [];
      let run = null;
      let inside = false;
      const insideOf = (p, q) => {
        const owner = rings.ownerOf(p, q);
        return (
          (owner !== undefined && owner !== index) || rings.covered(p, q, index)
        );
      };
      // The part from `p` to `q`: left out inside, else on a run.
      const add = (p, q) => {
        if (inside) {
          if (run) runs.push(run);
          run = null;
        } else if (run) run.push(q);
        else run = [p, q];
      };
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        // A segment of no length goes as the one before it.
        if (a[0] === b[0] && a[1] === b[1]) {
          add(a, b);
          continue;
        }
        // A segment along another piece's ring is inside whole; any other
        // is cut where other rings' points lie on it.
        inside = insideOf(a, b);
        const cuts = inside ? NONE : rings.between(a, b);
        let p = a;
        for (let k = 0; k <= cuts.length; k++) {
          const q = k < cuts.length ? cuts[k] : b;
          if (cuts.length) inside = insideOf(p, q);
          add(p, q);
          p = q;
        }
      }
      if (run) runs.push(run);
      return runs;
    }),
  );
}
