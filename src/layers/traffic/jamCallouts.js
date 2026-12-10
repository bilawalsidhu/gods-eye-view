/**
 * @file Corridor-anchored `JAM` callout clustering with spatial & temporal hysteresis.
 *
 * Replaces ephemeral per-vehicle `JAM XX%` labels (which popped and swapped
 * even at static camera rest as dots moved and recycled) with stable,
 * corridor-anchored callouts rebuilt ONLY on road/flow updates — never per frame.
 *
 * @module layers/traffic/jamCallouts
 */

import { trafficTierBudget } from './policy.js';

export const JAM_ENTER_LEVEL = 0.5;
export const JAM_EXIT_LEVEL = 0.6;
export const JAM_MIN_LENGTH_M = 120;
export const JAM_MIN_DWELL_MS = 10000;
export const JAM_HOLD_MISSING_MS = 6000;
export const JAM_ANCHOR_SWITCH_RATIO = 1.5;
export const JAM_TEXT_UPDATE_MS = 10000;
export const JAM_DEDUPE_CELL_FRAC = 0.6;

const METERS_PER_DEG_LAT = 111319.49;

/** Altitude-stepped spatial clustering grid size in metres (~0.28 × altitude). */
export function jamCellSizeForAltitude(altitude) {
  const alt = Number.isFinite(altitude) && altitude > 0 ? altitude : 800;
  const target = alt * 0.28;
  if (target <= 225) return 150;
  if (target <= 450) return 300;
  if (target <= 900) return 600;
  return 1200;
}

/** Round TomTom flow level (0..1) to nearest 5% label integer (0..100). */
export function roundFlowPct5(level) {
  if (!Number.isFinite(level)) return 0;
  const clamped = Math.max(0, Math.min(1, level));
  return Math.round(clamped * 20) * 5;
}

function roadMidpointCoord(road) {
  const coords = road?.coords;
  if (Array.isArray(coords) && coords.length) {
    return coords[Math.floor(coords.length / 2)];
  }
  return null;
}

function roadMidpointEcef(road) {
  const wps = road?.waypoints;
  if (Array.isArray(wps) && wps.length) {
    const p = wps[Math.floor(wps.length / 2)];
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  }
  return null;
}

function projectMeters(lon, lat) {
  const cosLat = Math.max(0.1, Math.cos((Math.round(lat) * Math.PI) / 180));
  return {
    xM: lon * METERS_PER_DEG_LAT * cosLat,
    yM: lat * METERS_PER_DEG_LAT,
  };
}

function roadLengthM(road) {
  let len = 0;
  const dists = road?.segmentDist;
  if (dists) {
    for (let i = 0; i < dists.length; i++) len += dists[i];
  }
  return len;
}

/**
 * Pure stateful cluster tracker for corridor-anchored traffic JAM callouts.
 * Call `update(roads, altitude, now, cap)` on road/flow/altitude updates only.
 */
export function createJamCalloutTracker() {
  /** @type {Map<string, object>} */
  const clusters = new Map();
  let lastCellSize = 0;

  function clear() {
    clusters.clear();
    lastCellSize = 0;
  }

  function update(roads, altitude, now = Date.now(), cap = 6) {
    const cellSize = jamCellSizeForAltitude(altitude);
    // Reset stale grid cells if the altitude band changed cleanly.
    if (lastCellSize && lastCellSize !== cellSize) {
      clusters.clear();
    }
    lastCellSize = cellSize;

    // 1. Deduplicate two-way roads sharing one waypoints array (keep worst level).
    const deduped = new Map();
    for (let i = 0; i < roads.length; i++) {
      const road = roads[i];
      const flow = road?.flow;
      if (!flow || flow.closure || !Number.isFinite(flow.level)) continue;
      if (flow.level >= JAM_EXIT_LEVEL) continue;
      const key = road.waypoints || road;
      const prev = deduped.get(key);
      if (prev) {
        if (flow.level < prev.level) {
          prev.level = flow.level;
          prev.road = road;
        }
        continue;
      }
      const len = roadLengthM(road);
      if (len <= 0) continue;
      const coord = roadMidpointCoord(road);
      const pos = roadMidpointEcef(road);
      if (!pos) continue;
      let xM;
      let yM;
      if (coord) {
        ({ xM, yM } = projectMeters(coord[0], coord[1]));
      } else {
        // Synthetic unit-test roads without lon/lat coords fall back to ECEF x/y.
        xM = pos.x;
        yM = pos.y;
      }
      deduped.set(key, {
        road,
        roadKey: road.key || `r:${Math.round(xM)}:${Math.round(yM)}`,
        level: flow.level,
        len,
        pos,
        xM,
        yM,
      });
    }

    // 2. Bucket into altitude-stepped spatial grid cells.
    const cellInputs = new Map();
    for (const item of deduped.values()) {
      const cx = Math.floor(item.xM / cellSize);
      const cy = Math.floor(item.yM / cellSize);
      const id = `jam:${cellSize}:${cx}:${cy}`;
      let agg = cellInputs.get(id);
      if (!agg) {
        agg = {
          id,
          totalLen: 0,
          enterLen: 0,
          worstLevel: 1,
          weightedLevelSum: 0,
          longest: null,
          byRoadKey: new Map(),
        };
        cellInputs.set(id, agg);
      }
      agg.totalLen += item.len;
      if (item.level <= JAM_ENTER_LEVEL) agg.enterLen += item.len;
      if (item.level < agg.worstLevel) agg.worstLevel = item.level;
      agg.weightedLevelSum += item.level * item.len;
      if (!agg.longest || item.len > agg.longest.len) agg.longest = item;
      agg.byRoadKey.set(item.roadKey, item);
    }

    // 3. Apply hysteresis, anchor stickiness, and text stability per cell.
    for (const [id, agg] of cellInputs) {
      const existing = clusters.get(id);
      const avgLevel =
        agg.totalLen > 0 ? agg.weightedLevelSum / agg.totalLen : agg.worstLevel;
      const pct5 = roundFlowPct5(avgLevel);

      if (!existing) {
        if (agg.worstLevel > JAM_ENTER_LEVEL || agg.enterLen < JAM_MIN_LENGTH_M)
          continue;
        clusters.set(id, {
          id,
          enteredAt: now,
          lastSeenAt: now,
          textChangedAt: now,
          shownPct: pct5,
          worstLevel: agg.worstLevel,
          totalLen: agg.totalLen,
          anchorRoadKey: agg.longest.roadKey,
          anchorLen: agg.longest.len,
          position: agg.longest.pos,
          xM: agg.longest.xM,
          yM: agg.longest.yM,
        });
        continue;
      }

      // Existing cluster stays active while below exit threshold & min length.
      if (agg.worstLevel < JAM_EXIT_LEVEL && agg.totalLen >= JAM_MIN_LENGTH_M) {
        existing.lastSeenAt = now;
        existing.worstLevel = agg.worstLevel;
        existing.totalLen = agg.totalLen;

        // Anchor stickiness: keep current road unless missing or superseded by >= 1.5x length.
        const currentAnchor = agg.byRoadKey.get(existing.anchorRoadKey);
        if (currentAnchor) {
          existing.anchorLen = currentAnchor.len;
          existing.position = currentAnchor.pos;
          existing.xM = currentAnchor.xM;
          existing.yM = currentAnchor.yM;
        }
        if (
          !currentAnchor ||
          agg.longest.len >= existing.anchorLen * JAM_ANCHOR_SWITCH_RATIO
        ) {
          existing.anchorRoadKey = agg.longest.roadKey;
          existing.anchorLen = agg.longest.len;
          existing.position = agg.longest.pos;
          existing.xM = agg.longest.xM;
          existing.yM = agg.longest.yM;
        }

        // Text stability: change at most once per 10 s on a >= 5% move.
        if (
          Math.abs(pct5 - existing.shownPct) >= 5 &&
          now - existing.textChangedAt >= JAM_TEXT_UPDATE_MS
        ) {
          existing.shownPct = pct5;
          existing.textChangedAt = now;
        }
      }
    }

    // 4. Retire expired clusters only after BOTH minimum dwell AND missing hold.
    for (const [id, cluster] of clusters) {
      const dwellDone = now - cluster.enteredAt >= JAM_MIN_DWELL_MS;
      const holdDone = now - cluster.lastSeenAt >= JAM_HOLD_MISSING_MS;
      if (dwellDone && holdDone) {
        clusters.delete(id);
      }
    }

    // 5. Sort by severity = length * (1 - level), dedupe within 0.6 cell, cap.
    const ranked = [...clusters.values()].sort((a, b) => {
      const sevA = a.totalLen * (1 - a.worstLevel);
      const sevB = b.totalLen * (1 - b.worstLevel);
      return sevB - sevA;
    });

    const minSep = cellSize * JAM_DEDUPE_CELL_FRAC;
    const minSepSq = minSep * minSep;
    const kept = [];
    for (let i = 0; i < ranked.length && kept.length < cap; i++) {
      const cand = ranked[i];
      let tooClose = false;
      for (let j = 0; j < kept.length; j++) {
        const dx = cand.xM - kept[j].xM;
        const dy = cand.yM - kept[j].yM;
        if (dx * dx + dy * dy < minSepSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) kept.push(cand);
    }

    return kept.map((c) => ({
      position: c.position,
      sourceId: c.id,
      id: 'JAM',
      metric: `${c.shownPct}%`,
      type: 'VEH',
      tier: 'veh_jam',
      salience: 2,
      depthTested: false,
      bracketShape: 'half',
      bracketHalfWidth: 8,
      bracketHalfHeight: 8,
      bracketAlpha: 0.92,
    }));
  }

  return { update, clear };
}

/** Layer-bound wrapper storing stabilized JAM callouts on `layerState._jamCallouts`. */
export function createJamCallouts({ state: layerState }) {
  const tracker = createJamCalloutTracker();
  layerState._jamTracker = tracker;

  function update(roads, altitude, now = Date.now()) {
    if (!layerState._liveMode || !roads?.length) {
      layerState._jamCallouts = [];
      return layerState._jamCallouts;
    }
    const cap = trafficTierBudget(layerState._qualityTier).jamCalloutCap || 6;
    layerState._jamCallouts = tracker.update(roads, altitude, now, cap);
    return layerState._jamCallouts;
  }

  function clear() {
    tracker.clear();
    layerState._jamCallouts = [];
  }

  return { update, clear };
}
