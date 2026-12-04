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
 * How many pass ticks back the frame is that tiles must not have been used
 * since. With `PRUNE_INTERVAL_MS`, a tile unused for about six seconds.
 */
export const PRUNE_PASSES_BACK = 3;

/** Tiles walked or destroyed between two looks at the clock. */
const CLOCK_EVERY = 64;

const EMPTY = new Set();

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
 * @param {object} tileset Cesium3DTileset.
 * @param {{checkEvery?: number}} [options]
 */
export function createTileTreePruner(
  tileset,
  { checkEvery = CLOCK_EVERY } = {},
) {
  // The walk's path from the root: each tile, the next child to visit,
  // whether anything under it seen so far is in use, and the slice in which
  // the walk reached it.
  const path = [];
  const nextChild = [];
  const inUse = [];
  const reachedIn = [];
  let depth = 0;
  let startAtRoot = false;
  let slice = 0;
  let olderThan = 0;
  let held = EMPTY;
  /** Tiles taken out of the tree, waiting to be destroyed. */
  const detached = [];
  const totals = { pruned: 0, destroyed: 0 };

  function used(tile) {
    const state = tileContentState(tile);
    return (
      state === LOADING ||
      state === PROCESSING ||
      (tile.hasRenderableContent && (state === READY || state === EXPIRED)) ||
      tile.cacheNode !== undefined ||
      tileTouchedFrame(tile) >= olderThan ||
      held.has(tile)
    );
  }

  function anyUsed(top) {
    const stack = [top];
    while (stack.length > 0) {
      const tile = stack.pop();
      if (used(tile)) return true;
      for (const child of tile.children) stack.push(child);
    }
    return false;
  }

  function enter(tile) {
    path[depth] = tile;
    nextChild[depth] = 0;
    inUse[depth] = used(tile);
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
    // The root stays: the tileset's bounds and traversal start there.
    if (
      !busy &&
      at > 0 &&
      tile.hasTilesetContent &&
      tileContentState(tile) === READY &&
      children.length > 0
    ) {
      if (reachedIn[at] !== slice && anyUsed(tile)) busy = true;
      else prune(tile);
    }
    if (busy && at > 0) inUse[at - 1] = true;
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
     * Start a pass, dropping one under way.
     * @param {{olderThan: number}} options Tiles a traversal reached in this
     *   frame or a later one are in use. At most the current frame number.
     */
    begin(options) {
      olderThan = options.olderThan;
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
 * @param {{olderThan: number}} options See `createTileTreePruner`'s `begin`.
 * @returns {{pruned: number, destroyed: number}}
 */
export function pruneTileTree(tileset, { olderThan }) {
  const pruner = createTileTreePruner(tileset);
  pruner.begin({ olderThan });
  pruner.step();
  return pruner.totals;
}

/**
 * Prune the photorealistic tileset's tree from timers, between frames,
 * once it is updated in a scene. Every `intervalMs` a pass may start: when
 * the frame has moved on since `passesBack` ticks ago, and the tileset's
 * tile counts changed since the last pass ended. Tiles the traversals have
 * not reached since that frame may go. A pass works `sliceMs` at a time,
 * `sliceGapMs` apart. Stops when the tileset is destroyed.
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
  let detached = false;
  /** The frame number at each of the last `passesBack` ticks. */
  const frames = [];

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
    // No frame since: nothing has changed.
    if (!(frame > olderThan)) return;
    if (counts() === countsAfterPass) return;
    running = true;
    pruner.begin({ olderThan });
    work();
  }

  function work() {
    next = null;
    if (tileset.isDestroyed()) return detach();
    const stopAt = now() + sliceMs;
    if (pruner.step(() => now() >= stopAt)) {
      running = false;
      countsAfterPass = counts();
    } else next = timers.setTimeout(work, sliceGapMs);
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
