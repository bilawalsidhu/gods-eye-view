/**
 * @module render/cesium/photorealTilePruning
 * @description Drops the tile headers of nested tilesets nothing has used
 * for a while from the photorealistic tileset's tile tree.
 *
 * Google's photorealistic tileset is thousands of small tileset files, each
 * loaded as the camera reaches it and hung under the tile that names it.
 * Cesium unloads tile content beyond the cache budget, but never a nested
 * tileset: every tile header it ever discovered stays in the tree, so a
 * session that visits many places grows the tree (and the heap) without
 * bound. Here, a tile whose nested tileset holds nothing drawn, loading or
 * recently used is put back to unloaded, as it was before its tileset
 * loaded, and the tiles under it are destroyed. Cesium asks for the tileset
 * again if the camera comes back.
 *
 * What is drawn never changes: a subtree is kept whole while any tile in it
 * has content loaded or loading, is in Cesium's cache, is held by one of the
 * tileset's tile lists, or was reached by a traversal in the frames since
 * `olderThan`.
 *
 * Content in Cesium's cache would keep its nested tileset, and every tile
 * header in it, for as long as the cache holds it: with a desktop budget of
 * 1.5 GB, that is the whole of a long flight round the world. So once the
 * tree holds more than `AGE_OUT_TILES` tiles, a pass is also given
 * `staleBefore`, a frame about `AGE_OUT_MS` back (less while the tree stays
 * over the limit: see `attachTileTreePruning`): a nested tileset whose
 * tiles nothing has reached since that frame, with none loading, processing
 * or in a tile list, has its cached content unloaded as Cesium unloads it
 * over budget, and is pruned. Only places the camera left that long ago go,
 * and they load again as on a first visit.
 *
 * Cesium's frame number wraps from 15,000,000 to 1 (`Scene.render`). A tile
 * last reached in a frame numbered after the current one was reached before
 * the wrap, and is as old as any other.
 */
import {
  TILE_CONTENT_STATE,
  tileContentState,
  tileTouchedFrame,
  tilesetTileLists,
  unloadCachedTile,
  unloadExternalTileset,
} from './internals.js';

const { LOADING, PROCESSING, READY, EXPIRED } = TILE_CONTENT_STATE;

/** How often a pass over the tree may start. */
export const PRUNE_INTERVAL_MS = 2_000;
/** The longest a pass works before it lets the page draw. */
export const PRUNE_SLICE_MS = 6;
/** The wait between the slices of one pass. */
export const PRUNE_SLICE_GAP_MS = 50;
/**
 * How many pass ticks, counting the current one, the frames are kept for:
 * tiles must not have been used since the frame recorded `PRUNE_PASSES_BACK
 * - 1` ticks back. With `PRUNE_INTERVAL_MS`, a tile unused for about four
 * seconds.
 */
export const PRUNE_PASSES_BACK = 3;
/**
 * Past this many tiles in the tree, cached content nothing has reached for
 * `AGE_OUT_MS` no longer keeps its nested tileset. A session in one area
 * stays well under it; a long flight round the world does not.
 */
export const AGE_OUT_TILES = 50_000;
/** How long cached content nothing reached keeps its nested tileset then. */
export const AGE_OUT_MS = 60_000;

/** Tiles walked or destroyed between two looks at the clock. */
const CLOCK_EVERY = 64;

const EMPTY = new Set();

/** How a subtree is used: not at all, only by recent traversals, or more. */
const IDLE = 0;
const RECENT = 1;
const ACTIVE = 2;

/** How a tile is used: not at all, by cached content only, or more. */
const UNUSED = 0;
const CACHED = 1;
const HELD = 2;

/**
 * Prunes one tileset's tree in slices. `begin` starts a pass; `step` works
 * until `shouldStop()` answers true (asked every `checkEvery` tiles) or the
 * pass is done, and the next `step` carries on where it stopped.
 *
 * A pass walks the tree depth first and decides each nested tileset once
 * the walk has seen every tile under it. If the page drew between the
 * slices of that walk, the subtree is looked at again whole, in one go,
 * before it is pruned: a frame may have used a tile the walk had passed.
 * Detached tiles are destroyed in later work units, before the walk goes on.
 *
 * A pass that keeps a nested tileset only because a traversal reached a tile
 * in it recently says so (`keptAsRecent`): a later pass, with an older frame
 * to compare against, may prune it although no tile count has changed.
 *
 * @param {object} tileset Cesium3DTileset.
 * @param {{checkEvery?: number}} [options]
 */
export function createTileTreePruner(
  tileset,
  { checkEvery = CLOCK_EVERY } = {},
) {
  // The walk's path from the root: each tile, the next child to visit,
  // whether anything under it seen so far is in use, whether anything under
  // it seen so far was reached by a traversal since `olderThan`, and the
  // slice in which the walk reached it.
  const path = [];
  const nextChild = [];
  const inUse = [];
  const reachedRecently = [];
  const reachedIn = [];
  // Whether anything under it seen so far is held other than by the cache,
  // and whether anything was reached since `staleBefore`.
  const heldBelow = [];
  const reachedSinceStale = [];
  let depth = 0;
  let startAtRoot = false;
  let slice = 0;
  let olderThan = 0;
  let staleBefore = null;
  let latestFrame = () => Infinity;
  let frameNow = Infinity;
  let keptAsRecent = false;
  let held = EMPTY;
  /** Tiles taken out of the tree, waiting to be destroyed. */
  const detached = [];
  const totals = { pruned: 0, destroyed: 0, unloaded: 0 };

  function use(tile) {
    const state = tileContentState(tile);
    if (state === LOADING || state === PROCESSING || held.has(tile))
      return HELD;
    // Only ready content is counted as Cesium counts what it unloads: a
    // cached tile whose refresh is under way, cancelled or failed has had its
    // counts taken down already, and stays.
    if (tile.cacheNode !== undefined) return state === READY ? CACHED : HELD;
    // Loaded content outside the cache is not Cesium's to unload: kept.
    if (tile.hasRenderableContent && (state === READY || state === EXPIRED))
      return HELD;
    return UNUSED;
  }

  function reachedSince(tile, frame) {
    const touched = tileTouchedFrame(tile);
    if (frame <= frameNow) return touched >= frame && touched <= frameNow;
    // The frame number wrapped since `frame`. A tile never reached has 0.
    return touched >= frame || (touched >= 1 && touched <= frameNow);
  }

  const recent = (tile) => reachedSince(tile, olderThan);
  const sinceStale = (tile) =>
    staleBefore !== null && reachedSince(tile, staleBefore);

  /** The use of a whole subtree, and whether its cached content may go. */
  function subtreeUse(top) {
    let result = IDLE;
    let cached = false;
    let ageable = staleBefore !== null;
    const stack = [top];
    while (stack.length > 0) {
      const tile = stack.pop();
      const level = use(tile);
      if (level === HELD) return { use: ACTIVE, ageable: false };
      if (level === CACHED) cached = true;
      if (ageable && sinceStale(tile)) ageable = false;
      if (recent(tile)) result = RECENT;
      for (const child of tile.children) stack.push(child);
    }
    if (cached) return { use: ACTIVE, ageable };
    return { use: result, ageable: false };
  }

  function enter(tile) {
    const level = use(tile);
    path[depth] = tile;
    nextChild[depth] = 0;
    inUse[depth] = level !== UNUSED;
    heldBelow[depth] = level === HELD;
    reachedRecently[depth] = recent(tile);
    reachedSinceStale[depth] = sinceStale(tile);
    reachedIn[depth] = slice;
    depth += 1;
  }

  function prune(tile) {
    for (const child of tile.children) detached.push(child);
    unloadExternalTileset(tile);
    totals.pruned += 1;
  }

  function walkOne() {
    const at = depth - 1;
    const tile = path[at];
    const { children } = tile;
    if (nextChild[at] < children.length) {
      enter(children[nextChild[at]++]);
      return;
    }
    depth = at;
    path[at] = undefined;
    let busy = inUse[at];
    let holds = heldBelow[at];
    let reached = reachedRecently[at];
    let fresh = reachedSinceStale[at];
    // The root stays: the tileset's bounds and traversal start there.
    const nested =
      at > 0 &&
      tile.hasTilesetContent &&
      tileContentState(tile) === READY &&
      children.length > 0;
    const ageable = staleBefore !== null && busy && !holds && !fresh;
    if (nested && (!busy || ageable)) {
      let mayAge = ageable;
      if (reachedIn[at] !== slice) {
        const looked = subtreeUse(tile);
        busy = looked.use === ACTIVE;
        reached = looked.use === RECENT;
        mayAge = looked.ageable;
        if (busy && !mayAge) holds = true;
      }
      if (busy && mayAge) {
        // Its cached content is unloaded as each tile is destroyed.
        prune(tile);
        busy = holds = reached = fresh = false;
      } else if (!busy) {
        if (reached) keptAsRecent = true;
        else prune(tile);
      }
    }
    if (at > 0) {
      if (busy) inUse[at - 1] = true;
      if (holds) heldBelow[at - 1] = true;
      if (reached) reachedRecently[at - 1] = true;
      if (fresh) reachedSinceStale[at - 1] = true;
    }
  }

  function destroyOne() {
    const tile = detached.pop();
    for (const child of tile.children) detached.push(child);
    if (tile.isDestroyed()) return;
    // Out of Cesium's cache first, as Cesium destroys a tile it still holds.
    if (unloadCachedTile(tileset, tile)) totals.unloaded += 1;
    tile.destroy();
    tileset.statistics.numberOfTilesTotal -= 1;
    totals.destroyed += 1;
  }

  function heldTiles() {
    const tiles = new Set();
    for (const list of tilesetTileLists(tileset))
      for (const tile of list) tiles.add(tile);
    return tiles;
  }

  return {
    /** Whether a pass or destroying detached tiles is unfinished. */
    get busy() {
      return startAtRoot || depth > 0 || detached.length > 0;
    },
    /**
     * Nested tilesets put back to unloaded, tiles destroyed, and cached
     * tiles unloaded, since creation.
     */
    get totals() {
      return { ...totals };
    },
    /**
     * Whether the current or last pass kept a nested tileset only because a
     * traversal reached a tile in it since `olderThan`.
     */
    get keptAsRecent() {
      return keptAsRecent;
    },
    /**
     * Start a pass, dropping one under way.
     * @param {{olderThan: number, staleBefore?: number,
     *   latestFrame?: () => number}} options Tiles a traversal reached in
     *   frame `olderThan` or a later one are in use. With `staleBefore`, an
     *   earlier frame, cached content no traversal reached since it no longer
     *   keeps its nested tileset: it is unloaded, and the tileset pruned.
     *   `latestFrame` answers the scene's current frame number, asked at each
     *   step; a tile reached in a frame numbered after it was reached before
     *   the frame number wrapped. Without it, frame numbers never wrap.
     */
    begin(options) {
      olderThan = options.olderThan;
      staleBefore = options.staleBefore ?? null;
      latestFrame = options.latestFrame ?? (() => Infinity);
      keptAsRecent = false;
      path.length = 0;
      depth = 0;
      startAtRoot = Boolean(tileset.root);
    },
    /**
     * Work on the pass.
     * @param {() => boolean} [shouldStop]
     * @returns {boolean} Whether the pass is done and every tile it
     *   detached destroyed.
     */
    step(shouldStop = () => false) {
      slice += 1;
      if (tileset.isDestroyed()) {
        depth = 0;
        startAtRoot = false;
        while (detached.length > 0) destroyOne();
        return true;
      }
      // Cesium destroys a subtree whose nested tileset expired: start over.
      for (let at = 0; at < depth; at += 1)
        if (path[at].isDestroyed()) {
          depth = 0;
          startAtRoot = Boolean(tileset.root);
          break;
        }
      held = heldTiles();
      frameNow = latestFrame();
      if (startAtRoot) {
        startAtRoot = false;
        enter(tileset.root);
      }
      let work = 0;
      try {
        while (detached.length > 0 || depth > 0) {
          if (detached.length > 0) destroyOne();
          else walkOne();
          work += 1;
          if (work % checkEvery === 0 && shouldStop()) return false;
        }
        return true;
      } finally {
        held = EMPTY;
      }
    },
    /** Destroy every detached tile now (the tileset is going away). */
    destroyDetached() {
      while (detached.length > 0) destroyOne();
    },
  };
}

/**
 * Prune a tileset's tree in one go.
 * @param {object} tileset Cesium3DTileset.
 * @param {{olderThan: number, staleBefore?: number, frame?: number}} options
 *   `olderThan` and `staleBefore` as in `createTileTreePruner`'s `begin`;
 *   `frame` the current frame number.
 * @returns {{pruned: number, destroyed: number, unloaded: number}}
 */
export function pruneTileTree(
  tileset,
  { olderThan, staleBefore, frame = Infinity },
) {
  const pruner = createTileTreePruner(tileset);
  pruner.begin({ olderThan, staleBefore, latestFrame: () => frame });
  pruner.step();
  return pruner.totals;
}

/**
 * Prune the photorealistic tileset's tree from timers, between frames,
 * once it is updated in a scene. Every `intervalMs` a pass may start: when
 * the frame has moved on since the one recorded `passesBack - 1` ticks ago
 * (with the defaults, about 4 seconds), and either the tileset's tile
 * counts changed since the last pass ended or that pass kept a nested
 * tileset only because a traversal had reached it recently. Tiles the
 * traversals have not reached since that frame may go. While the tree
 * holds more than `ageOutTiles` tiles, every tick may start a pass, given
 * the frame recorded `ageOutMs` back as `staleBefore`: cached content no
 * traversal reached since then goes too. Each such pass that leaves the tree
 * over the limit halves that window, down to the frame `olderThan` names, so
 * a flight that crosses more than the limit in `ageOutMs` stays bounded; the
 * window doubles back each tick the tree is under three quarters of it. A pass works `sliceMs` at a time,
 * `sliceGapMs` apart. A tree with nothing left to prune later and unchanged
 * counts costs no pass. Stops when the tileset is destroyed. A pass that
 * throws lets the error through to the timer, and the next tick starts a
 * new pass.
 *
 * @param {object} tileset Cesium3DTileset.
 * @param {{intervalMs?: number, sliceMs?: number, sliceGapMs?: number,
 *   passesBack?: number, ageOutTiles?: number, ageOutMs?: number,
 *   now?: () => number, timers?: {setInterval: Function,
 *   clearInterval: Function, setTimeout: Function, clearTimeout: Function},
 *   checkEvery?: number}} [options] `now` and `timers` default to the
 *   browser's; tests pass their own.
 * @returns {() => void} Stop pruning.
 */
export function attachTileTreePruning(
  tileset,
  {
    intervalMs = PRUNE_INTERVAL_MS,
    sliceMs = PRUNE_SLICE_MS,
    sliceGapMs = PRUNE_SLICE_GAP_MS,
    passesBack = PRUNE_PASSES_BACK,
    ageOutTiles = AGE_OUT_TILES,
    ageOutMs = AGE_OUT_MS,
    now = () => globalThis.performance.now(),
    timers = globalThis,
    checkEvery,
  } = {},
) {
  // A stand-in that never updates in a scene has nothing to prune.
  if (typeof tileset?.prePassesUpdate !== 'function') return () => {};
  const pruner = createTileTreePruner(tileset, { checkEvery });
  let frame = 0;
  let interval = null;
  let next = null;
  let running = false;
  let countsAfterPass = null;
  let keptAsRecent = false;
  let detached = false;
  let passAges = false;
  let unloadedBefore = 0;
  /** The frame number at each of the last `passesBack` ticks. */
  const frames = [];
  /** The frame number at each tick of the last `ageOutMs`, and one more. */
  const agedFrames = [];
  // Never later than the frame `olderThan` names.
  const agedTicks = Math.max(Math.ceil(ageOutMs / intervalMs) + 1, passesBack);
  // How many ticks back `staleBefore` is taken: `ageOutMs` while the tree
  // keeps under its limit, halved after each ageing pass that leaves it over
  // (a fast flight crosses more than the limit in a minute), down to the
  // frame `olderThan` names; doubled back once the tree is well under.
  let ageWindow = agedTicks;
  // An ageing pass that unloaded nothing, with the window as short as it
  // goes or the tree back under its limit, waits for changed counts, or for
  // the window's length, before the next: a big tree in one area would
  // otherwise be walked whole every tick.
  let agedPassIdle = false;
  let ticksSinceAgedPass = 0;
  const latestFrame = () => frame;

  const counts = () => {
    const stats = tileset.statistics;
    return `${stats.numberOfTilesTotal}/${stats.numberOfTilesWithContentReady}`;
  };

  // Cesium updates the tileset once each scene tick, drawn or not, with the
  // tick's frame number; the timer starts at the first.
  const ownUpdate = Object.hasOwn(tileset, 'prePassesUpdate');
  const prePassesUpdate = tileset.prePassesUpdate;
  const tracked = function (frameState) {
    frame = frameState.frameNumber;
    if (interval === null && !detached)
      interval = timers.setInterval(tick, intervalMs);
    return prePassesUpdate.call(this, frameState);
  };
  tileset.prePassesUpdate = tracked;

  function tick() {
    if (tileset.isDestroyed()) return detach();
    frames.push(frame);
    if (frames.length > passesBack) frames.shift();
    agedFrames.push(frame);
    if (agedFrames.length > agedTicks) agedFrames.shift();
    if (running || frames.length < passesBack) return;
    const olderThan = frames[0];
    // No frame since: nothing has changed. (After a wrap, `frame` is the
    // smaller.)
    if (frame === olderThan) return;
    ticksSinceAgedPass += 1;
    const total = tileset.statistics.numberOfTilesTotal;
    if (total < ageOutTiles * 0.75)
      ageWindow = Math.min(agedTicks, ageWindow * 2);
    const ageing =
      total > ageOutTiles &&
      agedFrames.length >= passesBack &&
      (!agedPassIdle ||
        counts() !== countsAfterPass ||
        ticksSinceAgedPass >= ageWindow);
    const staleBefore = ageing
      ? // The oldest known, while fewer ticks than the window have passed.
        agedFrames[Math.max(0, agedFrames.length - ageWindow)]
      : undefined;
    if (
      staleBefore === undefined &&
      !keptAsRecent &&
      counts() === countsAfterPass
    )
      return;
    running = true;
    passAges = ageing;
    unloadedBefore = pruner.totals.unloaded;
    if (ageing) ticksSinceAgedPass = 0;
    pruner.begin({ olderThan, staleBefore, latestFrame });
    work();
  }

  function work() {
    next = null;
    if (tileset.isDestroyed()) return detach();
    const stopAt = now() + sliceMs;
    let done;
    try {
      done = pruner.step(() => now() >= stopAt);
    } catch (error) {
      // The pass is over; the next tick starts another whatever the counts.
      running = false;
      countsAfterPass = null;
      throw error;
    }
    if (!done) {
      next = timers.setTimeout(work, sliceGapMs);
      return;
    }
    running = false;
    countsAfterPass = counts();
    keptAsRecent = pruner.keptAsRecent;
    if (passAges) {
      const over = tileset.statistics.numberOfTilesTotal > ageOutTiles;
      if (over) ageWindow = Math.max(passesBack, Math.ceil(ageWindow / 2));
      agedPassIdle =
        pruner.totals.unloaded === unloadedBefore &&
        (!over || ageWindow === passesBack);
    }
  }

  function detach() {
    if (detached) return;
    detached = true;
    if (interval !== null) timers.clearInterval(interval);
    if (next !== null) timers.clearTimeout(next);
    interval = next = null;
    if (!tileset.isDestroyed() && tileset.prePassesUpdate === tracked) {
      if (ownUpdate) tileset.prePassesUpdate = prePassesUpdate;
      else delete tileset.prePassesUpdate;
    }
    pruner.destroyDetached();
  }

  const destroy = tileset.destroy;
  tileset.destroy = function () {
    detach();
    return destroy.call(this);
  };

  return detach;
}
