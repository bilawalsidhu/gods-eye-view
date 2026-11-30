/**
 * A fire's outer edge, from its pieces' lines. Growth cut from the area
 * around an older piece has its ring along the older piece's line, through
 * the same points (to `STEP`) or through points on it: that part of the
 * line now runs inside the fire and is left out, so a fire reads as one
 * area with one edge.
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
 *   `b`, ends apart, in order from `a`, each once.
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
  // Every ring point under its cell's key: [x, y, point, ...].
  const cells = new Map();
  for (let index = 0; index < pieces.length; index++)
    for (const rings of pieces[index].polygons)
      for (const ring of rings) {
        let a = 0;
        let cell = NaN;
        let list = null;
        for (let i = 0; i < ring.length; i++) {
          const x = gridX(ring[i]);
          const y = gridY(ring[i]);
          // A ring's next point is mostly in the same cell.
          const at = keyOf(Math.floor(x / size), Math.floor(y / size));
          if (at !== cell) {
            cell = at;
            list = cells.get(cell);
            if (!list) cells.set(cell, (list = []));
          }
          list.push(x, y, ring[i]);
          const b = keyOf(x, y);
          if (i > 0 && a !== b) {
            const p = a < b ? a : b;
            const q = a < b ? b : a;
            const to = owners.get(p) ?? owners.set(p, new Map()).get(p);
            const was = to.get(q);
            if (was === undefined) to.set(q, index);
            else if (was !== index) to.set(q, -1);
          }
          a = b;
        }
      }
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
      // The cells within ON of each stretch of the segment a cell long.
      const n = Math.ceil(Math.sqrt(len2) / size);
      let kept = null;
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
            const list = cells.get(keyOf(cx, cy));
            if (!list) continue;
            for (let i = 0; i < list.length; i += 3) {
              const wx = list[i] - ax;
              const wy = list[i + 1] - ay;
              const dot = dx * wx + dy * wy;
              if (dot <= 0 || dot >= len2) continue;
              const cross = dx * wy - dy * wx;
              if (cross * cross > ON * ON * len2) continue;
              (kept ??= []).push([dot, list[i], list[i + 1], list[i + 2]]);
            }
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
  if (pieces.length < 2) return pieces.map(({ outline }) => outline);
  const rings = ringIndex(pieces);
  return pieces.map(({ outline }, index) =>
    outline.flatMap((line) => {
      const runs = [];
      let run = null;
      let inside = false;
      const insideOf = (p, q) => {
        const owner = rings.ownerOf(p, q);
        return owner !== undefined && owner !== index;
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
