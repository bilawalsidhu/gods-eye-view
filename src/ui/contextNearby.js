/** Default rows on a page of a Context list. */
export const LIST_PAGE_SIZE = 5;

/**
 * Whether an item layer preserves its full load in `gevLastLoadedCounts.v2`,
 * records only complete counts anchored at `countLoadedAt`, prefers that load
 * over the worldwide summary while off, and bumps `entityCard` revisions on
 * completed loads.
 */
export const keepsFullLoad = (id) => id === 'satellites';

/** Whether the current snapshot describes a complete count. */
export function hasCompleteLoadedCount(stats) {
  return (
    (Number.isFinite(stats?.lastUpdate) || Number.isFinite(stats?.loadedAt)) &&
    !stats.countPending &&
    !stats.error &&
    !stats.stale &&
    !stats.partial &&
    !stats.sourceUnavailable
  );
}

/**
 * Read a complete, non-degraded full-load snapshot (`keepsFullLoad` layers),
 * or null when the load is partial, degraded, or lacks a finite count.
 */
export function completeFullLoadStats(stats) {
  if (
    !hasCompleteLoadedCount(stats) ||
    stats.degraded ||
    !Number.isFinite(stats?.count)
  )
    return null;
  const at = Number.isFinite(stats.lastUpdate)
    ? stats.lastUpdate
    : stats.loadedAt;
  const completedAt = Number.isFinite(stats.countCompletedAt)
    ? stats.countCompletedAt
    : at;
  return { count: stats.count, at, completedAt };
}

/**
 * Layers whose snapshot is worldwide when it reports no loadedCountArea.
 * Flights' regional ADS-B fallback is checked before this set (nearbyCountCoverage).
 */
export const WORLDWIDE_COUNT_LAYERS = new Set([
  'flights',
  'military',
  'satellites',
  'earthquakes',
  'weather-cyclones',
  'local-firms',
]);

/** Layers whose loaded data can certify a count around a place. */
export const countsNear = (id) =>
  WORLDWIDE_COUNT_LAYERS.has(id) || id === 'ais-live-vessels';
