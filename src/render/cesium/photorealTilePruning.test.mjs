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
  assert.deepEqual(pruner.totals, { pruned: 20, destroyed: 200 });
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
  assert.deepEqual(pruner.totals, { pruned: 0, destroyed: 0 });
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

test('revalidating a 10,000-child subtree stays strictly within the step budget', () => {
  let stateReads = 0;
  const countedUnloaded = () => {
    const t = unloaded();
    let state = t._contentState;
    Object.defineProperty(t, '_contentState', {
      get() {
        stateReads += 1;
        return state;
      },
      set(value) {
        state = value;
      },
    });
    return t;
  };
  const N = 10_000;
  const children = Array.from({ length: N }, countedUnloaded);
  const nested = external({}, ...children);
  const set = tileset(tile({ touched: 10 }, nested));
  const pruner = createTileTreePruner(set, { checkEvery: 64 });
  pruner.begin({ olderThan: 5, latestFrame: () => 10 });

  let steps = 0;
  let maxReadsInStep = 0;
  let done = false;
  while (!done) {
    const before = stateReads;
    let checks = 0;
    // Allow 2 clock checks = 128 work units per step.
    done = pruner.step(() => ++checks >= 2);
    const delta = stateReads - before;
    if (delta > maxReadsInStep) maxReadsInStep = delta;
    steps += 1;
    assert.ok(steps < 5000, 'bounded total steps');
  }
  assert.ok(
    maxReadsInStep <= 200,
    `each step stays bounded (got ${maxReadsInStep} reads; old subtreeUse did 10,018)`,
  );
  assert.deepEqual(pruner.totals, { pruned: 1, destroyed: N });
  assert.equal(nested.children.length, 0);
  assert.equal(set.statistics.numberOfTilesTotal, 2);
});

test('large held tile lists are collected incrementally inside the step budget', () => {
  const N = 2_000;
  const heldLeaf = unloaded();
  const nested = external({}, unloaded(), heldLeaf);
  const other = Array.from({ length: N }, unloaded);
  const rawSelected = [...other, heldLeaf];
  let listReads = 0;
  const selectedProxy = new Proxy(rawSelected, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) listReads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  const set = tileset(tile({ touched: 10 }, nested), {
    _selectedTiles: selectedProxy,
  });
  const pruner = createTileTreePruner(set, { checkEvery: 1 });
  pruner.begin({ olderThan: 5, latestFrame: () => 10 });

  let maxListReadsInStep = 0;
  let done = false;
  let steps = 0;
  while (!done) {
    const before = listReads;
    let work = 0;
    done = pruner.step(() => ++work >= 50);
    const delta = listReads - before;
    if (delta > maxListReadsInStep) maxListReadsInStep = delta;
    steps += 1;
    assert.ok(steps < 200);
  }
  assert.ok(
    maxListReadsInStep <= 60,
    `held-list reads stay within step budget (got ${maxListReadsInStep})`,
  );
  assert.equal(pruner.totals.pruned, 0, 'held leaf prevents pruning');
  assert.equal(nested.children.length, 2);
});

test('incremental revalidation rechecks liveness and held descendants before detach', () => {
  // Case 1: candidate root becomes recently touched mid-revalidation.
  {
    const children = Array.from({ length: 120 }, unloaded);
    const nested = external({}, ...children);
    for (const c of children) c.parent = nested;
    const set = tileset(tile({ touched: 10 }, nested));
    const pruner = createTileTreePruner(set, { checkEvery: 1 });
    pruner.begin({ olderThan: 5, latestFrame: () => 11 });
    // Walk through DFS across multiple slices into mid-revalidation.
    let work = 0;
    pruner.step(() => ++work >= 60);
    work = 0;
    pruner.step(() => ++work >= 120);
    // Revalidation is now underway; simulate a traversal touching `nested`.
    nested._touchedFrame = 11;
    assert.equal(pruner.step(), true);
    assert.equal(pruner.totals.pruned, 0, 'kept when touched mid-revalidation');
    assert.equal(pruner.keptAsRecent, true);
    assert.equal(nested.children.length, 120);
  }

  // Case 2: a child already passed during revalidation enters _selectedTiles before detach.
  {
    const children = Array.from({ length: 120 }, unloaded);
    const nested = external({}, ...children);
    for (const c of children) c.parent = nested;
    const set = tileset(tile({ touched: 10 }, nested));
    const pruner = createTileTreePruner(set, { checkEvery: 1 });
    pruner.begin({ olderThan: 5, latestFrame: () => 11 });
    // Slice 1: enter root, nested, first 58 children.
    let work = 0;
    assert.equal(
      pruner.step(() => ++work >= 60),
      false,
    );
    // Slice 2: finish DFS of children 58..119, start revalidation, check children 0..20.
    work = 0;
    assert.equal(
      pruner.step(() => ++work >= 150),
      false,
    );
    // Child 0 (already checked during revalidation!) becomes held before final detach.
    set._selectedTiles.push(children[0]);
    assert.equal(pruner.step(), true);
    assert.equal(
      pruner.totals.pruned,
      0,
      'kept when an already-checked child becomes held before detach',
    );
    assert.equal(nested.children.length, 120);
  }
});
