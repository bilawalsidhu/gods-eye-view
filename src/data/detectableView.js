/**
 * What a layer may leave out of the candidates it hands detection
 * (`getDetectableObjects(options)`, as `options.view`): a candidate detection
 * would drop at once, and with nothing else done for it, on this paint.
 *
 * Detection hands a view only on paints where every candidate it is given is
 * tested against this paint's camera and nothing else: no list is kept for
 * the paints after, and no bracket group counts a candidate off screen. On
 * other paints `options.view` is null, and a layer returns every candidate as
 * before.
 *
 * A candidate passes when detection holds anything for it: a box (shown or
 * fading) or a live callout. A layer never asks about a candidate it returns
 * as tracked (`skipLabel` without `tracked: false`); `keepsCandidate` keeps
 * those itself. Otherwise it is left out when:
 *
 * - it is past the horizon, by the paint's own horizon test;
 * - it is behind the eye (not for a candidate placed by its card, whose
 *   anchor is the card's);
 * - it is off the screen by more than its margin (not for a candidate placed
 *   by its card, nor through a sensor's lens).
 *
 * Those are the tests detection makes first, in its own numbers: what is left
 * out is what detection would have dropped. A layer counts what it left out
 * here, so detection still tells an empty field from a field it could not
 * see.
 */

/** The least margin (CSS px) a candidate is kept by off the screen. */
export const DETECTABLE_VIEW_MIN_MARGIN_PX = 40;

/** A view for one paint: begun by detection, asked by each layer in turn. */
export class DetectableView {
  /**
   * The candidate asked about: x, y and z of the point detection reads for
   * it (its `positionXYZ`, else its `position`) and its margin off the
   * screen in CSS px: no less than its bracket's half width and half height.
   * Written by the layer just before `keeps`, so no number is passed.
   */
  at = new Float64Array(4);
  /** The layer asking. */
  layerId = '';
  /** Candidates left out this paint. */
  culled = 0;
  /** Whether one of them was a moving kind (aircraft, satellite, vessel, vehicle). */
  culledMoving = false;
  _occluder = null;
  _vp = null;
  _width = 0;
  _height = 0;
  _viewport = false;
  _boxStatesByLayer = null;
  _liveByLayer = null;
  _boxStates = null;
  _live = null;
  /** The point for an occluder without a numeric test. */
  _point = { x: 0, y: 0, z: 0 };

  /**
   * Begin a paint.
   * @param {{occluder: ?object, viewProjectionMatrix: ArrayLike<number>, width: number, height: number}} frame
   * @param {Map<string, Map<*, object>>} boxStatesByLayer - Boxes held, by layer and source id.
   * @param {Map<string, Set<*>>} liveByLayer - Live callouts, by layer and source id.
   * @param {boolean} viewport - Whether the screen test applies (no lens).
   */
  begin(frame, boxStatesByLayer, liveByLayer, viewport) {
    this._occluder = frame.occluder ?? null;
    this._vp = frame.viewProjectionMatrix;
    this._width = frame.width;
    this._height = frame.height;
    this._viewport = viewport;
    this._boxStatesByLayer = boxStatesByLayer;
    this._liveByLayer = liveByLayer;
    this.culled = 0;
    this.culledMoving = false;
  }

  /** The layer about to be asked. */
  forLayer(layerId) {
    this.layerId = layerId;
    this._boxStates = this._boxStatesByLayer?.get(layerId) ?? null;
    this._live = this._liveByLayer?.get(layerId) ?? null;
  }

  /** Let go of what the paint lent. */
  end() {
    this._occluder = null;
    this._vp = null;
    this._boxStatesByLayer = null;
    this._liveByLayer = null;
    this._boxStates = null;
    this._live = null;
    this.layerId = '';
  }

  /**
   * Whether detection keeps the candidate in `at`: false when the layer may
   * leave it out (and it is counted as left out).
   * @param {*} sourceId - The candidate's `sourceId`.
   * @param {string} type - Its `type`.
   * @param {boolean} anchored - Whether it is placed by its card (`cardEntryId`).
   * @returns {boolean}
   */
  keeps(sourceId, type, anchored) {
    if (sourceId === null || sourceId === undefined) return true;
    if (this._boxStates !== null && this._boxStates.has(sourceId)) return true;
    if (this._live !== null && this._live.has(sourceId)) return true;
    const at = this.at;
    const occluder = this._occluder;
    if (occluder !== null) {
      let visible;
      if (typeof occluder.isPointVisibleAt === 'function')
        visible = occluder.isPointVisibleAt(at);
      else {
        const point = this._point;
        point.x = at[0];
        point.y = at[1];
        point.z = at[2];
        visible = occluder.isPointVisible(point);
      }
      if (!visible) return this._leaveOut(type);
    }
    if (anchored) return true;
    const vp = this._vp;
    if (!vp) return true;
    const x = at[0];
    const y = at[1];
    const z = at[2];
    // As detection projects it, in the same operations.
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (w <= 0) return this._leaveOut(type);
    if (!this._viewport) return true;
    const width = this._width;
    const height = this._height;
    const invW = 1 / w;
    const sx =
      ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * width;
    const sy =
      (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) *
      height;
    const margin =
      at[3] > DETECTABLE_VIEW_MIN_MARGIN_PX
        ? at[3]
        : DETECTABLE_VIEW_MIN_MARGIN_PX;
    if (
      sx < -margin ||
      sx > width + margin ||
      sy < -margin ||
      sy > height + margin
    )
      return this._leaveOut(type);
    return true;
  }

  /**
   * `keeps` of a candidate already made: tracked ones are kept, and its
   * point, id, type and card are read from it.
   * @param {object} candidate
   * @param {number} marginPx - See `at`.
   * @returns {boolean}
   */
  keepsCandidate(candidate, marginPx) {
    if (candidate.skipLabel === true && candidate.tracked !== false)
      return true;
    const at = this.at;
    const xyz = candidate.positionXYZ;
    if (xyz !== undefined && xyz !== null && xyz.length >= 3) {
      at[0] = xyz[0];
      at[1] = xyz[1];
      at[2] = xyz[2];
    } else {
      const position = candidate.position;
      if (!position) return true;
      at[0] = position.x;
      at[1] = position.y;
      at[2] = position.z;
    }
    at[3] = marginPx;
    const sourceId = candidate.sourceId ?? candidate.id;
    if (this.keeps(sourceId, candidate.type, Boolean(candidate.cardEntryId)))
      return true;
    // Detection counts a transit vehicle as moving whatever its type.
    if (
      typeof candidate.tier === 'string' &&
      candidate.tier.startsWith('transit_')
    )
      this.culledMoving = true;
    return false;
  }

  _leaveOut(type) {
    this.culled++;
    if (type === 'AIR' || type === 'SAT' || type === 'SEA' || type === 'VEH')
      this.culledMoving = true;
    return false;
  }
}
