/**
 * Screen-space overlap thinning for the Flights layer with HAL-1237 priority
 * ranking. Renderer-free and portable.
 *
 * A contact is left out only when its drawn icon would overlap on screen one
 * ranked before it by more than `overlap` times their mean drawn size, so busy
 * airports and approach corridors stay crisp without pile-up while sparse
 * regions and the globe limb stay lush.
 *
 * Ranking order (camera-independent, deterministic):
 *   1. `pinned` (tracked, pending-restore, focused, 3D-modeled, spotlighted, emergency) — always shown.
 *   2. `rank` descending (`computeFlightThinningRank`: military/fastjet/UAV → quadjet/widebody → airliner → bizjet/turboprop → helicopter → light → ground; falls back to `airborne ? 1 : 0`).
 *   3. `fnv1a(id)` ascending (deterministic hash tie-break).
 *   4. `id` ascending (exact tie-break).
 *
 * Small types (`smallType: true`) are left out unless `pinned`.
 *
 * A contact the same thinner kept in its last pass keeps its place: it ranks
 * `THIN_KEEP_RANK` higher, and stays until one ranked before it comes closer
 * than `THIN_KEEP_SHARE` of the gap a hidden contact needs to come back.
 * Ranks move with every new fix (climb rate, cruise height, staleness) and
 * contacts drift between passes, so without that margin two icons drawn on
 * top of each other would trade places, and the ones at the gap blink, every
 * pass.
 *
 * @module data/aircraftThinning
 */
import { fnv1a } from './fnv1a.js';

/**
 * Share of the separation a contact kept in the last pass needs to stay
 * shown; a hidden one needs the whole separation to come back.
 */
export const THIN_KEEP_SHARE = 0.75;

/**
 * Rank a contact kept in the last pass gains over contacts that were hidden:
 * more than a fix's climb rate (4), cruise height (2) and staleness (8) move
 * it together (`computeFlightThinningRank`).
 */
export const THIN_KEEP_RANK = 16;

/** Passes between sweeps of ids the thinner has not seen for a while. */
const KEPT_SWEEP_PASSES = 64;

const CELL_BIAS = 16_384;
const CELL_MAX = 32_767;

function nextPow2(n) {
  let cap = 64;
  while (cap < n) cap <<= 1;
  return cap;
}

function clampCell(v) {
  const i = v + CELL_BIAS;
  if (i < 0) return 0;
  if (i > CELL_MAX) return CELL_MAX;
  return i;
}

/** Pack `(col, row)` into a non-negative 30-bit V8 Smi key. */
function packCellKey(col, row) {
  return (clampCell(col) << 15) | clampCell(row);
}

/**
 * Reusable zero-allocation screen-space overlap thinner for hot flight ticks.
 *
 * Call `begin(capacity)` → `add(slotIndex, id, x, y, sizePx, rank, hash, pinned, smallType)`
 * for each on-screen candidate → `solve(overlap)` → read `keepMask[slotIndex]`
 * (`1` = shown, `0` = thinned).
 */
export function createAircraftOverlapThinner() {
  let cap = 0;
  let count = 0;
  let ids = [];
  let slotIndices = new Int32Array(0);
  let xs = new Float64Array(0);
  let ys = new Float64Array(0);
  let sizes = new Float64Array(0);
  let ranks = new Int32Array(0);
  let hashes = new Uint32Array(0);
  let pinnedFlags = new Uint8Array(0);
  let smallFlags = new Uint8Array(0);
  let keptFlags = new Uint8Array(0);
  let order = new Int32Array(0);
  let nextNode = new Int32Array(0);
  let keepMask = new Uint8Array(0);

  let tableCap = 0;
  let tableMask = 0;
  let cellKeys = new Int32Array(0);
  let cellGen = new Int32Array(0);
  let cellHeads = new Int32Array(0);
  let gen = 0;

  /** Id → the pass that last kept it (shown), for the keep margin. */
  const keptPass = new Map();
  let pass = 0;
  /** Forget an id not kept in the last pass (`Map.forEach` callback). */
  const sweepKept = (at, id) => {
    if (at < pass - 1) keptPass.delete(id);
  };

  function growInt32(src, len, nextCap) {
    const dst = new Int32Array(nextCap);
    if (len > 0) dst.set(src.subarray(0, len));
    return dst;
  }

  function growUint32(src, len, nextCap) {
    const dst = new Uint32Array(nextCap);
    if (len > 0) dst.set(src.subarray(0, len));
    return dst;
  }

  function growUint8(src, len, nextCap) {
    const dst = new Uint8Array(nextCap);
    if (len > 0) dst.set(src.subarray(0, len));
    return dst;
  }

  function growFloat64(src, len, nextCap) {
    const dst = new Float64Array(nextCap);
    if (len > 0) dst.set(src.subarray(0, len));
    return dst;
  }

  function ensureCapacity(needed) {
    if (needed <= cap) return;
    let next = cap > 0 ? cap : 256;
    while (next < needed) next <<= 1;
    const nextIds = new Array(next);
    for (let i = 0; i < count; i += 1) nextIds[i] = ids[i];
    ids = nextIds;
    slotIndices = growInt32(slotIndices, count, next);
    xs = growFloat64(xs, count, next);
    ys = growFloat64(ys, count, next);
    sizes = growFloat64(sizes, count, next);
    ranks = growInt32(ranks, count, next);
    hashes = growUint32(hashes, count, next);
    pinnedFlags = growUint8(pinnedFlags, count, next);
    smallFlags = growUint8(smallFlags, count, next);
    keptFlags = new Uint8Array(next);
    order = new Int32Array(next);
    nextNode = new Int32Array(next);
    cap = next;
  }

  function ensureMaskCapacity(maskLen) {
    if (maskLen <= keepMask.length) return;
    let next = keepMask.length > 0 ? keepMask.length : 256;
    while (next < maskLen) next <<= 1;
    const dst = new Uint8Array(next);
    if (keepMask.length > 0) dst.set(keepMask);
    keepMask = dst;
  }

  function ensureTable(entries) {
    const needed = nextPow2(Math.max(64, entries * 4));
    if (needed <= tableCap) return;
    tableCap = needed;
    tableMask = tableCap - 1;
    cellKeys = new Int32Array(tableCap);
    cellGen = new Int32Array(tableCap);
    cellHeads = new Int32Array(tableCap);
    gen = 0;
  }

  function findSlot(key) {
    // The cell key mixed by integer multiplication, then masked here: the
    // mix is a full 32-bit integer, which a 31-bit Smi V8 (Chrome's) would
    // box as a heap number had a call returned it.
    let mixed = Math.imul(key ^ 0x9e3779b1, 0x85ebca6b);
    mixed ^= mixed >>> 13;
    let slot = mixed & tableMask;
    while (cellGen[slot] === gen && cellKeys[slot] !== key) {
      slot = (slot + 1) & tableMask;
    }
    return slot;
  }

  /**
   * Compare two candidate indices `a` and `b` in `0..count-1`:
   * returns negative if `a` outranks `b` (should appear earlier).
   */
  function compareCandidates(a, b) {
    const dp = pinnedFlags[b] - pinnedFlags[a];
    if (dp !== 0) return dp;
    const dr =
      ranks[b] +
      keptFlags[b] * THIN_KEEP_RANK -
      (ranks[a] + keptFlags[a] * THIN_KEEP_RANK);
    if (dr !== 0) return dr;
    const ha = hashes[a];
    const hb = hashes[b];
    if (ha !== hb) return ha < hb ? -1 : 1;
    const ia = ids[a];
    const ib = ids[b];
    if (ia === ib) return 0;
    return ia < ib ? -1 : 1;
  }

  /**
   * In-place heapsort of `order[0..len-1]` (zero allocations, O(n log n) worst
   * case, immune to adversarial orderings).
   */
  function sortOrder(len) {
    for (let start = (len >> 1) - 1; start >= 0; start -= 1) {
      siftDown(start, len);
    }
    for (let end = len - 1; end > 0; end -= 1) {
      const tmp = order[0];
      order[0] = order[end];
      order[end] = tmp;
      siftDown(0, end);
    }
  }

  function siftDown(root, end) {
    let cur = root;
    while (true) {
      const left = (cur << 1) + 1;
      if (left >= end) break;
      let swap = cur;
      // Max-heap by compareCandidates so the lowest-priority element bubbles
      // to the root and gets placed at `end` first, leaving `order` ascending.
      if (compareCandidates(order[swap], order[left]) < 0) swap = left;
      const right = left + 1;
      if (right < end && compareCandidates(order[swap], order[right]) < 0) {
        swap = right;
      }
      if (swap === cur) break;
      const tmp = order[cur];
      order[cur] = order[swap];
      order[swap] = tmp;
      cur = swap;
    }
  }

  return {
    get keepMask() {
      return keepMask;
    },
    get candidateCount() {
      return count;
    },

    /** Reset for a new thinning pass over `totalSlots` contacts. */
    begin(totalSlots) {
      ensureMaskCapacity(totalSlots);
      count = 0;
    },

    /** Offer one on-screen contact into the current pass. */
    add(slotIndex, id, x, y, sizePx, rank, hash, pinned, smallType) {
      ensureCapacity(count + 1);
      if (slotIndex >= keepMask.length) ensureMaskCapacity(slotIndex + 1);
      const idx = count++;
      slotIndices[idx] = slotIndex;
      ids[idx] = id;
      xs[idx] = x;
      ys[idx] = y;
      sizes[idx] = sizePx;
      ranks[idx] = rank | 0;
      hashes[idx] = hash >>> 0;
      pinnedFlags[idx] = pinned ? 1 : 0;
      smallFlags[idx] = smallType ? 1 : 0;
    },

    /**
     * Solve screen-space overlap rejection with separation factor `overlap`.
     * Writes `keepMask[slotIndex] = 1` for kept contacts and `0` for thinned
     * contacts across all candidates added in this pass.
     *
     * Pass a reusable `out` object (`{ kept: 0, thinned: 0 }`) on hot paths
     * to guarantee zero allocations.
     *
     * @param {number} overlap Minimum centre gap as a share of mean icon size.
     * @param {{kept: number, thinned: number}|null} [out=null]
     * @returns {{kept: number, thinned: number}}
     */
    solve(overlap, out = null) {
      const target = out ?? { kept: 0, thinned: 0 };
      const n = count;
      // Every pass counts, so "kept in the last pass" means the one before.
      const lastPass = pass;
      pass += 1;
      if (pass % KEPT_SWEEP_PASSES === 0) {
        keptPass.forEach(sweepKept);
      }
      if (n === 0) {
        target.kept = 0;
        target.thinned = 0;
        return target;
      }

      const sep = Number.isFinite(overlap) && overlap > 0 ? overlap : 0;
      let activeCount = 0;
      let cellPx = 1;

      for (let i = 0; i < n; i += 1) {
        if (pinnedFlags[i] === 0 && smallFlags[i] !== 0) {
          keepMask[slotIndices[i]] = 0;
          continue;
        }
        const wasKept = keptPass.get(ids[i]) === lastPass;
        keptFlags[i] = wasKept ? 1 : 0;
        order[activeCount++] = i;
        const need = sep * sizes[i];
        if (need > cellPx) cellPx = need;
      }

      if (activeCount === 0) {
        target.kept = 0;
        target.thinned = n;
        return target;
      }

      // When overlap <= 0, no overlap rejection occurs; every eligible contact stays.
      if (sep === 0) {
        for (let k = 0; k < activeCount; k += 1) {
          keepMask[slotIndices[order[k]]] = 1;
          keptPass.set(ids[order[k]], pass);
        }
        target.kept = activeCount;
        target.thinned = n - activeCount;
        return target;
      }

      sortOrder(activeCount);
      ensureTable(activeCount);
      gen += 1;
      if (gen === 0x7fffffff) {
        cellGen.fill(0);
        gen = 1;
      }

      const invCellPx = 1 / cellPx;
      const halfSep = sep * 0.5;
      const keepSep = halfSep * THIN_KEEP_SHARE;
      let kept = 0;

      for (let k = 0; k < activeCount; k += 1) {
        const i = order[k];
        const x = xs[i];
        const y = ys[i];
        const sz = sizes[i];
        const share = keptFlags[i] !== 0 ? keepSep : halfSep;
        const col = Math.floor(x * invCellPx);
        const row = Math.floor(y * invCellPx);
        let crowded = false;

        if (pinnedFlags[i] === 0) {
          for (let dc = -1; dc <= 1 && !crowded; dc += 1) {
            for (let dr = -1; dr <= 1 && !crowded; dr += 1) {
              const key = packCellKey(col + dc, row + dr);
              const slot = findSlot(key);
              if (cellGen[slot] !== gen) continue;
              for (let j = cellHeads[slot]; j !== -1; j = nextNode[j]) {
                const dx = xs[j] - x;
                const dy = ys[j] - y;
                const apart = share * (sizes[j] + sz);
                if (dx * dx + dy * dy < apart * apart) {
                  crowded = true;
                  break;
                }
              }
            }
          }
        }

        if (crowded) {
          keepMask[slotIndices[i]] = 0;
          continue;
        }

        keepMask[slotIndices[i]] = 1;
        keptPass.set(ids[i], pass);
        kept += 1;
        const key = packCellKey(col, row);
        const slot = findSlot(key);
        if (cellGen[slot] !== gen) {
          cellGen[slot] = gen;
          cellKeys[slot] = key;
          cellHeads[slot] = -1;
        }
        nextNode[i] = cellHeads[slot];
        cellHeads[slot] = i;
      }

      target.kept = kept;
      target.thinned = n - kept;
      return target;
    },

    /** Release retained id references on layer clear/dispose. */
    clear() {
      for (let i = 0; i < count; i += 1) ids[i] = undefined;
      count = 0;
      keptPass.clear();
    },
  };
}

/**
 * @typedef {object} ScreenContact
 * @property {string} id
 * @property {number} x CSS px: where its icon is drawn.
 * @property {number} y CSS px.
 * @property {number} sizePx Its icon's drawn size, CSS px.
 * @property {number} [rank] HAL-1237 priority rank (higher wins); falls back to `airborne ? 1 : 0`.
 * @property {boolean} [airborne] Legacy boolean rank fallback when `rank` is omitted.
 * @property {boolean} [pinned] Always shown.
 * @property {boolean} [smallType] Left out unless `pinned`.
 * @property {number} [hash] Optional precomputed `fnv1a(id)`.
 */

/**
 * Pure screen-space overlap thinning helper returning the set of ids to hide.
 *
 * @param {ScreenContact[]} contacts
 * @param {{overlap: number}} options Two shown icons' centres stay at least
 *   this share of their mean size apart.
 * @returns {Set<string>} Ids not to draw.
 */
export function thinAircraft(contacts, { overlap }) {
  const hidden = new Set();
  const n = contacts?.length ?? 0;
  if (n === 0) return hidden;

  const thinner = createAircraftOverlapThinner();
  thinner.begin(n);
  for (let i = 0; i < n; i += 1) {
    const c = contacts[i];
    const rank = Number.isFinite(c.rank) ? c.rank : c.airborne ? 1 : 0;
    const hash = Number.isFinite(c.hash) ? c.hash : fnv1a(c.id);
    thinner.add(
      i,
      c.id,
      c.x,
      c.y,
      c.sizePx,
      rank,
      hash,
      c.pinned === true,
      c.smallType === true,
    );
  }
  thinner.solve(overlap);
  const mask = thinner.keepMask;
  for (let i = 0; i < n; i += 1) {
    if (mask[i] === 0) hidden.add(contacts[i].id);
  }
  return hidden;
}
