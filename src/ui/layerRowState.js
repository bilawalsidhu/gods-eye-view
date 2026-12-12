import { getLocale, msg, t } from '../i18n/index.js';
import { layerFeedState } from '../data/feedState.js';

// Feed-state values are machine ids (QA hooks, CSS feed-* classes); only the
// label translates.
export const FEED_STATE_LABEL_KEYS = Object.freeze({
  nominal: msg('ON'),
  loading: msg('LOADING'),
  degraded: msg('DEGRADED'),
  stale: msg('STALE'),
  partial: msg('PARTIAL'),
  fallback: msg('FALLBACK'),
  unavailable: msg('UNAVAILABLE'),
});

export function inspectorFeedLabel(tone) {
  if (tone === 'nominal') return t('Live');
  if (tone === 'loading') return t('Loading');
  if (tone === 'stale') return t('Stale');
  const locale = getLocale();
  const label = t(FEED_STATE_LABEL_KEYS[tone]).toLocaleLowerCase(locale);
  return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
}

/** Why Flights lists no aircraft, as a feed tone: 'unavailable', 'loading' (also before its first update), 'stale' or 'degraded'; '' when none is near. */
export function flightsFeedTone({ readFailed, loading, tone, updatedAt }) {
  if (readFailed || tone === 'unavailable') return 'unavailable';
  if (loading || tone === 'loading' || updatedAt === null) return 'loading';
  if (tone === 'stale' || tone === 'degraded') return tone;
  return '';
}

/**
 * Why Flights lists no aircraft, when its feed says so: Unavailable, Loading
 * (also before its first update), or Stale or Degraded; '' when the feed is
 * fine and the answer is that none is near.
 */
export function flightsFeedStatus(tile) {
  const tone = flightsFeedTone(tile);
  return tone ? inspectorFeedLabel(tone) : '';
}

export const CONTEXT_EXEMPT = Object.freeze(['radio', 'directions']);
export const MISSIONS_LAYER = 'rocket-launches';

export function inspectorLayerRows(rows) {
  return rows.filter((row) => row.enabled && !CONTEXT_EXEMPT.includes(row.id));
}

export function shownApart(id, missionsEnabled) {
  return missionsEnabled && id === MISSIONS_LAYER;
}

export function inspectorHasLayers(rows, missionsEnabled) {
  return (
    missionsEnabled ||
    rows.some((row) => row.enabled && row.id !== 'directions')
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
