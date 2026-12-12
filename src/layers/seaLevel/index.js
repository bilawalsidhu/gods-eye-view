import { msg, t, tn, formatNumber } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { inputFor } from '../../input/dispatcher.js';
import { SELECTED_CARD_SOURCE_OPTIONS } from '../../overlays/worldOverlayTokens.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import {
  SEA_LEVEL_FRESHNESS,
  countSeaLevelStations,
  newestSeaLevelReading,
  seaLevelFreshness,
  seaLevelStationPageUrl,
} from './records.js';
import { SEA_LEVEL_OVERLAY_SOURCE_ID, buildSeaLevelCard } from './cards.js';
export * from './records.js';
export * from './cards.js';
export { createSeaLevelSource } from './source.js';

const LAYER_ID = 'sea-level-stations';
const PICK_PREFIX = 'sea-level:';
/** Points shrink with range so a world view stays legible. */
const SCALE_BY_DISTANCE = Object.freeze({
  near: 2.0e5,
  nearValue: 1.4,
  far: 1.0e7,
  farValue: 0.6,
});

/** A `#rrggbb` colour at `alpha`, as a CSS colour. */
function withAlpha(hex, alpha) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Own one sea level station display: the IOC snapshot as one point set
 * coloured by how recently each station reported, click selection, and the
 * selected station's card with its last 72 hours.
 *
 * A source resolves `getSnapshot({signal})` to `{stations, generatedAt,
 * stale}` and `getStation(code, {signal})` to the normalised series
 * (records.js and server/providers/seaLevel.js own both shapes).
 */
export function createSeaLevelLayer({
  source,
  overlayHost = null,
  picking = null,
  pointer = null,
  openExternal = null,
  now = () => Date.now(),
  // The clicks on the globe: the application's input dispatcher.
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (
    typeof source?.getSnapshot !== 'function' ||
    typeof source?.getStation !== 'function'
  )
    throw new TypeError('Sea level stations require a station source');

  const state = {
    viewer: null,
    /** The draw port's point set, one item per station. */
    points: null,
    enabled: false,
    /** Displayed stations by pick id. */
    records: new Map(),
    counts: countSeaLevelStations([]),
    /** When the drawn snapshot arrived, on this clock. */
    receivedAt: null,
    request: null,
    loading: false,
    lastUpdate: null,
    observedAt: null,
    error: null,
    stale: false,
    selectedId: null,
    cardId: null,
    series: new Map(),
    seriesRequest: null,
    removeClicks: null,
  };

  const requestRender = (reason) =>
    state.viewer && findFrame(state.viewer)?.requestRender(reason);

  /** A station's reading age now: its age on arrival plus time since. */
  function ageNow(station) {
    if (!Number.isFinite(station.ageMs) || state.receivedAt === null)
      return null;
    return station.ageMs + Math.max(0, now() - state.receivedAt);
  }

  /** The point a station draws as, larger and outlined while selected. */
  function pointOf(station, selected) {
    const band = seaLevelFreshness(station.ageMs);
    return {
      id: station.id,
      pos: fromDegrees(station.lon, station.lat),
      pixelSize: band.size + (selected ? 5 : 0),
      color: band.dim ? withAlpha(band.color, 0.55) : band.color,
      outlineColor: selected
        ? '#ffffff'
        : withAlpha('#000000', band.dim ? 0.4 : 0.8),
      outlineWidth: selected ? 3 : band.dim ? 0.5 : 1,
      // The renderer hides the far side of the globe: depth testing is off.
      disableDepthTest: Number.POSITIVE_INFINITY,
      scaleByDistance: SCALE_BY_DISTANCE,
    };
  }

  /** Replace the drawn stations; reporting ones are added last, on top. */
  function renderStations(stations) {
    state.records.clear();
    const ordered = [...stations].sort(
      (a, b) =>
        seaLevelFreshness(b.ageMs).rank - seaLevelFreshness(a.ageMs).rank,
    );
    for (const station of ordered) state.records.set(station.id, station);
    state.points.set(
      ordered.map((station) =>
        pointOf(station, station.id === state.selectedId),
      ),
    );
    state.counts = countSeaLevelStations(stations);
    if (state.selectedId && !state.records.has(state.selectedId))
      clearSelection();
    else if (state.selectedId) publishCard();
    requestRender('sea-level-render');
  }

  function publishCard() {
    const station = state.selectedId
      ? state.records.get(state.selectedId)
      : null;
    if (!station || !overlayHost) return;
    const url = seaLevelStationPageUrl(station.code);
    const link = Boolean(openExternal && url);
    const card = {
      ...buildSeaLevelCard(
        station,
        state.series.has(station.code)
          ? state.series.get(station.code)
          : undefined,
        { ageMs: ageNow(station), link },
      ),
      // As every selected card: it comes and goes with the click, and hides
      // behind the planet.
      stateless: true,
      horizonCull: true,
      position: fromDegrees(station.lon, station.lat),
    };
    if (link)
      card.activate = () => {
        openExternal(url);
        return true;
      };
    state.cardId = card.id;
    overlayHost.setEntries(
      SEA_LEVEL_OVERLAY_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(SEA_LEVEL_OVERLAY_SOURCE_ID, true);
    requestRender('sea-level-card');
  }

  function loadSeries(station) {
    if (state.series.has(station.code)) return;
    state.seriesRequest?.controller.abort();
    const request = { code: station.code, controller: new AbortController() };
    state.seriesRequest = request;
    source
      .getStation(station.code, { signal: request.controller.signal })
      .then((series) => {
        if (request.controller.signal.aborted) return;
        state.series.set(station.code, series);
      })
      .catch(() => {
        if (request.controller.signal.aborted) return;
        // The card says so; selecting the station again asks again.
        state.series.set(station.code, null);
      })
      .finally(() => {
        if (state.seriesRequest === request) state.seriesRequest = null;
        if (
          !request.controller.signal.aborted &&
          state.selectedId === station.id &&
          state.enabled
        )
          publishCard();
      });
  }

  /** Draw one station as selected or not. */
  function highlight(id, selected) {
    const station = state.records.get(id);
    if (station) state.points?.upsert([pointOf(station, selected)]);
  }

  function select(id) {
    const station = state.records.get(id);
    if (!station) return false;
    if (state.selectedId && state.selectedId !== id)
      highlight(state.selectedId, false);
    state.selectedId = id;
    if (state.series.get(station.code) === null)
      state.series.delete(station.code);
    highlight(id, true);
    publishCard();
    loadSeries(station);
    return true;
  }

  function clearSelection() {
    state.seriesRequest?.controller.abort();
    state.seriesRequest = null;
    if (state.selectedId) highlight(state.selectedId, false);
    state.selectedId = null;
    state.cardId = null;
    overlayHost?.clearSource(SEA_LEVEL_OVERLAY_SOURCE_ID);
    requestRender('sea-level-card');
  }

  function pickedStationId(pickId) {
    return typeof pickId === 'string' &&
      pickId.startsWith(PICK_PREFIX) &&
      state.records.has(pickId)
      ? pickId
      : null;
  }

  function onClick(click) {
    if (!state.enabled || (pointer && !pointer.isPointerFree())) return;
    // The card painted on top takes the click: ours opens the station's IOC
    // page and keeps the selection; another layer's is that layer's click.
    const cardHit = picking?.clickCard(click);
    if (cardHit) {
      if (
        cardHit.sourceId === SEA_LEVEL_OVERLAY_SOURCE_ID &&
        cardHit.entryId === state.cardId
      ) {
        const station = state.records.get(state.selectedId);
        const url = station ? seaLevelStationPageUrl(station.code) : null;
        if (url && openExternal) openExternal(url);
      }
      return;
    }
    // Read from what is exactly under the click: a touch's wider contact
    // search would pick a station the tap missed.
    const pickId = click.topHit ? picking?.resolvePickId(click.topHit) : null;
    const id = pickedStationId(pickId);
    if (id) {
      if (id === state.selectedId) clearSelection();
      else select(id);
      return;
    }
    // Another layer's object is not empty map: leave the selection alone.
    if (pickId && picking?.isOwnedByOtherLayer(LAYER_ID, pickId)) return;
    if (state.selectedId) clearSelection();
  }

  function installClickHandler() {
    if (state.removeClicks || !state.viewer) return;
    picking?.registerPickOwner(LAYER_ID, (pickedId) =>
      state.records.has(pickedId),
    );
    // A viewer with no renderer input bound takes no clicks.
    let clicks = null;
    try {
      clicks = input(state.viewer) ?? null;
    } catch {
      clicks = null;
    }
    state.removeClicks = clicks?.onClick(onClick) ?? null;
  }

  const layer = {
    id: LAYER_ID,
    name: 'Sea level stations',
    icon: '≈',
    // English in layer state; the layer row translates it.
    source: source.label || msg('IOC / VLIZ · RAW'),
    // The server reads the IOC list at most every 10 minutes.
    updateInterval: 600_000,

    init(viewer) {
      if (state.viewer)
        throw new Error('Sea level layer is already initialized');
      state.viewer = viewer;
      // One set for every station; the renderer hides the far side of the
      // globe, as the points are drawn with no depth test.
      state.points = drawOf(viewer).points({
        id: `${LAYER_ID}:points`,
        show: false,
        horizonCull: true,
      });
      overlayHost?.setVisible(SEA_LEVEL_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      if (state.points) state.points.show = true;
      overlayHost?.setVisible(SEA_LEVEL_OVERLAY_SOURCE_ID, true);
      installClickHandler();
      requestRender('sea-level-render');
      // DataLayerManager calls update() right after enable(); it owns the fetch.
    },

    disable() {
      state.enabled = false;
      state.request?.abort();
      state.request = null;
      state.loading = false;
      clearSelection();
      overlayHost?.setVisible(SEA_LEVEL_OVERLAY_SOURCE_ID, false);
      state.removeClicks?.();
      state.removeClicks = null;
      picking?.unregisterPickOwner(LAYER_ID);
      if (state.points) {
        state.points.set([]);
        state.points.show = false;
      }
      state.records.clear();
      state.counts = countSeaLevelStations([]);
      state.receivedAt = null;
      state.error = null;
      state.stale = false;
      requestRender('sea-level-render');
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
        // Ages move on even when the snapshot is the same, so always redraw.
        state.receivedAt = now();
        renderStations(snapshot.stations);
        state.lastUpdate = Date.now();
        state.observedAt = newestSeaLevelReading(snapshot.stations);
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
        state.error = error?.message || msg('Sea level source unavailable');
        // Stations from an earlier snapshot stay up and read as stale.
        state.stale = state.records.size > 0;
        console.warn('[Data:SeaLevel] Refresh failed:', state.error);
        return false;
      } finally {
        if (state.request === request) {
          state.request = null;
          state.loading = false;
        }
        requestRender('sea-level-status');
      }
    },

    destroy() {
      layer.disable();
      state.points?.dispose();
      state.points = null;
      state.viewer = null;
      state.series.clear();
      state.lastUpdate = null;
      state.observedAt = null;
    },

    getRowControls() {
      return {
        legend: SEA_LEVEL_FRESHNESS.map((band, index) => ({
          label: t(band.label),
          color: band.color,
          count: state.counts[band.id] || 0,
          ...(index === 0
            ? {
                blurb: t(
                  'Colour shows how recently each tide gauge reported, never the level: every gauge has its own datum. Raw data, not quality controlled. Click a station for its last 72 hours.',
                ),
              }
            : {}),
        })),
      };
    },

    getStats() {
      const count = state.records.size;
      const reporting = state.counts.reporting || 0;
      return {
        count,
        countLabel:
          state.enabled && count
            ? [
                tn(reporting, '{count} reporting', '{count} reporting', {
                  count: formatNumber(reporting),
                }),
                tn(count, '{count} station', '{count} stations', {
                  count: formatNumber(count),
                }),
              ].join(' · ')
            : '',
        countsByFreshness: { ...state.counts },
        lastUpdate: state.lastUpdate,
        // When the newest gauge last measured, not when the snapshot arrived.
        observedAt: state.observedAt,
        stale: state.stale,
        error: state.error,
        loading: state.loading,
      };
    },

    /**
     * Drawn stations by pick id, so Context names a clicked one. No level:
     * each gauge reads on its own datum.
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!state.enabled) return [];
      return [...state.records.values()].slice(0, maxCount).map((station) => ({
        id: station.id,
        name: station.name,
        country: station.country,
        lat: station.lat,
        lon: station.lon,
        observedAtMs: station.lastIso ? Date.parse(station.lastIso) : null,
      }));
    },
  };
  return layer;
}
