/**
 * Deterministic, zero-allocation altitude & spatial-density thinning for
 * always-on global moving contact layers (Flights and Live Vessels).
 *
 * Uses the globe-aligned cube-sphere quadtree (`worldHierarchy.js`) rather
 * than screen-space grids so panning or rotating the globe never causes
 * boundary swaps, and zooming in monotonically preserves parent-cell winners
 * while child cells bloom around them.
 *
 * Pure portable module: no Cesium, Vue, DOM, Node, or server imports.
 * @module data/contactThinning
 */

import { fnv1a } from './fnv1a.js';
import { computeFlightInterestScore } from './spotlight.js';
import { ecefToCubeFaceUV } from './worldHierarchy.js';

/** Reusable cube-sphere UV scratch for zero-allocation Smi cell key lookup. */
const _thinUvScratch = { face: 0, u: 0, v: 0 };

/**
 * Compact 17-bit V8-Smi cube-sphere cell key for thinning levels `0..7`
 * (`face << 14 | iy << 7 | ix`, always in `0..98303`). Exact same cube-sphere
 * quadtree partition as `worldCellKey` without allocating HeapNumbers.
 */
function thinningCellKey(x, y, z, level) {
  ecefToCubeFaceUV(x, y, z, _thinUvScratch);
  const dim = 1 << level;
  let ix = (_thinUvScratch.u * dim) | 0;
  let iy = (_thinUvScratch.v * dim) | 0;
  if (ix < 0) ix = 0;
  else if (ix >= dim) ix = dim - 1;
  if (iy < 0) iy = 0;
  else if (iy >= dim) iy = dim - 1;
  return (_thinUvScratch.face << 14) | (iy << 7) | ix;
}

/**
 * Maximum contacts kept per cube-sphere cell at any active thinning tier.
 * Fixed stride keeps typed arrays flat with zero per-cell allocations.
 */
const MAX_K = 5;

/**
 * Default minimum total contacts in a layer before spatial per-cell Top-K
 * capping engages. Intrinsic altitude class filtering (moored harbor craft,
 * grounded airport vehicles) still applies above Tier 0 regardless of count.
 */
export const DEFAULT_MIN_FLEET_TO_THIN = 60;

/**
 * Altitude threshold above which grounded aircraft, airport vehicles, and
 * ground stations are dropped from unselected ambient rendering.
 */
export const FLIGHT_GROUND_DROP_ALT_M = 250_000;

/**
 * Five-tier altitude ladder with +-10% hysteresis bands so hovering near a
 * boundary never flaps.
 *
 * - Tier 0 (< 140 km): Full local detail (no thinning).
 * - Tier 1 (140 km - 650 km): Metro/Regional low, L=7 (~78 km cells), 5/5 per cell.
 * - Tier 2 (650 km - 2,200 km): Regional/Country, L=6 (~156 km cells), 3/3 per cell.
 * - Tier 3 (2,200 km - 7,500 km): Continental, L=5 (~312 km cells), 2/2 per cell.
 * - Tier 4 (>= 7,500 km): Globe / Deep Space, L=4 (~625 km cells), 1/2 per cell.
 */
export const THINNING_TIERS = Object.freeze([
  Object.freeze({
    tier: 0,
    enterM: 0,
    exitM: 0,
    level: -1,
    maxFlightsPerCell: Infinity,
    maxVesselsPerCell: Infinity,
  }),
  Object.freeze({
    tier: 1,
    enterM: 140_000,
    exitM: 120_000,
    level: 7,
    maxFlightsPerCell: 5,
    maxVesselsPerCell: 5,
  }),
  Object.freeze({
    tier: 2,
    enterM: 650_000,
    exitM: 580_000,
    level: 6,
    maxFlightsPerCell: 3,
    maxVesselsPerCell: 3,
  }),
  Object.freeze({
    tier: 3,
    enterM: 2_200_000,
    exitM: 1_950_000,
    level: 5,
    maxFlightsPerCell: 2,
    maxVesselsPerCell: 2,
  }),
  Object.freeze({
    tier: 4,
    enterM: 7_500_000,
    exitM: 6_750_000,
    level: 4,
    maxFlightsPerCell: 1,
    maxVesselsPerCell: 2,
  }),
]);

/**
 * Select the active thinning tier (`0..4`) for camera altitude `heightM`
 * with +-10% hysteresis around every boundary.
 *
 * @param {number} heightM Camera height above the ellipsoid in metres.
 * @param {number} [prevTier=-1] Previously active tier (`-1` for initial).
 * @returns {number} Integer tier in `[0, 4]`.
 */
export function selectThinningTier(heightM, prevTier = -1) {
  if (!Number.isFinite(heightM) || heightM < 0) return 0;
  let tier = prevTier >= 0 && prevTier < THINNING_TIERS.length ? prevTier : -1;
  if (tier < 0) {
    for (let i = THINNING_TIERS.length - 1; i >= 1; i -= 1) {
      if (heightM >= THINNING_TIERS[i].enterM) return i;
    }
    return 0;
  }
  while (
    tier + 1 < THINNING_TIERS.length &&
    heightM >= THINNING_TIERS[tier + 1].enterM
  ) {
    tier += 1;
  }
  while (tier > 0 && heightM < THINNING_TIERS[tier].exitM) {
    tier -= 1;
  }
  return tier;
}

/* ---------------- domain-specific ranking & eligibility ---------------- */

/**
 * Camera-independent integer flight priority score (`0..100`) for altitude
 * thinning. Prioritizes military, heavy/widebody/quadjet, commercial airliners,
 * and high-altitude fast jets (including unenriched airborne airliners) well
 * above bizjets/turboprops, helicopters, light/GA, and grounded traffic.
 *
 * Pure and zero-allocation.
 *
 * @param {object|null|undefined} info Internal flight record.
 * @param {{isMilitary?: boolean, isEmergency?: boolean}} [flags]
 * @returns {number} Integer score in `[0, 100]`.
 */
export function computeFlightThinningRank(info, flags = null) {
  if (!info || typeof info !== 'object') return 0;
  const isEmergency =
    flags?.isEmergency === true ||
    info.emergency?.severity === 'emergency' ||
    info.emergency === true;
  if (isEmergency) return 100;

  const isMilitary = flags?.isMilitary === true || info.military === true;
  const klass = typeof info.klass === 'string' ? info.klass : '';
  const onGround = info.onGround === true;
  const altM = Number.isFinite(info.altitude) ? info.altitude : NaN;
  const speedMps = Number.isFinite(info.velocity) ? info.velocity : NaN;

  let base = 4;
  if (onGround || klass === 'vehicle' || klass === 'station') {
    base = 0;
  } else if (isMilitary || klass === 'fastjet' || klass === 'uav') {
    base = 64;
  } else if (klass === 'quadjet' || klass === 'widebody') {
    base = 58;
  } else if (klass === 'airliner') {
    base = 46;
  } else if (klass === 'turboprop' || klass === 'bizjet') {
    base = 30;
  } else if (klass === 'helicopter') {
    base = 14;
  } else if (klass === 'light' || klass === 'glider') {
    base = 6;
  } else {
    // Unknown / not-yet-enriched airframe: use cruise kinematics so freshly
    // polled commercial jets are not penalized before adsbdb enrichment lands.
    if (altM >= 7_620 || speedMps >= 140) base = 40;
    else if (altM >= 4_500 || speedMps >= 95) base = 24;
    else base = 8;
  }

  // Add camera-independent interest score (0..15) scaled by 2 (0..30).
  const interest = computeFlightInterestScore(info);
  const total = base + interest * 2;
  return total < 0 ? 0 : total > 99 ? 99 : total | 0;
}

/**
 * Whether an unselected, non-exempt flight is eligible to compete for a slot
 * at thinning `tier` and camera height `heightM`.
 *
 * Drops ground/apron/station clutter first (>250 km), then light/glider GA
 * (>= Tier 2), then helicopters and low/slow unenriched GA (>= Tier 3), while
 * preserving commercial/heavy/military/high-altitude traffic up through Globe.
 * Respects explicit user category toggles (`allCategoriesShown === false`).
 *
 * @param {object|null|undefined} info
 * @param {number} tier
 * @param {number} heightM
 * @param {{isMilitary?: boolean, isEmergency?: boolean, allCategoriesShown?: boolean}} [flags]
 * @returns {boolean}
 */
export function isFlightEligibleForTier(info, tier, heightM, flags = null) {
  if (tier <= 0 || !info) return true;
  if (
    flags?.isEmergency === true ||
    info.emergency?.severity === 'emergency' ||
    info.emergency === true
  ) {
    return true;
  }
  // Only bypass intrinsic class drops when the operator narrowed the panel so
  // no primary high-tier flight categories (airliners, regional, bizjets) stay
  // visible — hiding an unrelated category such as Bizjets must not flood the
  // globe with light aircraft, helicopters, or ground clutter.
  if (flags?.primaryCategoriesShown === false) return true;

  const isMilitary = flags?.isMilitary === true || info.military === true;
  const klass = typeof info.klass === 'string' ? info.klass : '';
  const onGround = info.onGround === true;

  if (
    heightM >= FLIGHT_GROUND_DROP_ALT_M &&
    (onGround ||
      klass === 'vehicle' ||
      klass === 'station' ||
      info.transmitter === true)
  ) {
    return false;
  }

  if (isMilitary) return true;

  if (tier >= 2 && (klass === 'light' || klass === 'glider')) {
    return false;
  }

  if (tier >= 3) {
    if (klass === 'helicopter') return false;
    if (!klass || klass === 'unknown') {
      const altM = Number.isFinite(info.altitude) ? info.altitude : NaN;
      const speedMps = Number.isFinite(info.velocity) ? info.velocity : NaN;
      // Drop low, slow unenriched GA while keeping unknown-altitude or fast jets.
      if (
        Number.isFinite(altM) &&
        altM < 3_000 &&
        (!Number.isFinite(speedMps) || speedMps < 90)
      ) {
        return false;
      }
    }
  }

  if (tier >= 4) {
    if (!klass || klass === 'unknown') {
      const altM = Number.isFinite(info.altitude) ? info.altitude : NaN;
      const speedMps = Number.isFinite(info.velocity) ? info.velocity : NaN;
      // At Globe scale, unknown airframes must show jet cruise kinematics if reported.
      if (
        Number.isFinite(altM) &&
        altM < 5_500 &&
        (!Number.isFinite(speedMps) || speedMps < 110)
      ) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Camera-independent integer vessel priority score (`0..100`) for altitude
 * thinning. Prioritizes naval/Coast Guard/SAR, tankers, cargo/container ships,
 * cruise/passenger ferries, large hulls, and vessels underway in shipping lanes
 * well above moored harbor clutter, fishing trawlers, tugs, and yachts.
 *
 * Never penalizes `speed === null` as moored (many valid AIS reports omit SOG).
 * Pure and zero-allocation.
 *
 * @param {object|null|undefined} record Vessel record.
 * @param {string} kind Resolved `vesselKind(record.type)`.
 * @param {boolean} [isFixed=false] True for fixed marks (aids/stations/beacons).
 * @returns {number} Integer score in `[0, 100]`.
 */
export function computeVesselThinningRank(record, kind, isFixed = false) {
  if (!record || typeof record !== 'object' || isFixed) return 0;

  const speed = record.speed;
  const hasSpeed = Number.isFinite(speed);
  const length = Number.isFinite(record.length) ? record.length : 0;

  let score = 10;
  if (kind === 'military') score = 56;
  else if (kind === 'tanker') score = 52;
  else if (kind === 'cargo') score = 50;
  else if (kind === 'passenger') score = 46;
  else if (kind === 'highspeed') score = 34;
  else if (kind === 'other')
    score = length >= 60 || (hasSpeed && speed >= 8) ? 30 : 14;
  else if (kind === 'tug') score = 12;
  else if (kind === 'fishing') score = 10;
  else if (kind === 'sailing' || kind === 'pleasure') score = 4;

  // Hull length bonus (0..18): distinguishes ocean-going mega-vessels.
  if (length >= 250) score += 18;
  else if (length >= 150) score += 12;
  else if (length >= 80) score += 6;
  else if (length >= 40) score += 2;

  // Underway shipping-lane bonus vs moored harbor penalty.
  if (hasSpeed) {
    if (speed >= 12) score += 16;
    else if (speed >= 6) score += 12;
    else if (speed >= 2) score += 6;
    else if (speed >= 0.5) score += 2;
    else score -= 18;
  }

  // Identity richness bonus (0..8) without allocating strings.
  const name = record.name;
  if (typeof name === 'string' && name.length >= 2) score += 4;
  const dest = record.destination;
  if (typeof dest === 'string' && dest.length >= 2) score += 4;

  return score < 0 ? 0 : score > 99 ? 99 : score | 0;
}

/**
 * Whether an unselected, non-exempt vessel is eligible to compete for a slot
 * at thinning `tier`. Drops moored harbor clutter, fishing boats, tugs, and
 * pleasure/sailing craft progressively while keeping major shipping lanes and
 * chokepoints readable across zoom levels.
 *
 * @param {object|null|undefined} record
 * @param {string} kind Resolved `vesselKind(record.type)`.
 * @param {number} tier
 * @param {{isFixed?: boolean, allCategoriesShown?: boolean}} [flags]
 * @returns {boolean}
 */
export function isVesselEligibleForTier(record, kind, tier, flags = null) {
  if (tier <= 0 || !record) return true;
  if (flags?.isFixed === true) return false;
  // Only bypass intrinsic class drops when the operator narrowed the panel so
  // no primary shipping categories (tankers, cargo, passenger) stay visible.
  if (flags?.primaryCategoriesShown === false) return true;

  const speed = record.speed;
  const moored = Number.isFinite(speed) && speed < 0.5;
  const length = Number.isFinite(record.length) ? record.length : 0;

  if (kind === 'military') return true;

  if (tier === 1) {
    // Metro/Regional low: drop stationary small moored craft first.
    if (moored && length < 100) return false;
    return true;
  }

  if (tier >= 2) {
    if (
      kind === 'pleasure' ||
      kind === 'sailing' ||
      kind === 'fishing' ||
      kind === 'tug'
    ) {
      return false;
    }
    if (moored) return false;
  }

  if (tier >= 3) {
    if (
      kind === 'other' &&
      length < 50 &&
      (!Number.isFinite(speed) || speed < 6)
    ) {
      return false;
    }
  }

  if (tier >= 4) {
    if (
      kind === 'other' &&
      length < 60 &&
      (!Number.isFinite(speed) || speed < 8)
    ) {
      return false;
    }
  }

  return true;
}

/* ---------------- zero-allocation Top-K cube-sphere table ---------------- */

/**
 * Open-addressed typed-array hash table storing the deterministic top-K
 * (`1 <= K <= 5`) contacts per globe-aligned cube-sphere cell with zero
 * steady-state heap allocations.
 */
export class TopKWorldCellTable {
  constructor(initialCapacity = 512) {
    let cap = 64;
    while (cap < initialCapacity) cap <<= 1;
    this._mask = cap - 1;
    this._gen = 1;
    this._keys = new Int32Array(cap);
    this._slotGen = new Int32Array(cap);
    this._counts = new Uint8Array(cap);
    this._indices = new Int32Array(cap * MAX_K);
    this._scores = new Int32Array(cap * MAX_K);
    this._hashes = new Int32Array(cap * MAX_K);
    this.usedSlots = new Int32Array(cap);
    this.usedCount = 0;
  }

  reset() {
    this._gen += 1;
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
    const oldCounts = this._counts;
    const oldIndices = this._indices;
    const oldScores = this._scores;
    const oldHashes = this._hashes;
    const oldUsed = this.usedSlots;
    const oldUsedCount = this.usedCount;
    const gen = this._gen;

    this._keys = new Int32Array(newCap);
    this._slotGen = new Int32Array(newCap);
    this._counts = new Uint8Array(newCap);
    this._indices = new Int32Array(newCap * MAX_K);
    this._scores = new Int32Array(newCap * MAX_K);
    this._hashes = new Int32Array(newCap * MAX_K);
    this.usedSlots = new Int32Array(newCap);
    this._mask = newCap - 1;
    this.usedCount = 0;

    for (let u = 0; u < oldUsedCount; u += 1) {
      const oldSlot = oldUsed[u];
      if (oldSlotGen[oldSlot] !== gen) continue;
      const key = oldKeys[oldSlot];
      let slot = Math.imul(key, 2654435761) & this._mask;
      while (this._slotGen[slot] === gen) {
        slot = (slot + 1) & this._mask;
      }
      this._slotGen[slot] = gen;
      this._keys[slot] = key;
      const cnt = oldCounts[oldSlot];
      this._counts[slot] = cnt;
      const oldBase = oldSlot * MAX_K;
      const newBase = slot * MAX_K;
      for (let i = 0; i < cnt; i += 1) {
        this._indices[newBase + i] = oldIndices[oldBase + i];
        this._scores[newBase + i] = oldScores[oldBase + i];
        this._hashes[newBase + i] = oldHashes[oldBase + i];
      }
      this.usedSlots[this.usedCount++] = slot;
    }
  }

  /**
   * Offer contact `index` with integer `score` and deterministic 30-bit Smi
   * `hash` into cube-sphere `cellKey`, retaining the top `maxPerCell` (`1..5`)
   * contacts in descending `(score, hash)` order.
   */
  offer(cellKey, index, score, hash, maxPerCell) {
    if ((this.usedCount + 1) * 2 >= this._keys.length) {
      this._grow();
    }
    const k = maxPerCell > MAX_K ? MAX_K : maxPerCell < 1 ? 1 : maxPerCell | 0;
    const gen = this._gen;
    const mask = this._mask;
    const keys = this._keys;
    const slotGen = this._slotGen;
    let slot = Math.imul(cellKey, 2654435761) & mask;
    while (slotGen[slot] === gen) {
      if (keys[slot] === cellKey) {
        const base = slot * MAX_K;
        let cnt = this._counts[slot];
        const scores = this._scores;
        const hashes = this._hashes;
        const indices = this._indices;
        if (cnt >= k) {
          const worstPos = base + k - 1;
          const worstScore = scores[worstPos];
          if (
            score < worstScore ||
            (score === worstScore && hash <= hashes[worstPos])
          ) {
            return;
          }
        }
        // Insertion sort into descending (score, hash) order (k <= 5).
        let insertAt = cnt < k ? cnt : k - 1;
        while (insertAt > 0) {
          const prevPos = base + insertAt - 1;
          const prevScore = scores[prevPos];
          if (
            score > prevScore ||
            (score === prevScore && hash > hashes[prevPos])
          ) {
            if (insertAt < k) {
              scores[base + insertAt] = prevScore;
              hashes[base + insertAt] = hashes[prevPos];
              indices[base + insertAt] = indices[prevPos];
            }
            insertAt -= 1;
          } else {
            break;
          }
        }
        scores[base + insertAt] = score;
        hashes[base + insertAt] = hash;
        indices[base + insertAt] = index;
        if (cnt < k) this._counts[slot] = cnt + 1;
        return;
      }
      slot = (slot + 1) & mask;
    }

    slotGen[slot] = gen;
    keys[slot] = cellKey;
    this._counts[slot] = 1;
    const base = slot * MAX_K;
    this._indices[base] = index;
    this._scores[base] = score;
    this._hashes[base] = hash;
    this.usedSlots[this.usedCount++] = slot;
  }

  /**
   * Stamp `1` into `keepMask` for every winning contact index across all
   * occupied cube-sphere cells. Returns the count of kept winners.
   * @param {Uint8Array} keepMask
   * @returns {number}
   */
  markWinners(keepMask) {
    let kept = 0;
    const used = this.usedSlots;
    const usedCount = this.usedCount;
    const counts = this._counts;
    const indices = this._indices;
    for (let u = 0; u < usedCount; u += 1) {
      const slot = used[u];
      const cnt = counts[slot];
      const base = slot * MAX_K;
      for (let i = 0; i < cnt; i += 1) {
        const idx = indices[base + i];
        if (keepMask[idx] === 0) {
          keepMask[idx] = 1;
          kept += 1;
        }
      }
    }
    return kept;
  }
}

/* ---------------- reusable zero-allocation solver ---------------- */

/**
 * Reusable zero-allocation altitude-thinning controller for a single contact
 * layer (`'flights'` or `'vessels'`).
 *
 * Call `beginPass(count, heightM, options)`, `offer(...)` for each contact
 * `0..count-1`, then `finishPass()` to inspect `keepMask[i] === 1`.
 */
/** Small incumbent rank bias at steady tier to suppress peer flicker without overriding class priority. */
const INCUMBENT_STICKINESS_BONUS = 4;

export class ContactThinner {
  /**
   * @param {'flights'|'vessels'} domain
   * @param {{minFleetToThin?: number, initialCapacity?: number}} [options]
   */
  constructor(
    domain,
    { minFleetToThin = DEFAULT_MIN_FLEET_TO_THIN, initialCapacity = 512 } = {},
  ) {
    this._domain = domain;
    this._minFleetToThin = minFleetToThin;
    this._table = new TopKWorldCellTable(initialCapacity);
    const maskCap = Math.max(64, initialCapacity);
    this._keepMask = new Uint8Array(maskCap);
    this._prevKeepMask = new Uint8Array(maskCap);
    this._tier = -1;
    this._active = false;
    this._spatialActive = false;
    this._useStickiness = false;
    this._level = -1;
    this._maxPerCell = Infinity;
    this._count = 0;
    this._prevCount = -1;
    this._keptCount = 0;
  }

  /** Currently active thinning tier (`0..4`, or `-1` before first pass). */
  get tier() {
    return this._tier;
  }

  /** True when the current pass is actively filtering or thinning contacts. */
  get active() {
    return this._active;
  }

  /** True when spatial per-cell Top-K thinning is active for this pass. */
  get spatialActive() {
    return this._spatialActive;
  }

  /** Reusable byte mask (`1` = keep/visible, `0` = thinned). */
  get keepMask() {
    return this._keepMask;
  }

  /** Number of contacts kept in the most recently finished pass. */
  get keptCount() {
    return this._keptCount;
  }

  /** Reset hysteresis state (e.g. on layer disable or destroy). */
  reset() {
    this._tier = -1;
    this._active = false;
    this._spatialActive = false;
    this._useStickiness = false;
    this._level = -1;
    this._maxPerCell = Infinity;
    this._count = 0;
    this._prevCount = -1;
    this._keptCount = 0;
    this._table.reset();
  }

  _ensureMaskCapacity(count) {
    if (count <= this._keepMask.length) return;
    let nextCap = this._keepMask.length || 64;
    while (nextCap < count) nextCap <<= 1;
    this._keepMask = new Uint8Array(nextCap);
    this._prevKeepMask = new Uint8Array(nextCap);
    this._prevCount = -1;
  }

  /**
   * Begin a thinning pass for `count` contacts at camera altitude `heightM`.
   * Returns `true` when altitude eligibility or spatial thinning is active, or
   * `false` when all contacts should be kept (Tier 0 or explicit bypass).
   *
   * Intrinsic altitude class filtering (`isFlightEligibleForTier` /
   * `isVesselEligibleForTier`) runs whenever `tier > 0` regardless of fleet
   * size so moored harbor vessels (`0 kn`) and grounded airport vehicles never
   * leak into orbital space when zooming out from a local viewport before the
   * global poll completes. Spatial per-cell Top-K capping activates once
   * `count > minFleetToThin`.
   *
   * Pass a plain boolean `bypass` on hot paths to guarantee 0 allocations.
   *
   * @param {number} count
   * @param {number} heightM
   * @param {boolean|{bypass?: boolean, minFleetToThin?: number}|null} [bypassOrOptions]
   * @returns {boolean}
   */
  beginPass(count, heightM, bypassOrOptions = false) {
    const prevTier = this._tier;
    const prevActive = this._active;
    const prevSpatial = this._spatialActive;
    const prevCount = this._prevCount;
    const nextTier = selectThinningTier(heightM, prevTier);
    this._tier = nextTier;
    this._count = count;

    let bypass = false;
    let minFleet = this._minFleetToThin;
    if (typeof bypassOrOptions === 'boolean') {
      bypass = bypassOrOptions;
    } else if (
      bypassOrOptions !== null &&
      typeof bypassOrOptions === 'object'
    ) {
      bypass = bypassOrOptions.bypass === true;
      if (Number.isFinite(bypassOrOptions.minFleetToThin)) {
        minFleet = bypassOrOptions.minFleetToThin;
      }
    }

    const eligibilityActive = !bypass && nextTier > 0 && count > 0;
    const spatialActive = eligibilityActive && count > minFleet;
    this._active = eligibilityActive;
    this._spatialActive = spatialActive;
    if (!eligibilityActive) {
      this._useStickiness = false;
      this._level = -1;
      this._maxPerCell = Infinity;
      this._keptCount = count;
      this._prevCount = -1;
      return false;
    }

    this._ensureMaskCapacity(count);
    // Swap masks with zero allocations so steady-tier passes can apply a tiny
    // incumbent bias without allocating or copying per frame.
    const tmp = this._prevKeepMask;
    this._prevKeepMask = this._keepMask;
    this._keepMask = tmp;
    this._keepMask.fill(0, 0, count);
    this._useStickiness =
      spatialActive &&
      prevActive &&
      prevSpatial &&
      prevTier === nextTier &&
      prevCount === count;
    this._prevCount = count;

    this._keptCount = 0;
    if (spatialActive) {
      this._table.reset();
      const spec = THINNING_TIERS[nextTier];
      this._level = spec.level;
      this._maxPerCell =
        this._domain === 'vessels'
          ? spec.maxVesselsPerCell
          : spec.maxFlightsPerCell;
    } else {
      this._level = -1;
      this._maxPerCell = Infinity;
    }
    return true;
  }

  /**
   * Mark contact `index` as hard-exempt (selected, tracked, emergency, or
   * Semantic-Spotlight matched) so it is always kept regardless of cell cap.
   */
  keepExempt(index) {
    if (this._keepMask[index] === 0) {
      this._keepMask[index] = 1;
      this._keptCount += 1;
    }
  }

  /**
   * Offer contact `index` at ECEF `(x, y, z)` with integer `score` and
   * deterministic 30-bit Smi tie-breaker `idHash` (`contactThinningHash(id)`).
   */
  offer(index, x, y, z, score, idHash) {
    if (!this._spatialActive) {
      if (this._keepMask[index] === 0) {
        this._keepMask[index] = 1;
        this._keptCount += 1;
      }
      return;
    }
    const effectiveScore =
      this._useStickiness && this._prevKeepMask[index] === 1
        ? score + INCUMBENT_STICKINESS_BONUS
        : score;
    const key = thinningCellKey(x, y, z, this._level);
    this._table.offer(key, index, effectiveScore, idHash, this._maxPerCell);
  }

  /**
   * Zero-HeapNumber variant of `offer` accepting an ECEF `{x, y, z}` object
   * directly so hot loops never box three float64 arguments across JS frames.
   */
  offerPos(index, pos, score, idHash) {
    if (!this._spatialActive) {
      if (this._keepMask[index] === 0) {
        this._keepMask[index] = 1;
        this._keptCount += 1;
      }
      return;
    }
    const effectiveScore =
      this._useStickiness && this._prevKeepMask[index] === 1
        ? score + INCUMBENT_STICKINESS_BONUS
        : score;
    const key = thinningCellKey(pos.x, pos.y, pos.z, this._level);
    this._table.offer(key, index, effectiveScore, idHash, this._maxPerCell);
  }

  /**
   * Finalize the active pass and stamp all winning contacts into `keepMask`.
   * @returns {number} Total kept contacts (exempt + cell winners).
   */
  finishPass() {
    if (!this._active || !this._spatialActive) return this._keptCount;
    this._keptCount += this._table.markWinners(this._keepMask);
    return this._keptCount;
  }
}

/** Deterministic positive 30-bit V8-Smi hash helper re-exported for callers. */
export function contactThinningHash(id) {
  return fnv1a(typeof id === 'string' ? id : String(id ?? '')) & 0x3fffffff;
}
