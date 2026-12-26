import { createHistoryBudget } from '../../data/contactPlayback.js';
import { createRailSource } from './source.js';
import { createRendering } from './rendering.js';
import { createSelection } from './selection.js';
import { createFocus } from './focus.js';
import { createIngestion } from './ingestion.js';
import { createViewport } from './viewport.js';
import { createControls } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { createRailCockpitSubject } from './cockpitSubject.js';
import { createRouteDisplay } from './routeDisplay.js';
import { createRailSchedules } from './schedules.js';
import { getRegisteredRailFeed } from '../../data/railFeeds.js';
import { DEFAULT_RAIL_CATEGORY_VISIBILITY, RAIL_POLL_MS } from './policy.js';

/** One Rail layer's mutable scene state; nothing is module-global. */
function createState() {
  return {
    _historyBudget: createHistoryBudget(),
    /** The viewer the layer draws on, or null. */
    _viewer: null,
    /** The train icons' draw set, or null. */
    _icons: null,
    /** Whether the icon set draws views of the trains' cars. */
    _views: false,
    /** Whether the icons grow to their trains' true size zoomed in. */
    _trueSize: false,
    _enabled: false,
    _generation: 0,
    /** Removes the camera port listener; null when not listening. */
    _cameraChangedOff: null,
    /** Removes the one-shot look after the camera listener's first tick. */
    _cameraFirstTickOff: null,
    _cameraDebounceTimer: null,
    _altitudeGateOpen: false,
    /** The covered feeds' markers (coverageMarkers.js), or null. */
    _coverage: null,
    /** The shell's camera action for a marker's flight, or null. */
    _runNavigation: null,
    _preRenderRemove: null,
    _renderHeld: false,
    /** Unsubscribes the train-selection click. */
    _clickSubscription: null,
    /** Trains mid-glide; the frame pass walks only these. @type {Set<object>} */
    _moving: new Set(),
    /** feedId → registry entry currently polled. */
    _activeFeeds: new Map(),
    _feedStatus: new Map(),
    _inFlight: new Map(),
    /** train key → runtime entry. */
    _trains: new Map(),
    /**
     * feedId → path pack slot `{status, pack, retryAt, failures}`. Kept
     * across disable/enable, and released with the feed's network and
     * schedule pack once the feed is out of use FEED_RELEASE_AFTER_MS
     * (routeDisplay.js releaseIdleFeeds).
     */
    _pathPacks: new Map(),
    /**
     * The server's feed catalog (GET /api/rail/feeds), which lists a feed
     * that reads its routes from a schedule pack only once that pack is
     * built; null until it loads. Until then only the bundled feeds that
     * need no pack are used, and a catalog that fails is asked for again
     * (viewport.js).
     */
    _catalog: null,
    /** The catalog request in flight: `{controller}`. */
    _catalogRequest: null,
    /** Failed catalog requests in a row, the next try time, and its timer. */
    _catalogFailures: 0,
    _catalogRetryAt: 0,
    _catalogRetryTimer: null,
    /** feedId → faint route network built from that feed's path pack. */
    _networks: new Map(),
    /** Network opacity from camera altitude, 0..1. */
    _networkFade: 0,
    /** The selected train's line, split where the train is. */
    _route: null,
    /** The selected trip's stops and headsign from the stops provider. */
    _trip: null,
    _stopsSignature: '',
    _stopLabelsSignature: '',
    /**
     * Stop → `{lat, lon, h, q, position}` for the selected trip, kept per
     * selection; one on a fallback height (q 0-1) is read again each refresh.
     */
    _stopAnchors: new Map(),
    _categories: { ...DEFAULT_RAIL_CATEGORY_VISIBILITY },
    _selectedKey: null,
    /** When the user last selected a train, even the selected one (ms). */
    _selectedAtMs: null,
    _selectedCardAt: 0,
    _selectedCardText: null,
    /** A feed polled only for the selected train (viewport.js), or null. */
    _heldFeedId: null,
    /**
     * The train a first-person view holds (cockpitSubject.js), or null: its
     * marker, 3D model and card are hidden and the selection stays on it.
     */
    _cockpitSubjectKey: null,
    /**
     * The feed of a held train the feed dropped (ingestion.js), polled until
     * the view takes a train again or lets go (cockpitSubject.js), or null.
     */
    _cockpitLostFeedId: null,
    _revision: 0,
    /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
    _panel: null,
    _lastUpdate: null,
    _error: null,
    /** Whether the train cap (MAX_TRAINS_TOTAL) was reported once. */
    _capWarned: false,
  };
}

/**
 * Construct one Rail layer with its own scene state and supplied services.
 *
 * Trains come from the `/api/rail` proxy (src/sources/railService.js), already
 * filtered to trains and tagged with a category. Every train drawn is where
 * its operator last reported it (GPS or station reports); none is placed or
 * moved from a timetable. Motion between reports is the Transit layer's
 * delayed playback, so a train glides at 1x behind real time along its line
 * instead of jumping between reports.
 *
 * Each layer owns a schedule tier (schedules.js): feeds' optional schedule
 * packs and trip updates, read through the same source for the selected
 * train's stops, headsign and delays. It is the default stops provider:
 *
 *   stops.stopsFor({feedId, tripId, routeId, record}, nowMs)
 *     → {stops: RailTripStop[], headsign?: string} | null
 *   stops.onSelect?(train | null)
 *
 * `stopsFor` is called about once a second while a train is selected,
 * synchronously; it returns null while it has nothing (yet) and loads what it
 * needs on its own. RailTripStop is described in stopLabels.js. Pass
 * `stops: null` to draw the selected line without stops.
 *
 * A train the user selects is centred once through the optional
 * `services.camera` (focus.js); the camera follows it only when asked to (a
 * second click on it, `trackById`), until it is deselected or leaves.
 *
 * @param {{services: object, source?: object,
 *   stops?: {stopsFor: Function, onSelect?: Function}|null}} options
 * @returns {object} The data-layer module the manager registers.
 */
export function createRailLayer({
  services,
  source = createRailSource(),
  stops,
}) {
  if (
    !services?.overlays ||
    !services?.render ||
    !services?.sprites ||
    !services?.ground
  ) {
    throw new TypeError(
      'A rail layer needs overlay, render, sprite and ground services',
    );
  }
  if (typeof source?.requestSnapshot !== 'function')
    throw new TypeError('A rail source needs a snapshot operation');
  if (
    stops !== undefined &&
    stops !== null &&
    typeof stops?.stopsFor !== 'function'
  )
    throw new TypeError('A rail stops provider needs a stopsFor operation');
  const state = createState();
  const parts = {};
  const timetable = createRailSchedules({
    source,
    // The server's catalog says which feeds it can read trip updates for.
    hasTripUpdates: (feedId) => {
      const listed = state._catalog?.find((feed) => feed.id === feedId);
      if (listed) return listed.tripUpdates === true;
      return typeof getRegisteredRailFeed(feedId)?.tripUpdatesUrl === 'string';
    },
    pathPackFor: (feedId) => state._pathPacks.get(feedId)?.pack || null,
  });
  const context = {
    state,
    services,
    parts,
    source,
    timetable,
    stops: stops === undefined ? timetable : stops,
  };
  parts.rendering = createRendering(context);
  parts.routes = createRouteDisplay(context);
  parts.selection = createSelection(context);
  parts.focus = createFocus(context);
  parts.controls = createControls(context);
  parts.ingestion = createIngestion(context);
  parts.viewport = createViewport(context);
  parts.lifecycle = createLifecycle(context);
  parts.cockpit = createRailCockpitSubject(context);

  const layer = Object.assign(
    { updateInterval: RAIL_POLL_MS },
    parts.lifecycle.methods,
    parts.controls.methods,
    parts.cockpit.methods,
    {
      /**
       * Select a train by the id its card has (its key), as a click on it
       * does; `center: false` leaves the camera to the caller.
       * @param {string} id
       * @param {{center?: boolean}} [options]
       */
      pickById(id, { center = true } = {}) {
        const key = String(id ?? '');
        if (!state._trains.has(key)) return false;
        if (center) parts.selection.selectAndFocusTrain(key);
        else {
          state._selectedAtMs = Date.now();
          parts.selection.selectTrain(key);
        }
        services.render.governorRequestRender('rail-selection');
        return state._selectedKey === key;
      },
      /**
       * Follow a train by the id its card has (its key) with the camera (its
       * card's Follow): selected as a click selects it, then followed where
       * it is drawn, its line and stops shown. The one already followed
       * stays followed.
       * @param {string} id
       * @returns {boolean} Whether the camera follows it; false for a train
       *   the layer does not show (gone, in a category turned off, or a copy
       *   another feed draws) and while a first-person view rides one.
       */
      trackById(id) {
        const key = String(id ?? '');
        const entry = state._trains.get(key);
        if (!state._enabled || !entry || state._cockpitSubjectKey) return false;
        if (!parts.rendering.categoryShown(entry)) return false;
        if (state._selectedKey !== key) {
          state._selectedAtMs = Date.now();
          parts.selection.selectTrain(key);
        }
        return parts.selection.followSelected();
      },
      /** Whether the camera follows the selected train now. */
      isFollowed() {
        return parts.selection.isSelectedFollowed();
      },
      /** Whether the train a card names is the one selected. */
      isSelected(id) {
        return state._selectedKey !== null && state._selectedKey === String(id);
      },
      /** Deselect the selected train, as a click on the map does. */
      clearSelection() {
        parts.selection.clearSelection();
        services.render.governorRequestRender('rail-selection');
        return true;
      },
    },
  );
  /** Test seams: this instance's own state and parts. */
  Object.defineProperty(layer, 'testing', {
    value: {
      _railStateForTest: () => state,
      _railPartsForTest: () => parts,
    },
  });
  return layer;
}
