/**
 * How detection's paint reaches its index of where the sources' rows can
 * be (`detectionSweep.js`): in a module worker where the platform has
 * module workers (`detectionSweepWorker.js`). The choice is the
 * platform's: nothing switches it. Where there is none, there is no
 * client, and the paint reads every row itself, as it always did.
 *
 * A paint asks for each source it collects (`index`): the newest answer's
 * index of that source, if one has come back for this generation, and the
 * slots written since the input it answers (`changed`). It sends one
 * input once its collection is done (`endFrame`), with each source's
 * changes (`DetectionSource.writeMessage`, applied to the worker's
 * `DetectionSourceMirror`; a source sends itself whole to a mirror that is
 * new, dropped or in a new worker). Typed arrays are moved, never copied,
 * and go back to be written again (no steady-state allocation). At most
 * two inputs are in flight; a paint while two are sends none, and the next
 * one sent carries every change since.
 *
 * A generation (`advance`) drops answers of an older one: a camera cut, a
 * change of mode, density or layers, a resize, teardown. A worker that
 * fails answers no more; its last indexes stop holding as the source clock
 * leaves their window, and the paint reads every row itself.
 */
import {
  DetectionSourceMirror,
  writeMessageTransfer,
} from './detectionSource.js';
import {
  DetectionSweepEngine,
  DetectionSweepInput,
  DetectionSweepResult,
  RJOB_INDEXED,
  RJOB_STRIDE,
} from './detectionSweep.js';

/** Inputs in flight to a worker at most. */
const MAX_IN_FLIGHT = 2;
/** Paints a source may go unread before it is forgotten (and its mirror). */
const SOURCE_IDLE_PAINTS = 300;
/** Paints between looks for sources gone unread. */
const IDLE_SCAN_PAINTS = 64;
/**
 * Paints an input may go unanswered: past them the worker is taken to have
 * stalled, and is let go (the paint reads every row itself from then on).
 */
const STALL_PAINTS = 30;

/** A module worker of the index, or null where there is none. */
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
    // A worker that failed (its module did not load, say) answers no more.
    failed = true;
  };
  worker.onmessageerror = () => {
    // A message it could not read: its answers are not to be trusted.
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
      worker.onmessageerror = null;
      worker.terminate();
    },
  };
}

/**
 * The client of the index, or null where there is no worker. `transport`
 * (tests, hosts): a transport to an index host (`createDetectionSweepHost`
 * on its other end) in place of a module worker; `null` for none.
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
  return remote ? new SweepClient(remote) : null;
}

/** Keys of sources, kept by source object. */
class SourceKeys {
  constructor() {
    /** @type {WeakMap<object, number>} */
    this.byObject = new WeakMap();
    /** @type {Map<number, {source: object, seen: number}>} */
    this.byKey = new Map();
    this.next = 1;
    // `dropIdle`'s walk, made once: a Map walked with `for...of` makes an
    // iterator each time.
    this._before = 0;
    this._out = null;
    this._dropEach = (entry, key) => {
      if (entry.seen >= this._before) return;
      this.byKey.delete(key);
      // Its mirror is dropped with it: it sends itself whole if it comes
      // back.
      entry.source.resendFull?.();
      this._out.push(key);
    };
    this._resendEach = (entry) => entry.source.resendFull?.();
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
    this._before = before;
    this._out = out;
    this.byKey.forEach(this._dropEach);
    this._out = null;
  }

  /** Every source sends itself whole with its next message. */
  resendAll() {
    this.byKey.forEach(this._resendEach);
  }
}

/**
 * What a worker's mirror of a source lags behind: the slots written in each
 * message sent (any change at all), so a paint reading an index made from
 * an older input reads those rows itself.
 */
class SourceTrack {
  constructor() {
    /** Per message sent: its paint and its slots written. */
    this.log = [];
    /** How many of `log` are in use (entries are kept and written again). */
    this.count = 0;
    /** Whether a message of the source went to this worker yet. */
    this.sent = false;
  }

  /** Note a message written at `paint`: its `count` slots. */
  note(paint, candidates, count) {
    if (this.count === this.log.length)
      this.log.push({ paint: 0, slots: new Int32Array(16), count: 0 });
    const entry = this.log[this.count++];
    entry.paint = paint;
    entry.count = 0;
    if (entry.slots.length < count) {
      let size = entry.slots.length;
      while (size < count) size *= 2;
      entry.slots = new Int32Array(size);
    }
    for (let i = 0; i < count; i++) entry.slots[entry.count++] = candidates[i];
  }

  /** Let go of the entries of messages answered at or before `paint`. */
  answered(paint) {
    let k = 0;
    while (k < this.count && this.log[k].paint <= paint) k++;
    if (k === 0) return;
    // Kept entries move to the front, those let go to the back (no array
    // is made or cut).
    for (let i = 0; i < k; i++) {
      const done = this.log[0];
      for (let j = 1; j < this.log.length; j++) this.log[j - 1] = this.log[j];
      this.log[this.log.length - 1] = done;
    }
    this.count -= k;
  }
}

/** The client: through a transport to an index host (a worker). */
class SweepClient {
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
    /** The newest answer, and answers read, to hand back to be written. */
    this.result = new DetectionSweepResult();
    this._spentResults = [];
    this._emptyResults = [];
    this.inFlight = 0;
    /** The paint of the last answer (or of the first input in flight). */
    this._lastAnswer = 0;
    /** The worker failed or stalled: no index is read from then on. */
    this.failed = false;
    // Lists refilled each paint are written by index with a count, their
    // lengths set only when the count changes (`setLength`): one cleared by
    // its length gives its store back, and is made again on the next push.
    this._sending = [];
    this._sendingKeys = [];
    this._sendCount = 0;
    this._spentCount = 0;
    this._messages = [];
    this._returned = [];
    this._drops = [];
    this._dropped = [];
    this._transfer = [];
    /** What each source's mirror lags behind, by key. */
    this._tracks = new Map();
    this._candidates = [];
    /**
     * The slots written since the input the index a paint read (`index`)
     * was made from, `changedCount` of them (a slot may be there twice).
     */
    this.changed = new Int32Array(64);
    this.changedCount = 0;
    this._envelope = {
      kind: 'sweep',
      gen: 0,
      paint: 0,
      jobCount: 0,
      jobs: null,
      view: null,
      keys: this._sendingKeys,
      messages: this._messages,
      drops: this._drops,
      results: this._returned,
    };
    transport.onMessage((message) => this._receive(message));
  }

  /** The camera of this paint, for its input (`VIEW_*`), to write. */
  view() {
    return this.input.view;
  }

  /** A new generation: every answer before it is dropped. */
  advance() {
    this.gen++;
  }

  beginFrame() {
    this.paint++;
    this.input.gen = this.gen;
    this.input.beginJobs();
    this._sendCount = 0;
  }

  /**
   * The newest answer's job for `source` (its index in `result`), or -1
   * when there is none to read (none yet for this generation, or the
   * transport failed). The source is added to this paint's input either
   * way. On an answer, `changed` lists the slots written since its input.
   */
  index(source) {
    // A source the page reads from a mirror of its own (tests) cannot be
    // sent.
    if (typeof source.writeMessage !== 'function') return -1;
    const key = this.keys.keyOf(source, this.paint);
    this.input.addJob(key);
    this._sending[this._sendCount] = source;
    this._sendingKeys[this._sendCount] = key;
    this._sendCount++;
    const result = this.result;
    if (this._down() || result.gen !== this.gen) return -1;
    const r = result.jobOf(key);
    if (r < 0 || result.jobs[r * RJOB_STRIDE + RJOB_INDEXED] !== 1) return -1;
    const track = this._tracks.get(key);
    if (!track) return -1;
    this.changedCount = 0;
    for (let i = 0; i < track.count; i++) {
      const entry = track.log[i];
      if (entry.paint <= result.paint) continue;
      for (let k = 0; k < entry.count; k++) this._changed(entry.slots[k]);
    }
    const pending = this._candidates;
    const n = source.changedSinceMessage(pending, 0);
    for (let i = 0; i < n; i++) this._changed(pending[i]);
    return r;
  }

  /**
   * Whether the worker is gone: failed, or stalled past STALL_PAINTS with an
   * input unanswered. The first time, it is let go, and each source is made
   * to send itself whole to any later worker (so what it keeps for the next
   * message stops growing).
   */
  _down() {
    if (this.failed) return true;
    const stalled =
      this.inFlight > 0 && this.paint - this._lastAnswer > STALL_PAINTS;
    if (!this.transport.failed && !stalled) return false;
    this.failed = true;
    this.keys.resendAll();
    this._tracks.clear();
    this.transport.close?.();
    return true;
  }

  _changed(slot) {
    if (this.changed.length <= this.changedCount) {
      const next = new Int32Array(this.changed.length * 2);
      next.set(this.changed);
      this.changed = next;
    }
    this.changed[this.changedCount++] = slot;
  }

  endFrame() {
    if (this.paint % IDLE_SCAN_PAINTS === 0) {
      if (this._dropped.length !== 0) this._dropped.length = 0;
      this.keys.dropIdle(this.paint - SOURCE_IDLE_PAINTS, this._dropped);
      for (let i = 0; i < this._dropped.length; i++) {
        this._tracks.delete(this._dropped[i]);
        this._drops.push(this._dropped[i]);
      }
    }
    if (this._down() || this.inFlight >= MAX_IN_FLIGHT) return;
    const input = this.input;
    if (input.jobCount === 0 && this._drops.length === 0) return;
    const env = this._envelope;
    const transfer = this._transfer;
    let t = input.transferList(transfer, 0);
    env.gen = input.gen;
    env.paint = this.paint;
    env.jobCount = input.jobCount;
    env.jobs = input.jobs;
    env.view = input.view;
    const messages = this._messages;
    const count = this._sendCount;
    setLength(this._sendingKeys, count);
    for (let i = 0; i < count; i++) {
      const source = this._sending[i];
      const key = this._sendingKeys[i];
      let track = this._tracks.get(key);
      if (track === undefined) {
        track = new SourceTrack();
        this._tracks.set(key, track);
      }
      if (!track.sent) {
        // The whole source to a mirror that has none of it.
        track.sent = true;
        source.resendFull();
      }
      const candidates = this._candidates;
      const changed = source.changedSinceMessage(candidates, 0);
      track.note(this.paint, candidates, changed);
      const message = source.writeMessage();
      messages[i] = message;
      t = writeMessageTransfer(message, transfer, t);
    }
    setLength(messages, count);
    const returned = this._returned;
    const spentCount = this._spentCount;
    for (let i = 0; i < spentCount; i++) {
      const spent = this._spentResults[i];
      this._spentResults[i] = null;
      returned[i] = spent;
      t = spent.transferList(transfer, t);
      this._emptyResults.push(spent);
    }
    setLength(returned, spentCount);
    this._spentCount = 0;
    setLength(transfer, t);
    // Counted as sent first: an answer may come back within `post`.
    if (this.inFlight === 0) this._lastAnswer = this.paint;
    this.inFlight++;
    this._sentInputs.push(input);
    this.input = this._spareInputs.pop() ?? new DetectionSweepInput();
    this.transport.post(env, transfer);
    if (this._drops.length !== 0) this._drops.length = 0;
  }

  _receive(message) {
    if (!message || message.kind !== 'swept' || this.failed) return;
    this.inFlight = Math.max(0, this.inFlight - 1);
    this._lastAnswer = this.paint;
    const sent = this._sentInputs.shift();
    if (sent) {
      sent.jobs = message.jobsIn;
      sent.view = message.viewIn;
      this._spareInputs.push(sent);
    }
    for (let i = 0; i < message.keys.length; i++) {
      const entry = this.keys.byKey.get(message.keys[i]);
      if (entry) entry.source.recycle(message.messages[i]);
      this._tracks.get(message.keys[i])?.answered(message.paint);
    }
    const next = this._emptyResults.pop() ?? new DetectionSweepResult();
    next.gen = message.gen;
    next.paint = message.paint;
    next.jobCount = message.jobCount;
    next.slotCount = message.slotCount;
    next.cellCount = message.cellCount;
    next.jobs = message.jobs;
    next.jobKeys = message.jobKeys;
    next.slotCells = message.slotCells;
    next.cells = message.cells;
    next.slotSamples = message.slotSamples;
    next.sampleCount = message.sampleCount;
    next.samples = message.samples;
    this._spentResults[this._spentCount++] = this.result;
    this.result = next;
  }

  destroy() {
    // A worker after this one has none of the sources: each sends itself
    // whole to the next.
    this.keys.resendAll();
    this.keys.byKey.clear();
    this._tracks.clear();
    this.advance();
    this.transport.close?.();
  }
}

/**
 * The other end of a transport: a mirror a source, each input answered
 * with its index (`post(message, transfer)`). A module worker runs one
 * (`detectionSweepWorker.js`); a test runs one over a round trip.
 * @param {(message: object, transfer: ArrayBuffer[]) => void} post
 */
export function createDetectionSweepHost(post) {
  const engine = new DetectionSweepEngine();
  /** @type {Map<number, DetectionSourceMirror>} */
  const mirrors = new Map();
  const ready = [];
  const away = [];
  const input = new DetectionSweepInput();
  const transfer = [];
  const sourceOf = (key) => mirrors.get(key) ?? null;
  const reply = {
    kind: 'swept',
    gen: 0,
    paint: 0,
    jobCount: 0,
    slotCount: 0,
    cellCount: 0,
    jobs: null,
    jobKeys: null,
    slotCells: null,
    cells: null,
    jobsIn: null,
    viewIn: null,
    slotSamples: null,
    sampleCount: 0,
    samples: null,
    keys: null,
    messages: null,
  };
  return {
    receive(env) {
      if (!env || env.kind !== 'sweep') return;
      const drops = env.drops;
      if (drops)
        for (let i = 0; i < drops.length; i++) mirrors.delete(drops[i]);
      for (let i = 0; i < env.keys.length; i++) {
        const key = env.keys[i];
        let mirror = mirrors.get(key);
        if (!mirror) {
          mirror = new DetectionSourceMirror();
          mirrors.set(key, mirror);
        }
        mirror.apply(env.messages[i]);
      }
      const results = env.results;
      for (let i = 0; results && i < results.length; i++) {
        const arrays = results[i];
        const r = away.pop() ?? new DetectionSweepResult();
        r.jobs = arrays.jobs;
        r.jobKeys = arrays.jobKeys;
        r.slotCells = arrays.slotCells;
        r.cells = arrays.cells;
        r.slotSamples = arrays.slotSamples;
        r.samples = arrays.samples;
        ready.push(r);
      }
      const result = ready.pop() ?? new DetectionSweepResult();
      input.gen = env.gen;
      input.jobCount = env.jobCount;
      input.jobs = env.jobs;
      input.view = env.view;
      engine.step(input, sourceOf, result);
      let t = result.transferList(transfer, 0);
      transfer[t++] = input.jobs.buffer;
      transfer[t++] = input.view.buffer;
      for (let i = 0; i < env.messages.length; i++)
        t = writeMessageTransfer(env.messages[i], transfer, t);
      setLength(transfer, t);
      reply.gen = result.gen;
      reply.paint = env.paint;
      reply.jobCount = result.jobCount;
      reply.slotCount = result.slotCount;
      reply.cellCount = result.cellCount;
      reply.jobs = result.jobs;
      reply.jobKeys = result.jobKeys;
      reply.slotCells = result.slotCells;
      reply.cells = result.cells;
      reply.jobsIn = input.jobs;
      reply.viewIn = input.view;
      reply.slotSamples = result.slotSamples;
      reply.sampleCount = result.sampleCount;
      reply.samples = result.samples;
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

/** Set `list`'s length to `n` only when it differs (see `_sendCount`). */
function setLength(list, n) {
  if (list.length !== n) list.length = n;
}
