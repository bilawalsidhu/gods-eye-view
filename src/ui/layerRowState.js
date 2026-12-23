import { formatNumber, getLocale, msg, t } from '../i18n/index.js';
import { layerFeedState } from '../data/feedState.js';
import { updatedAgoText } from './dataAge.js';
import { layerDataAgeMs, layerDataTime } from '../time/ageUnit.js';

// Feed-state values are machine ids (QA hooks, CSS feed-* classes); only the
// label translates. A layer whose data stopped updating ('stale') shows its
// age instead (`staleAgeMs`); CACHED only stands in when that is not known.
export const FEED_STATE_LABEL_KEYS = Object.freeze({
  nominal: msg('ON'),
  loading: msg('LOADING'),
  degraded: msg('DEGRADED'),
  stale: msg('CACHED'),
  partial: msg('PARTIAL'),
  fallback: msg('FALLBACK'),
  unavailable: msg('UNAVAILABLE'),
});

/**
 * How old a layer's data is, by the one rule every surface uses
 * (`layerDataAgeMs`). Null when the layer gives no time.
 * @param {object|null} stats Layer getStats() result.
 * @param {number} [now] Wall clock, ms.
 * @returns {number|null}
 */
export function staleAgeMs(stats, now = Date.now()) {
  return layerDataAgeMs(stats, now);
}

/**
 * A feed tone in a sentence's words: Live, Loading, Degraded… Data that
 * stopped updating says when it was last updated: from `dataAt` (the time
 * presentLayerRow gives, by the shared rule) or else `updatedAt`, to `atMs`,
 * else `now`. Without one it reads Cached.
 * @param {string} tone Feed state.
 * @param {{dataAt?: number|null, updatedAt?: number|null, atMs?: number|null}} [times]
 * @param {number} [now]
 * @returns {string}
 */
export function inspectorFeedLabel(tone, times = {}, now = Date.now()) {
  if (tone === 'nominal') return t('Live');
  if (tone === 'loading') return t('Loading');
  if (tone === 'stale') {
    const age = layerDataAgeMs(
      {
        dataAt:
          times && Object.hasOwn(times, 'dataAt')
            ? times.dataAt
            : times?.updatedAt,
        atMs: times?.atMs,
      },
      now,
    );
    return age === null ? t('Cached') : updatedAgoText(age);
  }
  const locale = getLocale();
  const label = t(FEED_STATE_LABEL_KEYS[tone]).toLocaleLowerCase(locale);
  return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
}

/** Why Flights lists no aircraft, as a feed tone: 'unavailable', 'loading' (also before its first update), 'stale' (its data stopped updating) or 'degraded'; '' when none is near. */
export function flightsFeedTone({ readFailed, loading, tone, updatedAt }) {
  if (readFailed || tone === 'unavailable') return 'unavailable';
  if (loading || tone === 'loading' || updatedAt === null) return 'loading';
  if (tone === 'stale' || tone === 'degraded') return tone;
  return '';
}

/**
 * Why Flights lists no aircraft, when its feed says so: Unavailable, Loading
 * (also before its first update), when its data was last updated, or
 * Degraded; '' when the feed is fine and the answer is that none is near.
 */
export function flightsFeedStatus(tile, now = Date.now()) {
  const tone = flightsFeedTone(tile);
  return tone ? inspectorFeedLabel(tone, tile, now) : '';
}

export const CONTEXT_EXEMPT = Object.freeze(['radio', 'directions']);
export const MISSIONS_LAYER = 'rocket-launches';

/** A layer counts as on while its first load is still in progress. */
export const rowOn = (row) => row.enabled || row.lifecycleState === 'enabling';

export function inspectorLayerRows(rows) {
  return rows.filter((row) => rowOn(row) && !CONTEXT_EXEMPT.includes(row.id));
}

export function shownApart(id, missionsEnabled) {
  return missionsEnabled && id === MISSIONS_LAYER;
}

export function inspectorHasLayers(rows, missionsEnabled) {
  return (
    missionsEnabled || rows.some((row) => rowOn(row) && row.id !== 'directions')
  );
}

/** Point weather reads one spot: shown off the globe at Regional band and closer, or in a camera's card. */
export function showsPointWeather(scopeTier, inlineCamera = false) {
  return !scopeTier?.globe && ((scopeTier?.band ?? 0) >= 3 || inlineCamera);
}

export function presentLayerRow(row) {
  const stats = row.stats || {};
  // A refresh of a layer holding items keeps its feed state and total.
  const tone = layerFeedState(
    stats.loading && stats.count ? { ...stats, loading: false } : stats,
  );
  return {
    id: row.id,
    tone,
    total:
      Number.isFinite(stats.count) && !(stats.loading && !stats.count)
        ? stats.count
        : null,
    updatedAt: Number.isFinite(stats.lastUpdate) ? stats.lastUpdate : null,
    // When the data is from, by the rule every surface ages it by.
    dataAt: layerDataTime(stats),
    // The time ages count from: the layer's world time, else the wall clock.
    atMs: Number.isFinite(stats.atMs) ? stats.atMs : null,
  };
}

// At globe view each layer's block splits its count by kind (airliners,
// military, cargo; tankers, fishing), as a bar with its leading kinds named
// under it. Vessels show their filter categories, the same groups and counts
// as their chips.
const BAR_SPLITS = ['Category', 'Type', 'Class', 'Magnitude', 'Mode'];
export function splitBar(found, minimumParts = 2) {
  if (!found?.total) return null;
  const split =
    BAR_SPLITS.map((title) =>
      found.splits.find((one) => one.title === title),
    ).find(Boolean) || found.splits[0];
  if (!split?.parts?.length || split.parts.length < minimumParts) return null;
  const total = split.parts.reduce((sum, part) => sum + part.count, 0);
  // A folded tail ("Other" without a category context) is the grey part;
  // every other part takes the next colour (entity-card.css has 0–6).
  let colour = 0;
  return {
    total,
    parts: split.parts.map((part) => ({
      label: part.label,
      context: part.context,
      count: part.count,
      share: part.count / total,
      tone: part.label === 'Other' && !part.context ? 'other' : colour++,
    })),
  };
}

export function layerKindOf(module) {
  if (
    typeof module?.getAnalystRecords === 'function' &&
    module.supportsAnalystRecords !== false
  )
    return 'items';
  return typeof module?.getValueAt === 'function' ? 'field' : 'overlay';
}

/** A feed in trouble: neither live nor still loading. */
export const feedTroubled = (tone) =>
  Boolean(tone) && !['nominal', 'loading'].includes(tone);

/**
 * A live cap whose own total is confirmed worldwide. A summary from another
 * poll never stands in for that total.
 */
export const canPairWorldwide = (stats) =>
  stats?.totalCountWorldwide === true &&
  stats.totalCount > 0 &&
  stats.loadedCountArea == null &&
  !Number.isFinite(stats.atMs) &&
  !Number.isFinite(stats.appliedAtMs);

/**
 * The count shown by a capped layer when the total is larger. Returns null
 * for an initial load or an error. Only an explicit filtered count can
 * report zero. A refresh keeps the last shown count.
 * @param {{count?: number, acceptedRowCount?: number, cappedShownCount?: number, capped?: boolean,
 *   loading?: boolean, error?: unknown}|null|undefined} stats
 * @param {number|null|undefined} total
 * @returns {number|null}
 */
export function cappedShown(stats, total) {
  if (stats?.error) return null;
  // Category filters can hide every contact in an already loaded snapshot.
  if (stats?.loading && !(stats.count > 0 || stats.acceptedRowCount > 0))
    return null;
  const shown = stats?.cappedShownCount ?? stats?.count;
  return stats?.capped === true &&
    (shown > 0 || stats.cappedShownCount === 0) &&
    Number.isFinite(total) &&
    total > shown
    ? shown
    : null;
}

/** A capped count in the current locale's compact notation. */
export function shortCount(n) {
  return formatNumber(n, { notation: 'compact', maximumFractionDigits: 1 });
}

/** Keep both numbers exact when compact rounding hides their difference. */
export function formatCappedCounts(shown, total) {
  const compactShown = shortCount(shown);
  const compactTotal = shortCount(total);
  return compactShown === compactTotal
    ? { shown: formatNumber(shown), total: formatNumber(total) }
    : { shown: compactShown, total: compactTotal };
}
