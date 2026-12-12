import { isFollowing } from '../../data/followed.js';
import { distance, fromDegrees } from '../../geo/index.js';
import { inputFor } from '../../input/dispatcher.js';
import { cameraOf, drawOf, findFrame } from '../../render/rendererOf.js';
import { hexColor } from '../../render/color.js';
import { msg, t, tn, formatNumber } from '../../i18n/index.js';
import {
  RIVER_GAUGE_CATEGORIES,
  countGaugesInFlood,
  countRiverGauges,
  mapRiverGaugeAnalystRecord,
  newestRiverGaugeObservation,
  riverGaugeCategory,
  riverGaugePageUrl,
} from './records.js';
import { RIVER_GAUGE_OVERLAY_SOURCE_ID, buildRiverGaugeCard } from './cards.js';
export * from './records.js';
export * from './cards.js';
export { createRiverGaugeSource } from './source.js';

const LAYER_ID = 'river-gauges';
const PICK_PREFIX = 'river-gauge:';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});
/** Points shrink with range so a national view stays legible. */
const SCALE_BY_DISTANCE = Object.freeze({
  near: 2.0e5,
  nearValue: 1.25,
  far: 8.0e6,
  farValue: 0.55,
});
const OUTLINE_SELECTED = Object.freeze([1, 1, 1, 1]);
const outlineOf = (category) => [0, 0, 0, category.inFlood ? 0.9 : 0.5];
/** Layers made in this page, so each one's draw set has its own id. */
let instances = 0;

/**
 * Own one river-gauge display: the national snapshot as point primitives
 * coloured by NWS flood category, click selection, and the selected gauge's
 * card with its flood stages and crests.
 *
 * A source resolves `getSnapshot({signal})` to `{gauges, generatedAt, stale,
 * failedRegions}` and `getGauge(lid, {signal})` to the trimmed detail
 * (records.js and server/providers/nwps.js own both shapes).
 */
export function createRiverGaugesLayer({
  source,
  overlayHost = null,
  picking = null,
  pointer = null,
  openExternal = null,
  // The clicks on the globe: the application's input dispatcher.
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (
    typeof source?.getSnapshot !== 'function' ||
    typeof source?.getGauge !== 'function'
  )
    throw new TypeError('River gauges require a gauge source');

  const state = {
    viewer: null,
    /** The draw set that holds every gauge's point. */
    points: null,
    enabled: false,
    /** Displayed gauges by pick id. */
    records: new Map(),
    counts: countRiverGauges([]),
    generatedAt: null,
    request: null,
    loading: false,
    lastUpdate: null,
    observedAt: null,
    error: null,
    stale: false,
    selectedId: null,
    cardId: null,
    details: new Map(),
    detailRequest: null,
    clickHandler: null,
  };

  const requestRender = (reason) =>
    state.viewer && findFrame(state.viewer)?.requestRender(reason);

  /** A gauge's point as the set draws it. */
  function pointItem(gauge, selected) {
    const category = riverGaugeCategory(gauge.observed.category);
    return {
      id: gauge.id,
      pos: { lon: gauge.lon, lat: gauge.lat },
      color: hexColor(category.color, category.dim ? 0.55 : 1),
      pixelSize: category.size + (selected ? 5 : 0),
      outlineColor: selected ? OUTLINE_SELECTED : outlineOf(category),
      outlineWidth: selected ? 3 : category.inFlood ? 1.5 : 0.5,
      // The far side of the globe is hidden by the set's horizon cull, so
      // terrain does not swallow a gauge on a slope.
      disableDepthTest: Number.POSITIVE_INFINITY,
      scaleByDistance: SCALE_BY_DISTANCE,
    };
  }

  function redraw(id, selected) {
    const gauge = state.records.get(id);
    if (gauge) state.points?.upsert([pointItem(gauge, selected)]);
  }

  /** Replace the drawn gauges; flood gauges are added last so they draw on top. */
  function renderGauges(gauges) {
    state.records.clear();
    const ordered = [...gauges].sort(
      (a, b) =>
        riverGaugeCategory(b.observed.category).rank -
        riverGaugeCategory(a.observed.category).rank,
    );
    for (const gauge of ordered) state.records.set(gauge.id, gauge);
    state.points.set(
      ordered.map((gauge) => pointItem(gauge, gauge.id === state.selectedId)),
    );
    state.counts = countRiverGauges(gauges);
    if (state.selectedId && !state.records.has(state.selectedId))
      clearSelection();
    else if (state.selectedId) publishCard();
    requestRender('river-gauges-render');
  }

  function publishCard() {
    const gauge = state.selectedId ? state.records.get(state.selectedId) : null;
    if (!gauge || !overlayHost) return;
    const link = Boolean(openExternal && riverGaugePageUrl(gauge.lid));
    const card = {
      ...buildRiverGaugeCard(
        gauge,
        state.details.has(gauge.lid) ? state.details.get(gauge.lid) : undefined,
        Date.now(),
        { link },
      ),
      position: fromDegrees(gauge.lon, gauge.lat),
    };
    if (link)
      card.activate = () => {
        openExternal(riverGaugePageUrl(gauge.lid));
        return true;
      };
    state.cardId = card.id;
    overlayHost.setEntries(
      RIVER_GAUGE_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
    requestRender('river-gauges-card');
  }

  function loadDetail(gauge) {
    if (state.details.has(gauge.lid)) return;
    state.detailRequest?.controller.abort();
    const request = { lid: gauge.lid, controller: new AbortController() };
    state.detailRequest = request;
    source
      .getGauge(gauge.lid, { signal: request.controller.signal })
      .then((detail) => {
        if (request.controller.signal.aborted) return;
        state.details.set(gauge.lid, detail);
      })
      .catch(() => {
        if (request.controller.signal.aborted) return;
        // The card says so; selecting the gauge again asks again.
        state.details.set(gauge.lid, null);
      })
      .finally(() => {
        if (state.detailRequest === request) state.detailRequest = null;
        if (
          !request.controller.signal.aborted &&
          state.selectedId === gauge.id &&
          state.enabled
        )
          publishCard();
      });
  }

  function select(id) {
    const gauge = state.records.get(id);
    if (!gauge) return false;
    if (state.selectedId && state.selectedId !== id) releaseHighlight();
    state.selectedId = id;
    if (state.details.get(gauge.lid) === null) state.details.delete(gauge.lid);
    redraw(id, true);
    publishCard();
    loadDetail(gauge);
    return true;
  }

  function releaseHighlight() {
    redraw(state.selectedId, false);
  }

  function clearSelection() {
    state.detailRequest?.controller.abort();
    state.detailRequest = null;
    if (state.selectedId) releaseHighlight();
    state.selectedId = null;
    state.cardId = null;
    overlayHost?.clearSource(RIVER_GAUGE_OVERLAY_SOURCE_ID);
    requestRender('river-gauges-card');
  }

  function pickedGaugeId(picked) {
    const id = picking?.resolvePickId
      ? picking.resolvePickId(picked)
      : typeof picked?.id === 'string'
        ? picked.id
        : null;
    return typeof id === 'string' &&
      id.startsWith(PICK_PREFIX) &&
      state.records.has(id)
      ? id
      : null;
  }

  function onClick(click) {
    if (!state.enabled || (pointer && !pointer.isPointerFree())) return;
    // The card or label painted on top takes the click, read once per click
    // so every layer agrees. Ours opens its gauge page whatever is drawn
    // under it; another layer's is that layer's click, so the points under
    // it do not act and the selection stays.
    const cardHit = picking?.clickCard?.(click);
    if (cardHit) {
      if (
        cardHit.sourceId === RIVER_GAUGE_OVERLAY_SOURCE_ID &&
        cardHit.entryId === state.cardId
      ) {
        const gauge = state.records.get(state.selectedId);
        const url = gauge ? riverGaugePageUrl(gauge.lid) : null;
        if (url && openExternal) openExternal(url);
      }
      return;
    }
    // Read from what is exactly under the click: a touch's wider contact
    // search would pick a gauge the tap missed.
    const picked = click.topHit;
    const id = picked ? pickedGaugeId(picked) : null;
    if (id) {
      if (id === state.selectedId) clearSelection();
      else select(id);
      return;
    }
    // Another layer's object is not empty map: leave the selection alone.
    if (picked && picking?.isOwnedByOtherLayer) {
      const pickId = picking.resolvePickId(picked);
      if (pickId && picking.isOwnedByOtherLayer(LAYER_ID, pickId)) return;
    }
    if (state.selectedId) clearSelection();
  }

  /** Select the most severe gauge nearest the camera and fly to it. */
  function focusMostSevere() {
    if (!state.enabled || !state.viewer || isFollowing(state.viewer))
      return false;
    const port = cameraOf(state.viewer);
    const eye = port.pose().position;
    let best = null;
    let bestRank = Infinity;
    let bestDistance = Infinity;
    for (const gauge of state.records.values()) {
      const category = riverGaugeCategory(gauge.observed.category);
      if (!category.inFlood || category.rank > bestRank) continue;
      const away = distance(eye, fromDegrees(gauge.lon, gauge.lat));
      if (category.rank < bestRank || away < bestDistance) {
        best = gauge;
        bestRank = category.rank;
        bestDistance = away;
      }
    }
    if (!best || !select(best.id)) return false;
    port.flyToBounds(
      { center: fromDegrees(best.lon, best.lat), radius: 500 },
      {
        durationS: 1.5,
        offset: {
          heading: port.pose().heading || 0,
          pitch: -Math.PI / 3,
          range: 60_000,
        },
      },
    );
    return true;
  }

  function installClickHandler() {
    if (state.clickHandler || !state.viewer) return;
    // A viewer with no renderer input bound takes no clicks.
    let clicks = null;
    try {
      clicks = input(state.viewer) ?? null;
    } catch {
      clicks = null;
    }
    state.clickHandler = clicks?.onClick(onClick) ?? null;
  }

  const layer = {
    id: LAYER_ID,
    name: 'River Flood Gauges',
    icon: '≋',
    // English in layer state; the layer row translates it.
    source: source.label || msg('NOAA NWPS · OBSERVED'),
    // The server rebuilds its national snapshot at most every 15 minutes.
    updateInterval: 300_000,

    init(viewer) {
      if (state.viewer)
        throw new Error('River gauge layer is already initialized');
      state.viewer = viewer;
      state.points = drawOf(viewer).points({
        id: `${LAYER_ID}:${++instances}:points`,
        show: false,
        // Points skip the depth test; the far side of the globe is culled.
        horizonCull: true,
      });
      overlayHost?.setVisible?.(RIVER_GAUGE_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      if (state.points) state.points.show = true;
      picking?.registerPickOwner?.(LAYER_ID, (id) => state.records.has(id));
      overlayHost?.setVisible?.(RIVER_GAUGE_OVERLAY_SOURCE_ID, true);
      installClickHandler();
      // DataLayerManager calls update() right after enable(); it owns the fetch.
    },

    disable() {
      state.enabled = false;
      state.request?.abort();
      state.request = null;
      state.loading = false;
      clearSelection();
      overlayHost?.setVisible?.(RIVER_GAUGE_OVERLAY_SOURCE_ID, false);
      picking?.unregisterPickOwner?.(LAYER_ID);
      state.clickHandler?.();
      state.clickHandler = null;
      if (state.points) {
        state.points.clear();
        state.points.show = false;
      }
      state.records.clear();
      state.counts = countRiverGauges([]);
      state.generatedAt = null;
      state.error = null;
      state.stale = false;
      requestRender('river-gauges-render');
    },

    async update() {
      if (!state.enabled || !state.points) return false;
      state.request?.abort();
      const request = new AbortController();
      state.request = request;
      state.loading = state.records.size === 0;
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        // A superseded request, or one landing after disable, must not draw.
        if (
          request.signal.aborted ||
          state.request !== request ||
          !state.enabled
        )
          return false;
        if (
          snapshot.generatedAt === null ||
          snapshot.generatedAt !== state.generatedAt
        )
          renderGauges(snapshot.gauges);
        state.generatedAt = snapshot.generatedAt;
        state.lastUpdate = Date.now();
        state.observedAt = newestRiverGaugeObservation(snapshot.gauges);
        state.stale = snapshot.stale;
        state.error = null;
        return true;
      } catch (error) {
        if (
          request.signal.aborted ||
          state.request !== request ||
          !state.enabled
        )
          return false;
        state.error = error?.message || msg('River gauge source unavailable');
        // Gauges from an earlier snapshot stay up and read as stale.
        state.stale = state.records.size > 0;
        console.warn('[Data:RiverGauges] Refresh failed:', state.error);
        return false;
      } finally {
        if (state.request === request) {
          state.request = null;
          state.loading = false;
        }
        requestRender('river-gauges-status');
      }
    },

    destroy() {
      this.disable();
      state.points?.dispose();
      state.points = null;
      state.viewer = null;
      state.details.clear();
      state.lastUpdate = null;
      state.observedAt = null;
    },

    getRowControls() {
      const inFlood = countGaugesInFlood(state.counts);
      return {
        chips: [
          {
            id: 'river-gauges-most-severe',
            label: t('SHOW MOST SEVERE'),
            title: isFollowing(state.viewer)
              ? t(
                  'Stop following the current object before navigating to a gauge',
                )
              : t(
                  'Move to the most severe flooding gauge and show its details',
                ),
            disabled: !state.enabled || !inFlood || isFollowing(state.viewer),
            onClick: focusMostSevere,
          },
        ],
        legend: RIVER_GAUGE_CATEGORIES.map((category, index) => ({
          label: t(category.label),
          color: category.color,
          count: state.counts[category.id] || 0,
          ...(index === 0
            ? {
                blurb: t(
                  'Colour shows the NWS flood category of the latest reading. Categories come from NOAA; they are not flood warnings. Click a gauge for its flood stages and crests.',
                ),
              }
            : {}),
        })),
      };
    },

    /**
     * Gauges as JSON-safe records for the analyst query engine; [] while off.
     * @param {number} [maxCount=Infinity]
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!state.enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : Infinity;
      const result = [];
      for (const gauge of state.records.values()) {
        if (result.length >= limit) break;
        result.push(mapRiverGaugeAnalystRecord(gauge));
      }
      return result;
    },

    getStats() {
      const count = state.records.size;
      const pieces = [];
      for (const category of RIVER_GAUGE_CATEGORIES) {
        const n = state.counts[category.id] || 0;
        if (!category.inFlood || !n) continue;
        const values = { count: formatNumber(n) };
        if (category.id === 'major')
          pieces.push(tn(n, '{count} major', '{count} major', values));
        else if (category.id === 'moderate')
          pieces.push(tn(n, '{count} moderate', '{count} moderate', values));
        else if (category.id === 'minor')
          pieces.push(tn(n, '{count} minor', '{count} minor', values));
        else
          pieces.push(tn(n, '{count} at action', '{count} at action', values));
      }
      return {
        count,
        countLabel:
          state.enabled && count
            ? [
                tn(count, '{count} gauge', '{count} gauges', {
                  count: formatNumber(count),
                }),
                ...(pieces.length ? pieces : [t('none in flood')]),
              ].join(' · ')
            : '',
        countsByCategory: { ...state.counts },
        lastUpdate: state.lastUpdate,
        // When NWPS last measured, not when the snapshot arrived.
        observedAt: state.observedAt,
        stale: state.stale,
        error: state.error,
        loading: state.loading,
        loadingLabel: state.loading
          ? t('building the national gauge snapshot')
          : state.stale && !state.error
            ? t('Some regions not refreshed')
            : '',
      };
    },
  };
  return layer;
}
