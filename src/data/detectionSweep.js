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
 * difference: those of a cell wholly past the horizon for its camera now
 * (see `detection.js`); every other row it reads and tests itself, as it
 * always did. A slot written since the index was made, one with an
 * override this frame, a source clock outside the window or no index at all
 * is read and tested by the page too.
 *
 * It imports nothing that reads the page, a renderer or a timer.
 */
import {
  MOTION_ARC,
  MOTION_LERP,
  MOTION_POINT,
  MOTION_STRIDE,
  NUM_FRP,
  NUM_MAGNITUDE,
  NUM_STRIDE,
  PARAM_HORIZON_LIFT_M,
  DetectionRowReader,
} from './detectionSource.js';
import { WGS84 } from '../geo/ellipsoid.js';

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
export const RJOB_STRIDE = 8;

/**
 * A cell's numbers (`cells`, `CELL_STRIDE` a cell): its sphere's centre
 * (x, y, z), its radius, and its radius holding its slots as their
 * source's horizon test lifts them.
 */
export const CELL_X = 0;
export const CELL_R = 3;
export const CELL_LIFTED_R = 4;
export const CELL_STRIDE = 5;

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
    return at + 1;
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
    if (this.slotCells.length >= n) return;
    const next = new Int32Array(capacityFor(this.slotCells.length, n));
    next.set(this.slotCells);
    this.slotCells = next;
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
    return at + 4;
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
    /** Each cell's row count while building. */
    this._counts = new Float64Array(64);
    this._end = new Float64Array(3);
  }

  /**
   * Index every job of `input` into `result`: the columns of a job's source
   * by `sourceOf(key)` (null: not indexed).
   */
  step(input, sourceOf, result) {
    result.gen = input.gen;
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
    for (let slot = 0; slot < high; slot++) {
      const c = this._rowCell[slot];
      slotCells[slotAt + slot] = c;
      if (c < 0) continue;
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
    return r;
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
