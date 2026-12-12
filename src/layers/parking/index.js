import { isFollowing } from '../../data/followed.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { distance, fromDegrees } from '../../geo/index.js';
import { inputFor } from '../../input/dispatcher.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import {
  cameraOf,
  canvasOf,
  drawOf,
  findFrame,
  findQuery,
} from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { formatCockpitBriefAge } from '../../ui/cockpitPresentation.js';
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import { occupancyBand } from './records.js';
export * from './records.js';
export {
  createParkingSource,
  parkingViewFits,
  PARKING_API_ROOT,
  PARKING_MAX_SPAN_DEG,
  PARKING_SITE_LIMIT,
} from './source.js';

const LAYER_ID = 'parking';
/** The overlay source of the selected site's card. */
const PARKING_OVERLAY_SOURCE_ID = 'parking';
const REQUEST_DEBOUNCE_MS = 300;
/**
 * Free counts are re-read this often while the layer is on; ParkAPI's pull
 * sources report every few minutes.
 */
export const PARKING_POLL_MS = 300_000;
/** Ground plausibility window for a card anchor read from the floor cache. */
const MIN_FLOOR_M = -500;
const MAX_FLOOR_M = 10_000;

/**
 * Point colour per occupancy band. Live sites run green to red by the share
 * of spaces free; a site without a live count stays a neutral grey, so a
 * static capacity is never read as availability.
 */
const BAND_STYLE = Object.freeze({
  free: Object.freeze({ color: '#3ddc84', label: msg('30% or more free') }),
  filling: Object.freeze({ color: '#ffb02e', label: msg('10–30% free') }),
  full: Object.freeze({ color: '#ff4d4f', label: msg('Under 10% free') }),
  static: Object.freeze({ color: '#9aa4ad', label: msg('No live count') }),
});
const BAND_ORDER = Object.freeze(['free', 'filling', 'full', 'static']);

/** Card type line per ParkAPI `type`; any other type reads as parking alone. */
const TYPE_LABELS = Object.freeze({
  UNDERGROUND: msg('UNDERGROUND GARAGE'),
  CAR_PARK: msg('MULTI-STOREY CAR PARK'),
  OFF_STREET_PARKING_GROUND: msg('SURFACE CAR PARK'),
});

/** Bigger garages draw bigger points: 7 px for a handful of spaces, 13 px from about 20,000. */
function pointSize(record) {
  const capacity = record.capacity || 0;
  return Math.round(
    Math.min(13, Math.max(7, 7 + 1.8 * Math.log10(Math.max(1, capacity / 10)))),
  );
}

/**
 * The detail lines of one site's card. Names, operators and addresses stay
 * as published; only the app's own words translate.
 * @param {object} record Parking record.
 * @returns {string[]} Card lines.
 */
export function parkingCardDetails(record) {
  const lines = [
    TYPE_LABELS[record.type]
      ? `${t('PARKING')} · ${t(TYPE_LABELS[record.type])}`
      : t('PARKING'),
  ];
  if (record.free !== null) {
    const total = record.liveCapacity || record.capacity;
    lines.push(
      total
        ? t('{free} FREE OF {capacity}', {
            free: formatNumber(record.free),
            capacity: formatNumber(total),
          })
        : t('{free} FREE', { free: formatNumber(record.free) }),
    );
    if (record.updatedAt !== null)
      lines.push(
        t('LIVE · UPDATED {age}', {
          age: formatCockpitBriefAge(new Date(record.updatedAt).toISOString()),
        }),
      );
  } else {
    lines.push(
      record.capacity !== null
        ? tn(
            record.capacity,
            '{count} SPACE · NO LIVE COUNT',
            '{count} SPACES · NO LIVE COUNT',
            { count: formatNumber(record.capacity) },
          )
        : t('NO LIVE COUNT'),
    );
  }
  const reserved = [
    record.disabled
      ? tn(
          record.disabled,
          '{count} DISABLED SPACE',
          '{count} DISABLED SPACES',
          {
            count: formatNumber(record.disabled),
          },
        )
      : '',
    record.charging
      ? tn(
          record.charging,
          '{count} CHARGING SPACE',
          '{count} CHARGING SPACES',
          {
            count: formatNumber(record.charging),
          },
        )
      : '',
  ].filter(Boolean);
  if (reserved.length) lines.push(reserved.join(' · '));
  if (record.operator) lines.push(record.operator);
  if (record.address) lines.push(record.address);
  lines.push(
    record.contributor
      ? // i18n-ignore: attribution text is shown as the licensor requires
        `MobiData BW · ParkAPI, dl-de/by-2-0 · ${record.contributor}`
      : // i18n-ignore: attribution text is shown as the licensor requires
        'MobiData BW · ParkAPI, dl-de/by-2-0',
  );
  return lines;
}

/**
 * Own one parking display: its viewport requests, the point set, click
 * selection and the selected site's card. A source reads a bounded box with
 * an AbortSignal and resolves { records, zoomIn, partial, saturated,
 * observedAt }; records come from `normalizeParkingSite` (plus a
 * `contributor`). Provider decoding stays in the source.
 *
 * The sites are one point set of the draw port, clicks come from the input
 * dispatcher and the card is an overlay entry, so the layer holds no engine
 * object.
 */
export function createParkingLayer({
  source,
  overlayHost = null,
  picking = null,
  openExternal = null,
  credits = null,
  groundFloor = null,
  // The shared selection store: every drawn site is a record in it, so a
  // pick names the site (the Context panel, voice, the Cockpit) and a
  // selected site answers "what's selected".
  context = null,
  // The clicks on the globe: the application's input dispatcher.
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getSites !== 'function')
    throw new TypeError('Parking requires a parking-site source');

  const state = {
    viewer: null,
    /** The draw port's point set, one item per site. */
    points: null,
    /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
    panel: null,
    enabled: false,
    /** Displayed sites by id. */
    records: new Map(),
    selectedId: null,
    /** The context carrier of each displayed site, by id. */
    carriers: new Map(),
    request: null,
    loading: false,
    debounceTimer: null,
    pollTimer: null,
    moveEndRemove: null,
    removeClicks: null,
    lastUpdate: null,
    /** Newest live reading among the displayed sites. */
    observedAt: null,
    error: null,
    status: 'idle',
    stale: false,
    partial: false,
    saturated: false,
  };

  const requestRender = (reason) =>
    state.viewer && findFrame(state.viewer)?.requestRender(reason);
  const notifyRow = () => state.panel?.invalidate();

  /**
   * A box around the ground at the view centre, sized by the camera range.
   * The horizon rectangle of a tilted view spans far past what is legible, so
   * it is only the fallback for a renderer that cannot pick the ellipsoid.
   * @returns {{south:number, west:number, north:number, east:number}|null}
   */
  function viewBox() {
    const viewer = state.viewer;
    const camera = cameraOf(viewer);
    if (
      typeof findQuery(viewer)?.pickEllipsoid === 'function' &&
      canvasOf(viewer)
    ) {
      const focus = groundAtViewCentre(viewer);
      // Over sky there is no ground to read around.
      if (!focus) return null;
      const range = distance(camera.pose().position, focus.position);
      const latSpan = Math.max(500, range) / 111_320;
      const lonSpan = latSpan / Math.cos((focus.lat * Math.PI) / 180);
      if (
        !Number.isFinite(latSpan + lonSpan) ||
        Math.abs(focus.lat) + latSpan > 85 ||
        Math.abs(focus.lon) + lonSpan > 180
      )
        return null;
      return {
        south: focus.lat - latSpan,
        west: focus.lon - lonSpan,
        north: focus.lat + latSpan,
        east: focus.lon + lonSpan,
      };
    }
    const box = camera.viewRectangle();
    // A rectangle across the antimeridian is never city-scale.
    return box && box.east > box.west ? box : null;
  }

  /** The point a site draws as, white and larger while selected. */
  function pointOf(record, selected) {
    return {
      id: record.id,
      pos: fromDegrees(record.longitude, record.latitude),
      height: 'clampGround',
      pixelSize: pointSize(record) + (selected ? 4 : 0),
      color: selected ? '#ffffff' : BAND_STYLE[occupancyBand(record)].color,
      outlineColor: 'rgba(0, 0, 0, 0.8)',
      outlineWidth: 1,
      // The context carrier: what a pick hands to point-and-ask.
      meta: state.carriers.get(record.id),
      // The renderer hides the far side of the globe, and terrain must not
      // swallow a garage: depth testing is off.
      disableDepthTest: Number.POSITIVE_INFINITY,
    };
  }

  /** Draw one site as selected or not. */
  function highlight(id, selected) {
    const record = state.records.get(id);
    if (record) state.points?.upsert([pointOf(record, selected)]);
  }

  /** The point the card leads to: the cached floor, else sea level. */
  function anchorFor(record) {
    const floor = groundFloor?.cachedGroundFloor?.(
      record.latitude,
      record.longitude,
    );
    return fromDegrees(
      record.longitude,
      record.latitude,
      Number.isFinite(floor) && floor >= MIN_FLOOR_M && floor <= MAX_FLOOR_M
        ? floor
        : 0,
    );
  }

  /** Show the selected site's card, or refresh it in place. */
  function publishCard() {
    const record = state.records.get(state.selectedId);
    if (!record || !overlayHost) return;
    overlayHost.setEntries(
      PARKING_OVERLAY_SOURCE_ID,
      [
        selectedCard({
          id: `parking-card:${record.id}`,
          title: record.name || t('Parking site'),
          details: parkingCardDetails(record),
          accent: BAND_STYLE[occupancyBand(record)].color,
          position: anchorFor(record),
        }),
      ],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(PARKING_OVERLAY_SOURCE_ID, true);
    requestRender('parking-card');
  }

  /** Run a context store call; no store (no window) leaves the card alone. */
  function withContext(call) {
    if (!context) return;
    try {
      call(context);
    } catch {
      // No context store: the card still shows.
    }
  }

  /** Describe `record` to the shared store through its carrier. */
  function registerContext(carrier, record) {
    withContext((store) =>
      store.registerEntityContext(carrier, {
        id: record.id,
        layerId: LAYER_ID,
        // i18n-ignore: provider and service names stay as published
        layerName: 'Parking',
        source: source.attribution?.description || source.label,
        // Hidden with the layer: the context store reads its `show`.
        dataSource: state.points,
        label: record.name || t('Parking site'),
        latitude: record.latitude,
        longitude: record.longitude,
        properties: {
          name: record.name,
          type: record.type,
          capacity: record.capacity,
          free: record.free,
          updatedAt: record.updatedAt,
        },
      }),
    );
  }

  function releaseSelection({ evicted = false } = {}) {
    if (!state.selectedId) return;
    highlight(state.selectedId, false);
    state.selectedId = null;
    withContext((store) =>
      store.clearSelectedEntityContextForLayer(LAYER_ID, { evicted }),
    );
    overlayHost?.clearSource(PARKING_OVERLAY_SOURCE_ID);
    notifyRow();
    requestRender('parking-card');
  }

  function selectRecord(id) {
    if (!state.records.has(id)) return false;
    if (state.selectedId && state.selectedId !== id)
      highlight(state.selectedId, false);
    state.selectedId = id;
    highlight(id, true);
    withContext((store) => store.selectEntityContext(state.carriers.get(id)));
    publishCard();
    notifyRow();
    return true;
  }

  /** Show `records`; a card follows its site, or closes with it. */
  function renderRecords(records) {
    state.records = new Map(records.map((record) => [record.id, record]));
    // One carrier per site, kept while the site stays in view.
    const carriers = new Map();
    for (const record of records) {
      const carrier = state.carriers.get(record.id) ?? { show: true };
      carriers.set(record.id, carrier);
      registerContext(carrier, record);
    }
    state.carriers = carriers;
    withContext((store) =>
      store.removeEntityContextsForLayer(LAYER_ID, {
        retainIds: new Set(carriers.keys()),
      }),
    );
    // A read without the selected site closes its card (flying from one city
    // to another replaces every record); one that still has it refreshes the
    // card's free count.
    if (state.selectedId && !state.records.has(state.selectedId))
      releaseSelection({ evicted: true });
    state.points.set(
      records.map((record) => pointOf(record, record.id === state.selectedId)),
    );
    if (state.selectedId) publishCard();
    if (state.records.size)
      credits?.registerDynamicCredit?.(state.viewer, credits.PARKING_CREDIT);
    requestRender('parking-render');
  }

  function clearRendered() {
    releaseSelection({ evicted: true });
    state.records = new Map();
    state.carriers = new Map();
    withContext((store) => store.removeEntityContextsForLayer(LAYER_ID));
    state.points?.set([]);
    requestRender('parking-render');
  }

  function focusNearest() {
    if (!state.enabled || !state.viewer || isFollowing(state.viewer))
      return false;
    const camera = cameraOf(state.viewer);
    const eye = camera.pose().position;
    let nearest = null,
      best = Infinity;
    for (const record of state.records.values()) {
      const candidate = distance(
        eye,
        fromDegrees(record.longitude, record.latitude),
      );
      if (candidate < best) {
        nearest = record;
        best = candidate;
      }
    }
    if (!nearest || !selectRecord(nearest.id)) return false;
    camera.flyToBounds(
      { center: anchorFor(nearest), radius: 30 },
      {
        durationS: 1.2,
        offset: {
          heading: camera.pose().heading || 0,
          pitch: -Math.PI / 4,
          range: 800,
        },
      },
    );
    return true;
  }

  function openSelectedPage() {
    const url = state.records.get(state.selectedId)?.url;
    if (!state.enabled || !url || !openExternal) return false;
    openExternal(url);
    return true;
  }

  function showZoomIn() {
    clearRendered();
    state.status = 'zoom-in';
    state.error = null;
    state.stale = false;
    state.partial = false;
    state.saturated = false;
    state.observedAt = null;
  }

  function scheduleLoad() {
    if (!state.enabled) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      loadSites();
    }, REQUEST_DEBOUNCE_MS);
  }

  async function loadSites() {
    if (!state.enabled || !state.viewer) return false;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    // A request for a view the user has left must not replace this one.
    state.request?.abort();
    state.request = null;
    const box = viewBox();
    if (!box) {
      // Over sky, or a view too wide to hold a city: the row asks to zoom
      // in. That is a state of the layer, not a failed update, so enabling
      // it from a whole-Earth view works.
      state.loading = false;
      showZoomIn();
      notifyRow();
      return true;
    }
    const request = new AbortController();
    state.request = request;
    state.loading = true;
    notifyRow();
    requestRender('parking-status');
    try {
      const snapshot = await source.getSites(box, { signal: request.signal });
      // A superseded or aborted request must not touch the scene, and neither
      // must one that lands after the layer was switched off.
      if (request.signal.aborted || state.request !== request || !state.enabled)
        return false;
      if (snapshot.zoomIn) {
        showZoomIn();
        return true;
      }
      renderRecords(snapshot.records);
      state.lastUpdate = Date.now();
      state.observedAt = snapshot.observedAt ?? null;
      state.error = null;
      state.stale = false;
      state.partial = snapshot.partial === true;
      state.saturated = snapshot.saturated === true;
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
      state.error = error?.message || msg('Parking source unavailable');
      // Sites from an earlier read stay up and are reported as such.
      state.stale = state.records.size > 0;
      state.status = state.stale ? 'stale' : 'unavailable';
      console.warn('[Data:Parking] Refresh failed:', state.error);
      return false;
    } finally {
      if (state.request === request) {
        state.request = null;
        state.loading = false;
      }
      notifyRow();
      requestRender('parking-status');
    }
  }

  function bandCounts() {
    const counts = { free: 0, filling: 0, full: 0, static: 0 };
    for (const record of state.records.values())
      counts[occupancyBand(record)] += 1;
    return counts;
  }

  function onClick(click) {
    if (!state.enabled || !isPointerFree()) return;
    // Another layer's card painted on top takes the click: the markers under
    // it do not act, and the selection stays.
    if (picking?.isUnderOtherCard(click, [PARKING_OVERLAY_SOURCE_ID])) return;
    // Read from what is exactly under the click: a touch's wider contact
    // search would pick a site the tap missed.
    const pickId = click.topHit ? picking?.resolvePickId(click.topHit) : null;
    if (typeof pickId === 'string' && state.records.has(pickId)) {
      // Clicking the selected site again releases it.
      if (pickId === state.selectedId) releaseSelection();
      else selectRecord(pickId);
      return;
    }
    // Another layer's object is not empty map: leave the selection alone.
    if (pickId && picking?.isOwnedByOtherLayer(LAYER_ID, pickId)) return;
    releaseSelection();
  }

  function installClickHandler() {
    if (state.removeClicks || !state.viewer) return;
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
    name: 'Parking',
    icon: '🅿️',
    source: source.label || 'MobiData BW · ParkAPI',
    // Camera moves drive requests and the layer's own poll refreshes free
    // counts (PARKING_POLL_MS). With no manager interval the manager ticks the
    // row every second, so camera-driven reads show without waiting for a poll.
    updateInterval: 0,
    statsRefreshInterval: 1000,

    init(viewer, { panel = null } = {}) {
      if (state.viewer) throw new Error('Parking layer is already initialized');
      state.viewer = viewer;
      state.panel = panel;
      // One set for every site; the renderer hides the far side of the
      // globe, as the points are drawn with no depth test.
      state.points = drawOf(viewer).points({
        id: `${LAYER_ID}:points`,
        show: false,
        horizonCull: true,
      });
      state.moveEndRemove = cameraOf(viewer).on('moveEnd', scheduleLoad);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      picking?.registerPickOwner(LAYER_ID, (id) => state.records.has(id));
      installClickHandler();
      clearInterval(state.pollTimer);
      state.pollTimer = setInterval(loadSites, PARKING_POLL_MS);
      if (state.points) state.points.show = true;
      // DataLayerManager calls update() right after enable(); it owns the first fetch.
    },

    disable() {
      state.enabled = false;
      // Abort in flight: a response arriving after disable must not redraw.
      state.request?.abort();
      state.request = null;
      state.loading = false;
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      state.removeClicks?.();
      state.removeClicks = null;
      picking?.unregisterPickOwner(LAYER_ID);
      clearRendered();
      if (state.points) state.points.show = false;
      state.status = 'idle';
      state.error = null;
      state.stale = false;
      state.partial = false;
      state.saturated = false;
      state.observedAt = null;
    },

    update() {
      return loadSites();
    },

    destroy() {
      layer.disable();
      source.destroy?.();
      state.moveEndRemove?.();
      state.moveEndRemove = null;
      state.points?.dispose();
      state.points = null;
      state.panel = null;
      state.viewer = null;
      state.lastUpdate = null;
    },

    getRowControls() {
      const selected = state.records.get(state.selectedId);
      const counts = bandCounts();
      return {
        chips: [
          {
            id: 'find-parking',
            label: t('SHOW NEAREST', { context: 'parking' }),
            title: isFollowing(state.viewer)
              ? t(
                  'Stop following the current object before navigating to a parking site',
                )
              : t(
                  'Move to the nearest loaded parking site and show its details',
                ),
            disabled:
              !state.enabled ||
              !state.records.size ||
              isFollowing(state.viewer),
            onClick: focusNearest,
          },
          {
            id: 'parking-page',
            label: t('OPERATOR PAGE'),
            title: selected?.url
              ? t("Open the selected site's page from its operator")
              : t('Select a parking site that publishes a page'),
            disabled: !state.enabled || !selected?.url,
            onClick: openSelectedPage,
          },
        ],
        legend: BAND_ORDER.map((band) => ({
          label: t(BAND_STYLE[band].label),
          color: BAND_STYLE[band].color,
          count: counts[band],
          ...(band === 'static'
            ? {
                blurb: t(
                  'Car parks and garages published by ParkAPI, mostly in Baden-Württemberg. Colour is the share of spaces free where the operator reports a live count; grey sites publish only their capacity. Kerbside street parking is not shown.',
                ),
              }
            : {}),
        })),
      };
    },

    getStats() {
      const count = state.records.size;
      const live = count - bandCounts().static;
      return {
        count,
        countLabel:
          state.enabled && state.status !== 'zoom-in'
            ? count
              ? tn(
                  count,
                  '{count} site · {live} live',
                  '{count} sites · {live} live',
                  {
                    live: formatNumber(live),
                  },
                )
              : tn(count, '{count} site', '{count} sites')
            : '',
        lastUpdate: state.lastUpdate,
        // The newest free count the operators reported, not the fetch time.
        observedAt: state.observedAt,
        stale: state.stale,
        partial: state.partial,
        saturated: state.saturated,
        error: state.error,
        status: state.status,
        loading: state.loading,
        loadingLabel: state.loading
          ? t('loading parking sites')
          : state.status === 'zoom-in'
            ? t('Zoom in to load parking sites')
            : [
                state.stale ? t('Showing cached locations') : '',
                state.saturated ? t('Coverage limited — zoom in') : '',
                state.status === 'empty'
                  ? t('No ParkAPI coverage in this view')
                  : '',
              ]
                .filter(Boolean)
                .join(' · '),
      };
    },
  };
  return layer;
}
