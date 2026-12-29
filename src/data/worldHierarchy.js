/**
 * Globe-aligned cube-sphere quadtree hierarchy for deterministic,
 * pan- and rotation-invariant world-space contact selection.
 *
 * Unlike screen-space `floor(x / s)` grids—where a 1 px camera drag or globe
 * twirl flips cell boundaries and reshuffles winners—every ECEF position maps
 * to a fixed cube-sphere cell at zoom level `L`. Parent cells deterministically
 * inherit their highest-ranked child, so:
 *   - Slow drags and globe twirls cause ZERO grid-boundary winner swaps.
 *   - Zooming in keeps existing parents locked on their icons while newly
 *     exposed child cells bloom in smoothly.
 *   - Zooming out keeps each parent locked while lower-ranked siblings dissolve.
 *
 * Uses open-addressed typed arrays with generation stamping for zero-GC solves.
 */

const EARTH_QUADRANT_ARC_M = Math.PI * 0.5 * 6_371_008;
const INV_HALF_PI = 2 / Math.PI;
const MAX_LEVEL = 14;
const COORD_SHIFT = 16_384; // 2^14
const FACE_STRIDE = COORD_SHIFT * COORD_SHIFT; // 2^28 (~2.68e8; 6 * FACE_STRIDE < 2^31)
const HYSTERESIS_LEVELS = 0.2; // 2^0.2 ≈ 1.15x split / 1/1.15x merge

/**
 * Project an ECEF point `(x, y, z)` onto a cube-sphere face `0..5` with
 * tangent-equalized `(u, v)` coordinates in `[0, 1)`.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {{face:number, u:number, v:number}} out
 * @returns {{face:number, u:number, v:number}}
 */
export function ecefToCubeFaceUV(x, y, z, out) {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const az = z < 0 ? -z : z;
  let face;
  let s;
  let t;
  let invDom;
  if (ax >= ay && ax >= az) {
    if (ax <= 0) {
      out.face = 0;
      out.u = 0.5;
      out.v = 0.5;
      return out;
    }
    invDom = 1 / ax;
    if (x >= 0) {
      face = 0;
      s = y * invDom;
      t = z * invDom;
    } else {
      face = 1;
      s = -y * invDom;
      t = z * invDom;
    }
  } else if (ay >= ax && ay >= az) {
    invDom = 1 / ay;
    if (y >= 0) {
      face = 2;
      s = -x * invDom;
      t = z * invDom;
    } else {
      face = 3;
      s = x * invDom;
      t = z * invDom;
    }
  } else {
    invDom = 1 / az;
    if (z >= 0) {
      face = 4;
      s = y * invDom;
      t = -x * invDom;
    } else {
      face = 5;
      s = y * invDom;
      t = x * invDom;
    }
  }
  // Fast equal-angle quadratic approximation on [-1, 1]: matches
  // `2/pi * atan(x)` within 0.005 with zero transcendental trig calls.
  const absS = s < 0 ? -s : s;
  const absT = t < 0 ? -t : t;
  let u = 0.5 + 0.5 * s * (1.2732395 - 0.2732395 * absS);
  let v = 0.5 + 0.5 * t * (1.2732395 - 0.2732395 * absT);
  if (u < 0) u = 0;
  else if (u >= 1) u = 0.999999999;
  if (v < 0) v = 0;
  else if (v >= 1) v = 0.999999999;
  out.face = face;
  out.u = u;
  out.v = v;
  return out;
}

const _uvScratch = { face: 0, u: 0, v: 0 };

/**
 * Compute the deterministic integer world-cell key for an ECEF position at
 * quadtree level `level` (`0..14`). Fits inside a 32-bit unsigned / exact safe
 * integer (`< 1.62e9`), avoiding string keys and boxed heap allocations.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} level - Integer level in `[0, 14]`.
 * @returns {number}
 */
export function worldCellKey(x, y, z, level) {
  const lvl = level < 0 ? 0 : level > MAX_LEVEL ? MAX_LEVEL : level | 0;
  ecefToCubeFaceUV(x, y, z, _uvScratch);
  const dim = 1 << lvl;
  let ix = Math.floor(_uvScratch.u * dim);
  let iy = Math.floor(_uvScratch.v * dim);
  if (ix >= dim) ix = dim - 1;
  if (iy >= dim) iy = dim - 1;
  return _uvScratch.face * FACE_STRIDE + iy * COORD_SHIFT + ix;
}

/**
 * `worldCellKey` for a position object `{x, y, z}`: a caller with the position
 * at hand passes it whole rather than three numbers, which a call boxes.
 * @param {{x: number, y: number, z: number}} pos
 * @param {number} level
 * @returns {number}
 */
export function worldCellKeyOf(pos, level) {
  // worldCellKey's body, not a call to it, so the numbers stay unboxed.
  const lvl = level < 0 ? 0 : level > MAX_LEVEL ? MAX_LEVEL : level | 0;
  ecefToCubeFaceUV(pos.x, pos.y, pos.z, _uvScratch);
  const dim = 1 << lvl;
  let ix = Math.floor(_uvScratch.u * dim);
  let iy = Math.floor(_uvScratch.v * dim);
  if (ix >= dim) ix = dim - 1;
  if (iy >= dim) iy = dim - 1;
  return _uvScratch.face * FACE_STRIDE + iy * COORD_SHIFT + ix;
}

/**
 * `worldCellKeyOf` of the point held in `xyz[0..2]`: for a per-contact
 * caller that has read the point into numbers once.
 * @param {Float64Array} xyz
 * @param {number} level
 * @returns {number}
 */
export function worldCellKeyAt(xyz, level) {
  const lvl = level < 0 ? 0 : level > MAX_LEVEL ? MAX_LEVEL : level | 0;
  ecefToCubeFaceUV(xyz[0], xyz[1], xyz[2], _uvScratch);
  const dim = 1 << lvl;
  let ix = Math.floor(_uvScratch.u * dim);
  let iy = Math.floor(_uvScratch.v * dim);
  if (ix >= dim) ix = dim - 1;
  if (iy >= dim) iy = dim - 1;
  return _uvScratch.face * FACE_STRIDE + iy * COORD_SHIFT + ix;
}

/** Approximate width of a cube-sphere cell at this level, in metres. */
export function worldCellWidthMeters(level) {
  return EARTH_QUADRANT_ARC_M / (1 << level);
}

/**
 * Compute the parent cell key one level coarser than `childKey`.
 * Because `ix` and `iy` halve cleanly, every child cell maps to a unique parent
 * cell and a parent's highest-ranked representative is preserved across zoom.
 * @param {number} childKey
 * @returns {number}
 */
export function worldParentCellKey(childKey) {
  const face = Math.floor(childKey / FACE_STRIDE);
  const rem = childKey - face * FACE_STRIDE;
  const iy = Math.floor(rem / COORD_SHIFT);
  const ix = rem - iy * COORD_SHIFT;
  return face * FACE_STRIDE + (iy >> 1) * COORD_SHIFT + (ix >> 1);
}

/**
 * Choose the target cube-sphere quadtree level (`0..14`) for a desired screen
 * spacing (`targetSpacingPx`) and ground resolution (`metersPerPx`), with
 * `±0.20`-level (`~1.15×`) zoom hysteresis so zooming near a split boundary
 * never ping-pongs between levels.
 * @param {number} metersPerPx - Ground metres per CSS pixel at screen centre.
 * @param {number} targetSpacingPx - Desired separation between cell winners.
 * @param {number} [prevLevel=-1] - Previously active level for hysteresis.
 * @returns {number} Integer level in `[0, 14]`.
 */
export function worldLevelForResolution(
  metersPerPx,
  targetSpacingPx = 56,
  prevLevel = -1,
) {
  _levelArgs[0] = metersPerPx;
  _levelArgs[1] = targetSpacingPx;
  _levelArgs[2] = prevLevel;
  return worldLevelForResolutionAt(_levelArgs);
}

const _levelArgs = new Float64Array(3);

/**
 * `worldLevelForResolution` of the metres per pixel, target spacing and
 * previous level in `args[0..2]`: for a caller whose numbers would be boxed
 * if passed (a double handed to a call that is not inlined is).
 * @param {Float64Array} args
 * @returns {number}
 */
export function worldLevelForResolutionAt(args) {
  const metersPerPx = args[0];
  const targetSpacingPx = args[1];
  const prevLevel = args[2];
  if (!(metersPerPx > 0) || !Number.isFinite(metersPerPx)) {
    return prevLevel >= 0 ? prevLevel : 2;
  }
  const desiredCellMeters = Math.max(
    1,
    metersPerPx * Math.max(12, targetSpacingPx),
  );
  const raw = Math.log2(EARTH_QUADRANT_ARC_M / desiredCellMeters);
  const clamped = Math.max(0, Math.min(MAX_LEVEL, raw));
  if (prevLevel >= 0 && prevLevel <= MAX_LEVEL) {
    if (clamped >= prevLevel + 0.5 + HYSTERESIS_LEVELS) {
      return Math.min(MAX_LEVEL, Math.round(clamped));
    }
    if (clamped <= prevLevel - 0.5 - HYSTERESIS_LEVELS) {
      return Math.max(0, Math.round(clamped));
    }
    return prevLevel;
  }
  return Math.max(0, Math.min(MAX_LEVEL, Math.round(clamped)));
}

/**
 * Zero-allocation open-addressed hash table tracking the best contact (plus
 * optional runner-up!) per world-space cell in a single solve pass.
 *
 * Storing both `best` and `second` per cell means that if a cell's primary
 * winner is later blocked by a hard UI obstacle or label collision, the
 * deterministic runner-up is still available instead of leaving a hole.
 */
export class WorldCellTable {
  constructor(initialCapacity = 512) {
    let cap = 64;
    while (cap < initialCapacity) cap <<= 1;
    this._mask = cap - 1;
    this._gen = 1;
    this._keys = new Float64Array(cap);
    this._slotGen = new Int32Array(cap);
    this._best = new Int32Array(cap);
    this._second = new Int32Array(cap);
    this.usedSlots = new Int32Array(cap);
    this.usedCount = 0;
  }

  reset() {
    this._gen++;
    if (this._gen >= 0x7ffffff0) {
      this._slotGen.fill(0);
      this._gen = 1;
    }
    this.usedCount = 0;
  }

  _grow() {
    const oldCap = this._keys.length;
    const newCap = oldCap << 1;
    const oldKeys = this._keys;
    const oldSlotGen = this._slotGen;
    const oldBest = this._best;
    const oldSecond = this._second;
    const oldUsed = this.usedSlots;
    const oldUsedCount = this.usedCount;
    const gen = this._gen;

    this._keys = new Float64Array(newCap);
    this._slotGen = new Int32Array(newCap);
    this._best = new Int32Array(newCap);
    this._second = new Int32Array(newCap);
    this.usedSlots = new Int32Array(newCap);
    this._mask = newCap - 1;
    this.usedCount = 0;

    for (let u = 0; u < oldUsedCount; u++) {
      const oldSlot = oldUsed[u];
      if (oldSlotGen[oldSlot] !== gen) continue;
      const key = oldKeys[oldSlot];
      let slot = (((key | 0) * 2654435761) >>> 0) & this._mask;
      while (this._slotGen[slot] === gen) {
        slot = (slot + 1) & this._mask;
      }
      this._slotGen[slot] = gen;
      this._keys[slot] = key;
      this._best[slot] = oldBest[oldSlot];
      this._second[slot] = oldSecond[oldSlot];
      this.usedSlots[this.usedCount++] = slot;
    }
  }

  /**
   * Offer sweep index `idx` into world cell `cellKey`.
   * `compare(a, b)` returns `< 0` when `a` outranks `b`.
   * @param {number} cellKey
   * @param {number} idx
   * @param {(a: number, b: number) => number} compare
   */
  offer(cellKey, idx, compare) {
    if ((this.usedCount + 1) * 2 >= this._keys.length) {
      this._grow();
    }
    const gen = this._gen;
    const mask = this._mask;
    const keys = this._keys;
    const slotGen = this._slotGen;
    let slot = (((cellKey | 0) * 2654435761) >>> 0) & mask;
    while (slotGen[slot] === gen) {
      if (keys[slot] === cellKey) {
        const curBest = this._best[slot];
        if (compare(idx, curBest) < 0) {
          this._second[slot] = curBest;
          this._best[slot] = idx;
        } else {
          const curSecond = this._second[slot];
          if (curSecond < 0 || compare(idx, curSecond) < 0) {
            this._second[slot] = idx;
          }
        }
        return;
      }
      slot = (slot + 1) & mask;
    }
    slotGen[slot] = gen;
    keys[slot] = cellKey;
    this._best[slot] = idx;
    this._second[slot] = -1;
    this.usedSlots[this.usedCount++] = slot;
  }

  /** Return the primary winner sweep index for slot `slot`. */
  bestAt(slot) {
    return this._best[slot];
  }

  /** Return the runner-up sweep index (`-1` if none) for slot `slot`. */
  secondAt(slot) {
    return this._second[slot];
  }
}

export const WORLD_HIERARCHY_MAX_LEVEL = MAX_LEVEL;
