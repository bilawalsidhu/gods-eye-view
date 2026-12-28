import { passesImageryFilter } from './filter.js';
import { STREET_LEVEL_SET_PREFIX } from './policy.js';
import { groundUnderCamera, viewFocus, visibleBbox } from './view.js';
import {
  tileBounds,
  tilesForBbox,
  wrapLon,
  zoomForHeight,
} from './tileMath.js';
import { msg } from '../../i18n/index.js';
import { fromDegrees, fromDegreesInto } from '../../geo/ellipsoid.js';
import { Vec3 } from '../../geo/vector.js';
import { nearestOnSegment } from '../../geoDistance.js';
import { approxDistanceM } from '../../data/approxDistance.js';
import { linePointInRect } from '../../data/contextGeometry.js';
import { cssColor } from '../../render/color.js';
import {
  drawCapabilitiesOf,
  findCamera,
  findDraw,
} from '../../render/rendererOf.js';

/** Ground point on the picked line part nearest the pointer. */
export function nearestOnLinePart(point, coordinates) {
  if (!point || !coordinates?.length) return point;
  const xScale = 111320 * Math.cos((point.lat * Math.PI) / 180);
  let best = point;
  let distance = Infinity;
  for (let i = 1; i < coordinates.length; i++) {
    const candidate = nearestOnSegment(
      point,
      coordinates[i - 1],
      coordinates[i],
      xScale,
      111_320,
    );
    const metres = approxDistanceM(point, candidate);
    if (metres < distance) {
      best = candidate;
      distance = metres;
    }
  }
  return best;
}

/** Line parts per draw set: smaller batches build, and show, sooner. */
const SEQUENCE_PRIMITIVE_BATCH = 120;

/** Photo dots stand this far over their ground-floor cell, metres. */
const PHOTO_LIFT_M = 1.5;
/** A dot is moved only when its ground changed by more than this, metres. */
const PHOTO_HEIGHT_EPSILON_M = 0.25;

/** Line sets made so far, so every set id is new. */
let lineSets = 0;

/**
 * Whether tile `outer` holds tile `inner` (the same tile, or one of its
 * descendants).
 */
function tileHolds(outer, inner) {
  if (inner.z < outer.z) return false;
  const scale = 2 ** (inner.z - outer.z);
  return (
    Math.floor(inner.x / scale) === outer.x &&
    Math.floor(inner.y / scale) === outer.y
  );
}

/**
 * Whether `tiles` cover all of tile `piece`: one of them holds it, or its
 * four children are each covered.
 */
function tilesCover(piece, tiles) {
  if (tiles.some((tile) => tileHolds(tile, piece))) return true;
  if (!tiles.some((tile) => tile.z > piece.z && tileHolds(piece, tile)))
    return false;
  const z = piece.z + 1;
  for (let dx = 0; dx < 2; dx++)
    for (let dy = 0; dy < 2; dy++)
      if (!tilesCover({ x: piece.x * 2 + dx, y: piece.y * 2 + dy, z }, tiles))
        return false;
  return true;
}

/**
 * How far east or west (degrees) `lon` lies outside `[west, east]`, across
 * the date line where that is nearer; 0 inside.
 */
function lonGap(lon, west, east) {
  const fromWest = (((lon - west) % 360) + 360) % 360;
  const width = east - west;
  if (fromWest <= width) return 0;
  return Math.min(fromWest - width, 360 - fromWest);
}

/** Hint above the street-zoom ceiling, where no coverage is drawn. */
export const ZOOM_IN_HINT = msg('Zoom in to see street-level coverage');
/** The coverage label's action where a line click opens its nearest photo (KartaView, Panoramax). */
export const LINE_CLICK_HINT = 'click a line for its nearest photo';
/** Hint when no ground is in view within range (looking at the sky). */
const NO_GROUND_HINT = msg(
  'Point the camera at the ground for street-level coverage',
);

/** Sequence id for a line's pick id (`<prefix><id>`), else null. */
export function sequenceIdFromPick(pickId, prefix) {
  if (typeof pickId !== 'string' || !prefix || !pickId.startsWith(prefix))
    return null;
  return pickId.slice(prefix.length) || null;
}

/**
 * A provider's coverage bookkeeping, before the first refresh. A provider
 * with a key waits for its status (`blocked: 'status'`); a keyless one
 * draws at once.
 */
export function freshCoverage({ keyless = false } = {}) {
  return {
    zoom: null,
    tooHigh: false,
    /** Current zoom's tiles by `z/x/y` key. */
    tiles: new Map(),
    /**
     * Tiles no longer wanted (an earlier zoom's) by key, still drawn until
     * the lines on screen of newer tiles cover what they cover in the view,
     * so the lines never blank in between (`pruneOutgoing`).
     */
    outgoing: new Map(),
    /** The tiles the last refresh wanted, `{x, y, z}`. */
    wanted: [],
    /**
     * The selected sequence drawn over the coverage: `{set, sequenceId}`,
     * the tiles drawing that sequence's lines hidden; or null.
     */
    highlight: null,
    /** Tile key → its request's controller; any entry means LOADING. */
    pending: new Map(),
    lastError: null,
    /** Tile key → failure text of a wanted tile whose last read failed. */
    failed: new Map(),
    /**
     * Why tile requests are paused, or null: 'status' until the key status
     * answers, 'no-key', 'rejected' (until the provider goes off) or
     * 'rate-limited' (until `blockTimer` fires).
     */
    blocked: keyless ? null : 'status',
    blockTimer: null,
    debounceTimer: null,
    removeCameraListener: null,
    hint: '',
  };
}

/**
 * ECEF positions of a part's `[lon, lat]` points, x, y and z for each point
 * in one array (the draw port's flat positions); null for a part that cannot
 * be drawn. A point object each held twice the memory for a city's lines.
 */
function partPositions(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const positions = new Float64Array(coordinates.length * 3);
  for (let i = 0; i < coordinates.length; i++) {
    const [lon, lat] = coordinates[i] ?? [];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    fromDegreesInto(lon, lat, 0, partPoint);
    positions[i * 3] = partPoint.x;
    positions[i * 3 + 1] = partPoint.y;
    positions[i * 3 + 2] = partPoint.z;
  }
  return positions;
}
/** `partPositions`' point, written into and copied out. */
const partPoint = new Vec3();

/**
 * Draped line items for sequences' parts, on terrain and 3D tiles (Google
 * 3D) alike. Every part picks its sequence (`meta.pick`, `<prefix><id>`);
 * its id is that, or with `#<n>` added where it is taken already.
 */
function lineItems(sequences, color, widthPx, prefix) {
  const style = { kind: 'solid', color };
  const taken = new Set();
  const unique = (pick) => {
    let id = pick;
    for (let n = 1; taken.has(id); n++) id = `${pick}#${n}`;
    taken.add(id);
    return id;
  };
  const items = [];
  for (const sequence of sequences) {
    const pick = `${prefix}${sequence.id}`;
    for (const coordinates of sequence.parts) {
      const positions = partPositions(coordinates);
      if (!positions) continue;
      items.push({
        id: unique(pick),
        positions,
        widthPx,
        mode: 'draped',
        clampTo: 'both',
        style,
        meta: { pick, sequenceId: sequence.id, coordinates },
      });
    }
  }
  return items;
}

/** A CSS colour at `alpha`; a colour it cannot read is passed on as it is. */
function withAlpha(css, alpha) {
  const color = cssColor(css);
  if (!color) return css;
  color[3] = alpha;
  return color;
}

function pointsOf(sequence) {
  let count = 0;
  for (const part of sequence.parts) count += part.length;
  return count;
}

/**
 * @typedef {object} LineCoverageTuning
 * @property {number} maxTiles            Tiles drawn at once.
 * @property {number} maxSequences        Lines drawn at once, over every tile.
 * @property {number} [maxPoints]         Line points drawn at once, over every tile (default: no limit).
 * @property {number} lineWidthPx
 * @property {number} moveDebounceMs      Camera rest before the tile set is recomputed.
 * @property {number} viewRangeMinM       Coverage reaches at least this far…
 * @property {number} viewRangePerHeight  …or camera height times this.
 * @property {boolean} [keepOrder]        Cap a tile's lines in the order decoded (default: newest first).
 * @property {number} [maxPhotos]         Photo dots drawn at once, over every tile (with `photos`).
 */

/**
 * The tile zoom a provider's `zoomFor` answered, or null. Providers written
 * before the core went slim return `{zoom, kind}`: its zoom is read, and an
 * `'overview'` level draws nothing, since nothing is drawn from orbit. Any
 * other answer that is not a whole zoom draws nothing too, rather than
 * asking for no tiles without a hint.
 * @param {unknown} level
 * @returns {number|null}
 */
export function coverageZoom(level) {
  const zoom =
    level && typeof level === 'object'
      ? level.kind === 'overview'
        ? null
        : level.zoom
      : level;
  return Number.isInteger(zoom) && zoom >= 0 ? zoom : null;
}

/**
 * Camera-driven sequence lines from any XYZ line-tile source, near the
 * ground only, draped on terrain and 3D tiles alike. Nothing is drawn from
 * orbit.
 *
 * @param {object} options
 * @param {object} options.state  Provider state: `context`, `services`, `viewer`, `coverage` (freshCoverage), `sequence`.
 * @param {(tile: {x: number, y: number, z: number}, init: {signal: AbortSignal}) => Promise<{sequences: Array<object>}>} options.fetchTile
 *   A decoded tile; sequences are `{id, parts, capturedAt, isPano}`. A
 *   rejection may carry `keyRequired`, `keyRejected` or `retryAfterSec`.
 * @param {ReadonlyArray<[number, number]>} [options.zooms]
 *   `[maxHeightM, zoom]` bands, read by `zoomForHeight` when `zoomFor` is not given.
 * @param {(heightM: number|null) => number|{zoom: number, kind?: string}|null} [options.zoomFor]
 *   Tile zoom for a camera height above ground; null draws nothing. The
 *   older `{zoom, kind}` shape is still read (see `coverageZoom`).
 * @param {{coverage: string, selected: string}} options.colors
 * @param {string} options.pickPrefix   Pick-id prefix of the lines.
 * @param {string} options.renderKey    Render-governor reason.
 * @param {LineCoverageTuning} options.tuning
 * @param {{keyRejected?: string, rateLimited: string, tooHigh?: string}} options.messages
 * @param {(sequence: object, filter: object) => boolean} [options.passes]  Whether the imagery filter keeps a line (or a photo).
 * @param {{pickId: (image: object) => string, pixelSize: number}} [options.photos]
 *   Draw a decoded tile's `images` (`{id, lon, lat, capturedAt, isPano}`)
 *   as dots in the coverage colour, each picking `pickId(image)`.
 */
export function createLineCoverage({
  state,
  fetchTile,
  zooms,
  zoomFor = (heightM) => zoomForHeight(heightM, zooms),
  colors,
  pickPrefix,
  renderKey,
  tuning,
  messages,
  passes = passesImageryFilter,
  photos = null,
}) {
  const { render } = state.services;
  const perTileSequenceCap = Math.floor(tuning.maxSequences / tuning.maxTiles);
  const perTilePhotoCap = Math.floor(
    (tuning.maxPhotos ?? Infinity) / tuning.maxTiles,
  );
  const perTilePointCap = tuning.maxPoints
    ? Math.floor(tuning.maxPoints / tuning.maxTiles)
    : Infinity;
  const firstFailure = () =>
    state.coverage.failed.values().next().value ?? null;
  /** Bumped whenever the drawn lines change, so a lookup can be reused. */
  let drawnVersion = 0;
  /**
   * Bumped by every zoom change: an outgoing tile keeps the count it was
   * let go at, so the newer of two outgoing tiles is the one let go later.
   */
  let zoomEpoch = 0;
  // Decoded sequences and their parts are immutable until their tile is
  // replaced. Bounds keep camera moves from rereading every drawn vertex.
  const nearbyChunks = new WeakMap();
  const viewPaths = new WeakMap();

  function chunksOf(sequence) {
    let chunks = nearbyChunks.get(sequence);
    if (chunks) return chunks;
    chunks = [];
    for (const part of sequence.parts) {
      for (let start = 0; start < part.length; start += 32) {
        const end = Math.min(start + 33, part.length);
        let west = Infinity;
        let east = -Infinity;
        let south = Infinity;
        let north = -Infinity;
        for (let i = start; i < end; i++) {
          const [lon, lat] = part[i];
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
          west = Math.min(west, lon);
          east = Math.max(east, lon);
          south = Math.min(south, lat);
          north = Math.max(north, lat);
        }
        chunks.push({ part, start, end, west, east, south, north });
      }
    }
    nearbyChunks.set(sequence, chunks);
    return chunks;
  }

  // A conservative lower bound for approxDistanceM's street-scale metric.
  // Use the smallest longitude scale anywhere in the chunk; wrapped
  // endpoint distances also cover lines crossing the antimeridian.
  function chunkDistanceSquared(point, chunk) {
    const { west, east, south, north } = chunk;
    const dy = Math.max(south - point.lat, point.lat - north, 0) * 111_320;
    const offset = (((point.lon - west) % 360) + 360) % 360;
    const dlon =
      offset <= east - west || east - west >= 180
        ? 0
        : Math.min(
            Math.abs(wrapLon(west - point.lon)),
            Math.abs(wrapLon(east - point.lon)),
          );
    const meanLatitude = Math.max(
      Math.abs((point.lat + south) / 2),
      Math.abs((point.lat + north) / 2),
    );
    const scale =
      meanLatitude < 90 ? Math.cos((meanLatitude * Math.PI) / 180) : 0;
    const dx = dlon * 111_320 * scale;
    // Leave a little rounding slack at the radius/best-distance boundary.
    return (dx * dx + dy * dy) * (1 - 1e-12);
  }

  function requestRender() {
    render?.governorRequestRender?.(renderKey);
  }

  /** A new line set; null without a renderer to draw on. */
  function newLineSet() {
    const draw = state.viewer ? findDraw(state.viewer) : null;
    return draw
      ? draw.lines({
          id: `${STREET_LEVEL_SET_PREFIX}${renderKey}:${++lineSets}`,
        })
      : null;
  }

  /** A new dot set; null without a renderer to draw on. */
  function newPointSet() {
    const draw = state.viewer ? findDraw(state.viewer) : null;
    return draw
      ? draw.points({
          id: `${STREET_LEVEL_SET_PREFIX}${renderKey}:photos:${++lineSets}`,
          clampTo: 'both',
        })
      : null;
  }

  /** Every tile drawn: the current zoom's, then any earlier zoom's still shown. */
  function drawnEntries() {
    return [
      ...state.coverage.tiles.values(),
      ...state.coverage.outgoing.values(),
    ];
  }

  function tileKey({ x, y, z }) {
    return `${z}/${x}/${y}`;
  }

  /** The imagery filter, resolved now: "since N days" moves with the clock. */
  function filter() {
    return state.context.getFilter();
  }

  /**
   * A tile's sequences, filtered then capped: capping first could leave a
   * dense tile of newer flat captures with no 360° lines at all. A line past
   * the point budget is skipped; a shorter one may still fit. The selected
   * sequence is the answer to a click: it is drawn whatever the caps leave
   * out, and not counted against them.
   */
  function drawnSequences(entry) {
    const drawn = [];
    const current = filter();
    const selectedId = state.sequence.selectedId ?? null;
    let points = 0;
    let counted = 0;
    for (const sequence of entry.sequenceList) {
      if (!passes(sequence, current)) continue;
      if (sequence.id === selectedId) {
        drawn.push(sequence);
        continue;
      }
      if (counted >= perTileSequenceCap) continue;
      const size = pointsOf(sequence);
      if (points + size > perTilePointCap) continue;
      points += size;
      counted++;
      drawn.push(sequence);
    }
    return drawn;
  }

  // One lookup entry per sequence. Keep disconnected parts when the same
  // sequence is split across features within a tile.
  function sequencesById(sequences) {
    const byId = new Map();
    const joined = new Map();
    for (const sequence of sequences) {
      const previous = byId.get(sequence.id);
      if (!previous) {
        byId.set(sequence.id, sequence);
        continue;
      }
      let parts = joined.get(sequence.id);
      if (!parts) {
        parts = previous.parts.slice();
        joined.set(sequence.id, parts);
      }
      parts.push(...sequence.parts);
    }
    for (const [id, parts] of joined) byId.set(id, { ...byId.get(id), parts });
    return byId;
  }

  /** The sequence the highlight draws, whose lines the tiles hide; or null. */
  const highlighted = () => state.coverage.highlight?.sequenceId ?? null;

  /**
   * Show or hide a sequence's lines in a tile, in place: only whether they
   * show changes, so nothing is built again.
   */
  function showParts(entry, sequenceId, show) {
    const parts = sequenceId === null ? null : entry.parts.get(sequenceId);
    if (!parts) return;
    const bySet = new Map();
    for (const part of parts) {
      part.item = { ...part.item, show };
      if (!bySet.has(part.set)) bySet.set(part.set, []);
      bySet.get(part.set).push(part.item);
    }
    for (const [set, items] of bySet) set.upsert(items);
  }

  /** The tiles hide `sequenceId`'s lines (the highlight draws them), and show the rest. */
  function hideInTiles(sequenceId) {
    const highlight = state.coverage.highlight;
    const was = highlighted();
    if (was === sequenceId) return;
    if (highlight) highlight.sequenceId = sequenceId;
    for (const entry of drawnEntries()) {
      showParts(entry, was, true);
      showParts(entry, sequenceId, false);
    }
  }

  function dropHighlight() {
    if (highlighted() !== null) drawnVersion++;
    hideInTiles(null);
    state.coverage.highlight?.set.dispose();
    state.coverage.highlight = null;
  }

  /**
   * Draw the selected sequence again over the coverage, in the selection
   * colour, from every loaded tile it crosses; none when nothing is
   * selected. One set, redrawn in place (the old line shows until the new
   * one is ready); the tiles hide their own lines of the sequence, so it
   * shows whichever set is drawn over which.
   */
  function highlight(sequenceId = state.sequence.selectedId) {
    if (!sequenceId || !state.viewer) return dropHighlight();
    // From every loaded line, drawn or not: a sequence selected after its
    // tiles were drawn may have been left out by their caps.
    const current = filter();
    const parts = [];
    const selected = new Map();
    for (const entry of drawnEntries()) {
      const sequence = sequencesById(
        entry.sequenceList.filter(
          (item) => item.id === sequenceId && passes(item, current),
        ),
      ).get(sequenceId);
      if (sequence) {
        selected.set(entry, sequence);
        parts.push(...sequence.parts);
      }
    }
    const items = lineItems(
      [{ id: sequenceId, parts }],
      colors.selected,
      tuning.lineWidthPx + 1,
      pickPrefix,
    );
    if (!items.length) return dropHighlight();
    if (!state.coverage.highlight) {
      const set = newLineSet();
      if (!set) return;
      state.coverage.highlight = { set, sequenceId: null };
    }
    state.coverage.highlight.sequences = selected;
    drawnVersion++;
    state.coverage.highlight.set.set(items);
    hideInTiles(sequenceId);
    requestRender();
  }

  /**
   * Draw a tile's lines, in batches of line parts: its sets redraw in
   * place, the old lines showing until the new ones are ready; a set more
   * is made only for a batch more.
   */
  function drawTile(entry) {
    // Lookup, picking and counts follow what is drawn, not the whole tile.
    const sequences = drawnSequences(entry);
    drawnVersion++;
    entry.sequences = sequencesById(sequences);
    const hidden = highlighted();
    const items = lineItems(
      sequences,
      withAlpha(colors.coverage, 0.92),
      tuning.lineWidthPx,
      pickPrefix,
    ).map((item) =>
      item.meta.sequenceId === hidden ? { ...item, show: false } : item,
    );
    const batches = [];
    for (let i = 0; i < items.length; i += SEQUENCE_PRIMITIVE_BATCH)
      batches.push(items.slice(i, i + SEQUENCE_PRIMITIVE_BATCH));
    while (entry.sets.length > batches.length) entry.sets.pop().dispose();
    entry.parts = new Map();
    batches.forEach((batch, i) => {
      entry.sets[i] ??= newLineSet();
      const set = entry.sets[i];
      if (!set) return;
      set.set(batch);
      for (const item of batch) {
        const { sequenceId } = item.meta;
        if (!entry.parts.has(sequenceId)) entry.parts.set(sequenceId, []);
        entry.parts.get(sequenceId).push({ set, item });
      }
    });
    entry.sets = entry.sets.filter(Boolean);
    // Its lines written again are on screen once they say so, not before.
    entry.shown = false;
    watchShown(entry);
    drawPhotos(entry);
  }

  /** Whether line sets say when their lines are drawn (`setDrawn`). */
  const setsSayDrawn = () =>
    Boolean(state.viewer) && drawCapabilitiesOf(state.viewer).has('setDrawn');

  function stopWatching(entry) {
    for (const off of entry.drawnOffs ?? []) off();
    entry.drawnOffs = [];
  }

  /** Set while `rebuild` draws every tile: it lets outgoing tiles go after. */
  let rebuilding = false;

  /** A tile's lines are on screen: outgoing tiles they cover can go. */
  function nowShown(entry) {
    entry.shown = true;
    entry.onScreen = true;
    if (!rebuilding) pruneOutgoing();
  }

  /**
   * A tile's lines, written, are shown once every one of its line sets says
   * `drawn`: draped lines are built in the background, and until they are on
   * screen the lines they replace stay (`pruneOutgoing`). A tile with no
   * lines, or a renderer whose sets do not say, is shown at once.
   */
  function watchShown(entry) {
    stopWatching(entry);
    const waiting = new Set(entry.sets);
    if (!waiting.size || !setsSayDrawn()) {
      nowShown(entry);
      return;
    }
    for (const set of waiting)
      entry.drawnOffs.push(
        set.on('drawn', () => {
          // Some of its lines are drawn: it draws something, whatever it
          // rebuilds later (the tile cap keeps it).
          entry.onScreen = true;
          waiting.delete(set);
          if (waiting.size) return;
          stopWatching(entry);
          nowShown(entry);
        }),
      );
  }

  /** The shared ground floor (`services.groundFloor`), or null. */
  const floor = () => state.services.groundFloor ?? null;
  /** One floor read's answer, reused: reads allocate nothing. */
  const floorOut = new Float64Array(1);

  /**
   * A drawn photo's dot height: its own ground-floor cell + `PHOTO_LIFT_M`,
   * or NaN while that cell is not warm. The floor point is made once per
   * photo and kept.
   */
  function photoHeight(entry, index) {
    const ground = floor();
    const image = entry.images[index];
    let point = entry.floorPoints[index];
    if (point === undefined)
      point = entry.floorPoints[index] = ground.floorPoint(
        image.lat,
        image.lon,
      );
    if (!point || !ground.readFloorPoint(point, floorOut)) return NaN;
    return floorOut[0] + PHOTO_LIFT_M;
  }

  /**
   * A photo's dot at `height`. One whose ground is not warm (NaN) is hidden
   * until it is, never drawn at sea level nor clamped (a clamped dot is kept
   * on the ground by reading the drawn scene under it each time a tile
   * loads there); only with no ground floor at all is it clamped.
   */
  function photoItem(entry, index, height) {
    const image = entry.images[index];
    const pick = photos.pickId(image);
    const cold = Number.isNaN(height);
    const clamped = cold && !floor();
    return {
      id: pick,
      pos: fromDegrees(image.lon, image.lat, cold ? 0 : height),
      height: clamped ? 'clampGround' : 'absolute',
      ...(cold && !clamped ? { show: false } : {}),
      pixelSize: photos.pixelSize,
      color: colors.coverage,
      meta: { pick },
    };
  }

  /** The photos of a tile's dots whose ground is not warm (hidden). */
  function coldPhotos(entry) {
    const cold = [];
    for (let k = 0; k < entry.photoChosen.length; k++)
      if (Number.isNaN(entry.photoHeights[k]))
        cold.push(entry.images[entry.photoChosen[k]]);
    return cold;
  }

  /**
   * Warm the floor cells of a tile's cold dots, then show those that landed.
   * Dots asked for while a warm is under way are warmed as it ends. A cell
   * whose read fell back (the terrain service down) is not asked for again
   * until its wait is over (`FLOOR_RETRY_MS`): the tile asks again then, its
   * dots hidden meanwhile.
   */
  function warmPhotos(entry, cold) {
    if (!cold?.length) return;
    if (entry.warming) {
      entry.warmAgain = true;
      return;
    }
    entry.warming = true;
    entry.warmAgain = false;
    const done = () => {
      entry.warming = false;
      if (!entry.photoSet) return; // undrawn meanwhile
      updatePhotoHeights(entry, false);
      const still = coldPhotos(entry);
      if (still.length) {
        if (entry.warmAgain) warmPhotos(entry, still);
        else retryPhotos(entry);
      }
      requestRender();
    };
    Promise.resolve()
      .then(() => floor().resolveGroundFloorCells(cold))
      .then(done, done);
  }

  /**
   * Ask for a tile's cold dots again once a fallen-back read may be retried.
   * A retry already set stays as it is: a warm meanwhile that found the cell
   * still waiting never puts it later.
   */
  function retryPhotos(entry) {
    if (entry.photoRetry) return;
    const waitMs = (floor()?.FLOOR_RETRY_MS ?? 60_000) + 1000;
    entry.photoRetry = setTimeout(() => {
      entry.photoRetry = null;
      if (!entry.photoSet || !floor()) return;
      warmPhotos(entry, coldPhotos(entry));
    }, waitMs);
  }

  /**
   * A tile's photos as dots, newest first, those the imagery filter keeps,
   * at most the per-tile share of `maxPhotos`; one set per tile. Each dot
   * stands on its own cell of the shared ground floor (as fires do), lifted
   * `PHOTO_LIFT_M`, once that cell is warm; until then (and while a failed
   * read waits to be asked again) it is hidden, and a map click does not
   * find it. Without a ground floor at all, every dot is clamped.
   */
  function drawPhotos(entry) {
    if (!photos || !entry.images?.length) return;
    const current = filter();
    const chosen = [];
    for (
      let i = 0;
      i < entry.images.length && chosen.length < perTilePhotoCap;
      i++
    )
      if (passes(entry.images[i], current)) chosen.push(i);
    entry.photoChosen = chosen;
    entry.photoHeights = new Float64Array(chosen.length).fill(NaN);
    entry.photoSet ??= newPointSet();
    const ground = floor();
    const items = [];
    let cold = null;
    if (!ground) {
      for (const index of chosen) items.push(photoItem(entry, index, NaN));
    } else {
      entry.floorPoints ??= new Array(entry.images.length);
      entry.photoRevision = ground.floorRevision();
      for (let k = 0; k < chosen.length; k++) {
        const height = photoHeight(entry, chosen[k]);
        if (Number.isNaN(height)) (cold ??= []).push(entry.images[chosen[k]]);
        entry.photoHeights[k] = height;
        items.push(photoItem(entry, chosen[k], height));
      }
    }
    entry.photoSet?.set(items);
    if (cold) warmPhotos(entry, cold);
  }

  /**
   * Read a tile's dot heights again once the ground floor has changed (its
   * revision moved): only dots whose cell landed, moved or went are written
   * (one that went is hidden again). Nothing runs while the floor is
   * unchanged, and an unchanged dot allocates nothing. Cold dots are warmed
   * unless `warm` is false.
   */
  function updatePhotoHeights(entry, warm = true) {
    const ground = floor();
    if (!ground || !entry.photoChosen || !entry.photoSet) return;
    const revision = ground.floorRevision();
    if (revision === entry.photoRevision) return;
    entry.photoRevision = revision;
    const { photoChosen: chosen, photoHeights: heights } = entry;
    let changed = null;
    let cold = null;
    for (let k = 0; k < chosen.length; k++) {
      const height = photoHeight(entry, chosen[k]);
      const was = heights[k];
      if (Number.isNaN(height)) {
        (cold ??= []).push(entry.images[chosen[k]]);
        if (Number.isNaN(was)) continue;
        heights[k] = NaN;
        (changed ??= []).push(photoItem(entry, chosen[k], NaN));
        continue;
      }
      if (!Number.isNaN(was) && Math.abs(height - was) < PHOTO_HEIGHT_EPSILON_M)
        continue;
      heights[k] = height;
      (changed ??= []).push(photoItem(entry, chosen[k], height));
    }
    if (changed) entry.photoSet.upsert(changed);
    if (cold && warm) warmPhotos(entry, cold);
  }

  /**
   * The nearest drawn photo dot within `radiusM` of a point, as
   * `{image, metres}`, over every tile drawn (an earlier zoom's too, and
   * across the date line); null when none is drawn there. A chosen dot is
   * drawn on its ground, or clamped with no ground floor at all; one still
   * waiting for its ground is not drawn, and not found.
   */
  function photoNear(point, radiusM) {
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon))
      return null;
    const latPad = radiusM / 111_320;
    const lonPad =
      latPad / Math.max(Math.cos((point.lat * Math.PI) / 180), 1e-6);
    let best = null;
    // With a ground floor, a dot waiting for its ground is hidden.
    const coldHidden = Boolean(floor());
    for (const entry of drawnEntries()) {
      if (!entry.photoChosen?.length) continue;
      const box = tileBounds(entry.tile.x, entry.tile.y, entry.tile.z);
      if (
        point.lat < box.south - latPad ||
        point.lat > box.north + latPad ||
        lonGap(point.lon, box.west, box.east) > lonPad
      )
        continue;
      for (let k = 0; k < entry.photoChosen.length; k++) {
        if (coldHidden && Number.isNaN(entry.photoHeights[k])) continue;
        const image = entry.images[entry.photoChosen[k]];
        const metres = approxDistanceM(point, image);
        if (metres <= radiusM && (!best || metres < best.metres))
          best = { image, metres };
      }
    }
    return best;
  }

  function undrawTile(entry) {
    stopWatching(entry);
    clearTimeout(entry.photoRetry);
    entry.photoRetry = null;
    for (const set of entry.sets) set.dispose();
    entry.sets = [];
    entry.parts = new Map();
    entry.photoSet?.dispose();
    entry.photoSet = null;
    entry.photoChosen = null;
  }

  function removeTile(key, from = state.coverage.tiles) {
    const entry = from.get(key);
    if (!entry) return;
    undrawTile(entry);
    from.delete(key);
    drawnVersion++;
    // A highlight drawn along this tile's lines is drawn again from the tiles
    // left, so it keeps none of its geometry.
    if (state.coverage.highlight?.sequences?.has(entry))
      highlight(highlighted());
  }

  /**
   * Let go of the outgoing tiles no longer needed, each as soon as it is not:
   * one the view has left (it meets no wanted tile), or one whose part of
   * every wanted tile it meets is covered by lines on screen (`shown`) of the
   * current tiles or of outgoing tiles let go after it. A tile whose wanted
   * tile failed or is still loading or building stays, so no area that had
   * lines blanks. Past twice `maxTiles` drawn (zooms switched faster than
   * they load), outgoing tiles not on screen yet go, newest first; those on
   * screen stay up to three times `maxTiles`, the oldest going past that.
   */
  function pruneOutgoing() {
    const { outgoing, tiles, wanted } = state.coverage;
    if (!outgoing.size) return;
    let dropped = false;
    const current = [];
    for (const entry of tiles.values())
      if (entry.shown) current.push(entry.tile);
    // Newest first: one covered by a newer tile it outlived is covered by
    // what covers that tile.
    const order = [...outgoing].sort((a, b) => b[1].epoch - a[1].epoch);
    for (const [key, entry] of order) {
      const pieces = [];
      for (const tile of wanted)
        if (tileHolds(entry.tile, tile)) pieces.push(tile);
        else if (tileHolds(tile, entry.tile)) pieces.push(entry.tile);
      let gone = pieces.length === 0;
      if (!gone) {
        const cover = current.slice();
        for (const other of outgoing.values())
          if (other.shown && other.epoch > entry.epoch) cover.push(other.tile);
        gone = pieces.every((piece) => tilesCover(piece, cover));
      }
      if (gone) {
        removeTile(key, outgoing);
        dropped = true;
      }
    }
    // Past twice `maxTiles`, outgoing tiles that have drawn nothing yet
    // (`onScreen`) go first, the newest first. Those that draw something stay
    // (they may be all the view shows), even rebuilding (`shown` false), up to
    // three times `maxTiles`; only past that do the oldest go.
    const drawn = () => tiles.size + outgoing.size;
    if (drawn() > 2 * tuning.maxTiles)
      for (const [key, entry] of [...outgoing].sort(
        (a, b) => b[1].epoch - a[1].epoch,
      )) {
        if (drawn() <= 2 * tuning.maxTiles) break;
        if (entry.onScreen) continue;
        removeTile(key, outgoing);
        dropped = true;
      }
    if (drawn() > 3 * tuning.maxTiles)
      for (const [key] of [...outgoing].sort(
        (a, b) => a[1].epoch - b[1].epoch,
      )) {
        if (drawn() <= 3 * tuning.maxTiles) break;
        removeTile(key, outgoing);
        dropped = true;
      }
    if (dropped) requestRender();
  }

  /**
   * Every outgoing tile goes; a highlight drawn along their lines is drawn
   * again from the current tiles, so it keeps none of their geometry.
   */
  function dropOutgoing() {
    let dropped = false;
    for (const key of [...state.coverage.outgoing.keys()]) {
      removeTile(key, state.coverage.outgoing);
      dropped = true;
    }
    if (dropped) requestRender();
  }

  async function loadTile(tile) {
    const key = tileKey(tile);
    if (state.coverage.tiles.has(key) || state.coverage.pending.has(key))
      return;
    const controller = new AbortController();
    state.coverage.pending.set(key, controller);
    notify();
    try {
      const decoded = await fetchTile(tile, { signal: controller.signal });
      // Only an abort, a zoom change, a clear or a newer request for this tile
      // discards it; a refresh that still wants the tile keeps it.
      if (
        controller.signal.aborted ||
        state.coverage.pending.get(key) !== controller ||
        state.coverage.tiles.has(key) ||
        tile.z !== state.coverage.zoom
      )
        return;
      const sequences = decoded?.sequences || [];
      const entry = {
        tile,
        sets: [],
        parts: new Map(),
        sequences: new Map(),
        images: decoded?.images || [],
        photoSet: null,
        // Its latest lines are all on screen (`watchShown`): it covers.
        shown: false,
        // Some lines of it were ever drawn: it draws something (the cap).
        onScreen: false,
        drawnOffs: [],
        epoch: zoomEpoch,
      };
      // Newest first, unless the provider ordered them itself; the per-tile
      // cap applies to what passes the filter.
      entry.sequenceList = tuning.keepOrder
        ? sequences
        : sequences.sort((a, b) => (b.capturedAt || 0) - (a.capturedAt || 0));
      entry.total = sequences.length;
      drawTile(entry);
      state.coverage.tiles.set(key, entry);
      // When a coverage read last finished, empty tiles included. An error
      // stays until every failed tile of the view has loaded.
      state.coverage.failed.delete(key);
      state.coverage.loadedAt = Date.now();
      state.coverage.lastError = firstFailure();
      // Over the new lines, and along any of the selection's parts they add.
      if (entry.sequences.has(state.sequence.selectedId)) highlight();
      requestRender();
    } catch (error) {
      if (
        controller.signal.aborted ||
        state.coverage.pending.get(key) !== controller
      )
        return;
      // Every other tile would be refused too: stop asking.
      if (error?.keyRejected) block('rejected');
      else if (error?.keyRequired) block('no-key');
      else if (Number(error?.retryAfterSec) > 0)
        block('rate-limited', error.retryAfterSec);
      else {
        const text = error?.message || msg('Coverage tile failed');
        state.coverage.failed.set(key, text);
        state.coverage.lastError = text;
      }
    } finally {
      // Only the request that still owns the key settles it: a superseded one
      // must not drop a newer request's entry (which is what counts as loading).
      if (state.coverage.pending.get(key) === controller)
        state.coverage.pending.delete(key);
      pruneOutgoing();
      notify();
    }
  }

  /**
   * Pause tile requests (see `blocked` in freshCoverage). A rate limit keeps
   * what is drawn and refreshes once its wait is over; a key problem
   * outranks it, and a rejected key holds until `unblock` (the provider goes
   * off).
   */
  function block(reason, retryAfterSec = 0) {
    const current = state.coverage.blocked;
    if (current === 'rejected') return;
    if (reason === 'rate-limited' && current === 'no-key') return;
    clearTimeout(state.coverage.blockTimer);
    state.coverage.blockTimer = null;
    state.coverage.blocked = reason;
    // A refused key reads nothing more: the earlier zoom's lines go now, not
    // beside the current ones until the layer goes off. A rate limit keeps them.
    if (reason !== 'rate-limited') dropOutgoing();
    if (reason === 'rate-limited')
      state.coverage.blockTimer = setTimeout(() => {
        state.coverage.blockTimer = null;
        state.coverage.blocked = null;
        refresh();
      }, retryAfterSec * 1000);
  }

  /** The provider went off: forget refusals and errors, so the next run asks again. */
  function unblock() {
    clearTimeout(state.coverage.blockTimer);
    state.coverage.blockTimer = null;
    if (['rejected', 'rate-limited'].includes(state.coverage.blocked))
      state.coverage.blocked = null;
    state.coverage.failed.clear();
    state.coverage.lastError = null;
  }

  /** The server's key status: until it answers, nothing is requested. */
  function setKeyStatus(configured) {
    if (!configured) block('no-key');
    else if (['status', 'no-key'].includes(state.coverage.blocked)) {
      state.coverage.blocked = null;
      refresh();
    }
    notify();
  }

  function notify() {
    state.context.notify();
  }

  /**
   * The tiles for the camera: what the screen shows within range of it, at
   * the zoom for its height above ground, nearest the camera first.
   */
  function wantedTiles(viewer) {
    const ground = groundUnderCamera(viewer);
    const cameraHeight = findCamera(viewer)?.pose().height;
    const height = Number.isFinite(cameraHeight)
      ? cameraHeight - (ground ?? 0)
      : null;
    const zoom = coverageZoom(zoomFor(height));
    if (zoom == null)
      return { hint: messages.tooHigh || ZOOM_IN_HINT, tooHigh: true };
    // Rays meet the ground where it really is (1,600 m up in Denver) and stop
    // short of the horizon, which would stretch the box to the world.
    const ranged = {
      groundHeight: ground,
      maxRange: Math.max(
        tuning.viewRangeMinM,
        height * tuning.viewRangePerHeight,
      ),
    };
    const bbox = visibleBbox(viewer, ranged);
    if (!bbox) return { hint: NO_GROUND_HINT };
    // Ranked from between the camera's ground point and the screen centre's:
    // a tilted view's box centre can sit kilometres past both.
    const tiles = tilesForBbox(bbox, zoom, {
      limit: tuning.maxTiles,
      from: viewFocus(viewer, ranged),
    });
    return { zoom, tiles };
  }

  /** Recompute the tile set for the current camera and reconcile what is drawn. */
  function refresh() {
    const viewer = state.viewer;
    if (!viewer || !state.context.isActive()) return;
    // A key problem leaves nothing to read; a rate limit holds only the requests.
    const { blocked } = state.coverage;
    if (blocked && blocked !== 'rate-limited') return;
    const { zoom, tiles, hint, tooHigh } = wantedTiles(viewer);
    state.coverage.tooHigh = tooHigh === true;
    if (hint) {
      state.coverage.hint = hint;
      clear();
      notify();
      return;
    }
    state.coverage.hint = '';
    // What is drawn stays until the wait is over (see `block`).
    if (blocked) {
      notify();
      return;
    }
    const previousZoom = state.coverage.zoom;
    state.coverage.zoom = zoom;
    state.coverage.wanted = tiles;
    const wanted = new Set(tiles.map(tileKey));
    const { outgoing } = state.coverage;
    // Tiles no longer wanted stay drawn, outgoing, until newer lines on screen
    // cover them or the view leaves them (`pruneOutgoing`): at one zoom that
    // is at once, across a zoom change once the new zoom's lines are drawn.
    for (const [key, entry] of [...state.coverage.tiles])
      if (!wanted.has(key)) {
        state.coverage.tiles.delete(key);
        entry.epoch = zoomEpoch;
        outgoing.set(key, entry);
      }
    if (previousZoom !== null && previousZoom !== zoom) zoomEpoch++;
    // Back to a zoom whose tiles are still drawn: they are the current ones again.
    for (const key of wanted)
      if (outgoing.has(key) && !state.coverage.tiles.has(key)) {
        state.coverage.tiles.set(key, outgoing.get(key));
        outgoing.delete(key);
      }
    for (const [key, controller] of [...state.coverage.pending])
      if (!wanted.has(key)) {
        // The aborted request no longer owns its key, so its `finally` will
        // not settle it: settle it here.
        controller.abort();
        state.coverage.pending.delete(key);
      }
    for (const key of [...state.coverage.failed.keys()])
      if (!wanted.has(key)) state.coverage.failed.delete(key);
    state.coverage.lastError = firstFailure();
    for (const tile of tiles) loadTile(tile);
    pruneOutgoing();
    // Dots stand on the ground floor: read again only where it changed.
    for (const entry of drawnEntries()) updatePhotoHeights(entry);
    notify();
  }

  function scheduleRefresh() {
    clearTimeout(state.coverage.debounceTimer);
    state.coverage.debounceTimer = setTimeout(refresh, tuning.moveDebounceMs);
  }

  function attach(viewer) {
    detach();
    const camera = findCamera(viewer);
    const remove = camera?.on('changed', scheduleRefresh) ?? (() => {});
    const removeEnd = camera?.on('moveEnd', scheduleRefresh) ?? (() => {});
    state.coverage.removeCameraListener = () => {
      remove();
      removeEnd();
    };
    refresh();
  }

  function detach() {
    clearTimeout(state.coverage.debounceTimer);
    state.coverage.debounceTimer = null;
    state.coverage.removeCameraListener?.();
    state.coverage.removeCameraListener = null;
  }

  function clear() {
    for (const controller of state.coverage.pending.values())
      controller.abort();
    state.coverage.pending.clear();
    for (const key of [...state.coverage.tiles.keys()]) removeTile(key);
    for (const key of [...state.coverage.outgoing.keys()])
      removeTile(key, state.coverage.outgoing);
    highlight(null);
    state.coverage.zoom = null;
    state.coverage.wanted = [];
    // No tile wanted, no tile failure, no read of this view either.
    state.coverage.failed.clear();
    state.coverage.lastError = null;
    state.coverage.loadedAt = null;
    requestRender();
  }

  /** Rebuild every loaded tile from its decoded lines (after a filter change). */
  function rebuild() {
    rebuilding = true;
    try {
      for (const entry of drawnEntries()) drawTile(entry);
    } finally {
      rebuilding = false;
    }
    pruneOutgoing();
    highlight();
    requestRender();
    notify();
  }

  /** Load every tile again (a source that filters on its server had its filter changed). */
  function reload() {
    clear();
    refresh();
  }

  /**
   * Sequences drawn. A sequence that crosses a tile edge is in both tiles'
   * lists, so sequences count once by id.
   */
  function sequenceCount() {
    const ids = new Set();
    for (const entry of drawnEntries())
      for (const id of entry.sequences.keys()) ids.add(id);
    if (highlighted() !== null) ids.add(highlighted());
    return ids.size;
  }

  let near = { asked: '', found: [] };

  /**
   * The drawn lines within `radiusKm` of a point, one entry per sequence at
   * its point nearest there, nearest first: what Context counts and lists
   * beside the Data Layers row count. The same question about the same lines
   * is answered from the last answer.
   * @param {{lat: number, lon: number}} point
   * @param {number} radiusKm
   * @param {?{west: number, south: number, east: number, north: number}} rect Optional viewport in degrees. Each result uses its nearest point inside these bounds.
   * @param {?{visible: ?function, crossing?: ?function, key: string}} clip Screen visibility, segment clipping and their cache key.
   * @returns {Array<{sequenceId: string, lat: number, lon: number, km: number,
   *   capturedAt: number, isPano: boolean}>}
   */
  function linesNear(point, radiusKm, rect = null, clip = null) {
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) return [];
    if (!(radiusKm > 0)) return [];
    const box =
      rect && [rect.west, rect.south, rect.east, rect.north].join(',');
    const asked = `${drawnVersion}|${point.lat}|${point.lon}|${radiusKm}|${box || ''}|${clip?.key ?? ''}`;
    if (near.asked === asked) return near.found;
    const radiusM = radiusKm * 1000;
    const xScale = 111320 * Math.cos((point.lat * Math.PI) / 180);
    const best = new Map();
    for (const entry of drawnEntries()) {
      const extra = state.coverage.highlight?.sequences.get(entry);
      const sequences =
        extra && !entry.sequences.has(extra.id)
          ? [...entry.sequences.values(), extra]
          : entry.sequences.values();
      for (const drawn of sequences) {
        const sequence = drawn.id === extra?.id ? extra : drawn;
        let closest = best.get(sequence.id)?.metres ?? Infinity;
        let at = null;
        const chunks = chunksOf(sequence);
        if (rect) {
          let paths = viewPaths.get(sequence);
          if (!paths) {
            paths = chunks.map((chunk) => {
              const { west, east, south, north, part, start, end } = chunk;
              const wraps = east - west > 180;
              let points;
              return {
                bounds: {
                  west: wraps ? -180 : west,
                  east: wraps ? 180 : east,
                  south,
                  north,
                },
                points: () =>
                  (points ??= part
                    .slice(start, end)
                    .map(([lon, lat]) => ({ lon, lat }))),
              };
            });
            viewPaths.set(sequence, paths);
          }
          const position = linePointInRect(
            paths,
            rect,
            point,
            false,
            clip?.visible,
            clip?.crossing,
          );
          if (position) {
            const metres = approxDistanceM(point, position);
            if (metres < closest && metres <= radiusM)
              best.set(sequence.id, { sequence, metres, ...position });
          }
          continue;
        }
        for (const chunk of chunks) {
          const reach = Math.min(closest, radiusM);
          if (chunkDistanceSquared(point, chunk) > reach * reach) continue;
          for (let i = chunk.start; i < chunk.end; i++) {
            const position = nearestOnSegment(
              point,
              chunk.part[i],
              chunk.part[Math.min(i + 1, chunk.end - 1)],
              xScale,
              111_320,
            );
            const metres = approxDistanceM(point, position);
            if (metres < closest) {
              closest = metres;
              at = position;
            }
          }
        }
        if (at && closest <= radiusM)
          best.set(sequence.id, { sequence, metres: closest, ...at });
      }
    }
    const found = [...best.values()]
      .sort((a, b) => a.metres - b.metres)
      .map(({ sequence, metres, lat, lon }) => ({
        sequenceId: sequence.id,
        lat,
        lon,
        km: metres / 1000,
        capturedAt: sequence.capturedAt || 0,
        isPano: sequence.isPano === true,
      }));
    near = { asked, found };
    return found;
  }

  /** Coverage count and status for the Street Level row in Data Layers. */
  function stats() {
    const { blocked } = state.coverage;
    return {
      tooHigh: state.coverage.tooHigh === true,
      count: sequenceCount(),
      loadedAt: state.coverage.loadedAt ?? null,
      drawnVersion,
      // Waiting for the key status is loading too, not an empty view.
      loading:
        state.coverage.pending.size > 0 ||
        (blocked === 'status' && state.context.isActive()),
      hint: state.coverage.hint,
      keyRequired: blocked === 'no-key' || blocked === 'rejected',
      keyRejected: blocked === 'rejected',
      error:
        blocked === 'rejected'
          ? messages.keyRejected || null
          : blocked === 'rate-limited'
            ? messages.rateLimited
            : state.coverage.lastError,
    };
  }

  return {
    attach,
    detach,
    refresh,
    clear,
    unblock,
    setKeyStatus,
    rebuild,
    reload,
    highlight,
    linesNear,
    photoNear,
    stats,
  };
}
