/**
 * @module trailRenderer
 * @description Shared track-history renderer, drawn through the renderer's draw port.
 *
 * One trail = one line set on the viewer's draw port: the history line and,
 * for layers that draw one, the live head from the last history point to
 * the moving contact. The whole history uses one readable alpha and draws dimmed where
 * scene geometry hides it.
 *
 * The history changes at poll cadence (~15-60 s) plus once on backfill; the
 * head may change every frame. Either is rebuilt alone, under the same pick
 * id, without rebuilding the other.
 *
 * A history with breaks (`setSegments`) draws each segment separately and
 * nothing between them. Every segment is cut into lines of up to
 * CHUNK_POINTS points; adjacent lines share their boundary point, so the
 * trail has no seam. A line is identified by its position objects, so it is
 * never rewritten by an update that keeps those points: appends, a backfill
 * prepended ahead of it, or the oldest points dropping off the front (which
 * rewrites only the first line). Only the newest line of the newest segment
 * changes as the trail grows, and the draw port lets lines that stop
 * changing settle into static geometry.
 */
import { cssColor } from '../render/color.js';
import { findDraw } from '../render/rendererOf.js';
import { registerPickOwner } from './pickRegistry.js';
import { TRAIL_DRAW_ORDER } from './spriteOrder.js';

// Trail lines are pickable (a click on one must not fall through to the
// ground under it). A trail hugs its aircraft, so an unclaimed pick would
// read as "empty space" in every layer's click handler and deselect the very
// plane being tracked. Claiming the 'gev-trail:' id namespace makes
// isOwnedByOtherLayer() true for every layer — clicking a trail is a no-op
// everywhere. Registered once at module load; the predicate is pure.
registerPickOwner('trails', (pickedId) =>
  String(pickedId).startsWith('gev-trail:'),
);

/** @type {number} Uniquifier for trail set and line ids. */
let _trailSeq = 0;

/** @constant {number} Alpha where the trail passes the depth test. */
const TRAIL_ALPHA = 0.85;
/** @constant {number} Alpha where the trail is behind/below scene geometry —
 *  visible (owner: never vanish) but readable as occluded. */
const TRAIL_OCCLUDED_ALPHA = 0.4;
/** @constant {number} Alpha of the live head, and where it is hidden. */
const HEAD_ALPHA = 0.9;
const HEAD_OCCLUDED_ALPHA = 0.45;
/** @constant {number} Squared distance (m^2) below which consecutive points are merged. */
const MIN_SEGMENT_DISTANCE_SQ = 0.01;
/** @constant {number} Points per history line; adjacent lines share one point. */
export const CHUNK_POINTS = 128;

/** `css` (any CSS colour) at `alpha`, as a renderer colour. */
function colorAt(css, alpha) {
  const [r, g, b] = cssColor(css) ?? [1, 1, 1];
  return [r, g, b, alpha];
}

const distanceSq = (a, b) =>
  (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

/**
 * Consecutive near-duplicates dropped (zero-length segments add nothing),
 * as plain ECEF; empty when fewer than 2 distinct positions remain.
 * @param {Array<{x: number, y: number, z: number}|null|undefined>} given
 */
function trailPositions(given) {
  const positions = [];
  for (const position of Array.isArray(given) ? given : []) {
    if (!position) continue;
    const last = positions[positions.length - 1];
    if (last && distanceSq(last, position) < MIN_SEGMENT_DISTANCE_SQ) continue;
    positions.push({ x: position.x, y: position.y, z: position.z });
  }
  return positions.length >= 2 ? positions : [];
}

/** `trailPositions`, keeping the given position objects (a line's identity). */
function keptPositions(given) {
  const positions = [];
  for (const position of Array.isArray(given) ? given : []) {
    if (!position) continue;
    const last = positions[positions.length - 1];
    if (last && distanceSq(last, position) < MIN_SEGMENT_DISTANCE_SQ) continue;
    positions.push(position);
  }
  return positions.length >= 2 ? positions : [];
}

const plain = ({ x, y, z }) => ({ x, y, z });

/** What a drawn coordinate was: a number, undefined, null or another value. */
const NUMBER = 0;
const UNDEFINED = 1;
const NULL = 2;
const OTHER = 3;

/**
 * The coordinates a line was drawn through, kept for the next frame's
 * comparison: the numbers, what each was (`NUMBER`, `UNDEFINED`, `NULL`,
 * `OTHER`) and, for another value, its text. Its buffers are kept and
 * written again (`pointsInto`), grown only for a longer line: a followed
 * aircraft's head changes every frame.
 */
class DrawnPoints {
  constructor() {
    this.length = 0;
    this.values = new Float64Array(0);
    this.kinds = new Uint8Array(0);
    /** @type {string[]|null} */
    this.texts = null;
  }
}

/** Write the coordinates of `positions`, in order, into `points`. */
function pointsInto(points, positions) {
  const n = positions.length * 3;
  if (points.values.length < n) {
    const size = Math.max(n, points.values.length * 2);
    points.values = new Float64Array(size);
    points.kinds = new Uint8Array(size);
  }
  points.length = n;
  const { values, kinds } = points;
  for (let i = 0; i < positions.length; i++) {
    const position = positions[i];
    for (let c = 0; c < 3; c++) {
      const k = i * 3 + c;
      const v = c === 0 ? position.x : c === 1 ? position.y : position.z;
      if (typeof v === 'number') {
        values[k] = v;
        kinds[k] = NUMBER;
      } else if (v === undefined) kinds[k] = UNDEFINED;
      else if (v === null) kinds[k] = NULL;
      else {
        kinds[k] = OTHER;
        points.texts ??= [];
        points.texts[k] = `${v}`;
      }
    }
  }
}

/**
 * Whether coordinate `k` of a drawn line (`DrawnPoints`) is `v` as their text
 * compares, which is what decided a redraw: numbers by value (NaN equal to
 * NaN, 0 to -0), undefined and null each only to itself, and anything else
 * by its text.
 */
function sameCoordinate(points, k, v) {
  const kind = points.kinds[k];
  if (typeof v === 'number') {
    if (kind === NUMBER) {
      const a = points.values[k];
      return a === v || (a !== a && v !== v);
    }
    return kind === OTHER && points.texts[k] === `${v}`;
  }
  if (v === undefined) return kind === UNDEFINED;
  if (v === null) return kind === NULL;
  const text = `${v}`;
  if (kind === OTHER) return points.texts[k] === text;
  return kind === NUMBER && `${points.values[k]}` === text;
}

/**
 * Whether a line drawn through `points` (`DrawnPoints`; none: nothing drawn)
 * runs through exactly `positions`: the same coordinates, in order. A frame
 * that moves nothing then writes nothing, without building any text.
 */
function samePoints(points, positions) {
  if (!points) return positions.length === 0;
  if (points.length !== positions.length * 3) return false;
  const { values, kinds } = points;
  for (let i = 0; i < positions.length; i++) {
    const position = positions[i];
    for (let c = 0; c < 3; c++) {
      const k = i * 3 + c;
      const v = c === 0 ? position.x : c === 1 ? position.y : position.z;
      // A number against a number, compared here: passed to a call, each
      // would be boxed, and a followed aircraft's head is compared every
      // frame.
      if (typeof v === 'number' && kinds[k] === NUMBER) {
        const a = values[k];
        if (!(a === v || (a !== a && v !== v))) return false;
      } else if (!sameCoordinate(points, k, v)) return false;
    }
  }
  return true;
}

/** Whether `chunk` holds exactly the same position objects as `seg` from `start`. */
function sameRun(chunk, seg, start) {
  const positions = chunk.positions;
  if (start + positions.length > seg.length) return false;
  for (let k = 0; k < positions.length; k++)
    if (positions[k] !== seg[start + k]) return false;
  return true;
}

/**
 * Create an always-visible polyline trail bound to a viewer.
 * @param {object} viewer - Viewer whose renderer draws the trail.
 * @param {object} options - Trail options.
 * @param {string} options.color - CSS colour of the trail.
 * @param {number} [options.width=2.5] - Line width in pixels.
 * @returns {{setPositions: function(Array<{x: number, y: number, z: number}>): void, setSegments: function(Array<Array<{x: number, y: number, z: number}>>): void, setHead: function(Array<{x: number, y: number, z: number}>|null): void, setVisible: function(boolean): void, clear: function(): void, destroy: function(): void}}
 *   Trail handle: setPositions replaces the history with one line,
 *   setSegments with one per segment, setHead the live head
 *   (null or fewer than 2 positions: none), setVisible temporarily hides
 *   both without discarding them, clear empties both, and destroy removes
 *   the trail permanently.
 */
export function createTrail(viewer, { color, width = 2.5 }) {
  const seq = ++_trailSeq;
  const bodyId = `gev-trail:${seq}`;
  const headId = `gev-trail:${seq}:head`;
  let destroyed = false;
  let visible = true;
  /** @type {import('../render/contract/draw').DrawSet<import('../render/contract/draw').LineItem>|null} */
  let set = null;
  /** Each line as last drawn and the coordinates it runs through, by id, to skip a redraw that changes nothing. */
  const drawn = new Map();
  /** The head given while the trail is hidden, drawn once it shows. */
  let pendingHead = null;
  /** History lines before the newest one, oldest first: each line's id and
   *  the position objects it was drawn from, which never change. */
  let chunks = [];
  let chunkSeq = 0;

  function ensureSet() {
    if (set || destroyed || !viewer || viewer.isDestroyed?.()) return set;
    set =
      findDraw(viewer)?.lines({
        id: `trail:${seq}`,
        show: visible,
        drawOrder: TRAIL_DRAW_ORDER,
      }) ?? null;
    return set;
  }

  /**
   * Draw one of the trail's lines, or with no positions hide it. A hidden
   * line stays in the set, so the other is never rebuilt for it.
   */
  function draw(id, positions, alpha, occludedAlpha, mode = 'geodesic') {
    if (destroyed || !viewer || viewer.isDestroyed?.()) return;
    const lines = ensureSet();
    if (!lines) return;
    let was = drawn.get(id);
    if (samePoints(was?.points, positions)) return;
    if (!was) drawn.set(id, (was = { points: new DrawnPoints(), item: null }));
    pointsInto(was.points, positions);
    if (!positions.length) {
      const hidden = { ...was.item, show: false };
      was.item = hidden;
      lines.upsert([hidden]);
      return;
    }
    const item = lineItem(id, positions, alpha, occludedAlpha, mode);
    was.item = item;
    lines.upsert([item]);
  }

  function lineItem(id, positions, alpha, occludedAlpha, mode = 'geodesic') {
    return {
      id,
      positions,
      widthPx: width,
      mode,
      style: { kind: 'solid', color: colorAt(color, alpha) },
      // The owner-locked rule (round 6): a segment below the photoreal
      // mesh renders dimmed — it must never disappear into the ground.
      depthFail: { kind: 'solid', color: colorAt(color, occludedAlpha) },
    };
  }

  /**
   * Cut the history's segments into lines, keeping every line whose points
   * are still drawn in the same order. New lines end where a kept one
   * begins, so dropping the oldest point rewrites only the first line. The
   * newest line of the newest segment is the body line, the one that grows.
   * @param {Array<Array<{x: number, y: number, z: number}>>} list
   */
  function setSegments(list) {
    if (destroyed || !viewer || viewer.isDestroyed?.()) return;
    const lines = ensureSet();
    if (!lines) return;
    const segments = (Array.isArray(list) ? list : [])
      .map(keptPositions)
      .filter((positions) => positions.length >= 2);
    const byStart = new Map();
    for (const chunk of chunks) byStart.set(chunk.positions[0], chunk);
    const kept = new Set();
    const reusable = (seg, j) => {
      const chunk = byStart.get(seg[j]);
      return chunk && !kept.has(chunk) && sameRun(chunk, seg, j) ? chunk : null;
    };
    const next = [];
    const added = [];
    let tail = [];
    segments.forEach((seg, s) => {
      const newest = s === segments.length - 1;
      let i = 0;
      while (i < seg.length - 1) {
        const existing = reusable(seg, i);
        if (existing) {
          kept.add(existing);
          next.push(existing);
          i += existing.positions.length - 1;
          continue;
        }
        if (newest && seg.length - i <= CHUNK_POINTS) {
          tail = seg.slice(i);
          break;
        }
        let end = Math.min(seg.length - 1, i + CHUNK_POINTS - 1);
        for (let j = i + 1; j < end; j++) {
          if (reusable(seg, j)) {
            end = j;
            break;
          }
        }
        const positions = seg.slice(i, end + 1);
        const chunk = { id: `${bodyId}:${++chunkSeq}`, positions };
        next.push(chunk);
        added.push(
          lineItem(
            chunk.id,
            positions.map(plain),
            TRAIL_ALPHA,
            TRAIL_OCCLUDED_ALPHA,
          ),
        );
        i = end;
      }
    });
    const gone = chunks.filter((chunk) => !kept.has(chunk));
    chunks = next;
    if (gone.length) lines.remove(gone.map((chunk) => chunk.id));
    if (added.length) lines.upsert(added);
    // Round 8 (owner: UAL1104's Pacific trail "cutting through the
    // globe"): straight 3D chords between sparse trans-oceanic
    // waypoints tunnel through the planet; a geodesic line follows the
    // curved surface (heights interpolated) instead.
    draw(bodyId, tail.map(plain), TRAIL_ALPHA, TRAIL_OCCLUDED_ALPHA);
  }

  /**
   * Replace the live head: the segment from the last drawn history point
   * to where the contact is drawn now. It may change every frame: while
   * the trail is hidden it is only kept, and drawn once the trail shows.
   * @param {Array<{x: number, y: number, z: number}>|null} cartesians
   */
  function setHead(cartesians) {
    if (!visible) {
      pendingHead = cartesians ?? [];
      return;
    }
    pendingHead = null;
    // One poll interval long at most: straight is the geodesic to the
    // pixel, and a frame's rebuild stays two positions.
    draw(
      headId,
      trailPositions(cartesians),
      HEAD_ALPHA,
      HEAD_OCCLUDED_ALPHA,
      '3d',
    );
  }

  return {
    /**
     * Replace the trail geometry with a chronological position list
     * (oldest first). Fewer than 2 distinct positions clears the trail.
     * @param {Array<{x: number, y: number, z: number}>} cartesians
     *   ECEF positions, oldest -> newest.
     */
    setPositions(cartesians) {
      setSegments([cartesians]);
    },

    /**
     * Replace the trail geometry with chronological segments (oldest
     * first), nothing drawn between them. A segment with fewer than 2
     * distinct positions draws nothing. Pass the same position objects on
     * every update: a line whose points are unchanged is never rewritten.
     * @param {Array<Array<{x: number, y: number, z: number}>>} list
     *   Segments, each oldest -> newest.
     */
    setSegments,

    setHead,

    /** Temporarily hide/show the trail without discarding accumulated history. */
    setVisible(nextVisible) {
      visible = nextVisible !== false;
      if (set) set.show = visible;
      if (visible && pendingHead) setHead(pendingHead);
    },

    /** Empty the trail, keeping its set (cheap re-arm). */
    clear() {
      pendingHead = null;
      if (
        !destroyed &&
        set &&
        !viewer?.isDestroyed?.() &&
        (drawn.size || chunks.length)
      ) {
        drawn.clear();
        chunks = [];
        set.clear();
      }
    },

    /** Remove the trail permanently (layer disable/teardown). */
    destroy() {
      destroyed = true;
      try {
        set?.dispose();
      } catch {
        /* torn down */
      }
      set = null;
      drawn.clear();
      chunks = [];
    },
  };
}
