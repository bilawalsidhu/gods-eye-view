import { t } from '../../i18n/index.js';
import {
  RAIL_CATEGORIES,
  getRegisteredRailFeed,
} from '../../data/railFeeds.js';
import {
  RAIL_CATEGORY_COLORS,
  RAIL_CATEGORY_LABELS,
  RAIL_SELECTED_OVERLAY_SOURCE_ID,
  formatRailRouteLabel,
  normalizeRailCategories,
} from './policy.js';
import {
  ACTIVATION_ENTER_ALTITUDE_M,
  FEED_STALE_AFTER_MS,
  aggregateTransitFeedHealth,
  vehicleReportTimeMs,
} from '../../data/transitPolicy.js';
import { stableSampleHash } from '../../data/detectionCohort.js';
import { toLonLatH } from '../../geo/ellipsoid.js';

/**
 * Category toggles, the layer row and the stats the panel reads.
 * @param {object} context
 * @returns {object}
 */
export function createControls({ state, parts }) {
  function notify() {
    state._panel?.invalidate();
  }

  /** Regions with at least one pollable feed, for the empty-coverage note. */
  function regionCount() {
    return new Set(parts.viewport.pollableFeeds().map((feed) => feed.region))
      .size;
  }

  /**
   * Trains per category for the legend, shown or not; a train two feeds
   * carry is one train (the copy dedupe.js hides is not counted).
   */
  function categoryCounts() {
    const counts = new Map();
    for (const entry of state._trains.values())
      if (entry.duplicate !== true)
        counts.set(entry.category, (counts.get(entry.category) || 0) + 1);
    return counts;
  }

  /**
   * Trains drawn per feed: those still held (a train missing from one poll
   * stays until MISSED_POLLS_TO_DROP) in a shown category, and not hidden as
   * another feed's copy. The feed status's own count is what the last poll
   * listed, which the loading and health rules need but the map does not
   * show, so the coverage line counts drawn trains, as the layer total does.
   */
  function drawnCounts() {
    const counts = new Map();
    for (const entry of state._trains.values())
      if (parts.rendering.categoryShown(entry))
        counts.set(entry.feedId, (counts.get(entry.feedId) || 0) + 1);
    return counts;
  }

  /** The coverage line: each active feed and its train count, aged when quiet. */
  function coverageLine(active, now) {
    const drawn = drawnCounts();
    return active
      .map((feed) => {
        const status = parts.ingestion.feedStatus(feed.id);
        const quiet =
          status.stale === true ||
          (Number.isFinite(status.upstreamAt) &&
            now - status.upstreamAt > FEED_STALE_AFTER_MS);
        const aged =
          quiet && Number.isFinite(status.upstreamAt)
            ? ` (${Math.round((now - status.upstreamAt) / 1000)}s old)`
            : '';
        return `${feed.name} ${drawn.get(feed.id) || 0}${aged}`;
      })
      .join(' · ');
  }

  const detectResult = [];
  const detectPool = [];

  const methods = {
    /** Coverage markers fly over a feed; only a train opens a card. */
    recordIdForPick(pickId) {
      return state._coverage?.feedOf(pickId) ? null : pickId;
    },

    /**
     * Detection-overlay seam: exposes visible drawn trains as pooled records
     * (`tier: 'transit_rail'`), keeping selection coordinated with the rail
     * selected card so it never double-labels.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = {}) {
      detectResult.length = 0;
      if (!state._enabled || state._trains.size === 0) return detectResult;
      const total = state._trains.size;
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : total;
      const threshold =
        maxCount >= total
          ? 0x100000000
          : Math.floor((0x100000000 * maxCount) / total);
      for (const entry of state._trains.values()) {
        if (entry.key === state._cockpitSubjectKey) continue;
        if (!parts.rendering.categoryShown(entry)) continue;
        const marker = entry.marker;
        if (!marker?.position) continue;
        if (marker.show === false && entry.modelOwnsVisual !== true) continue;
        const isSelected = entry.key === state._selectedKey;
        if (
          !isSelected &&
          threshold < 0x100000000 &&
          stableSampleHash('rail', entry.key) >= threshold
        ) {
          continue;
        }
        const record = entry.record || {};
        const rawLabel =
          (typeof record.label === 'string' && record.label.trim()) ||
          (typeof record.routeId === 'string' && record.routeId.trim()) ||
          (typeof record.id === 'string' && record.id.trim()) ||
          entry.key;
        if (entry._detRawLabel !== rawLabel) {
          entry._detRawLabel = rawLabel;
          entry._detLabel = formatRailRouteLabel(rawLabel);
        }
        const displayLabel = entry._detLabel;
        const speedMps = record.speedMps;
        const metric =
          Number.isFinite(speedMps) && speedMps > 0.5
            ? `${Math.round(speedMps * 3.6)} km/h`
            : RAIL_CATEGORY_LABELS[entry.category]
              ? String(RAIL_CATEGORY_LABELS[entry.category]).toUpperCase()
              : '';
        const slot = detectResult.length;
        let obj = detectPool[slot];
        if (!obj) {
          obj = {
            sourceId: '',
            position: null,
            id: '',
            metric: '',
            type: 'VEH',
            tier: 'transit_rail',
            bracketHalfWidth: 11,
            bracketHalfHeight: 11,
            skipLabel: false,
            cardSourceId: RAIL_SELECTED_OVERLAY_SOURCE_ID,
            cardEntryId: '',
          };
          detectPool[slot] = obj;
        }
        obj.sourceId = entry.key;
        obj.position = marker.position;
        obj.id = displayLabel;
        obj.metric = metric;
        obj.type = 'VEH';
        obj.tier = 'transit_rail';
        obj.bracketHalfWidth =
          marker.width > 0 ? Math.ceil(marker.width / 2) + 2 : 11;
        obj.bracketHalfHeight =
          marker.height > 0 ? Math.ceil(marker.height / 2) + 2 : 11;
        obj.skipLabel = isSelected;
        obj.cardSourceId = RAIL_SELECTED_OVERLAY_SOURCE_ID;
        obj.cardEntryId = entry.key;
        detectResult.push(obj);
        if (detectResult.length >= maxCount) break;
      }
      return detectResult;
    },

    /** The category toggles, for share links and restoration. */
    getParams() {
      return { ...state._categories };
    },
    /** Show or hide categories; unknown keys and non-booleans change nothing. */
    setParams(params = {}) {
      const next = normalizeRailCategories(params, state._categories);
      if (RAIL_CATEGORIES.every((key) => next[key] === state._categories[key]))
        return true;
      state._categories = next;
      const selected = state._trains.get(state._selectedKey);
      // A held train keeps the selection until its view lets it go
      // (cockpitSubject.js).
      if (
        selected &&
        next[selected.category] === false &&
        selected.key !== state._cockpitSubjectKey
      )
        parts.selection.clearSelection();
      parts.rendering.applyCategoryVisibility();
      state._revision += 1;
      notify();
      return true;
    },
    /** One chip per category, with the colour and live count as the legend. */
    getRowControls() {
      const counts = categoryCounts();
      const chips = RAIL_CATEGORIES.map((category) => {
        const on = state._categories[category] !== false;
        const label = t(RAIL_CATEGORY_LABELS[category]);
        return {
          id: `rail-${category}`,
          label: label.toUpperCase(),
          title: on
            ? t('Hide {category}', { category: label })
            : t('Show {category}', { category: label }),
          active: on,
          busy: false,
          disabled: false,
          state: on ? 'active' : 'idle',
          params: { [category]: !on },
        };
      });
      const legend = RAIL_CATEGORIES.filter((category) =>
        counts.has(category),
      ).map((category) => ({
        label: t(RAIL_CATEGORY_LABELS[category]),
        color: RAIL_CATEGORY_COLORS[category],
        count: counts.get(category),
      }));
      return { chips, legend };
    },
    /**
     * The trains the layer holds, as plain records for the analyst and the
     * Context panel: one per train the map counts (a shown category, not
     * another feed's copy). Its position is where the operator last reported
     * it, not the playback point the icon glides along. [] while off.
     * @param {number} [maxCount]
     * @returns {Array<object>}
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!state._enabled) return [];
      const num = (value) => (Number.isFinite(value) ? value : null);
      const word = (value) =>
        typeof value === 'string' && value.trim() ? value.trim() : null;
      const result = [];
      for (const entry of state._trains.values()) {
        if (result.length >= maxCount) break;
        if (!parts.rendering.categoryShown(entry)) continue;
        const record = entry.record || {};
        if (!Number.isFinite(record.lat) || !Number.isFinite(record.lon))
          continue;
        const feed =
          state._activeFeeds.get(entry.feedId) ||
          getRegisteredRailFeed(entry.feedId) ||
          null;
        result.push({
          // The layer's own key: a train number repeats across operators.
          id: entry.key,
          name: word(record.label) || word(record.id) || null,
          route: word(record.routeId),
          headsign: word(record.headsign),
          category: entry.category || null,
          mode: entry.railMode || null,
          lat: record.lat,
          lon: record.lon,
          speedMps: num(record.speedMps),
          courseDeg: num(entry.courseDeg ?? record.bearing),
          operator: feed?.name || null,
          region: feed?.region || null,
          positionSource: word(record.positionSource),
          observedMs: vehicleReportTimeMs(record, entry.fetchedAt),
        });
      }
      return result;
    },
    /**
     * Where a train is drawn now: on its line, behind its last report. Null
     * when it is gone or its category is hidden.
     * @param {string} key The layer's own train key, which a pick carries.
     * @returns {{lat: number, lon: number}|null}
     */
    drawnPlaceOf(key) {
      const entry = state._trains.get(key);
      if (!entry?.marker || !parts.rendering.categoryShown(entry)) return null;
      const place = toLonLatH(entry.marker.position);
      return place && { lat: place.lat, lon: place.lon };
    },
    getStats() {
      const active = [...state._activeFeeds.values()];
      const statuses = active.map((feed) =>
        parts.ingestion.feedStatus(feed.id),
      );
      const now = Date.now();
      const health = aggregateTransitFeedHealth(statuses, now);
      let count = 0;
      for (const entry of state._trains.values())
        if (parts.rendering.categoryShown(entry)) count += 1;
      // New trains the layer's cap left out of the last polls
      // (MAX_TRAINS_TOTAL): the map shows part of what the feeds list.
      const capped = statuses.reduce(
        (sum, status) => sum + (status.capped || 0),
        0,
      );
      if (state._enabled && active.length === 0) {
        // English: the row's prompt and the analyst's empty note, both shown
        // through translateStatusMessage (ui/statusText.js), as Transit's.
        const note = state._altitudeGateOpen
          ? `No feed here yet · ${regionCount()} regions available`
          : `Fly below ${Math.round(ACTIVATION_ENTER_ALTITUDE_M / 1000).toLocaleString('en-US')} km to a covered region`;
        return {
          count: 0,
          lastUpdate: state._lastUpdate,
          error: null,
          source: 'GTFS-RT',
          status: 'zoom-in',
          statusMessage: note,
          coverage: note,
        };
      }
      return {
        count,
        lastUpdate: state._lastUpdate,
        error: count === 0 ? health.error : null,
        ...(count === 0 && Number.isFinite(health.retryInSec)
          ? { retryInSec: health.retryInSec }
          : {}),
        degraded: count > 0 && health.degraded,
        loading: health.loading && count === 0,
        loadingLabel:
          // i18n-ignore: English data, translated on display (ui/statusText.js)
          health.loading && count === 0
            ? `Loading ${active.map((feed) => feed.name).join(', ')}`
            : undefined,
        stale: health.stale,
        // The panel reads this as "PARTIAL · N of M records accepted".
        ...(capped > 0 && count > 0
          ? {
              partial: true,
              acceptedRowCount: count,
              rawRowCount: count + capped,
            }
          : {}),
        source: 'GTFS-RT',
        coverage: coverageLine(active, now),
        feeds: active.map((feed) => feed.id),
      };
    },
  };

  /**
   * Let go of what is kept for detection (the last list handed it and the
   * pooled objects it is made from, each holding a train's marker position):
   * off, the layer is never asked.
   */
  function forgetDetection() {
    detectResult.length = 0;
    detectPool.length = 0;
  }

  return { methods, notify, forgetDetection };
}
