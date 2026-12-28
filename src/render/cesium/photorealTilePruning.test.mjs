import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  attachTileTreePruning,
  createTileTreePruner,
  pruneTileTree,
} from './photorealTilePruning.js';

const UNLOADED = 0;
const LOADING = 1;
const PROCESSING = 2;
const READY = 3;
const FAILED = 5;

/** A Cesium3DTile stand-in: a tile with content of its own by default. */
function tile(
  { state = READY, renderable = true, touched = 0, cacheNode } = {},
  ...children
) {
  const made = {
    _contentState: state,
    _touchedFrame: touched,
    _content: {
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    },
    hasTilesetContent: false,
    hasRenderableContent: renderable,
    cacheNode,
    children,
    destroyed: false,
    isDestroyed: () => made.destroyed,
    destroy() {
      made.destroyed = true;
    },
  };
  return made;
}

/** A tile whose content is a nested tileset, loaded, with `children`. */
const external = (options, ...children) =>
  Object.assign(tile({ renderable: false, ...options }, ...children), {
    hasTilesetContent: true,
  });

/** Tiles in a tileset: drawn content, unloaded, or failed. */
const drawn = (touched = 0) => tile({ touched, cacheNode: {} });
const unloaded = () => tile({ state: UNLOADED });

function count(root) {
  let n = 0;
  const stack = [root];
  while (stack.length > 0) {
    const t = stack.pop();
    n += 1;
    stack.push(...t.children);
  }
  return n;
}

/** A Cesium3DTileset stand-in over `root`, counting its tiles as Cesium does. */
function tileset(root, lists = {}) {
  return {
    root,
    statistics: {
      numberOfTilesTotal: count(root),
      numberOfTilesWithContentReady: 0,
    },
    _requestedTilesInFlight: [],
    _processingQueue: [],
    _requestedTiles: [],
    _selectedTiles: [],
    _selectedTilesToStyle: [],
    _emptyTiles: [],
    ...lists,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
    destroy() {
      this.destroyed = true;
    },
  };
}

/** A nested tileset that nothing uses: a few unloaded tiles. */
const idleExternal = (touched = 0) =>
  external({ touched }, unloaded(), tile({ state: FAILED }, unloaded()));

test('an unused nested tileset is put back to unloaded and the tiles under it destroyed', () => {
  const nested = idleExternal();
  const under = [
    nested.children[0],
    nested.children[1],
    nested.children[1].children[0],
  ];
  const content = nested._content;
  const kept = drawn(10);
  const set = tileset(tile({ touched: 10 }, nested, kept));

  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 1,
    destroyed: 3,
    unloaded: 0,
  });

  assert.deepEqual(nested.children, []);
  assert.equal(content.destroyed, true);
  assert.equal(nested._content, undefined);
  assert.ok(under.every((t) => t.destroyed));
  assert.equal(nested.destroyed, false);
  assert.equal(kept.destroyed, false);
  assert.deepEqual(set.root.children, [nested, kept]);
  assert.equal(set.statistics.numberOfTilesTotal, 3);
});

test('a put-back tile is one Cesium asks for again as it did before its tileset loaded', () => {
  const nested = idleExternal();
  pruneTileTree(tileset(tile({}, nested)), { olderThan: 5 });
  assert.equal(nested._contentState, UNLOADED);
  assert.equal(nested.hasTilesetContent, false);
  // Cesium's `hasUnloadedRenderableContent`: what its traversal requests.
  assert.equal(
    nested.hasRenderableContent && nested._contentState === UNLOADED,
    true,
  );
});

test('a nested tileset with drawn content anywhere under it is kept', () => {
  const deep = tile({}, unloaded(), tile({}, tile({ state: READY })));
  const nested = external({}, deep);
  const set = tileset(tile({}, nested));
  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 0,
    destroyed: 0,
    unloaded: 0,
  });
  assert.equal(nested.children.length, 1);
  assert.equal(nested._contentState, READY);
});

test('a nested tileset with a tile loading or processing under it is kept', () => {
  for (const state of [LOADING, PROCESSING]) {
    const busy = tile({ state });
    const nested = external({}, unloaded(), tile({ state: UNLOADED }, busy));
    const set = tileset(tile({}, nested));
    assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
      pruned: 0,
      destroyed: 0,
      unloaded: 0,
    });
    assert.equal(busy.destroyed, false);
  }
});

test('a nested tileset with a cached tile under it is kept, whatever its state', () => {
  const nested = external({}, tile({ state: FAILED, cacheNode: {} }));
  const set = tileset(tile({}, nested));
  assert.equal(pruneTileTree(set, { olderThan: 5 }).pruned, 0);
});

test('a nested tileset a traversal reached since the frame given is kept, as is one with a tile reached', () => {
  const touched = idleExternal(5);
  const under = external({}, unloaded(), tile({ state: UNLOADED, touched: 7 }));
  const set = tileset(tile({}, touched, under));
  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 0,
    destroyed: 0,
    unloaded: 0,
  });
  // A frame earlier, both go.
  assert.equal(pruneTileTree(set, { olderThan: 8 }).pruned, 2);
});

test('a nested tileset holding a tile in one of the tileset lists is kept', () => {
  for (const list of [
    '_requestedTilesInFlight',
    '_processingQueue',
    '_requestedTiles',
    '_selectedTiles',
    '_selectedTilesToStyle',
    '_emptyTiles',
  ]) {
    const listed = unloaded();
    const nested = external({}, listed);
    const set = tileset(tile({}, nested), { [list]: [listed] });
    assert.equal(pruneTileTree(set, { olderThan: 5 }).pruned, 0, list);
  }
});

test('the root and tiles without a loaded nested tileset are never put back', () => {
  const plain = tile({ state: UNLOADED }, unloaded());
  const root = external({}, plain);
  const set = tileset(root);
  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 0,
    destroyed: 0,
    unloaded: 0,
  });
});

test('nested tilesets inside unused ones go first, then the one around them', () => {
  const inner = idleExternal();
  const innerContent = inner._content;
  const outer = external({}, unloaded(), inner);
  const set = tileset(tile({ touched: 10 }, outer));
  const before = set.statistics.numberOfTilesTotal;
  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 2,
    destroyed: 5,
    unloaded: 0,
  });
  assert.equal(innerContent.destroyed, true);
  assert.equal(inner.destroyed, true);
  assert.deepEqual(outer.children, []);
  assert.equal(set.statistics.numberOfTilesTotal, before - 5);
});

test('a nested tileset kept for its drawn tile still loses unused ones inside it', () => {
  const inner = idleExternal();
  const outer = external({}, drawn(), inner);
  const set = tileset(tile({}, outer));
  assert.deepEqual(pruneTileTree(set, { olderThan: 5 }), {
    pruned: 1,
    destroyed: 3,
    unloaded: 0,
  });
  assert.equal(outer.children.length, 2);
  assert.deepEqual(inner.children, []);
});

/** Many unused nested tilesets under the root, each with `size` tiles. */
function wideTree(nestedCount, size) {
  const nested = [];
  for (let i = 0; i < nestedCount; i += 1) {
    const leaves = Array.from({ length: size }, unloaded);
    nested.push(external({}, ...leaves));
  }
  return tileset(tile({ touched: 10 }, ...nested));
}

test('a pass stopped by its budget carries on where it stopped and finishes', () => {
  const set = wideTree(20, 10);
  const before = set.statistics.numberOfTilesTotal;
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 5 });
  let steps = 0;
  let done = false;
  while (!done) {
    let work = 0;
    // Stop after 25 tiles walked or destroyed.
    done = pruner.step(() => ++work >= 25);
    steps += 1;
    assert.ok(steps < 100);
  }
  assert.ok(steps > 5, `took ${steps} steps`);
  assert.equal(pruner.busy, false);
  assert.deepEqual(pruner.totals, { pruned: 20, destroyed: 200, unloaded: 0 });
  assert.equal(set.statistics.numberOfTilesTotal, before - 200);
  assert.ok(set.root.children.every((t) => t.children.length === 0));
});

test('a subtree a frame used between slices is looked at again, and kept', () => {
  const nested = external({}, ...Array.from({ length: 10 }, unloaded));
  const set = tileset(tile({ touched: 10 }, nested));
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 5 });
  let work = 0;
  // Root, the nested tile and 3 of its tiles.
  assert.equal(
    pruner.step(() => ++work >= 5),
    false,
  );
  // A frame requests a tile the walk has passed.
  nested.children[0]._contentState = LOADING;
  nested.children[0]._touchedFrame = 11;
  assert.equal(pruner.step(), true);
  assert.equal(pruner.totals.pruned, 0);
  assert.equal(nested.children.length, 10);
});

test('a tile Cesium destroyed between slices starts the pass over', () => {
  const nested = external({}, ...Array.from({ length: 10 }, unloaded));
  const set = tileset(tile({ touched: 10 }, nested));
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 5 });
  let work = 0;
  pruner.step(() => ++work >= 4);
  // Cesium's own destroySubtree, for a nested tileset that expired.
  const gone = nested.children;
  for (const t of gone) t.destroy();
  nested.destroy();
  set.root.children = [];
  assert.equal(pruner.step(), true);
  assert.deepEqual(pruner.totals, { pruned: 0, destroyed: 0, unloaded: 0 });
});

/** Timers run by hand: `run()` fires what is due at `at`. */
function fakeTimers() {
  const pending = new Map();
  let id = 0;
  let at = 0;
  const add = (fn, ms, every) => {
    id += 1;
    pending.set(id, { fn, due: at + ms, every });
    return id;
  };
  const timers = {
    setInterval: (fn, ms) => add(fn, ms, ms),
    setTimeout: (fn, ms) => add(fn, ms, null),
    clearInterval: (key) => pending.delete(key),
    clearTimeout: (key) => pending.delete(key),
  };
  return {
    timers,
    get count() {
      return pending.size;
    },
    advance(ms) {
      const end = at + ms;
      for (;;) {
        let first = null;
        for (const [key, timer] of pending)
          if (timer.due <= end && (!first || timer.due < first[1].due))
            first = [key, timer];
        if (!first) break;
        const [key, timer] = first;
        at = timer.due;
        if (timer.every === null) pending.delete(key);
        else timer.due += timer.every;
        timer.fn();
      }
      at = end;
    },
  };
}

/** A tileset in a scene: `draw()` updates it as a scene tick does. */
function attached(set, options = {}) {
  let frameNumber = 0;
  let updates = 0;
  set.prePassesUpdate = function () {
    updates += 1;
  };
  const clock = fakeTimers();
  const detach = attachTileTreePruning(set, {
    timers: clock.timers,
    now: () => 0,
    ...options,
  });
  return {
    clock,
    detach,
    get updates() {
      return updates;
    },
    /** A drawn frame: the next frame number, or `number`. */
    draw(number = frameNumber + 1) {
      frameNumber = number;
      set.prePassesUpdate({ frameNumber });
    },
  };
}

test('attached, pruning starts with the first scene update and goes on timers', () => {
  const nested = idleExternal();
  const set = tileset(tile({}, nested));
  const scene = attached(set);
  assert.equal(scene.clock.count, 0);
  scene.clock.advance(10_000);
  assert.equal(nested.children.length, 2);
  scene.draw();
  assert.equal(scene.updates, 1);
  // Three ticks to have the frame recorded two ticks back, and one drawn
  // since.
  scene.clock.advance(4_000);
  scene.draw();
  scene.clock.advance(2_000);
  assert.deepEqual(nested.children, []);
  assert.equal(nested._contentState, UNLOADED);
});

test('attached, no pass starts while no frame was drawn or the tile counts are unchanged', () => {
  const first = idleExternal();
  const set = tileset(tile({}, first));
  const scene = attached(set);
  scene.draw();
  scene.clock.advance(6_000);
  // Three ticks, but no frame drawn since the one three ticks back.
  assert.equal(first.children.length, 2);
  scene.draw();
  scene.clock.advance(2_000);
  assert.deepEqual(first.children, []);
  // A nested tileset appears, the counts as they were after the pass.
  const second = idleExternal();
  set.root.children.push(second);
  for (let i = 0; i < 5; i += 1) {
    scene.draw();
    scene.clock.advance(2_000);
  }
  assert.equal(second.children.length, 2);
  // Cesium counts the tiles it loaded: the next tick prunes.
  set.statistics.numberOfTilesTotal += 4;
  scene.draw();
  scene.clock.advance(2_000);
  assert.deepEqual(second.children, []);
});

/** Count the passes over `set`: each step reads the tileset's tile lists. */
function countPasses(set) {
  const counted = { passes: 0 };
  let selected = set._selectedTiles;
  Object.defineProperty(set, '_selectedTiles', {
    get() {
      counted.passes += 1;
      return selected;
    },
    set(value) {
      selected = value;
    },
  });
  return counted;
}

test('attached, a nested tileset kept as recently used goes once it is old, though no count changed', () => {
  const nested = idleExternal();
  const set = tileset(tile({}, nested));
  const counted = countPasses(set);
  const before = set.statistics.numberOfTilesTotal;
  const scene = attached(set);
  scene.draw(); // frame 1
  scene.clock.advance(4_000);
  scene.draw(); // frame 2, in which a traversal reaches a tile under it
  nested.children[0]._touchedFrame = 2;
  scene.clock.advance(2_000);
  assert.equal(counted.passes, 1);
  assert.equal(nested.children.length, 2);
  // The counts never change; the frames ticks back reach frame 2, then pass it.
  for (const frame of [3, 4]) {
    scene.draw(frame);
    scene.clock.advance(2_000);
    assert.equal(nested.children.length, 2);
  }
  assert.equal(set.statistics.numberOfTilesTotal, before);
  scene.draw(5);
  scene.clock.advance(2_000);
  assert.deepEqual(nested.children, []);
  assert.equal(counted.passes, 4);
  // Settled: nothing left to prune later and the counts as after the pass.
  for (let i = 0; i < 5; i += 1) {
    scene.draw();
    scene.clock.advance(2_000);
  }
  assert.equal(counted.passes, 4);
});

test('a tile reached before the frame number wrapped is old', () => {
  // Cesium's frame number goes from 15,000,000 back to 1.
  const beforeWrap = idleExternal(14_999_990);
  const set = tileset(tile({}, beforeWrap));
  assert.equal(pruneTileTree(set, { olderThan: 3, frame: 9 }).pruned, 1);
});

test('across a wrap, tiles reached since the frame given are kept on both sides of it', () => {
  const lateBefore = idleExternal(14_999_998);
  const afterWrap = idleExternal(2);
  const earlyBefore = idleExternal(14_999_990);
  const never = idleExternal(0);
  const set = tileset(tile({}, lateBefore, afterWrap, earlyBefore, never));
  assert.equal(
    pruneTileTree(set, { olderThan: 14_999_995, frame: 3 }).pruned,
    2,
  );
  assert.equal(lateBefore.children.length, 2);
  assert.equal(afterWrap.children.length, 2);
  assert.deepEqual(earlyBefore.children, []);
  assert.deepEqual(never.children, []);
});

test('attached, passes go on across the frame number wrapping', () => {
  const nested = idleExternal(14_999_990);
  const set = tileset(tile({}, nested));
  const scene = attached(set);
  scene.draw(14_999_999);
  scene.clock.advance(4_000);
  // The next frame after 15,000,000 is 1: a later frame with a smaller number.
  scene.draw(15_000_000);
  scene.draw(1);
  nested.children[0]._touchedFrame = 1;
  scene.clock.advance(2_000);
  assert.equal(nested.children.length, 2);
  for (const frame of [2, 3]) {
    scene.draw(frame);
    scene.clock.advance(2_000);
    assert.equal(nested.children.length, 2);
  }
  scene.draw(4);
  scene.clock.advance(2_000);
  assert.deepEqual(nested.children, []);
});

test('attached, a pass that throws lets the error through and the next tick prunes', () => {
  const nested = idleExternal();
  const set = tileset(tile({}, nested));
  let children = nested.children;
  let fail = true;
  Object.defineProperty(nested, 'children', {
    get() {
      if (fail) {
        fail = false;
        throw new Error('walk failed');
      }
      return children;
    },
    set(value) {
      children = value;
    },
  });
  const scene = attached(set);
  scene.draw();
  scene.clock.advance(4_000);
  scene.draw();
  assert.throws(() => scene.clock.advance(2_000), /walk failed/);
  assert.equal(children.length, 2);
  scene.draw();
  scene.clock.advance(2_000);
  assert.deepEqual(children, []);
});

test('attached, a long pass runs in slices on timers between frames', () => {
  const set = wideTree(20, 10);
  let time = 0;
  const scene = attached(set, {
    now: () => (time += 1),
    sliceMs: 10,
    checkEvery: 1,
  });
  scene.draw();
  scene.clock.advance(4_000);
  scene.draw();
  scene.clock.advance(2_000);
  // The first slice ran inside the tick; the rest wait for their timer.
  assert.ok(set.root.children.some((t) => t.children.length > 0));
  assert.ok(scene.clock.count >= 2);
  scene.clock.advance(5_000);
  assert.ok(set.root.children.every((t) => t.children.length === 0));
});

test('destroying the tileset stops pruning and destroys the tiles already taken out', () => {
  const set = wideTree(5, 10);
  let time = 0;
  const scene = attached(set, {
    now: () => (time += 1),
    sliceMs: 10,
    checkEvery: 1,
  });
  const leaves = set.root.children.flatMap((t) => t.children);
  scene.draw();
  scene.clock.advance(4_000);
  scene.draw();
  scene.clock.advance(2_000);
  scene.clock.advance(200);
  set.destroy();
  assert.equal(scene.clock.count, 0);
  assert.equal(set.destroyed, true);
  // Every tile the pass detached is destroyed; the rest go with the tileset.
  const taken = set.root.children.filter((t) => t.children.length === 0);
  assert.ok(taken.length > 0);
  assert.ok(
    leaves.filter((t) => !t.destroyed).length <= (5 - taken.length) * 10,
  );
});

test('detaching gives the tileset its own update back', () => {
  const set = tileset(tile({}));
  const own = () => {};
  set.prePassesUpdate = own;
  const detach = attachTileTreePruning(set, { timers: fakeTimers().timers });
  assert.notEqual(set.prePassesUpdate, own);
  detach();
  assert.equal(set.prePassesUpdate, own);
});

test('a tileset stand-in that never updates in a scene is left alone', () => {
  const set = tileset(tile({}));
  const clock = fakeTimers();
  attachTileTreePruning(set, { timers: clock.timers })();
  assert.equal(clock.count, 0);
  assert.equal('prePassesUpdate' in set, false);
});

test('with real Cesium tiles, a pruned nested tileset loads again under the same tile', async () => {
  const box = [0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100];
  const rootJson = {
    asset: { version: '1.1' },
    geometricError: 1000,
    root: {
      boundingVolume: { box },
      geometricError: 500,
      refine: 'REPLACE',
      children: [
        {
          boundingVolume: { box },
          geometricError: 100,
          content: { uri: 'nested.json' },
        },
      ],
    },
  };
  const nestedJson = {
    asset: { version: '1.1' },
    geometricError: 100,
    root: {
      boundingVolume: { box },
      geometricError: 50,
      children: [
        {
          boundingVolume: { box },
          geometricError: 0,
          content: { uri: 'a.glb' },
        },
        {
          boundingVolume: { box },
          geometricError: 0,
          content: { uri: 'b.glb' },
        },
      ],
    },
  };
  const set = new Cesium.Cesium3DTileset({});
  set._root = set.loadTileset(
    new Cesium.Resource({ url: 'https://tiles.invalid/root.json' }),
    rootJson,
  );
  const holder = set.root.children[0];
  assert.equal(holder.hasUnloadedRenderableContent, true);
  // Cesium's own request and processing, with the nested tileset's bytes
  // answered here: the request goes through a clone of the tile's resource.
  const bytes = new TextEncoder().encode(JSON.stringify(nestedJson)).buffer;
  const own = holder._contentResource;
  own.clone = function () {
    const copy = Cesium.Resource.prototype.clone.call(this);
    copy.fetchArrayBuffer = () => Promise.resolve(bytes.slice(0));
    return copy;
  };
  const load = async () => {
    await holder.requestContent();
    holder.process(set, { commandList: [] });
  };

  await load();
  assert.equal(holder.hasTilesetContent, true);
  assert.equal(holder.contentReady, true);
  assert.equal(holder.children.length, 1);
  assert.equal(holder.children[0].children.length, 2);
  assert.equal(set.statistics.numberOfTilesTotal, 5);
  const under = [holder.children[0], ...holder.children[0].children];
  const content = holder.content;

  assert.deepEqual(pruneTileTree(set, { olderThan: 1, frame: 1 }), {
    pruned: 1,
    destroyed: 3,
    unloaded: 0,
  });
  assert.ok(under.every((t) => t.isDestroyed()));
  assert.equal(content.isDestroyed(), true);
  assert.equal(holder.isDestroyed(), false);
  assert.deepEqual(holder.children, []);
  assert.equal(holder.hasTilesetContent, false);
  assert.equal(holder.hasUnloadedRenderableContent, true);
  assert.equal(set.statistics.numberOfTilesTotal, 2);
  assert.equal(set.statistics.numberOfTilesWithContentReady, 0);
  assert.deepEqual(set.root.children, [holder]);

  await load();
  assert.equal(holder.hasTilesetContent, true);
  assert.equal(holder.hasUnloadedRenderableContent, false);
  assert.equal(holder.contentReady, true);
  assert.equal(holder.children.length, 1);
  const again = holder.children[0];
  assert.equal(again.parent, holder);
  assert.equal(again.children.length, 2);
  assert.ok(again.children.every((t) => t.hasUnloadedRenderableContent));
  assert.equal(set.statistics.numberOfTilesTotal, 5);
});

/**
 * A tileset stand-in with a cache, as Cesium's: `unloadTile` takes a tile off
 * the list and calls back; the statistics count what is loaded.
 */
function cachedTileset(root) {
  const set = tileset(root);
  set.unloadEvents = [];
  set.decremented = [];
  set._statistics = set.statistics;
  set._statistics.numberOfTilesWithContentReady = 0;
  set._statistics.decrementLoadCounts = (content) =>
    set.decremented.push(content);
  set.tileUnload = { raiseEvent: (t) => set.unloadEvents.push(t) };
  set._cache = {
    unloadTile(ts, t, callback) {
      if (t.cacheNode === undefined) return;
      t.cacheNode = undefined;
      callback(ts, t);
    },
  };
  return set;
}

/** A tile whose drawn content is in the cache, last reached in `touched`. */
function cached(touched) {
  const made = tile({ touched, cacheNode: {} });
  made.content = made._content;
  made.unloadContent = () => {
    made._content.destroy();
    made._contentState = UNLOADED;
  };
  return made;
}

test('given staleBefore, cached content nothing reached since goes, with its nested tileset', () => {
  const old = [cached(2), cached(3)];
  const nested = external(
    { touched: 3 },
    tile({ state: UNLOADED, touched: 3 }, ...old),
  );
  const set = cachedTileset(tile({ touched: 10 }, nested));
  set.statistics.numberOfTilesWithContentReady = 2;
  assert.deepEqual(
    pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }),
    { pruned: 1, destroyed: 3, unloaded: 2 },
  );
  assert.ok(old.every((t) => t.cacheNode === undefined));
  assert.ok(old.every((t) => t._content.destroyed));
  assert.deepEqual(set.unloadEvents, old.reverse());
  assert.equal(set.decremented.length, 2);
  assert.equal(set.statistics.numberOfTilesWithContentReady, 0);
  assert.deepEqual(nested.children, []);
  assert.equal(nested._contentState, UNLOADED);
});

test('without staleBefore, or reached since it, cached content keeps its nested tileset', () => {
  for (const options of [
    { olderThan: 8, frame: 10 },
    { olderThan: 8, staleBefore: 3, frame: 10 },
  ]) {
    const nested = external({}, cached(2), cached(3));
    const set = cachedTileset(tile({}, nested));
    assert.deepEqual(pruneTileTree(set, options), {
      pruned: 0,
      destroyed: 0,
      unloaded: 0,
    });
    assert.equal(nested.children.length, 2);
    assert.ok(nested.children.every((t) => t.cacheNode !== undefined));
  }
});

test('cached content stays beside a tile loading, processing or in a tileset list', () => {
  const makers = [
    () => [tile({ state: LOADING })],
    () => [tile({ state: PROCESSING })],
    // Loaded content outside the cache is not Cesium's to unload.
    () => [tile({})],
  ];
  for (const make of makers) {
    const nested = external({}, cached(1), ...make());
    const set = cachedTileset(tile({}, nested));
    const totals = pruneTileTree(set, {
      olderThan: 8,
      staleBefore: 4,
      frame: 10,
    });
    assert.deepEqual(totals, { pruned: 0, destroyed: 0, unloaded: 0 });
  }
  const selected = cached(1);
  const nested = external({}, cached(1), selected);
  const set = cachedTileset(tile({}, nested));
  set._selectedTiles = [selected];
  assert.equal(
    pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }).unloaded,
    0,
  );
});

test('an old nested tileset goes from inside one kept for content reached since staleBefore', () => {
  const inner = external({}, cached(1), cached(2));
  const fresh = cached(9);
  const outer = external({}, tile({ state: UNLOADED }, inner), fresh);
  const set = cachedTileset(tile({}, outer));
  assert.deepEqual(
    pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }),
    { pruned: 1, destroyed: 2, unloaded: 2 },
  );
  assert.deepEqual(inner.children, []);
  assert.equal(outer.children.length, 2);
  assert.notEqual(fresh.cacheNode, undefined);
});

test('a nested tileset only aged-out content kept is pruned whole, with the one inside it', () => {
  const inner = external({}, cached(1));
  const outer = external({}, tile({ state: UNLOADED }, inner), cached(2));
  const set = cachedTileset(tile({}, outer));
  assert.deepEqual(
    pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }),
    { pruned: 2, destroyed: 4, unloaded: 2 },
  );
  assert.deepEqual(outer.children, []);
});

test('across a wrap, staleBefore keeps content reached on both sides of it', () => {
  // Frame numbers wrapped from 15,000,000 to 1 since frame 14,999,990.
  for (const touched of [14_999_995, 3]) {
    const nested = external({}, cached(touched));
    const set = cachedTileset(tile({}, nested));
    const totals = pruneTileTree(set, {
      olderThan: 8,
      staleBefore: 14_999_990,
      frame: 10,
    });
    assert.equal(totals.unloaded, 0);
  }
  const nested = external({}, cached(14_999_980));
  const set = cachedTileset(tile({}, nested));
  assert.equal(
    pruneTileTree(set, { olderThan: 8, staleBefore: 14_999_990, frame: 10 })
      .unloaded,
    1,
  );
});

test('attached, cached content ages out only while the tree is over its tile limit', () => {
  for (const [limit, gone] of [
    [100, false],
    [3, true],
  ]) {
    const nested = external({}, cached(1), cached(1));
    const set = cachedTileset(tile({}, nested));
    const scene = attached(set, { ageOutTiles: limit, ageOutMs: 10_000 });
    // 2 s ticks: the frame 10 s back is known after six, and nothing in the
    // nested tileset is reached after frame 1. An ageing pass that found
    // nothing old enough waits another 10 s: within twice `ageOutMs`.
    for (let i = 0; i < 12; i += 1) {
      scene.draw();
      scene.clock.advance(2_000);
    }
    assert.equal(nested.children.length === 0, gone, `limit ${limit}`);
  }
});

test('attached, content reached within ageOutMs stays, however big the tree', () => {
  const kept = cached(1);
  const nested = external({}, kept);
  const set = cachedTileset(tile({}, nested));
  const scene = attached(set, { ageOutTiles: 1, ageOutMs: 10_000 });
  for (let i = 0; i < 8; i += 1) {
    scene.draw();
    kept._touchedFrame = i + 1;
    scene.clock.advance(2_000);
  }
  assert.equal(nested.children.length, 1);
  assert.notEqual(kept.cacheNode, undefined);
});

test('with real Cesium tiles and cache, aged-out content is unloaded as Cesium unloads it', async () => {
  const box = [0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100];
  const rootJson = {
    asset: { version: '1.1' },
    geometricError: 1000,
    root: {
      boundingVolume: { box },
      geometricError: 500,
      refine: 'REPLACE',
      children: [
        {
          boundingVolume: { box },
          geometricError: 100,
          content: { uri: 'nested.json' },
        },
      ],
    },
  };
  const nestedJson = {
    asset: { version: '1.1' },
    geometricError: 100,
    root: {
      boundingVolume: { box },
      geometricError: 50,
      children: [
        {
          boundingVolume: { box },
          geometricError: 0,
          content: { uri: 'a.glb' },
        },
      ],
    },
  };
  const set = new Cesium.Cesium3DTileset({});
  set._root = set.loadTileset(
    new Cesium.Resource({ url: 'https://tiles.invalid/root.json' }),
    rootJson,
  );
  const holder = set.root.children[0];
  const bytes = new TextEncoder().encode(JSON.stringify(nestedJson)).buffer;
  const own = holder._contentResource;
  own.clone = function () {
    const copy = Cesium.Resource.prototype.clone.call(this);
    copy.fetchArrayBuffer = () => Promise.resolve(bytes.slice(0));
    return copy;
  };
  await holder.requestContent();
  holder.process(set, { commandList: [] });
  const leaf = holder.children[0].children[0];
  // Content as a loaded glTF's counts it, in the cache as Cesium puts it.
  let destroyed = false;
  const content = {
    featuresLength: 0,
    pointsLength: 0,
    trianglesLength: 0,
    geometryByteLength: 1000,
    texturesByteLength: 500,
    batchTableByteLength: 0,
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
    },
  };
  leaf._content = content;
  leaf._contentState = READY;
  leaf._touchedFrame = 2;
  set.statistics.incrementLoadCounts(content);
  set.statistics.numberOfTilesWithContentReady += 1;
  set._cache.add(leaf);
  const unloads = [];
  set.tileUnload.addEventListener((t) => unloads.push(t));

  assert.deepEqual(
    pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }),
    { pruned: 1, destroyed: 2, unloaded: 1 },
  );
  assert.equal(destroyed, true);
  assert.deepEqual(unloads, [leaf]);
  assert.equal(leaf.cacheNode, undefined);
  // Only the sentinel is left in the cache's list.
  assert.equal(set._cache._list.length, 1);
  assert.equal(set.statistics.numberOfTilesWithContentReady, 0);
  assert.equal(set.statistics.geometryByteLength, 0);
  assert.equal(set.statistics.texturesByteLength, 0);
  assert.equal(set.statistics.numberOfTilesTotal, 2);
  assert.equal(holder.hasUnloadedRenderableContent, true);
});

test('a cached tile not ready (a refresh under way, cancelled or failed) keeps its nested tileset', () => {
  for (const state of [4, FAILED]) {
    const odd = cached(1);
    odd._contentState = state;
    const nested = external({}, cached(1), odd);
    const set = cachedTileset(tile({}, nested));
    assert.deepEqual(
      pruneTileTree(set, { olderThan: 8, staleBefore: 4, frame: 10 }),
      { pruned: 0, destroyed: 0, unloaded: 0 },
    );
  }
});

test('cached content reached between slices keeps its nested tileset from ageing out', () => {
  const late = cached(1);
  const nested = external({}, cached(1), late, unloaded(), unloaded());
  const set = cachedTileset(tile({}, nested));
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 8, staleBefore: 4, latestFrame: () => 10 });
  // The walk stops after its first tile, and a frame reaches `late`.
  assert.equal(
    pruner.step(() => true),
    false,
  );
  late._touchedFrame = 10;
  while (!pruner.step()) {}
  assert.deepEqual(pruner.totals, { pruned: 0, destroyed: 0, unloaded: 0 });
  assert.equal(nested.children.length, 4);
});

test('aged-out tiles leave the cache as they are destroyed, in the slices that destroy them', () => {
  const tiles = Array.from({ length: 6 }, () => cached(1));
  const nested = external({}, ...tiles);
  const set = cachedTileset(tile({}, nested));
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 8, staleBefore: 4, latestFrame: () => 10 });
  let slices = 0;
  let steps = 0;
  // Each slice stops after two work units.
  while (!pruner.step(() => ++steps % 2 === 0)) slices += 1;
  assert.ok(slices > 3, `${slices} slices`);
  assert.deepEqual(pruner.totals, { pruned: 1, destroyed: 6, unloaded: 6 });
  assert.ok(tiles.every((t) => t.cacheNode === undefined && t.destroyed));
});

test('attached, an ageing pass that unloaded nothing waits before the next', () => {
  // A tree over the limit with nothing old enough: content reached each tick.
  const kept = cached(1);
  const set = cachedTileset(tile({}, external({}, kept)));
  const counted = countPasses(set);
  const scene = attached(set, { ageOutTiles: 1, ageOutMs: 10_000 });
  for (let i = 0; i < 30; i += 1) {
    scene.draw();
    kept._touchedFrame = i + 1;
    scene.clock.advance(2_000);
  }
  // 30 ticks over the limit: the window shortens to the recent frames (three
  // ticks), and an idle ageing pass then waits that long: about one pass in
  // three ticks, not one a tick.
  assert.ok(counted.passes <= 12, `${counted.passes} passes`);
  assert.ok(counted.passes >= 6, `${counted.passes} passes`);
});

test('attached, a tree still over its limit after ageing shortens the window, down to the recent frames', () => {
  // A minute's window, but a tree always over its limit: content left 10 s
  // ago goes well within the minute.
  const left = cached(1);
  const nested = external({}, left);
  const set = cachedTileset(tile({}, nested));
  const scene = attached(set, { ageOutTiles: 1, ageOutMs: 60_000 });
  let tick = 0;
  for (; tick < 40; tick += 1) {
    scene.draw();
    // Reached for the first 20 s, then left behind.
    if (tick < 10) left._touchedFrame = tick + 1;
    scene.clock.advance(2_000);
    if (nested.children.length === 0) break;
  }
  assert.equal(nested.children.length, 0);
  // Left at tick 10: gone within a few halvings of the window, not after a
  // minute (tick 40).
  assert.ok(tick < 20, `gone at tick ${tick}`);
  assert.ok(tick > 10, `gone at tick ${tick}`);
});

test('attached, the shortest window is the recent frames: content reached since stays', () => {
  const kept = cached(1);
  const nested = external({}, kept);
  const set = cachedTileset(tile({}, nested));
  const scene = attached(set, { ageOutTiles: 1, ageOutMs: 60_000 });
  for (let i = 0; i < 40; i += 1) {
    scene.draw();
    // Reached every other tick: always within the last two ticks.
    if (i % 2 === 0) kept._touchedFrame = i + 1;
    scene.clock.advance(2_000);
  }
  assert.equal(nested.children.length, 1);
});
