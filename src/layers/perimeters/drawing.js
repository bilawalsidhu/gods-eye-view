/**
 * The Fire Perimeters layer's draw sets: each fire one translucent ember fill,
 * its outer edge a crisp ember-orange line over a soft deep-crimson glow, and
 * a compact FIRMS-style radial ember glow from afar.
 */
import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { clampOpacity, dimColor } from '../sceneOpacity.js';
import { msg } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { outerEdges } from './edges.js';

const BURNED_COLOR = '#ff5a1f';

/** The legend's one row: the burned area, in the fill's colour. */
export const PERIMETER_LEGEND = Object.freeze({
  color: BURNED_COLOR,
  label: msg('Burned area'),
});

/** Every piece's fill: translucent burn wash so terrain stays legible underneath. */
export const PERIMETER_FILL = hexColor(BURNED_COLOR, 0.34);
/** Every fire's outer edge, and a subtle warm ember-red halo under it (no heavy dark outline). */
export const PERIMETER_EDGE = Object.freeze({
  widthPx: 1.4,
  style: { kind: 'solid', color: hexColor('#ff6e30', 0.84) },
});
export const PERIMETER_HALO = Object.freeze({
  widthPx: 2.6,
  style: { kind: 'solid', color: hexColor('#d2401f', 0.22) },
});

/**
 * Draw order of each kind of set: halos over fills, edges over halos, so
 * every fire's edge draws over every fill (draw.d.ts `SetSpec.drawOrder`).
 */
const PERIMETER_DRAW_ORDER = Object.freeze({
  fills: 0,
  halos: 1,
  lines: 2,
});

/**
 * An edge look (`{widthPx, style}`, as PERIMETER_EDGE and PERIMETER_HALO) with
 * its colour at `fraction` of the layer's opacity.
 */
const dimLook = (look, fraction) => ({
  widthPx: look.widthPx,
  style: { ...look.style, color: dimColor(look.style.color, fraction) },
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
 * Where sets say when they are drawn (`setDrawn`), a revised fire's new
 * piece goes back into its old set if it has room or holds nothing else.
 * A set the fire left keeps its old fills until every set that took its
 * new ones says `drawn`, unless that set alone took them.
 */
const FILL_SHARE = 16;
const FILL_MIN_VERTICES = 6000;
/**
 * Edges are kept in groups of whole fires, as a fire's edge changes as a
 * whole when it grows: a new fire joins the smallest group with room for
 * its edge (a `LINE_SHARE`th of all the edge vertices, at least
 * `LINE_MIN_VERTICES`), else starts one. A change to one fire writes only
 * its group's edge sets. A group grown past that room lets the changed
 * fires in it go, and they join groups again by the same rule; where sets
 * say when they are drawn (`setDrawn`), the group they left keeps drawing
 * their old edges until their new group's sets say `drawn`. The group
 * is written meanwhile only when it changes otherwise.
 */
const LINE_SHARE = 8;
export const LINE_MIN_VERTICES = 6000;

/**
 * Compact FIRMS-style thermal ember marker sizes (CSS px, square): log-scaled
 * gently from 12 px (small fires) up to 26 px (megafires), matching the scale
 * and restraint of Active Fires' individual detection glows.
 */
const MARKER_PX = Object.freeze({ min: 12, max: 26, unknown: 14 });
/**
 * Floor and ceiling eye distances (metres) where a fire's far-zoom ember
 * indicator has fully handed off to its mapped 1:1 perimeter polygon.
 */
export const PERIMETER_MARKER_FLOOR_M = 40_000;
export const PERIMETER_MARKER_CEIL_M = 1_500_000;
/**
 * Eye distance multiplier against `sqrt(acres)` where a fire's 1:1 perimeter
 * polygon spans cleanly on screen and takes over from the far-zoom ember glow.
 */
const PERIMETER_MARKER_HANDOFF_FACTOR = 2700;
/**
 * Dissolve band multiplier (`far = 3 * near`). Both Cesium and WorldFX ease
 * NearFar curves by `t^0.2`, so a 3× band dissolves smoothly into the polygon.
 */
const PERIMETER_MARKER_FADE_MULT = 3;
/**
 * Orbital restraint: past regional altitude, embers shrink gently to 0.58× so
 * globe and continental views stay light and clean instead of crowding the map.
 */
export const PERIMETER_MARKER_SCALE_BY_DISTANCE = Object.freeze({
  near: 1_500_000,
  nearValue: 1,
  far: 18_000_000,
  farValue: 0.58,
});
/** Minimum click target in CSS pixels so compact embers stay easy to select. */
export const PERIMETER_MARKER_PICK_PROXY = Object.freeze({
  size: Object.freeze([24, 24]),
});
/** Name labels show between these eye distances, metres. */
export const PERIMETER_LABEL_RANGE_M = Object.freeze([80_000, 1_200_000]);

/**
 * Single shared FIRMS-style radial ember glow (1 atlas slot, 128 px square):
 * warm near-white incandescent centre fading through `FRP_RAMP` flame orange
 * and ember red to transparent — matching Active Fires' individual detection
 * glow sprites with zero hard outlines or cartoon strokes.
 */
const PERIMETER_MARKER_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">` +
  `<defs><radialGradient id="e" cx="64" cy="64" r="64" gradientUnits="userSpaceOnUse">` +
  `<stop offset="0" stop-color="#fff9e2" stop-opacity="0.96"/>` +
  `<stop offset="0.18" stop-color="#fdc84a" stop-opacity="0.92"/>` +
  `<stop offset="0.34" stop-color="#f06a28" stop-opacity="0.82"/>` +
  `<stop offset="0.56" stop-color="#d2401f" stop-opacity="0.38"/>` +
  `<stop offset="0.78" stop-color="#9e2a1b" stop-opacity="0.12"/>` +
  `<stop offset="1" stop-color="#9e2a1b" stop-opacity="0"/>` +
  `</radialGradient></defs>` +
  `<circle cx="64" cy="64" r="64" fill="url(#e)"/>` +
  `</svg>`;

const PICK_PREFIX = 'fire-perimeter:';

const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));
const validLine = (line, min) =>
  Array.isArray(line) &&
  line.length >= min &&
  line.every(
    (point) =>
      Array.isArray(point) &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]) &&
      point[0] >= -180 &&
      point[0] <= 180 &&
      point[1] >= -90 &&
      point[1] <= 90,
  );

/**
 * A fire's far-zoom ember quad size for its `acres`, CSS pixels: square `[px, px]`.
 */
export function perimeterMarkerSize(acres) {
  let px = MARKER_PX.unknown;
  if (Number.isFinite(acres) && acres > 0) {
    const { min, max } = MARKER_PX;
    const t = Math.min(1, Math.max(0, (Math.log10(acres) - 2) / 4));
    px = Math.round(min + (max - min) * t);
  }
  return [px, px];
}

/**
 * Eye distance (metres) at which a fire's far-zoom ember indicator finishes
 * handing off to its mapped 1:1 perimeter polygon, quantised to 1 km and
 * clamped to `[FLOOR, CEIL]`.
 */
export function perimeterMarkerHandoffM(acres) {
  if (!(Number.isFinite(acres) && acres > 0)) return PERIMETER_MARKER_FLOOR_M;
  const rawKm = Math.round(
    (PERIMETER_MARKER_HANDOFF_FACTOR * Math.sqrt(acres)) / 1000,
  );
  return Math.min(
    PERIMETER_MARKER_CEIL_M,
    Math.max(PERIMETER_MARKER_FLOOR_M, rawKm * 1000),
  );
}

/**
 * Vertical clearance (CSS px) for a fire's `"name · acres"` label above its
 * centred ember marker.
 */
export function perimeterLabelGapPx(acres) {
  const [px] = perimeterMarkerSize(acres);
  return Math.ceil(px * 0.38) + 6;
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
 * starting `prefix`. `show()` says whether new sets show; `gpuMarkers`,
 * whether the renderer's moving-icon path takes the markers; `setDrawn`,
 * whether its shape and line sets say `drawn` (draw.d.ts `DrawnSet`).
 */
export function createPerimeterDrawing({
  draw,
  prefix,
  show,
  gpuMarkers = false,
  setDrawn = false,
}) {
  let count = 0;
  /**
   * Fill sets, oldest first: `{set, vertices, pieces, held}`, the vertices
   * they hold, their pieces by key, and the old fills they keep for a
   * hand-off (not counted in `vertices`).
   */
  let chunks = [];
  /**
   * Edge groups, oldest first: `{fires, vertices, halos, lines, held}`, the
   * fires' ids, the edge vertices they hold, their two sets, and the old
   * edges they keep for a hand-off (`{fireId, edge}`, not counted in
   * `vertices`).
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
  /** Fires that currently have at least one drawn fill or outline. */
  const drawnFires = new Set();
  let markers = null;
  let markersKey = null;
  /**
   * Hand-offs under way (`setDrawn`): `{holder, items, waits, offs, done}`,
   * the fill set or edge group that keeps `items` (in its `held`) until
   * every set in `waits` says `drawn`.
   */
  let handoffs = [];
  /** Fill sets left with nothing, drawing for a hand-off. */
  const parkedChunks = new Set();
  /** `drawAll` or `drawChanges`: which drew the sets; null after a throw. */
  let mode = null;
  /**
   * The layer-panel opacity: what the items made from now on are drawn in, and
   * `colors` the colours made at it (null once it moves).
   */
  let opacity = 1;
  let colors = null;

  /** The fill and the two edge looks at `opacity`. */
  function colorsAt() {
    colors ??= {
      fill: dimColor(PERIMETER_FILL, opacity),
      halo: dimLook(PERIMETER_HALO, opacity),
      line: dimLook(PERIMETER_EDGE, opacity),
    };
    return colors;
  }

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
      fill: colorsAt().fill,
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
    const { halo, line: edgeLook } = colorsAt();
    let vertices = 0;
    for (const [index, part] of list.entries()) {
      const meta = { fireId: part.fireId };
      for (const run of runs[index]) {
        const positions = run.map(([lon, lat]) => fromDegrees(lon, lat));
        vertices += positions.length;
        for (const [into, look, kind] of [
          [halos, halo, 'halo:'],
          [lines, edgeLook, 'line:'],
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

  /**
   * Write a group's two edge sets from its fires' edges and the old ones it
   * holds; a fire drawn here again replaces its old edge in the same write.
   */
  function writeGroup(group) {
    group.held = group.held.filter(({ fireId }) => !group.fires.has(fireId));
    for (const kind of EDGE_KINDS) {
      const items = [];
      for (const fire of group.fires) items.push(...edges.get(fire)[kind]);
      for (const { edge } of group.held) items.push(...edge[kind]);
      if (!items.length && !group[kind]) continue;
      group[kind] ??= makeSet(kind);
      group[kind].set(items);
    }
  }

  /** Every fill and edge set. */
  function eachPerimeterSet(fn) {
    for (const chunk of [...chunks, ...parkedChunks])
      if (chunk.set) fn(chunk.set);
    for (const group of groups)
      for (const kind of EDGE_KINDS) if (group[kind]) fn(group[kind]);
  }

  /**
   * A chunk's fills: the whole set `drawAll` wrote (`fills`), its pieces', and
   * those it keeps for a hand-off.
   */
  const fillsOf = (chunk) => [
    ...(chunk.fills ?? []),
    ...[...chunk.pieces.values()].flatMap(({ fills }) => fills),
    ...chunk.held,
  ];

  /**
   * `holder` keeps drawing `items` until every set of `sets` says `drawn`
   * (or is disposed): then `done(handoff)`.
   */
  function handOff(holder, items, sets, done) {
    const handoff = { holder, items, waits: new Set(sets), offs: [], done };
    if (!handoff.waits.size) return done(handoff);
    handoffs.push(handoff);
    for (const set of handoff.waits)
      handoff.offs.push(
        set.on('drawn', () => {
          handoff.waits.delete(set);
          if (!handoff.waits.size) endHandoff(handoff);
        }),
      );
  }

  function endHandoff(handoff) {
    const at = handoffs.indexOf(handoff);
    if (at < 0) return;
    handoffs.splice(at, 1);
    for (const off of handoff.offs) off();
    handoff.done(handoff);
  }

  /** Dispose `set`: hand-offs waiting on it wait no more. */
  function disposeSet(set) {
    set.dispose();
    for (const handoff of [...handoffs])
      if (handoff.waits.delete(set) && !handoff.waits.size) endHandoff(handoff);
  }

  /** A hand-off of old fills ended: the chunk lets go of those it holds. */
  function fillsHandedOff({ holder: chunk, items }) {
    const going = chunk.held.filter((fill) => items.includes(fill));
    chunk.held = chunk.held.filter((fill) => !items.includes(fill));
    if (parkedChunks.has(chunk)) {
      if (chunk.held.length) return;
      parkedChunks.delete(chunk);
      disposeSet(chunk.set);
    } else if (going.length) chunk.set.remove(going.map(({ id }) => id));
  }

  /** A hand-off of old edges ended: the group is written without them. */
  function edgesHandedOff({ holder: group, items }) {
    const before = group.held.length;
    group.held = group.held.filter((entry) => !items.includes(entry));
    if (group.fires.size || group.held.length) {
      if (group.held.length !== before) writeGroup(group);
      return;
    }
    groups = groups.filter((other) => other !== group);
    for (const kind of EDGE_KINDS) if (group[kind]) disposeSet(group[kind]);
  }

  function eachSet(fn) {
    eachPerimeterSet(fn);
    if (markers) fn(markers);
  }

  /**
   * Drawn by `next` (`drawAll` or `drawChanges`): the sets the other drew
   * go first. Unset until the draw ends, so one cut short starts over.
   */
  function enter(next) {
    if (mode !== next) dropPerimeters();
    mode = null;
  }

  /** Let go of every perimeter set (the markers stay). */
  function dropPerimeters() {
    for (const { offs } of handoffs) for (const off of offs) off();
    handoffs = [];
    eachPerimeterSet((set) => set.dispose());
    parkedChunks.clear();
    mode = null;
    chunks = [];
    groups = [];
    groupOf.clear();
    edges.clear();
    drawn.clear();
    drawnFires.clear();
  }

  /**
   * Every piece drawn again into one set of each kind (the same sets each
   * time, so the last picture draws until the new one is ready), its items
   * named `fire-perimeter:<fire>:<n>`, `…:<fire>:line:<n>` and
   * `…:<fire>:halo:<n>`.
   */
  function drawAll(pieces) {
    enter('all');
    const nextId = counter();
    const parts = pieces.map((piece) =>
      pieceParts(piece, `${PICK_PREFIX}${piece.fireId}:`, nextId),
    );
    drawnFires.clear();
    for (const part of parts)
      if (part.fills.length || part.outline.length) drawnFires.add(part.fireId);
    if (!chunks.length)
      chunks.push({
        set: makeSet('fills'),
        vertices: 0,
        pieces: new Map(),
        held: [],
      });
    chunks[0].fills = parts.flatMap(({ fills }) => fills);
    chunks[0].set.set(chunks[0].fills);
    if (!groups.length)
      groups.push({
        fires: new Set(),
        vertices: 0,
        halos: null,
        lines: null,
        held: [],
      });
    const [group] = groups;
    group.fires.clear();
    edges.clear();
    for (const [fireId, list] of partsByFire(parts)) {
      edges.set(fireId, fireEdge(list, nextId));
      group.fires.add(fireId);
    }
    writeGroup(group);
    mode = 'all';
  }

  /**
   * Only what changed since the last draw, by piece key (`keys`, one a
   * piece): a fill gone is removed, a new one goes into a fill set (see
   * `FILL_SHARE`), and a fire with a piece added or gone has its edge drawn
   * again, in its group's sets only (see `LINE_SHARE`). Items are named
   * `fire-perimeter:<fire>:<piece>:<n>` (fills), `…:line:<n>` and
   * `…:halo:<n>`, `<piece>` URI-encoded. Hand-offs still under way from
   * earlier calls go on. Returns the pieces added and removed.
   */
  function drawChanges(pieces, keys) {
    enter('changes');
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
    // Without `setDrawn`, a set emptied goes at once, the fire unfilled until
    // another set is built.
    const left = new Map();
    // The fills removed, `{chunk, fireId, fills}`.
    const gone = [];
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
      gone.push({ chunk, fireId: part.fireId, fills: part.fills });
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
    // The fill sets each fire's new pieces went into.
    const took = new Map();
    for (const { key, part } of fresh) {
      drawn.set(key, part);
      if (!part.fills.length) continue;
      let chunk = left.get(part.fireId)?.shift();
      // With hand-offs, only into a set with room for it (or with nothing
      // else): the set the fire leaves keeps its old fill meanwhile.
      if (
        setDrawn &&
        chunk?.pieces.size &&
        chunk.vertices + part.vertices > room
      )
        chunk = null;
      if (!chunk) {
        chunk = chunks.at(-1);
        if (!chunk || chunk.vertices >= room) {
          chunk = { set: null, vertices: 0, pieces: new Map(), held: [] };
          chunks.push(chunk);
        }
      }
      part.chunk = chunk;
      chunk.pieces.set(key, part);
      chunk.vertices += part.vertices;
      editOf(chunk).drawn.push(...part.fills);
      if (!took.has(part.fireId)) took.set(part.fireId, new Set());
      took.get(part.fireId).add(chunk);
    }
    // With hand-offs, a set a fire left keeps its old fills until every set
    // that took its new ones says `drawn`, unless it alone took them and
    // swaps the two in one write; one hand-off a set.
    const keeping = new Map();
    for (const { chunk, fireId, fills } of gone) {
      const into = took.get(fireId);
      if (setDrawn && into && !(into.size === 1 && into.has(chunk))) {
        chunk.held.push(...fills);
        let keep = keeping.get(chunk);
        if (!keep) keeping.set(chunk, (keep = { fills: [], into: new Set() }));
        keep.fills.push(...fills);
        for (const other of into) keep.into.add(other);
      } else editOf(chunk).removed.push(...fills);
    }
    // A fill set left with nothing goes, or draws on for a hand-off.
    chunks = chunks.filter((chunk) => {
      if (chunk.pieces.size) return true;
      if (chunk.held.length) parkedChunks.add(chunk);
      else {
        if (chunk.set) disposeSet(chunk.set);
        edits.delete(chunk);
      }
      return false;
    });
    for (const chunk of chunks) chunk.set ??= makeSet('fills');
    for (const [chunk, edit] of edits) {
      // A piece drawn again replaces its old fill held here.
      if (edit.drawn.length && chunk.held.length) {
        const ids = new Set(edit.drawn.map(({ id }) => id));
        chunk.held = chunk.held.filter(({ id }) => !ids.has(id));
      }
      if (edit.removed.length && edit.drawn.length)
        // Removes and upserts may each rebuild the set: one set does both.
        chunk.set.set(fillsOf(chunk));
      else if (edit.removed.length)
        chunk.set.remove(edit.removed.map(({ id }) => id));
      else if (edit.drawn.length) chunk.set.upsert(edit.drawn);
    }
    for (const [chunk, { fills, into }] of keeping)
      handOff(
        chunk,
        fills,
        [...into].map((other) => other.set),
        fillsHandedOff,
      );
    if (dirty.size) drawEdges(dirty, keys);
    drawnFires.clear();
    for (const part of drawn.values())
      if (part.fills.length || part.outline.length) drawnFires.add(part.fireId);
    mode = 'changes';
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
    // Groups that lost a fire gone, or took one.
    const changed = new Set();
    const placing = [];
    // Each grouped fire's edge as drawn before.
    const old = new Map();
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
          changed.add(group);
        }
        edges.delete(fireId);
        continue;
      }
      const edge = fireEdge(list, counter());
      edges.set(fireId, edge);
      if (group) {
        group.vertices += edge.vertices - was.vertices;
        touched.add(group);
        old.set(fireId, was);
      } else placing.push(fireId);
    }
    let total = 0;
    for (const { vertices } of edges.values()) total += vertices;
    const room = Math.max(LINE_MIN_VERTICES, total / LINE_SHARE);
    // The group each fire moved out of left.
    const movedFrom = new Map();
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
        movedFrom.set(fireId, group);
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
        group = {
          fires: new Set(),
          vertices: 0,
          halos: null,
          lines: null,
          held: [],
        };
        groups.push(group);
      }
      group.fires.add(fireId);
      group.vertices += need;
      groupOf.set(fireId, group);
      touched.add(group);
      changed.add(group);
    }
    // With hand-offs, a group a fire moved out of keeps drawing its old edge
    // until the sets of the group it joined say `drawn`; one hand-off a group.
    const keeping = new Map();
    if (setDrawn)
      for (const [fireId, source] of movedFrom) {
        const target = groupOf.get(fireId);
        if (target === source) continue;
        const entry = { fireId, edge: old.get(fireId) };
        source.held.push(entry);
        let keep = keeping.get(source);
        if (!keep)
          keeping.set(source, (keep = { entries: [], into: new Set() }));
        keep.entries.push(entry);
        keep.into.add(target);
      }
    // A group whose only change is fires gone out of it, their old edges
    // held, draws that already; a group left with nothing goes.
    for (const group of touched)
      if (group.fires.size || group.held.length) {
        if (
          !keeping.has(group) ||
          changed.has(group) ||
          [...group.fires].some((fireId) => dirty.has(fireId))
        )
          writeGroup(group);
      } else
        for (const kind of EDGE_KINDS) if (group[kind]) disposeSet(group[kind]);
    groups = groups.filter((group) => group.fires.size || group.held.length);
    for (const [source, { entries, into }] of keeping)
      handOff(
        source,
        entries,
        [...into].flatMap((group) =>
          EDGE_KINDS.map((kind) => group[kind]).filter(Boolean),
        ),
        edgesHandedOff,
      );
  }

  /**
   * Compact FIRMS-style ember glow at each fire's card anchor (`fires`, by id):
   * 1 shared GPU icon slot, 1 draw call, shrinking gently at orbital distances
   * and dissolving smoothly over `3 × handoffM` into the 1:1 perimeter polygon.
   * Written only when a fire, its size, its handoff distance, or anchor changed.
   */
  function drawMarkers(fires) {
    const ordered = [...fires.values()].sort(
      (a, b) => (Number(b.acres) || 0) - (Number(a.acres) || 0),
    );
    const items = [];
    const key = [];
    for (const fire of ordered) {
      const size = perimeterMarkerSize(fire.acres);
      const handoffM = drawnFires.has(fire.id)
        ? perimeterMarkerHandoffM(fire.acres)
        : PERIMETER_MARKER_FLOOR_M;
      const { lon, lat } = fire.anchor;
      key.push(`${fire.id}\n${size[0]}\n${handoffM}\n${lon}\n${lat}`);
      items.push({
        id: `${PICK_PREFIX}${fire.id}:marker`,
        meta: { fireId: fire.id },
        pos: fromDegrees(lon, lat),
        height: 'absolute',
        image: { svg: PERIMETER_MARKER_SVG },
        size,
        anchor: 'center',
        displayRange: [handoffM, Infinity],
        fadeByDistance: {
          near: handoffM,
          nearValue: 0,
          far: Math.round(handoffM * PERIMETER_MARKER_FADE_MULT),
          farValue: 1,
        },
        scaleByDistance: PERIMETER_MARKER_SCALE_BY_DISTANCE,
        disableDepthTest: Infinity,
        // GPU icons carry both the hold motion (so `drawOrder` keeps them
        // under aircraft) and the larger click target; WebGL 1 billboards
        // omit both so Cesium never routes them onto the WebGL-1-rejected path.
        ...(gpuMarkers
          ? {
              pickProxy: PERIMETER_MARKER_PICK_PROXY,
              motion: { kind: 'hold' },
            }
          : {}),
      });
    }
    const joined = key.join('\n\n');
    if (joined === markersKey) return;
    markers ??= draw.icons({
      id: `${prefix}:${count++}:markers`,
      show: show(),
      horizonCull: true,
      drawOrder: spriteDrawOrder('fire-perimeters'),
    });
    markers.set(items);
    markersKey = joined;
  }

  /**
   * Draw what is already drawn at the slider's opacity: each fill, edge and
   * halo is given the colour this layer draws it in at `opacity` and its set
   * is written again, so a repeated move is exact. A move before the first
   * draw has nothing to repaint: `colorsAt` dims the next one.
   */
  function paintOpacity() {
    const { fill, halo, line } = colorsAt();
    const recolour = (edge) => {
      for (const item of edge.lines) item.style = line.style;
      for (const item of edge.halos) item.style = halo.style;
    };
    for (const part of drawn.values())
      for (const item of part.fills) item.fill = fill;
    for (const edge of edges.values()) recolour(edge);
    for (const chunk of [...chunks, ...parkedChunks]) {
      for (const item of chunk.fills ?? []) item.fill = fill;
      for (const item of chunk.held) item.fill = fill;
      chunk.set?.set(fillsOf(chunk));
    }
    for (const group of groups) {
      for (const { edge } of group.held) recolour(edge);
      writeGroup(group);
    }
  }

  return {
    drawAll,
    drawChanges,
    drawMarkers,
    eachSet,
    /** Dim the fills, edges and halos by `fraction`; 1 is as drawn. */
    setOpacity(fraction) {
      const next = clampOpacity(fraction);
      if (next === opacity) return;
      opacity = next;
      colors = null;
      paintOpacity();
    },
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
