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
 * Cesium's frame number wraps from 15,000,000 to 1 (`Scene.render`). A tile
 * last reached in a frame numbered after the current one was reached before
 * the wrap, and is as old as any other.
 */
import {
  TILE_CONTENT_STATE,
  tileContentState,
  tileTouchedFrame,
  tilesetTileLists,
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

/** Tiles walked or destroyed between two looks at the clock. */
const CLOCK_EVERY = 64;

const EMPTY = new Set();

/** How a subtree is used: not at all, only by recent traversals, or more. */
const IDLE = 0;
const RECENT = 1;
const ACTIVE = 2;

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
  let depth = 0;
  let startAtRoot = false;
  let slice = 0;
  let olderThan = 0;
  let latestFrame = () => Infinity;
  let frameNow = Infinity;
  let keptAsRecent = false;
  let held = EMPTY;
  /** Tiles taken out of the tree, waiting to be destroyed. */
  const detached = [];
  const totals = { pruned: 0, destroyed: 0 };

  function active(tile) {
    const state = tileContentState(tile);
    return (
      state === LOADING ||
      state === PROCESSING ||
      (tile.hasRenderableContent && (state === READY || state === EXPIRED)) ||
      tile.cacheNode !== undefined ||
      held.has(tile)
    );
  }

  function recent(tile) {
    const touched = tileTouchedFrame(tile);
    if (olderThan <= frameNow)
      return touched >= olderThan && touched <= frameNow;
    // The frame number wrapped since `olderThan`. A tile never reached has 0.
    return touched >= olderThan || (touched >= 1 && touched <= frameNow);
  }

  function subtreeUse(top) {
    let use = IDLE;
    const stack = [top];
    while (stack.length > 0) {
      const tile = stack.pop();
      if (active(tile)) return ACTIVE;
      if (recent(tile)) use = RECENT;
      for (const child of tile.children) stack.push(child);
    }
    return use;
  }

  function enter(tile) {
    path[depth] = tile;
    nextChild[depth] = 0;
    inUse[depth] = active(tile);
    reachedRecently[depth] = recent(tile);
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
    let reached = reachedRecently[at];
    // The root stays: the tileset's bounds and traversal start there.
    if (
      !busy &&
      at > 0 &&
      tile.hasTilesetContent &&
      tileContentState(tile) === READY &&
      children.length > 0
    ) {
      if (reachedIn[at] !== slice) {
        const use = subtreeUse(tile);
        busy = use === ACTIVE;
        reached = use === RECENT;
      }
      if (!busy) {
        if (reached) keptAsRecent = true;
        else prune(tile);
      }
    }
    if (at > 0) {
      if (busy) inUse[at - 1] = true;
      if (reached) reachedRecently[at - 1] = true;
    }
  }

  function destroyOne() {
    const tile = detached.pop();
    for (const child of tile.children) detached.push(child);
    if (tile.isDestroyed()) return;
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
    /** Tiles put back to unloaded and tiles destroyed, since creation. */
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
     * @param {{olderThan: number, latestFrame?: () => number}} options Tiles
     *   a traversal reached in frame `olderThan` or a later one are in use.
     *   `latestFrame` answers the scene's current frame number, asked at each
     *   step; a tile reached in a frame numbered after it was reached before
     *   the frame number wrapped. Without it, frame numbers never wrap.
     */
    begin(options) {
      olderThan = options.olderThan;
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
 * @param {{olderThan: number, frame?: number}} options `olderThan` as in
 *   `createTileTreePruner`'s `begin`; `frame` the current frame number.
 * @returns {{pruned: number, destroyed: number}}
 */
export function pruneTileTree(tileset, { olderThan, frame = Infinity }) {
  const pruner = createTileTreePruner(tileset);
  pruner.begin({ olderThan, latestFrame: () => frame });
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
 * traversals have not reached since that frame may go. A pass works
 * `sliceMs` at a time, `sliceGapMs` apart. A tree with nothing left to
 * prune later and unchanged counts costs no pass. Stops when the tileset is
 * destroyed. A pass that throws lets the error through to the timer, and the
 * next tick starts a new pass.
 *
 * @param {object} tileset Cesium3DTileset.
 * @param {{intervalMs?: number, sliceMs?: number, sliceGapMs?: number,
 *   passesBack?: number, now?: () => number, timers?: {setInterval: Function,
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
  /** The frame number at each of the last `passesBack` ticks. */
  const frames = [];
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
    if (running || frames.length < passesBack) return;
    const olderThan = frames[0];
    // No frame since: nothing has changed. (After a wrap, `frame` is the
    // smaller.)
    if (frame === olderThan) return;
    if (!keptAsRecent && counts() === countsAfterPass) return;
    running = true;
    pruner.begin({ olderThan, latestFrame });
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
