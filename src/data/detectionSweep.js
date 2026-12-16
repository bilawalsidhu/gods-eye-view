/**
 * Where a source's rows can be over the next moments, worked out where
 * nothing waits on it (a module worker, `detectionSweepWorker.js`): an
 * index of each source's rows by place that does not depend on the camera.
 * Each live slot is bounded by a sphere holding every point its motion
 * gives it while the source's clock is within a window (`WINDOW_MS` from
 * the clock it was given), and the slots are grouped into cells of the
 * globe (`CELL_DEG` by `CELL_DEG` of latitude and longitude), each with a
 * sphere holding its slots' spheres, and one holding them lifted as the
 * source's own horizon test lifts them (`horizonPoint`).
 *
 * The page uses an index only to pass over rows it can prove make no
 * difference: those of a cell wholly past the horizon for its camera now,
 * and those of a cell wholly off its screen (`CELL_MARGIN`: the most any of
 * its rows' brackets reach, in px), whose only part in a paint is the
 * sample a bracket group counts (see `detection.js`); every other row it
 * reads and tests itself, as it always did. A slot written since the index
 * was made, one with an override this frame, a source clock outside the
 * window or no index at all is read and tested by the page too.
 *
 * Where the paint that sent the input counted off-screen rows for bracket
 * groups (`VIEW_SAMPLE`), each slot also gets that paint's sample of it
 * (`slotSamples`, `samples`): what the page's sweep adds to a group for a
 * row holding no box, at that paint's camera (`view`), worked out with the
 * page's sums. The page takes those for the rows it passes over off the
 * screen: their groups' counts and centres one answer late.
 *
 * It imports nothing that reads the page, a renderer or a timer.
 */
import {
  FLAG_HIDDEN,
  FLAG_TRACKED,
  MOTION_ARC,
  MOTION_LERP,
  MOTION_POINT,
  MOTION_STRIDE,
  NUM_FRP,
  NUM_MAGNITUDE,
  NUM_STRIDE,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
  FLAG_TURN_AS_MODEL,
  PARAM_HALF_DEN,
  PARAM_HALF_MAX,
  PARAM_HALF_MIN,
  PARAM_HALF_NUM,
  PARAM_HALF_PAD,
  PARAM_HORIZON_LIFT_M,
  PARAM_SCALE_FLOOR,
  PARAM_SHRINK,
  PARAM_STRENGTH,
  SIZE_FIXED,
  SIZE_ICON,
  SIZE_STRIDE,
  DetectionRowReader,
} from './detectionSource.js';
import { WGS84 } from '../geo/ellipsoid.js';
import { pointVisibleByNumbers } from '../geo/horizon.js';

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

/** As `iconTrueSize.js`'s smoothing: what it adds to a drawn icon, at most. */
const SMOOTH_ADD_PX = 2;

/**
 * How far a slot's bracket reaches from its point, unprotected, for any
 * camera (`rowHalfExtents` of what `DetectionRowReader.bracket` gives), into
 * `out`: at most `out[0]` px plus `out[1]` metres over the metres a px
 * spans at its depth (`IconSizer.metersPerPixel`). Its type's at most
 * (`rowHalfExtents` sizes a row by its type where its bracket is not more
 * than 0 wide and high, a bracket that is not a number among them), a fixed
 * bracket's own, an icon's clamp (`PARAM_HALF_MAX`) or with none its drawn
 * size (its symbol at its largest, `IconSizer.drawn` smoothing it with its
 * true size), and a model turned at its size by its beam, length and
 * height. A term that is not a number gives a bracket that is not one, so
 * none beyond its type's. False where there is no bound.
 * @param {Float64Array} out
 */
export function halfBound(cols, slot, out) {
  const o = slot * SIZE_STRIDE;
  const s = cols.size;
  const kind = cols.sizeKind[slot];
  out[0] = TYPE_HALF_MAX;
  out[1] = 0;
  if (kind === SIZE_FIXED) {
    if (s[o] > out[0]) out[0] = s[o];
    if (s[o + 1] > out[0]) out[0] = s[o + 1];
    return out[0] < Number.POSITIVE_INFINITY;
  }
  if (kind !== SIZE_ICON) return true;
  const p = cols.params;
  // The symbol at its largest: by its near-far curve and its recede.
  let curve = 1;
  if (s[o + 2] === s[o + 2])
    curve = Math.max(1, Math.abs(s[o + 3]), Math.abs(s[o + 5]));
  const ends = Math.abs(1 + (p[PARAM_SCALE_FLOOR] - 1) * p[PARAM_STRENGTH]);
  const recede = Math.abs(p[PARAM_SHRINK]) * Math.max(1, ends);
  const drawnPx = Math.abs(s[o]) * curve * recede + SMOOTH_ADD_PX;
  const trueM = s[o + 1] > 0 ? s[o + 1] : 0;
  let px = 0;
  let grow = 0;
  // Unturned: its clamp, or its drawn size by the source's sums.
  const half = p[PARAM_HALF_MAX];
  const scale = Math.abs(p[PARAM_HALF_NUM] / p[PARAM_HALF_DEN]);
  if (half < Number.POSITIVE_INFINITY) px = Math.max(p[PARAM_HALF_MIN], half);
  else if (half === half) {
    px = Math.max(
      p[PARAM_HALF_MIN],
      drawnPx * scale + 1 + Math.abs(p[PARAM_HALF_PAD]),
    );
    grow = trueM * scale;
  }
  if (!(px === px)) px = 0;
  if (!(grow === grow)) grow = 0;
  // Turned: by its units a drawn px, or as a model by the metres a px
  // spans; its beam, length and height in those.
  if (s[o + 6] === s[o + 6]) {
    const reach =
      Math.abs(s[o + 6]) / 2 + Math.abs(s[o + 7]) / 2 + Math.abs(s[o + 8]);
    if (reach === reach) {
      const units = s[o + 9];
      if (units > 0) {
        const byUnits = (reach * drawnPx) / units + 3;
        if (byUnits > px) px = byUnits;
        const growUnits = (reach * trueM) / units;
        if (growUnits > grow) grow = growUnits;
      } else if (units === 0 && (cols.flags[slot] & FLAG_TURN_AS_MODEL) === 0)
        // A drawn px of no units: a half extent that is infinite.
        return false;
      if ((cols.flags[slot] & FLAG_TURN_AS_MODEL) !== 0) {
        if (3 > px) px = 3;
        if (reach > grow) grow = reach;
      }
    }
  }
  if (px > out[0]) out[0] = px;
  out[1] = grow;
  return out[0] < Number.POSITIVE_INFINITY && out[1] < Number.POSITIVE_INFINITY;
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/** How long an index holds: the source clock's window, ms from its start. */
export const WINDOW_MS = 2000;
/** A cell's side, degrees of latitude and longitude. */
export const CELL_DEG = 2;
const CELL_COLS = 360 / CELL_DEG;
const CELL_ROWS = 180 / CELL_DEG;
const GRID_CELLS = CELL_COLS * CELL_ROWS;
/** Metres every sphere is widened by, for rounding. */
const BOUND_SLACK_M = 1;
/** As `iconMotion.js`'s LERP_STEP_MS: a lerp's shortest span. */
const LERP_STEP_MS = 1;

/** A job's numbers in the result (`DetectionSweepResult.jobs`). */
export const RJOB_KEY = 0;
/** The source clock the index holds from, and to (ms). */
export const RJOB_FROM = 1;
export const RJOB_TO = 2;
/** The slots it covers (`slotCells` from `RJOB_SLOT_AT`, `RJOB_HIGH` of them). */
export const RJOB_HIGH = 3;
export const RJOB_SLOT_AT = 4;
/** Its cells (`cells` from `RJOB_CELL_AT`, `RJOB_CELL_COUNT` of them). */
export const RJOB_CELL_AT = 5;
export const RJOB_CELL_COUNT = 6;
/** 1 when the job had its source and was indexed. */
export const RJOB_INDEXED = 7;
/** 1 when each slot has its sample of its input's paint (`slotSamples`). */
export const RJOB_SAMPLED = 8;
export const RJOB_STRIDE = 9;

/**
 * A slot's sample (`slotSamples`): its index in `samples`, or one of these:
 * none (its paint's sweep counted no sample of it), not worked out, or a
 * bracket with no bound in px (a model turned at its size: the page reads
 * it whatever its cell).
 */
export const SAMPLE_NONE = -1;
export const SAMPLE_UNKNOWN = -2;
export const SAMPLE_UNBOUNDED = -3;
/** A sample's numbers: screen x, y, half width, half height, then x, y, z. */
export const SAMPLE_SX = 0;
export const SAMPLE_SY = 1;
export const SAMPLE_HW = 2;
export const SAMPLE_HH = 3;
export const SAMPLE_X = 4;
export const SAMPLE_STRIDE = 7;

/**
 * The camera of the paint that sent an input (`DetectionSweepInput.view`):
 * whether it counted off-screen rows for groups with nothing but its camera
 * deciding them (`VIEW_SAMPLE`: groups on; no spotlight, sensor warp or
 * aperture, or ambient surfaces faded; a horizon in numbers), whether its
 * horizon test steps a metre in (`VIEW_ENTRY`), its size, view-projection
 * matrix, eye for sizes (`VIEW_CAM`), horizon numbers, and what its rows'
 * sizer views (`DetectionRowReader.view`): eye, pose, fovy, viewport height.
 */
export const VIEW_SAMPLE = 0;
export const VIEW_ENTRY = 1;
export const VIEW_WIDTH = 2;
export const VIEW_HEIGHT = 3;
export const VIEW_VP = 4;
export const VIEW_CAM = 20;
export const VIEW_HORIZON = 23;
export const VIEW_HAS_EYE = 30;
export const VIEW_EYE = 31;
export const VIEW_POSED = 34;
export const VIEW_POSE = 35;
export const VIEW_DIR = 38;
export const VIEW_FOVY = 41;
export const VIEW_VIEWPORT = 42;
export const VIEW_STRIDE = 43;

/**
 * The most px a row's bracket reaches from its point that its type alone
 * sizes (`rowHalfExtents` unprotected: an aircraft's at most).
 */
const TYPE_HALF_MAX = 36;

/**
 * A cell's numbers (`cells`, `CELL_STRIDE` a cell): its sphere's centre
 * (x, y, z), its radius, and its radius holding its slots as their
 * source's horizon test lifts them.
 */
export const CELL_X = 0;
export const CELL_R = 3;
export const CELL_LIFTED_R = 4;
/**
 * How far a bracket of its slots reaches from its point, at most (`SAMPLE_UNBOUNDED`
 * aside): `CELL_MARGIN` px and `CELL_GROW` metres over the metres a px
 * spans where its nearest slot is (an icon drawn at its true size, or a
 * model's bracket, grows as the eye nears it): see `halfBound`.
 */
export const CELL_MARGIN = 5;
export const CELL_GROW = 6;
export const CELL_STRIDE = 7;

function capacityFor(current, needed) {
  let cap = Math.max(16, current);
  while (cap < needed) cap *= 2;
  return cap;
}

/** One input: the generation and a job (a source's key) a source. */
export class DetectionSweepInput {
  constructor() {
    this.gen = 0;
    this.jobCount = 0;
    this.jobs = new Float64Array(8);
    /** The camera of the paint that sends it (`VIEW_*`). */
    this.view = new Float64Array(VIEW_STRIDE);
  }

  beginJobs() {
    this.jobCount = 0;
  }

  addJob(key) {
    const j = this.jobCount++;
    if (this.jobs.length < this.jobCount) {
      const next = new Float64Array(
        capacityFor(this.jobs.length, this.jobCount),
      );
      next.set(this.jobs);
      this.jobs = next;
    }
    this.jobs[j] = key;
    return j;
  }

  /** The typed arrays a message of this input moves, into `out` at `at`: the count after. */
  transferList(out, at = 0) {
    out[at] = this.jobs.buffer;
    out[at + 1] = this.view.buffer;
    return at + 2;
  }
}

/**
 * One answer: a job's index (`RJOB_*` in `jobs`), its slots' cells
 * (`slotCells`, -1 for a slot left to the page: none there, or a motion it
 * cannot bound) and its cells (`cells`).
 */
export class DetectionSweepResult {
  constructor() {
    this.gen = -1;
    /** The paint that sent the input it answers. */
    this.paint = 0;
    this.jobCount = 0;
    this.jobs = new Float64Array(RJOB_STRIDE * 8);
    /** Each job's key as an integer (`jobOf`: a Float64Array read is boxed where its code is not optimized). */
    this.jobKeys = new Int32Array(8);
    this.slotCount = 0;
    this.slotCells = new Int32Array(256);
    this.cellCount = 0;
    this.cells = new Float64Array(64 * CELL_STRIDE);
    /** Each slot's sample (`SAMPLE_*`), as `slotCells`. */
    this.slotSamples = new Int32Array(256);
    this.sampleCount = 0;
    this.samples = new Float64Array(64 * SAMPLE_STRIDE);
  }

  ensureJobs(n) {
    if (this.jobs.length >= n * RJOB_STRIDE) return;
    const next = new Float64Array(
      capacityFor(this.jobs.length, n * RJOB_STRIDE),
    );
    next.set(this.jobs);
    this.jobs = next;
    if (this.jobKeys.length < n) {
      const keys = new Int32Array(capacityFor(this.jobKeys.length, n));
      keys.set(this.jobKeys);
      this.jobKeys = keys;
    }
  }

  ensureSlots(n) {
    if (this.slotCells.length < n) {
      const next = new Int32Array(capacityFor(this.slotCells.length, n));
      next.set(this.slotCells);
      this.slotCells = next;
    }
    if (this.slotSamples.length < n) {
      const next = new Int32Array(capacityFor(this.slotSamples.length, n));
      next.set(this.slotSamples);
      this.slotSamples = next;
    }
  }

  ensureSamples(n) {
    if (this.samples.length >= n * SAMPLE_STRIDE) return;
    const next = new Float64Array(
      capacityFor(this.samples.length, n * SAMPLE_STRIDE),
    );
    next.set(this.samples);
    this.samples = next;
  }

  ensureCells(n) {
    if (this.cells.length >= n * CELL_STRIDE) return;
    const next = new Float64Array(
      capacityFor(this.cells.length, n * CELL_STRIDE),
    );
    next.set(this.cells);
    this.cells = next;
  }

  /** The index of the job of `key` (-1 for none). */
  jobOf(key) {
    const keys = this.jobKeys;
    for (let j = 0; j < this.jobCount; j++) if (keys[j] === key) return j;
    return -1;
  }

  /** The typed arrays a message of this result moves, into `out` at `at`: the count after. */
  transferList(out, at = 0) {
    out[at] = this.jobs.buffer;
    out[at + 1] = this.slotCells.buffer;
    out[at + 2] = this.cells.buffer;
    out[at + 3] = this.jobKeys.buffer;
    out[at + 4] = this.slotSamples.buffer;
    out[at + 5] = this.samples.buffer;
    return at + 6;
  }
}

/** Grow a Float64Array to `n`. */
function grownF64(a, n) {
  if (a.length >= n) return a;
  const next = new Float64Array(capacityFor(a.length, n));
  next.set(a);
  return next;
}

/**
 * Builds an index a source (`step`): kept, its scratch reused, so a build
 * allocates nothing once its arrays have grown.
 */
export class DetectionSweepEngine {
  constructor() {
    this.reader = new DetectionRowReader();
    /** Each slot's sphere while building: centre, radius, lift (x 5). */
    this._rows = new Float64Array(5 * 256);
    this._rowCell = new Int32Array(256);
    /** The grid's cell of each place, by stamp (`_gridStamp`). */
    this._grid = new Int32Array(GRID_CELLS);
    this._gridStamp = new Uint32Array(GRID_CELLS);
    this._stamp = 0;
    this._point = new Float64Array(3);
    /** The window indexed: from, to (epoch ms). */
    this._window = new Float64Array(2);
    /** Each slot's bracket bound while building (px, `_halfBound`). */
    this._half = new Float64Array(256);
    this._grow = new Float64Array(256);
    this._halfOut = new Float64Array(2);
    /** The input's camera (`VIEW_*`), and what its sizer views. */
    this._view = new Float64Array(VIEW_STRIDE);
    this._eye = { x: 0.5, y: 0.5, z: 0.5 };
    this._pose = {
      position: { x: 0.5, y: 0.5, z: 0.5 },
      direction: { x: 0.5, y: 0.5, z: 0.5 },
      fovy: 0.5,
      right: null,
      up: null,
    };
    this._bracket = new Float64Array(2);
    this._extents = { halfW: 11.5, halfH: 7.5 };
    this._horizon = new Float64Array(7);
    this._cam = new Float64Array(3);
    this._vp = new Float64Array(16);
    /** Each cell's row count while building. */
    this._counts = new Float64Array(64);
    this._end = new Float64Array(3);
  }

  /**
   * Index every job of `input` into `result`: the columns of a job's source
   * by `sourceOf(key)` (null: not indexed).
   */
  step(input, sourceOf, result) {
    this._view.set(input.view);
    result.gen = input.gen;
    result.sampleCount = 0;
    result.jobCount = 0;
    result.slotCount = 0;
    result.cellCount = 0;
    for (let j = 0; j < input.jobCount; j++) {
      const key = input.jobs[j];
      this.indexJob(key, sourceOf(key), result);
    }
  }

  /** Index one source into `result` as its next job; returns its index. */
  indexJob(key, cols, result) {
    const r = result.jobCount++;
    result.ensureJobs(result.jobCount);
    const o = r * RJOB_STRIDE;
    const jobs = result.jobs;
    jobs[o + RJOB_KEY] = key;
    result.jobKeys[r] = key;
    jobs[o + RJOB_INDEXED] = 0;
    jobs[o + RJOB_SAMPLED] = 0;
    jobs[o + RJOB_HIGH] = 0;
    jobs[o + RJOB_SLOT_AT] = result.slotCount;
    jobs[o + RJOB_CELL_AT] = result.cellCount;
    jobs[o + RJOB_CELL_COUNT] = 0;
    if (cols === null) return r;
    // The window, kept in numbers (a double handed to a call is boxed).
    const window = this._window;
    window[0] = cols.clock;
    window[1] = cols.clock + WINDOW_MS;
    jobs[o + RJOB_FROM] = window[0];
    jobs[o + RJOB_TO] = window[1];
    const high = cols.high;
    const slotAt = result.slotCount;
    result.ensureSlots(slotAt + high);
    result.slotCount = slotAt + high;
    jobs[o + RJOB_HIGH] = high;
    if (this._rowCell.length < high) {
      this._rowCell = new Int32Array(capacityFor(this._rowCell.length, high));
      this._rows = new Float64Array(5 * this._rowCell.length);
      this._half = new Float64Array(this._rowCell.length);
      this._grow = new Float64Array(this._rowCell.length);
    }
    const rows = this._rows;
    const lift =
      cols.params[PARAM_HORIZON_LIFT_M] > 0
        ? cols.params[PARAM_HORIZON_LIFT_M]
        : 0;
    const stamp = ++this._stamp;
    const cellAt = result.cellCount;
    let cells = 0;
    // Each live slot's sphere and its cell.
    for (let slot = 0; slot < high; slot++) {
      this._rowCell[slot] = -1;
      if (cols.ids[slot] === undefined) continue;
      if (!this._bound(cols, slot, rows, slot * 5)) continue;
      if (halfBound(cols, slot, this._halfOut)) {
        this._half[slot] = this._halfOut[0];
        this._grow[slot] = this._halfOut[1];
      } else {
        this._half[slot] = Number.POSITIVE_INFINITY;
        this._grow[slot] = 0;
      }
      const ro = slot * 5;
      const x = rows[ro];
      const y = rows[ro + 1];
      const z = rows[ro + 2];
      // Lifted as the source's horizon test lifts a point: radially, by at
      // most the lift less its height, where its height is least.
      const radius = Math.sqrt(x * x + y * y + z * z);
      const height = geodeticHeightBound(rows, ro) - rows[ro + 3] * 1.01;
      rows[ro + 4] =
        rows[ro + 3] + (lift > height ? lift - height : 0) + BOUND_SLACK_M;
      const lat = Math.asin(Math.max(-1, Math.min(1, z / radius)));
      const lon = Math.atan2(y, x);
      let row = Math.floor(((lat * 180) / Math.PI + 90) / CELL_DEG);
      let col = Math.floor(((lon * 180) / Math.PI + 180) / CELL_DEG);
      if (row < 0) row = 0;
      if (row >= CELL_ROWS) row = CELL_ROWS - 1;
      if (col < 0) col = 0;
      if (col >= CELL_COLS) col = CELL_COLS - 1;
      const g = row * CELL_COLS + col;
      if (this._gridStamp[g] !== stamp) {
        this._gridStamp[g] = stamp;
        this._grid[g] = cells++;
      }
      this._rowCell[slot] = this._grid[g];
    }
    // Each cell's sphere: the mean of its slots' centres, wide enough for
    // every one of their spheres, plain and lifted.
    result.ensureCells(cellAt + cells);
    result.cellCount = cellAt + cells;
    const out = result.cells;
    out.fill(0, cellAt * CELL_STRIDE, (cellAt + cells) * CELL_STRIDE);
    const counts = grownF64(this._counts, cells);
    this._counts = counts;
    counts.fill(0, 0, cells);
    for (let slot = 0; slot < high; slot++) {
      const c = this._rowCell[slot];
      if (c < 0) continue;
      const co = (cellAt + c) * CELL_STRIDE;
      const ro = slot * 5;
      out[co] += rows[ro];
      out[co + 1] += rows[ro + 1];
      out[co + 2] += rows[ro + 2];
      counts[c]++;
    }
    for (let c = 0; c < cells; c++) {
      const co = (cellAt + c) * CELL_STRIDE;
      out[co] /= counts[c];
      out[co + 1] /= counts[c];
      out[co + 2] /= counts[c];
    }
    const slotCells = result.slotCells;
    const slotSamples = result.slotSamples;
    for (let slot = 0; slot < high; slot++) {
      const c = this._rowCell[slot];
      slotCells[slotAt + slot] = c;
      slotSamples[slotAt + slot] = SAMPLE_UNKNOWN;
      if (c < 0) continue;
      const co0 = (cellAt + c) * CELL_STRIDE;
      const half = this._half[slot];
      if (half === Number.POSITIVE_INFINITY)
        slotSamples[slotAt + slot] = SAMPLE_UNBOUNDED;
      else {
        if (half > out[co0 + CELL_MARGIN]) out[co0 + CELL_MARGIN] = half;
        const grow = this._grow[slot];
        if (grow > out[co0 + CELL_GROW]) out[co0 + CELL_GROW] = grow;
      }
      const co = (cellAt + c) * CELL_STRIDE;
      const ro = slot * 5;
      const dx = rows[ro] - out[co];
      const dy = rows[ro + 1] - out[co + 1];
      const dz = rows[ro + 2] - out[co + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const plain = d + rows[ro + 3] + BOUND_SLACK_M;
      const lifted = d + rows[ro + 4] + BOUND_SLACK_M;
      if (plain > out[co + CELL_R]) out[co + CELL_R] = plain;
      if (lifted > out[co + CELL_LIFTED_R]) out[co + CELL_LIFTED_R] = lifted;
    }
    jobs[o + RJOB_CELL_COUNT] = cells;
    jobs[o + RJOB_INDEXED] = 1;
    if (this._view[VIEW_SAMPLE] === 1) {
      this._sampleJob(cols, result, slotAt, high);
      jobs[o + RJOB_SAMPLED] = 1;
    }
    return r;
  }

  /**
   * Each slot's sample at the input's paint (`slotSamples`): what the
   * page's sweep adds to a bracket group for the row of a slot holding no
   * box, at that paint's camera, with the page's sums in its order: past
   * the horizon (a metre in where the paint steps in, `VIEW_ENTRY`), behind
   * the eye or on the screen, none; else its screen point, its bracket's
   * half extents (`rowHalfExtents`) and its point. The slots the page reads
   * whatever their cell (tracked, hidden, on a card, unbounded) are left
   * `SAMPLE_UNKNOWN`.
   */
  _sampleJob(cols, result, slotAt, high) {
    const view = this._view;
    const reader = this.reader;
    this._viewReader();
    const xyz = this._point;
    const slotSamples = result.slotSamples;
    const h = this._horizon;
    for (let i = 0; i < 7; i++) h[i] = view[VIEW_HORIZON + i];
    const cam = this._cam;
    cam[0] = view[VIEW_CAM];
    cam[1] = view[VIEW_CAM + 1];
    cam[2] = view[VIEW_CAM + 2];
    const width = view[VIEW_WIDTH];
    const height = view[VIEW_HEIGHT];
    const entry = view[VIEW_ENTRY] === 1;
    const vp = this._vp;
    for (let i = 0; i < 16; i++) vp[i] = view[VIEW_VP + i];
    for (let slot = 0; slot < high; slot++) {
      if (slotSamples[slotAt + slot] !== SAMPLE_UNKNOWN) continue;
      if (result.slotCells[slotAt + slot] < 0) continue;
      if (
        (cols.flags[slot] & (FLAG_HIDDEN | FLAG_TRACKED)) !== 0 ||
        cols.cardEntry[slot] >= 0
      )
        continue;
      reader.position(cols, slot, xyz);
      slotSamples[slotAt + slot] = this._sampleOf(
        cols,
        slot,
        result,
        h,
        vp,
        cam,
        width,
        height,
        entry,
      );
    }
  }

  /** The sample of one slot read into `_point` (see `_sampleJob`). */
  _sampleOf(cols, slot, result, h, vp, cam, width, height, entry) {
    const xyz = this._point;
    const x = xyz[0];
    const y = xyz[1];
    const z = xyz[2];
    const type = cols.types[cols.type[slot]];
    // `_rowAboveHorizon` of a row holding no box.
    if (!pointVisibleByNumbers(h, x, y, z)) return SAMPLE_NONE;
    if (type !== 'SAT' && entry) {
      const scale = 1 - 1 / Math.sqrt(x * x + y * y + z * z);
      if (!pointVisibleByNumbers(h, x * scale, y * scale, z * scale))
        return SAMPLE_NONE;
    }
    // `_projectRowAt`.
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (w <= 0) return SAMPLE_NONE;
    const invW = 1 / w;
    const sx =
      ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * width;
    const sy =
      (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) *
      height;
    // `_rowBaseHalfExtents`.
    this.reader.bracket(cols, slot, xyz);
    this._bracket[0] = this.reader.out[OUT_HALF_WIDTH];
    this._bracket[1] = this.reader.out[OUT_HALF_HEIGHT];
    const extents = this._extents;
    rowHalfExtents(this._bracket, type, cols, slot, xyz, cam, false, extents);
    const halfW = extents.halfW;
    const halfH = extents.halfH;
    if (!(
      sx < -halfW ||
      sx > width + halfW ||
      sy < -halfH ||
      sy > height + halfH
    ))
      return SAMPLE_NONE;
    const k = result.sampleCount++;
    result.ensureSamples(result.sampleCount);
    const s = result.samples;
    const so = k * SAMPLE_STRIDE;
    s[so + SAMPLE_SX] = sx;
    s[so + SAMPLE_SY] = sy;
    s[so + SAMPLE_HW] = halfW;
    s[so + SAMPLE_HH] = halfH;
    s[so + SAMPLE_X] = x;
    s[so + SAMPLE_X + 1] = y;
    s[so + SAMPLE_X + 2] = z;
    return k;
  }

  /** The reader's sizer given the input's view, as the page's `_viewRows`. */
  _viewReader() {
    const view = this._view;
    const eye = this._eye;
    eye.x = view[VIEW_EYE];
    eye.y = view[VIEW_EYE + 1];
    eye.z = view[VIEW_EYE + 2];
    const pose = this._pose;
    pose.position.x = view[VIEW_POSE];
    pose.position.y = view[VIEW_POSE + 1];
    pose.position.z = view[VIEW_POSE + 2];
    pose.direction.x = view[VIEW_DIR];
    pose.direction.y = view[VIEW_DIR + 1];
    pose.direction.z = view[VIEW_DIR + 2];
    pose.fovy = view[VIEW_FOVY];
    this.reader.view(
      view[VIEW_POSED] === 1 ? pose : null,
      view[VIEW_HAS_EYE] === 1 ? eye : null,
      view[VIEW_VIEWPORT],
    );
  }

  /**
   * A sphere (centre and radius into `rows` at `at`) holding every point
   * the slot's motion gives it while its source's clock is from `from` to
   * `to`, as `DetectionRowReader.position` reads it (`iconMotion.js`'s
   * `motionPositionAt`): a point, the part of a lerp's line its clamped
   * fraction covers, or the part of an arc its clamped time covers, which it
   * runs at a constant speed (the root of its speed and climb squared), so
   * its middle is within half that speed times the time from every point.
   * False for a motion it cannot bound (the page reads the slot itself).
   */
  _bound(cols, slot, rows, at) {
    const from = this._window[0];
    const to = this._window[1];
    // A slot moved by its layer this frame (an override) is the page's.
    if (cols.overrideFrame[slot] === cols.frame && cols.frame !== 0)
      return false;
    const m = cols.motion;
    const o = slot * MOTION_STRIDE;
    const kind = cols.kind[slot];
    if (kind === MOTION_POINT) {
      rows[at] = m[o];
      rows[at + 1] = m[o + 1];
      rows[at + 2] = m[o + 2];
      rows[at + 3] = BOUND_SLACK_M;
      return Number.isFinite(m[o] + m[o + 1] + m[o + 2]);
    }
    if (kind === MOTION_LERP) {
      const t0 = m[o + 6];
      const span = Math.max(m[o + 7] - t0, LERP_STEP_MS);
      const f0 = Math.min(1, Math.max(0, (from - t0) / span));
      const f1 = Math.min(1, Math.max(0, (to - t0) / span));
      const ax = m[o] + (m[o + 3] - m[o]) * f0;
      const ay = m[o + 1] + (m[o + 4] - m[o + 1]) * f0;
      const az = m[o + 2] + (m[o + 5] - m[o + 2]) * f0;
      const bx = m[o] + (m[o + 3] - m[o]) * f1;
      const by = m[o + 1] + (m[o + 4] - m[o + 1]) * f1;
      const bz = m[o + 2] + (m[o + 5] - m[o + 2]) * f1;
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      rows[at] = (ax + bx) / 2;
      rows[at + 1] = (ay + by) / 2;
      rows[at + 2] = (az + bz) / 2;
      rows[at + 3] = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2 + BOUND_SLACK_M;
      return Number.isFinite(
        rows[at] + rows[at + 1] + rows[at + 2] + rows[at + 3],
      );
    }
    if (kind === MOTION_ARC) {
      const t0 = m[o + 3];
      const minDt = m[o + 4];
      const maxDt = m[o + 5];
      const speed = Math.abs(m[o + 6] || 0);
      const climb = Math.abs(m[o + 9] || 0);
      const d0 = Math.min(maxDt, Math.max(minDt, (from - t0) / 1000));
      const d1 = Math.min(maxDt, Math.max(minDt, (to - t0) / 1000));
      // The arc at the middle of its covered time.
      const clock = cols.clock;
      cols.clock = t0 + ((d0 + d1) / 2) * 1000;
      this.reader.position(cols, slot, this._point);
      cols.clock = clock;
      rows[at] = this._point[0];
      rows[at + 1] = this._point[1];
      rows[at + 2] = this._point[2];
      rows[at + 3] =
        (Math.sqrt(speed * speed + climb * climb) * Math.abs(d1 - d0)) / 2 +
        BOUND_SLACK_M;
      return Number.isFinite(
        rows[at] + rows[at + 1] + rows[at + 2] + rows[at + 3],
      );
    }
    return false;
  }
}

/**
 * At most a point's height above the ellipsoid as the source's horizon
 * test reads it (`horizonPoint`: its radius less its radius scaled to the
 * unit sphere), so a point lower than it is no higher than this.
 */
function geodeticHeightBound(p, at) {
  const x = p[at];
  const y = p[at + 1];
  const z = p[at + 2];
  const o = WGS84.oneOverRadii;
  const radius = Math.sqrt(x * x + y * y + z * z);
  const sx = x * o.x;
  const sy = y * o.y;
  const sz = z * o.z;
  const scaled = Math.sqrt(sx * sx + sy * sy + sz * sz);
  return radius * (1 - 1 / scaled);
}

// ---------------------------------------------------------------------------
// The page's tests of a cell
// ---------------------------------------------------------------------------

/** A cell wholly past the horizon (`sphereHorizon`). */
export const SPHERE_HIDDEN = 0;
/** A cell wholly this side of it. */
export const SPHERE_SEEN = 1;
/** A cell across it, or a camera the test does not hold for. */
export const SPHERE_ACROSS = 2;
/** Margin of the cell tests, in the ellipsoid's scaled space. */
const SPHERE_EPSILON = 1e-7;

/**
 * Whether every point of a sphere (centre `cells[at..at+2]`, radius
 * `cells[rAt]`) is off a screen of `size[0]` by `size[1]` px with `vp` its
 * view-projection, by at least `margin[0]` px past an edge, or behind the
 * eye: where a sweep's projection (`detection.js`'s `_projectRowAt`, `x`
 * from `(X / W + 1) / 2 * width`, `y` from `(1 - Y / W) / 2 * height`) puts
 * it further than `margin[0]` past an edge, or finds it behind. Each edge
 * is a plane in the world, `X - k W > 0` and its like (`k` the edge with the
 * margin in clip units); the sphere is wholly beyond one where its centre is
 * further than its radius from it.
 */
export function sphereOffScreen(vp, size, cells, at, rAt, margin) {
  const cx = cells[at];
  const cy = cells[at + 1];
  const cz = cells[at + 2];
  const r = cells[rAt];
  const kx = 1 + (2 * margin[0]) / size[0];
  const ky = 1 + (2 * margin[0]) / size[1];
  for (let edge = 0; edge < 4; edge++) {
    const row = edge < 2 ? 0 : 1;
    const sign = edge % 2 === 0 ? 1 : -1;
    const k = edge < 2 ? kx : ky;
    const ax = sign * vp[row] - k * vp[3];
    const ay = sign * vp[row + 4] - k * vp[7];
    const az = sign * vp[row + 8] - k * vp[11];
    const d = sign * vp[row + 12] - k * vp[15];
    const length = Math.sqrt(ax * ax + ay * ay + az * az);
    if (ax * cx + ay * cy + az * cz + d > r * length * (1 + 1e-9) + 1e-6)
      return true;
  }
  return false;
}

/**
 * Whether every point of the sphere at (`cx`, `cy`, `cz`), radius `r`, is
 * past the horizon told by `h` (`QueryPort.horizonNumbers`) or every point
 * this side of it, by the same test (`pointVisibleByNumbers`): a point is
 * past it where it is behind the horizon plane (its scaled point's dot with
 * the scaled eye below 1) and within the cone the ellipsoid's limb makes
 * from the eye. The sphere is taken to the scaled space whole, its radius
 * by the largest inverse radius; a margin keeps a sphere touching either
 * edge across it. Numbers, not a point: a point passed to a call is boxed.
 */
export function sphereHorizon(h, cells, at, rAt) {
  const cx = cells[at];
  const cy = cells[at + 1];
  const cz = cells[at + 2];
  const r = cells[rAt];
  const limb = h[6];
  if (!(limb > SPHERE_EPSILON)) return SPHERE_ACROSS;
  const ex = h[3];
  const ey = h[4];
  const ez = h[5];
  const qx = cx * h[0];
  const qy = cy * h[1];
  const qz = cz * h[2];
  const rho = r * Math.max(h[0], h[1], h[2]);
  const el = Math.sqrt(limb + 1);
  const qe = qx * ex + qy * ey + qz * ez;
  const tx = qx - ex;
  const ty = qy - ey;
  const tz = qz - ez;
  const d = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (!(d > rho)) return SPHERE_ACROSS;
  const cos = -(tx * ex + ty * ey + tz * ez) / (d * el);
  const theta = Math.acos(Math.max(-1, Math.min(1, cos)));
  const cone = Math.asin(1 / el);
  const spread = Math.asin(rho / d);
  if (
    qe + rho * el < 1 - SPHERE_EPSILON &&
    theta + spread < cone - SPHERE_EPSILON
  )
    return SPHERE_HIDDEN;
  if (
    qe - rho * el > 1 + SPHERE_EPSILON ||
    theta - spread > cone + SPHERE_EPSILON
  )
    return SPHERE_SEEN;
  return SPHERE_ACROSS;
}
