/**
 * The detection overlay's sweep over its sources' rows, as arithmetic over
 * columns: which of a source's rows a paint collects (its cap, its stride,
 * the rows hidden and those its layer leaves out past the horizon), and of
 * those, which can matter to the paint. A row the sweep would pass over with
 * nothing to show for it (past the horizon, behind the eye, or off the
 * screen when the paint keeps no count of what is off it) is left out; a row
 * off the screen whose only use is its bracket group's count is handed back
 * as that count's numbers (a sample); every other row is handed back by its
 * slot, for the page to sweep where it is at the page's own frame.
 *
 * It reads one input (`DetectionSweepInput`: the camera, the horizon in
 * numbers, the viewport and what the paint keeps) and the columns of each
 * source a paint asks for (a `DetectionSource` in the page, its
 * `DetectionSourceMirror` in a worker), and writes one result
 * (`DetectionSweepResult`). Both are kept and reused: a sweep allocates
 * nothing once their columns have grown.
 *
 * It imports nothing that reads the page, a renderer or a timer, so a
 * worker runs it (`detectionSweepWorker.js`), and the page runs the same
 * code in place where there is none (`detectionSweepClient.js`).
 *
 * A row left out is one the page's sweep passes over with no effect: a row
 * with a box is never left out (the page lets its box go where it went), nor
 * a tracked row, one anchored to a card or one its layer keeps whatever the
 * horizon. The tests that leave a row out are looser than the page's by the
 * input's margins, so a result a few frames old still holds every row the
 * page's sweep would keep, while the camera moves within them.
 */
import {
  FLAG_HIDDEN,
  FLAG_TRACKED,
  FLAG_UNCULLED,
  NUM_FRP,
  NUM_MAGNITUDE,
  NUM_STRIDE,
  PARAM_HORIZON_CULLS,
  PARAM_TAKE_FIRST,
  DetectionRowReader,
} from './detectionSource.js';

// ---------------------------------------------------------------------------
// Sizes the page and the sweep share
// ---------------------------------------------------------------------------

/**
 * The fallback size curve of an aircraft whose bracket has no size (the
 * airliner class curve, as when a layer gives no bracket half width).
 */
export const AIR_FALLBACK_CURVE = Object.freeze({
  near: 1000,
  nearValue: 1.7,
  far: 8_000_000,
  farValue: 0.5,
});
const AIR_FALLBACK_NEAR = AIR_FALLBACK_CURVE.near;
const AIR_FALLBACK_FAR = AIR_FALLBACK_CURVE.far;

/**
 * A row's half extents before detection's paint pads them, into
 * `out.halfW` and `out.halfH`: its bracket (`size[0]` by `size[1]`, from
 * its columns) where it has one, else by its type; a protected (tracked)
 * row's padded. The page's sweep and this one size rows by this alone.
 * Numbers come in arrays: a number passed to a call is boxed.
 * @param {Float64Array} size The bracket's half width and height, 0 for none.
 * @param {string} type
 * @param {import('./detectionSource.js').DetectionColumns} cols
 * @param {number} slot
 * @param {Float64Array} xyz The row's point.
 * @param {Float64Array} cam The eye, for an aircraft sized by its range.
 * @param {boolean} isProtected
 * @param {{halfW: number, halfH: number}} out
 */
export function rowHalfExtents(
  size,
  type,
  cols,
  slot,
  xyz,
  cam,
  isProtected,
  out,
) {
  const bw = size[0];
  const bh = size[1];
  if (bw > 0 && bh > 0) {
    if (type === 'AIR' || type === 'SEA') {
      out.halfW = bw;
      out.halfH = bh;
      return;
    }
    const pad = isProtected ? 3 : 0;
    const minH = type === 'SAT' ? (isProtected ? 11 : 8) : 6;
    out.halfW = Math.max(minH, bw + pad);
    out.halfH = Math.max(minH, bh + pad);
    return;
  }
  // The sums of `iconNearFarScale` and a clamp written out: a number
  // passed to a call is boxed, and this runs for every row in view.
  if (type === 'AIR') {
    const dx = cam[0] - xyz[0];
    const dy = cam[1] - xyz[1];
    const dz = cam[2] - xyz[2];
    const distanceM = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let s = 1;
    if (Number.isFinite(distanceM)) {
      const nearSq = AIR_FALLBACK_NEAR * AIR_FALLBACK_NEAR;
      const farSq = AIR_FALLBACK_FAR * AIR_FALLBACK_FAR;
      const rawT = (distanceM * distanceM - nearSq) / (farSq - nearSq);
      const t = Math.pow(Math.max(0, Math.min(1, rawT)), 0.2);
      s =
        AIR_FALLBACK_CURVE.nearValue +
        (AIR_FALLBACK_CURVE.farValue - AIR_FALLBACK_CURVE.nearValue) * t;
    }
    const half = Math.max(
      6,
      Math.min(36, Math.ceil(20 * s * 0.46) + (isProtected ? 5 : 2)),
    );
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SAT') {
    const half = isProtected ? 11 : 8;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'FIRE') {
    const frp = cols.num[slot * NUM_STRIDE + NUM_FRP];
    const base = Math.max(
      6,
      Math.min(18, 6 + 2.5 * Math.log10(1 + Math.max(0, frp || 0))),
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'QUAKE') {
    const magnitude = cols.num[slot * NUM_STRIDE + NUM_MAGNITUDE];
    const base = Math.max(
      6,
      Math.min(18, 6 + 2.5 * Math.max(0, (magnitude || 3) - 3)),
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'LAUNCH') {
    const half = isProtected ? 15 : 12;
    out.halfW = half;
    out.halfH = half;
  } else if (
    type === 'AQI' ||
    type === 'CAM' ||
    type === 'ALPR' ||
    type === 'BIKE'
  ) {
    const half = isProtected ? 10 : 7;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SITE') {
    const half = isProtected ? 13 : 10;
    out.halfW = half;
    out.halfH = half;
  } else if (isProtected) {
    out.halfW = 14;
    out.halfH = 12;
  } else {
    out.halfW = 11;
    out.halfH = 7;
  }
}

/** Whether a source row's contact moves (as detection's collection asks). */
export function sourceRowMoves(cols, slot) {
  const type = cols.types[cols.type[slot]];
  if (type === 'AIR' || type === 'SAT' || type === 'SEA' || type === 'VEH')
    return true;
  const tier = cols.tiers[cols.tier[slot]];
  return tier !== undefined && tier.startsWith('transit_');
}

// ---------------------------------------------------------------------------
// The input
// ---------------------------------------------------------------------------

/** The input's parameter block (`DetectionSweepInput.params`). */
export const IN_WIDTH = 0;
export const IN_HEIGHT = 1;
/** `SWEEP_*` bits: what the paint keeps. */
export const IN_FLAGS = 2;
/** How far off the screen a row is still handed back by its slot, CSS px. */
export const IN_MARGIN_PX = 3;
/**
 * How far a row is raised before it is left out past the horizon, metres:
 * the eye may have moved this much nearer it by the frame a result is used.
 */
export const IN_LIFT_M = 4;
/** How far behind the eye a row is left out, metres (clip w). */
export const IN_BEHIND_M = 5;
/** The frame's camera position (`frame.cameraPosition`), x, y and z. */
export const IN_CAMERA = 6;
/** The view-projection matrix, 16 numbers, column-major. */
export const IN_VIEW_PROJECTION = 9;
/** The horizon in numbers (`QueryPort.horizonNumbers`), 7 of them. */
export const IN_HORIZON = 25;
/** 1 when the icons are sized against a pose (`IconSizer.view`). */
export const IN_POSED = 32;
/** The pose's position, direction, right and up (3 each), and its fovy. */
export const IN_POSE = 33;
export const IN_FOVY = 45;
/** 1 when the pose has right and up (turned brackets read them). */
export const IN_POSE_AXES = 46;
/** 1 when there is an eye, and the eye (3). */
export const IN_HAS_EYE = 47;
export const IN_EYE = 48;
/** The paint's height in CSS px, the icons sized at. */
export const IN_VIEW_HEIGHT = 51;
export const IN_COUNT = 52;

/** The paint keeps bracket groups: an off-screen row counts (a sample). */
export const SWEEP_SAMPLES = 1;
/**
 * The paint projects through a sensor's lens or tube: nothing is left out
 * but past the horizon and behind the eye.
 */
export const SWEEP_LENS = 2;
/**
 * The horizon is judged with its entry margin (an orbital view, or a globe
 * or continental one): a row a metre inside the horizon only.
 */
export const SWEEP_ENTRY_MARGIN = 4;

/** A job's numbers (`DetectionSweepInput.jobs`). */
export const JOB_KEY = 0;
/** `MODE_COLLECT` or `MODE_REUSE`. */
export const JOB_MODE = 1;
export const JOB_MAX_COUNT = 2;
export const JOB_SEED = 3;
/** Where its rows with a box start in `forced`, and how many. */
export const JOB_FORCED_AT = 4;
export const JOB_FORCED_COUNT = 5;
export const JOB_STRIDE = 6;

/** Collect the source's rows afresh. */
export const MODE_COLLECT = 0;
/** Sweep the rows the last collection took again, where they are now. */
export const MODE_REUSE = 1;

function grownF64(a, n) {
  const b = new Float64Array(n);
  b.set(a);
  return b;
}
function grownI32(a, n) {
  const b = new Int32Array(n);
  b.set(a);
  return b;
}
function grownU8(a, n) {
  const b = new Uint8Array(n);
  b.set(a);
  return b;
}
function capacityFor(current, needed) {
  let cap = Math.max(16, current);
  while (cap < needed) cap *= 2;
  return cap;
}

/**
 * One paint's input: the parameter block, and a job a source (its key, how
 * it is collected, its rows with a box). Typed columns only, reused.
 */
export class DetectionSweepInput {
  constructor() {
    /** The page's generation: a result of another is not used. */
    this.gen = 0;
    this.params = new Float64Array(IN_COUNT);
    this.jobCount = 0;
    this.jobs = new Float64Array(JOB_STRIDE * 8);
    this.forcedCount = 0;
    this.forced = new Int32Array(64);
  }

  /** Start a paint's jobs. */
  beginJobs() {
    this.jobCount = 0;
    this.forcedCount = 0;
  }

  /**
   * Add a job for a source collected by `query` (its `maxCount` and
   * `seed`); returns its index. Its rows with a box are added after
   * (`addForced`), before the next job.
   */
  addJob(key, mode, query) {
    const j = this.jobCount++;
    if (this.jobs.length < this.jobCount * JOB_STRIDE)
      this.jobs = grownF64(
        this.jobs,
        capacityFor(this.jobs.length, this.jobCount * JOB_STRIDE),
      );
    const o = j * JOB_STRIDE;
    this.jobs[o + JOB_KEY] = key;
    this.jobs[o + JOB_MODE] = mode;
    this.jobs[o + JOB_MAX_COUNT] = query.maxCount;
    this.jobs[o + JOB_SEED] = query.seed;
    this.jobs[o + JOB_FORCED_AT] = this.forcedCount;
    this.jobs[o + JOB_FORCED_COUNT] = 0;
    return j;
  }

  /** A slot of the last job added that holds a box. */
  addForced(slot) {
    if (slot < 0) return;
    const i = this.forcedCount++;
    if (this.forced.length < this.forcedCount)
      this.forced = grownI32(
        this.forced,
        capacityFor(this.forced.length, this.forcedCount),
      );
    this.forced[i] = slot;
    this.jobs[(this.jobCount - 1) * JOB_STRIDE + JOB_FORCED_COUNT]++;
  }

  /** The typed arrays a message of this input moves. */
  transferList(out = []) {
    out.length = 0;
    out.push(this.params.buffer, this.jobs.buffer, this.forced.buffer);
    return out;
  }
}

// ---------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------

/** A job's numbers in the result (`DetectionSweepResult.jobs`). */
export const RJOB_KEY = 0;
export const RJOB_MODE = 1;
export const RJOB_MAX_COUNT = 2;
export const RJOB_SEED = 3;
/** Where its entries start, and how many. */
export const RJOB_AT = 4;
export const RJOB_COUNT = 5;
/** The rows the collection took (those left out included). */
export const RJOB_COLLECTED = 6;
/** 1 when a row the collection took moves (`sourceRowMoves`). */
export const RJOB_MOVES = 7;
/** 1 when the job had its source and was swept. */
export const RJOB_SWEPT = 8;
export const RJOB_STRIDE = 9;

/** An entry: a row by its slot, for the page to sweep. */
export const ENTRY_ROW = 0;
/** An entry: an off-screen row's bracket-group sample (`SAMPLE_*`). */
export const ENTRY_SAMPLE = 1;

/** A sample's numbers: screen x, y, half width, half height, then x, y, z. */
export const SAMPLE_SX = 0;
export const SAMPLE_SY = 1;
export const SAMPLE_HW = 2;
export const SAMPLE_HH = 3;
export const SAMPLE_X = 4;
export const SAMPLE_Y = 5;
export const SAMPLE_Z = 6;
export const SAMPLE_STRIDE = 7;

/**
 * One paint's result: per job its entries, in the order its rows were
 * collected: a row by slot (`ENTRY_ROW`), or a sample (`ENTRY_SAMPLE`) with
 * its numbers at `entry * SAMPLE_STRIDE` in `nums`.
 */
export class DetectionSweepResult {
  constructor() {
    /** The generation of the input it answers. */
    this.gen = -1;
    /** The paint that sent the input it answers (a worker's result). */
    this.paint = 0;
    /** The `IN_FLAGS` of the input it answers. */
    this.flags = 0;
    this.jobCount = 0;
    this.jobs = new Float64Array(RJOB_STRIDE * 8);
    this.entryCount = 0;
    this.kinds = new Uint8Array(256);
    this.slots = new Int32Array(256);
    this.nums = new Float64Array(256 * SAMPLE_STRIDE);
  }

  ensureJobs(n) {
    if (this.jobs.length < n * RJOB_STRIDE)
      this.jobs = grownF64(
        this.jobs,
        capacityFor(this.jobs.length, n * RJOB_STRIDE),
      );
  }

  ensureEntries(n) {
    if (this.kinds.length >= n) return;
    const cap = capacityFor(this.kinds.length, n);
    this.kinds = grownU8(this.kinds, cap);
    this.slots = grownI32(this.slots, cap);
    this.nums = grownF64(this.nums, cap * SAMPLE_STRIDE);
  }

  /** The index of the job of `key` (-1 for none). */
  jobOf(key) {
    for (let j = 0; j < this.jobCount; j++)
      if (this.jobs[j * RJOB_STRIDE + RJOB_KEY] === key) return j;
    return -1;
  }

  /** The typed arrays a message of this result moves. */
  transferList(out = []) {
    out.length = 0;
    out.push(
      this.jobs.buffer,
      this.kinds.buffer,
      this.slots.buffer,
      this.nums.buffer,
    );
    return out;
  }
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** A source's last collection, for a paint that sweeps it again. */
class Collected {
  constructor() {
    this.slots = new Int32Array(64);
    this.gens = new Int32Array(64);
    this.count = 0;
    /** The rows the collection took, those left out by the sweep included. */
    this.collected = 0;
    this.moves = 0;
  }

  push(slot, gen) {
    const i = this.count++;
    if (this.slots.length < this.count) {
      const cap = capacityFor(this.slots.length, this.count);
      this.slots = grownI32(this.slots, cap);
      this.gens = grownI32(this.gens, cap);
    }
    this.slots[i] = slot;
    this.gens[i] = gen;
  }
}

/**
 * A point of numbers from the start: a field made with a small integer
 * has each fraction written to it later boxed.
 */
class NumberPoint {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.z = 0.5;
  }
}

/** A pose as `IconSizer.view` and turned brackets read one. */
class PoseNumbers {
  constructor() {
    this.position = new NumberPoint();
    this.direction = new NumberPoint();
    this.right = null;
    this.up = null;
    this._right = new NumberPoint();
    this._up = new NumberPoint();
    this.fovy = 0.5;
  }
}

/** Half extents, numbers from the start (`rowHalfExtents`' out). */
class HalfExtents {
  constructor() {
    this.halfW = 0.5;
    this.halfH = 0.5;
  }
}

/** A row's outcome (`_classify`). */
const OUT_LEFT = 0;
const OUT_ROW = 1;
const OUT_SAMPLE = 2;

/**
 * The sweep, kept between paints: each source's last collection, by key.
 * `step(input, sourceOf, result)` sweeps every job of `input`, the columns
 * of a job's source given by `sourceOf(key)` (null for none: the job is
 * answered as not swept).
 */
export class DetectionSweepEngine {
  constructor() {
    /** @type {Map<number, Collected>} */
    this.collected = new Map();
    this.reader = new DetectionRowReader();
    this._pose = new PoseNumbers();
    this._eye = new NumberPoint();
    this._cam = new Float64Array(3);
    this._xyz = new Float64Array(3);
    this._lifted = new Float64Array(3);
    /** A point the horizon test reads (`visibleAt`). */
    this._test = new Float64Array(3);
    this._extent = new HalfExtents();
    this._screen = new Float64Array(2);
    /**
     * The job being swept's slots holding a box: a slot's mark is the
     * job's stamp (`_stamp`) while it is one of them.
     */
    this._forcedMark = new Uint32Array(256);
    this._stamp = 0;
    this.params = null;
  }

  /** Forget a source (its key is not used again). */
  drop(key) {
    this.collected.delete(key);
  }

  /** Forget every source. */
  clear() {
    this.collected.clear();
  }

  /**
   * Take a paint's parameters (`input.params`): the camera the icons are
   * sized against is set here, once a paint.
   * @param {Float64Array} params
   */
  view(params) {
    this.params = params;
    let pose = null;
    if (params[IN_POSED] === 1) {
      pose = this._pose;
      const o = IN_POSE;
      pose.position.x = params[o];
      pose.position.y = params[o + 1];
      pose.position.z = params[o + 2];
      pose.direction.x = params[o + 3];
      pose.direction.y = params[o + 4];
      pose.direction.z = params[o + 5];
      if (params[IN_POSE_AXES] === 1) {
        pose._right.x = params[o + 6];
        pose._right.y = params[o + 7];
        pose._right.z = params[o + 8];
        pose._up.x = params[o + 9];
        pose._up.y = params[o + 10];
        pose._up.z = params[o + 11];
        pose.right = pose._right;
        pose.up = pose._up;
      } else {
        pose.right = null;
        pose.up = null;
      }
      pose.fovy = params[IN_FOVY];
    }
    let eye = null;
    if (params[IN_HAS_EYE] === 1) {
      eye = this._eye;
      eye.x = params[IN_EYE];
      eye.y = params[IN_EYE + 1];
      eye.z = params[IN_EYE + 2];
    }
    this.reader.view(pose, eye, params[IN_VIEW_HEIGHT]);
    this._cam[0] = params[IN_CAMERA];
    this._cam[1] = params[IN_CAMERA + 1];
    this._cam[2] = params[IN_CAMERA + 2];
  }

  /**
   * Sweep every job of `input` into `result`.
   * @param {DetectionSweepInput} input
   * @param {(key: number) => import('./detectionSource.js').DetectionColumns|null} sourceOf
   * @param {DetectionSweepResult} result
   */
  step(input, sourceOf, result) {
    this.view(input.params);
    result.gen = input.gen;
    result.flags = input.params[IN_FLAGS];
    result.jobCount = 0;
    result.entryCount = 0;
    for (let j = 0; j < input.jobCount; j++) {
      const key = input.jobs[j * JOB_STRIDE + JOB_KEY];
      this.sweepJob(input, j, sourceOf(key), result);
    }
  }

  /**
   * Sweep job `j` of `input` over `cols` into `result` (appended as its
   * next job). Returns the job's index in the result.
   */
  sweepJob(input, j, cols, result) {
    const jo = j * JOB_STRIDE;
    const jobs = input.jobs;
    const key = jobs[jo + JOB_KEY];
    const mode = jobs[jo + JOB_MODE];
    const r = result.jobCount++;
    result.ensureJobs(result.jobCount);
    const ro = r * RJOB_STRIDE;
    const out = result.jobs;
    out[ro + RJOB_KEY] = key;
    out[ro + RJOB_MODE] = mode;
    out[ro + RJOB_MAX_COUNT] = jobs[jo + JOB_MAX_COUNT];
    out[ro + RJOB_SEED] = jobs[jo + JOB_SEED];
    out[ro + RJOB_AT] = result.entryCount;
    out[ro + RJOB_COUNT] = 0;
    out[ro + RJOB_COLLECTED] = 0;
    out[ro + RJOB_MOVES] = 0;
    out[ro + RJOB_SWEPT] = 0;
    if (cols === null) return r;
    if (this._forcedMark.length < cols.high) {
      const next = new Uint32Array(
        capacityFor(this._forcedMark.length, cols.high),
      );
      next.set(this._forcedMark);
      this._forcedMark = next;
    }
    const stamp = ++this._stamp;
    const fAt = jobs[jo + JOB_FORCED_AT];
    const fN = jobs[jo + JOB_FORCED_COUNT];
    for (let i = 0; i < fN; i++) {
      const slot = input.forced[fAt + i];
      if (slot >= 0 && slot < this._forcedMark.length)
        this._forcedMark[slot] = stamp;
    }
    let collected = this.collected.get(key);
    if (collected === undefined) {
      collected = new Collected();
      this.collected.set(key, collected);
    }
    if (mode === MODE_COLLECT) this._collect(cols, collected, jobs, jo, result);
    else this._reuse(cols, collected, result);
    out[ro + RJOB_COUNT] = result.entryCount - out[ro + RJOB_AT];
    out[ro + RJOB_COLLECTED] = collected.collected;
    out[ro + RJOB_MOVES] = collected.moves;
    out[ro + RJOB_SWEPT] = 1;
    return r;
  }

  /** A fresh collection, as `_pushSourceRows` takes it, each row swept. */
  _collect(cols, collected, jobs, jo, result) {
    const maxCount = jobs[jo + JOB_MAX_COUNT];
    const seed = jobs[jo + JOB_SEED];
    collected.count = 0;
    collected.collected = 0;
    collected.moves = 0;
    const n = cols.count;
    const order = cols.order;
    const flags = cols.flags;
    const ids = cols.ids;
    const cap = !(maxCount < n) ? n : Math.max(1, Math.floor(maxCount));
    const stride =
      cap === n || cols.params[PARAM_TAKE_FIRST] === 1
        ? 1
        : Math.max(1, Math.ceil(n / cap));
    const start =
      seed === 0 ? 0 : (Number.isFinite(seed) ? Math.floor(seed) : 0) % stride;
    const culls = cols.params[PARAM_HORIZON_CULLS] === 1;
    const h = this.params;
    const xyz = this._xyz;
    let taken = 0;
    for (let i = start; i < n && taken < cap; i += stride) {
      const slot = order[i];
      if ((flags[slot] & FLAG_HIDDEN) !== 0 || ids[slot] === undefined)
        continue;
      this.reader.position(cols, slot, xyz);
      if (
        culls &&
        (flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) === 0 &&
        !this._liftedVisible(cols, xyz, h)
      )
        continue;
      taken++;
      collected.push(slot, cols.gen[slot]);
      if (collected.moves === 0 && sourceRowMoves(cols, slot))
        collected.moves = 1;
      this._emit(cols, slot, xyz, result);
    }
    collected.collected = taken;
  }

  /**
   * The last collection again: a row whose slot was let go, taken by
   * another contact or hidden since is passed over, as the page's sweep
   * passes over it.
   */
  _reuse(cols, collected, result) {
    const xyz = this._xyz;
    for (let i = 0; i < collected.count; i++) {
      const slot = collected.slots[i];
      if (
        cols.gen[slot] !== collected.gens[i] ||
        (cols.flags[slot] & FLAG_HIDDEN) !== 0 ||
        cols.ids[slot] === undefined
      )
        continue;
      this.reader.position(cols, slot, xyz);
      this._emit(cols, slot, xyz, result);
    }
  }

  /** The collection's horizon test of a row at `xyz` (`_liftedVisible`). */
  _liftedVisible(cols, xyz, p) {
    const lifted = this._lifted;
    this.reader.horizonPoint(cols, xyz, lifted);
    return visibleAt(p, lifted);
  }

  /** Append a row's entry, unless it is left out. */
  _emit(cols, slot, xyz, result) {
    const outcome = this._classify(cols, slot, xyz);
    if (outcome === OUT_LEFT) return;
    const e = result.entryCount++;
    result.ensureEntries(result.entryCount);
    result.slots[e] = slot;
    if (outcome === OUT_ROW) {
      result.kinds[e] = ENTRY_ROW;
      return;
    }
    result.kinds[e] = ENTRY_SAMPLE;
    const o = e * SAMPLE_STRIDE;
    const nums = result.nums;
    nums[o + SAMPLE_SX] = this._screen[0];
    nums[o + SAMPLE_SY] = this._screen[1];
    nums[o + SAMPLE_HW] = this._extent.halfW;
    nums[o + SAMPLE_HH] = this._extent.halfH;
    nums[o + SAMPLE_X] = xyz[0];
    nums[o + SAMPLE_Y] = xyz[1];
    nums[o + SAMPLE_Z] = xyz[2];
  }

  /**
   * What a row is to the paint: left out, a row by its slot, or a sample.
   * A row is left out only where the page's sweep would pass it over with
   * nothing done: past the horizon raised by the lift, far behind the eye,
   * or off the screen by more than the margin where the paint keeps no
   * bracket groups. A sample is off the screen by more than the margin,
   * this side of the horizon by the page's own test, in front of the eye.
   */
  _classify(cols, slot, xyz) {
    const flags = cols.flags[slot];
    if (
      (flags & (FLAG_TRACKED | FLAG_UNCULLED)) !== 0 ||
      cols.cardEntry[slot] >= 0 ||
      this._forcedMark[slot] === this._stamp
    )
      return OUT_ROW;
    const p = this.params;
    const x = xyz[0];
    const y = xyz[1];
    const z = xyz[2];
    // Past the horizon even raised by the lift: past it for the page too.
    const r = Math.sqrt(x * x + y * y + z * z);
    const k = r > 0 ? 1 + p[IN_LIFT_M] / r : 1;
    const test = this._test;
    test[0] = x * k;
    test[1] = y * k;
    test[2] = z * k;
    if (!visibleAt(p, test)) return OUT_LEFT;
    const vp = IN_VIEW_PROJECTION;
    const w = p[vp + 3] * x + p[vp + 7] * y + p[vp + 11] * z + p[vp + 15];
    if (w <= -p[IN_BEHIND_M]) return OUT_LEFT;
    const flagsIn = p[IN_FLAGS];
    if (w <= 0 || (flagsIn & SWEEP_LENS) !== 0) return OUT_ROW;
    const width = p[IN_WIDTH];
    const height = p[IN_HEIGHT];
    const invW = 1 / w;
    const sx =
      ((p[vp] * x + p[vp + 4] * y + p[vp + 8] * z + p[vp + 12]) * invW * 0.5 +
        0.5) *
      width;
    const sy =
      (0.5 -
        (p[vp + 1] * x + p[vp + 5] * y + p[vp + 9] * z + p[vp + 13]) *
          invW *
          0.5) *
      height;
    const type = cols.types[cols.type[slot]];
    this.reader.bracket(cols, slot, xyz);
    const ext = this._extent;
    // The reader's out holds the bracket's half width and height first.
    rowHalfExtents(
      this.reader.out,
      type,
      cols,
      slot,
      xyz,
      this._cam,
      false,
      ext,
    );
    const hw = ext.halfW;
    const hh = ext.halfH;
    const m = p[IN_MARGIN_PX];
    if (
      sx >= -hw - m &&
      sx <= width + hw + m &&
      sy >= -hh - m &&
      sy <= height + hh + m
    )
      return OUT_ROW;
    if ((flagsIn & SWEEP_SAMPLES) === 0) return OUT_LEFT;
    // A sample only where the page's horizon test keeps it: this side of
    // the horizon, and a metre inside it where the entry margin holds (a
    // row it passes only by having been painted is the page's to judge).
    if (!visibleAt(p, xyz)) return OUT_LEFT;
    if ((flagsIn & SWEEP_ENTRY_MARGIN) !== 0 && type !== 'SAT') {
      const scale = 1 - 1 / r;
      test[0] = x * scale;
      test[1] = y * scale;
      test[2] = z * scale;
      if (!visibleAt(p, test)) return OUT_ROW;
    }
    this._screen[0] = sx;
    this._screen[1] = sy;
    return OUT_SAMPLE;
  }
}

/**
 * The horizon test (`pointVisibleByNumbers` in `geo/horizon.js`) of the
 * point in `xyz` against the input's horizon numbers, the same sums in the
 * same order, read in place.
 */
function visibleAt(p, xyz) {
  const o = IN_HORIZON;
  const tx = xyz[0] * p[o] - p[o + 3];
  const ty = xyz[1] * p[o + 1] - p[o + 4];
  const tz = xyz[2] * p[o + 2] - p[o + 5];
  const dot = -(tx * p[o + 3] + ty * p[o + 4] + tz * p[o + 5]);
  const limb = p[o + 6];
  return !(limb < 0
    ? dot > 0
    : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb);
}
