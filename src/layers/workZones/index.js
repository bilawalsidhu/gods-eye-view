import { entityRecord } from '../../data/entityRecords.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { inputFor } from '../../input/dispatcher.js';
import { msg, t } from '../../i18n/index.js';
import { hexColor } from '../../render/color.js';
import { drawOf } from '../../render/rendererOf.js';
import { translateFeedError } from '../../ui/statusText.js';
import {
  feedSummary,
  workZoneBand,
  workZoneCardModel,
  workZoneCountLabel,
  workZoneLegend,
} from './presentation.js';
export * from './presentation.js';
export { createWorkZoneSource } from './source.js';

const LAYER_ID = 'work-zones';
const ENTITY_PREFIX = 'work-zones:';
/** Ground plausibility window for a card anchor read from the floor cache. */
const MIN_FLOOR_M = -500;
const MAX_FLOOR_M = 10_000;
/**
 * Markers nearer than this draw over terrain and buildings; further ones are
 * depth-tested, so a continental view never shows markers through the globe.
 */
const MARKER_DEPTH_TEST_M = 50_000;
const SELECTED_COLOR = '#ffffff';
const DASH_LENGTH_PX = 12;
const MARKER_OUTLINE = Object.freeze([0, 0, 0, 0.8]);
/** Each layer's draw sets carry its own number, so several share a renderer. */
let instances = 0;

const markerEntityId = (eventId) => `${ENTITY_PREFIX}${eventId}`;
const roadLabel = (event) => event.roads.join(' / ') || t('Unnamed road');

/**
 * Own the US work zone display: the shared WZDx snapshot, ground-clamped
 * lines and markers coloured by lane impact, click selection and its card.
 * A source resolves { feeds, events, ageMs, linesDropped } (source.js).
 *
 * Lines and markers are items of two renderer draw sets (`drawOf(viewer)`)
 * made at `init`, and clicks arrive through `inputFor(viewer)`. The selected
 * event is a context record whose carrier object holds the card the tracked
 * readout paints.
 */
export function createWorkZonesLayer({ source, services } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Work zones require a snapshot source');
  const { governorRequestRender } = services.render;
  const {
    isOwnedByOtherLayer,
    isUnderOtherCard,
    registerPickOwner,
    unregisterPickOwner,
  } = services.picking;
  const {
    clearSelectedEntityContextForLayer,
    getSelectedEntityContext,
    registerEntityContext,
    removeEntityContextsForLayer,
    selectEntityContext,
  } = services.context;

  const state = {
    viewer: null,
    /** The draw sets: every line, and every marker. */
    sets: null,
    enabled: false,
    /** Displayed events by id, with their draw item ids and signature. */
    events: new Map(),
    /** Draw item id → event id, for picks on markers and lines alike. */
    owners: new Map(),
    feeds: [],
    publishers: new Map(),
    selectedId: null,
    request: null,
    loading: false,
    removeClicks: null,
    lastUpdate: null,
    observedAt: null,
    linesDropped: 0,
    error: null,
    status: 'idle',
    stale: false,
    partial: false,
  };

  /** One line's draw item, white and wider while its event is selected. */
  function lineItem(entry, line, index, selected) {
    const band = workZoneBand(entry.event);
    const color = selected
      ? hexColor(SELECTED_COLOR, 1)
      : hexColor(band.color, band.alpha);
    return {
      id: entry.lineIds[index],
      positions: line.map(([longitude, latitude]) =>
        fromDegrees(longitude, latitude),
      ),
      widthPx: selected ? band.width + 2 : band.width,
      mode: 'draped',
      style: band.dashed
        ? { kind: 'dash', color, length: DASH_LENGTH_PX }
        : { kind: 'solid', color },
    };
  }

  /** The marker's draw item, larger and white while its event is selected. */
  function markerItem(entry, selected) {
    const band = workZoneBand(entry.event);
    const [longitude, latitude] = entry.event.anchor;
    return {
      id: entry.markerId,
      pos: fromDegrees(longitude, latitude),
      height: 'clampGround',
      pixelSize: selected ? band.pixelSize + 5 : band.pixelSize,
      color: hexColor(selected ? SELECTED_COLOR : band.color, 1),
      outlineColor: MARKER_OUTLINE,
      outlineWidth: 1,
      disableDepthTest: MARKER_DEPTH_TEST_M,
    };
  }

  function entryFor(event, signature) {
    const markerId = markerEntityId(event.id);
    return {
      event,
      signature,
      markerId,
      lineIds: event.lines.map((_, index) => `${markerId}|line|${index}`),
      // What the context record and the tracked readout hold for the event.
      carrier: { id: markerId, show: true },
      selectedCard: false,
    };
  }

  function ownEntry(entry) {
    state.owners.set(entry.markerId, entry.event.id);
    for (const id of entry.lineIds) state.owners.set(id, entry.event.id);
  }

  /** Forget an entry's picks; the caller removes its draw items. */
  function forgetEntry(entry) {
    state.owners.delete(entry.markerId);
    for (const id of entry.lineIds) state.owners.delete(id);
  }

  /** Draw one event's marker and lines, selected or not. */
  function writeEntry(entry, selected) {
    state.sets.markers.upsert([markerItem(entry, selected)]);
    if (entry.lineIds.length)
      state.sets.lines.upsert(
        entry.event.lines.map((line, index) =>
          lineItem(entry, line, index, selected),
        ),
      );
  }

  /** Show `events`, sending the renderer only what changed since the last. */
  function renderEvents(events) {
    const next = new Map();
    const incoming = new Set(events.map((event) => event.id));
    const removedMarkers = [];
    const removedLines = [];
    const markers = [];
    const lines = [];
    for (const [id, entry] of state.events) {
      if (incoming.has(id)) continue;
      removedMarkers.push(entry.markerId);
      removedLines.push(...entry.lineIds);
      forgetEntry(entry);
    }
    for (const event of events) {
      const previous = state.events.get(event.id);
      const signature = JSON.stringify(event);
      if (previous?.signature === signature) {
        next.set(event.id, previous);
        continue;
      }
      const entry = entryFor(event, signature);
      if (previous) {
        // The same event with other facts: its items are drawn again, and a
        // line it no longer has goes.
        const kept = new Set(entry.lineIds);
        removedLines.push(...previous.lineIds.filter((id) => !kept.has(id)));
        forgetEntry(previous);
      }
      ownEntry(entry);
      const selected = event.id === state.selectedId;
      markers.push(markerItem(entry, selected));
      event.lines.forEach((line, index) =>
        lines.push(lineItem(entry, line, index, selected)),
      );
      next.set(event.id, entry);
    }
    if (removedMarkers.length) state.sets.markers.remove(removedMarkers);
    if (removedLines.length) state.sets.lines.remove(removedLines);
    if (markers.length) state.sets.markers.upsert(markers);
    if (lines.length) state.sets.lines.upsert(lines);
    state.events = next;
    if (state.selectedId) {
      const entry = next.get(state.selectedId);
      // A refresh without the selected event closes its card; a changed one
      // reopens it on the new items.
      if (!entry) releaseSelection();
      else if (!entry.selectedCard) publishCard(entry);
    }
    governorRequestRender('work-zones-render');
  }

  function clearRendered() {
    releaseSelection();
    state.sets?.markers.clear();
    state.sets?.lines.clear();
    state.events = new Map();
    state.owners = new Map();
    governorRequestRender('work-zones-render');
  }

  /** The point the card leads to: the cached floor, else sea level. */
  function anchorFor(event) {
    const [longitude, latitude] = event.anchor;
    const floor = services.groundFloor?.cachedGroundFloor?.(
      latitude,
      longitude,
    );
    return fromDegrees(
      longitude,
      latitude,
      Number.isFinite(floor) && floor >= MIN_FLOOR_M && floor <= MAX_FLOOR_M
        ? floor
        : 0,
    );
  }

  /** Open the card of an event whose items are already drawn selected. */
  function publishCard(entry) {
    for (const other of state.events.values()) other.selectedCard = false;
    entry.selectedCard = true;
    const { event, carrier } = entry;
    const anchor = anchorFor(event);
    const publisher = state.publishers.get(event.feed) ?? event.feed ?? 'WZDx';
    const record = entityRecord(carrier);
    record.trackedId = entry.markerId;
    record.displayPosition = () => anchor;
    record.labelModel = workZoneCardModel(event, { publisher });
    // Only the selected event is a context record: four thousand markers
    // would otherwise sit in the shared store for nothing.
    registerEntityContext(carrier, {
      id: entry.markerId,
      layerId: LAYER_ID,
      // Hidden with the layer: the context store reads its `show`.
      dataSource: state.sets.markers,
      layerName: 'US Work Zones',
      source: publisher,
      label: roadLabel(event),
      latitude: event.anchor[1],
      longitude: event.anchor[0],
      properties: {
        type: event.type,
        impact: event.impact,
        direction: event.direction,
        start: event.start,
        end: event.end,
      },
    });
    selectEntityContext(carrier);
  }

  function selectEvent(id) {
    const entry = state.events.get(id);
    if (!entry) return false;
    if (state.selectedId && state.selectedId !== id) releaseSelection();
    state.selectedId = id;
    writeEntry(entry, true);
    publishCard(entry);
    governorRequestRender('work-zones-selection');
    return true;
  }

  /** Drop this layer's selection; another layer's newer one stays intact. */
  function releaseSelection() {
    if (!state.selectedId) return;
    const entry = state.events.get(state.selectedId);
    if (entry) {
      entry.selectedCard = false;
      writeEntry(entry, false);
    }
    state.selectedId = null;
    clearSelectedEntityContextForLayer(LAYER_ID);
    removeEntityContextsForLayer(LAYER_ID);
    governorRequestRender('work-zones-selection');
  }

  /** Another layer or a voice action took the shared selection. */
  function syncContextSelection() {
    if (
      state.selectedId &&
      getSelectedEntityContext()?.id !== markerEntityId(state.selectedId)
    )
      releaseSelection();
  }

  /** The event a click's draw hit belongs to: an item of this layer's sets. */
  function pickedEventId(hit) {
    if (!hit || hit.surface || !state.sets) return null;
    if (hit.set !== state.sets.markers.id && hit.set !== state.sets.lines.id)
      return null;
    return state.owners.get(hit.id) ?? null;
  }

  /** A click is heard only while the layer is on and no tool holds the pointer. */
  function onClick(click) {
    // Another layer's card painted on top takes the click: the item under it
    // does not act, and the click is not empty space either.
    if (isUnderOtherCard(click)) return;
    const id = pickedEventId(click.drawHit);
    if (id) {
      // A camera drag that ends near its start is not a selection.
      if (!isTrackingSelectionGesture(click.gesture)) return;
      // Clicking the selected work zone again releases it.
      if (id === state.selectedId) releaseSelection();
      else selectEvent(id);
      return;
    }
    // Another layer's object is not empty map: leave the selection alone.
    if (click.id && isOwnedByOtherLayer(LAYER_ID, click.id)) return;
    releaseSelection();
  }

  function updateFeeds(feeds) {
    state.feeds = feeds;
    state.publishers = new Map(feeds.map((feed) => [feed.id, feed.publisher]));
    const shown = feeds.filter((feed) => feed.status !== 'unavailable');
    state.partial =
      shown.length < feeds.length || feeds.some((f) => f.status === 'stale');
    // Stale when nothing is live: every event shown is from an earlier read.
    state.stale = shown.length > 0 && !feeds.some((f) => f.status === 'live');
    const ages = shown.map((feed) => feed.ageMs).filter(Number.isFinite);
    state.observedAt = ages.length ? Date.now() - Math.max(...ages) : null;
  }

  async function load() {
    if (!state.enabled || !state.viewer) return false;
    state.request?.abort();
    const request = new AbortController();
    state.request = request;
    state.loading = true;
    governorRequestRender('work-zones-status');
    try {
      const snapshot = await source.getSnapshot({ signal: request.signal });
      // A superseded or aborted read must not touch the scene, and neither
      // must one that lands after the layer was switched off.
      if (request.signal.aborted || state.request !== request || !state.enabled)
        return false;
      updateFeeds(snapshot.feeds);
      renderEvents(snapshot.events);
      state.linesDropped = snapshot.linesDropped;
      state.lastUpdate = Date.now();
      state.error = null;
      state.status = state.events.size ? 'ready' : 'empty';
      return true;
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        request.signal.aborted ||
        state.request !== request ||
        !state.enabled
      )
        return false;
      state.error = error?.message || msg('Work zone source unavailable');
      // Events from an earlier read stay up and are reported as such.
      state.stale = state.events.size > 0;
      state.status = state.stale ? 'stale' : 'unavailable';
      console.warn('[Data:WorkZones] Refresh failed:', state.error);
      return false;
    } finally {
      if (state.request === request) {
        state.request = null;
        state.loading = false;
      }
      governorRequestRender('work-zones-status');
    }
  }

  const layer = {
    id: LAYER_ID,
    name: 'US Work Zones',
    icon: '🚧',
    // English in layer state; the layer row translates it.
    source: source.label || msg('WZDx · US state DOTs'),
    // The proxy rebuilds its shared snapshot at most every five minutes.
    updateInterval: 300_000,
    statsRefreshInterval: 1000,

    init(viewer) {
      if (state.viewer)
        throw new Error('Work zone layer is already initialized');
      state.viewer = viewer;
      const draw = drawOf(viewer);
      const prefix = `${LAYER_ID}:${++instances}`;
      // Lines drape on terrain and 3D tiles; markers clamp to them. Both are
      // shown only while the layer is enabled.
      state.sets = {
        lines: draw.lines({
          id: `${prefix}:lines`,
          clampTo: 'both',
          show: false,
        }),
        markers: draw.points({
          id: `${prefix}:markers`,
          clampTo: 'both',
          show: false,
        }),
      };
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.addEventListener?.(event, syncContextSelection);
    },

    enable() {
      if (state.enabled) return;
      state.enabled = true;
      registerPickOwner(LAYER_ID, (id) => state.owners.has(id));
      state.sets.lines.show = state.sets.markers.show = true;
      state.removeClicks = inputFor(state.viewer).onClick(onClick);
      // DataLayerManager calls update() right after enable(); it owns the first fetch.
    },

    disable() {
      state.enabled = false;
      // Abort in flight: a response arriving after disable must not redraw.
      state.request?.abort();
      state.request = null;
      state.loading = false;
      state.removeClicks?.();
      state.removeClicks = null;
      unregisterPickOwner(LAYER_ID);
      clearRendered();
      if (state.sets) state.sets.lines.show = state.sets.markers.show = false;
      state.status = 'idle';
      state.error = null;
      state.stale = false;
      state.partial = false;
      state.feeds = [];
    },

    update() {
      return load();
    },

    /**
     * The context id an item of this layer's sets is picked as: the event's
     * marker id, for its marker and each of its lines alike. Null for an id
     * that is not (or no longer) an event.
     */
    recordIdForPick(pickId) {
      const eventId = state.owners.get(pickId);
      return eventId === undefined ? null : markerEntityId(eventId);
    },

    /** What the context names an event by: its road and where it is. */
    findByQuery(id) {
      const entry = state.events.get(state.owners.get(String(id)));
      if (!entry) return null;
      return {
        name: roadLabel(entry.event),
        latitude: entry.event.anchor[1],
        longitude: entry.event.anchor[0],
      };
    },

    destroy() {
      this.disable();
      for (const event of [
        'gev:entity-selected',
        'gev:entity-selection-cleared',
      ])
        globalThis.window?.removeEventListener?.(event, syncContextSelection);
      state.sets?.lines.dispose();
      state.sets?.markers.dispose();
      state.sets = null;
      state.viewer = null;
      state.lastUpdate = null;
      state.observedAt = null;
    },

    getRowControls() {
      const events = [...state.events.values()].map((entry) => entry.event);
      const summary = state.feeds.length ? feedSummary(state.feeds) : '';
      return {
        chips: [],
        info: [
          summary ? translateFeedError(summary) : '',
          state.linesDropped
            ? t('{count} long work zones shown as markers only', {
                count: state.linesDropped,
              })
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
        infoTitle: t(
          'US state DOT Work Zone Data Exchange (WZDx) feeds, read by this server every five minutes and shared by every viewer. Only states with a keyless, CC0 feed are included; elsewhere the map is empty because no feed is read, not because there is no work.',
        ),
        legend: workZoneLegend(events),
      };
    },

    getStats() {
      const count = state.events.size;
      return {
        count,
        countLabel: state.enabled && count ? workZoneCountLabel(count) : '',
        lastUpdate: state.lastUpdate,
        // When the oldest feed shown was read upstream, not when it arrived.
        observedAt: state.observedAt,
        stale: state.stale,
        partial: state.partial,
        error: state.error,
        status: state.status,
        loading: state.loading,
        feeds: state.feeds.map(({ id, status, count: feedCount }) => ({
          id,
          status,
          count: feedCount,
        })),
        loadingLabel: state.loading
          ? t('loading work zones')
          : state.status === 'empty'
            ? t('No current work zones in the configured feeds')
            : '',
      };
    },
  };
  return layer;
}
