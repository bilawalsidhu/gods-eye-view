/**
 * The Fire Perimeters layer's draw sets: each fire one fill, its outer edge
 * a bright line over a dark halo, and a flame marker for far zoom.
 */
import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { msg } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { outerEdges } from './edges.js';

const BURNED_COLOR = '#ff5a1f';

/** The legend's one row: the burned area, in the fill's colour. */
export const PERIMETER_LEGEND = Object.freeze({
  color: BURNED_COLOR,
  label: msg('Burned area'),
});

/** Every piece's fill. */
export const PERIMETER_FILL = hexColor(BURNED_COLOR, 0.62);
/** Every fire's edge, and the dark halo under it. */
export const PERIMETER_EDGE = Object.freeze({
  widthPx: 3,
  style: { kind: 'solid', color: hexColor('#ffb347', 1) },
});
export const PERIMETER_HALO = {
  widthPx: 8,
  style: { kind: 'solid', color: hexColor('#160904', 0.75) },
};

/**
 * Draw order of each kind of set: halos over fills, edges over halos, so
 * every fire's edge draws over every fill (draw.d.ts `SetSpec.drawOrder`).
 */
const PERIMETER_DRAW_ORDER = Object.freeze({
  fills: 0,
  halos: 1,
  lines: 2,
});
const EDGE_KINDS = ['halos', 'lines'];

/**
 * Fills are kept in sets by when they were first drawn: a new piece goes
 * into the newest set, so a timeline step rebuilds that one (a renderer may
 * rebuild a whole set for one item changed), and a revised fire's new piece
 * into the set its removed piece left, so that set swaps the two in one
 * rebuild. A set takes new pieces until it holds a `FILL_SHARE`th of all
 * the fill vertices drawn, and at least `FILL_MIN_VERTICES`: the sets stay
 * few, as each costs draw calls every frame (scripts/qa-perimeters-perf.mjs).
 */
const FILL_SHARE = 16;
const FILL_MIN_VERTICES = 6000;
/**
 * Edges are kept in groups of whole fires, as a fire's edge changes as a
 * whole when it grows: a new fire joins the smallest group with room for
 * its edge (a `LINE_SHARE`th of all the edge vertices, at least
 * `LINE_MIN_VERTICES`), else starts one. A change to one fire writes only
 * its group's edge sets. A group grown past that room lets the changed
 * fires in it go, and they join groups again by the same rule.
 */
const LINE_SHARE = 8;
export const LINE_MIN_VERTICES = 6000;

/** Marker sizes, CSS pixels: by acres, from 100 acres up to a million. */
const MARKER_PX = Object.freeze({ min: 22, max: 44, unknown: 24 });
/**
 * Markers show from this eye distance out, metres; nearer, the perimeter
 * takes over. Labels (`PERIMETER_LABEL_RANGE_M`) show from here too.
 */
export const PERIMETER_MARKER_FROM_M = 80_000;
/**
 * Name labels show between these eye distances, metres: from where the
 * markers do (`PERIMETER_MARKER_FROM_M`).
 */
export const PERIMETER_LABEL_RANGE_M = Object.freeze([
  PERIMETER_MARKER_FROM_M,
  1_200_000,
]);
const FLAME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="80" viewBox="0 0 64 80"><path d="M33 3c4 14 21 23 21 45a22 22 0 0 1-44 0c0-11 6-18 11-23 0 8 4 13 9 15-3-13 0-25 3-37z" fill="${BURNED_COLOR}" stroke="#160904" stroke-width="4" stroke-linejoin="round"/><path d="M32 40c4 6 11 10 11 18a11 11 0 0 1-22 0c0-7 5-11 11-18z" fill="#ffd27a"/></svg>`;

const PICK_PREFIX = 'fire-perimeter:';

const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));
const validLine = (line, min) =>
  Array.isArray(line) &&
  line.length >= min &&
  line.every(
    (point) =>
      Array.isArray(point) &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]),
  );

/**
 * A fire's marker size for its `acres`, CSS pixels: `[width, height]`, 1.25
 * times as tall as wide.
 */
export function perimeterMarkerSize(acres) {
  let px = MARKER_PX.unknown;
  if (Number.isFinite(acres) && acres > 0) {
    const { min, max } = MARKER_PX;
    const t = Math.min(1, Math.max(0, (Math.log10(acres) - 2) / 4));
    px = Math.round(min + (max - min) * t);
  }
  return [px, Math.round(px * 1.25)];
}

/** Ids `<key><n>`, `n` counted from 0 for each key. */
function counter() {
  const counts = new Map();
  return (key) => {
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return `${key}${n}`;
  };
}

/** Pieces' parts by fire id, each fire's in the order given. */
function partsByFire(parts) {
  const byFire = new Map();
  for (const part of parts) {
    if (!byFire.has(part.fireId)) byFire.set(part.fireId, []);
    byFire.get(part.fireId).push(part);
  }
  return byFire;
}

/**
 * The draw sets of one layer, on `draw` (draw.d.ts `DrawPort`), their ids
 * starting `prefix`. `show()` says whether new sets show.
 */
export function createPerimeterDrawing({ draw, prefix, show }) {
  let count = 0;
  /**
   * Fill sets, oldest first: `{set, vertices, pieces}`, the vertices they
   * hold, and their pieces by key.
   */
  let chunks = [];
  /**
   * Edge groups, oldest first: `{fires, vertices, halos, lines}`, the
   * fires' ids, the edge vertices they hold, and their two sets.
   */
  let groups = [];
  const groupOf = new Map();
  /** Each fire's edge as drawn: `{lines, halos, vertices}`, by fire id. */
  const edges = new Map();
  /**
   * Each drawn piece by key: `{fireId, base, fills, polygons, outline,
   * vertices, chunk}`, with its valid rings and lines in degrees.
   */
  const drawn = new Map();
  let markers = null;
  let markersKey = null;

  /** A fill or edge set. */
  function makeSet(kind) {
    const spec = {
      id: `${prefix}:${count++}:${kind}`,
      clampTo: 'both',
      show: show(),
      drawOrder: PERIMETER_DRAW_ORDER[kind],
    };
    return kind === 'fills' ? draw.shapes(spec) : draw.lines(spec);
  }

  /**
   * A piece's valid parts and fills, its ids starting `base`, its fills
   * named by `nextId(base)`.
   */
  function pieceParts(piece, base, nextId) {
    const polygons = (
      Array.isArray(piece.polygons) ? piece.polygons : []
    ).filter(
      (rings) =>
        Array.isArray(rings) && rings.every((ring) => validLine(ring, 3)),
    );
    const outline = (Array.isArray(piece.outline) ? piece.outline : []).filter(
      (line) => validLine(line, 2),
    );
    const meta = { fireId: piece.fireId };
    const fills = polygons.map((rings) => ({
      id: nextId(base),
      meta,
      geometry: { kind: 'polygon', rings: rings.map(ringDegrees) },
      fill: PERIMETER_FILL,
      height: 'clampGround',
    }));
    let vertices = 0;
    for (const rings of polygons)
      for (const ring of rings) vertices += ring.length;
    return {
      fireId: piece.fireId,
      base,
      fills,
      polygons,
      outline,
      vertices,
      chunk: null,
    };
  }

  /**
   * A fire's edge: its pieces' lines (`list`, in snapshot order) cut to its
   * outer edge (edges.js), with a halo under each, named by
   * `nextId(<part's base>line:)` and `nextId(<part's base>halo:)`.
   */
  function fireEdge(list, nextId) {
    const runs = outerEdges(list);
    const lines = [];
    const halos = [];
    let vertices = 0;
    for (const [index, part] of list.entries()) {
      const meta = { fireId: part.fireId };
      for (const run of runs[index]) {
        const positions = run.map(([lon, lat]) => fromDegrees(lon, lat));
        vertices += positions.length;
        for (const [into, look, kind] of [
          [halos, PERIMETER_HALO, 'halo:'],
          [lines, PERIMETER_EDGE, 'line:'],
        ])
          into.push({
            id: nextId(`${part.base}${kind}`),
            meta,
            positions,
            widthPx: look.widthPx,
            mode: 'draped',
            style: look.style,
          });
      }
    }
    return { lines, halos, vertices };
  }

  /** Write a group's two edge sets from its fires' edges. */
  function writeGroup(group) {
    for (const kind of EDGE_KINDS) {
      const items = [];
      for (const fire of group.fires) items.push(...edges.get(fire)[kind]);
      if (!items.length && !group[kind]) continue;
      group[kind] ??= makeSet(kind);
      group[kind].set(items);
    }
  }

  /** Every fill and edge set. */
  function eachPerimeterSet(fn) {
    for (const chunk of chunks) if (chunk.set) fn(chunk.set);
    for (const group of groups)
      for (const kind of EDGE_KINDS) if (group[kind]) fn(group[kind]);
  }

  function eachSet(fn) {
    eachPerimeterSet(fn);
    if (markers) fn(markers);
  }

  /** Let go of every perimeter set (the markers stay). */
  function dropPerimeters() {
    eachPerimeterSet((set) => set.dispose());
    chunks = [];
    groups = [];
    groupOf.clear();
    edges.clear();
    drawn.clear();
  }

  /**
   * Every piece drawn again into one set of each kind (the same sets each
   * time, so the last picture draws until the new one is ready), its items
   * named `fire-perimeter:<fire>:<n>`, `…:<fire>:line:<n>` and
   * `…:<fire>:halo:<n>`. After `drawChanges`, call `dropPerimeters()`
   * first.
   */
  function drawAll(pieces) {
    const nextId = counter();
    const parts = pieces.map((piece) =>
      pieceParts(piece, `${PICK_PREFIX}${piece.fireId}:`, nextId),
    );
    if (!chunks.length)
      chunks.push({ set: makeSet('fills'), vertices: 0, pieces: new Map() });
    chunks[0].set.set(parts.flatMap(({ fills }) => fills));
    if (!groups.length)
      groups.push({ fires: new Set(), vertices: 0, halos: null, lines: null });
    const [group] = groups;
    group.fires.clear();
    edges.clear();
    for (const [fireId, list] of partsByFire(parts)) {
      edges.set(fireId, fireEdge(list, nextId));
      group.fires.add(fireId);
    }
    writeGroup(group);
  }

  /**
   * Only what changed since the last draw, by piece key (`keys`, one a
   * piece): a fill gone is removed, a new one goes into a fill set (see
   * `FILL_SHARE`), and a fire with a piece added or gone has its edge drawn
   * again, in its group's sets only (see `LINE_SHARE`). Items are named
   * `fire-perimeter:<fire>:<piece>:<n>` (fills), `…:line:<n>` and
   * `…:halo:<n>`, `<piece>` URI-encoded. Returns the pieces added and
   * removed.
   */
  function drawChanges(pieces, keys) {
    const listed = new Set(keys);
    // Fires whose edge is drawn again.
    const dirty = new Set();
    /** Per fill set: the fills removed, and those to draw. */
    const edits = new Map();
    const editOf = (chunk) => {
      let edit = edits.get(chunk);
      if (!edit) {
        edit = { removed: [], drawn: [] };
        edits.set(chunk, edit);
      }
      return edit;
    };
    // The fill sets a fire's removed pieces left: a new piece of the fire goes
    // back into one, so that set swaps the old fill for the new in one rebuild.
    // A set emptied would go at once, the fire unfilled until another set is
    // built.
    const left = new Map();
    let removed = 0;
    for (const [key, part] of drawn) {
      if (listed.has(key)) continue;
      drawn.delete(key);
      removed += 1;
      dirty.add(part.fireId);
      const { chunk } = part;
      if (!chunk) continue;
      chunk.pieces.delete(key);
      chunk.vertices -= part.vertices;
      editOf(chunk).removed.push(...part.fills);
      if (!left.has(part.fireId)) left.set(part.fireId, []);
      left.get(part.fireId).push(chunk);
    }
    const fresh = [];
    let total = 0;
    for (const chunk of chunks) total += chunk.vertices;
    for (const [index, piece] of pieces.entries()) {
      const key = keys[index];
      if (drawn.has(key)) continue;
      const base = `${PICK_PREFIX}${piece.fireId}:${encodeURIComponent(piece.id)}:`;
      const made = pieceParts(piece, base, counter());
      fresh.push({ key, part: made });
      total += made.vertices;
      dirty.add(piece.fireId);
    }
    const room = Math.max(FILL_MIN_VERTICES, total / FILL_SHARE);
    for (const { key, part } of fresh) {
      drawn.set(key, part);
      if (!part.fills.length) continue;
      let chunk = left.get(part.fireId)?.shift();
      if (!chunk) {
        chunk = chunks.at(-1);
        if (!chunk || chunk.vertices >= room) {
          chunk = { set: null, vertices: 0, pieces: new Map() };
          chunks.push(chunk);
        }
      }
      part.chunk = chunk;
      chunk.pieces.set(key, part);
      chunk.vertices += part.vertices;
      editOf(chunk).drawn.push(...part.fills);
    }
    // A fill set left with nothing goes.
    chunks = chunks.filter((chunk) => {
      if (chunk.pieces.size) return true;
      chunk.set?.dispose();
      edits.delete(chunk);
      return false;
    });
    for (const chunk of chunks) chunk.set ??= makeSet('fills');
    for (const [chunk, edit] of edits) {
      if (edit.removed.length && edit.drawn.length)
        // Removes and upserts may each rebuild the set: one set does both.
        chunk.set.set([...chunk.pieces.values()].flatMap(({ fills }) => fills));
      else if (edit.removed.length)
        chunk.set.remove(edit.removed.map(({ id }) => id));
      else chunk.set.upsert(edit.drawn);
    }
    if (dirty.size) drawEdges(dirty, keys);
    return { added: fresh.length, removed };
  }

  /** Draw the edges of the `dirty` fires again, in their groups' sets. */
  function drawEdges(dirty, keys) {
    const byFire = partsByFire(
      keys
        .map((key) => drawn.get(key))
        .filter(({ fireId }) => dirty.has(fireId)),
    );
    const touched = new Set();
    const placing = [];
    for (const fireId of dirty) {
      const group = groupOf.get(fireId);
      const was = edges.get(fireId);
      const list = byFire.get(fireId);
      if (!list) {
        if (group) {
          group.vertices -= was.vertices;
          group.fires.delete(fireId);
          groupOf.delete(fireId);
          touched.add(group);
        }
        edges.delete(fireId);
        continue;
      }
      const edge = fireEdge(list, counter());
      edges.set(fireId, edge);
      if (group) {
        group.vertices += edge.vertices - was.vertices;
        touched.add(group);
      } else placing.push(fireId);
    }
    let total = 0;
    for (const { vertices } of edges.values()) total += vertices;
    const room = Math.max(LINE_MIN_VERTICES, total / LINE_SHARE);
    // A group grown past its room lets its changed fires go, to be placed
    // again: a group made while its fires were small splits as they grow.
    for (const group of touched)
      for (const fireId of dirty) {
        if (group.vertices <= room || group.fires.size < 2) break;
        if (groupOf.get(fireId) !== group) continue;
        group.fires.delete(fireId);
        group.vertices -= edges.get(fireId).vertices;
        groupOf.delete(fireId);
        placing.push(fireId);
      }
    for (const fireId of placing) {
      const need = edges.get(fireId).vertices;
      let group = null;
      for (const other of groups)
        if (
          other.vertices + need <= room &&
          (!group || other.vertices < group.vertices)
        )
          group = other;
      if (!group) {
        group = { fires: new Set(), vertices: 0, halos: null, lines: null };
        groups.push(group);
      }
      group.fires.add(fireId);
      group.vertices += need;
      groupOf.set(fireId, group);
      touched.add(group);
    }
    // A group left with no fire goes with its sets.
    for (const group of touched)
      if (group.fires.size) writeGroup(group);
      else for (const kind of EDGE_KINDS) group[kind]?.dispose();
    groups = groups.filter((group) => group.fires.size);
  }

  /**
   * A flame marker at each fire's card anchor (`fires`, by id), sized by
   * its acres, shown from `PERIMETER_MARKER_FROM_M` out; written only when
   * a fire, its marker size or its anchor changed.
   */
  function drawMarkers(fires) {
    const items = [];
    const key = [];
    for (const fire of fires.values()) {
      const size = perimeterMarkerSize(fire.acres);
      const { lon, lat } = fire.anchor;
      key.push(`${fire.id}\n${size[0]}\n${lon}\n${lat}`);
      items.push({
        id: `${PICK_PREFIX}${fire.id}:marker`,
        meta: { fireId: fire.id },
        pos: fromDegrees(lon, lat),
        height: 'absolute',
        image: { svg: FLAME_SVG },
        size,
        anchor: 'bottom',
        displayRange: [PERIMETER_MARKER_FROM_M, Infinity],
        disableDepthTest: Infinity,
      });
    }
    const joined = key.join('\n\n');
    if (joined === markersKey) return;
    markersKey = joined;
    markers ??= draw.icons({
      id: `${prefix}:${count++}:markers`,
      show: show(),
      horizonCull: true,
      drawOrder: spriteDrawOrder('fire-perimeters'),
    });
    markers.set(items);
  }

  return {
    drawAll,
    drawChanges,
    drawMarkers,
    eachSet,
    /** Let go of every set, the markers too. */
    dispose() {
      dropPerimeters();
      markers?.dispose();
      markers = null;
      markersKey = null;
    },
    dropPerimeters,
  };
}
