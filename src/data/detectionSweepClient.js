/**
 * How detection's paint reaches its sweep (`detectionSweep.js`): in a
 * module worker where the platform has module workers
 * (`detectionSweepWorker.js`), else in place, the same engine code. The
 * choice is the platform's: nothing switches it.
 *
 * A paint fills one input (`beginFrame`, then a job a source as its
 * collection reaches each, `rows`), and reads each source's rows from a
 * result (`DetectionSweepResult`):
 *
 * - in place, the job is swept as it is added, against the page's own
 *   source, and its rows are this paint's;
 * - through a worker, the input is sent once the collection is done
 *   (`endFrame`) with each source's changes (`DetectionSource.writeMessage`,
 *   applied to the worker's `DetectionSourceMirror`), and a source's rows
 *   are those of the newest result answering this generation, the same
 *   collection and the same flags: none until one has come back, which the
 *   paint takes as no rows to read and collects the source itself.
 *
 * Messages carry typed arrays moved, never copied: inputs, results and the
 * sources' messages each go back to where they were written once read, and
 * are written again (no steady-state allocation). At most two inputs are
 * in flight; a paint while two are sends none, and the next one sent
 * carries every change since (the newest input wins).
 *
 * A generation (`advance`) drops results of an older one: a camera cut, a
 * change of mode, density or layers, a resize, teardown.
 */
import {
  DetectionSourceMirror,
  detectionMessageTransfer,
} from './detectionSource.js';
import {
  DetectionSweepEngine,
  DetectionSweepInput,
  DetectionSweepResult,
  IN_FLAGS,
  JOB_MODE,
  JOB_STRIDE,
  MODE_COLLECT,
  MODE_REUSE,
  RJOB_MAX_COUNT,
  RJOB_MODE,
  RJOB_SEED,
  RJOB_STRIDE,
  RJOB_SWEPT,
} from './detectionSweep.js';

/** Inputs in flight to a worker at most. */
const MAX_IN_FLIGHT = 2;
/** Paints a source may go unread before it is forgotten (and its mirror). */
const SOURCE_IDLE_PAINTS = 300;
/** Paints between looks for sources gone unread. */
const IDLE_SCAN_PAINTS = 64;
/**
 * Paints a result may be behind and still be read: an older one (a worker
 * that stalled) is not, and the paint collects its sources itself.
 */
const RESULT_MAX_AGE_PAINTS = 6;

/** A module worker of the sweep, or null where there is none. */
function defaultWorker() {
  if (typeof Worker !== 'function') return null;
  try {
    return new Worker(new URL('./detectionSweepWorker.js', import.meta.url), {
      type: 'module',
    });
  } catch {
    return null;
  }
}

/**
 * A transport over a worker: `post(message, transfer)` and `onMessage(fn)`.
 * @param {Worker} worker
 */
function workerTransport(worker) {
  let handler = null;
  let failed = false;
  worker.onmessage = (event) => handler?.(event.data);
  worker.onerror = () => {
    // A worker that failed (its module did not load, say) answers no more:
    // the paint collects its sources itself from then on.
    failed = true;
  };
  return {
    post(message, transfer) {
      if (!failed) worker.postMessage(message, transfer);
    },
    onMessage(fn) {
      handler = fn;
    },
    get failed() {
      return failed;
    },
    close() {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    },
  };
}

/** An input's arrays, as a message carried them, on `input` again. */
function wrapInput(input, arrays) {
  input.params = arrays.params;
  input.jobs = arrays.jobs;
  input.forced = arrays.forced;
  return input;
}

/**
 * The client of the sweep. `transport` (tests, hosts): a transport to a
 * sweep host (`createDetectionSweepHost` on its other end), in place of a
 * module worker; `null` sweeps in place.
 * @param {object} [options]
 * @param {object|null} [options.transport]
 */
export function createDetectionSweepClient({ transport } = {}) {
  const remote =
    transport !== undefined
      ? transport
      : (() => {
          const worker = defaultWorker();
          return worker ? workerTransport(worker) : null;
        })();
  return remote ? new RemoteSweep(remote) : new LocalSweep();
}

/** Keys of sources, kept by source object. */
class SourceKeys {
  constructor() {
    /** @type {WeakMap<object, number>} */
    this.byObject = new WeakMap();
    /** @type {Map<number, {source: object, seen: number}>} */
    this.byKey = new Map();
    this.next = 1;
  }

  keyOf(source, paint) {
    let key = this.byObject.get(source);
    if (key === undefined) {
      key = this.next++;
      this.byObject.set(source, key);
      this.byKey.set(key, { source, seen: paint });
    } else {
      const entry = this.byKey.get(key);
      if (entry) entry.seen = paint;
      else this.byKey.set(key, { source, seen: paint });
    }
    return key;
  }

  /** Forget the sources unread since paint `before`, their keys into `out`. */
  dropIdle(before, out) {
    for (const [key, entry] of this.byKey)
      if (entry.seen < before) {
        this.byKey.delete(key);
        // Its mirror is dropped with it: it sends itself whole if it
        // comes back.
        entry.source.resendFull?.();
        out.push(key);
      }
  }
}

/** The sweep in place: each job swept as it is added. */
class LocalSweep {
  constructor() {
    this.inWorker = false;
    this.gen = 0;
    this.paint = 0;
    this.input = new DetectionSweepInput();
    this.result = new DetectionSweepResult();
    this.engine = new DetectionSweepEngine();
    this.keys = new SourceKeys();
    this._viewed = false;
    this._dropped = [];
    /** In place nothing changes after a source is swept. */
    this.changed = new Int32Array(0);
    this.changedCount = 0;
    this.orderChanged = false;
  }

  /** A new generation: every result before it is dropped. */
  advance() {
    this.gen++;
  }

  /** The input's parameter block, to fill before `beginFrame`. */
  get params() {
    return this.input.params;
  }

  beginFrame() {
    this.paint++;
    this.input.gen = this.gen;
    this.input.beginJobs();
    this.result.gen = this.gen;
    this.result.flags = this.input.params[IN_FLAGS];
    this.result.jobCount = 0;
    this.result.entryCount = 0;
    this._viewed = false;
  }

  /**
   * The rows of `source` for this paint: the result and the job's index in
   * it, or -1 when there are none to read (the paint collects the source
   * itself). `query` is the collection's (`maxCount`, `seed`): an object,
   * not numbers, as a number passed to a call is boxed. `forced(input)`
   * adds each slot holding a box (`input.addForced`).
   */
  rows(source, mode, query, forced) {
    const key = this.keys.keyOf(source, this.paint);
    const input = this.input;
    const j = input.addJob(key, mode, query);
    forced(input);
    if (!this._viewed) {
      this.engine.view(input.params);
      this._viewed = true;
    }
    return this.engine.sweepJob(input, j, source, this.result);
  }

  endFrame() {
    if (this.paint % IDLE_SCAN_PAINTS === 0)
      this.keys.dropIdle(this.paint - SOURCE_IDLE_PAINTS, this._dropped);
    for (let i = 0; i < this._dropped.length; i++)
      this.engine.drop(this._dropped[i]);
    this._dropped.length = 0;
  }

  destroy() {
    this.engine.clear();
    this.keys.byKey.clear();
    this.advance();
  }
}

/**
 * What a worker's mirror of a source lags behind: the slots written in each
 * message sent (any change: a contact moved, hidden, shown, tracked, given
 * a card, come or gone), so a paint reading an answer to an older input
 * sweeps those rows itself; and where each slot is in the source's order
 * now.
 */
class SourceTrack {
  constructor() {
    /** Per message sent: its paint, its slots written, its order changed. */
    this.log = [];
    /** Log entries let go, written again. */
    this.spare = [];
    this.orderIndex = new Int32Array(0);
    this.orderRevision = -1;
    this.orderCount = -1;
    /** Whether a message of the source went to this worker yet. */
    this.sent = false;
  }

  /** Note a message written at `paint`: its `count` slots, its order. */
  note(paint, candidates, count, orderChanged) {
    const entry = this.spare.pop() ?? {
      paint: 0,
      slots: new Int32Array(16),
      count: 0,
      orderChanged: false,
    };
    entry.paint = paint;
    entry.count = 0;
    entry.orderChanged = orderChanged;
    if (entry.slots.length < count) {
      let size = entry.slots.length;
      while (size < count) size *= 2;
      entry.slots = new Int32Array(size);
    }
    for (let i = 0; i < count; i++) entry.slots[entry.count++] = candidates[i];
    this.log.push(entry);
  }

  /** Let go of the entries of messages answered at or before `paint`. */
  answered(paint) {
    let k = 0;
    while (k < this.log.length && this.log[k].paint <= paint) k++;
    for (let i = 0; i < k; i++) this.spare.push(this.log[i]);
    if (k > 0) this.log.splice(0, k);
  }

  /** Where each slot is in the source's order now (-1: not in it). */
  orderIndexOf(source) {
    if (
      this.orderRevision !== source.orderRevision ||
      this.orderCount !== source.count ||
      this.orderIndex.length < source.high
    ) {
      if (this.orderIndex.length < source.high) {
        let cap = Math.max(64, this.orderIndex.length);
        while (cap < source.high) cap *= 2;
        this.orderIndex = new Int32Array(cap);
      }
      this.orderIndex.fill(-1);
      for (let i = 0; i < source.count; i++)
        this.orderIndex[source.order[i]] = i;
      this.orderRevision = source.orderRevision;
      this.orderCount = source.count;
    }
    return this.orderIndex;
  }
}

/** The sweep through a transport to a sweep host (a worker). */
class RemoteSweep {
  constructor(transport) {
    this.inWorker = true;
    this.transport = transport;
    this.gen = 0;
    this.paint = 0;
    this.keys = new SourceKeys();
    /** The input being filled; those sent, in order; spares to fill. */
    this.input = new DetectionSweepInput();
    this._sentInputs = [];
    this._spareInputs = [];
    /**
     * Each input sent: its paint and a copy of its parameters, until it is
     * answered (`answeredParams`): the camera an answer was made for.
     */
    this._sentParams = [];
    this._spareParams = [];
    this._answeredParams = null;
    /** The newest result, and results read, to hand back to be written. */
    this.result = new DetectionSweepResult();
    this._spentResults = [];
    /** Result objects whose arrays are with the host, to take the next. */
    this._emptyResults = [];
    this.inFlight = 0;
    /** Sources and their keys whose messages this paint's input carries. */
    this._sending = [];
    this._sendingKeys = [];
    this._messages = [];
    this._returned = [];
    this._drops = [];
    this._dropped = [];
    this._transfer = [];
    this._own = [];
    /** What each source's mirror lags behind, by key. */
    this._tracks = new Map();
    this._candidates = [];
    /**
     * The slots written since the answer a paint read (`rows`) was asked
     * for, `changedCount` of them (a slot may be there more than once),
     * and whether the order changed since.
     */
    this.changed = new Int32Array(64);
    this.changedCount = 0;
    this.orderChanged = false;
    this._envelope = {
      kind: 'sweep',
      gen: 0,
      paint: 0,
      jobCount: 0,
      forcedCount: 0,
      input: { params: null, jobs: null, forced: null },
      keys: this._sendingKeys,
      messages: this._messages,
      drops: this._drops,
      results: this._returned,
    };
    transport.onMessage((message) => this._receive(message));
  }

  advance() {
    this.gen++;
  }

  get params() {
    return this.input.params;
  }

  beginFrame() {
    this.paint++;
    this.input.gen = this.gen;
    this.input.beginJobs();
    this._sending.length = 0;
    this._sendingKeys.length = 0;
  }

  /**
   * The answer's job for `source` (its index in `result`), or -1 when there
   * is none to read: none yet for this generation, these flags and this
   * collection, or the transport failed. The job is added to this paint's
   * input either way. On an answer, `changed` lists the slots written since
   * its input and `answeredParams()` gives that input's parameters.
   */
  rows(source, mode, query, forced) {
    // A source the page reads from a mirror of its own (tests) cannot be
    // sent: the paint collects it itself.
    if (typeof source.writeMessage !== 'function') return -1;
    const key = this.keys.keyOf(source, this.paint);
    const input = this.input;
    input.addJob(key, mode, query);
    forced(input);
    this._sending.push(source);
    this._sendingKeys.push(key);
    const result = this.result;
    if (
      this.transport.failed ||
      result.gen !== this.gen ||
      result.flags !== input.params[IN_FLAGS] ||
      this._answeredParams === null
    )
      return -1;
    const r = result.jobOf(key);
    if (r < 0) return -1;
    const o = r * RJOB_STRIDE;
    const jobs = result.jobs;
    if (
      jobs[o + RJOB_SWEPT] !== 1 ||
      jobs[o + RJOB_MODE] !== mode ||
      jobs[o + RJOB_MAX_COUNT] !== query.maxCount ||
      jobs[o + RJOB_SEED] !== query.seed
    )
      return -1;
    // What changed since the input it answers: the messages sent after it,
    // and what the source has not sent yet.
    const track = this._tracks.get(key);
    if (!track) return -1;
    this.changedCount = 0;
    this.orderChanged = source.orderChangedSinceMessage();
    for (let i = 0; i < track.log.length; i++) {
      const entry = track.log[i];
      if (entry.paint <= result.paint) continue;
      if (entry.orderChanged) this.orderChanged = true;
      for (let k = 0; k < entry.count; k++) this._changed(entry.slots[k]);
    }
    const pending = this._candidates;
    pending.length = 0;
    source.changedSinceMessage(pending);
    for (let i = 0; i < pending.length; i++) this._changed(pending[i]);
    return r;
  }

  _changed(slot) {
    if (this.changed.length <= this.changedCount) {
      const next = new Int32Array(this.changed.length * 2);
      next.set(this.changed);
      this.changed = next;
    }
    this.changed[this.changedCount++] = slot;
  }

  /** The parameters of the input the newest answer answers. */
  answeredParams() {
    return this._answeredParams;
  }

  /** Where each slot of `source` is in its order now (-1: not in it). */
  orderIndexOf(source) {
    let track = this._tracks.get(this.keys.byObject.get(source));
    if (!track) {
      track = new SourceTrack();
      this._tracks.set(this.keys.keyOf(source, this.paint), track);
    }
    return track.orderIndexOf(source);
  }

  endFrame() {
    if (this.paint % IDLE_SCAN_PAINTS === 0) {
      this._dropped.length = 0;
      this.keys.dropIdle(this.paint - SOURCE_IDLE_PAINTS, this._dropped);
      for (let i = 0; i < this._dropped.length; i++) {
        this._tracks.delete(this._dropped[i]);
        this._drops.push(this._dropped[i]);
      }
    }
    if (this.inFlight >= MAX_IN_FLIGHT || this.transport.failed) return;
    const input = this.input;
    // Nothing to sweep and nothing to forget: nothing sent.
    if (input.jobCount === 0 && this._drops.length === 0) return;
    const env = this._envelope;
    const transfer = input.transferList(this._transfer);
    env.gen = input.gen;
    env.paint = this.paint;
    env.jobCount = input.jobCount;
    env.forcedCount = input.forcedCount;
    env.input.params = input.params;
    env.input.jobs = input.jobs;
    env.input.forced = input.forced;
    // Each source's changes since its last message, moved with it: the
    // whole source to a mirror that has none of it.
    const messages = this._messages;
    messages.length = 0;
    for (let i = 0; i < this._sending.length; i++) {
      const source = this._sending[i];
      const key = this._sendingKeys[i];
      let track = this._tracks.get(key);
      if (track === undefined || !track.sent) {
        if (track === undefined) {
          track = new SourceTrack();
          this._tracks.set(key, track);
        }
        track.sent = true;
        source.resendFull();
      }
      const candidates = this._candidates;
      candidates.length = 0;
      source.changedSinceMessage(candidates);
      track.note(
        this.paint,
        candidates,
        candidates.length,
        source.orderChangedSinceMessage(),
      );
      const message = source.writeMessage();
      messages.push(message);
      const own = detectionMessageTransfer(message, this._own);
      for (let t = 0; t < own.length; t++) transfer.push(own[t]);
    }
    // Results read, handed back to be written again.
    const returned = this._returned;
    returned.length = 0;
    for (let i = 0; i < this._spentResults.length; i++) {
      const spent = this._spentResults[i];
      returned.push(spent);
      const own = spent.transferList(this._own);
      for (let t = 0; t < own.length; t++) transfer.push(own[t]);
      this._emptyResults.push(spent);
    }
    this._spentResults.length = 0;
    // The camera it is asked for, kept until it is answered.
    const kept = this._spareParams.pop() ?? {
      paint: 0,
      params: new Float64Array(input.params.length),
    };
    kept.paint = this.paint;
    kept.params.set(input.params);
    this._sentParams.push(kept);
    // Counted as sent first: an answer may come back within `post`.
    this.inFlight++;
    this._sentInputs.push(input);
    this.input = this._spareInputs.pop() ?? new DetectionSweepInput();
    // Posting copies the envelope (its arrays moved): its lists are this
    // client's own again once it returns.
    this.transport.post(env, transfer);
    this._drops.length = 0;
  }

  _receive(message) {
    if (!message || message.kind !== 'swept') return;
    this.inFlight = Math.max(0, this.inFlight - 1);
    // The input's arrays, back on the input they were sent from.
    const sent = this._sentInputs.shift();
    if (sent) {
      wrapInput(sent, message.input);
      this._spareInputs.push(sent);
    }
    // The camera it was asked for.
    while (
      this._sentParams.length > 0 &&
      this._sentParams[0].paint < message.paint
    )
      this._spareParams.push(this._sentParams.shift());
    if (this._answeredParams) this._spareParams.push(this._answeredParams);
    this._answeredParams =
      this._sentParams.length > 0 && this._sentParams[0].paint === message.paint
        ? this._sentParams.shift()
        : null;
    // The sources' messages, back to their sources; what they carried is
    // what the mirrors now hold.
    for (let i = 0; i < message.keys.length; i++) {
      const entry = this.keys.byKey.get(message.keys[i]);
      if (entry) entry.source.recycle(message.messages[i]);
      this._tracks.get(message.keys[i])?.answered(message.paint);
    }
    const next = this._emptyResults.pop() ?? new DetectionSweepResult();
    next.gen = message.gen;
    next.paint = message.paint;
    next.flags = message.flags;
    next.jobCount = message.jobCount;
    next.entryCount = message.entryCount;
    next.bitCount = message.bitCount;
    next.jobs = message.jobs;
    next.kinds = message.kinds;
    next.slots = message.slots;
    next.nums = message.nums;
    next.bits = message.bits;
    this._spentResults.push(this.result);
    this.result = next;
  }

  destroy() {
    // A worker after this one has none of the sources: each sends itself
    // whole to the next.
    for (const entry of this.keys.byKey.values()) entry.source.resendFull?.();
    this.keys.byKey.clear();
    this._tracks.clear();
    this.advance();
    this.transport.close?.();
  }
}

/**
 * The other end of a transport: a sweep with a mirror a source, answering
 * each input with its result (`post(message, transfer)`). A module worker
 * runs one (`detectionSweepWorker.js`); a test runs one over a loopback.
 * @param {(message: object, transfer: ArrayBuffer[]) => void} post
 */
export function createDetectionSweepHost(post) {
  const engine = new DetectionSweepEngine();
  /** @type {Map<number, DetectionSourceMirror>} */
  const mirrors = new Map();
  /** Results whose arrays came back, and those whose arrays are away. */
  const ready = [];
  const away = [];
  const input = new DetectionSweepInput();
  const transfer = [];
  const own = [];
  const sourceOf = (key) => mirrors.get(key) ?? null;
  const reply = {
    kind: 'swept',
    gen: 0,
    paint: 0,
    flags: 0,
    jobCount: 0,
    entryCount: 0,
    jobs: null,
    kinds: null,
    slots: null,
    nums: null,
    bitCount: 0,
    bits: null,
    input: { params: null, jobs: null, forced: null },
    keys: null,
    messages: null,
  };
  return {
    receive(env) {
      if (!env || env.kind !== 'sweep') return;
      if (env.drops)
        for (const key of env.drops) {
          mirrors.delete(key);
          engine.drop(key);
        }
      for (let i = 0; i < env.keys.length; i++) {
        const key = env.keys[i];
        let mirror = mirrors.get(key);
        if (!mirror) {
          mirror = new DetectionSourceMirror();
          mirrors.set(key, mirror);
        }
        mirror.apply(env.messages[i]);
      }
      for (const arrays of env.results ?? []) {
        const r = away.pop() ?? new DetectionSweepResult();
        r.jobs = arrays.jobs;
        r.kinds = arrays.kinds;
        r.slots = arrays.slots;
        r.nums = arrays.nums;
        r.bits = arrays.bits;
        ready.push(r);
      }
      const result = ready.pop() ?? new DetectionSweepResult();
      wrapInput(input, env.input);
      input.gen = env.gen;
      input.jobCount = env.jobCount;
      input.forcedCount = env.forcedCount;
      // A source swept again before any collection of it reached this end
      // is collected.
      for (let j = 0; j < input.jobCount; j++) {
        const o = j * JOB_STRIDE;
        if (
          input.jobs[o + JOB_MODE] === MODE_REUSE &&
          !engine.collected.has(input.jobs[o])
        )
          input.jobs[o + JOB_MODE] = MODE_COLLECT;
      }
      engine.step(input, sourceOf, result);
      result.transferList(transfer);
      transfer.push(
        input.params.buffer,
        input.jobs.buffer,
        input.forced.buffer,
      );
      // The sources' messages go back to be written again.
      for (let i = 0; i < env.messages.length; i++) {
        detectionMessageTransfer(env.messages[i], own);
        for (let t = 0; t < own.length; t++)
          if (!transfer.includes(own[t])) transfer.push(own[t]);
      }
      reply.gen = result.gen;
      reply.paint = env.paint;
      reply.flags = result.flags;
      reply.jobCount = result.jobCount;
      reply.entryCount = result.entryCount;
      reply.jobs = result.jobs;
      reply.kinds = result.kinds;
      reply.slots = result.slots;
      reply.nums = result.nums;
      reply.bitCount = result.bitCount;
      reply.bits = result.bits;
      reply.input.params = input.params;
      reply.input.jobs = input.jobs;
      reply.input.forced = input.forced;
      reply.keys = env.keys;
      reply.messages = env.messages;
      post(reply, transfer);
      away.push(result);
    },
    /** The mirrors, by key (tests). */
    mirrors,
    engine,
  };
}
