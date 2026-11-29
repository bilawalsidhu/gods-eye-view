/**
 * Anchor-centered nearby contact ring for Cockpit cycling (aircraft, vessel,
 * satellite). Pure: no DOM, no Cesium and no translated text.
 *
 * A ring is built around the subject the operator entered on (the anchor) at
 * a domain radius rung and holds members in fixed slot order. Stepping Next
 * and Previous walks `(cursor ± 1) mod n`, which visits every neighbour once
 * before wrapping back to the anchor and eliminates 2-node ping-pong.
 */
import {
  DEFAULT_RADAR_RANGE_NM,
  METRES_PER_NM,
  RADAR_MAX_CONTACTS,
  RADAR_RANGES_NM,
} from './cockpitRadar.js';

/** Default neighbour cap for aircraft and satellite rings. */
export const NEARBY_MAX_NEIGHBORS = 24;

/** Hysteresis factor before an existing ring member is evicted for distance. */
export const NEARBY_EVICT_FACTOR = 1.1;

/** Consecutive refresh misses before a non-ridden member is dropped. */
export const NEARBY_DROP_MISSES = 2;

/** Radius ladders, defaults and neighbour caps per built-in Cockpit domain. */
export const NEARBY_DOMAINS = Object.freeze({
  aircraft: Object.freeze({
    radiiM: Object.freeze([100_000, 250_000, 500_000, 1_000_000]),
    defaultRadiusIndex: 1,
    maxNeighbors: NEARBY_MAX_NEIGHBORS,
  }),
  vessel: Object.freeze({
    radiiM: Object.freeze(RADAR_RANGES_NM.map((nm) => nm * METRES_PER_NM)),
    radiiNm: RADAR_RANGES_NM,
    defaultRadiusIndex: Math.max(
      0,
      RADAR_RANGES_NM.indexOf(DEFAULT_RADAR_RANGE_NM),
    ),
    maxNeighbors: RADAR_MAX_CONTACTS,
  }),
  satellite: Object.freeze({
    radiiM: Object.freeze([1_000_000, 2_500_000, 5_000_000, Infinity]),
    defaultRadiusIndex: 1,
    maxNeighbors: NEARBY_MAX_NEIGHBORS,
  }),
});

/**
 * Canonical key identifying a ring member across layers.
 * @param {string} layerId
 * @param {string|number} id
 * @returns {string}
 */
export function nearbyMemberKey(layerId, id) {
  return `${String(layerId || '')
    .trim()
    .toLowerCase()}:${String(id ?? '')
    .trim()
    .toLowerCase()}`;
}

/**
 * Domain configuration for `'aircraft'`, `'vessel'` or `'satellite'`.
 * @param {string} domain
 */
export function nearbyDomainSpec(domain) {
  return NEARBY_DOMAINS[domain] ?? NEARBY_DOMAINS.aircraft;
}

/**
 * Clamp a radius index onto a domain's ladder.
 * @param {string} domain
 * @param {number} [index]
 * @returns {number}
 */
export function clampNearbyRadiusIndex(domain, index) {
  const spec = nearbyDomainSpec(domain);
  if (!Number.isInteger(index)) return spec.defaultRadiusIndex;
  return Math.max(0, Math.min(spec.radiiM.length - 1, index));
}

/**
 * Search radius in metres for a domain and ladder index.
 * @param {string} domain
 * @param {number} [index]
 * @returns {number}
 */
export function nearbyRadiusM(domain, index) {
  const spec = nearbyDomainSpec(domain);
  return spec.radiiM[clampNearbyRadiusIndex(domain, index)];
}

/**
 * Next ladder index when cycling the radius pill (wraps around).
 * @param {string} domain
 * @param {number} index
 * @returns {number}
 */
export function nextNearbyRadiusIndex(domain, index) {
  const spec = nearbyDomainSpec(domain);
  const current = clampNearbyRadiusIndex(domain, index);
  return (current + 1) % spec.radiiM.length;
}

/**
 * Whether a wider radius rung exists above `index` in `domain`.
 * @param {string} domain
 * @param {number} index
 * @returns {boolean}
 */
export function hasWiderNearbyRadius(domain, index) {
  const spec = nearbyDomainSpec(domain);
  return clampNearbyRadiusIndex(domain, index) < spec.radiiM.length - 1;
}

/**
 * The next wider radius in metres above `index`, or null at the top rung.
 * @param {string} domain
 * @param {number} index
 * @returns {number|null}
 */
export function nextWiderNearbyRadiusM(domain, index) {
  const spec = nearbyDomainSpec(domain);
  const current = clampNearbyRadiusIndex(domain, index);
  return current < spec.radiiM.length - 1 ? spec.radiiM[current + 1] : null;
}

/** Normalize an incoming candidate or anchor into a ring member object. */
function normalizeMember(entry, misses = 0) {
  const layerId = String(entry.layerId || '');
  const id = String(entry.id ?? '');
  const key = entry.key || nearbyMemberKey(layerId, id);
  return {
    ...entry,
    key,
    layerId,
    id,
    label: String(entry.label || id),
    distanceM: Number.isFinite(entry.distanceM) ? entry.distanceM : 0,
    misses,
  };
}

/** Deterministic nearest-first comparator. */
function byDistanceThenKey(a, b) {
  const diff = a.distanceM - b.distanceM;
  if (diff !== 0) return diff;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Whether `distanceM` falls within `radiusM` (handles `Infinity`). */
function withinRadius(distanceM, radiusM) {
  if (!Number.isFinite(distanceM) || distanceM < 0) return false;
  return radiusM === Infinity || distanceM <= radiusM;
}

/**
 * Build an anchor-centered nearby ring. `members[0]` is always the anchor,
 * followed by up to `maxNeighbors` unique candidates within the selected
 * radius sorted nearest-first. Cursor starts at 0.
 *
 * @param {object} params
 * @param {'aircraft'|'vessel'|'satellite'} params.domain
 * @param {object} params.anchor `{ layerId, id, label, position?, latitude?, longitude? }`
 * @param {Array<object>} [params.candidates]
 * @param {number} [params.radiusIndex]
 * @param {number} [params.maxNeighbors]
 */
export function buildNearbyRing({
  domain,
  anchor,
  candidates = [],
  radiusIndex,
  maxNeighbors,
  layerFilter = null,
}) {
  const spec = nearbyDomainSpec(domain);
  const clampedIndex = clampNearbyRadiusIndex(domain, radiusIndex);
  const radiusM = spec.radiiM[clampedIndex];
  const cap =
    Number.isInteger(maxNeighbors) && maxNeighbors >= 0
      ? maxNeighbors
      : spec.maxNeighbors;
  const activeLayerFilter = layerFilter || null;

  const anchorMember = normalizeMember({ ...anchor, distanceM: 0 }, 0);
  const seen = new Set([anchorMember.key]);
  const neighbors = [];

  for (const raw of candidates || []) {
    if (!raw || raw.id === null || raw.id === undefined || raw.id === '')
      continue;
    // Reject non-finite or negative distances before normalization so NaN can
    // never be coerced into a 0 m neighbour.
    if (!withinRadius(raw.distanceM, radiusM)) continue;
    const member = normalizeMember(raw, 0);
    if (seen.has(member.key)) continue;
    if (activeLayerFilter && member.layerId !== activeLayerFilter) continue;
    seen.add(member.key);
    neighbors.push(member);
  }

  neighbors.sort(byDistanceThenKey);
  const members = [anchorMember, ...neighbors.slice(0, cap)];

  return {
    domain,
    layerFilter: activeLayerFilter,
    anchorKey: anchorMember.key,
    anchorLayerId: anchorMember.layerId,
    anchorId: anchorMember.id,
    anchorLabel: anchorMember.label,
    anchorSatelliteClass:
      anchorMember.satelliteClass ?? anchor.satelliteClass ?? null,
    anchorPosition: anchor.position ? { ...anchor.position } : null,
    radiusIndex: clampedIndex,
    radiusM,
    maxNeighbors: cap,
    members,
    cursor: 0,
  };
}

/**
 * Sticky 1 Hz refresh of an existing ring around the anchor's live (or last
 * known) position:
 * - Existing in-range members keep their slots and refresh live fields.
 * - A non-ridden member drops immediately past `1.1 * radiusM` or after
 *   `NEARBY_DROP_MISSES` (2) consecutive refreshes missing from `candidates`.
 * - The ridden member is never dropped.
 * - New entrants within `radiusM` append nearest-first up to the neighbour cap.
 * - If a member ahead of `cursor` drops, `cursor` decrements so the ridden
 *   entity keeps its slot.
 *
 * @param {object} ring Existing ring state.
 * @param {object} params
 * @param {object|null} [params.anchorPosition] Live anchor position, or null to keep last known.
 * @param {Array<object>} [params.candidates] Candidates measured from the anchor.
 * @param {string|null} [params.riddenKey] Key of the currently ridden member.
 */
export function refreshNearbyRing(
  ring,
  { anchorPosition = null, candidates = [], riddenKey = null } = {},
) {
  const radiusM = ring.radiusM;
  const evictRadiusM = Number.isFinite(radiusM)
    ? radiusM * NEARBY_EVICT_FACTOR
    : Infinity;
  const maxMembers =
    1 + (ring.maxNeighbors ?? nearbyDomainSpec(ring.domain).maxNeighbors);
  const activeRiddenKey =
    riddenKey || ring.members[ring.cursor]?.key || ring.anchorKey;

  const activeLayerFilter = ring.layerFilter || null;
  const byKey = new Map();
  for (const raw of candidates || []) {
    if (!raw || raw.id === null || raw.id === undefined || raw.id === '')
      continue;
    const key = raw.key || nearbyMemberKey(raw.layerId, raw.id);
    const hasValidDistance =
      Number.isFinite(raw.distanceM) && raw.distanceM >= 0;
    if (key !== activeRiddenKey && !hasValidDistance) continue;
    const normalized = normalizeMember(raw, 0);
    if (!hasValidDistance) normalized.distanceM = null;
    const prev = byKey.get(normalized.key);
    const prevValid =
      prev && Number.isFinite(prev.distanceM) && prev.distanceM >= 0;
    if (
      !prev ||
      (hasValidDistance &&
        (!prevValid || normalized.distanceM < prev.distanceM))
    ) {
      byKey.set(normalized.key, normalized);
    }
  }

  const kept = [];
  const keptKeys = new Set();
  let nextCursor = ring.cursor;

  for (let i = 0; i < ring.members.length; i += 1) {
    const member = ring.members[i];
    const isRidden = member.key === activeRiddenKey;
    const fresh = byKey.get(member.key);

    if (isRidden) {
      if (fresh) {
        const nextDistanceM =
          Number.isFinite(fresh.distanceM) && fresh.distanceM >= 0
            ? fresh.distanceM
            : member.distanceM;
        kept.push({ ...member, ...fresh, distanceM: nextDistanceM, misses: 0 });
      } else {
        kept.push({ ...member, misses: 0 });
      }
      keptKeys.add(member.key);
      continue;
    }

    if (fresh) {
      if (withinRadius(fresh.distanceM, evictRadiusM)) {
        kept.push({ ...member, ...fresh, misses: 0 });
        keptKeys.add(member.key);
      } else if (i < ring.cursor) {
        nextCursor -= 1;
      }
      continue;
    }

    const nextMisses = (member.misses || 0) + 1;
    if (nextMisses < NEARBY_DROP_MISSES) {
      kept.push({ ...member, misses: nextMisses });
      keptKeys.add(member.key);
    } else if (i < ring.cursor) {
      nextCursor -= 1;
    }
  }

  // Append new entrants strictly within radiusM, nearest-first.
  if (kept.length < maxMembers) {
    const entrants = [];
    for (const candidate of byKey.values()) {
      if (keptKeys.has(candidate.key)) continue;
      if (activeLayerFilter && candidate.layerId !== activeLayerFilter)
        continue;
      if (!withinRadius(candidate.distanceM, radiusM)) continue;
      entrants.push(candidate);
    }
    entrants.sort(byDistanceThenKey);
    const slots = maxMembers - kept.length;
    for (const entrant of entrants.slice(0, slots)) {
      kept.push({ ...entrant, misses: 0 });
      keptKeys.add(entrant.key);
    }
  }

  // Re-verify cursor aligns with the ridden member if present.
  const riddenIndex = kept.findIndex((m) => m.key === activeRiddenKey);
  if (riddenIndex >= 0) nextCursor = riddenIndex;
  else nextCursor = Math.max(0, Math.min(kept.length - 1, nextCursor));

  return {
    ...ring,
    anchorPosition: anchorPosition
      ? { ...anchorPosition }
      : ring.anchorPosition,
    members: kept,
    cursor: nextCursor,
  };
}

/**
 * Preview the member that stepping by `steps` (+1/+2/+3 forward or -1/-2/...
 * backward) will ride, without mutating the ring. Returns null when the ring
 * has fewer than `Math.abs(steps)` other matching members.
 * @param {object} ring
 * @param {number} [steps=1] Signed step count (+1 for Next, +2 for 2nd up, -1 for Prev).
 * @param {(member: object) => boolean} [filter]
 * @returns {{member: object, index: number}|null}
 */
export function previewNearbyStep(ring, steps = 1, filter = null) {
  const n = ring?.members?.length ?? 0;
  if (n <= 1) return null;
  const targetRank = Math.max(1, Math.trunc(Math.abs(steps)) || 1);
  const dir = steps < 0 ? -1 : 1;
  let seen = 0;
  for (let offset = 1; offset < n; offset += 1) {
    const index = (ring.cursor + offset * dir + n) % n;
    const member = ring.members[index];
    if (!filter || filter(member)) {
      seen += 1;
      if (seen === targetRank) return { member, index };
    }
  }
  return null;
}

/**
 * Step the ring by `direction` (+1 for Next, -1 for Prev). Calls `tryRide` on
 * each candidate; a member whose ride call fails is dropped and stepping
 * continues for at most `n` attempts. Members rejected by `filter` are skipped
 * without being dropped.
 *
 * @param {object} ring
 * @param {number} direction Negative for Previous, positive for Next.
 * @param {object} options
 * @param {(member: object) => boolean} options.tryRide
 * @param {(member: object) => boolean} [options.filter]
 * @returns {{ok: boolean, member: object|null, ring: object}}
 */
export function stepNearbyRing(ring, direction, { tryRide, filter = null }) {
  const dir = direction < 0 ? -1 : 1;
  const members = [...ring.members];
  let cursor = ring.cursor;
  if (members.length <= 1) {
    return { ok: false, member: null, ring };
  }

  const riddenKey = members[cursor]?.key;
  const skippedKeys = new Set(riddenKey ? [riddenKey] : []);
  const maxTries = members.length;
  let probe = cursor;

  for (
    let attempt = 0;
    attempt < maxTries && members.length > 1;
    attempt += 1
  ) {
    probe = (probe + dir + members.length) % members.length;
    const candidate = members[probe];
    if (!candidate || skippedKeys.has(candidate.key)) break;

    if (filter && !filter(candidate)) {
      skippedKeys.add(candidate.key);
      continue;
    }

    if (tryRide(candidate)) {
      return {
        ok: true,
        member: candidate,
        ring: {
          ...ring,
          members,
          cursor: probe,
        },
      };
    }

    // Ride failed: drop this member from the ring and continue stepping.
    members.splice(probe, 1);
    if (probe < cursor) cursor -= 1;
    if (members.length <= 1) break;
    if (dir > 0) {
      probe = (probe - 1 + members.length) % members.length;
    }
  }

  return {
    ok: false,
    member: null,
    ring: {
      ...ring,
      members,
      cursor: Math.max(0, Math.min(members.length - 1, cursor)),
    },
  };
}

/**
 * Walk up the domain radius ladder from `ring.radiusIndex + 1` until a rung
 * has a rideable neighbour, adopt that radius and ride the nearest neighbour.
 * If no neighbour is found at any wider rung, adopts the top rung so Next
 * disables cleanly.
 *
 * @param {object} params
 * @param {object} params.ring
 * @param {object} params.anchor
 * @param {(radiusM: number, radiusIndex: number) => Array<object>} params.candidatesAtRadius
 * @param {(member: object) => boolean} params.tryRide
 * @param {(member: object) => boolean} [params.filter]
 * @returns {{ok: boolean, widened: boolean, radiusIndex: number, member: object|null, ring: object}}
 */
export function widenNearbyRing({
  ring,
  anchor,
  candidatesAtRadius,
  tryRide,
  filter = null,
}) {
  const spec = nearbyDomainSpec(ring.domain);
  const start = clampNearbyRadiusIndex(ring.domain, ring.radiusIndex);
  if (start >= spec.radiiM.length - 1) {
    return {
      ok: false,
      widened: false,
      radiusIndex: start,
      member: null,
      ring,
    };
  }

  let lastRing = ring;
  for (let idx = start + 1; idx < spec.radiiM.length; idx += 1) {
    const radiusM = spec.radiiM[idx];
    const candidates = candidatesAtRadius(radiusM, idx) || [];
    const built = buildNearbyRing({
      domain: ring.domain,
      anchor,
      candidates,
      radiusIndex: idx,
      maxNeighbors: ring.maxNeighbors,
      layerFilter: ring.layerFilter ?? null,
    });
    lastRing = built;
    if (built.members.length > 1) {
      const stepped = stepNearbyRing(built, 1, { tryRide, filter });
      if (stepped.ok) {
        return {
          ok: true,
          widened: true,
          radiusIndex: idx,
          member: stepped.member,
          ring: stepped.ring,
        };
      }
      lastRing = stepped.ring;
    }
  }

  return {
    ok: false,
    widened: true,
    radiusIndex: lastRing.radiusIndex,
    member: null,
    ring: lastRing,
  };
}

/**
 * Jump to a target entity (e.g. from Live Signals or double-click):
 * - If the target is already a member of `ring`, move `cursor` to its slot.
 * - Otherwise, rebuild the ring centered on `target` at the current radius.
 *
 * @param {object} ring
 * @param {object} target `{ layerId, id, label, position?, ... }`
 * @param {() => Array<object>} [queryCandidates] Called only if rebuilding.
 * @returns {{rebuilt: boolean, ring: object}}
 */
export function jumpNearbyRing(ring, target, queryCandidates = () => []) {
  const key = target.key || nearbyMemberKey(target.layerId, target.id);
  const existingIndex = ring.members.findIndex((m) => m.key === key);
  if (existingIndex >= 0) {
    const updated = [...ring.members];
    updated[existingIndex] = {
      ...updated[existingIndex],
      ...normalizeMember(target, 0),
      distanceM: updated[existingIndex].distanceM,
    };
    return {
      rebuilt: false,
      ring: {
        ...ring,
        members: updated,
        cursor: existingIndex,
      },
    };
  }

  return {
    rebuilt: true,
    ring: buildNearbyRing({
      domain: ring.domain,
      anchor: target,
      candidates: queryCandidates() || [],
      radiusIndex: ring.radiusIndex,
      maxNeighbors: ring.maxNeighbors,
      layerFilter: ring.layerFilter ?? null,
    }),
  };
}
