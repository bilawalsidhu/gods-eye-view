import { fromDegrees } from '../../geo/ellipsoid.js';
import { inputFor } from '../../input/dispatcher.js';
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import {
  RIVER_OUTLOOK_COLORS,
  RIVER_OUTLOOK_DAYS,
  RIVER_OUTLOOK_LABELS,
  classifyRiverOutlook,
} from './records.js';
export * from './records.js';
export { createRiverDischargeSource } from './source.js';

const LAYER_ID = 'river-discharge';
/** Ids of this layer's items and context records, so no other layer's collide. */
const PICK_PREFIX = 'river:';
const REQUEST_DEBOUNCE_MS = 800;
/** The layer's own poll; GloFAS publishes once a day. */
export const RIVER_DISCHARGE_POLL_MS = 1_800_000;
/** The levels a card and the legend name, most severe first. */
const LEGEND_LEVELS = Object.freeze(['very-high', 'high', 'normal']);
const PIXEL_SIZE = Object.freeze({
  'very-high': 13,
  high: 11,
  normal: 7,
  unknown: 6,
});
const WORLD = Object.freeze({ south: -90, west: -180, north: 90, east: 180 });
const BLACK = 'rgba(0, 0, 0, 0.8)';

/** m³/s in the UI language, three significant figures at most. */
function discharge(value) {
  if (!Number.isFinite(value)) return '—';
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return formatNumber(Number(value.toFixed(digits)), {
    maximumFractionDigits: digits,
  });
}

/**
 * Own one river discharge outlook display: a request per view for the
 * bundled points inside it, one coloured point per river location, click
 * selection and a card. The source resolves
 * `{ today, fetchedAt, total, partial, stale, points }` where each point
 * carries its reanalysis percentiles and a forecast series; the outlook
 * level is computed here, against the proxy's `today`.
 *
 * `services` hands in the application's credits, context store and pick
 * registry; `overlayHost` shows the selected point's card; `input` gives the
 * globe's clicks for a viewer.
 */
export function createRiverDischargeLayer({
  source,
  services,
  overlayHost = null,
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getOutlook !== 'function')
    throw new TypeError('River discharge outlook requires an outlook source');
  const { picking } = services;
  const {
    clearSelectedEntityContextForLayer,
    getSelectedEntityContext,
    registerEntityContext,
    removeEntityContextsForLayer,
    selectEntityContext,
  } = services.context;

  const state = {
    viewer: null,
    /** The draw port's point set, one item per river point. */
    points: null,
    enabled: false,
    /** Displayed points by id: { point, outlook, carrier }. */
    records: new Map(),
    selectedId: null,
    request: null,
    loading: false,
    debounceTimer: null,
    pollTimer: null,
    removeMoveEnd: null,
    removeClicks: null,
    lastUpdate: null,
    observedAt: null,
    today: null,
    /** Reanalysis years the percentiles come from: { from, to }. */
    climatology: null,
    error: null,
    status: 'idle',
    stale: false,
    partial: false,
  };

  const requestRender = (reason) =>
    state.viewer && findFrame(state.viewer)?.requestRender(reason);

  /** The visible rectangle, or the whole world when the view is not on the globe. */
  function viewBox() {
    const rectangle = findCamera(state.viewer)?.viewRectangle() ?? null;
    if (!rectangle) return WORLD;
    const box = {
      south: Math.max(-90, rectangle.south),
      west: Math.max(-180, rectangle.west),
      north: Math.min(90, rectangle.north),
      east: Math.min(180, rectangle.east),
    };
    if (
      !Object.values(box).every(Number.isFinite) ||
      !(box.north > box.south) ||
      box.west === box.east
    )
      return WORLD;
    return box;
  }

  /** The point a river location draws as, larger and outlined while selected. */
  function pointOf(id, { point, outlook }, selected) {
    return {
      id,
      pos: fromDegrees(point.lon, point.lat),
      height: 'clampGround',
      pixelSize: PIXEL_SIZE[outlook.level] + (selected ? 4 : 0),
      color: RIVER_OUTLOOK_COLORS[outlook.level],
      outlineColor: selected ? '#ffffff' : BLACK,
      outlineWidth: selected ? 3 : 1,
      // The renderer hides the far side of the globe: depth testing is off.
      disableDepthTest: Number.POSITIVE_INFINITY,
    };
  }

  function registerContext(id, { point, outlook, carrier }) {
    registerEntityContext(carrier, {
      id,
      layerId: LAYER_ID,
      // Hidden with the layer: the context store reads its `show`.
      dataSource: state.points,
      layerName: 'River discharge outlook',
      source: source.attribution?.description || source.label,
      label: point.name,
      targetPosition: fromDegrees(point.lon, point.lat),
      latitude: point.lat,
      longitude: point.lon,
      properties: {
        river: point.name,
        outlookLevel: outlook.level,
        forecastPeakM3s: outlook.peak,
        forecastPeakDay: outlook.peakDay,
        todayM3s: outlook.today,
        p50M3s: point.p50,
        p90M3s: point.p90,
        p99M3s: point.p99,
        modelled: true,
      },
    });
  }

  function renderRecords(records) {
    const next = new Map(
      records.map((record) => [
        `${PICK_PREFIX}${record.point.id}`,
        { ...record, carrier: { show: true } },
      ]),
    );
    // The set's old items go with the replacement; a read redraws them all.
    state.points.set(
      [...next].map(([id, record]) =>
        pointOf(id, record, id === state.selectedId),
      ),
    );
    // Before the context store hears of a dropped record: its event ends a
    // selection through `releaseSelection`, which must not draw that point again.
    state.records = next;
    for (const [id, record] of next) registerContext(id, record);
    removeEntityContextsForLayer(LAYER_ID, { retainIds: new Set(next.keys()) });
    if (state.selectedId && !next.has(state.selectedId)) releaseSelection();
    // A refreshed forecast rewrites the open card.
    else if (state.selectedId) select(state.selectedId);
    // Open-Meteo's licence asks for the linked credit beside displayed data.
    if (next.size)
      services.credits?.showOnScreenCredit?.(
        state.viewer,
        LAYER_ID,
        services.credits.riverDischargeCreditHtml?.(
          Number(String(state.today || '').slice(0, 4)) || undefined,
        ),
      );
    else services.credits?.hideOnScreenCredit?.(state.viewer, LAYER_ID);
    requestRender('river-discharge-render');
  }

  function clearRendered() {
    state.points?.set([]);
    state.records = new Map();
    removeEntityContextsForLayer(LAYER_ID);
    services.credits?.hideOnScreenCredit?.(state.viewer, LAYER_ID);
    requestRender('river-discharge-render');
  }

  function cardDetails({ point, outlook }) {
    const unit = t('m³/s');
    const lines = [
      t('RIVER DISCHARGE OUTLOOK · MODELLED'),
      t(RIVER_OUTLOOK_LABELS[outlook.level]),
    ];
    if (outlook.peak !== null)
      lines.push(
        t('{days}-day forecast peak {value} {unit} on {day}', {
          days: formatNumber(RIVER_OUTLOOK_DAYS),
          value: discharge(outlook.peak),
          unit,
          day: outlook.peakDay,
        }),
      );
    if (outlook.today !== null)
      lines.push(
        t('Today {value} {unit}', { value: discharge(outlook.today), unit }),
      );
    const ensemble = outlook.ensemble;
    // Today's members all start from one analysis; a spread of zero says
    // nothing, so the line appears only when the members disagree.
    if (
      ensemble &&
      ensemble.p25 !== null &&
      ensemble.p75 !== null &&
      Math.max(ensemble.p75, ensemble.max ?? 0) > ensemble.p25
    )
      lines.push(
        t(
          'Ensemble on peak day: middle half {low}–{high}, highest member {max} {unit}',
          {
            low: discharge(ensemble.p25),
            high: discharge(ensemble.p75),
            max: discharge(ensemble.max),
            unit,
          },
        ),
      );
    lines.push(
      t(
        '{from}–{to} daily flow: median {p50} · 90th {p90} · 99th {p99} {unit}',
        {
          from: state.climatology?.from ?? '—',
          to: state.climatology?.to ?? '—',
          p50: discharge(point.p50),
          p90: discharge(point.p90),
          p99: discharge(point.p99),
          unit,
        },
      ),
      t('Model outlook, not an observed flood or an official warning'),
      // i18n-ignore: attribution text is shown as the licensors require
      'Open-Meteo.com · GloFAS (Copernicus EMS)',
    );
    return lines;
  }

  function publishCard() {
    const record = state.records.get(state.selectedId);
    if (!record || !overlayHost) return;
    overlayHost.setEntries(
      LAYER_ID,
      [
        selectedCard({
          id: `river-card:${record.point.id}`,
          // The river name stays as Natural Earth spells it.
          title: record.point.name,
          details: cardDetails(record),
          accent: RIVER_OUTLOOK_COLORS[record.outlook.level],
          position: fromDegrees(record.point.lon, record.point.lat),
          // Hit-testable, so a click on the card keeps the selection rather
          // than falling through to the ground under it.
          interactive: true,
        }),
      ],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(LAYER_ID, true);
  }

  /** Draw one point as selected or not. */
  function highlight(id, selected) {
    const record = state.records.get(id);
    if (record) state.points?.upsert([pointOf(id, record, selected)]);
  }

  function select(id) {
    const record = state.records.get(id);
    if (!record) return false;
    if (state.selectedId && state.selectedId !== id) releaseSelection();
    state.selectedId = id;
    highlight(id, true);
    publishCard();
    selectEntityContext(record.carrier);
    requestRender('river-discharge-selection');
    return true;
  }

  function releaseSelection() {
    const id = state.selectedId;
    if (!id) return;
    state.selectedId = null;
    highlight(id, false);
    overlayHost?.clearSource(LAYER_ID);
    clearSelectedEntityContextForLayer(LAYER_ID);
    requestRender('river-discharge-selection');
  }

  function syncContextSelection() {
    if (state.selectedId && getSelectedEntityContext()?.id !== state.selectedId)
      releaseSelection();
  }

  function onClick(click) {
    if (!state.enabled) return;
    // The card painted on top takes the click: ours keeps the selection;
    // another layer's is that layer's click.
    if (picking.clickCard(click)) return;
    const hit = click.drawHit;
    const id =
      hit?.set === state.points?.id && state.records.has(hit.id)
        ? hit.id
        : null;
    if (id) {
      if (id === state.selectedId) releaseSelection();
      else select(id);
      return;
    }
    releaseSelection();
  }

  function scheduleLoad() {
    if (!state.enabled) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      loadOutlook();
    }, REQUEST_DEBOUNCE_MS);
  }

  async function loadOutlook() {
    if (!state.enabled || !state.viewer) return false;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    state.request?.abort();
    const request = new AbortController();
    state.request = request;
    state.loading = true;
    requestRender('river-discharge-status');
    try {
      const snapshot = await source.getOutlook(viewBox(), {
        signal: request.signal,
      });
      if (request.signal.aborted || state.request !== request || !state.enabled)
        return false;
      state.today = snapshot.today;
      state.climatology = snapshot.climatology;
      renderRecords(
        snapshot.points.map((point) => ({
          point,
          outlook: classifyRiverOutlook(point, point.series, snapshot.today),
        })),
      );
      state.lastUpdate = Date.now();
      state.observedAt = snapshot.fetchedAt;
      state.error = null;
      state.stale = snapshot.stale === true;
      state.partial = snapshot.partial === true;
      state.status = state.records.size ? 'ready' : 'empty';
      return true;
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        request.signal.aborted ||
        state.request !== request ||
        !state.enabled
      )
        return false;
      state.error =
        error?.message || msg('River discharge outlook unavailable');
      // Points from an earlier read stay up and are reported as such.
      state.stale = state.records.size > 0;
      state.status = state.stale ? 'stale' : 'unavailable';
      console.warn('[Data:RiverDischarge] Refresh failed:', state.error);
      return false;
    } finally {
      if (state.request === request) {
        state.request = null;
        state.loading = false;
      }
      requestRender('river-discharge-status');
    }
  }

  const levelCount = (level) =>
    [...state.records.values()].filter((r) => r.outlook.level === level).length;

  const layer = {
    id: LAYER_ID,
    name: 'River discharge outlook',
    icon: '🌊',
    // English in layer state; the layer row translates it.
    source: source.label || msg('Open-Meteo · GloFAS model'),
    // GloFAS publishes once a day and the proxy holds each point for three
    // hours; camera moves drive the reads in between and the layer's own poll
    // (RIVER_DISCHARGE_POLL_MS) refreshes the view. With no manager interval
    // the manager ticks the row every second, so a camera-driven read shows
    // without waiting for a poll.
    updateInterval: 0,
    statsRefreshInterval: 1000,

    init(viewer) {
      if (state.viewer)
        throw new Error('River discharge outlook is already initialized');
      state.viewer = viewer;
      // One set for every river point; the renderer hides the far side of
      // the globe, as the points are drawn with no depth test.
      state.points = drawOf(viewer).points({
        id: `${LAYER_ID}:points`,
        show: false,
        horizonCull: true,
        clampTo: 'both',
      });
      state.removeMoveEnd =
        findCamera(viewer)?.on('moveEnd', scheduleLoad) ?? null;
      overlayHost?.setVisible(LAYER_ID, false);
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.addEventListener?.(event, syncContextSelection);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      if (state.points) state.points.show = true;
      overlayHost?.setVisible(LAYER_ID, true);
      picking.registerPickOwner(LAYER_ID, (id) => state.records.has(id));
      // A viewer with no renderer input bound takes no clicks.
      try {
        state.removeClicks = input(state.viewer)?.onClick(onClick) ?? null;
      } catch {
        state.removeClicks = null;
      }
      clearInterval(state.pollTimer);
      state.pollTimer = setInterval(loadOutlook, RIVER_DISCHARGE_POLL_MS);
    },

    disable() {
      state.enabled = false;
      state.request?.abort();
      state.request = null;
      state.loading = false;
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      state.removeClicks?.();
      state.removeClicks = null;
      picking.unregisterPickOwner(LAYER_ID);
      releaseSelection();
      clearRendered();
      overlayHost?.setVisible(LAYER_ID, false);
      if (state.points) state.points.show = false;
      state.status = 'idle';
      state.error = null;
      state.stale = false;
      state.partial = false;
    },

    update() {
      return loadOutlook();
    },

    /** Select a displayed point by id (QA and voice); false when absent. */
    select(id) {
      return state.enabled ? select(`${PICK_PREFIX}${id}`) : false;
    },

    destroy() {
      this.disable();
      state.removeMoveEnd?.();
      state.removeMoveEnd = null;
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.removeEventListener?.(event, syncContextSelection);
      state.points?.dispose();
      state.points = null;
      state.viewer = null;
      state.lastUpdate = null;
      state.observedAt = null;
    },

    getRowControls() {
      return {
        chips: [],
        info: t(
          'Modelled GloFAS outlook at {count} river points · not observed flooding or an official warning',
          { count: formatNumber(state.records.size) },
        ),
        infoTitle: t(
          'Each point is a GloFAS river cell on a major river. Its colour compares the highest daily discharge forecast over the next 7 days with that cell’s own reanalysis flow over ten years. Model output can miss or overstate floods; follow your national hydrological service for warnings.',
        ),
        legend: LEGEND_LEVELS.map((level, index) => ({
          label: t(RIVER_OUTLOOK_LABELS[level]),
          color: RIVER_OUTLOOK_COLORS[level],
          count: levelCount(level),
          ...(index === 0
            ? {
                blurb: t(
                  'Percentiles of the point’s own daily flow over ten years of GloFAS reanalysis. Above the 99th is a flow reached on about 4 days a year.',
                ),
              }
            : {}),
        })),
      };
    },

    getStats() {
      const count = state.records.size;
      return {
        count,
        countLabel:
          state.enabled && count
            ? tn(count, '{count} river point', '{count} river points')
            : '',
        levels: Object.fromEntries(
          [...LEGEND_LEVELS, 'unknown'].map((level) => [
            level,
            levelCount(level),
          ]),
        ),
        lastUpdate: state.lastUpdate,
        // When the proxy read the oldest forecast shown, not when it arrived.
        observedAt: state.observedAt,
        today: state.today,
        stale: state.stale,
        partial: state.partial,
        error: state.error,
        status: state.status,
        loading: state.loading,
        modelled: true,
        loadingLabel: state.loading
          ? t('loading river discharge outlook')
          : [
              state.stale ? t('Showing an earlier forecast') : '',
              state.status === 'empty'
                ? t('No river outlook points in this view')
                : '',
            ]
              .filter(Boolean)
              .join(' · '),
      };
    },
  };
  return layer;
}
