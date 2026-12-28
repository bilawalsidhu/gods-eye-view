import {
  ALLOCATION_ELASTIC,
  normalizeAllocationStrategy,
} from './detectionPolicy.js';

const CELL_SIZE_PX = 32;
const EMPTY_CANDIDATES = Object.freeze([]);
const FADE_IN_MS = 150;
const FADE_OUT_MS = 300;
const MIN_LIFETIME_MS = 2500;
const COOLDOWN_MS = 1200;
const CORNER_SLIDE_MS = 180;
const CORNER_DWELL_MS = 1200;
function zeroCount(_value, key, map) {
  map.set(key, 0);
}

function clampInt(value, min, max) {
  return Math.max(min, Math.min(max, Math.floor(Number(value) || 0)));
}

function demandEntries(demandByLayer) {
  const entries =
    demandByLayer instanceof Map
      ? Array.from(demandByLayer.entries())
      : Object.entries(demandByLayer || {});
  return entries
    .map(([layerId, demand]) => [
      String(layerId),
      Math.max(0, Math.floor(Number(demand) || 0)),
    ])
    .filter(([, demand]) => demand > 0)
    .sort(([a], [b]) => a.localeCompare(b));
}

function layerWeightValue(layerWeights, layerId) {
  if (!layerWeights) return 1;
  const raw =
    layerWeights instanceof Map
      ? layerWeights.get(layerId)
      : layerWeights[layerId];
  if (raw === undefined || raw === null) return 1;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(0.05, num) : 1;
}

/**
 * Pooled in-place layer quota allocator used for both box budgets and label
 * budgets. Guarantees a minimum floor per in-regime layer (`w >= 0.5`),
 * splits remainder equally in ELASTIC (lending unused in descending `w` order)
 * or proportionally to `w * log2(1 + demand)` in WEIGHTED.
 */
export function allocateLayerQuotasInto(
  demand,
  capacity,
  strategy,
  layerWeights,
  ids,
  idCount,
  quotas,
  weighted,
  priorityOrder,
  remainders,
) {
  quotas.forEach((_value, layerId) => {
    if (!demand.has(layerId)) quotas.delete(layerId);
  });
  for (let i = 0; i < idCount; i++) quotas.set(ids[i], 0);
  if (capacity === 0 || idCount === 0) return quotas;

  for (let i = 0; i < idCount; i++) {
    const layerId = ids[i];
    const count = demand.get(layerId) || 0;
    const semanticWeight = layerWeightValue(layerWeights, layerId);
    const entry = weighted[i] || (weighted[i] = {});
    entry.layerId = layerId;
    entry.count = count;
    entry.semanticWeight = semanticWeight;
    entry.weight = semanticWeight * Math.log2(1 + count);
    entry.fraction = 0;
    priorityOrder[i] = entry;
    remainders[i] = entry;
  }
  weighted.length = idCount;
  priorityOrder.length = idCount;
  remainders.length = idCount;

  // Descending semantic weight (ties by layerId) governs floor overflow and
  // Elastic tie-breaking / unused-share lending.
  priorityOrder.sort(
    (a, b) =>
      b.semanticWeight - a.semanticWeight || a.layerId.localeCompare(b.layerId),
  );

  // Floor: ELASTIC gives every active layer an equal share floor regardless of
  // altitude weight (unused slots still lend in descending weight order);
  // WEIGHTED ramps smoothly across w in [0.25, 0.75] (eliminating the abrupt
  // multi-slot jump at w = 0.5 during zoom).
  const inRegimeFloor = Math.max(1, Math.round((0.5 * capacity) / idCount));
  let floorSum = 0;
  for (let i = 0; i < idCount; i++) {
    const entry = priorityOrder[i];
    let want;
    if (strategy === ALLOCATION_ELASTIC) {
      want = Math.min(entry.count, inRegimeFloor);
    } else if (entry.semanticWeight >= 0.75) {
      want = Math.min(entry.count, inRegimeFloor);
    } else if (entry.semanticWeight <= 0.25) {
      want = Math.min(entry.count, 1);
    } else {
      const t = (entry.semanticWeight - 0.25) / 0.5;
      const smoothFloor = Math.max(1, Math.round(1 + (inRegimeFloor - 1) * t));
      want = Math.min(entry.count, smoothFloor);
    }
    entry.floor = want;
    floorSum += want;
  }

  let remaining = capacity;
  if (floorSum <= capacity) {
    for (let i = 0; i < idCount; i++) {
      const entry = priorityOrder[i];
      quotas.set(entry.layerId, entry.floor);
    }
    remaining -= floorSum;
  } else if (capacity <= idCount) {
    for (let i = 0; i < idCount && remaining > 0; i++) {
      const entry = priorityOrder[i];
      if (entry.count <= 0) continue;
      quotas.set(entry.layerId, 1);
      remaining--;
    }
  } else {
    for (let i = 0; i < idCount; i++) {
      const entry = priorityOrder[i];
      if (entry.count <= 0) continue;
      quotas.set(entry.layerId, 1);
      remaining--;
    }
    for (let i = 0; i < idCount && remaining > 0; i++) {
      const entry = priorityOrder[i];
      const extra = Math.min(remaining, Math.max(0, entry.floor - 1));
      if (extra <= 0) continue;
      quotas.set(entry.layerId, (quotas.get(entry.layerId) || 0) + extra);
      remaining -= extra;
    }
  }

  if (remaining <= 0) return quotas;

  if (strategy === ALLOCATION_ELASTIC) {
    while (remaining > 0) {
      let eligible = 0;
      for (let i = 0; i < idCount; i++) {
        const entry = priorityOrder[i];
        if ((quotas.get(entry.layerId) || 0) < entry.count) eligible++;
      }
      if (eligible === 0) break;
      const step = Math.floor(remaining / eligible);
      let changed = false;
      if (step > 0) {
        for (let i = 0; i < idCount && remaining > 0; i++) {
          const entry = priorityOrder[i];
          const current = quotas.get(entry.layerId) || 0;
          const room = entry.count - current;
          if (room <= 0) continue;
          const give = Math.min(room, step, remaining);
          quotas.set(entry.layerId, current + give);
          remaining -= give;
          changed = true;
        }
      } else {
        for (let i = 0; i < idCount && remaining > 0; i++) {
          const entry = priorityOrder[i];
          const current = quotas.get(entry.layerId) || 0;
          if (current >= entry.count) continue;
          quotas.set(entry.layerId, current + 1);
          remaining--;
          changed = true;
        }
      }
      if (!changed) break;
    }
    return quotas;
  }

  // WEIGHTED: apportion remainder in proportion to w * log2(1 + demand).
  let totalWeight = 0;
  for (let i = 0; i < idCount; i++) {
    const entry = weighted[i];
    const room = entry.count - (quotas.get(entry.layerId) || 0);
    if (room > 0) totalWeight += entry.weight;
  }
  if (totalWeight > 0) {
    let apportioned = 0;
    for (let i = 0; i < idCount; i++) {
      const entry = weighted[i];
      const current = quotas.get(entry.layerId) || 0;
      const room = entry.count - current;
      if (room <= 0) {
        entry.fraction = -1;
        continue;
      }
      const exact = (remaining * entry.weight) / totalWeight;
      const whole = Math.min(room, Math.floor(exact));
      quotas.set(entry.layerId, current + whole);
      apportioned += whole;
      entry.fraction = whole < room ? exact - Math.floor(exact) : -1;
    }
    remaining -= apportioned;
    remainders.sort(
      (a, b) =>
        b.fraction - a.fraction ||
        b.weight - a.weight ||
        b.semanticWeight - a.semanticWeight ||
        a.layerId.localeCompare(b.layerId),
    );
    for (let i = 0; i < idCount && remaining > 0; i++) {
      const entry = remainders[i];
      const current = quotas.get(entry.layerId) || 0;
      if (current >= entry.count) continue;
      quotas.set(entry.layerId, current + 1);
      remaining--;
    }
  }

  if (remaining > 0) {
    priorityOrder.sort(
      (a, b) =>
        b.weight - a.weight ||
        b.semanticWeight - a.semanticWeight ||
        a.layerId.localeCompare(b.layerId),
    );
    while (remaining > 0) {
      let changed = false;
      for (let i = 0; i < idCount && remaining > 0; i++) {
        const entry = priorityOrder[i];
        const current = quotas.get(entry.layerId) || 0;
        if (current >= entry.count) continue;
        quotas.set(entry.layerId, current + 1);
        remaining--;
        changed = true;
      }
      if (!changed) break;
    }
  }
  return quotas;
}

/**
 * Allocate a collective capacity across non-empty layers. Both strategies are
 * work-conserving and deterministic; unused entitlement is always borrowed.
 */
export function allocateLayerQuotas(
  demandByLayer,
  capacity,
  strategy = ALLOCATION_ELASTIC,
  layerWeights = {},
) {
  const entries = demandEntries(demandByLayer);
  const demand = new Map(entries);
  const ids = entries.map(([layerId]) => layerId);
  const totalDemand = entries.reduce((sum, [, count]) => sum + count, 0);
  return allocateLayerQuotasInto(
    demand,
    clampInt(capacity, 0, totalDemand),
    normalizeAllocationStrategy(strategy),
    layerWeights,
    ids,
    ids.length,
    new Map(),
    [],
    [],
    [],
  );
}

function rectIsFinite(rect) {
  return (
    rect &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h) &&
    rect.w > 0 &&
    rect.h > 0
  );
}

function overlaps(a, b, padding = 4) {
  return (
    a.x < b.x + b.w + padding &&
    a.x + a.w + padding > b.x &&
    a.y < b.y + b.h + padding &&
    a.y + a.h + padding > b.y
  );
}

const CELL_ORIGIN = 8192;

/**
 * Reusable uniform grid over placement rectangles. Buckets and their numeric
 * cell keys survive across solves; the previous contents are invalidated by a
 * generation stamp instead of rebuilding a Map of string-keyed arrays. The
 * duplicate-visit set the original kept is unnecessary — `overlaps` is pure, so
 * re-testing the same rectangle in a second cell returns the same answer.
 */
/** `neighborVectorExcludingOwner`'s point, for its array form. */
const _neighborAt = new Float64Array(2);
/** `neighborVectorExcludingOwnerAt`'s running sums of x and y. */
const _neighborSum = new Float64Array(2);

export class SpatialHash {
  constructor(cellSize = CELL_SIZE_PX) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.generation = 0;
  }

  reset() {
    this.generation++;
  }

  clear() {
    this.cells.clear();
    this.generation = 0;
  }

  /**
   * Pack a cell coordinate pair into one Smi. Coordinates are clamped to
   * +/-8192 cells (+/-262,144 px at the 32 px cell size) so the key stays a
   * Smi; anything beyond that folds into the edge cells. The clamp is
   * conservative, never lossy: two overlapping rectangles always share at
   * least one unclamped cell, which maps to the same clamped key, so folding
   * can only add candidate comparisons — `overlaps` still decides — and can
   * never hide a real collision.
   */
  _cellKey(x, y) {
    const cx =
      (x < -CELL_ORIGIN
        ? -CELL_ORIGIN
        : x > CELL_ORIGIN - 1
          ? CELL_ORIGIN - 1
          : x) + CELL_ORIGIN;
    const cy =
      (y < -CELL_ORIGIN
        ? -CELL_ORIGIN
        : y > CELL_ORIGIN - 1
          ? CELL_ORIGIN - 1
          : y) + CELL_ORIGIN;
    // Both coordinates occupy 14 bits. Bit-packing forces the lookup key to a
    // Smi; arithmetic multiplication materializes a boxed double at each
    // spatial-hash get/add on this hot solve path.
    return (cx << 14) | cy;
  }

  collides(rect, padding = 4) {
    const size = this.cellSize;
    const pad = padding > 0 ? padding : 0;
    const x0 = Math.floor((rect.x - pad) / size);
    const y0 = Math.floor((rect.y - pad) / size);
    const x1 = Math.floor((rect.x + rect.w + pad) / size);
    const y1 = Math.floor((rect.y + rect.h + pad) / size);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        for (let i = 0; i < bucket.count; i++) {
          if (overlaps(rect, bucket.rects[i], padding)) return true;
        }
      }
    }
    return false;
  }

  add(rect) {
    const size = this.cellSize;
    const x1 = Math.floor((rect.x + rect.w) / size);
    const y1 = Math.floor((rect.y + rect.h) / size);
    for (let y = Math.floor(rect.y / size); y <= y1; y++) {
      for (let x = Math.floor(rect.x / size); x <= x1; x++) {
        const key = this._cellKey(x, y);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = { generation: this.generation, count: 0, rects: [] };
          this.cells.set(key, bucket);
        } else if (bucket.generation !== this.generation) {
          bucket.generation = this.generation;
          bucket.count = 0;
        }
        bucket.rects[bucket.count++] = rect;
      }
    }
  }

  /** Add a rectangle carrying two optional identity/group tags (pooled). */
  addTagged(rect, tagA, tagB = null) {
    const size = this.cellSize;
    const x1 = Math.floor((rect.x + rect.w) / size);
    const y1 = Math.floor((rect.y + rect.h) / size);
    for (let y = Math.floor(rect.y / size); y <= y1; y++) {
      for (let x = Math.floor(rect.x / size); x <= x1; x++) {
        const key = this._cellKey(x, y);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = {
            generation: this.generation,
            count: 0,
            rects: [],
            tagsA: [],
            tagsB: [],
          };
          this.cells.set(key, bucket);
        } else {
          if (bucket.generation !== this.generation) {
            bucket.generation = this.generation;
            bucket.count = 0;
          }
          if (!bucket.tagsA) {
            bucket.tagsA = [];
            bucket.tagsB = [];
          }
        }
        const idx = bucket.count++;
        bucket.rects[idx] = rect;
        bucket.tagsA[idx] = tagA;
        bucket.tagsB[idx] = tagB;
      }
    }
  }

  /** Test collision against entries whose first tag matches `tag1` or `tag2`. */
  collidesTag(rect, tag1, tag2, padding = 0) {
    const size = this.cellSize;
    const x0 = Math.floor((rect.x - padding) / size);
    const y0 = Math.floor((rect.y - padding) / size);
    const x1 = Math.floor((rect.x + rect.w + padding) / size);
    const y1 = Math.floor((rect.y + rect.h + padding) / size);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation || !bucket.tagsA)
          continue;
        for (let i = 0; i < bucket.count; i++) {
          const tag = bucket.tagsA[i];
          if (
            (tag === tag1 || tag === tag2) &&
            overlaps(rect, bucket.rects[i], padding)
          )
            return true;
        }
      }
    }
    return false;
  }

  /** Test collision against all entries except the one matching `(excludeA, excludeB)`. */
  collidesExcludingOwner(rect, excludeA, excludeB, padding = 0) {
    const size = this.cellSize;
    const rx = rect.x;
    const ry = rect.y;
    const rw = rect.w;
    const rh = rect.h;
    const x0 = Math.floor((rx - padding) / size);
    const y0 = Math.floor((ry - padding) / size);
    const x1 = Math.floor((rx + rw + padding) / size);
    const y1 = Math.floor((ry + rh + padding) / size);
    const hasExclude = excludeA !== '' && excludeA != null;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        const tagsA = bucket.tagsA;
        const tagsB = bucket.tagsB;
        const rects = bucket.rects;
        for (let i = 0; i < bucket.count; i++) {
          if (
            hasExclude &&
            tagsA &&
            tagsA[i] === excludeA &&
            tagsB[i] === excludeB
          )
            continue;
          const b = rects[i];
          if (
            rx < b.x + b.w + padding &&
            rx + rw + padding > b.x &&
            ry < b.y + b.h + padding &&
            ry + rh + padding > b.y
          )
            return true;
        }
      }
    }
    return false;
  }

  /** Test collision against entries whose numeric lane tag (`tagsA`) is strictly greater than `minLane`. */
  collidesAboveLane(rect, minLane, padding = 0) {
    const size = this.cellSize;
    const x0 = Math.floor((rect.x - padding) / size);
    const y0 = Math.floor((rect.y - padding) / size);
    const x1 = Math.floor((rect.x + rect.w + padding) / size);
    const y1 = Math.floor((rect.y + rect.h + padding) / size);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        const tagsA = bucket.tagsA;
        for (let i = 0; i < bucket.count; i++) {
          if (tagsA && tagsA[i] <= minLane) continue;
          if (overlaps(rect, bucket.rects[i], padding)) return true;
        }
      }
    }
    return false;
  }

  /** Test whether a screen-space segment intersects any stored rectangle. */
  collidesSegment(x1, y1, x2, y2, padding = 0) {
    const size = this.cellSize;
    const minX = (x1 < x2 ? x1 : x2) - padding;
    const maxX = (x1 > x2 ? x1 : x2) + padding;
    const minY = (y1 < y2 ? y1 : y2) - padding;
    const maxY = (y1 > y2 ? y1 : y2) + padding;
    const cx0 = Math.floor(minX / size);
    const cy0 = Math.floor(minY / size);
    const cx1 = Math.floor(maxX / size);
    const cy1 = Math.floor(maxY / size);
    for (let y = cy0; y <= cy1; y++) {
      for (let x = cx0; x <= cx1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        for (let i = 0; i < bucket.count; i++) {
          if (segmentIntersectsRect(x1, y1, x2, y2, bucket.rects[i], padding)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Accumulate the inverse-distance-weighted unit direction toward nearby
   * entries within `radiusPx` of `(cx, cy)`, excluding `(excludeA, excludeB)`.
   * Deduplicates multi-cell entries via center-cell ownership (zero allocations).
   */
  neighborVectorExcludingOwner(cx, cy, radiusPx, excludeA, excludeB, out) {
    _neighborAt[0] = cx;
    _neighborAt[1] = cy;
    return this.neighborVectorExcludingOwnerAt(
      _neighborAt,
      radiusPx,
      excludeA,
      excludeB,
      out,
    );
  }

  /**
   * `neighborVectorExcludingOwner` about (`at[0]`, `at[1]`): a per-contact
   * caller hands its point over this way, as numbers passed are boxed.
   * @param {Float64Array} at
   */
  neighborVectorExcludingOwnerAt(at, radiusPx, excludeA, excludeB, out) {
    const cx = at[0];
    const cy = at[1];
    out.dx = 0;
    out.dy = 0;
    out.magnitude = 0;
    out.count = 0;
    const invSize = 1 / this.cellSize;
    const invRadius = 1 / radiusPx;
    const r2 = radiusPx * radiusPx;
    const x0 = Math.floor((cx - radiusPx) * invSize);
    const y0 = Math.floor((cy - radiusPx) * invSize);
    const x1 = Math.floor((cx + radiusPx) * invSize);
    const y1 = Math.floor((cy + radiusPx) * invSize);
    const hasExclude = excludeA !== '' && excludeA != null;
    // The sums are kept in `_neighborSum`: in Maglev a number carried round
    // these nested loops is boxed again at each neighbour added.
    const sum = _neighborSum;
    sum[0] = 0;
    sum[1] = 0;
    let count = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        const tagsA = bucket.tagsA;
        const tagsB = bucket.tagsB;
        const rects = bucket.rects;
        for (let i = 0; i < bucket.count; i++) {
          if (
            hasExclude &&
            tagsA &&
            tagsA[i] === excludeA &&
            tagsB[i] === excludeB
          ) {
            continue;
          }
          const r = rects[i];
          const rcx = r.x + r.w * 0.5;
          const rcy = r.y + r.h * 0.5;
          if (
            Math.floor(rcx * invSize) !== x ||
            Math.floor(rcy * invSize) !== y
          ) {
            continue;
          }
          const dx = rcx - cx;
          const dy = rcy - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 <= 1 || d2 > r2) continue;
          const d = Math.sqrt(d2);
          // Smooth quadratic falloff `(1 - d/R)^2` avoids cliff jumps at the
          // outer radius and preserves true magnitude so cancelling neighbors
          // never normalize a 1 px residual into a full-strength 180° flip.
          const falloff = 1 - d * invRadius;
          const weight = (falloff * falloff) / d;
          sum[0] += dx * weight;
          sum[1] += dy * weight;
          count++;
        }
      }
    }
    if (count > 0) {
      const sumX = sum[0];
      const sumY = sum[1];
      const len = Math.sqrt(sumX * sumX + sumY * sumY);
      if (len > 0.04) {
        out.dx = sumX / len;
        out.dy = sumY / len;
        out.magnitude = len < 1 ? len : 1;
        out.count = count;
      }
    }
    return out;
  }
}

/** Zero-allocation Liang-Barsky segment vs. padded AABB intersection test. */
function segmentIntersectsRect(x1, y1, x2, y2, rect, pad = 0) {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.w + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.h + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  if (Math.abs(dx) < 1e-9) {
    if (x1 < minX || x1 > maxX) return false;
  } else {
    let tx0 = (minX - x1) / dx;
    let tx1 = (maxX - x1) / dx;
    if (tx0 > tx1) {
      const tmp = tx0;
      tx0 = tx1;
      tx1 = tmp;
    }
    if (tx0 > t0) t0 = tx0;
    if (tx1 < t1) t1 = tx1;
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (y1 < minY || y1 > maxY) return false;
  } else {
    let ty0 = (minY - y1) / dy;
    let ty1 = (maxY - y1) / dy;
    if (ty0 > ty1) {
      const tmp = ty0;
      ty0 = ty1;
      ty1 = tmp;
    }
    if (ty0 > t0) t0 = ty0;
    if (ty1 < t1) t1 = ty1;
    if (t0 > t1) return false;
  }
  return true;
}

/** Test whether `rect` intersects any already-placed leader segment in a flat pool. */
function leaderListCollidesRect(leaders, count, rect, pad = 1) {
  if (count <= 0) return false;
  const minX = rect.x - pad;
  const maxX = rect.x + rect.w + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.h + pad;
  for (let i = 0; i < count; i++) {
    const base = i * 4;
    const x1 = leaders[base];
    const y1 = leaders[base + 1];
    const x2 = leaders[base + 2];
    const y2 = leaders[base + 3];
    if (
      (x1 < minX && x2 < minX) ||
      (x1 > maxX && x2 > maxX) ||
      (y1 < minY && y2 < minY) ||
      (y1 > maxY && y2 > maxY)
    ) {
      continue;
    }
    if (segmentIntersectsRect(x1, y1, x2, y2, rect, pad)) return true;
  }
  return false;
}

// Only the sign of a sort comparator is observed, so every branch returns a
// small integer. A fractional (double) result would be boxed on the way out of
// the comparator on every comparison of every solve.
function candidateCompare(a, b, states, now) {
  const aState = states.get(a.key);
  const bState = states.get(b.key);
  // A stateless candidate is never lifetime-pinned: its source shipped as a
  // per-frame rebuild, so it must be free to lose its slot the moment something
  // better wants it. Plain incumbency ordering below still applies.
  const aPinned =
    !!aState?.selected &&
    a.stateless !== true &&
    now - aState.selectedAt < MIN_LIFETIME_MS;
  const bPinned =
    !!bState?.selected &&
    b.stateless !== true &&
    now - bState.selectedAt < MIN_LIFETIME_MS;
  if (aPinned !== bPinned) return aPinned ? -1 : 1;
  const aIncumbent = !!aState?.selected;
  const bIncumbent = !!bState?.selected;
  if (aIncumbent !== bIncumbent) return aIncumbent ? -1 : 1;
  const aPriority = Number(a.priority) || 0;
  const bPriority = Number(b.priority) || 0;
  if (aPriority !== bPriority) return bPriority > aPriority ? 1 : -1;
  const aAlpha = Number(a.keyholeAlpha) || 0;
  const bAlpha = Number(b.keyholeAlpha) || 0;
  if (aAlpha !== bAlpha) return bAlpha > aAlpha ? 1 : -1;
  const aDistance = Number(a.centerDistance) || 0;
  const bDistance = Number(b.centerDistance) || 0;
  if (aDistance !== bDistance) return aDistance > bDistance ? 1 : -1;
  return String(a.key).localeCompare(String(b.key));
}

function cacheCandidateAnchorScalars(candidate) {
  let anchorX = Number.NaN;
  let anchorY = Number.NaN;
  if (
    Number.isFinite(candidate?.screenX) &&
    Number.isFinite(candidate?.screenY)
  ) {
    anchorX = candidate.screenX;
    anchorY = candidate.screenY;
  } else {
    const placement = Array.isArray(candidate?.placements)
      ? candidate.placements[0]
      : null;
    if (
      Number.isFinite(placement?.leadFromX) &&
      Number.isFinite(placement?.leadFromY)
    ) {
      anchorX = placement.leadFromX;
      anchorY = placement.leadFromY;
    } else if (rectIsFinite(placement?.rect)) {
      anchorX = placement.rect.x + placement.rect.w * 0.5;
      anchorY = placement.rect.y + placement.rect.h * 0.5;
    }
  }
  candidate._anchorX = anchorX;
  candidate._anchorY = anchorY;
}

function visibilityBand(candidate) {
  const alpha = Math.max(0, Math.min(1, Number(candidate?.keyholeAlpha) || 0));
  return alpha >= 0.999 ? 8 : Math.floor(alpha * 8);
}

/**
 * Incremental farthest-point selector for new labels. Semantic priority and
 * keyhole visibility remain primary; spatial separation only breaks ties.
 * This prevents the first solve from walking inward-to-outward by
 * centerDistance and packing an equal-priority satellite cohort around Earth.
 */
class SpatialCandidateQueue {
  constructor() {
    this.candidates = null;
    this.count = 0;
    this.anchorCount = 0;
    this.distances = new Float64Array(0);
    this.anchorXs = new Float64Array(0);
    this.anchorYs = new Float64Array(0);
    this.placementMasks = new Uint8Array(0);
    this.placementXs = new Float64Array(0);
    this.placementYs = new Float64Array(0);
    this.placementWs = new Float64Array(0);
    this.placementHs = new Float64Array(0);
    this.seedAnchorXs = new Float64Array(0);
    this.seedAnchorYs = new Float64Array(0);
    this.attemptStamps = null;
    this.stamp = 0;
    this.spatial = null;
    this.obstacleSpatial = null;
    this.states = null;
  }

  /**
   * Re-target the queue at a caller-owned candidate slice. Per-candidate
   * spread state lives in a pooled numeric buffer, so computed squared doubles
   * stay unboxed. Few-placement candidates already blocked by the
   * monotonically growing collision field are dismissed before anchor scans.
   */
  reset(
    candidates,
    count,
    anchors,
    anchorCount,
    attemptStamps,
    stamp,
    spatial,
    states,
    obstacleSpatial = null,
  ) {
    this.candidates = candidates;
    this.count = count;
    this.anchorCount = anchorCount;
    this.attemptStamps = attemptStamps;
    this.stamp = stamp;
    this.spatial = spatial;
    this.obstacleSpatial = obstacleSpatial;
    this.states = states;
    if (this.distances.length < count) {
      let capacity = Math.max(16, this.distances.length);
      while (capacity < count) capacity *= 2;
      this.distances = new Float64Array(capacity);
      this.anchorXs = new Float64Array(capacity);
      this.anchorYs = new Float64Array(capacity);
      this.placementMasks = new Uint8Array(capacity);
      this.placementXs = new Float64Array(capacity * 4);
      this.placementYs = new Float64Array(capacity * 4);
      this.placementWs = new Float64Array(capacity * 4);
      this.placementHs = new Float64Array(capacity * 4);
    }
    if (this.seedAnchorXs.length < anchorCount) {
      let anchorCapacity = Math.max(16, this.seedAnchorXs.length);
      while (anchorCapacity < anchorCount) anchorCapacity *= 2;
      this.seedAnchorXs = new Float64Array(anchorCapacity);
      this.seedAnchorYs = new Float64Array(anchorCapacity);
    }
    for (let i = 0; i < anchorCount; i++) {
      this.seedAnchorXs[i] = anchors[i]._anchorX;
      this.seedAnchorYs[i] = anchors[i]._anchorY;
    }
    for (let i = 0; i < count; i++) {
      const candidate = candidates[i];
      this.distances[i] = Number.POSITIVE_INFINITY;
      this.anchorXs[i] = candidate._anchorX;
      this.anchorYs[i] = candidate._anchorY;
      this.placementMasks[i] = 255;
      if (attemptStamps.get(candidate.key) === stamp) continue;
      const placements = candidate.placements;
      if (!Array.isArray(placements) || placements.length > 4) continue;
      const obsHash =
        obstacleSpatial && candidate.ignoreObstacles !== true
          ? obstacleSpatial
          : null;
      const candidateLane = Number.isFinite(candidate.paintLane)
        ? candidate.paintLane
        : -1;
      let freeMask = 0;
      for (let p = 0; p < placements.length; p++) {
        const rect = placements[p]?.rect;
        if (!rectIsFinite(rect)) continue;
        const rectIndex = i * 4 + p;
        this.placementXs[rectIndex] = rect.x;
        this.placementYs[rectIndex] = rect.y;
        this.placementWs[rectIndex] = rect.w;
        this.placementHs[rectIndex] = rect.h;
        if (
          !spatial.collides(rect) &&
          (!obsHash || !obsHash.collidesAboveLane(rect, candidateLane, 0))
        )
          freeMask |= 1 << p;
      }
      this.placementMasks[i] = freeMask;
      if (freeMask === 0) this._dismissBlockedKey(i);
    }
    for (let i = 0; i < count; i++) {
      const candidate = candidates[i];
      if (attemptStamps.get(candidate.key) === stamp) continue;
      const pointX = this.anchorXs[i];
      const pointY = this.anchorYs[i];
      if (!Number.isFinite(pointX) || !Number.isFinite(pointY)) continue;
      let minimumDistanceSq = Number.POSITIVE_INFINITY;
      for (let a = 0; a < anchorCount; a++) {
        const dx = pointX - this.seedAnchorXs[a];
        const dy = pointY - this.seedAnchorYs[a];
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq < minimumDistanceSq) minimumDistanceSq = distanceSq;
      }
      this.distances[i] = minimumDistanceSq;
    }
  }

  /**
   * Dismiss a blocked few-placement identity once. Collision occupancy only
   * grows during a solve, so it can never become placeable later. Duplicate
   * keys retain their historical single-attempt semantics: a free duplicate
   * prevents the shared key from being dismissed.
   */
  _dismissBlockedKey(index) {
    const candidate = this.candidates[index];
    const sticky = this.states.get(candidate.key)?.corner;
    const obsHash =
      this.obstacleSpatial && candidate.ignoreObstacles !== true
        ? this.obstacleSpatial
        : null;
    const candidateLane = Number.isFinite(candidate.paintLane)
      ? candidate.paintLane
      : -1;
    if (
      firstFreePlacement(
        candidate,
        sticky,
        this.spatial,
        4,
        false,
        obsHash,
        candidateLane,
      )
    ) {
      this.placementMasks[index] = 255;
      return false;
    }
    for (let i = 0; i < this.count; i++) {
      if (i === index) continue;
      const duplicate = this.candidates[i];
      if (duplicate.key !== candidate.key) continue;
      const duplicateSticky = this.states.get(duplicate.key)?.corner;
      if (firstFreePlacement(duplicate, duplicateSticky, this.spatial)) {
        this.placementMasks[i] = 255;
        return false;
      }
    }
    this.attemptStamps.set(candidate.key, this.stamp);
    return true;
  }

  addAnchor(candidate, placement) {
    const anchorX = candidate?._anchorX;
    const anchorY = candidate?._anchorY;
    if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) return;
    this.anchorCount++;
    const distances = this.distances;
    const anchorXs = this.anchorXs;
    const anchorYs = this.anchorYs;
    const placementMasks = this.placementMasks;
    const placementXs = this.placementXs;
    const placementYs = this.placementYs;
    const placementWs = this.placementWs;
    const placementHs = this.placementHs;
    const anchorRect = placement?.rect;
    const anchorRectX = anchorRect?.x;
    const anchorRectY = anchorRect?.y;
    const anchorRectW = anchorRect?.w;
    const anchorRectH = anchorRect?.h;
    for (let i = 0; i < this.count; i++) {
      const other = this.candidates[i];
      if (this.attemptStamps.get(other.key) === this.stamp) continue;
      if (placementMasks[i] !== 255) {
        let freeMask = placementMasks[i];
        for (let p = 0; freeMask !== 0 && p < other.placements.length; p++) {
          const bit = 1 << p;
          if ((freeMask & bit) === 0) continue;
          const rectIndex = i * 4 + p;
          const rectX = placementXs[rectIndex];
          const rectY = placementYs[rectIndex];
          const rectW = placementWs[rectIndex];
          const rectH = placementHs[rectIndex];
          if (
            rectX < anchorRectX + anchorRectW + 4 &&
            rectX + rectW + 4 > anchorRectX &&
            rectY < anchorRectY + anchorRectH + 4 &&
            rectY + rectH + 4 > anchorRectY
          )
            freeMask &= ~bit;
        }
        placementMasks[i] = freeMask;
        if (freeMask === 0 && this._dismissBlockedKey(i)) continue;
      }
      const pointX = anchorXs[i];
      const pointY = anchorYs[i];
      if (!Number.isFinite(pointX) || !Number.isFinite(pointY)) continue;
      const dx = pointX - anchorX;
      const dy = pointY - anchorY;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq < distances[i]) distances[i] = distanceSq;
    }
  }

  next(attemptStamps, stamp) {
    let best = null;
    let bestIndex = -1;
    for (let i = 0; i < this.count; i++) {
      const candidate = this.candidates[i];
      if (attemptStamps.get(candidate.key) === stamp) continue;
      if (!best) {
        best = candidate;
        bestIndex = i;
        continue;
      }
      const priorityDelta =
        (Number(candidate.priority) || 0) - (Number(best.priority) || 0);
      if (priorityDelta !== 0) {
        if (priorityDelta > 0) {
          best = candidate;
          bestIndex = i;
        }
        continue;
      }
      const visibilityDelta = visibilityBand(candidate) - visibilityBand(best);
      if (visibilityDelta !== 0) {
        if (visibilityDelta > 0) {
          best = candidate;
          bestIndex = i;
        }
        continue;
      }
      if (this.anchorCount > 0) {
        const spreadDelta = this.distances[i] - this.distances[bestIndex];
        if (spreadDelta !== 0) {
          if (spreadDelta > 0) {
            best = candidate;
            bestIndex = i;
          }
          continue;
        }
      }
      if (String(candidate.key).localeCompare(String(best.key)) < 0) {
        best = candidate;
        bestIndex = i;
      }
    }
    return best;
  }
}

/**
 * First placement in the canonical attempt order — finite rectangles only,
 * sticky corner first. When `obstacleSpatial` is given, strictly higher-tier
 * obstacles are never overlapped even during peer-overlap fallback.
 */
function firstOrderedPlacement(
  candidate,
  stickyCorner,
  obstacleSpatial = null,
  candidateLane = -1,
) {
  const placements = candidate?.placements;
  if (!Array.isArray(placements)) return null;
  let first = null;
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    if (!rectIsFinite(placement?.rect)) continue;
    if (
      obstacleSpatial &&
      obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0)
    )
      continue;
    if (stickyCorner && placement.corner === stickyCorner) return placement;
    first ||= placement;
  }
  return first;
}

/**
 * Walk the canonical attempt order and return the first placement the spatial
 * hash (and optional higher-tier obstacle hash) accepts.
 */
/** Zero-allocation 2D segment-vs-segment intersection test (inclusive of touching). */
function segmentsIntersect(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  if (
    Math.max(ax1, ax2) < Math.min(bx1, bx2) - 1 ||
    Math.max(bx1, bx2) < Math.min(ax1, ax2) - 1 ||
    Math.max(ay1, ay2) < Math.min(by1, by2) - 1 ||
    Math.max(by1, by2) < Math.min(ay1, ay2) - 1
  ) {
    return false;
  }
  const abx = ax2 - ax1;
  const aby = ay2 - ay1;
  const cdx = bx2 - bx1;
  const cdy = by2 - by1;
  const d1 = abx * (by1 - ay1) - aby * (bx1 - ax1);
  const d2 = abx * (by2 - ay1) - aby * (bx2 - ax1);
  if ((d1 > 0 && d2 > 0) || (d1 < 0 && d2 < 0)) return false;
  const d3 = cdx * (ay1 - by1) - cdy * (ax1 - bx1);
  const d4 = cdx * (ay2 - by1) - cdy * (ax2 - bx1);
  if ((d3 > 0 && d4 > 0) || (d3 < 0 && d4 < 0)) return false;
  return true;
}

function leaderPlacementClear(
  placement,
  spatial,
  placedLeaders,
  placedLeaderCount,
) {
  const hasLeader =
    Number.isFinite(placement.leadFromX) &&
    Number.isFinite(placement.leadFromY) &&
    Number.isFinite(placement.leadToX) &&
    Number.isFinite(placement.leadToY);
  if (
    hasLeader &&
    spatial.collidesSegment(
      placement.leadFromX,
      placement.leadFromY,
      placement.leadToX,
      placement.leadToY,
      1,
    )
  ) {
    return false;
  }
  if (placedLeaders && placedLeaderCount > 0) {
    if (
      leaderListCollidesRect(
        placedLeaders,
        placedLeaderCount,
        placement.rect,
        1,
      )
    ) {
      return false;
    }
    if (hasLeader) {
      const ax1 = placement.leadFromX;
      const ay1 = placement.leadFromY;
      const ax2 = placement.leadToX;
      const ay2 = placement.leadToY;
      for (let i = 0; i < placedLeaderCount; i++) {
        const base = i * 4;
        if (
          segmentsIntersect(
            ax1,
            ay1,
            ax2,
            ay2,
            placedLeaders[base],
            placedLeaders[base + 1],
            placedLeaders[base + 2],
            placedLeaders[base + 3],
          )
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function firstFreePlacement(
  candidate,
  stickyCorner,
  spatial,
  stickyPadding = 4,
  cornerLocked = false,
  obstacleSpatial = null,
  candidateLane = -1,
) {
  const placements = candidate?.placements;
  if (!Array.isArray(placements)) return null;
  if (stickyCorner) {
    for (let i = 0; i < placements.length; i++) {
      const placement = placements[i];
      if (placement?.corner !== stickyCorner || !rectIsFinite(placement.rect))
        continue;
      if (
        !spatial.collides(placement.rect, stickyPadding) &&
        (!obstacleSpatial ||
          !obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0))
      )
        return placement;
    }
    if (cornerLocked) return null;
  }
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    if (!rectIsFinite(placement?.rect)) continue;
    if (stickyCorner && placement.corner === stickyCorner) continue;
    if (
      !spatial.collides(placement.rect) &&
      (!obstacleSpatial ||
        !obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0))
    )
      return placement;
  }
  return null;
}

function firstFreePlacementWithLeaders(
  candidate,
  stickyCorner,
  spatial,
  stickyPadding,
  cornerLocked,
  softLocked,
  obstacleSpatial,
  candidateLane,
  placedLeaders,
  placedLeaderCount,
) {
  const placements = candidate?.placements;
  if (!Array.isArray(placements)) return null;
  let obstructedSticky = null;
  if (stickyCorner) {
    let hasSticky = false;
    for (let i = 0; i < placements.length; i++) {
      const placement = placements[i];
      if (placement?.corner !== stickyCorner || !rectIsFinite(placement.rect))
        continue;
      hasSticky = true;
      const stickyHardClear =
        !spatial.collides(placement.rect, stickyPadding) &&
        (!obstacleSpatial ||
          !obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0));
      if (!stickyHardClear) break;
      // An incumbent's sticky side is NEVER evicted by transient leader touches
      // or by neighbor icons during dwell/motion. Even when unlocked at rest,
      // an icon-obstructed sticky side only yields if another side is STRICTLY
      // unobstructed (zero ping-pong inside dense clusters).
      if (placement.obstructed === true && !softLocked) {
        obstructedSticky = placement;
        break;
      }
      return placement;
    }
    if (obstructedSticky) {
      for (let i = 0; i < placements.length; i++) {
        const placement = placements[i];
        if (!rectIsFinite(placement?.rect)) continue;
        if (placement.corner === stickyCorner) continue;
        if (placement.obstructed === true) continue;
        if (
          !spatial.collides(placement.rect) &&
          (!obstacleSpatial ||
            !obstacleSpatial.collidesAboveLane(
              placement.rect,
              candidateLane,
              0,
            )) &&
          leaderPlacementClear(
            placement,
            spatial,
            placedLeaders,
            placedLeaderCount,
          )
        ) {
          return placement;
        }
      }
      // Every clear alternative also overlaps a neighbor icon or label -> stay put!
      return obstructedSticky;
    }
    // Panels and the viewport can remove the locked corner from this frame's
    // geometry. Keep its owner and try the remaining legal sides.
    if (cornerLocked && hasSticky) return null;
  }
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    if (!rectIsFinite(placement?.rect)) continue;
    if (stickyCorner && placement.corner === stickyCorner) continue;
    if (
      !spatial.collides(placement.rect) &&
      (!obstacleSpatial ||
        !obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0)) &&
      leaderPlacementClear(placement, spatial, placedLeaders, placedLeaderCount)
    )
      return placement;
  }
  return null;
}

function radialCandidateCompare(a, b, states, now, preserveIncumbents = true) {
  const aPriority = Number(a.priority) || 0;
  const bPriority = Number(b.priority) || 0;
  // Emergencies (130) and active user Spotlights (125) always outrank ordinary
  // contacts (< 125) regardless of incumbency.
  const aHero = aPriority >= 125;
  const bHero = bPriority >= 125;
  if (aHero !== bHero) return aHero ? -1 : 1;
  const aState = states.get(a.key);
  const bState = states.get(b.key);
  const aIncumbent = preserveIncumbents && !!aState?.selected;
  const bIncumbent = preserveIncumbents && !!bState?.selected;
  if (aIncumbent !== bIncumbent) return aIncumbent ? -1 : 1;
  if (aPriority !== bPriority) return bPriority > aPriority ? 1 : -1;
  // Preserve established placement order between two incumbents of equal
  // priority so solve-1 radial order never inverts against solve-2+ hash order
  // and triggers delayed CORNER_DWELL_MS eviction ripples on a parked camera.
  if (aIncumbent && bIncumbent) {
    const aRank0 = Number.isFinite(aState.solveRank)
      ? aState.solveRank
      : 0x7fffffff;
    const bRank0 = Number.isFinite(bState.solveRank)
      ? bState.solveRank
      : 0x7fffffff;
    if (aRank0 !== bRank0) return aRank0 < bRank0 ? -1 : 1;
  }
  const aBand = visibilityBand(a);
  const bBand = visibilityBand(b);
  if (aBand !== bBand) return bBand > aBand ? 1 : -1;
  const aRank = Number.isFinite(a.spreadRank) ? a.spreadRank : 0x7fffffff;
  const bRank = Number.isFinite(b.spreadRank) ? b.spreadRank : 0x7fffffff;
  if (aRank !== bRank) return aRank > bRank ? 1 : -1;
  return String(a.key).localeCompare(String(b.key));
}

/**
 * Per-solve identity used by the key-stamp maps. A module-level counter keeps
 * stamps unique across every arbiter instance sharing a candidate object.
 */
let _globalSolveStamp = 0;

/** Drop a stamp index once it holds far more keys than the live cohort. */
function pruneStampMap(map, liveCount) {
  if (map.size > liveCount * 4 + 64) map.clear();
}

function resetLayerBucket(bucket) {
  bucket.count = 0;
}

/** Compute interruptible temporal alpha for a stateful label entry. */
function stateTemporalAlpha(state, now) {
  if (state.stateless) return state.selected ? 1 : 0;
  if (state.selected) {
    const startAlpha = Number.isFinite(state.fadeStartAlpha)
      ? state.fadeStartAlpha
      : 0;
    const age = now - state.enterStartedAt;
    if (age <= 0) return startAlpha;
    if (age >= FADE_IN_MS) return 1;
    return startAlpha + (1 - startAlpha) * (age / FADE_IN_MS);
  }
  const startAlpha = Number.isFinite(state.fadeStartAlpha)
    ? state.fadeStartAlpha
    : 1;
  const age = now - state.exitStartedAt;
  if (age <= 0) return startAlpha;
  if (age >= FADE_OUT_MS) return 0;
  return startAlpha * (1 - age / FADE_OUT_MS);
}

/** Find a specific corner's placement if clear of higher-lane hard obstacles. */
function findStickyClearOfObstacles(
  candidate,
  stickyCorner,
  obstacleSpatial,
  candidateLane,
) {
  const placements = candidate?.placements;
  if (!stickyCorner || !Array.isArray(placements)) return null;
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    if (placement?.corner !== stickyCorner || !rectIsFinite(placement.rect))
      continue;
    if (
      obstacleSpatial &&
      obstacleSpatial.collidesAboveLane(placement.rect, candidateLane, 0)
    ) {
      return null;
    }
    return placement;
  }
  return null;
}

/**
 * Stable in-place insertion sort over a pooled array prefix. Frame-to-frame the
 * cohort order barely changes, so this beats `Array#sort`, whose TimSort work
 * buffers are re-allocated on every solve.
 */
function sortCandidateRange(
  items,
  count,
  states,
  now,
  radial = false,
  preserveIncumbents = true,
) {
  const compare = radial ? radialCandidateCompare : candidateCompare;
  for (let i = 1; i < count; i++) {
    const item = items[i];
    let j = i - 1;
    while (
      j >= 0 &&
      compare(items[j], item, states, now, preserveIncumbents) > 0
    ) {
      items[j + 1] = items[j];
      j--;
    }
    items[j + 1] = item;
  }
}

/**
 * Resolve the current render placement without materializing or sorting an
 * intermediate list. This is equivalent to `orderedPlacements(...).find(...)`
 * for every finite-placement/sticky-corner combination used by renderEntries.
 */
function renderPlacement(candidate, stickyCorner, fallback) {
  const placements = candidate?.placements;
  if (!Array.isArray(placements)) return fallback;
  let first = null;
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    if (!rectIsFinite(placement?.rect)) continue;
    first ||= placement;
    if (placement.corner === stickyCorner) return placement;
  }
  return first || fallback;
}

/** Stateful stable label selector shared by Sparse, Balanced, and Dense. */
export class LabelArbiter {
  constructor() {
    this.states = new Map();
    this.selectedKeys = new Set();
    this.solveRevision = 0;
    this.lastDiagnostics = null;
    this.lastActiveLayers = [];
    // Pooled solve working set. Everything here is candidate-scale and is
    // reused across solves so a moving cohort re-solves without churn.
    this._stateList = [];
    this._stateListDirty = true;
    this._candidates = [];
    this._layerBuckets = new Map();
    this._demand = new Map();
    this._quotas = new Map();
    this._acceptedByLayer = new Map();
    this._paintedByLayer = new Map();
    this._weightedQuotaScratch = [];
    this._quotaPriorityScratch = [];
    this._quotaRemainderScratch = [];
    this._activeLayersScratch = [];
    this._selectedCandidates = [];
    this._selectedPlacements = [];
    this._droppedKeys = [];
    this._attemptStamps = new Map();
    this._selectStamps = new Map();
    this._spatial = new SpatialHash();
    this._obstacleSpatial = new SpatialHash();
    this._hasObstacles = false;
    this._placedLeaders = new Float64Array(256 * 4);
    this._placedLeaderCount = 0;
    this.nextCooldownRetryAt = Number.POSITIVE_INFINITY;
    this._queue = new SpatialCandidateQueue();
    // Pooled per-layer interleaved-scheduler arrays (zero per-solve allocs).
    this._layerQueues = [];
    this._layerCursors = new Int32Array(16);
    this._layerTargets = new Int32Array(16);
    this._layerAccepted = new Int32Array(16);
    this._layerWeights = new Float64Array(16);
    this._layerExhausted = new Uint8Array(16);
    this._layerQueueBuilt = new Uint8Array(16);
    this._layerOrder = new Int32Array(16);
    this._layerReserve = new Int32Array(16);
    this._layerBucketRefs = [];
  }

  /** Release an identity when its source changes between ambient and protected paint. */
  remove(key) {
    if (this.states.delete(key)) this._stateListDirty = true;
    this.selectedKeys.delete(key);
  }

  clear() {
    this.states.clear();
    this.selectedKeys.clear();
    this.solveRevision = 0;
    this.lastDiagnostics = null;
    this.lastActiveLayers = [];
    this._stateList.length = 0;
    this._stateListDirty = true;
    this._candidates.length = 0;
    this._layerBuckets.clear();
    this._layerBucketRefs.length = 0;
    this._layerQueues.length = 0;
    this._queue.candidates = null;
    this._queue.attemptStamps = null;
    this._queue.spatial = null;
    this._queue.obstacleSpatial = null;
    this._queue.states = null;
    this._quotas.clear();
    this._acceptedByLayer.clear();
    this._paintedByLayer.clear();
    this._selectedCandidates.length = 0;
    this._selectedPlacements.length = 0;
    this._droppedKeys.length = 0;
    this._attemptStamps.clear();
    this._selectStamps.clear();
    this._spatial.clear();
    this._obstacleSpatial.clear();
    this._hasObstacles = false;
    this._placedLeaderCount = 0;
    this.nextCooldownRetryAt = Number.POSITIVE_INFINITY;
  }

  _ensureLayerBuffers(count) {
    if (this._layerCursors.length < count) {
      let cap = Math.max(16, this._layerCursors.length);
      while (cap < count) cap *= 2;
      this._layerCursors = new Int32Array(cap);
      this._layerTargets = new Int32Array(cap);
      this._layerAccepted = new Int32Array(cap);
      this._layerWeights = new Float64Array(cap);
      this._layerExhausted = new Uint8Array(cap);
      this._layerQueueBuilt = new Uint8Array(cap);
      this._layerOrder = new Int32Array(cap);
      this._layerReserve = new Int32Array(cap);
    }
  }

  _pickNextLayer(activeCount, activeLayers, limits, spillover) {
    const layerExhausted = this._layerExhausted;
    const layerTargets = this._layerTargets;
    const layerAccepted = this._layerAccepted;
    const layerWeights = this._layerWeights;
    let bestL = -1;
    let bestFrac = Number.NEGATIVE_INFINITY;
    let bestWeight = Number.NEGATIVE_INFINITY;
    for (let l = 0; l < activeCount; l++) {
      if (layerExhausted[l]) continue;
      const target = layerTargets[l];
      const accepted = layerAccepted[l];
      if (!spillover) {
        if (target <= 0 || accepted >= target) continue;
      } else if (limits) {
        const limit = limits.get(activeLayers[l]);
        if (limit !== undefined && accepted >= limit) continue;
      }
      const frac = (target - accepted) / (target > 0 ? target : 1);
      const weight = layerWeights[l];
      if (
        bestL < 0 ||
        frac > bestFrac ||
        (frac === bestFrac && weight > bestWeight)
      ) {
        bestL = l;
        bestFrac = frac;
        bestWeight = weight;
      }
    }
    return bestL;
  }

  _nextRadialCandidate(l, stamp) {
    const bucket = this._layerBucketRefs[l];
    if (!bucket) return null;
    const list = bucket.list;
    const count = bucket.count;
    const attemptStamps = this._attemptStamps;
    let cursor = this._layerCursors[l];
    while (cursor < count) {
      const candidate = list[cursor++];
      if (attemptStamps.get(candidate.key) === stamp) continue;
      this._layerCursors[l] = cursor;
      return candidate;
    }
    this._layerCursors[l] = count;
    return null;
  }

  _ensureLayerQueue(l, selectedCount, stamp) {
    if (this._layerQueueBuilt[l]) return this._layerQueues[l];
    const bucket = this._layerBucketRefs[l];
    if (!bucket || bucket.count === 0) {
      this._layerExhausted[l] = 1;
      return null;
    }
    let q = this._layerQueues[l];
    if (!q) {
      q = l === 0 ? this._queue : new SpatialCandidateQueue();
      this._layerQueues[l] = q;
    }
    q.reset(
      bucket.list,
      bucket.count,
      this._selectedCandidates,
      selectedCount,
      this._attemptStamps,
      stamp,
      this._spatial,
      this.states,
      this._hasObstacles ? this._obstacleSpatial : null,
    );
    this._layerQueueBuilt[l] = 1;
    return q;
  }

  /** Refresh the pooled state list when solve membership has moved on. */
  _refreshStateList() {
    if (!this._stateListDirty) return this._stateList;
    const list = this._stateList;
    let index = 0;
    for (const state of this.states.values()) list[index++] = state;
    list.length = index;
    this._stateListDirty = false;
    return list;
  }

  /**
   * Number of live states, for indexed per-frame iteration. Callers must not
   * receive the pooled backing array — a caller that mutated it would desync
   * the arbiter permanently — and must not iterate `states` directly either,
   * because a Map iterator allocates a result object per step.
   * @returns {number}
   */
  activeStateCount() {
    return this._refreshStateList().length;
  }

  /**
   * Live state at `index`, valid for the current solve generation.
   * @param {number} index
   * @returns {object|undefined}
   */
  activeStateAt(index) {
    return this._refreshStateList()[index];
  }

  /**
   * Count states whose enter ramp, stagger delay, corner slide, or exit fade
   * is still moving at `now`. Zero allocations, bounded termination.
   * @param {number} now
   * @returns {number}
   */
  animatingStateCount(now) {
    const states = this._refreshStateList();
    let count = 0;
    for (let i = 0; i < states.length; i++) {
      const state = states[i];
      if (state.stateless) continue;
      if (state.selected) {
        if (
          now < state.enterStartedAt + FADE_IN_MS ||
          (Number.isFinite(state.slideStartAt) &&
            now >= state.slideStartAt &&
            now < state.slideStartAt + CORNER_SLIDE_MS)
        ) {
          count++;
        }
      } else if (
        Number.isFinite(state.exitStartedAt) &&
        now >= state.exitStartedAt &&
        now < state.exitStartedAt + FADE_OUT_MS
      ) {
        count++;
      }
    }
    return count;
  }

  /**
   * Select a bounded, stable label cohort using interleaved proportional layer
   * scheduling. Supports opt-in `spread: 'radial'`, `incumbentOverlap: 'yield'`,
   * higher-lane `obstacles`, `maxNewAdmissions`, `holdAllIncumbents`, and
   * settle stagger (`staggerStepMs` / `staggerCapMs`).
   */
  solve(candidates, options = {}) {
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const collectDiagnostics = options.collectDiagnostics !== false;
    const radialSpread = options.spread === 'radial';
    const yieldOnOverlap = options.incumbentOverlap === 'yield';
    const checkLeaders = options.checkLeaders === true;
    const freezeCorners = options.freezeCorners === true;
    const holdAllIncumbents = options.holdAllIncumbents === true;
    const holdOnMotionConflict = options.holdOnMotionConflict === true;
    const maxNewAdmissions = Number.isFinite(options.maxNewAdmissions)
      ? Math.max(0, Math.floor(options.maxNewAdmissions))
      : Number.POSITIVE_INFINITY;
    const staggerStepMs =
      Number.isFinite(options.staggerStepMs) && options.staggerStepMs > 0
        ? options.staggerStepMs
        : 0;
    const staggerCapMs =
      Number.isFinite(options.staggerCapMs) && options.staggerCapMs > 0
        ? options.staggerCapMs
        : 360;
    const stamp = ++_globalSolveStamp;
    const attemptStamps = this._attemptStamps;
    const selectStamps = this._selectStamps;

    const candidateList = this._candidates;
    const source = Array.isArray(candidates) ? candidates : EMPTY_CANDIDATES;
    const byLayer = this._layerBuckets;
    byLayer.forEach(resetLayerBucket);
    let candidateCount = 0;
    for (let i = 0; i < source.length; i++) {
      const candidate = source[i];
      if (
        !candidate ||
        !candidate.key ||
        !candidate.layerId ||
        !(candidate.keyholeAlpha > 0)
      )
        continue;
      cacheCandidateAnchorScalars(candidate);
      candidateList[candidateCount++] = candidate;
      let bucket = byLayer.get(candidate.layerId);
      if (!bucket) {
        bucket = { list: [], count: 0 };
        byLayer.set(candidate.layerId, bucket);
      }
      bucket.list[bucket.count++] = candidate;
    }
    candidateList.length = candidateCount;
    const preserveIncumbents = options.preserveIncumbents !== false;
    byLayer.forEach((bucket) => {
      bucket.list.length = bucket.count;
      sortCandidateRange(
        bucket.list,
        bucket.count,
        this.states,
        now,
        radialSpread,
        preserveIncumbents,
      );
    });

    const demand = this._demand;
    demand.clear();
    if (options.demandByLayer instanceof Map) {
      options.demandByLayer.forEach((count, layerId) => {
        const normalized = Math.max(0, Math.floor(Number(count) || 0));
        if (normalized > 0) demand.set(String(layerId), normalized);
      });
    } else if (options.demandByLayer != null) {
      const supplied = demandEntries(options.demandByLayer);
      for (let i = 0; i < supplied.length; i++)
        demand.set(supplied[i][0], supplied[i][1]);
    }
    // A supplied demand map describes the full lightweight field while the
    // candidate list may be only a bounded materialized cohort. Keep defensive
    // support for candidate layers omitted by an incomplete caller map.
    byLayer.forEach((bucket, layerId) => {
      if (bucket.count > 0 && !demand.has(layerId))
        demand.set(layerId, bucket.count);
    });

    const limits = options.limitsByLayer;
    demand.forEach((count, layerId) => {
      demand.set(layerId, Math.min(count, limits?.get(layerId) ?? Infinity));
    });
    const acceptedByLayer = this._acceptedByLayer;
    acceptedByLayer.forEach(zeroCount);
    const activeLayers = this._activeLayersScratch;
    let activeCount = 0;
    let totalDemand = 0;
    demand.forEach((count, layerId) => {
      totalDemand += count;
      activeLayers[activeCount++] = layerId;
    });
    activeLayers.length = activeCount;
    activeLayers.sort();

    const capacity = clampInt(options.capacity, 0, totalDemand);
    const strategy = normalizeAllocationStrategy(options.strategy);
    const quotas = allocateLayerQuotasInto(
      demand,
      capacity,
      strategy,
      options.layerWeights,
      activeLayers,
      activeCount,
      this._quotas,
      this._weightedQuotaScratch,
      this._quotaPriorityScratch,
      this._quotaRemainderScratch,
    );
    const spatial = this._spatial;
    spatial.reset();
    this._placedLeaderCount = 0;
    const obstacleSpatial = this._obstacleSpatial;
    let hasObstacles = false;
    if (options.obstacles) {
      const obstacles = options.obstacles;
      const obstacleCount = Number.isFinite(options.obstacleCount)
        ? Math.min(obstacles.length, options.obstacleCount)
        : obstacles.length;
      if (obstacleCount > 0) {
        obstacleSpatial.reset();
        for (let i = 0; i < obstacleCount; i++) {
          const rect = obstacles[i];
          if (rectIsFinite(rect)) {
            obstacleSpatial.addTagged(
              rect,
              Number.isFinite(rect.lane) ? rect.lane : Number.POSITIVE_INFINITY,
            );
            hasObstacles = true;
          }
        }
      }
    }
    this._hasObstacles = hasObstacles;
    this.nextCooldownRetryAt = Number.POSITIVE_INFINITY;
    let earliestCooldownRejected = Number.POSITIVE_INFINITY;

    const selectedCandidates = this._selectedCandidates;
    const selectedPlacements = this._selectedPlacements;
    const selectedMotionYield =
      this._selectedMotionYield || (this._selectedMotionYield = []);
    let selectedCount = 0;

    // Never flush incumbents merely because the active layer set changed:
    // per-layer quotas already drop over-quota incumbents smoothly.
    let spatialQueueBuildCount = 0;
    let spatialQueueNextCount = 0;

    const attempt = (
      candidate,
      allowOverlapFallback = false,
      isIncumbent = false,
    ) => {
      if ((!holdAllIncumbents || !isIncumbent) && selectedCount >= capacity) {
        if (isIncumbent) options.onReject?.(candidate.key, 'budget');
        return false;
      }
      if (attemptStamps.get(candidate.key) === stamp) return false;
      attemptStamps.set(candidate.key, stamp);
      const layerCount = acceptedByLayer.get(candidate.layerId) || 0;
      if (layerCount >= (limits?.get(candidate.layerId) ?? Infinity)) {
        if (isIncumbent) options.onReject?.(candidate.key, 'layerQuota');
        return false;
      }
      const previous = this.states.get(candidate.key);
      const stateless = candidate.stateless === true;
      const obsHash =
        hasObstacles && candidate.ignoreObstacles !== true
          ? obstacleSpatial
          : null;
      const candidateLane = Number.isFinite(candidate.paintLane)
        ? candidate.paintLane
        : -1;
      // Stateless candidates ignore the re-entry cooldown (they return on the
      // very next solve, as their stateless originals did) and carry no sticky
      // corner, so above/below is re-decided from geometry every solve instead
      // of being pinned by whichever side happened to be free once.
      if (!stateless && !previous?.selected && previous?.cooldownUntil > now) {
        if (
          previous.cooldownUntil < earliestCooldownRejected &&
          (checkLeaders
            ? firstFreePlacementWithLeaders(
                candidate,
                undefined,
                spatial,
                4,
                false,
                true,
                obsHash,
                candidateLane,
                this._placedLeaders,
                this._placedLeaderCount,
              )
            : firstFreePlacement(
                candidate,
                undefined,
                spatial,
                4,
                false,
                obsHash,
                candidateLane,
              ))
        ) {
          earliestCooldownRejected = previous.cooldownUntil;
        }
        return false;
      }
      const sticky = stateless ? undefined : previous?.corner;
      const stickyPadding = yieldOnOverlap && isIncumbent ? 0 : 4;
      const dwellLocked =
        yieldOnOverlap &&
        isIncumbent &&
        !!previous &&
        Number.isFinite(previous.cornerChangedAt) &&
        now - previous.cornerChangedAt < CORNER_DWELL_MS;
      const cornerLocked = dwellLocked || (freezeCorners && isIncumbent);
      const softLocked =
        cornerLocked ||
        (isIncumbent &&
          !!previous &&
          Number.isFinite(previous.selectedAt) &&
          now - previous.selectedAt < CORNER_DWELL_MS);
      let placement = checkLeaders
        ? firstFreePlacementWithLeaders(
            candidate,
            sticky,
            spatial,
            stickyPadding,
            cornerLocked,
            softLocked,
            obsHash,
            candidateLane,
            this._placedLeaders,
            this._placedLeaderCount,
          )
        : firstFreePlacement(
            candidate,
            sticky,
            spatial,
            stickyPadding,
            cornerLocked,
            obsHash,
            candidateLane,
          );
      let motionYield = false;
      if (
        !placement &&
        holdOnMotionConflict &&
        isIncumbent &&
        sticky &&
        cornerLocked
      ) {
        // Keep ownership of a moving incumbent whose locked corner transiently
        // grazes a sibling label (soft alpha yield instead of 1.5 s eviction!).
        const heldSticky = findStickyClearOfObstacles(
          candidate,
          sticky,
          obsHash,
          candidateLane,
        );
        if (heldSticky) {
          placement = heldSticky;
          motionYield = true;
        }
      }
      if (!placement && allowOverlapFallback && !yieldOnOverlap)
        placement = firstOrderedPlacement(
          candidate,
          sticky,
          obsHash,
          candidateLane,
        );
      if (!placement) {
        if (previous?.selected && options.onReject)
          options.onReject(candidate.key, 'collision');
        return false;
      }
      if (!motionYield) {
        spatial.add(placement.rect);
        if (
          checkLeaders &&
          Number.isFinite(placement.leadFromX) &&
          Number.isFinite(placement.leadFromY) &&
          Number.isFinite(placement.leadToX) &&
          Number.isFinite(placement.leadToY)
        ) {
          const needed = (this._placedLeaderCount + 1) * 4;
          if (needed > this._placedLeaders.length) {
            const grown = new Float64Array(this._placedLeaders.length * 2);
            grown.set(this._placedLeaders);
            this._placedLeaders = grown;
          }
          const base = this._placedLeaderCount * 4;
          this._placedLeaders[base] = placement.leadFromX;
          this._placedLeaders[base + 1] = placement.leadFromY;
          this._placedLeaders[base + 2] = placement.leadToX;
          this._placedLeaders[base + 3] = placement.leadToY;
          this._placedLeaderCount++;
        }
      }
      selectStamps.set(candidate.key, stamp);
      selectedCandidates[selectedCount] = candidate;
      selectedPlacements[selectedCount] = placement;
      selectedMotionYield[selectedCount] = motionYield;
      selectedCount++;
      acceptedByLayer.set(candidate.layerId, layerCount + 1);
      return true;
    };

    this._ensureLayerBuffers(activeCount);
    const layerCursors = this._layerCursors;
    const layerTargets = this._layerTargets;
    const layerAccepted = this._layerAccepted;
    const layerWeights = this._layerWeights;
    const layerExhausted = this._layerExhausted;
    const layerQueueBuilt = this._layerQueueBuilt;
    const layerBucketRefs = this._layerBucketRefs;
    layerBucketRefs.length = activeCount;

    for (let l = 0; l < activeCount; l++) {
      const layerId = activeLayers[l];
      layerCursors[l] = 0;
      layerTargets[l] = quotas.get(layerId) || 0;
      layerAccepted[l] = 0;
      layerWeights[l] = layerWeightValue(options.layerWeights, layerId);
      const bucket = byLayer.get(layerId);
      layerBucketRefs[l] = bucket || null;
      layerExhausted[l] = bucket && bucket.count > 0 ? 0 : 1;
      layerQueueBuilt[l] = 0;
    }

    let newAdmitted = 0;

    // 1. Incumbent pass across all layers (ordered by higher weight, then id),
    // split into three zero-allocation sweeps so every layer's protected
    // incumbents claim screen space before any spotlight challenger in any
    // layer, and unplaced reserved slots are refilled in the same solve.
    if (preserveIncumbents && activeCount > 0) {
      const layerOrder = this._layerOrder;
      const layerReserve = this._layerReserve;
      let orderCount = 0;
      let hasAnyReserve = false;

      // 1a. Place protected incumbents + ordinary incumbents up to each layer's limit.
      for (let pass = 0; pass < activeCount; pass++) {
        // Pick layer index `l` by descending weight (ties by activeLayers order,
        // which is already lexicographical).
        let bestL = -1;
        for (let l = 0; l < activeCount; l++) {
          if (layerQueueBuilt[l] === 2) continue;
          if (bestL < 0 || layerWeights[l] > layerWeights[bestL]) {
            bestL = l;
          }
        }
        if (bestL < 0) break;
        layerQueueBuilt[bestL] = 2; // reuse flag temporarily as "incumbent visited"
        layerOrder[orderCount++] = bestL;
        layerReserve[bestL] = 0;
        const bucket = layerBucketRefs[bestL];
        if (!bucket || bucket.count === 0) continue;
        const target =
          holdAllIncumbents || options.retainAcrossQuotas
            ? Infinity
            : layerTargets[bestL];
        const layerList = bucket.list;
        const layerCount = bucket.count;
        let reserve = 0;
        let ordinaryIncumbentLimit = target;
        if (
          !holdAllIncumbents &&
          !options.retainAcrossQuotas &&
          Number.isFinite(target) &&
          target > 0 &&
          maxNewAdmissions > 0
        ) {
          let spotChallengers = 0;
          let protectedIncumbents = 0;
          for (let i = 0; i < layerCount; i++) {
            const candidate = layerList[i];
            if (candidate.stateless) continue;
            const isInc = Boolean(this.states.get(candidate.key)?.selected);
            if (isInc) {
              if (candidate.spotlightMatch || candidate.priority >= 130) {
                protectedIncumbents++;
              }
            } else if (candidate.spotlightMatch) {
              spotChallengers++;
            }
          }
          if (spotChallengers > 0) {
            reserve = Math.min(
              spotChallengers,
              Math.max(0, target - protectedIncumbents),
              maxNewAdmissions,
            );
            ordinaryIncumbentLimit = Math.max(
              0,
              target - protectedIncumbents - reserve,
            );
            if (reserve > 0) {
              layerReserve[bestL] = reserve;
              hasAnyReserve = true;
            }
          }
        }
        let ordinaryAccepted = 0;
        for (let i = 0; i < layerCount && layerAccepted[bestL] < target; i++) {
          const candidate = layerList[i];
          if (candidate.stateless || !this.states.get(candidate.key)?.selected)
            continue;
          const isProtected =
            candidate.spotlightMatch || candidate.priority >= 130;
          if (!isProtected && ordinaryAccepted >= ordinaryIncumbentLimit) {
            continue;
          }
          if (attempt(candidate, !yieldOnOverlap, true)) {
            layerAccepted[bestL]++;
            if (!isProtected) ordinaryAccepted++;
          }
        }
      }

      // 1b. Place reserved spotlight challengers only after ALL layers' protected
      // and retained incumbents have claimed screen space.
      if (hasAnyReserve) {
        for (let o = 0; o < orderCount; o++) {
          const l = layerOrder[o];
          const reserve = layerReserve[l];
          if (reserve <= 0) continue;
          const bucket = layerBucketRefs[l];
          if (!bucket || bucket.count === 0) continue;
          const target = layerTargets[l];
          const layerList = bucket.list;
          const layerCount = bucket.count;
          let spotPlaced = 0;
          for (
            let i = 0;
            i < layerCount &&
            spotPlaced < reserve &&
            layerAccepted[l] < target &&
            selectedCount < capacity &&
            newAdmitted < maxNewAdmissions;
            i++
          ) {
            const candidate = layerList[i];
            if (
              candidate.stateless ||
              !candidate.spotlightMatch ||
              this.states.get(candidate.key)?.selected
            ) {
              continue;
            }
            if (attempt(candidate, false, false)) {
              layerAccepted[l]++;
              newAdmitted++;
              spotPlaced++;
            }
          }
        }

        // 1c. Refill any unspent reserved slots with skipped ordinary incumbents
        // in the same solve so no incumbent is evicted without a placed replacement.
        for (let o = 0; o < orderCount; o++) {
          const l = layerOrder[o];
          if (layerReserve[l] <= 0) continue;
          const bucket = layerBucketRefs[l];
          if (!bucket || bucket.count === 0) continue;
          const target = layerTargets[l];
          const layerList = bucket.list;
          const layerCount = bucket.count;
          for (
            let i = 0;
            i < layerCount &&
            layerAccepted[l] < target &&
            selectedCount < capacity;
            i++
          ) {
            const candidate = layerList[i];
            if (
              candidate.stateless ||
              !this.states.get(candidate.key)?.selected
            ) {
              continue;
            }
            if (attempt(candidate, !yieldOnOverlap, true)) {
              layerAccepted[l]++;
            }
          }
        }
      }
      for (let l = 0; l < activeCount; l++) layerQueueBuilt[l] = 0;
    }

    if (selectedCount < capacity && newAdmitted < maxNewAdmissions) {
      if (radialSpread) {
        for (let phase = 0; phase < 2; phase++) {
          const spillover = phase === 1;
          while (selectedCount < capacity && newAdmitted < maxNewAdmissions) {
            const l = this._pickNextLayer(
              activeCount,
              activeLayers,
              limits,
              spillover,
            );
            if (l < 0) break;
            let placed = false;
            while (!placed) {
              const candidate = this._nextRadialCandidate(l, stamp);
              if (!candidate) {
                layerExhausted[l] = 1;
                break;
              }
              if (attempt(candidate, false, false)) {
                layerAccepted[l]++;
                newAdmitted++;
                placed = true;
              }
            }
          }
        }
      } else {
        const layerQueues = this._layerQueues;
        for (let phase = 0; phase < 2; phase++) {
          const spillover = phase === 1;
          while (selectedCount < capacity && newAdmitted < maxNewAdmissions) {
            const l = this._pickNextLayer(
              activeCount,
              activeLayers,
              limits,
              spillover,
            );
            if (l < 0) break;
            const wasBuilt = layerQueueBuilt[l];
            const q = this._ensureLayerQueue(l, selectedCount, stamp);
            if (!q) continue;
            if (!wasBuilt) spatialQueueBuildCount++;
            let placed = false;
            while (!placed) {
              spatialQueueNextCount++;
              const candidate = q.next(attemptStamps, stamp);
              if (!candidate) {
                layerExhausted[l] = 1;
                break;
              }
              if (attempt(candidate, false, false)) {
                layerAccepted[l]++;
                newAdmitted++;
                placed = true;
                const placement = selectedPlacements[selectedCount - 1];
                for (let k = 0; k < activeCount; k++) {
                  if (layerQueueBuilt[k] && !layerExhausted[k]) {
                    layerQueues[k].addAnchor(candidate, placement);
                  }
                }
              }
            }
          }
        }
      }
    }

    // `selectedKeys` still holds the previous solve's winners here, so both
    // incumbent tallies are read before it is updated in place.
    let eligibleIncumbents = 0;
    for (let i = 0; i < candidateCount; i++) {
      if (this.selectedKeys.has(candidateList[i].key)) eligibleIncumbents++;
    }
    let retainedIncumbents = 0;
    for (let i = 0; i < selectedCount; i++) {
      if (this.selectedKeys.has(selectedCandidates[i].key))
        retainedIncumbents++;
    }

    const exitingStates = this._refreshStateList();
    for (let i = 0; i < exitingStates.length; i++) {
      const state = exitingStates[i];
      if (state.selected && selectStamps.get(state.key) !== stamp) {
        // Capture current live alpha before exiting so mid-fade labels smoothly
        // descend from their current alpha instead of snapping up to 1.0.
        state.fadeStartAlpha = stateTemporalAlpha(state, now);
        state.selected = false;
        state.motionYield = false;
        state.solveRank = 1_000_000 + i;
        state.exitStartedAt = now;
        // Stateless entries may be re-selected immediately; the cooldown exists
        // to damp thrash for sources that shipped with hysteresis.
        state.cooldownUntil = state.stateless
          ? 0
          : now + FADE_OUT_MS + COOLDOWN_MS;
      }
    }

    const labelsByLayer = collectDiagnostics ? {} : null;
    let newStateIndex = 0;
    for (let i = 0; i < selectedCount; i++) {
      const candidate = selectedCandidates[i];
      const placement = selectedPlacements[i];
      const key = candidate.key;
      const previous = this.states.get(key);
      const state = previous || {
        key,
        selected: false,
        selectedAt: now,
        enterStartedAt: now,
        exitStartedAt: null,
        fadeStartAlpha: 0,
        cooldownUntil: 0,
        corner: undefined,
        cornerChangedAt: Number.NEGATIVE_INFINITY,
        slideStartAt: Number.NEGATIVE_INFINITY,
        slideFromDx: 0,
        slideFromDy: 0,
        stateless: false,
        motionYield: false,
        solveRank: i,
        lastCandidate: null,
        lastPlacement: null,
      };
      const stateless = candidate.stateless === true;
      if (!state.selected) {
        const curAlpha = previous ? stateTemporalAlpha(state, now) : 0;
        state.fadeStartAlpha = curAlpha;
        state.selectedAt = now;
        const delay =
          staggerStepMs > 0 && curAlpha <= 0.01
            ? Math.min(staggerCapMs, newStateIndex * staggerStepMs)
            : 0;
        newStateIndex++;
        state.enterStartedAt = now + delay;
        state.cornerChangedAt = Number.NEGATIVE_INFINITY;
        state.slideStartAt = Number.NEGATIVE_INFINITY;
        state.slideFromDx = 0;
        state.slideFromDy = 0;
      } else if (
        !stateless &&
        state.corner &&
        state.corner !== placement.corner &&
        state.lastPlacement &&
        state.lastCandidate
      ) {
        state.cornerChangedAt = now;
        state.slideStartAt = now;
        state.slideFromDx =
          state.lastPlacement.rect.x - state.lastCandidate._anchorX;
        state.slideFromDy =
          state.lastPlacement.rect.y - state.lastCandidate._anchorY;
      }
      state.selected = true;
      state.motionYield = selectedMotionYield[i] === true;
      state.solveRank = i;
      state.exitStartedAt = null;
      state.cooldownUntil = 0;
      state.corner = placement.corner;
      state.stateless = stateless;
      state.lastCandidate = candidate;
      state.lastPlacement = placement;
      if (!previous) {
        this.states.set(key, state);
        this._stateListDirty = true;
      }
      if (labelsByLayer) {
        labelsByLayer[candidate.layerId] =
          (labelsByLayer[candidate.layerId] || 0) + 1;
      }
    }

    for (let i = 0; i < candidateCount; i++) {
      const state = this.states.get(candidateList[i].key);
      if (state) state.lastCandidate = candidateList[i];
    }
    const livingStates = this._refreshStateList();
    for (let i = 0; i < livingStates.length; i++) {
      const state = livingStates[i];
      if (
        !state.selected &&
        now - (state.exitStartedAt || now) > FADE_OUT_MS + COOLDOWN_MS
      ) {
        this.states.delete(state.key);
        this._stateListDirty = true;
      }
    }

    const dropped = this._droppedKeys;
    let droppedCount = 0;
    this.selectedKeys.forEach((key) => {
      if (selectStamps.get(key) !== stamp) dropped[droppedCount++] = key;
    });
    for (let i = 0; i < droppedCount; i++) this.selectedKeys.delete(dropped[i]);
    dropped.length = droppedCount;
    for (let i = 0; i < selectedCount; i++)
      this.selectedKeys.add(selectedCandidates[i].key);

    const previousActiveLayers = this.lastActiveLayers;
    this.lastActiveLayers = activeLayers;
    this._activeLayersScratch = previousActiveLayers;
    if (selectedCount < capacity && Number.isFinite(earliestCooldownRejected)) {
      this.nextCooldownRetryAt = earliestCooldownRejected;
    }
    this.solveRevision++;
    this.lastDiagnostics = collectDiagnostics
      ? {
          strategy,
          capacity,
          selectedCount,
          quotas: Object.fromEntries(quotas),
          demand: Object.fromEntries(demand),
          labelsByLayer,
          solveRevision: this.solveRevision,
          spatialQueueBuildCount,
          spatialQueueNextCount,
          eligibleIncumbents,
          retainedIncumbents,
        }
      : null;
    selectedCandidates.length = selectedCount;
    selectedPlacements.length = selectedCount;
    pruneStampMap(attemptStamps, candidateCount);
    pruneStampMap(selectStamps, candidateCount);
    return this.lastDiagnostics;
  }

  /**
   * Reproject accepted/fading identities from the current frame candidate map.
   * A caller-owned output array enables allocation-free per-frame rendering.
   */
  renderEntries(currentCandidates, now = Date.now(), out = [], limits = null) {
    const current =
      currentCandidates instanceof Map
        ? currentCandidates
        : new Map(
            (currentCandidates || []).map((candidate) => [
              candidate.key,
              candidate,
            ]),
          );
    const states = this._refreshStateList();
    let outIndex = 0;
    const painted = this._paintedByLayer;
    painted.forEach(zeroCount);
    // Reserve the live winners before spending any remaining slots on exit fades.
    if (limits)
      for (let i = 0; i < states.length; i++) {
        const state = states[i];
        if (!state.selected) continue;
        const candidate = current.get(state.key) || state.lastCandidate;
        if (candidate)
          painted.set(
            candidate.layerId,
            (painted.get(candidate.layerId) || 0) + 1,
          );
      }
    for (let i = 0; i < states.length; i++) {
      const state = states[i];
      const temporalAlpha = stateTemporalAlpha(state, now);
      if (temporalAlpha <= 0) continue;
      const candidate = current.get(state.key) || state.lastCandidate;
      if (!candidate) continue;
      if (limits && !state.selected) {
        const count = painted.get(candidate.layerId) || 0;
        if (count >= (limits.get(candidate.layerId) ?? Infinity)) continue;
        painted.set(candidate.layerId, count + 1);
      }
      const placement = renderPlacement(
        candidate,
        state.corner,
        state.lastPlacement,
      );
      if (!placement) continue;
      const slideAge = now - state.slideStartAt;
      const slideT =
        !state.stateless && slideAge >= 0 && slideAge < CORNER_SLIDE_MS
          ? slideAge / CORNER_SLIDE_MS
          : 1;
      const entry = out[outIndex] || (out[outIndex] = {});
      entry.candidate = candidate;
      entry.placement = placement;
      entry.temporalAlpha = temporalAlpha;
      entry.selected = state.selected;
      entry.motionYield = state.motionYield === true;
      entry.solveRank = Number.isFinite(state.solveRank)
        ? state.solveRank
        : 1_000_000 + i;
      entry.slideT = slideT;
      entry.slideFromDx = state.slideFromDx || 0;
      entry.slideFromDy = state.slideFromDy || 0;
      outIndex++;
    }
    out.length = outIndex;
    // Emit entries in exact solver-winner order (selected ahead of exiting)
    // so painter and solver share a single visibility authority (zero-alloc
    // in-place insertion sort over the bounded output list).
    for (let i = 1; i < outIndex; i++) {
      const cur = out[i];
      const rank = cur.solveRank;
      let j = i - 1;
      while (j >= 0 && out[j].solveRank > rank) {
        out[j + 1] = out[j];
        j--;
      }
      out[j + 1] = cur;
    }
    return out;
  }

  /**
   * Return the bounded identities that still need per-frame placement data.
   * The grouped layer/source representation lets the render lane test live
   * membership without allocating composite keys for every losing source.
   */
  liveIdentities({ includeFading = true, now = Date.now() } = {}, out = null) {
    // A caller-owned `out` is refilled in place (its sets kept, emptied ones
    // dropped), so asking on every paint allocates nothing.
    const grouped = out || new Map();
    if (out) out.forEach(clearSet);
    const states = this._refreshStateList();
    for (let i = 0; i < states.length; i++) {
      const state = states[i];
      if (!state.selected) {
        if (!includeFading) continue;
        if (
          !Number.isFinite(state.exitStartedAt) ||
          now - state.exitStartedAt >= FADE_OUT_MS
        )
          continue;
      }
      const candidate = state.lastCandidate;
      if (!candidate?.layerId || candidate.sourceId == null) continue;
      let sources = grouped.get(candidate.layerId);
      if (!sources) grouped.set(candidate.layerId, (sources = new Set()));
      sources.add(candidate.sourceId);
    }
    if (out) out.forEach(dropEmptySet);
    return grouped;
  }

  diagnostics() {
    return this.lastDiagnostics ? { ...this.lastDiagnostics } : null;
  }
}

function clearSet(set) {
  set.clear();
}

function dropEmptySet(set, key, map) {
  if (set.size === 0) map.delete(key);
}

export const LABEL_ARBITER_TIMING = Object.freeze({
  fadeInMs: FADE_IN_MS,
  fadeOutMs: FADE_OUT_MS,
  minimumLifetimeMs: MIN_LIFETIME_MS,
  cooldownMs: COOLDOWN_MS,
});
