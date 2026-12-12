import { entityRecord } from '../../data/entityRecords.js';
import { isFollowing } from '../../data/followed.js';
import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import { distance, fromDegrees } from '../../geo/index.js';
import { inputFor } from '../../input/dispatcher.js';
import { cameraOf, drawOf, findCredits } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { formatCockpitCoordinate } from '../../ui/cockpitPresentation.js';
import { msg, t, tn } from '../../i18n/index.js';
export * from './records.js';
export {
  createChargingSource,
  chargingViewFits,
  CHARGING_MAX_TILES,
  CHARGING_STATION_LIMIT,
} from './source.js';

const LAYER_ID = 'ev-charging';
const REQUEST_DEBOUNCE_MS = 300;
/** The layer's own poll, which retries a failed view. */
export const EV_POLL_MS = 300_000;
/** Lime marks power, apart from the cyan ALPR badges and data centers. */
const EV_COLOR = '#9dff5c';
const OUTLINE = Object.freeze([0, 0, 0, 0.8]);
const DOT_PX = 9;
const SELECTED_PX = 13;
/** Ground plausibility window for a card anchor read from the floor cache. */
const MIN_FLOOR_M = -500;
const MAX_FLOOR_M = 10_000;
/** Metres in a degree of latitude, to size the box around the view centre. */
const METRES_PER_DEGREE = 111_320;

let instances = 0;

/**
 * Own one EV charging display: its viewport requests, point markers, click
 * selection and readout card. A source reads a bounded box with an
 * AbortSignal and resolves { records, zoomIn, partial, saturated, observedAt };
 * records carry a stable string id, latitude / longitude in degrees and the
 * name as published (or null). Provider decoding stays in the source.
 * @param {object} options
 * @param {object} options.source The station source.
 * @param {object} options.services The application's render, picking,
 *   context and ground-floor services.
 * @param {(viewer: object) => {onClick: Function}} [options.input] The
 *   globe's clicks: the application's input dispatcher.
 */
export function createEvChargingLayer({
  source,
  services,
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getStations !== 'function')
    throw new TypeError('EV charging requires a station source');
  const { governorRequestRender } = services.render;
  const { registerPickOwner, unregisterPickOwner, isUnderOtherCard } =
    services.picking;
  const {
    clearSelectedEntityContextForLayer,
    getSelectedEntityContext,
    registerEntityContext,
    removeEntityContextsForLayer,
    selectEntityContext,
  } = services.context;

  const state = {
    viewer: null,
    /** The station dots, and the selected station's larger white one. */
    stations: null,
    selected: null,
    enabled: false,
    /** Displayed stations by id. */
    records: new Map(),
    /** One context carrier per displayed station, by id. */
    carriers: new Map(),
    selectedId: null,
    request: null,
    loading: false,
    debounceTimer: null,
    pollTimer: null,
    moveEndRemove: null,
    clickRemove: null,
    /** Off of the credit shown while stations are on the map. */
    creditOff: null,
    notify: null,
    lastUpdate: null,
    /** Planet build time of the displayed stations. */
    observedAt: null,
    error: null,
    status: 'idle',
    stale: false,
    partial: false,
    saturated: false,
  };

  /**
   * A box around the ground at the view centre, sized by the camera range.
   * The horizon rectangle of a tilted view spans far past what is legible, so
   * it is only the fallback for a renderer that cannot pick the ellipsoid.
   * @returns {{south:number, west:number, north:number, east:number}|null}
   */
  function viewBox() {
    const port = cameraOf(state.viewer);
    const ground = groundAtViewCentre(state.viewer);
    if (ground) {
      const range = distance(port.pose().position, ground.position);
      const latSpan = Math.max(500, range) / METRES_PER_DEGREE;
      const lonSpan = latSpan / Math.cos((ground.lat * Math.PI) / 180);
      if (
        !Number.isFinite(latSpan + lonSpan) ||
        Math.abs(ground.lat) + latSpan > 85 ||
        Math.abs(ground.lon) + lonSpan > 180
      )
        return null;
      return {
        south: ground.lat - latSpan,
        west: ground.lon - lonSpan,
        north: ground.lat + latSpan,
        east: ground.lon + lonSpan,
      };
    }
    const box = port.viewRectangle();
    // A rectangle across the antimeridian is never city-scale.
    return box && box.east > box.west ? box : null;
  }

  /** A station's dot, hidden while the selected set draws it larger. */
  function dotItem(record) {
    return {
      id: record.id,
      pos: { lon: record.longitude, lat: record.latitude },
      height: 'clampGround',
      pixelSize: DOT_PX,
      color: EV_COLOR,
      outlineColor: OUTLINE,
      outlineWidth: 1,
      disableDepthTest: Number.POSITIVE_INFINITY,
      show: record.id !== state.selectedId,
    };
  }

  function selectedItem(record) {
    return {
      ...dotItem(record),
      pixelSize: SELECTED_PX,
      color: 'white',
      show: true,
    };
  }

  function registerContext(record) {
    let carrier = state.carriers.get(record.id);
    if (!carrier) {
      carrier = { id: record.id };
      state.carriers.set(record.id, carrier);
    }
    registerEntityContext(carrier, {
      id: record.id,
      layerId: LAYER_ID,
      // Hidden with the layer: the context store reads its `show`.
      dataSource: state.stations,
      layerName: 'EV Charging',
      source: source.attribution?.description || source.label,
      label: record.name || t('EV charging station'),
      latitude: record.latitude,
      longitude: record.longitude,
      properties: { name: record.name },
    });
  }

  /** The on-map credit follows displayed stations, not loading or prompts. */
  function syncCredit() {
    if (!state.records.size || !state.enabled) {
      state.creditOff?.();
      state.creditOff = null;
      return;
    }
    if (state.creditOff || !source.attribution?.href) return;
    state.creditOff =
      findCredits(state.viewer)?.addStatic({
        // i18n-ignore: attribution text is shown as the licensor requires
        text: `EV charging stations: ${source.attribution.text}`,
        href: source.attribution.href,
        inline: false,
      }) ?? null;
  }

  /** Show `records`, keeping the markers of stations that stay in view. */
  function renderRecords(records) {
    const next = new Map(records.map((record) => [record.id, record]));
    const gone = [...state.records.keys()].filter((id) => !next.has(id));
    const changed = records.filter((record) => {
      const before = state.records.get(record.id);
      return (
        !before ||
        before.latitude !== record.latitude ||
        before.longitude !== record.longitude
      );
    });
    state.records = next;
    for (const id of gone) state.carriers.delete(id);
    if (gone.length) state.stations.remove(gone);
    if (changed.length) state.stations.upsert(changed.map(dotItem));
    for (const record of records) registerContext(record);
    removeEntityContextsForLayer(LAYER_ID, { retainIds: new Set(next.keys()) });
    if (state.selectedId) {
      // A read without the selected station also closes its card.
      if (!next.has(state.selectedId)) {
        state.selectedId = null;
        state.selected.clear();
        clearSelectedEntityContextForLayer(LAYER_ID);
      } else if (changed.some((record) => record.id === state.selectedId))
        state.selected.set([selectedItem(next.get(state.selectedId))]);
    }
    syncCredit();
    governorRequestRender('ev-charging-render');
  }

  function clearRendered() {
    state.stations?.clear();
    state.selected?.clear();
    state.records = new Map();
    state.carriers = new Map();
    if (state.selectedId) clearSelectedEntityContextForLayer(LAYER_ID);
    state.selectedId = null;
    removeEntityContextsForLayer(LAYER_ID);
    syncCredit();
    governorRequestRender('ev-charging-render');
  }

  /** The point the readout card leads to: the cached floor, else sea level. */
  function anchorFor(record) {
    const floor = services.groundFloor?.cachedGroundFloor?.(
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

  function selectRecord(id) {
    const record = state.records.get(id);
    const carrier = state.carriers.get(id);
    if (!record || !carrier) return false;
    releaseSelection();
    state.selectedId = id;
    state.stations.upsert([dotItem(record)]);
    state.selected.set([selectedItem(record)]);
    const anchor = anchorFor(record);
    const fields = entityRecord(carrier);
    fields.trackedId = id;
    fields.displayPosition = () => anchor;
    // The name stays as published; only the app's own words translate.
    fields.labelModel = {
      title: record.name || t('EV charging station'),
      details: [
        t('EV CHARGING · OSM MAPPED'),
        `${formatCockpitCoordinate(record.latitude, 'N', 'S', 5)} ${formatCockpitCoordinate(record.longitude, 'E', 'W', 5)}`,
        // i18n-ignore: attribution text is shown as the licensor requires
        '© OpenStreetMap contributors',
      ],
      accent: EV_COLOR,
      cardStyle: 'tactical',
      selected: true,
      leaderStyle: 'elbow',
      anchorRadiusPx: 7,
      anchorRadiusScale: null,
    };
    selectEntityContext(carrier);
    governorRequestRender('ev-charging-selection');
    return true;
  }

  /** Drop this layer's selection; another layer's newer one stays intact. */
  function releaseSelection() {
    const id = state.selectedId;
    if (!id) return;
    state.selectedId = null;
    const record = state.records.get(id);
    state.selected?.clear();
    if (record) state.stations?.upsert([dotItem(record)]);
    clearSelectedEntityContextForLayer(LAYER_ID);
    governorRequestRender('ev-charging-selection');
  }

  /** Another layer or a voice action took the shared selection. */
  function syncContextSelection() {
    if (state.selectedId && getSelectedEntityContext()?.id !== state.selectedId)
      releaseSelection();
  }

  function focusNearest() {
    if (!state.enabled || !state.viewer || isFollowing(state.viewer))
      return false;
    const port = cameraOf(state.viewer);
    const eye = port.pose().position;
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
    port.flyToBounds(
      { center: anchorFor(nearest), radius: 30 },
      {
        durationS: 1.2,
        offset: {
          heading: port.pose().heading || 0,
          pitch: -Math.PI / 4,
          range: 800,
        },
      },
    );
    return true;
  }

  function showZoomIn() {
    clearRendered();
    state.status = 'zoom-in';
    state.error = null;
    state.stale = false;
    state.partial = false;
    state.saturated = false;
  }

  function scheduleLoad() {
    if (!state.enabled) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      loadStations();
    }, REQUEST_DEBOUNCE_MS);
  }

  /**
   * Read the stations for the view. Never resolves `false`: the layer
   * lifecycle fails an enable whose first update answers `false`, and a view
   * with no ground to read, a failed read or one the user has since left
   * leave the layer on, with the row saying why.
   */
  async function loadStations() {
    if (!state.enabled || !state.viewer) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    // A request for a view the user has left must not replace this one.
    state.request?.abort();
    state.request = null;
    const box = viewBox();
    if (!box) {
      state.loading = false;
      showZoomIn();
      state.notify?.();
      return;
    }
    const request = new AbortController();
    state.request = request;
    state.loading = true;
    governorRequestRender('ev-charging-status');
    state.notify?.();
    try {
      const snapshot = await source.getStations(box, {
        signal: request.signal,
      });
      // A superseded or aborted request must not touch the scene, and neither
      // must one that lands after the layer was switched off.
      if (request.signal.aborted || state.request !== request || !state.enabled)
        return;
      if (snapshot.zoomIn) {
        showZoomIn();
        return;
      }
      renderRecords(snapshot.records);
      state.lastUpdate = Date.now();
      state.observedAt = snapshot.observedAt ?? null;
      state.error = null;
      state.stale = false;
      state.partial = snapshot.partial === true;
      state.saturated = snapshot.saturated === true;
      state.status = state.records.size ? 'ready' : 'empty';
      return;
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        request.signal.aborted ||
        state.request !== request ||
        !state.enabled
      )
        return;
      state.error = error?.message || msg('EV charging source unavailable');
      // Markers from an earlier read stay up and are reported as such.
      state.stale = state.records.size > 0;
      state.status = state.stale ? 'stale' : 'unavailable';
      console.warn('[Data:EvCharging] Refresh failed:', state.error);
      return;
    } finally {
      if (state.request === request) {
        state.request = null;
        state.loading = false;
      }
      governorRequestRender('ev-charging-status');
      state.notify?.();
    }
  }

  function installClicks(viewer) {
    state.clickRemove = input(viewer).onClick((click) => {
      // A tool owning the pointer is not asked: the dispatcher skips this.
      if (!state.enabled || cockpitHoldsCamera()) return;
      // Another layer's card or label painted on top takes the click.
      if (isUnderOtherCard(click)) return;
      const hit = click.drawHit;
      const id =
        hit && (hit.set === state.stations.id || hit.set === state.selected.id)
          ? hit.id
          : null;
      if (id && state.records.has(id) && id !== state.selectedId)
        selectRecord(id);
      // Clicking the selected station again or empty map releases it.
      else releaseSelection();
    });
  }

  const layer = {
    id: LAYER_ID,
    name: 'EV Charging',
    icon: '🔌',
    // English in layer state; the layer row translates it.
    source: source.label || msg('OpenStreetMap · community mapped'),
    // Camera moves drive requests and the layer's own poll (EV_POLL_MS)
    // retries a failed view; tiles already read answer from the cache without
    // a request. With no manager interval the manager ticks the row every
    // second, so a camera-driven read shows without waiting for a poll.
    updateInterval: 0,
    statsRefreshInterval: 1000,

    init(viewer, { panel } = {}) {
      if (state.viewer)
        throw new Error('EV charging layer is already initialized');
      state.viewer = viewer;
      state.notify = () => panel?.invalidate?.();
      const draw = drawOf(viewer);
      const prefix = `${LAYER_ID}:${++instances}`;
      state.stations = draw.points({ id: `${prefix}:stations`, show: false });
      state.selected = draw.points({ id: `${prefix}:selected`, show: false });
      state.moveEndRemove = cameraOf(viewer).on('moveEnd', scheduleLoad);
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.addEventListener?.(event, syncContextSelection);
      installClicks(viewer);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      registerPickOwner(LAYER_ID, (id) => state.records.has(id));
      clearInterval(state.pollTimer);
      state.pollTimer = setInterval(loadStations, EV_POLL_MS);
      state.stations.show = true;
      state.selected.show = true;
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
      unregisterPickOwner(LAYER_ID);
      releaseSelection();
      clearRendered();
      if (state.stations) state.stations.show = false;
      if (state.selected) state.selected.show = false;
      state.status = 'idle';
      state.error = null;
      state.stale = false;
      state.partial = false;
      state.saturated = false;
    },

    update() {
      return loadStations();
    },

    destroy() {
      this.disable();
      source.destroy?.();
      state.moveEndRemove?.();
      state.moveEndRemove = null;
      state.clickRemove?.();
      state.clickRemove = null;
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.removeEventListener?.(event, syncContextSelection);
      state.stations?.dispose();
      state.selected?.dispose();
      state.stations = null;
      state.selected = null;
      state.viewer = null;
      state.notify = null;
      state.lastUpdate = null;
      state.observedAt = null;
    },

    getRowControls() {
      const count = state.records.size;
      return {
        chips: [
          {
            id: 'find-charger',
            label: t('SHOW NEAREST'),
            title: isFollowing(state.viewer)
              ? t(
                  'Stop following the current object before navigating to a charging station',
                )
              : t(
                  'Move to the nearest loaded charging station and show its details',
                ),
            disabled: !state.enabled || !count || isFollowing(state.viewer),
            onClick: focusNearest,
          },
        ],
        legend: [
          {
            label: t('Charging stations'),
            color: EV_COLOR,
            count,
            blurb: t(
              'Stations mapped in OpenStreetMap turn white when selected. The map data names them; it carries no sockets, power or live availability.',
            ),
          },
        ],
      };
    },

    getStats() {
      const count = state.records.size;
      return {
        count,
        countLabel:
          state.enabled && state.status !== 'zoom-in'
            ? tn(count, '{count} nearby', '{count} nearby')
            : '',
        lastUpdate: state.lastUpdate,
        // When OpenStreetMap was extracted into the tiles, not when they arrived.
        observedAt: state.observedAt,
        stale: state.stale,
        partial: state.partial,
        saturated: state.saturated,
        error: state.error,
        status: state.status,
        loading: state.loading,
        loadingLabel: state.loading
          ? t('loading charging stations')
          : state.status === 'zoom-in'
            ? t('Zoom in to load charging stations')
            : [
                state.stale ? t('Showing cached locations') : '',
                state.saturated ? t('Coverage limited — zoom in') : '',
                state.status === 'empty'
                  ? t('No charging stations mapped in this area')
                  : '',
              ]
                .filter(Boolean)
                .join(' · '),
      };
    },
  };
  return layer;
}
