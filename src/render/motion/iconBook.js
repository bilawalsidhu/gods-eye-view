/**
 * @module render/motion/iconBook
 * @description The icons a layer draws, as it last drew them: each icon item
 * by its id, until when its motion holds, and the renderer draw set they go
 * to. A layer reads its own icons back from here (where a moving one is now
 * and its course, its focus, whether a pick is its own), never from the
 * renderer, and replans the ones whose motion ran out.
 *
 * Positions and courses come from the shared evaluator (`iconMotion.js`), on
 * the set's motion clock: pass the same epoch ms the set draws at (wall time
 * less its `delayMs` for a live clock, the frame port's time for a scene
 * clock). An item's course eases only by its `courseGlide`.
 */
import { MotionClock, MotionPath, iconCourse } from './iconMotion.js';

/**
 * @param {import('../contract/draw').DrawSet<object>|null} [drawSet] Where
 *   the icons are drawn; none keeps them only here (tests).
 * @param {{capabilities?: ReadonlySet<string>|null}} [options] The
 *   renderer's capabilities (`Renderer.capabilities`); without
 *   `motionSegments` or `courseGlide` an icon is read where, and with the
 *   course, it is drawn. None given reads both as drawn.
 */
export function createIconBook(drawSet = null, { capabilities = null } = {}) {
  const motionSegments = capabilities?.has('motionSegments') ?? true;
  const courseGlide = capabilities?.has('courseGlide') ?? true;
  const items = new Map();
  // Each id's motion in a shape of its own, read per frame (`MotionPath`).
  const paths = new Map();
  const bookClock = new MotionClock();
  // Until when (epoch ms) each item's motion holds, for those given one.
  const expiries = new Map();
  // The drawn ids in order, kept while no id comes or goes (`idList`).
  let idList = null;
  // The items put in a `batch`, by id, written to the set as it ends
  // (null outside one); one map kept, as a batch may run every frame.
  const batched = new Map();
  let pending = null;
  let batches = 0;
  /** Write items to the set, or keep them for the batch's one write. */
  function draw(list, options) {
    if (pending) for (const item of list) pending.set(item.id, item);
    else if (options === undefined) drawSet?.upsert(list);
    else drawSet?.upsert(list, options);
  }
  /** Write what the batch has put so far, so what comes next follows it. */
  function flushBatch() {
    if (!batched.size) return;
    const list = [...batched.values()];
    batched.clear();
    try {
      drawSet?.upsert(list);
    } catch (error) {
      // The set refused the write whole: each item is written alone, as
      // unbatched, so only those refused are not drawn (the first refusal
      // goes on).
      if (list.length === 1) throw error;
      let refused = null;
      for (const item of list)
        try {
          drawSet.upsert([item]);
        } catch (itemError) {
          refused ??= itemError;
        }
      if (refused) throw refused;
    }
  }
  // Reusable scan state + non-shrinking iterable view so `dueIterable()` scans
  // `expiries` via `Map.prototype.forEach` with zero `[id, at]` tuple,
  // iterator, or V8 array-regrowth allocations across arbitrary 0 <-> N swings.
  let dueT = 0;
  let dueSkip = null;
  let dueOut = null;
  let dueCount = 0;
  const dueViewBuf = [];
  let dueViewLen = 0;
  let dueViewIterIdx = 0;
  const dueIterResult = { value: undefined, done: false };
  const dueIterator = {
    next() {
      if (dueViewIterIdx < dueViewLen) {
        dueIterResult.value = dueViewBuf[dueViewIterIdx++];
        dueIterResult.done = false;
        return dueIterResult;
      }
      dueIterResult.value = undefined;
      dueIterResult.done = true;
      return dueIterResult;
    },
  };
  const dueView = {
    get length() {
      return dueViewLen;
    },
    [Symbol.iterator]() {
      dueViewIterIdx = 0;
      return dueIterator;
    },
  };
  function collectDue(at, id) {
    if (at <= dueT && !(dueSkip && dueSkip.has(id))) {
      dueOut[dueCount++] = id;
    }
  }

  /** An item as the renderer draws it. */
  function asDrawn(item) {
    if (motionSegments && courseGlide) return item;
    const { motion, courseGlide: glide, ...rest } = item;
    return {
      ...rest,
      ...(motionSegments ? { motion } : null),
      ...(courseGlide ? { courseGlide: glide } : null),
    };
  }

  const book = {
    /** The draw set's id, or null. */
    setId: drawSet?.id ?? null,
    get show() {
      return drawSet ? drawSet.show : true;
    },
    set show(value) {
      if (drawSet) drawSet.show = value;
    },
    /** How many icons are drawn. */
    get size() {
      return items.size;
    },
    /** The drawn ids, in the order first drawn. */
    ids: () => [...items.keys()],
    /**
     * The drawn ids, in the order first drawn, as one array kept until an id
     * is drawn anew or removed: for per-frame readers, which must not change
     * it or keep it past the frame.
     * @returns {ReadonlyArray<string>}
     */
    idList: () => (idList ??= [...items.keys()]),
    /** Whether an id is drawn. */
    has: (id) => items.has(id),
    /** The item drawn under an id, or undefined. */
    item: (id) => items.get(id),
    /**
     * Draw an item (anew, or as it now is). `expiresAt` (epoch ms on the
     * motion clock) is when its motion stops being what the layer would
     * plan, for `due` (`Infinity`: planned, never due); `null` drops it, and
     * omitted (a restyle) keeps what the item had.
     */
    put(item, { expiresAt } = {}) {
      if (
        expiresAt !== undefined &&
        expiresAt !== null &&
        (typeof expiresAt !== 'number' || Number.isNaN(expiresAt))
      )
        throw new TypeError(`expiresAt must be epoch ms, not ${expiresAt}`);
      if (!items.has(item.id)) idList = null;
      items.set(item.id, item);
      if (expiresAt === null) expiries.delete(item.id);
      else if (expiresAt !== undefined) expiries.set(item.id, expiresAt);
      if (pending) pending.set(item.id, item);
      else drawSet?.upsert([item]);
    },
    /**
     * Draw several items at once, as `put` draws one (a restyle: each keeps
     * its motion's expiry), in one write to the set.
     */
    putMany(list, options) {
      if (!list.length) return;
      for (const item of list) {
        if (!items.has(item.id)) idList = null;
        items.set(item.id, item);
      }
      draw(list, options);
    },
    /**
     * Run `fn`, writing the items it puts to the set once as it ends, in
     * one write (each as last put), rather than once a put: what a pass
     * replanning many icons puts (a seek moving every vessel). The book
     * reads each as put at once. Batches inside one write with it.
     * @template A, T
     * @param {(arg: A) => T} fn
     * @param {A} [arg] Passed to `fn`, so a per-frame caller makes no closure.
     * @returns {T}
     */
    batch(fn, arg) {
      if (batches === 0) pending = batched;
      batches += 1;
      let threw = true;
      try {
        const result = fn(arg);
        threw = false;
        return result;
      } finally {
        batches -= 1;
        if (batches === 0 && pending) {
          pending = null;
          if (!threw) flushBatch();
          else
            try {
              flushBatch();
            } catch {
              // `fn`'s own error is the one that goes on.
            }
        }
      }
    },
    remove(id) {
      expiries.delete(id);
      pending?.delete(id);
      paths.delete(id);
      if (items.delete(id)) {
        // The set removes in order with what the batch put before (a row
        // removed takes the place of its set's last).
        if (pending) flushBatch();
        idList = null;
        drawSet?.remove([id]);
      }
    },
    /**
     * When an id's motion runs out (epoch ms; `Infinity`: never), or
     * undefined while it was never given one (not planned).
     */
    expiresAt: (id) => expiries.get(id),
    /** The ids whose motion ran out by `t` (epoch ms), to plan afresh. */
    due(t, skipSet = null, out = null) {
      const ids = out ?? [];
      dueT = t;
      dueSkip = skipSet;
      dueOut = ids;
      dueCount = 0;
      expiries.forEach(collectDue);
      if (ids.length !== dueCount) ids.length = dueCount;
      dueSkip = null;
      dueOut = null;
      return ids;
    },
    /**
     * Zero-allocation iterable view of due ids (never shrinks its backing
     * storage across empty/nonempty swings; callers consume before the next
     * call without retaining the view).
     */
    dueIterable(t, skipSet = null) {
      const prevLen = dueViewLen;
      dueT = t;
      dueSkip = skipSet;
      dueOut = dueViewBuf;
      dueCount = 0;
      expiries.forEach(collectDue);
      for (let i = dueCount; i < prevLen; i += 1) dueViewBuf[i] = undefined;
      dueViewLen = dueCount;
      dueSkip = null;
      dueOut = null;
      return dueView;
    },
    /**
     * Where an id's icon is drawn at `t` (epoch ms), ECEF, or null: written
     * into `result` when given, allocating nothing (it is read per frame).
     * Without `motionSegments` the icon is where its item puts it, as drawn.
     */
    position(id, t, result) {
      bookClock.t = +t;
      return book.positionAt(id, bookClock, result);
    },
    /**
     * Where an id is drawn at `clock.t` (a kept `MotionClock`), into
     * `result`, or null: for a reader working out a new time per icon.
     */
    positionAt(id, clock, result) {
      const item = items.get(id);
      if (!item?.pos) return null;
      // Read from the id's kept path (`MotionPath`), filled again when its
      // item's segment or position is another object.
      let path = paths.get(id);
      if (!path) {
        path = new MotionPath();
        paths.set(id, path);
      }
      const segment = motionSegments ? item.motion : undefined;
      if (!path.filled || path.segment !== segment || path.pos !== item.pos)
        path.fill(segment, item.pos);
      return path.at(clock, result);
    },
    /** The course an id's icon is drawn with at `t`, or null. */
    course(id, t) {
      const item = items.get(id);
      return item ? iconCourse(asDrawn(item), t) : null;
    },
    /** An icon's focus emphasis, 1 when not de-emphasised. */
    focus: (id) => items.get(id)?.focus ?? 1,
    setFocus(id, factor) {
      const item = items.get(id);
      if (item) book.put({ ...item, focus: factor });
    },
    dispose() {
      pending = null;
      batched.clear();
      items.clear();
      paths.clear();
      idList = null;
      expiries.clear();
      dueViewBuf.length = 0;
      dueViewLen = 0;
      dueIterResult.value = undefined;
      drawSet?.dispose();
    },
  };
  return book;
}
