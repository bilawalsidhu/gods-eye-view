/**
 * Which contacts are so far outside the view that a paint of detection need
 * not read them: of a layer that covers the world, most of those on this side
 * of the horizon are off the screen, and each was projected, tested against
 * the horizon and measured to find so.
 *
 * Off the screen, a contact with no box and not tracked gives a paint only its
 * count in its group cell (`DetectionBracketGroups`), and a cell is drawn only
 * where a contact on the screen is in it. So one is passed over when no part
 * of its bracket can be on the screen, and no contact that is can share its
 * cell: it is further outside one of the view's sides than a cell reaches. A
 * cell is a column over its ground: a contact high above the rest (a
 * satellite) on the screen shares one with contacts far below and out of view,
 * so each such is noted first (`noteHigh`), and those under it are read.
 *
 * A cell keeps its size on the screen, and whether it is grouped, until the
 * view zooms or its count changes. So it has them from where it came near the
 * view, not from further out: one at the edge of being grouped may come out
 * the other way after a pan, as it may when the view is reached by a zoom.
 *
 * Where any of this cannot be told (a size that is no number, a view that is
 * warped), the contact is read as before.
 */
import {
  PARAM_HALF_DEN,
  PARAM_HALF_MIN,
  PARAM_HALF_NUM,
  PARAM_HALF_PAD,
  PARAM_SCALE_FLOOR,
  PARAM_SHRINK,
  PARAM_STRENGTH,
  SIZE_FIXED,
  SIZE_ICON,
  SIZE_STRIDE,
} from './detectionSource.js';

/** The most a bracket may reach from its contact: this many CSS px, or m. */
const REACH_PX = 192;
const REACH_M = 800;
/** An icon's drawn px over the larger of its symbol's and its true size's. */
const SMOOTH_PX = 8;
/**
 * Contacts up to this far from the globe's centre (m) share a height with the
 * ground: 20 km over the equator, 42 km over a pole. Those within `HIGH_SLACK_M`
 * of it are both low and high, as one may be read a little apart the two times.
 */
const LOW_R_M = 6_398_137;
const HIGH_SLACK_M = 5_000;
const LEAST_R_M = 6_330_000;
/** The most two low contacts over one place are apart in height. */
const LOW_SPAN_M = LOW_R_M - 6_350_000;
/**
 * A cell's width at its widest from corner to corner, over
 * `worldCellWidthMeters`: at most 1.03 a side, the sides up to 120° apart.
 */
const CELL_REACH = 1.8;
const EARTH_RADIUS_M = 6_371_008;
/** With more high contacts in view than this, or wider cells, all are read. */
const MAX_HIGH = 64;
const MAX_CELL_ANGLE = 0.5;

const LOW_R2 = LOW_R_M * LOW_R_M;
const HIGH_R2 = (LOW_R_M - HIGH_SLACK_M) ** 2;
const LEAST_R2 = LEAST_R_M * LEAST_R_M;

export class DetectionOffView {
  constructor() {
    /** Whether any contact may be passed over this paint. */
    this.on = false;
    /**
     * The view's left, right, bottom and top sides, `REACH_PX` out: each its
     * normal and offset, positive inside; then the same offsets with what is
     * passed over further out still.
     */
    this._sides = new Float64Array(20);
    /** The directions of the high contacts in view. */
    this._high = new Float64Array(MAX_HIGH * 3);
    this._highCount = 0;
    /** The squared cosine of the angle a cell reaches. */
    this._cos2 = new Float64Array(1);
  }

  /**
   * Start a paint seen by `vp` on a `width` by `height` view.
   * @param {ArrayLike<number>} vp - View projection, column major.
   * @param {number} width
   * @param {number} height
   * @param {number} cellMeters - The group cells' width, 0 with none drawn.
   * @returns {boolean} Whether the high contacts are to be noted.
   */
  begin(vp, width, height, cellMeters) {
    this._highCount = 0;
    const angle = (CELL_REACH * cellMeters) / EARTH_RADIUS_M;
    this.on = width > 0 && height > 0 && angle <= MAX_CELL_ANGLE;
    if (!this.on) return false;
    const out =
      REACH_M + (cellMeters > 0 ? CELL_REACH * cellMeters + LOW_SPAN_M : 0);
    const sides = this._sides;
    for (let s = 0; s < 4; s++) {
      const row = s < 2 ? 0 : 1;
      const sign = s % 2 === 0 ? 1 : -1;
      const reach = 1 + (2 * REACH_PX) / (row === 0 ? width : height);
      const a = reach * vp[3] + sign * vp[row];
      const b = reach * vp[7] + sign * vp[row + 4];
      const c = reach * vp[11] + sign * vp[row + 8];
      const d = reach * vp[15] + sign * vp[row + 12];
      const o = s * 4;
      sides[o] = a;
      sides[o + 1] = b;
      sides[o + 2] = c;
      sides[o + 3] = d;
      sides[16 + s] = d + out * Math.sqrt(a * a + b * b + c * c);
    }
    this._cos2[0] = Math.cos(angle) ** 2;
    return cellMeters > 0;
  }

  /**
   * Note the contact at `xyz[0..2]` if it is high and in view: those that may
   * share its cell are read. One whose bracket may reach further than
   * `REACH_PX` is noted wherever it is.
   * @param {import('./detectionSource.js').DetectionColumns} cols
   * @param {number} slot
   * @param {Float64Array} xyz
   */
  noteHigh(cols, slot, xyz) {
    const x = xyz[0];
    const y = xyz[1];
    const z = xyz[2];
    const r2 = x * x + y * y + z * z;
    if (r2 <= HIGH_R2) return;
    const p = this._sides;
    for (let o = 0; o < 16; o += 4)
      if (x * p[o] + y * p[o + 1] + z * p[o + 2] + p[o + 3] < 0) {
        if (bracketWithinReach(cols, slot)) return;
        break;
      }
    if (this._highCount >= MAX_HIGH) {
      this.on = false;
      return;
    }
    const r = Math.sqrt(r2);
    const at = this._highCount++ * 3;
    this._high[at] = x / r;
    this._high[at + 1] = y / r;
    this._high[at + 2] = z / r;
  }

  /**
   * Whether the contact of a source's slot, at `xyz[0..2]`, may be passed
   * over, with no box and not tracked.
   * @param {import('./detectionSource.js').DetectionColumns} cols
   * @param {number} slot
   * @param {Float64Array} xyz
   * @returns {boolean}
   */
  passes(cols, slot, xyz) {
    const x = xyz[0];
    const y = xyz[1];
    const z = xyz[2];
    const p = this._sides;
    if (
      !(
        x * p[0] + y * p[1] + z * p[2] + p[16] < 0 ||
        x * p[4] + y * p[5] + z * p[6] + p[17] < 0 ||
        x * p[8] + y * p[9] + z * p[10] + p[18] < 0 ||
        x * p[12] + y * p[13] + z * p[14] + p[19] < 0
      )
    )
      return false;
    const r2 = x * x + y * y + z * z;
    if (!(r2 <= LOW_R2 && r2 >= LEAST_R2)) return false;
    const high = this._high;
    for (let i = 0, n = this._highCount * 3; i < n; i += 3) {
      const dot = x * high[i] + y * high[i + 1] + z * high[i + 2];
      if (dot > 0 && dot * dot >= r2 * this._cos2[0]) return false;
    }
    return bracketWithinReach(cols, slot);
  }
}

/**
 * Whether the slot's bracket, as `DetectionRowReader.bracket` sizes it,
 * reaches no further than `REACH_PX` or `REACH_M` wherever it is seen from.
 */
function bracketWithinReach(cols, slot) {
  if (cols.packed) {
    const { bracketHalfWidth: w, bracketHalfHeight: h } = cols.records[slot];
    return (w == null || w <= REACH_PX) && (h == null || h <= REACH_PX);
  }
  // Placed and sized anew this frame by its layer.
  if (cols.overrideFrame[slot] === cols.frame && cols.frame !== 0) return false;
  const kind = cols.sizeKind[slot];
  const s = cols.size;
  const o = slot * SIZE_STRIDE;
  if (kind === SIZE_FIXED) return s[o] <= REACH_PX && s[o + 1] <= REACH_PX;
  // Sized by its type: some tens of px at most.
  if (kind !== SIZE_ICON) return true;
  const p = cols.params;
  if (
    !(p[PARAM_HALF_MIN] <= REACH_PX) ||
    !(p[PARAM_SHRINK] <= 1) ||
    !(p[PARAM_SCALE_FLOOR] <= 1) ||
    !(p[PARAM_STRENGTH] >= 0 && p[PARAM_STRENGTH] <= 1)
  )
    return false;
  // Its symbol at its curve's largest, and its true size.
  const scale = s[o + 2] === s[o + 2] ? Math.max(1, s[o + 3], s[o + 5]) : 1;
  const symbolPx = s[o] * scale + SMOOTH_PX;
  const trueM = s[o + 1] > 0 ? s[o + 1] : 0;
  let half = p[PARAM_HALF_NUM] / p[PARAM_HALF_DEN];
  if (s[o + 6] === s[o + 6]) {
    // Turned: its beam, length and height, at their size or its quad's.
    const span = (s[o + 6] + s[o + 7]) / 2 + s[o + 8];
    if (!(span <= REACH_M)) return false;
    half = Math.max(half, span / s[o + 9]);
  }
  return (
    symbolPx * half + Math.max(0, p[PARAM_HALF_PAD]) + 3 <= REACH_PX &&
    trueM * half <= REACH_M
  );
}
