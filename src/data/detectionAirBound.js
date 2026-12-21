/**
 * Where an aircraft of a detection source can be drawn this paint, bounded
 * without placing it: a centre on the screen and a reach about it, its
 * rectangle (`_rowBaseHalfExtents`, at its least 6.5 px) wherever it is
 * placed inside them. Detection measures an aircraft for the rectangles
 * vessel labels avoid only where a label is tested within its bound
 * (`detection.js`, `_vesselAirHits`).
 *
 * Its place is its motion's at the source's clock (`DetectionRowReader.
 * position`): a point's or an override's, a lerp's (placed exactly, as
 * `MotionPath.atInto`), or an arc's fix and how far its speed and climb
 * take it in its time. Its size is the most its bracket can give
 * (`DetectionRowReader.bracket`) there: a fixed or overridden size, or an
 * icon's half at its most drawn px (`IconSizer.drawn`) or turned by its
 * beam, length and height (`_turned`), and never less
 * than the fallback's most (36 px).
 */
import { LERP_STEP_MS } from '../render/motion/iconMotion.js';
import { ICON_SMOOTH_MAX_K_PX } from './iconTrueSize.js';
import {
  FLAG_TURN_AS_MODEL,
  MOTION_ARC,
  MOTION_LERP,
  MOTION_POINT,
  MOTION_STRIDE,
  OVERRIDE_STRIDE,
  PARAM_HALF_DEN,
  PARAM_HALF_MAX,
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

/**
 * The most half size an aircraft's rectangle has with no bracket of its own
 * (`_rowBaseHalfExtents`' fallback).
 */
export const AIR_HALF_FALLBACK_MAX = 36;

/** An aircraft's screen bound, for one paint's view (`view`). */
export class AirBound {
  constructor() {
    /** Out (`bound`): the centre, and the reach about it, in CSS px. */
    this.x = 0;
    this.y = 0;
    this.rx = 0;
    this.ry = 0;
    this._vp = null;
    this._width = 0;
    this._height = 0;
    this._sizer = null;
    this._n0 = 0;
    this._n1 = 0;
    this._n3 = 0;
  }

  /**
   * The paint's view: its view-projection (as `_projectRowAt` takes it),
   * its size and the reader's sizer, viewed for the paint.
   */
  view(vp, width, height, sizer) {
    this._vp = vp;
    this._width = width;
    this._height = height;
    this._sizer = sizer;
    // How much each projected coordinate can change per metre moved.
    this._n0 = Math.sqrt(vp[0] * vp[0] + vp[4] * vp[4] + vp[8] * vp[8]);
    this._n1 = Math.sqrt(vp[1] * vp[1] + vp[5] * vp[5] + vp[9] * vp[9]);
    this._n3 = Math.sqrt(vp[3] * vp[3] + vp[7] * vp[7] + vp[11] * vp[11]);
  }

  /**
   * The bound of slot `slot` of `cols`, into `x`..`ry`. False where it
   * cannot be bounded so: a card places it, its motion is of another kind,
   * a number is not finite, or it can be at or behind the camera.
   */
  bound(cols, slot) {
    if (cols.cardEntry[slot] >= 0) return false;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let reach = 0;
    let half = AIR_HALF_FALLBACK_MAX;
    if (cols.overrideFrame[slot] === cols.frame && cols.frame !== 0) {
      const o = slot * OVERRIDE_STRIDE;
      cx = cols.override[o];
      cy = cols.override[o + 1];
      cz = cols.override[o + 2];
      // Its bracket is the override's (none not a number gives one).
      const hw = cols.override[o + 3];
      const hh = cols.override[o + 4];
      if (hw > half) half = hw;
      if (hh > half) half = hh;
    } else {
      const m = cols.motion;
      const o = slot * MOTION_STRIDE;
      const kind = cols.kind[slot];
      if (kind === MOTION_POINT) {
        cx = m[o];
        cy = m[o + 1];
        cz = m[o + 2];
      } else if (kind === MOTION_LERP) {
        const span = Math.max(m[o + 7] - m[o + 6], LERP_STEP_MS);
        const f = Math.min(1, Math.max(0, (cols.clock - m[o + 6]) / span));
        cx = m[o] + (m[o + 3] - m[o]) * f;
        cy = m[o + 1] + (m[o + 4] - m[o + 1]) * f;
        cz = m[o + 2] + (m[o + 5] - m[o + 2]) * f;
      } else if (kind === MOTION_ARC) {
        // Its reach and climb, each a unit direction's: together at most
        // their sum (`MotionPath.atInto`, a NaN speed or climb as 0).
        const dt = Math.min(
          m[o + 5],
          Math.max(m[o + 4], (cols.clock - m[o + 3]) / 1000),
        );
        cx = m[o];
        cy = m[o + 1];
        cz = m[o + 2];
        reach =
          (Math.abs(m[o + 6] || 0) + Math.abs(m[o + 9] || 0)) * Math.abs(dt);
      } else return false;
      const sk = cols.sizeKind[slot];
      const so = slot * SIZE_STRIDE;
      if (sk === SIZE_FIXED) {
        const bw = cols.size[so];
        const bh = cols.size[so + 1];
        if (bw > half) half = bw;
        if (bh > half) half = bh;
      } else if (sk === SIZE_ICON) {
        const icon = this._iconHalf(cols, slot, so, cx, cy, cz, reach);
        if (!(icon >= 0)) return false;
        if (icon > half) half = icon;
      }
    }
    const vp = this._vp;
    const n3 = this._n3;
    const w = vp[3] * cx + vp[7] * cy + vp[11] * cz + vp[15];
    const near = w - reach * n3;
    if (!(near > 0)) return false;
    const invW = 1 / w;
    const nx = (vp[0] * cx + vp[4] * cy + vp[8] * cz + vp[12]) * invW;
    const ny = (vp[1] * cx + vp[5] * cy + vp[9] * cz + vp[13]) * invW;
    // A move of `reach` changes x/w by at most reach (|row 0| + |x/w|
    // |row 3|) / (w - reach |row 3|), and so for y.
    const x = (nx * 0.5 + 0.5) * this._width;
    const y = (0.5 - ny * 0.5) * this._height;
    const rx =
      (0.5 * this._width * reach * (this._n0 + Math.abs(nx) * n3)) / near +
      half;
    const ry =
      (0.5 * this._height * reach * (this._n1 + Math.abs(ny) * n3)) / near +
      half;
    if (!Number.isFinite(x + y + rx + ry)) return false;
    this.x = x;
    this.y = y;
    this.rx = rx;
    this.ry = ry;
    return true;
  }

  /**
   * The most half an icon-sized bracket gives within `reach` of (cx, cy,
   * cz): its drawn px at most the larger of its symbol's most (its base by
   * the most of its near-far curve and of its recession) and its true size
   * at the least depth there, and the smoothing's most; the half that
   * gives, within its source's halves. 0 where a number of it is not one
   * (the bracket then gives none); -1 where it cannot be bounded so.
   */
  _iconHalf(cols, slot, so, cx, cy, cz, reach) {
    const s = cols.size;
    const p = cols.params;
    const sizer = this._sizer;
    let curve = 1;
    if (Math.abs(s[so + 3]) > curve) curve = Math.abs(s[so + 3]);
    if (Math.abs(s[so + 5]) > curve) curve = Math.abs(s[so + 5]);
    let recede = 1;
    const eased = Math.abs(1 + (p[PARAM_SCALE_FLOOR] - 1) * p[PARAM_STRENGTH]);
    if (eased > recede) recede = eased;
    const shrink = Math.abs(p[PARAM_SHRINK]);
    if (shrink === shrink) recede *= shrink;
    let drawn = Math.abs(s[so]) * curve * recede;
    const trueSizeM = s[so + 1];
    // The least depth within its reach, and so the least metres per px.
    let leastMpp = Number.NaN;
    if (sizer.posed) {
      const depth =
        (cx - sizer.poseX) * sizer.dirX +
        (cy - sizer.poseY) * sizer.dirY +
        (cz - sizer.poseZ) * sizer.dirZ -
        reach;
      if (depth > 0)
        leastMpp = (2 * depth * sizer.tanHalfFovy) / sizer.viewportHeight;
    }
    if (trueSizeM > 0 && sizer.posed) {
      if (!(leastMpp > 0)) return -1;
      const truePx = trueSizeM / leastMpp;
      if (truePx > drawn) drawn = truePx;
    }
    drawn += ICON_SMOOTH_MAX_K_PX / 4;
    const num = p[PARAM_HALF_NUM];
    const den = p[PARAM_HALF_DEN];
    if (!(num >= 0 && den > 0)) return -1;
    let half = Math.ceil((drawn * num) / den) + p[PARAM_HALF_PAD];
    const hi = p[PARAM_HALF_MAX];
    const lo = p[PARAM_HALF_MIN];
    if (hi < half) half = hi;
    if (lo > half) half = lo;
    if (half !== half) half = 0;
    // Turned by a beam (`DetectionRowReader._turned`, not kept within the
    // halves): each axis's span at most half its beam and length and its
    // height, over its units per px at their least: metres per px at its
    // least depth as a model, else its quad's metres over its most drawn px.
    const beam = s[so + 6];
    if (beam === beam) {
      const span =
        Math.abs(beam) / 2 + Math.abs(s[so + 7]) / 2 + Math.abs(s[so + 8]);
      let units = leastMpp;
      if ((cols.flags[slot] & FLAG_TURN_AS_MODEL) === 0)
        units = s[so + 9] / drawn;
      if (!(units > 0)) return -1;
      const turned = Math.ceil(span / units) + 2;
      if (!Number.isFinite(turned)) return -1;
      if (turned > half) half = turned;
    }
    return half;
  }
}
