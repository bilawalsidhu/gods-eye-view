import { announceCameraReselection } from '../ui/cctvEvents.js';
import { nextTick } from 'vue';
import {
  isContextRailCovered,
  isContextSurfaceVisible,
} from '../ui/mobileSheets.js';
import { isFollowing, stopFollowing } from '../data/followed.js';
import { interruptGlobeRotation } from '../cameraVerbs.js';
import { normalizeDisplayText } from '../data/displayText.js';
import {
  layerItemCount,
  layerSnapshot,
  feedProvenanceEnvelope,
} from '../data/layerSnapshot.js';
import { readLayerLifecycleSummary } from './layerSummary.js';
import {
  SPEECH_BUILDERS,
  VIEW_CENTRE_LABEL,
  attachVoiceResult,
} from './speech.js';
import { goneName, resolveDeicticArgs } from './deixis.js';
import { isStoriesOpen } from './realtimeInputPolicy.js';
export { readLayerLifecycleSummary } from './layerSummary.js';
import { msg, englishText } from '../i18n/marker.js';
import {
  AIRCRAFT_CATEGORY_LABELS,
  AIRCRAFT_CLASS_LABELS,
} from '../data/aircraftClass.js';
import { t } from '../i18n/index.js';
import { useProviderSettingsStore } from '../ui/stores/providerSettings.js';
import {
  findDataLayerRow,
  scrollDataLayerRow,
} from '../ui/layerFinderFilter.js';
import { startPanelsCovered } from '../ui/coveredStartPanels.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { useContextStore } from '../ui/stores/context.js';
import { usePanelChromeStore } from '../ui/stores/panelChrome.js';
import { useRunsStore } from '../ui/stores/runs.js';
import { IMAGERY_WORKFLOW } from '../ui/imageryHere.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useAreasStore } from '../ui/stores/areas.js';
import { useLayerCountsStore } from '../ui/stores/layerCounts.js';
import { useSmartLayersStore } from '../ui/stores/smartLayers.js';
import { useSpaceMissionsStore } from '../ui/stores/spaceMissions.js';
import {
  fitPanel,
  readPanelContext,
  sameShared,
  sharedLocation,
  within,
} from '../ui/panelContext.js';
import { layerRecords } from '../data/entityContext.js';
import { assistantLocation } from '../ui/assistantLocation.js';
import { inspectorHasLayers, showsPointWeather } from '../ui/layerRowState.js';
import { inspectorViewTier } from '../ui/inspectorSpatialIndex.js';
import { weatherPoint } from '../ui/viewWeather.js';
import { contextNeedle } from '../ui/contextSearch.js';
import { contextRadiusKm, overheadRangeKm } from '../ui/contextRadius.js';
import { jsonBytes, TEXT_TOOL_MAX_BYTES } from './textProtocol.js';
import { responseInstructionForToolResult } from './realtimeProtocol.js';
import { RADIO_SOUNDING } from '../ui/radioContext.js';
import {
  captureMissionReveal,
  MISSION_LIST_REVEAL,
} from '../ui/spaceMissionsControls.js';
import { usePinnedStore } from '../ui/stores/pinned.js';
import {
  CAMERA_SETTINGS_EVENT,
  CONTEXT_MISSIONS_EVENT,
  CONTEXT_NEARBY_EVENT,
  CONTEXT_SHOW_VIEW_EVENT,
} from '../ui/contextEvents.js';
import { announcePlacePick } from '../ui/placePick.js';
import {
  imageryInInspect,
  WEATHER_PANEL_LAYER_IDS,
} from '../ui/contextLists.js';
import { useStreetLevelStore } from '../ui/stores/streetLevel.js';
import {
  announceStreetLevelPhoto,
  streetLevelCardKey,
} from '../ui/streetLevelEvents.js';
import {
  acosClamped,
  distance as chordM,
  dot,
  fromDegrees,
  fromRadians,
  toCartographicRadians,
  toDegrees,
  toLonLatH,
  toRadians,
} from '../geo/index.js';
import { sphereFromPoints } from '../geo/sphere.js';
import { eyeZoomed } from '../geo/eyeMoves.js';
import { isViewFrame, viewFrameOf, viewFrameTest } from '../geo/viewFrame.js';
import { loadViewGround, viewGroundHeight } from '../queries/heights.js';
import {
  cameraOf,
  canvasOf,
  findCamera,
  findQuery,
} from '../render/rendererOf.js';
import { CITY_POIS } from '../cityPois.js';
import { greatCircleKm } from '../geoDistance.js';
import {
  EXCLUSIVE_SURFACE_CLASSES,
  exclusiveSurfaceActive,
} from '../exclusiveSurfaces.js';
import {
  hudViewportSamples,
  placeLookupView,
  placeLookupViewChanged,
} from '../hudPlaceLookup.js';
import {
  findPoiByName,
  flyToGlobeView,
  flyToLandmark,
  flyToPickedPlace,
  flyToPOI,
  flyToPresetLocation,
  GLOBE_VIEW,
  searchAndFlyTo,
} from '../locations.js';
import {
  getContextStore,
  getSelectedEntityContext,
  isContextRecordActive,
} from '../data/contextStore.js';
import { CCTV_FOCUS_RESULT } from '../layers/cctv/policy.js';
import {
  NEAREST_RADIUS_MAX_M as STREET_LEVEL_WIDE_RADIUS_M,
  STREET_LEVEL_LAYER_ID,
} from '../layers/streetLevel/policy.js';
import {
  ANALYST_LAYERS,
  createAnalystEngine,
  normalizeAnalystSpec,
  selectAnalystRows,
  validateAnalystSpec,
} from '../data/analystEngine.js';
import { isSharedAreaName } from '../data/areaResolver.js';
import { worldClock } from '../time/worldClock.js';
import {
  buildSpotlightPredicate,
  clearSpotlight,
  getSpotlightClearEpoch,
  getSpotlightMode,
  getSpotlightState,
  isSpotlightActive,
  layerMatchesSpotlightTarget,
  NON_TEXT_SPOTLIGHT_FIELDS,
  normalizeSpotlightTextValues,
  refreshSpotlightFromAnalystItems,
  resolveAirlineName,
  resolveAirlinePrefixes,
  subscribeSpotlightClear,
} from '../data/spotlight.js';
import { voiceLayer, voiceLayerAliasMap } from './layerManifest.js';
import { layerFeedState } from '../data/feedState.js';
import {
  coverageNoteOf,
  coverageRangeText,
  outsideCoverageEntry,
  timedReadFailed,
  timeOutsideCoverage,
} from '../data/timeCoverage.js';
import { layerDataAgeMs } from '../time/ageUnit.js';
import {
  initCameraVerbs,
  moveCamera,
  rotateGlobe,
  flyRoute,
  interruptCameraMotion,
  adjustOrbitRange,
  manualCameraInputCount,
  moveCameraArgsError,
  getActiveCameraMotion,
} from '../cameraVerbs.js';
import * as defaultFloorServices from '../data/groundFloor.js';
import { isPickedWorldPosition } from '../data/scenePick.js';
import { exactPlace } from '../search/partialMatch.js';
import { unavailablePlaceSearch } from '../search/placeSearch.js';
import { watchCameraOwner } from '../navigationPolicy.js';
import { CALL_TURN_MS } from './realtimeProtocol.js';
import { HIGHLIGHT_COLOR } from '../annotations/annotationPalette.js';
import * as defaultAnnotationResolver from '../annotations/annotationResolver.js';
import { normalizeRadioCountryInput } from '../data/radioCountry.js';
import { TR3B_CLASS } from '../data/tr3bRegistry.js';
import {
  getWorldPacket,
  withContextModeVocabulary,
  activeContactsWindow,
  TRACKABLE_FAMILIES,
} from '../agent/worldPacket.js';
import { createVoiceAreas } from './areaActions.js';
import { aircraftClassMatches } from '../data/militaryAwarenessEngine.js';
import { findImagery } from './imageryActions.js';
import { controlTime } from './timeActions.js';
import {
  activeFlightFilter,
  filterFlights,
  waitAtMost,
} from './flightFilterActions.js';
import { useWorldTimeStore } from '../ui/stores/worldTime.js';
import { osmQuery } from './osmActions.js';
import { readLiveSide } from './liveSide.js';
import { OSM_PLACES_LAYER_ID } from '../layers/osmPlaces/model.js';
import { runWorkflowAction } from './workflowActions.js';
import { DRAWN_WORDS } from '../workflows/placeScope.js';
import { createOsmFeatureSource } from '../sources/osmFeatures.js';
import {
  OSM_PLACES_CREDIT,
  registerDynamicCredit,
} from '../data/dataCredits.js';

const ALLOWED_STYLES = new Set([
  'normal',
  'retro',
  'surveillance',
  'thermal',
  'anime',
  'noir',
]);
const PANEL_ALIASES = new Map([
  ['data', 'data-panel'],
  ['data layers', 'data-panel'],
  ['layers', 'data-panel'],
  ['layer menu', 'data-panel'],
  ['data layer menu', 'data-panel'],
  ['styles', 'pp-toggles'],
  ['filters', 'pp-toggles'],
  ['visual styles', 'pp-toggles'],
  ['visual preset', 'pp-toggles'],
  ['visual presets', 'pp-toggles'],
  ['provider settings', 'provider-settings'],
  ['cctv', 'cameras'],
  ['cameras', 'cameras'],
  // A camera's tools are Context's Camera settings tab.
  ['camera-settings', 'camera-settings'],
  ['camera settings', 'camera-settings'],
  ['camera tools', 'camera-settings'],
  // A street-level photo's card is in Context; its panel is retired.
  ['street-level-panel', 'street-level-panel'],
  ['street level', 'street-level-panel'],
  ['street view', 'street-level-panel'],
  ['street level panel', 'street-level-panel'],
  ['street view panel', 'street-level-panel'],
  ['voice settings', 'voice-settings'],
  ['voice-settings', 'voice-settings'],
  ['voice preview', 'voice-preview'],
  ['voice-preview', 'voice-preview'],
  ['voice control', 'voice-preview'],
  ['voice controls', 'voice-preview'],
  // Radio's stations live in Context.
  ['radio', 'radio-panel'],
  ['internet radio', 'radio-panel'],
  ['radio stations', 'radio-panel'],
  ['context', 'global-context-panel'],
  ['context panel', 'global-context-panel'],
  ['global context', 'global-context-panel'],
  ['right context', 'global-context-panel'],
  ['context right panel', 'global-context-panel'],
  ['space missions panel', 'space-missions-panel'],
  ['missions panel', 'space-missions-panel'],
  ['mission panel', 'space-missions-panel'],
  ['tools', 'utilities-panel'],
  ['tools panel', 'utilities-panel'],
  ['analysis', 'utilities-panel'],
  ['analysis panel', 'utilities-panel'],
  ['workflows', 'utilities-panel'],
  ['utilities', 'utilities-panel'],
  ['utilities panel', 'utilities-panel'],
  ['draw', 'utilities-panel'],
  ['drawing', 'utilities-panel'],
  ['import', 'utilities-panel'],
  ['import files', 'utilities-panel'],
  ['authoring', 'scene-panel'],
  ['scenes', 'scene-panel'],
  ['scene', 'scene-panel'],
  ['post processing', 'pp-toggles'],
  ['hud controls', 'pp-toggles'],
  ['map stack', 'pp-toggles'],
  ['stack', 'pp-toggles'],
  ['basemap', 'pp-toggles'],
  ['map sources', 'pp-toggles'],
  ['sources', 'pp-toggles'],
  ['weather', 'weather-panel'],
  ['weather panel', 'weather-panel'],
  ['recent imagery', 'recent-imagery-panel'],
  ['imagery panel', 'recent-imagery-panel'],
]);

/** Resolved panel targets whose content lives in Context. */
const CONTEXT_PANEL_TARGETS = new Set([
  'cameras',
  'camera-settings',
  'radio-panel',
  'cctv-panel',
  'street-level-panel',
]);

/**
 * Retired panels whose list shows in Context while their layer is on: the
 * ids still name them, and open Context on that list (Space Missions' in
 * Inspect, the others' on the list tab, contextLists.js).
 */
const CONTEXT_LIST_PANELS = new Map([
  ['space-missions-panel', { list: 'space-missions', name: 'Space Missions' }],
  ['weather-panel', { list: 'weather', name: 'Weather' }],
  ['recent-imagery-panel', { list: 'recent-imagery', name: 'Recent Imagery' }],
]);

const PANEL_IDS = new Set([
  'data-panel',
  'cctv-panel',
  'radio-panel',
  'global-context-panel',
  'space-missions-panel',
  'utilities-panel',
  'scene-panel',
  'pp-toggles',
  'weather-panel',
  'recent-imagery-panel',
  'provider-settings',
]);
const CONTEXT_MODE_ALIASES = new Map([
  ['off', 'off'],
  ['none', 'off'],
  ['clear', 'off'],
  ['nearby', 'nearby'],
  ['contacts', 'nearby'],
  ['contact', 'nearby'],
  ['flights', 'nearby'],
  ['space missions', 'space-missions'],
  ['space-mission', 'space-missions'],
  ['space mission', 'space-missions'],
  ['space-missions', 'space-missions'],
  ['missions', 'space-missions'],
]);
const COCKPIT_ACTION_ALIASES = new Map([
  ['next', 'next'],
  ['previous', 'previous'],
  ['prev', 'previous'],
  ['enter', 'enter'],
  ['exit', 'exit'],
  ['status', 'status'],
  ['state', 'status'],
  ['next military', 'next'],
  ['next military aircraft', 'next'],
  ['next helicopter', 'next'],
  ['next closest', 'next'],
  ['next closest helicopter', 'next'],
  ['next closest military', 'next'],
  ['go to next', 'next'],
]);
const COCKPIT_TARGET_LAYERS = new Set([
  'flights',
  'military',
  'ais-live-vessels',
  'military-installations',
]);

// Spoken layer names come from the voice layer manifest, the same source the
// Realtime tool enums are generated from.
const LAYER_ALIASES = voiceLayerAliasMap();

const CITY_ALIASES = new Map([
  ['new york', 'nyc'],
  ['new york city', 'nyc'],
  ['san francisco', 'sf'],
  ['washington', 'dc'],
  ['washington dc', 'dc'],
  ['washington d.c.', 'dc'],
]);

// Basemap stack vocabulary. Switching requires an explicit stack name
// ("Bing aerial", "road map", "OSM", "Google 3D") — any "satellite(s)"
// phrasing ALWAYS means the satellites DATA LAYER, never a basemap; the
// session instructions carry the decision table.
//
// Road phrasings resolve to OSM, the one shipped road basemap. Every alias
// must name a live `MAP_STACKS` id: an alias for a retired stack would resolve
// cleanly and then fail at the controller with "Unknown map stack", which reads
// to the operator as a broken command rather than a retired source.
const STACK_ALIASES = new Map([
  ['photoreal', 'photoreal'],
  ['google 3d', 'photoreal'],
  ['google', 'photoreal'],
  ['3d', 'photoreal'],
  ['photorealistic', 'photoreal'],
  ['bing-aerial', 'bing-aerial'],
  ['bing aerial', 'bing-aerial'],
  ['bing-labels', 'bing-labels'],
  ['bing labels', 'bing-labels'],
  ['labels', 'bing-labels'],
  ['aerial with labels', 'bing-labels'],
  ['esri-imagery', 'esri-imagery'],
  ['esri', 'esri-imagery'],
  ['esri imagery', 'esri-imagery'],
  ['esri satellite', 'esri-imagery'],
  ['osm', 'osm'],
  ['openstreetmap', 'osm'],
  ['open street map', 'osm'],
  ['road', 'osm'],
  ['roads', 'osm'],
  ['road map', 'osm'],
]);

const FRAME_TARGETS = new Map([
  ['flights', 'flights'],
  ['planes', 'flights'],
  ['aircraft', 'flights'],
  ['military', 'military'],
  ['military flights', 'military'],
  ['satellites', 'satellites'],
  ['vessels', 'ais-live-vessels'],
  ['ships', 'ais-live-vessels'],
]);

/** Change one layer's visibility as a tracked intent; resolves with the manager's result and the settled intent. */
async function setLayerWithIntent(dataManager, layerId, enabled, options) {
  const intent = dataManager._setEnabledWithIntent(layerId, enabled, options);
  const changed = await intent.promise;
  const outcome = Number.isInteger(intent.intentEpoch)
    ? await dataManager._waitForVisibilityIntent(layerId, intent.intentEpoch)
    : null;
  return { changed, outcome };
}

const serviceCaches = new WeakMap();
function cachesFor(service) {
  service.signal?.throwIfAborted();
  let caches = serviceCaches.get(service);
  if (!caches) {
    caches = {
      reverseGeocodeCache: new Map(),
      reverseGeocodeInFlight: new Map(),
      nearbyPlacesCache: new Map(),
      nearbyPlacesInFlight: new Map(),
    };
    serviceCaches.set(service, caches);
    service.signal?.addEventListener(
      'abort',
      () => {
        for (const cache of Object.values(caches)) cache.clear();
      },
      { once: true },
    );
  }
  return caches;
}
const VISIBLE_ENTITY_SHORTLIST = 64;
const BASEMAP_CONTEXT_WAIT_MS = 1500;
/** How long a request waits for a layer it turned on to bring its first data. */
const LAYER_ON_WAIT_MS = 8000;
/** How long analyst_query enableLayers waits for a layer's first data. */
const ANALYST_FIRST_DATA_MS = 12000;
/** How long it waits for a layer that has loaded around the view and reads nothing more. */
const ANALYST_IDLE_LAYER_MS = 2500;
/**
 * Once a region's boundary is late, its point gets this long to be found, and
 * the boundary this long again after the flight there.
 */
const LATE_REGION_WAIT_MS = 3000;
/**
 * Whether a layer's coverage wait ended with it still loading: not ready, not
 * failed, and not at a time outside its data.
 */
const stillLoading = (status) =>
  status !== 'ready' &&
  status !== 'unavailable' &&
  status !== 'outside_coverage';
/**
 * A layer whose coverage wait did not end ready, as the analyst engine lists
 * a queried layer (`coverage.layersQueried`): its own status (a failed read
 * is `'error'`) and, outside its time coverage, where its data starts and
 * ends. A bare id is a layer still loading.
 * @param {string|{layerId: string, status?: string,
 *   coverage?: {start: number, end: number|null}, atMs?: number}} entry
 */
function unansweredLayerEntry(entry) {
  const { layerId, status, coverage, atMs } =
    typeof entry === 'string' ? { layerId: entry } : entry;
  const judgedAt = atMs ?? worldClock.now();
  const outside =
    status === 'outside_coverage' && coverage
      ? outsideCoverageEntry(layerId, coverage, judgedAt)
      : null;
  return {
    layerKey: layerId,
    status: outside
      ? 'outside_coverage'
      : status === 'unavailable'
        ? 'error'
        : 'loading',
    ...(outside
      ? {
          note: coverageRangeText(coverage, judgedAt),
          dataFrom: outside.dataFrom,
          dataTo: outside.dataTo,
        }
      : {}),
    returned: 0,
    total: null,
    truncated: false,
  };
}
/**
 * Resolves once `before` settles or any of `signals` aborts, whichever comes
 * first, and leaves no listener behind on a signal that did not abort.
 */
const turnComes = (before, signals) =>
  new Promise((resolve) => {
    const live = signals.filter(Boolean);
    const go = () => {
      for (const signal of live) signal.removeEventListener('abort', go);
      resolve();
    };
    if (live.some((signal) => signal.aborted)) return resolve();
    for (const signal of live)
      signal.addEventListener('abort', go, { once: true });
    before.then(go, go);
  });
/** Run a caller's hook; one that throws cannot stop the call or its queue. */
const callerHook = (hook) => {
  try {
    hook?.();
  } catch {
    /* The call runs and releases its turn regardless. */
  }
};
const viewTargetCache = new WeakMap();

/**
 * On an analyst count of 0 from a layer still loading that asks the live
 * feed too (`liveFeedSearches`): the answer to give instead when the feed
 * brings no number (gevRealtime.js). A symbol, so it never reaches the model.
 */
export const LOADING_ZERO_REFUSAL = Symbol('loadingZeroRefusal');

/** Create application actions over the supplied scene and services. */
export function createGevActionRunner({
  viewer,
  styleManager,
  dataManager,
  sceneDirector = null,
  openStories = null,
  annotations = null,
  placeSearch = unavailablePlaceSearch,
  floorServices = defaultFloorServices,
  annotationResolver = defaultAnnotationResolver,
  searchNavigation = searchAndFlyTo,
  speechBuilders = null,
  deixis = null,
  readVoicePanelOperation = null,
  osmSearch = null,
  areaOptions = null,
  contextCard = null,
  workflows = null,
  callTurnMs = CALL_TURN_MS,
  // The host's choice: a question about a layer that is off turns it on (as
  // enableLayers:true does) unless the call says enableLayers:false.
  autoEnableLayers = false,
}) {
  // Voice enable times and analyst follow-up memory belong to this runner.
  // Speech builders turn results into say/display envelopes; callers extend
  // them (e.g. an analyst_query builder) without replacing the defaults.
  const builders = speechBuilders
    ? { ...SPEECH_BUILDERS, ...speechBuilders }
    : SPEECH_BUILDERS;
  const _layerEnabledAt = new Map();
  /** Whether a call turns the layers it needs on: asked, or the host's default. */
  const enableLayersAsked = (args) =>
    args.enableLayers === true ||
    (autoEnableLayers === true && args.enableLayers == null);
  // The latest voice flight. A tilt, orbit, pan or rotate in the same reply
  // as "fly to X" waits for it to land: run at once, its navigation
  // cancelled the flight, or the flight (still geocoding) then replaced the
  // motion. The wait follows later fly-tos (voiceFlightTarget).
  let voiceFlight = null;
  // Waiters to tell when a newer voice flight begins.
  const voiceFlightWatchers = new Set();
  // Camera handoffs (navigation stamps) seen, and how many of them voice
  // fly-tos made. A search, share link or import that stamps during a flight
  // leaves it flying; the motion queued behind it then yields to that one.
  // The voice fly-tos of the latest reply that sent one: whether any moved
  // the camera, and whether one found nothing. A motion of that reply run
  // after its fly-to found nothing (Gemini runs a reply's calls one by one)
  // has no flight to wait on, and must not move the old view instead.
  let replyFlights = null;
  let cameraHandoffs = 0;
  let voiceFlightHandoffs = 0;
  // Monotonic invalidation token for pending analyst_query writes (Spotlight,
  // follow-up memory, card): bumped by clear_spotlight (even if inactive),
  // newer analyst/spotlight requests, external navigation, and clock changes.
  let analystEpoch = 0;
  const analystInvalidateListeners = new Set();
  const invalidateAnalystQueries = () => {
    analystEpoch += 1;
    for (const listener of [...analystInvalidateListeners]) {
      try {
        listener();
      } catch {
        /* Cancellation listeners never throw back to the caller. */
      }
    }
  };
  const otherHandoffs = () => cameraHandoffs - voiceFlightHandoffs;
  const unsubscribeCameraHandoff =
    styleManager?.subscribeCameraHandoff?.(() => {
      cameraHandoffs += 1;
    }) ?? null;
  let analystEngine;
  // Area handles live for this runner (the page): resolve_area, the
  // analyst's region/area/drawn scopes, find_imagery and osm_query all read
  // the same store.
  const voiceAreas = createVoiceAreas({
    viewer,
    annotations,
    placeSearch,
    annotationResolver,
    openCard: () => useEntityCardStore(applicationPinia()).card,
    selectedAircraft: () => selectedAircraftNow(dataManager),
    openAreaPage: (markId) =>
      useAreasStore(applicationPinia()).openArea(`drawn:${markId}`),
    ...(areaOptions || {}),
  });
  const searchOsmFeatures = osmSearch || createOsmFeatureSource();
  const resolveRegionRing = (name, options) =>
    voiceAreas.resolveRegion(name, options);
  const ensureAnalystEngine = () =>
    (analystEngine ||= createAnalystEngine(
      analystProviders(viewer, dataManager, {
        floorServices,
        placeSearch,
        resolveRegionRing,
        resolveAreaScope: voiceAreas.resolveAreaScope,
        isWarming: (layerKey) => layerIsWarming(_layerEnabledAt, layerKey),
      }),
    ));
  installViewTargetPrewarm(viewer);
  initCameraVerbs(viewer, getViewTargetCartesian, {
    isCockpitActive: () => Boolean(styleManager?.getCockpitState?.()?.active),
  });
  // Nested calls (select_nearest_aircraft composing layer + flight) use the
  // raw runner; only the outer call gets a voice envelope.
  const voiceUnavailable = (action) => ({
    ok: false,
    action,
    applied: false,
    unavailable: true,
    error: 'Voice panel controls are unavailable in this host.',
    say: 'Voice panel controls are unavailable in this host.',
  });
  async function showVoicePanel(
    view,
    open,
    options,
    operation = readVoicePanelOperation?.(),
  ) {
    const current = () =>
      !options.signal?.aborted &&
      (!options.isCurrent || options.isCurrent()) &&
      operation?.isCurrent();
    if (!operation) return voiceUnavailable('set_panel_open');
    if (!current())
      return {
        ok: false,
        action: 'set_panel_open',
        applied: false,
        cancelled: true,
      };
    let exit = null;
    if (open) {
      if (typeof styleManager?.getCockpitState !== 'function')
        return voiceUnavailable('set_panel_open');
      if (styleManager.getCockpitState()?.active) {
        if (typeof styleManager.controlCockpit !== 'function')
          return voiceUnavailable('set_panel_open');
        exit = await styleManager.controlCockpit('exit');
        if (styleManager.getCockpitState()?.active)
          return {
            ok: false,
            action: 'set_panel_open',
            applied: false,
            exit,
            error: exit?.error || 'Cockpit did not exit.',
          };
      }
    }
    if (!current())
      return {
        ok: false,
        action: 'set_panel_open',
        applied: false,
        cancelled: true,
        exit,
        cockpitExited: Boolean(exit && !styleManager.getCockpitState()?.active),
        say:
          exit && !styleManager.getCockpitState()?.active
            ? 'Cockpit exited; the voice panel was left as you last set it.'
            : 'The voice panel was left as you last set it.',
      };
    const result = operation.show(view, open);
    return {
      ...result,
      action: 'set_panel_open',
      panelId: view === 'settings' ? 'voice-settings' : 'voice-preview',
      exit,
      state: styleManager?.getCockpitState?.() ?? null,
      say: !result.ok
        ? 'The voice panel was not changed.'
        : result.settingsOpen
          ? 'Voice Settings is open.'
          : result.panelOpen
            ? result.previewEnabled
              ? 'Voice Preview is open.'
              : 'Voice control is open; Preview remains off.'
            : 'The voice panel is closed.',
    };
  }
  /**
   * A request that needs layers that are off turns them on itself, through
   * set_layer_visibility with the request's own origin, and waits at most
   * LAYER_ON_WAIT_MS for their first data. Says which were turned on, which
   * are still loading, and which could not be turned on (with the reason).
   * @param {string[]} layerIds
   * @param {object} runOptions The request's run options.
   * @returns {Promise<{turnedOn: string[], loading: string[], failed: {layerId: string, error: string}[]}>}
   */
  async function turnLayersOn(layerIds, runOptions) {
    const turnedOn = [];
    const loading = [];
    const failed = [];
    const off = [...new Set(layerIds)].filter(
      (layerId) =>
        dataManager.layers?.has?.(layerId) && !dataManager.isEnabled?.(layerId),
    );
    await Promise.all(
      off.map(async (layerId) => {
        let result;
        await waitAtMost(
          runGevAction(
            'set_layer_visibility',
            { layerId, enabled: true },
            runOptions,
          ).then(
            (answer) => {
              result = answer;
            },
            (error) => {
              result = { ok: false, error: error?.message };
            },
          ),
          LAYER_ON_WAIT_MS,
          runOptions.signal,
        );
        if (result === undefined) loading.push(layerId);
        else if (result.ok) turnedOn.push(layerId);
        else
          failed.push({
            layerId,
            error: result.error || 'The layer could not be turned on.',
          });
      }),
    );
    return { turnedOn, loading, failed };
  }

  /**
   * Run `run` once the layers it needs are on, turning on those that are
   * off (see turnLayersOn). A layer that could not be turned on, or is still
   * loading after the wait, answers that instead of running. The answer
   * carries `layersTurnedOn` when any was.
   * @param {string} action The action's name, for the answer.
   * @param {string[]} layerIds
   * @param {object} runOptions
   * @param {() => Promise<object>|object} run
   */
  async function withLayersOn(action, layerIds, runOptions, run) {
    const off = layerIds.filter(
      (layerId) =>
        dataManager.layers?.has?.(layerId) && !dataManager.isEnabled?.(layerId),
    );
    if (!off.length) return run();
    const { turnedOn, loading, failed } = await turnLayersOn(off, runOptions);
    const names = (ids) => ids.map(layerName).join(', ');
    if (failed.length)
      return {
        ok: false,
        action,
        layersTurnedOn: turnedOn,
        layersNotTurnedOn: failed,
        error: `${names(failed.map(({ layerId }) => layerId))} could not be turned on: ${failed[0].error}`,
      };
    if (loading.length)
      return {
        ok: false,
        action,
        layersTurnedOn: turnedOn,
        layersStillLoading: loading,
        error: `${names(loading)} is turning on and still loading, so this did not run yet.`,
      };
    if (
      runOptions.signal?.aborted ||
      (typeof runOptions.isCurrent === 'function' && !runOptions.isCurrent())
    )
      return {
        ok: false,
        action,
        cancelled: true,
        layersTurnedOn: turnedOn,
        error: 'This request was superseded.',
      };
    const result = await run();
    return turnedOn.length ? { ...result, layersTurnedOn: turnedOn } : result;
  }

  /**
   * An analyst answer over Flights while its filter is set says so: the
   * filter (`flightsFilter`) and a short note (`flightsFilterNote`), also the
   * first note of the card's caveat, since hidden flights are not counted.
   * @param {object} result
   */
  function withFlightFilter(result, requestedLayers) {
    const flights = activeFlightFilter(dataManager);
    if (!flights || !result || typeof result !== 'object') return result;
    const queried = [
      ...(result.coverage?.layersQueried || []).map(({ layerKey }) => layerKey),
      ...(Array.isArray(result.layers) ? result.layers : []),
      ...(Array.isArray(requestedLayers) ? requestedLayers : []),
    ];
    // An answer about aircraft in view (the Contacts window) counts Flights
    // too, whatever layers it names.
    if (!queried.includes('flights') && !result.contactsWindow) return result;
    // The note goes first, and into the summary and spoken line, where the
    // answer is read from.
    const answer = {
      flightsFilterNote: flights.note,
      ...result,
      flightsFilter: flights.filter,
    };
    if (typeof answer.summary === 'string' && answer.summary)
      answer.summary = `${answer.summary} (${flights.note})`;
    if (answer.display && typeof answer.display === 'object')
      answer.display = {
        ...answer.display,
        caveat: answer.display.caveat
          ? `${flights.note}; ${answer.display.caveat}`
          : flights.note,
      };
    return answer;
  }

  /** A layer's display name, else its id. */
  const layerName = (layerId) =>
    dataManager.getAll?.().find((layer) => layer.id === layerId)?.name ||
    layerId;

  /**
   * set_layer_visibility for "all": the app's Clear all layers command, so both
   * cover the same layers. `ok` is true only when every layer turned off.
   */
  async function clearAllLayers() {
    const answer = {
      action: 'set_layer_visibility',
      all: true,
      requestedEnabled: false,
    };
    const result = await styleManager.clearSelectedLayers();
    if (result.error || result.cancelled)
      return {
        ...answer,
        ok: false,
        ...(result.cancelled ? { cancelled: true } : {}),
        error: result.error?.message || 'The layers could not be turned off',
      };
    for (const layerId of result.clearedIds) _layerEnabledAt.delete(layerId);
    const row = (layerId) => ({ layerId, label: layerName(layerId) });
    const failed = result.items
      .filter((item) => !item.cleared)
      .map((item) => ({
        ...row(item.id),
        error:
          item.error?.message ||
          (item.superseded
            ? 'A newer request changed it'
            : 'Could not disable the requested layer'),
      }));
    return {
      ...answer,
      ok: failed.length === 0,
      changed: result.clearedIds.map(row),
      failed,
      ...(failed.length
        ? {
            error: failed
              .map(({ label, error }) => `${label}: ${error}`)
              .join('; '),
          }
        : {}),
    };
  }

  /**
   * What layers whose coverage wait did not end ready report: those still
   * loading, those whose read failed, and those whose time coverage does not
   * reach the world clock, with where their data starts and ends.
   * @param {Array<{layerId: string, status: string,
   *   coverage?: {start: number, end: number|null}, atMs?: number}>} entries
   *   `atMs`: the time the coverage was judged at.
   */
  const readinessFields = (entries) => {
    const loading = entries
      .filter(({ status }) => stillLoading(status))
      .map(({ layerId }) => layerId);
    const unavailable = entries
      .filter(({ status }) => status === 'unavailable')
      .map(({ layerId }) => layerId);
    const outside = entries
      .filter(
        ({ status, coverage }) => status === 'outside_coverage' && coverage,
      )
      .map(({ layerId, coverage, atMs }) =>
        outsideCoverageEntry(
          layerId,
          coverage,
          atMs ?? worldClock.now(),
          layerName(layerId),
        ),
      );
    return {
      ...(loading.length ? { layersStillLoading: loading } : {}),
      ...(unavailable.length ? { layersUnavailable: unavailable } : {}),
      ...(outside.length
        ? {
            layersOutsideCoverage: outside,
            coverageNote: coverageNoteOf(outside),
          }
        : {}),
    };
  };

  /** Where an aircraft layer that is off says how it is turned on. */
  const layerOffNote = (layerId) =>
    `${layerName(layerId)} is off; set_layer_visibility with layerId "${layerId}" turns it on.`;

  /** The queried layers an analyst answer found off, by id. */
  const layersOffIn = (answer) => [
    ...new Set(
      (answer?.layerStatus || answer?.coverage?.layersQueried || [])
        .filter(({ status }) => status === 'off')
        .map(({ layerKey }) => layerKey)
        .filter((layerId) => dataManager.layers?.has?.(layerId)),
    ),
  ];

  /** A LAYER_OFF error that names the call answering it. */
  const layersOffError = (layerIds) =>
    `${layerIds.map(layerName).join(', ')} ${layerIds.length > 1 ? 'are' : 'is'} off. analyst_query with enableLayers:true turns ${layerIds.length > 1 ? 'them' : 'it'} on and answers.`;

  /**
   * Which queried layers are off and the calls that turn them on: the same
   * query with enableLayers:true turns them on and answers.
   */
  const layersOffContext = (layerIds) => ({
    layersOff: layerIds,
    turnOn: `analyst_query with enableLayers:true turns ${layerIds.map(layerName).join(', ')} on and answers; set_layer_visibility (layerId ${layerIds.map((id) => `"${id}"`).join(', ')}) turns ${layerIds.length > 1 ? 'them' : 'it'} on.`,
  });

  /**
   * An analyst count of 0 while a queried layer is both warming (turned on
   * by voice moments ago) and still loading is not a count: it is refused
   * as NOT_READY, naming the call that reads the live feed when there is
   * one. When the live feed is asked too, the answer stands and carries the
   * refusal for gevRealtime.js to give if the feed brings no number.
   * @param {object} answer The analyst answer, as enriched.
   * @param {string[]} loadingIds Layers whose coverage wait has not ended.
   */
  const withLoadingZero = (answer, loadingIds = []) => {
    if (answer?.ok !== true || answer.count !== 0) return answer;
    const loading = (answer.coverage?.layersQueried || [])
      .filter(
        ({ layerKey, status, feedState }) =>
          (status === 'ok' || status === 'empty') &&
          layerIsWarming(_layerEnabledAt, layerKey) &&
          (feedState === 'loading' || loadingIds.includes(layerKey)),
      )
      .map(({ layerKey }) => layerKey);
    if (!loading.length) return answer;
    const names = loading.map(layerName).join(', ');
    const next =
      answer.loadedAroundView ||
      'The same analyst_query call again answers once it has loaded.';
    const refusal = {
      ok: false,
      action: 'analyst_query',
      code: 'NOT_READY',
      layersStillLoading: loading,
      error: `${names} ${loading.length > 1 ? 'are' : 'is'} still loading, so its count of 0 is not an answer yet.`,
      next,
      ...(answer.layersTurnedOn
        ? { layersTurnedOn: answer.layersTurnedOn }
        : {}),
      ...(answer.coverage ? { coverage: answer.coverage } : {}),
    };
    return answer.liveFeedSearches
      ? { ...answer, [LOADING_ZERO_REFUSAL]: refusal }
      : refusal;
  };

  /**
   * A count beyond the view (anywhere, a region, a far point or a
   * destination) over a layer that loads only around the view, which found
   * nothing or is still loading, says so and names the call that reads the
   * same feed in that area. So does a plain flights count inside an outline
   * its load does not cover (`partOfArea`), though it found aircraft.
   */
  const withViewLoadedSearch = (answer, asked) => {
    if (!answer || answer.cancelled || asked.followUp) return answer;
    const filters = Array.isArray(asked.filters) ? asked.filters : [];
    const scope = asked.scope || {};
    const statuses = answer.coverage?.layersQueried || answer.layerStatus || [];
    const searches = statuses.flatMap(({ layerKey, status }) => {
      const search = VIEW_LOADED_SEARCH[layerKey];
      if (!search || status === 'off') return [];
      // A layer following the clock away from live shows a past time; the
      // live feed counts the present, so it is not asked.
      if (!worldClock.isLive() && worldClock.follows(layerKey)) return [];
      const destination = filters.find(
        (filter) =>
          search.destinationFields.includes(filter?.field) &&
          typeof filter.value === 'string' &&
          filter.value.trim(),
      )?.value;
      const kind = scope.kind || 'view';
      const plain = statuses.length === 1 && !filters.length && !asked.sortBy;
      // A plain count of the view asks the feed over the view's box: right
      // after a flight the layer has often loaded nothing there yet. A view
      // box that spans the whole globe (the 3D view zoomed out, see
      // viewRectangle.js) is not asked: that would count the whole world.
      const box =
        !destination && kind === 'view' && plain ? cameraViewBox(viewer) : null;
      const viewBox = box && !spansWholeGlobe(box) ? box : null;
      if (!destination && !viewBox && (kind === 'view' || kind === 'pointer'))
        return [];
      const empty = answer.ok === true ? answer.count === 0 : true;
      const loading =
        status === 'loading' ||
        status === 'empty' ||
        (answer.layersStillLoading || []).includes(layerKey);
      const part =
        !empty &&
        !loading &&
        search.partOfArea === true &&
        plain &&
        AREA_SCOPE_KINDS.has(kind) &&
        // The card's note, there only when the load does not cover the
        // outline (isViewportLimited), so the two always agree.
        String(answer.coverage?.note || '').includes(VIEWPORT_COVERAGE_NOTE);
      if (!empty && !loading && !part) return [];
      const area = viewBox
        ? { bbox: viewBox.map((deg) => Math.round(deg * 1e4) / 1e4) }
        : kind === 'region' && scope.name
          ? { place: scope.name }
          : kind === 'radius' && scope.center
            ? {
                lat: scope.center.lat,
                lon: scope.center.lon,
                radius_km: Math.min(Math.max(scope.km || 100, 1), 2000),
              }
            : { place: destination ? destination.trim() : '<place>' };
      const args = {
        area,
        ...(destination && search.groupBy ? { group_by: search.groupBy } : {}),
      };
      return [
        {
          layerKey,
          tool: search.tool,
          args,
          // A plain count over the view, a named area or a radius is the same
          // question the live feed answers, so the catalog runs it
          // (gevRealtime.js).
          runnable:
            plain &&
            (Boolean(viewBox) ||
              kind === 'region' ||
              (kind === 'radius' && scope.km >= 1 && scope.km <= 2000)) &&
            !('place' in area && area.place === '<place>'),
          countedOver: viewBox
            ? `the view (west, south, east, north: ${area.bbox.join(', ')})`
            : kind === 'region'
              ? `a box around "${scope.name}", not its outline`
              : `${area.radius_km} km around ${area.lat}, ${area.lon}`,
          // Only a radius is the area asked about: the view is counted as a
          // circle around its centre and a region as its outline, while the
          // feed reads a box, so those counts only ride beside. A tool that
          // has the region's outline counts inside it and says so; its count
          // is then named and weighed by what it says (gevRealtime.js).
          sameScope: !viewBox && kind === 'radius',
          foundPart: part,
          note: `${layerName(layerKey)} holds only what was loaded around the view${loading ? ' (still loading)' : part ? ", so its count may be only part of the area's" : ''}; ${search.tool} reads the live feed ${part ? 'around that area' : 'in any area'}: ${search.tool} ${JSON.stringify(args)}.`,
        },
      ];
    });
    if (!searches.length) return answer;
    const runnable = searches
      .filter((search) => search.runnable)
      .map(({ layerKey, tool, args, countedOver, sameScope, foundPart }) => ({
        layerKey,
        tool,
        args,
        countedOver,
        sameScope,
        ...(foundPart ? { foundPart } : {}),
      }));
    return {
      ...answer,
      loadedAroundView: searches.map((search) => search.note).join(' '),
      ...(runnable.length ? { liveFeedSearches: runnable } : {}),
    };
  };

  /**
   * What a Cockpit entry with nothing tracked can see: the aircraft layer is
   * off, or the loaded aircraft nearest the view centre, any of which
   * control_cockpit's aircraft argument enters on.
   */
  async function cockpitEntryContext(targetLayer, aircraftClass) {
    const layerId =
      targetLayer ||
      COCKPIT_AIRCRAFT_LAYERS.find((id) => dataManager.isEnabled?.(id)) ||
      'flights';
    if (!dataManager.layers?.has?.(layerId)) return { tracked: null };
    if (!dataManager.isEnabled?.(layerId))
      return {
        tracked: null,
        layerOff: layerId,
        note: `No aircraft is tracked. ${layerOffNote(layerId)}`,
      };
    let answer = null;
    try {
      // A separate engine, so this listing never becomes the conversation's
      // last answer.
      answer = await createAnalystEngine(
        analystProviders(viewer, dataManager, {
          floorServices,
          placeSearch,
          resolveRegionRing,
        }),
      ).query({
        layers: [layerId],
        scope: { kind: 'anywhere' },
        sortBy: 'distance',
        sortDir: 'asc',
        limit: COCKPIT_CANDIDATES * 8,
      });
    } catch {
      answer = null;
    }
    const candidates = (answer?.ok ? answer.items : [])
      .filter(
        (item) => item?.icao24 && aircraftClassMatches(item, aircraftClass),
      )
      .slice(0, COCKPIT_CANDIDATES)
      .map((item) => compactAircraft(item, layerId, item.distanceKm));
    return {
      tracked: null,
      layerId,
      candidates,
      note: candidates.length
        ? `No aircraft is tracked. candidates lists the loaded ${layerName(layerId)} aircraft nearest the view centre (control_cockpit aircraft: an icao24 enters on it).`
        : `No aircraft is tracked, and ${layerName(layerId)} has no${aircraftClass ? ` ${aircraftClass}` : ''} aircraft loaded.`,
    };
  }

  /**
   * Loaded aircraft whose icao24 or callsign is the words given (exact) or
   * holds them (partial), nearest the view centre first.
   */
  function cockpitAircraftMatches(query, layerIds) {
    const wanted = query.toLowerCase();
    let center = null;
    try {
      const pose = cameraOf(viewer).pose();
      if (Number.isFinite(pose?.lat) && Number.isFinite(pose?.lon))
        center = { lat: pose.lat, lon: pose.lon };
    } catch {
      center = null;
    }
    const exact = [];
    const partial = [];
    for (const layerId of layerIds) {
      let records = [];
      try {
        // Every loaded aircraft, not the first 2,000 a bare read returns: a
        // busy sky holds more, and the one named is often outside those.
        records =
          dataManager.layers
            ?.get?.(layerId)
            ?.module?.getAnalystRecords?.(ANALYST_RECORD_CAP) || [];
      } catch {
        records = [];
      }
      for (const record of records) {
        if (!record?.icao24) continue;
        const id = String(record.icao24).toLowerCase();
        const callsign = String(record.callsign || '')
          .trim()
          .toLowerCase();
        const distanceKm =
          center && Number.isFinite(record.lat) && Number.isFinite(record.lon)
            ? greatCircleKm(center, record)
            : null;
        const match = { layerId, record, distanceKm };
        if (id === wanted || (callsign && callsign === wanted))
          exact.push(match);
        else if (id.includes(wanted) || (callsign && callsign.includes(wanted)))
          partial.push(match);
      }
    }
    const nearest = (a, b) =>
      (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
    return { exact: exact.sort(nearest), partial: partial.sort(nearest) };
  }

  const runGevAction = async function runGevAction(
    name,
    rawArgs = {},
    runOptions = {},
  ) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const current = () =>
      !runOptions.signal?.aborted &&
      (typeof runOptions.isCurrent !== 'function' || runOptions.isCurrent());
    if (name === 'open_stories') {
      const denied = { ok: false, action: name, applied: false };
      const cancelled = {
        ...denied,
        code: 'CANCELLED',
        cancelled: true,
        error: 'This request was superseded.',
      };
      if (!current()) return cancelled;
      if (typeof openStories !== 'function')
        return {
          ...denied,
          unavailable: true,
          error: 'Stories is unavailable in this host.',
          say: 'Stories is unavailable in this host.',
        };
      // Opening Stories can stop the voice session that requested it. The
      // action was applied even when that session is no longer current.
      const opened = await openStories({ isCurrent: current });
      if (opened === true)
        return {
          ok: true,
          action: name,
          applied: true,
          say: 'Stories is open.',
        };
      if (!current()) return cancelled;
      if (opened === 'already-open')
        return {
          ok: true,
          action: name,
          applied: false,
          say: 'Stories is already open.',
        };
      return {
        ...denied,
        error: 'Stories could not be opened.',
        say: 'Stories could not be opened.',
      };
    }
    // Stories owns the camera and scenes. Leave the globe behind it alone.
    if (isStoriesOpen())
      return {
        ok: false,
        action: name,
        applied: false,
        refused: 'stories-open',
        error: 'Stories is open. Close Stories first.',
        say: 'Stories is open. Close Stories first to control the globe.',
      };
    // Step reports for voice narration and the voice card; never fatal.
    const reportProgress = (step, label = '') => {
      try {
        runOptions.progress?.({ step, label: String(label || '') });
      } catch {
        /* Progress is advisory. */
      }
    };

    // Navigation tools interrupt any continuous camera motion —
    // checked FIRST because each handler returns.
    if (name === 'zoom_to_globe') {
      invalidateAnalystQueries();
      interruptCameraMotion(`nav:${name}`);
    }
    // Explicit navigation while TRACKING supersedes the follow camera —
    // otherwise the tracker drags the view back to the followed entity. track_entity
    // manages its own handoff.
    if (name === 'zoom_to_globe' && isFollowing(viewer)) {
      stopAllTracking(viewer, dataManager);
    }

    // Zoom during an active orbit adjusts the orbit RADIUS (spiral in/out) —
    // a straight camera move would be snapped back by the per-frame lookAt.
    if (name === 'adjust_camera_zoom') {
      interruptGlobeRotation('voice-zoom-intent');
      const zoomOut = String(args.direction || '').toLowerCase() === 'out';
      const amt = String(args.amount || 'medium').toLowerCase();
      const factor = { little: 1.25, medium: 1.6, lot: 2.4 }[amt] || 1.6;
      const held = adjustOrbitRange(zoomOut ? factor : 1 / factor);
      if (held) {
        const direction = zoomOut ? 'out' : 'in';
        if (!held.changed) {
          return {
            ok: false,
            action: 'adjust_camera_zoom',
            direction,
            amount: amt,
            error: `Not zoomed: the ${held.kind} is already at its ${zoomOut ? 'farthest' : 'closest'} range.`,
          };
        }
        return {
          ok: true,
          action: 'adjust_camera_zoom',
          direction,
          amount: amt,
          [held.kind === 'tilt' ? 'tiltRangeAdjusted' : 'orbitRadiusAdjusted']:
            true,
          // A tilt to an angle names the angle the new range now ends it at.
          ...(held.pitchDeg !== undefined && {
            pitchDeg: held.pitchDeg,
            note: held.note,
          }),
        };
      }
    }

    if (name === 'set_layer_visibility') {
      const layerId = normalizeLayerId(args.layerId);
      if (layerId === 'all') {
        if (args.enabled !== false)
          return {
            ok: false,
            action: name,
            all: true,
            requestedEnabled: true,
            error: '"all" only turns layers off. Name each layer to turn on.',
          };
        if (!current())
          return {
            ok: false,
            action: name,
            cancelled: true,
            error: 'Layer request was superseded by a newer voice turn',
          };
        return clearAllLayers();
      }
      if (!layerId) {
        throw new Error(`Unknown data layer: ${args.layerId || 'missing'}`);
      }
      if (!dataManager.layers.has(layerId)) {
        if (layerId === 'radio') {
          return {
            ok: false,
            action: 'set_layer_visibility',
            layerId,
            error: 'Radio layer unavailable',
            ...readLayerLifecycleSummary(dataManager, layerId),
          };
        }
        throw new Error(`Unknown data layer: ${args.layerId || 'missing'}`);
      }
      const enabled = Boolean(args.enabled);
      // Only a layer switched on from off starts its warm-up.
      const wasEnabled = dataManager.isEnabled?.(layerId) === true;
      if (enabled) {
        const pending = dataManager.getAll?.().find((l) => l.id === layerId);
        reportProgress('layer', pending?.name || layerId);
      }
      const changeOptions = { origin: actionIntentOrigin(runOptions) };
      if (
        runOptions.notificationToken === MISSION_LIST_REVEAL &&
        layerId === 'rocket-launches'
      )
        changeOptions.notificationToken = MISSION_LIST_REVEAL;
      if (runOptions.signal) changeOptions.signal = runOptions.signal;
      let changed = false;
      let changeError = null;
      let intentOutcome = null;
      try {
        ({ changed, outcome: intentOutcome } = await setLayerWithIntent(
          dataManager,
          layerId,
          enabled,
          changeOptions,
        ));
        if (layerId === 'satellites') {
          // A Satellites OFF can end Space Missions, which needs it.
          await dataManager.layers
            .get('rocket-launches')
            ?.module?.waitForSatelliteIntents?.();
        }
        if (layerId === 'rocket-launches' || layerId === 'satellites') {
          await styleManager?._waitForContextLayerSettlement?.();
        }
      } catch (error) {
        changeError = error;
      }
      const lifecycleSummary = readLayerLifecycleSummary(dataManager, layerId);
      if (
        intentOutcome?.succeeded === false &&
        intentOutcome.cancellationReason
      ) {
        return {
          ok: false,
          action: 'set_layer_visibility',
          layerId,
          cancelled: true,
          phase: intentOutcome.phase,
          cancellationReason: intentOutcome.cancellationReason,
          successorIntentEpoch: intentOutcome.successorIntentEpoch,
          successorEnabled: intentOutcome.successorEnabled,
          successorOrigin: intentOutcome.successorOrigin,
          ...lifecycleSummary,
        };
      }
      const intentCommitted = intentOutcome?.succeeded === true;
      if (!current() && !intentCommitted) {
        return {
          ok: false,
          action: 'set_layer_visibility',
          layerId,
          cancelled: true,
          error: 'Layer request was superseded by a newer voice turn',
          ...lifecycleSummary,
        };
      }
      const settledEnabled = lifecycleSummary.enabled;
      const lifecycleSettled =
        lifecycleSummary.lifecycleState ===
          (enabled ? 'enabled' : 'disabled') &&
        !lifecycleSummary.lifecycleUncertain;
      if (changeError) {
        return {
          ok: false,
          action: 'set_layer_visibility',
          layerId,
          error:
            changeError?.message ||
            `Could not ${enabled ? 'enable' : 'disable'} the requested layer`,
          ...lifecycleSummary,
        };
      }
      if (
        changed === false ||
        settledEnabled !== enabled ||
        !lifecycleSettled
      ) {
        return {
          ok: false,
          action: 'set_layer_visibility',
          layerId,
          error: `Could not ${enabled ? 'enable' : 'disable'} the requested layer`,
          ...lifecycleSummary,
        };
      }
      if (!enabled) _layerEnabledAt.delete(layerId);
      else if (!wasEnabled) _layerEnabledAt.set(layerId, Date.now());
      if (enabled && !wasEnabled && runOptions.textChat === true && current())
        showLayerChatTurnedOn(styleManager, layerId);
      const layer = dataManager.getAll().find((item) => item.id === layerId);
      const snapshot = layer && enabled ? layerSnapshot(layer) : null;
      // The Radio layer is its stations on the map; sound is control_radio's.
      const radioAudio =
        layerId === 'radio' && enabled
          ? dataManager.layers.get('radio')?.module?.getUIState?.()
              ?.audioState || 'stopped'
          : null;
      return {
        ok: true,
        action: 'set_layer_visibility',
        layerId,
        label: layer?.name || layerId,
        ...lifecycleSummary,
        ...(snapshot?.feedState ? { feedState: snapshot.feedState } : {}),
        // How old data that stopped updating is, so the answer can say so.
        ...(snapshot?.feedState === 'stale' && Number.isFinite(snapshot.ageSec)
          ? { ageSec: snapshot.ageSec }
          : {}),
        ...(snapshot?.source ? { source: snapshot.source } : {}),
        ...(radioAudio
          ? {
              radioAudio,
              next: RADIO_SOUNDING.includes(radioAudio)
                ? undefined
                : RADIO_LAYER_SILENT,
            }
          : {}),
      };
    }

    if (name === 'select_nearest_aircraft') {
      const layerId = normalizeLayerId(args.layerId || 'flights');
      if (!['flights', 'military'].includes(layerId)) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          error:
            'Nearest-aircraft selection supports Flights or Military Flights only',
        };
      }
      const hasLocationId = Boolean(String(args.locationId || '').trim());
      const hasLocationQuery = Boolean(String(args.locationQuery || '').trim());
      const hasCoordinates =
        args.latitude != null &&
        args.longitude != null &&
        Number.isFinite(Number(args.latitude)) &&
        Number.isFinite(Number(args.longitude));
      if (!hasLocationId && !hasLocationQuery && !hasCoordinates) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'location',
          error:
            'Nearest-aircraft selection needs a preset, place name, or latitude and longitude',
        };
      }
      const locationArgs = {
        waitForArrival: true,
        ...(args.locationId ? { locationId: args.locationId } : {}),
        ...(args.locationQuery ? { query: args.locationQuery } : {}),
        ...(hasCoordinates
          ? {
              latitude: Number(args.latitude),
              longitude: Number(args.longitude),
            }
          : {}),
      };
      const layer = await runGevAction(
        'set_layer_visibility',
        {
          layerId,
          enabled: true,
        },
        runOptions,
      );
      if (layer?.ok !== true || !current()) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'layer',
          cancelled: !current() || Boolean(layer?.cancelled),
          error: layer?.error || `${layerId} could not be enabled`,
          layer,
        };
      }

      const location = await runGevAction(
        'fly_to_location',
        locationArgs,
        runOptions,
      );
      if (location?.ok !== true || !current()) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'location',
          cancelled: !current() || Boolean(location?.cancelled),
          error:
            location?.error ||
            `Could not arrive at ${location?.label || args.locationQuery || args.locationId || 'the requested place'}`,
          location,
          layer,
        };
      }

      const layerModule = dataManager.layers.get(layerId)?.module || null;
      let refreshed = false;
      reportProgress('refresh', location.label);
      try {
        if (typeof dataManager.refreshLayer === 'function') {
          refreshed = await dataManager.refreshLayer(layerId, {
            signal: runOptions.signal,
          });
        } else if (typeof layerModule?.update === 'function') {
          refreshed =
            (await layerModule.update(viewer, {
              signal: runOptions.signal,
            })) !== false;
        }
      } catch {
        refreshed = false;
      }
      // A refresh that failed leaves what was loaded before it: the nearest
      // is still looked for there, and the answer says the refresh failed.
      if (!current()) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'refresh',
          cancelled: true,
          error: 'Nearest-aircraft refresh was cancelled',
          location,
          layer,
        };
      }
      const stats = layerModule?.getStats?.() || {};
      const source =
        String(stats.source || layerModule?.source || '').trim() || null;
      const feedState = layerFeedState({ ...stats, source });
      const feed = {
        state: feedState,
        source,
        count: Number.isFinite(Number(stats.count))
          ? Number(stats.count)
          : null,
        ...(refreshed ? {} : { refreshed: false }),
        // How old data that stopped updating is, by the rule every surface
        // ages it by, so the answer can say so.
        ...(feedState === 'stale' && layerDataAgeMs(stats) !== null
          ? { ageSec: Math.floor(layerDataAgeMs(stats) / 1000) }
          : {}),
      };

      reportProgress('nearest', location.label);
      const nearestEngine = createAnalystEngine(
        analystProviders(viewer, dataManager, {
          floorServices,
          recordLimitByLayer: { [layerId]: Number.MAX_SAFE_INTEGER },
          placeSearch,
          resolveRegionRing,
        }),
      );
      const nearestIn = (scope) =>
        nearestEngine.query(
          {
            layers: [layerId],
            scope,
            filters: [{ field: 'onGround', op: 'eq', value: false }],
            sortBy: 'distance',
            sortDir: 'asc',
            limit: 1,
          },
          { signal: runOptions.signal, isCurrent: current },
        );
      let nearest = await nearestIn({ kind: 'view' });
      // A city view can hold no airborne aircraft while one is just beyond
      // it: the nearest within reach of the place itself is taken then.
      const placed =
        Number.isFinite(location.latitude) &&
        Number.isFinite(location.longitude);
      const widened = !nearest?.items?.[0] && placed && current();
      if (widened)
        nearest = await nearestIn({
          kind: 'radius',
          center: { lat: location.latitude, lon: location.longitude },
          km: NEAREST_AIRCRAFT_REACH_KM,
        });
      const aircraft = nearest?.items?.[0] || null;
      if (!aircraft || !current()) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'nearest',
          cancelled: !current(),
          error: !current()
            ? 'Nearest-aircraft selection was cancelled'
            : feed.state === 'unavailable'
              ? `${layer.label || layerId} is enabled, but ${feed.source || 'its aircraft feed'} is unavailable`
              : `${layer.label || layerId} is enabled${feed.state === 'fallback' ? ` on the ${feed.source || 'fallback'} feed` : ''}${refreshed ? '' : ' (its refresh did not complete)'}, but no airborne aircraft is loaded ${widened ? `within ${NEAREST_AIRCRAFT_REACH_KM} km of ${location.label || 'the destination'}` : `in the ${location.label || 'destination'} view`} yet`,
          location,
          layer,
          feed,
          ...(widened ? { searchedWithinKm: NEAREST_AIRCRAFT_REACH_KM } : {}),
          count: nearest?.count || 0,
        };
      }

      const stableAircraftId = aircraft.icao24 || aircraft.id;
      const selection = await trackEntity(viewer, dataManager, styleManager, {
        query: stableAircraftId,
        layerId,
      });
      if (selection?.ok !== true) {
        return {
          ok: false,
          action: 'select_nearest_aircraft',
          stage: 'selection',
          error:
            selection?.error ||
            'The nearest airborne aircraft could not be selected',
          location,
          layer,
          feed,
          selection,
        };
      }
      return {
        ok: true,
        action: 'select_nearest_aircraft',
        location: location.label,
        layerId,
        label: selection.label,
        feed,
        // Beyond the view, within this many km of the place.
        ...(widened ? { searchedWithinKm: NEAREST_AIRCRAFT_REACH_KM } : {}),
        aircraft: {
          id: stableAircraftId,
          callsign: aircraft.callsign || null,
          altitudeM: aircraft.altitudeM ?? null,
          distanceKm: aircraft.distanceKm ?? null,
          onGround: false,
        },
      };
    }

    if (name === 'show_street_level') {
      return showStreetLevel(args, {
        viewer,
        dataManager,
        styleManager,
        placeSearch,
        runGevAction,
        runOptions,
        current,
        reportProgress,
        otherHandoffs,
      });
    }

    if (name === 'set_visual_style') {
      const style = normalizeStyle(args.style);
      if (!style)
        throw new Error(`Unknown visual style: ${args.style || 'missing'}`);
      styleManager.setStyle(style, { userInitiated: true });
      return { ok: true, action: 'set_visual_style', style };
    }

    if (name === 'set_voice_inactivity_timeout') {
      const operation = readVoicePanelOperation?.();
      if (!operation) return voiceUnavailable(name);
      if (!current() || !operation.isCurrent())
        return { ok: false, action: name, applied: false, cancelled: true };
      const result = operation.setMinutes(args.minutes);
      const duration =
        result.minutes === 0 ? 'disabled' : `${result.minutes} minutes`;
      return {
        ...result,
        action: name,
        say: !result.applied
          ? 'Voice inactivity was not changed.'
          : result.persisted
            ? `Voice inactivity is ${duration}, saved in this browser.`
            : `Voice inactivity is ${duration} for now, but could not be saved in this browser.`,
      };
    }

    function openContext(eventName) {
      if (!setPanelOpen(styleManager, 'global-context-panel', true))
        return false;
      styleManager?.revealPanel?.('global-context-panel');
      if (eventName && typeof CustomEvent === 'function')
        globalThis.document?.dispatchEvent?.(new CustomEvent(eventName));
      return true;
    }

    /** The Recent Imagery run that holds the map, where it is a workflow. */
    function liveImageryRun() {
      return (
        useRunsStore(applicationPinia()).runs.find(
          (run) => run.workflowId === IMAGERY_WORKFLOW && run.liveOn,
        ) ?? null
      );
    }

    // A request refused while Context is covered opens (and saves) nothing.
    async function showContextOverview(
      eventName,
      { target = globalThis.document, detail = {} } = {},
    ) {
      if (
        !current() ||
        isContextRailCovered() ||
        typeof CustomEvent !== 'function'
      )
        return false;
      const chrome =
        detail.section === 'weather'
          ? usePanelChromeStore(applicationPinia())
          : null;
      const wasCollapsed = chrome?.panels['global-context-panel']?.collapsed;
      // On a phone, another sheet can hide an expanded Context.
      const wasHidden = Boolean(chrome) && !isContextSurfaceVisible();
      if (!openContext()) return false;
      if (chrome)
        detail.opened = Boolean(
          (wasCollapsed &&
            chrome.panels['global-context-panel']?.collapsed === false) ||
          (wasHidden && isContextSurfaceVisible()),
        );
      await nextTick();
      if (!current() || isContextRailCovered()) return false;
      detail.explicit = true;
      detail.shown = false;
      if (detail.section === 'weather') {
        detail.isCurrent = current;
        detail.signal = runOptions.signal;
      }
      target?.dispatchEvent?.(new CustomEvent(eventName, { detail }));
      await nextTick();
      // A named section counts as shown once Inspect has scrolled it in.
      if (detail.shown === true && detail.section)
        detail.shown = (await detail.sectionShown) === true;
      return current() && detail.shown === true;
    }

    function contextWeatherState() {
      // Storms have their own card under Layers, never a Weather row.
      if (
        WEATHER_PANEL_LAYER_IDS.some(
          (id) => id !== 'weather-cyclones' && dataManager?.isEnabled?.(id),
        )
      )
        return 'shown';
      const cards = useEntityCardStore(applicationPinia());
      // A folded Inspector stops sampling the camera.
      const pose = findCamera(viewer)?.pose();
      const tier = Number.isFinite(pose?.height)
        ? inspectorViewTier({ heightM: pose.height }, cards.scopeTier)
        : cards.scopeTier;
      const point =
        showsPointWeather(tier) ||
        Boolean(tier && !tier.globe && !inspectorHasLayers(cards.allLayers()));
      if (!point) return 'none';
      const weather = cards.viewWeather;
      if (!weather?.failed) return 'shown';
      const { pending, retryAt } = weather;
      // Inspect can reveal the section after its current or due retry succeeds.
      if (pending || (retryAt != null && retryAt <= Date.now())) return 'shown';
      // Compare the camera pose, not a fresh pick: 3D tile refinement can shift
      // the centre pick of an unmoved camera.
      const savedPose = cards.view?.pose;
      if (
        savedPose &&
        pose &&
        [
          [savedPose.lat, pose.lat, 1e-6],
          [savedPose.lon, pose.lon, 1e-6],
          [savedPose.height, pose.height, 0.5],
          [savedPose.heading, pose.heading, 1e-4],
          [savedPose.pitch, pose.pitch, 1e-4],
          [savedPose.roll, pose.roll, 1e-4],
        ].every(
          ([a, b, tol]) =>
            Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol,
        )
      )
        return 'failed';
      // Match Inspect's ground pick (validated finite) and weather precision.
      const center = voiceAreas.viewCenter();
      const cached = weatherPoint(cards.view?.center);
      const live = weatherPoint(center);
      return cached && live && cached !== live ? 'shown' : 'failed';
    }

    function enableMissionsForList() {
      return runGevAction(
        'set_layer_visibility',
        { layerId: 'rocket-launches', enabled: true },
        { ...runOptions, notificationToken: MISSION_LIST_REVEAL },
      );
    }

    function missionActivationResult(result, stillCurrent) {
      if (!result.ok || stillCurrent()) return result;
      return {
        ...result,
        ok: false,
        cancelled: true,
        listShown: false,
        say: 'Space Missions is on. Context kept your newer selection or tab.',
      };
    }

    /**
     * Open Inspect from a retired panel id. Space Missions turns on if needed.
     * Weather opens when Inspect can show point weather or an enabled weather
     * product. Recent Imagery opens when its readout is available.
     * Inspect shows over an open card with Back to it. Closing is refused,
     * as for the other retired panels: the list is part of Context, and
     * closing it must not close Context with everything else in it.
     */
    async function openContextList(
      { list, name: listName },
      { panelId, open, refusePanel },
    ) {
      const refuse = (say) => refusePanel(say, { unavailable: true });
      const weatherPanel = {
        panelId: 'global-context-panel',
        requestedPanelId: panelId,
        applied: true,
      };
      const cancelledWeather = (applied = false) =>
        refusePanel('This request was superseded.', {
          cancelled: true,
          ...(applied && weatherPanel),
        });
      if (open && list === 'weather' && !current()) return cancelledWeather();
      if (!open)
        return refusePanel(
          `The ${listName} list is part of Context now; nothing was closed. Turn its layer off to hide it, or close Context.`,
        );
      // The Cockpit owns the screen and hides Context. Nothing waits to open
      // it later, so the reply says what is on now and what did not happen.
      const refuseInCockpit = (layerOn) =>
        refuse(
          layerOn
            ? `${listName} is on, but its list cannot open in Context while you are in the cockpit.`
            : list === 'space-missions'
              ? 'Space Missions is still off: its list cannot open in Context while you are in the cockpit.'
              : `The ${listName} list cannot open in Context while you are in the cockpit.`,
        );
      if (styleManager?.getCockpitState?.()?.active)
        return refuseInCockpit(
          list === 'space-missions' &&
            Boolean(dataManager?.isEnabled?.('rocket-launches')),
        );
      let turnedOn = false;
      if (list === 'space-missions') {
        if (
          !dataManager?.isEnabled?.('rocket-launches') ||
          !dataManager?.isEffectivelyEnabled?.('rocket-launches')
        ) {
          const stillCurrent = captureMissionReveal();
          const result = missionActivationResult(
            await enableMissionsForList(),
            stillCurrent,
          );
          if (result?.ok !== true)
            return { ...result, action: 'set_panel_open', panelId, open };
          turnedOn = true;
          if (!current())
            return {
              ok: false,
              action: 'set_panel_open',
              panelId,
              open,
              applied: false,
              cancelled: true,
            };
        }
      } else if (list === 'recent-imagery' && liveImageryRun()) {
        // Recent Imagery as a workflow: its readout is its live run's.
        if (styleManager?.getCockpitState?.()?.active)
          return refuseInCockpit(true);
        if (isContextRailCovered())
          return refuse(
            `Context is covered. Return to the main view to see ${listName}.`,
          );
        if (!openContext()) return refuse('There is no panel to open here.');
        useRunsStore(applicationPinia()).reveal(liveImageryRun().runId);
        return {
          ok: true,
          action: 'set_panel_open',
          panelId: 'global-context-panel',
          requestedPanelId: panelId,
          list,
          open,
          say: `Context shows ${listName} in Runs.`,
        };
      } else if (list === 'weather') {
        const weather = contextWeatherState();
        if (weather === 'failed')
          return refuse('Context has no weather reading for this spot.');
        if (weather === 'none')
          return refuse(
            dataManager?.isEnabled?.('weather-cyclones')
              ? 'Cyclone advisories show as their own card under Layers, not in Weather. Zoom in to read the weather at the centre of the view.'
              : 'No weather layer is on, so Context has no Weather readings to show.',
          );
      } else if (!imageryInInspect.value) {
        return refuse(
          'Recent Imagery is off, so Context has no Recent Imagery to show.',
        );
      }
      if (styleManager?.getCockpitState?.()?.active)
        return refuseInCockpit(turnedOn);
      if (list !== 'space-missions') {
        if (isContextRailCovered())
          return refuse(
            `Context is covered. Return to the main view to see ${listName}.`,
          );
        if (typeof styleManager?.setPanelCollapsed !== 'function')
          return refuse('There is no panel to open here.');
        const detail = { inspect: true, overview: true, section: list };
        const shown = await showContextOverview(CONTEXT_SHOW_VIEW_EVENT, {
          target: globalThis,
          detail,
        });
        const weatherApplied =
          list === 'weather' &&
          (detail.opened || detail.navigated || detail.shown);
        if (list === 'weather' && !current())
          return cancelledWeather(weatherApplied);
        if (
          !shown ||
          useContextStore(applicationPinia()).inspectorTab !== 'inspect'
        ) {
          if (weatherApplied)
            return refusePanel('Context changed, but Weather is not visible.', {
              ...weatherPanel,
              unavailable: true,
            });
          return refuse(`Context could not show ${listName} in Inspect.`);
        }
      } else if (!(await showContextOverview(CONTEXT_MISSIONS_EVENT)))
        return refuse(
          turnedOn
            ? `${listName} is on, but Context could not be opened here.`
            : 'There is no panel to open here.',
        );
      return {
        ok: true,
        action: 'set_panel_open',
        panelId: 'global-context-panel',
        requestedPanelId: panelId,
        list,
        open,
        ...(turnedOn ? { layerTurnedOn: true } : {}),
        say:
          list !== 'space-missions'
            ? `Context shows ${listName} in Inspect.`
            : turnedOn
              ? `${listName} is on; Context shows its list.`
              : `Context shows the ${listName} list.`,
      };
    }

    if (name === 'set_panel_open') {
      const target = resolvePanelTarget(args.panelId || args.panel);
      if (!target)
        throw new Error(
          `Unknown panel: ${args.panelId || args.panel || 'missing'}`,
        );
      const open = args.open !== false;
      const inContext = CONTEXT_PANEL_TARGETS.has(target);
      const panelId = inContext ? 'global-context-panel' : target;
      // The legacy CCTV shortcut opens Camera settings for an open camera
      // card with Cameras on. Otherwise it opens the camera list.
      const view =
        target === 'cctv-panel'
          ? cameraSettingsCardOpen()
            ? 'camera-settings'
            : 'cameras'
          : target;
      const refusePanel = (say, extra) => ({
        ok: false,
        action: name,
        panelId,
        open,
        applied: false,
        say,
        error: say,
        ...extra,
      });
      // Cockpit hides Context. Refuse requests to open its camera, Radio
      // or Street Level views while Cockpit is active.
      if (open && inContext && styleManager?.getCockpitState?.()?.active)
        return {
          ok: false,
          action: 'set_panel_open',
          applied: false,
          error: 'Cockpit is active; exit Cockpit first to open Context.',
        };
      // The retired Radio, CCTV and Street Level panels have nothing of
      // their own to close: their content is part of Context, and closing
      // them must not close Context with everything else in it.
      if (!open && inContext) {
        const say =
          'That panel is part of Context now; nothing was closed. Turn its layer off to hide it, or close Context.';
        return refusePanel(say);
      }
      // Radio's stations show in Context only while Radio is on: it is
      // turned on first.
      let panelLayerTurnedOn = false;
      const turnOnForPanel = async (layerId, label) => {
        const { turnedOn, loading, failed } = await turnLayersOn(
          [layerId],
          runOptions,
        );
        if (failed.length)
          return refusePanel(
            `${label} could not be turned on: ${failed[0].error}`,
          );
        if (loading.length)
          return refusePanel(
            `${label} is turning on and still loading, so Context was not opened yet.`,
            { layerTurnedOn: true, stillLoading: true },
          );
        if (!current())
          return refusePanel('This request was superseded.', {
            cancelled: true,
          });
        panelLayerTurnedOn = turnedOn.length > 0;
        return null;
      };
      if (
        open &&
        view === 'radio-panel' &&
        !dataManager?.isEnabled?.('radio')
      ) {
        if (!dataManager?.layers?.has?.('radio'))
          return refusePanel(
            'Radio is off, so Context has no stations to show.',
          );
        const refused = await turnOnForPanel('radio', 'Radio');
        if (refused) return refused;
      }
      // Camera settings exist only on an open camera card: with none there
      // is nothing to show, so say so rather than open Context on nothing.
      if (open && target === 'camera-settings' && !cameraSettingsCardOpen()) {
        const say =
          'No camera card is open, so there are no camera settings to show. Pick a camera on the map, in Context, in search or by voice first.';
        return refusePanel(say);
      }
      if (open && view === 'cameras' && !dataManager?.isEnabled?.('cctv')) {
        if (!dataManager?.layers?.has?.('cctv'))
          return refusePanel('Cameras is off, so Context has no cameras.');
        const refused = await turnOnForPanel('cctv', 'Cameras');
        if (refused) return refused;
      }
      // Street Level's panel is retired: a photo the viewer has accepted
      // has its card in Context; otherwise (none, still opening, rejected)
      // its controls are on its Data Layers row.
      if (open && view === 'street-level-panel') {
        const layer = dataManager?.layers?.get?.(STREET_LEVEL_LAYER_ID)?.module;
        const { photo, reason } = acceptedStreetLevelPhoto(layer);
        if (!photo) {
          const menu = await runGevAction(
            'show_data_layers_menu',
            { layerId: STREET_LEVEL_LAYER_ID },
            runOptions,
          );
          return {
            ...menu,
            reason,
            say:
              menu.say ?? `${reason} Street Level controls are in Data Layers.`,
          };
        }
        if (isContextRailCovered() && styleManager?.exitContextSelectionView) {
          const cards = useEntityCardStore(applicationPinia());
          const selection = cards.selectionGeneration();
          if (styleManager.exitContextSelectionView()) {
            await nextTick();
            if (
              !current() ||
              cards.selectionGeneration() !== selection ||
              acceptedStreetLevelPhoto(layer).photo?.id !== photo.id
            )
              return {
                ok: false,
                action: name,
                applied: false,
                cancelled: true,
              };
          }
        }
        if (isContextRailCovered()) {
          const say =
            'Context is covered. Return to the main view to see the street-level photo.';
          return refusePanel(say);
        }
        if (!openContext())
          return refusePanel('There is no panel to open here.');
        announceStreetLevelPhoto(photo, { explicit: true });
        // The bridge picks the card synchronously. A mission over Inspect leaves
        // when the new card's selection is handled, before the next render.
        await nextTick();
        const cards = useEntityCardStore(applicationPinia());
        if (
          cards.card?.key === streetLevelCardKey(photo.id) &&
          isContextSurfaceVisible() &&
          cards.panelSurface === 'mission'
        )
          return refusePanel(
            "A Space Mission is over the street-level photo's card in Context. Back from the mission shows the photo.",
          );
        if (
          cards.card?.key !== streetLevelCardKey(photo.id) ||
          !isContextSurfaceVisible() ||
          (cards.panelSurface && cards.panelSurface !== 'item')
        )
          return refusePanel(
            "Context opened, but the street-level photo's card is not showing. Pick the photo in Context's Street Level list.",
          );
        // A later request that did not open leaves its error beside the
        // photo still shown: say which one this is.
        const lastError = layer?.getUIState?.()?.street?.error;
        return {
          ok: true,
          action: 'set_panel_open',
          panelId: 'global-context-panel',
          open,
          ...(lastError
            ? {
                say: 'Showing the current street-level photo. The latest request failed.',
              }
            : {}),
        };
      }
      if (panelId === 'voice-settings' || panelId === 'voice-preview')
        return showVoicePanel(
          panelId === 'voice-settings' ? 'settings' : 'preview',
          open,
          runOptions,
        );
      if (panelId === 'provider-settings') {
        if (!current())
          return {
            ok: false,
            action: name,
            panelId,
            applied: false,
            cancelled: true,
          };
        const doc = globalThis.document;
        // The setup owner (src/keySetup.js) publishes the dialog and takes
        // its open and close requests.
        const settings = useProviderSettingsStore(applicationPinia());
        const concealed =
          open &&
          [
            'ui-clean-view',
            'recording-mode',
            'cockpit-mode',
            'scene-playback-mode',
          ].some((mode) => doc?.body?.classList?.contains(mode));
        if (concealed || settings.view?.ready !== true || !settings.controls) {
          const error = concealed
            ? 'Provider Settings is hidden in the current view. Leave that view before opening it.'
            : 'Provider Settings is unavailable in this runtime.';
          return {
            ok: false,
            action: name,
            panelId,
            applied: false,
            unavailable: true,
            error,
            say: error,
          };
        }
        if (open) settings.controls.open();
        else settings.controls.close();
        // Opening unhides at once; closing drops visible before its fade ends.
        const dialog = settings.view.dialog;
        const applied = open ? !dialog.hidden : !dialog.visible;
        const say = applied
          ? `Provider Settings is ${open ? 'open' : 'closed'}.`
          : 'Provider Settings did not change.';
        return {
          ok: applied,
          action: name,
          panelId,
          applied,
          open: applied ? open : !dialog.hidden,
          say,
          ...(!applied ? { error: say } : {}),
        };
      }
      const contextList = CONTEXT_LIST_PANELS.get(panelId);
      if (contextList)
        return openContextList(contextList, { panelId, open, refusePanel });
      const applied =
        open && inContext
          ? openContext(
              view === 'camera-settings'
                ? CAMERA_SETTINGS_EVENT
                : CONTEXT_NEARBY_EVENT,
            )
          : setPanelOpen(styleManager, panelId, open);
      if (!applied) {
        const say = panelLayerTurnedOn
          ? 'The layer is on, but there is no panel to open here.'
          : 'There is no panel to open here.';
        return {
          ok: false,
          action: 'set_panel_open',
          panelId,
          open,
          say,
          error: say,
          ...(panelLayerTurnedOn ? { layerTurnedOn: true } : {}),
        };
      }
      return {
        ok: true,
        action: 'set_panel_open',
        panelId,
        open,
        ...(panelLayerTurnedOn ? { layerTurnedOn: true } : {}),
      };
    }

    if (name === 'set_context_mode') {
      if (!styleManager?.setContextMode) {
        return {
          ok: false,
          action: 'set_context_mode',
          error: 'Context mode control unavailable',
        };
      }
      const mode = normalizeContextMode(args.mode || args.contextMode);
      if (
        mode === null &&
        args.mode != null &&
        String(args.mode || '').trim() !== 'off'
      ) {
        return {
          ok: false,
          action: 'set_context_mode',
          error: `Unknown context mode: ${args.mode || 'missing'}`,
        };
      }
      const cancellationState = () =>
        withContextModeVocabulary(
          typeof styleManager.getContextModeState === 'function'
            ? styleManager.getContextModeState()
            : {},
        );
      if (!current()) {
        return {
          ok: false,
          action: 'set_context_mode',
          cancelled: true,
          error: 'Context request was cancelled before it could run',
          ...cancellationState(),
        };
      }
      if (mode === 'nearby') {
        // Contacts is retired: Context's Nearby view (nothing picked) lists
        // what is around, so a contacts request opens Context there and
        // switches no mode. (Cockpit still uses its own internal mode.)
        if (styleManager?.getCockpitState?.()?.active) {
          return {
            ok: false,
            action: 'set_context_mode',
            error:
              'Cockpit is active; exit Cockpit first to see what is nearby in Context.',
          };
        }
        if (!(await showContextOverview(CONTEXT_NEARBY_EVENT))) {
          const say = 'There is no Context panel to open here.';
          return {
            ok: false,
            action: 'set_context_mode',
            mode: 'nearby',
            applied: false,
            say,
            error: say,
          };
        }
        return {
          ok: true,
          action: 'set_context_mode',
          mode: 'nearby',
          say: 'Context shows what is nearby.',
        };
      }
      if (mode === 'space-missions') {
        // Space Missions is an ordinary layer, not a Context mode; older
        // phrasings still reach it through this alias. Turning it on leaves
        // the person's other layers as they are, apart from Satellites, which
        // it uses for orbit data and restores when it turns off. Its list is
        // Context's Inspect view.
        const stillCurrent = captureMissionReveal();
        const result = missionActivationResult(
          await enableMissionsForList(),
          stillCurrent,
        );
        if (result?.ok !== true || !current())
          return {
            ...result,
            action: 'set_context_mode',
            mode: 'space-missions',
          };
        // Show the list even when the layer was already on, but never under
        // the Cockpit, which owns the screen (as the layer's own reveal).
        // Nothing opens the list once the Cockpit ends.
        const cockpit = Boolean(styleManager?.getCockpitState?.()?.active);
        const listShown =
          !cockpit && (await showContextOverview(CONTEXT_MISSIONS_EVENT));
        return {
          ...result,
          action: 'set_context_mode',
          mode: 'space-missions',
          listShown,
          say: listShown
            ? 'Space Missions is on; Context shows its Missions list.'
            : cockpit
              ? 'Space Missions is on, but its list cannot open in Context while you are in the cockpit.'
              : 'Space Missions is on, but Context could not be opened here.',
        };
      }
      const contextState = styleManager.getContextModeState?.() || {};
      if (
        mode === 'off' &&
        !contextState.mode &&
        !contextState.changing &&
        !contextState.entering &&
        !dataManager.isEffectivelyEnabled?.('military-awareness') &&
        (dataManager.isEffectivelyEnabled?.('rocket-launches') ??
          dataManager.isEnabled?.('rocket-launches'))
      ) {
        // "Exit Space Missions" still arrives as context off. With no Context
        // mode on, entering or starting (Contacts), Space Missions, on or
        // still starting, is what is being left: switch its layer off.
        const result = await runGevAction(
          'set_layer_visibility',
          { layerId: 'rocket-launches', enabled: false },
          runOptions,
        );
        return {
          ...result,
          action: 'set_context_mode',
          mode: 'off',
        };
      }
      const result = await styleManager.setContextMode(null, {
        signal: runOptions.signal,
        isCurrent: runOptions.isCurrent,
      });
      if (!current() && result?.ok !== true) {
        return {
          ...withContextModeVocabulary(result),
          ok: false,
          action: 'set_context_mode',
          cancelled: true,
          error:
            result?.error ||
            'Context request was cancelled before it completed',
          ...cancellationState(),
        };
      }
      return withContextModeVocabulary(result);
    }

    if (name === 'control_cockpit') {
      if (!styleManager?.controlCockpit) {
        return {
          ok: false,
          action: 'control_cockpit',
          error: 'Cockpit control unavailable',
        };
      }
      const rawAction = args.action || args.command;
      const action = normalizeCockpitAction(rawAction);
      const notificationToken = args.notificationToken || null;
      if (!action) {
        return {
          ok: false,
          action: 'control_cockpit',
          error: `Unknown cockpit action: ${args.action || args.command || 'missing'}`,
        };
      }
      if (args.voicePanel !== undefined) {
        if (
          action !== 'exit' ||
          !['preview', 'settings'].includes(args.voicePanel)
        )
          return {
            ok: false,
            action: 'control_cockpit',
            applied: false,
            error: 'Voice panel reveal requires exit and a valid view.',
          };
        const result = await showVoicePanel(args.voicePanel, true, runOptions);
        return {
          ...result,
          action: 'control_cockpit',
          cockpitAction: 'exit',
          voicePanel: args.voicePanel,
        };
      }
      const inferred = normalizeCockpitNavigationHints(rawAction);
      const targetLayer = normalizeCockpitTargetLayer(
        args.targetLayer || inferred.targetLayer || args.layer || args.layerId,
      );
      const aircraftClass = normalizeAircraftClassFilter(
        args.aircraftClass ||
          inferred.aircraftClass ||
          args.type ||
          args.filterType,
      );
      // Entry changes no Context mode, layer or detection setting, as the
      // COCKPIT button does not. An entry whose target layer is off says so;
      // with enableLayers:true that layer is switched on as a plain layer the
      // person can switch off, and switched off again if entry fails.
      // Contacts stays as it is.
      let rollbackTarget;
      let switchedOn = null;
      // The aircraft this entry tracked from its aircraft argument.
      let ridden = null;
      // A failed or superseded entry gives tracking back: the aircraft
      // tracked before, else none, unless something else has taken it since.
      const restoreTracking = () => {
        if (!ridden) return null;
        const { layerId, icao24 } = ridden;
        ridden = null;
        try {
          const now = styleManager.getAircraftTrackingTarget?.() || null;
          if (!now || String(now.id) !== String(icao24)) return null;
          const previous = rollbackTarget
            ? dataManager.layers?.get?.(rollbackTarget.layerId)?.module
            : null;
          if (previous?.trackById?.(rollbackTarget.id, { origin: 'voice' }))
            return 'restored';
          return dataManager.layers
            ?.get?.(layerId)
            ?.module?.stopTracking?.({ origin: 'voice' }) === false
            ? null
            : 'released';
        } catch {
          return null;
        }
      };
      // A switch-off undoing this action's own switch-on; it runs even for a
      // turn that went stale, so a failed entry leaves no layer behind.
      const switchBackOff = async () => {
        if (!switchedOn) return null;
        return runGevAction(
          'set_layer_visibility',
          { layerId: switchedOn, enabled: false },
          {},
        );
      };
      // A switch of ride from inside the Cockpit, which left it first.
      let switching = false;
      const failed = async (result) => {
        const trackingRollback = restoreTracking();
        const layerRollback = await switchBackOff();
        let cockpitRollback = null;
        if (switching) {
          switching = false;
          let back;
          try {
            back = await styleManager.controlCockpit('enter', {
              notificationToken,
              targetLayer: rollbackTarget?.layerId || null,
              rollbackTarget,
            });
          } catch {
            back = null;
          }
          cockpitRollback = back?.ok === true ? 're-entered' : 'left';
        }
        return {
          ...result,
          ...(trackingRollback ? { trackingRollback } : {}),
          ...(layerRollback ? { layerRollback } : {}),
          ...(cockpitRollback
            ? {
                cockpitRollback,
                error: `${result.error || 'The switch failed'}. ${
                  cockpitRollback === 're-entered'
                    ? 'The Cockpit is back on the aircraft it was on.'
                    : 'The Cockpit was left and could not be entered again.'
                }`,
              }
            : {}),
        };
      };
      if (action === 'enter') {
        if (!current()) {
          return {
            ok: false,
            action: 'control_cockpit',
            cancelled: true,
            error: 'Cockpit entry was cancelled before it could run',
            state: styleManager.getCockpitState?.() || null,
          };
        }
        rollbackTarget = styleManager.getAircraftTrackingTarget?.() || null;
        const layerOff =
          COCKPIT_AIRCRAFT_LAYERS.includes(targetLayer) &&
          dataManager.layers?.has?.(targetLayer) &&
          !dataManager.isEnabled?.(targetLayer)
            ? targetLayer
            : null;
        if (layerOff && !enableLayersAsked(args))
          return {
            ok: false,
            action: 'control_cockpit',
            applied: false,
            layerOff,
            error: `${layerOffNote(layerOff)} control_cockpit with enableLayers:true turns it on and enters.`,
            state: styleManager.getCockpitState?.() || null,
          };
        if (layerOff) {
          const layer = await runGevAction(
            'set_layer_visibility',
            { layerId: layerOff, enabled: true },
            runOptions,
          );
          if (layer?.ok === true) switchedOn = layerOff;
          // The search needs the layer's aircraft, which arrive with its
          // first data, not with the switch.
          if (layer?.ok === true && current())
            await waitForLayerFirstData(dataManager, layerOff, runOptions);
          if (layer?.ok !== true || !current()) {
            return failed({
              ok: false,
              action: 'control_cockpit',
              cancelled: !current() || Boolean(layer?.cancelled),
              error:
                layer?.error ||
                (layer?.ok === true
                  ? 'Cockpit entry was cancelled before it could run'
                  : `${layerName(layerOff)} could not be switched on`),
              layer,
              state: styleManager.getCockpitState?.() || null,
            });
          }
        }
      }
      // A named aircraft (an icao24 or callsign, as candidates list them) is
      // tracked here and ridden, so picking and entering take one call. An
      // exact match wins; several partial ones are listed, not chosen.
      const aircraft = String(args.aircraft || '').trim();
      const aircraftIgnored =
        aircraft && action !== 'enter'
          ? {
              aircraftIgnored: true,
              note: `aircraft applies to enter only; ${action} ignored it.`,
            }
          : null;
      if (action === 'enter' && aircraft) {
        const wanted = (
          targetLayer ? [targetLayer] : COCKPIT_AIRCRAFT_LAYERS
        ).filter((id) => ['flights', 'military'].includes(id));
        const on = wanted.filter((id) => dataManager.isEnabled?.(id));
        const off = wanted.filter(
          (id) => dataManager.layers?.has?.(id) && !dataManager.isEnabled?.(id),
        );
        const { exact, partial } = cockpitAircraftMatches(aircraft, on);
        const matches = exact.length ? exact : partial;
        const offNote = off.length ? ` ${off.map(layerOffNote).join(' ')}` : '';
        if (matches.length !== 1)
          return failed({
            ok: false,
            action: 'control_cockpit',
            aircraft,
            ...(off.length ? { layersOff: off } : {}),
            ...(matches.length
              ? {
                  candidates: matches
                    .slice(0, COCKPIT_CANDIDATES)
                    .map(({ record, layerId, distanceKm }) =>
                      compactAircraft(record, layerId, distanceKm),
                    ),
                }
              : {}),
            error: matches.length
              ? `${matches.length} loaded aircraft ${exact.length ? 'match' : 'partly match'} ${aircraft}; candidates lists them.${offNote}`
              : on.length
                ? `No loaded aircraft matches ${aircraft}.${offNote}`
                : `No aircraft layer is on.${offNote}`,
          });
        const [{ layerId, record }] = matches;
        // Already in the Cockpit: the ride switches by leaving it, tracking
        // the named aircraft and entering again. A failure on the way enters
        // again on the aircraft it was on.
        if (styleManager.getCockpitState?.()?.active) {
          let left;
          try {
            left = await styleManager.controlCockpit('exit', {
              notificationToken,
            });
          } catch (error) {
            left = { ok: false, error: error?.message };
          }
          if (left?.ok !== true)
            return {
              ok: false,
              action: 'control_cockpit',
              aircraft,
              error: `The Cockpit could not be left to switch to ${aircraft}: ${left?.error || 'exit failed'}. It is still on the aircraft it was on.`,
              state: styleManager.getCockpitState?.() || null,
            };
          switching = true;
        }
        const tracked = await trackEntity(
          viewer,
          dataManager,
          styleManager,
          { query: record.icao24, layerId },
          { isCurrent: current },
        );
        if (tracked?.ok === true)
          ridden = {
            layerId,
            icao24: record.icao24,
            callsign: record.callsign ?? null,
            ...(exact.length ? {} : { partialMatch: true }),
          };
        if (tracked?.ok !== true || !current())
          return failed({
            ok: false,
            action: 'control_cockpit',
            cancelled: !current() || Boolean(tracked?.cancelled),
            aircraft,
            error: !current()
              ? 'Cockpit entry was cancelled before it could run'
              : tracked?.error || `${aircraft} could not be tracked`,
            state: styleManager.getCockpitState?.() || null,
          });
      }
      // With nothing selected, tracked or named, entry has nothing to ride;
      // a failure then also reports what can be seen.
      const nothingTracked =
        action === 'enter' &&
        !ridden &&
        !targetLayer &&
        !rollbackTarget &&
        !selectedCockpitTarget(dataManager) &&
        !styleManager.getCockpitState?.()?.active;
      const selectedTarget =
        action === 'enter' && !ridden
          ? selectedCockpitTarget(dataManager)
          : null;
      let cockpitResult;
      try {
        cockpitResult = await styleManager.controlCockpit(action, {
          notificationToken,
          targetLayer: ridden?.layerId || targetLayer,
          aircraftClass: ridden ? null : aircraftClass,
          selectedTarget,
          rollbackTarget,
        });
      } catch (error) {
        cockpitResult = {
          ok: false,
          action: 'control_cockpit',
          threw: true,
          error: error instanceof Error ? error.message : String(error),
          state: styleManager.getCockpitState?.() || null,
        };
      }
      if (cockpitResult?.ok === true) {
        // The aircraft ridden, with its altitude, climb, speed and whether
        // it is on the ground, so its phase of flight is known.
        const flown =
          action === 'enter' ? riddenAircraft(dataManager, styleManager) : null;
        const riding = ridden || flown ? { ...flown, ...ridden } : null;
        ridden = null;
        return {
          ...cockpitResult,
          ...(riding ? { riding } : {}),
          ...(aircraftIgnored || {}),
        };
      }
      if (
        (action === 'next' || action === 'previous') &&
        /no further context target/i.test(String(cockpitResult?.error || ''))
      ) {
        const asked = String(aircraftClass || '')
          .replace(/["\\]/g, '')
          .slice(0, 40);
        cockpitResult = {
          ...cockpitResult,
          error:
            `No other ${asked ? `"${asked}" ` : ''}aircraft${targetLayer ? ` on ${layerName(targetLayer)}` : ''} is loaded among the Cockpit's nearby contacts, so the Cockpit stayed on the same aircraft.` +
            (asked
              ? ' aircraftClass matches aircraft types (helicopter, airliner), not a phase of flight.'
              : '') +
            ' analyst_query finds loaded aircraft by verticalRateMps, altitudeM or onGround, and control_cockpit enter with aircraft rides one.',
        };
      }
      // Its own error stays; a refusal or a fault adds nothing to it.
      if (
        nothingTracked &&
        !cockpitResult?.cancelled &&
        !cockpitResult?.refused &&
        !cockpitResult?.threw &&
        current()
      ) {
        const { note, ...context } = await cockpitEntryContext(
          targetLayer,
          aircraftClass,
        );
        cockpitResult = {
          ...cockpitResult,
          ...context,
          ...(note ? { note } : {}),
        };
      }
      return failed({ ...cockpitResult, ...(aircraftIgnored || {}) });
    }

    if (name === 'show_data_layers_menu') {
      const layerId = normalizeLayerId(args.layerId || args.layer);
      const row =
        layerId && dataManager.layers.has(layerId)
          ? findDataLayerRow(document, CSS.escape(layerId))
          : null;
      const panelId = openLayerPanel(styleManager, row);
      const focusedLayer = row ? await focusDataLayerRow(row, layerId) : null;
      return {
        ok: true,
        action: 'show_data_layers_menu',
        panelId,
        focusedLayer,
        layers: dataManager
          .getAll()
          .filter((layer) => layer.showInTogglePanel !== false)
          .map((layer) => ({
            id: layer.id,
            name: layer.name,
            enabled: layer.enabled,
            count: layerItemCount(layer.stats),
          })),
      };
    }

    if (name === 'fly_to_location') {
      if (!runOptions.internalAutoFly) invalidateAnalystQueries();
      // A referenced contact moves: locate it now, not from the old list.
      if (args.entity?.layerId && args.entity?.id) {
        const located = locateLayerEntity(dataManager, args.entity);
        if (!located) {
          return {
            ok: false,
            action: 'fly_to_location',
            error: `${goneName(args.entity)} is no longer loaded`,
          };
        }
        const { entity: _entity, ...rest } = args;
        return runGevAction(
          name,
          { ...rest, latitude: located.lat, longitude: located.lon },
          runOptions,
        );
      }
      // A preset sent with a place name that is not that preset ("dc" with
      // "Boston"): the name is the place asked for, so the flight goes there
      // and the answer says which preset was left out.
      const presetId = normalizeLocationId(args.locationId);
      const named = String(args.query || '').trim();
      // A locationId that is no preset ("boston") is a place name: it is
      // searched as one.
      const unknownPreset = String(args.locationId || '').trim();
      const placed =
        args.referent !== undefined ||
        (Number.isFinite(Number(args.latitude)) &&
          Number.isFinite(Number(args.longitude)));
      if (unknownPreset && !presetId && !named && !placed) {
        const { locationId: _unknown, ...rest } = args;
        const flown = await runGevAction(
          name,
          { ...rest, query: unknownPreset },
          runOptions,
        );
        return flown && typeof flown === 'object'
          ? {
              ...flown,
              presetLeftOut: `"${unknownPreset}" is not a city preset, so it was searched as a place name.`,
            }
          : flown;
      }
      if (
        presetId &&
        named &&
        named.toLowerCase() !== 'pointer' &&
        !nameNamesPreset(named, presetId)
      ) {
        const { locationId: _preset, ...byName } = args;
        const city = CITY_POIS[presetId];
        const near = cityBias(city);
        // The name is searched near the preset's city, so a part of it
        // ("downtown") stays in that city and another city keeps its name.
        const flown = await runGevAction(name, byName, {
          ...runOptions,
          ...(near ? { searchBias: near } : {}),
        });
        return flown && typeof flown === 'object'
          ? {
              ...flown,
              presetLeftOut: `locationId "${args.locationId}" is ${city?.name || presetId}, not "${named}", so "${named}" was searched instead, near ${city?.name || presetId}.`,
            }
          : flown;
      }
      // Chained fly-tos: a grab during an earlier one still flying counts.
      // The flight replaced is the last one that moved, past lookups that
      // found nothing.
      const selection = contextCard?.generation?.();
      const inputAtRequest = manualCameraInputCount();
      const prior = voiceFlightTarget(voiceFlight);
      const flight = trackVoiceFlight(
        prior && !prior.done ? prior.inputCount : inputAtRequest,
        prior,
      );
      // Navigation by anything but a voice fly-to since this one began.
      flight.handoffs = otherHandoffs();
      voiceFlight = flight;
      const reply = voiceReplyOf(runOptions);
      if (reply !== null && replyFlights?.reply !== reply)
        replyFlights = { reply, moved: false, foundNothing: false };
      const replyRecord = reply !== null ? replyFlights : null;
      for (const notify of [...voiceFlightWatchers]) notify();
      // A motion already running (one the model sent before this fly-to) is
      // stopped when the flight takes navigation; the result says so.
      let stoppedMotion = null;
      const noteStop =
        (hook) =>
        (...hookArgs) => {
          const before = getActiveCameraMotion();
          const handoffsBefore = cameraHandoffs;
          try {
            return hook(...hookArgs);
          } finally {
            // A voice fly-to's own stamps are not another navigation, even
            // for the flight it replaces (a later lookup may find nothing).
            voiceFlightHandoffs += cameraHandoffs - handoffsBefore;
            if (
              before &&
              !stoppedMotion &&
              getActiveCameraMotion()?.motionId !== before.motionId
            )
              stoppedMotion = before.kind;
          }
        };
      const flown = flyToRequestedLocation(viewer, args, {
        onFlightStart: flight.start,
        searchBias: runOptions.searchBias || null,
        onFlightEnd: flight.settle,
        onProgress: reportProgress,
        placeSearch,
        searchNavigation,
        signal: runOptions.signal,
        runImmediate:
          typeof styleManager?.runImmediateLocationNavigation === 'function'
            ? noteStop((navigate) =>
                styleManager.runImmediateLocationNavigation(navigate),
              )
            : null,
        beginDeferred:
          typeof styleManager?.beginDeferredLocationNavigation === 'function'
            ? noteStop(() => styleManager.beginDeferredLocationNavigation())
            : null,
        reassertDeferred:
          typeof styleManager?.reassertDeferredLocationNavigation === 'function'
            ? noteStop((generation) =>
                styleManager.reassertDeferredLocationNavigation(generation),
              )
            : null,
        onStart: noteStop(() => {
          if (typeof styleManager?.beginLocationNavigation === 'function') {
            styleManager.beginLocationNavigation();
            return;
          }
          interruptCameraMotion('nav:fly_to_location');
          if (isFollowing(viewer)) stopAllTracking(viewer, dataManager);
        }),
      });
      // No flight started: nothing to wait for. A lookup that was not found,
      // threw, or was cancelled once a newer voice fly-to had begun (which
      // takes navigation from it) moved nothing, so a queued motion looks
      // past it to the flight it replaced. One cancelled while still the
      // latest voice flight lost navigation to something else (a search, a
      // share link, Cockpit): the motion then refuses. A flight its own hooks
      // already settled (cancelled mid-air) keeps its status.
      const notStarted = () => {
        if (!flight.done) flight.movedNothing = true;
        flight.settle('failed');
      };
      flown.then((result) => {
        if (result?.ok === true) return;
        if (result?.cancelled && voiceFlight === flight)
          flight.settle('failed');
        else notStarted();
      }, notStarted);
      // After the outcome above, which marks a lookup that moved nothing.
      const noteReply = (result) => {
        if (!replyRecord) return;
        if (result?.ok === true) replyRecord.moved = true;
        else if (flight.movedNothing) replyRecord.foundNothing = true;
      };
      flown.then(noteReply, () => noteReply(null));
      // A request that names a place ("go to Austin") is a place pick: its
      // card opens in Context. Skip coordinate flights (even with a query),
      // item flights, and flights a later tool depends on (waitForArrival).
      if (
        (args.query || args.locationId) &&
        !args.entity &&
        !(Number.isFinite(args.latitude) && Number.isFinite(args.longitude)) &&
        args.waitForArrival !== true &&
        args.announcePlacePick !== false
      ) {
        const pickCurrent = () =>
          !runOptions.signal?.aborted &&
          voiceFlight === flight &&
          manualCameraInputCount() === inputAtRequest &&
          otherHandoffs() === flight.handoffs &&
          contextCard?.generation?.() === selection;
        flown.then(
          (result) => {
            if (
              !current() ||
              !pickCurrent() ||
              result?.ok !== true ||
              !(result.query || result.locationId) ||
              !Number.isFinite(result.latitude) ||
              !Number.isFinite(result.longitude)
            )
              return;
            // The accepted pick may finish after the successful tool call
            // releases its authority. Cancellation and newer picks still win.
            announcePlacePick({
              isCurrent: pickCurrent,
              framed: true,
              name: result.label || String(args.query || ''),
              latitude: result.latitude,
              longitude: result.longitude,
              query: String(args.query || ''),
            });
          },
          () => {},
        );
      }
      return flown.then((result) =>
        stoppedMotion && result && typeof result === 'object'
          ? { ...result, stoppedMotion }
          : result,
      );
    }

    if (name === 'adjust_camera_zoom') {
      const result = adjustCameraZoom(viewer, args);
      if (result.ok) useEntityCardStore(applicationPinia()).noteViewCommand();
      return result;
    }

    if (name === 'zoom_to_globe') {
      analystEpoch += 1;
      if (typeof styleManager?.resetToGlobeView === 'function') {
        return styleManager.resetToGlobeView();
      }
      const result = flyToGlobeView(viewer, {
        onComplete: () =>
          useEntityCardStore(applicationPinia()).noteViewCommand(),
      });
      return {
        ok: true,
        action: 'zoom_to_globe',
        heightKm: Math.round(GLOBE_VIEW.heightM / 1000),
        centeredOn: {
          latitude: Number(result.latitude.toFixed(2)),
          longitude: Number(result.longitude.toFixed(2)),
        },
      };
    }

    if (name === 'next_satellite_pass') {
      return nextSatellitePass(viewer, dataManager, args);
    }

    if (name === 'next_iss_pass') {
      return nextIssPass(viewer, dataManager, args);
    }

    if (name === 'resolve_area') {
      const resolved = await voiceAreas.resolveAreaAction(args, {
        signal: runOptions.signal,
        isCurrent: current,
        progress: reportProgress,
      });
      // The geometry goes to the page's own callers, never into the answer.
      if (resolved.ok)
        runOptions.onArea?.(voiceAreas.store.get(resolved.areaId));
      return resolved;
    }

    if (name === 'find_imagery') {
      return findImagery(
        {
          dataManager,
          viewer,
          getArea: (areaId) => voiceAreas.store.get(areaId),
          enableLayer: (enabled) =>
            runGevAction(
              'set_layer_visibility',
              { layerId: 'recent-imagery', enabled },
              runOptions,
            ),
          progress: reportProgress,
        },
        args,
        { isCurrent: current, signal: runOptions.signal },
      );
    }

    if (name === 'osm_query') {
      return osmQuery(
        {
          dataManager,
          getArea: (areaId) => voiceAreas.store.get(areaId),
          viewBox: () => cameraViewBox(viewer),
          viewCenter: () => voiceAreas.viewCenter(),
          enableLayer: (enabled) =>
            runGevAction(
              'set_layer_visibility',
              { layerId: 'osm-places', enabled },
              runOptions,
            ),
          search: searchOsmFeatures,
          readLive: (layerId, request, options) =>
            readLiveSide(
              {
                providers: analystProviders(viewer, dataManager, {
                  isWarming: (key) => layerIsWarming(_layerEnabledAt, key),
                }),
                clock: worldClock,
              },
              layerId,
              request,
              options,
            ),
          onCredit: () => registerDynamicCredit(viewer, OSM_PLACES_CREDIT),
          // The listed places become the analyst's "last answer", so
          // "which of those…" filters them and never an older set.
          rememberResults: (
            rows,
            presentation,
            { truncated = false, layerId = 'osm-places', recordsAt } = {},
          ) => {
            if (!current()) return;
            if (rows)
              ensureAnalystEngine().remember(layerId, rows, {
                presentation,
                truncated,
                recordsAt,
              });
            else analystEngine?.reset();
          },
          progress: reportProgress,
        },
        args,
        { isCurrent: current, signal: runOptions.signal },
      );
    }

    if (name === 'analyst_query') {
      // 1) Normalize `show` & validate before any camera, layer, or Spotlight write.
      const hasExplicitShow = args.show !== undefined && args.show !== null;
      if (hasExplicitShow && !ANALYST_SHOW_MODES.includes(args.show)) {
        return {
          ok: false,
          action: 'analyst_query',
          code: 'BAD_VALUE',
          field: 'show',
          allowed: [...ANALYST_SHOW_MODES],
          error: `Unknown show mode "${args.show}". Allowed: ${ANALYST_SHOW_MODES.join(', ')}.`,
        };
      }
      const showMode = hasExplicitShow
        ? args.show
        : args.spotlight === true
          ? 'highlight'
          : 'list';
      const spotlightMode = ANALYST_SHOW_TO_SPOTLIGHT_MODE[showMode] || null;
      const visualRequest = spotlightMode !== null;
      // Explicit show='highlight'|'only'|'hide' turns off layers on unless
      // enableLayers:false; legacy spotlight:true preserves the opt-in policy.
      const shouldEnableLayers =
        hasExplicitShow && visualRequest
          ? args.enableLayers !== false
          : enableLayersAsked(args);

      const hasFilters = Array.isArray(args.filters) && args.filters.length > 0;
      const hasNarrowingScope = Boolean(
        args.scope && args.scope.kind && args.scope.kind !== 'anywhere',
      );
      if (
        (showMode === 'only' || showMode === 'hide') &&
        !args.followUp &&
        !hasFilters &&
        !hasNarrowingScope
      ) {
        return {
          ok: false,
          action: 'analyst_query',
          code: 'BROAD_VISIBILITY_CHANGE',
          error:
            'Use set_layer_visibility to show or hide an entire layer with no filter or area scope.',
        };
      }

      // Bump invalidation epoch for any pending analyst_query; track our own
      // epoch, external camera handoffs, manual camera input, and world clock.
      invalidateAnalystQueries();
      const myAnalystEpoch = analystEpoch;
      const spotlightClearAtStart = getSpotlightClearEpoch();
      const otherHandoffsAtStart = otherHandoffs();
      const manualInputAtStart = manualCameraInputCount();
      const clockStateAtStart = worldClock.getState();
      const clockJumpsAtStart = clockStateAtStart.jumps;
      const clockLiveAtStart = clockStateAtStart.live;
      const queryAbort = new AbortController();
      const onOuterAbort = () => queryAbort.abort(runOptions.signal?.reason);
      if (runOptions.signal?.aborted)
        queryAbort.abort(runOptions.signal.reason);
      else
        runOptions.signal?.addEventListener?.('abort', onOuterAbort, {
          once: true,
        });
      const onInvalidate = () => queryAbort.abort();
      analystInvalidateListeners.add(onInvalidate);
      const offSpotlightClear = subscribeSpotlightClear(onInvalidate);
      const queryStillCurrent = () =>
        !queryAbort.signal.aborted &&
        current() &&
        analystEpoch === myAnalystEpoch &&
        getSpotlightClearEpoch() === spotlightClearAtStart &&
        otherHandoffs() === otherHandoffsAtStart &&
        manualCameraInputCount() === manualInputAtStart &&
        worldClock.getState().jumps === clockJumpsAtStart &&
        worldClock.getState().live === clockLiveAtStart;
      const cancelledAnswer = (extra = {}) => ({
        ok: false,
        action: 'analyst_query',
        code: 'CANCELLED',
        cancelled: true,
        error: 'This request was superseded.',
        ...extra,
      });

      // A named scope's place, or null when it is not found or the search fails.
      const geocodeScope = async (text) => {
        try {
          const outcome = await placeSearch.geocode(text, {
            signal: queryAbort.signal,
          });
          return exactPlace(outcome, text).place;
        } catch (error) {
          if (error?.name === 'AbortError' && queryStillCurrent()) throw error;
          return null;
        }
      };

      try {
        // Strip runner-only fields so the engine receives pure query args.
        const asked = { ...args };
        delete asked.enableLayers;
        delete asked.show;
        delete asked.spotlight;
        let queryArgs = asked;
        const scope = args.scope;
        // "my area" sent as a named region: the drawn shape, not a place.
        if (
          scope?.kind === 'region' &&
          DRAWN_WORDS.test(String(scope.name ?? '').trim())
        )
          queryArgs = { ...asked, scope: { kind: 'drawn' } };
        if (
          scope?.kind === 'radius' &&
          (scope.center === undefined || scope.center === null) &&
          String(scope.name ?? '').trim()
        ) {
          const place = await geocodeScope(String(scope.name).trim());
          if (!queryStillCurrent()) return cancelledAnswer();
          if (place && Number.isFinite(place.lat) && Number.isFinite(place.lng))
            queryArgs = {
              ...asked,
              scope: { ...scope, center: { lat: place.lat, lon: place.lng } },
            };
        }

        // Pre-validate layers and filters BEFORE flying or turning layers on.
        const requestedLayers = !queryArgs.followUp
          ? Array.isArray(queryArgs.layers) && queryArgs.layers.length
            ? queryArgs.layers
            : ['flights']
          : null;
        let preValidatedFilters = null;
        if (requestedLayers) {
          const unknown = requestedLayers.filter((k) => !ANALYST_LAYERS[k]);
          if (unknown.length) {
            return {
              ok: false,
              action: 'analyst_query',
              code: 'UNSUPPORTED_LAYER',
              allowed: Object.keys(ANALYST_LAYERS),
              error: `I can't query ${unknown
                .map((key) => {
                  const why = voiceLayer(key)?.noQuery;
                  return why ? `${key} (${why})` : key;
                })
                .join(
                  ', ',
                )} — queryable layers: ${Object.keys(ANALYST_LAYERS).join(', ')}.`,
              coverage: { layersQueried: [], scope: 'unsupported-layer' },
            };
          }
          if (visualRequest) {
            const unsupportedVisual = requestedLayers.filter(
              (k) => !SPOTLIGHT_CAPABLE_LAYERS.has(k),
            );
            if (unsupportedVisual.length) {
              return {
                ok: false,
                action: 'analyst_query',
                code: 'UNSUPPORTED_SPOTLIGHT_LAYER',
                allowed: [...SPOTLIGHT_CAPABLE_LAYERS],
                error: `Visual spotlight (${showMode}) is only supported for ${[...SPOTLIGHT_CAPABLE_LAYERS].join(', ')}; use show="list" for ${unsupportedVisual.join(', ')}.`,
                coverage: {
                  layersQueried: [],
                  scope: 'unsupported-spotlight-layer',
                },
              };
            }
          }
          const getRecordFields = (layerKey) =>
            dataManager.layers?.get?.(layerKey)?.module?.getAnalystFields?.() ??
            null;
          const validation = validateAnalystSpec(
            queryArgs,
            requestedLayers,
            getRecordFields,
          );
          if (validation.refusal) {
            const refusal = {
              ok: false,
              action: 'analyst_query',
              code: validation.refusal.code || null,
              error: validation.refusal.error,
            };
            for (const key of ANALYST_REFUSAL_FIELDS)
              if (validation.refusal[key] !== undefined)
                refusal[key] = validation.refusal[key];
            if (validation.refusal.coverage)
              refusal.coverage = validation.refusal.coverage;
            return refusal;
          }
          if (Array.isArray(validation.spec?.filters)) {
            preValidatedFilters = validation.spec.filters;
          }
        }

        // Snapshot baseline applied generation for viewport-loaded layers BEFORE
        // any auto-fly so we can distinguish an older viewport's completion from
        // the destination snapshot.
        const baselineGenerations = new Map();
        for (const layerId of requestedLayers || []) {
          const stats = dataManager.layers
            ?.get?.(layerId)
            ?.module?.getStats?.();
          if (typeof stats?.appliedGeneration === 'number') {
            baselineGenerations.set(layerId, stats.appliedGeneration);
          }
        }

        // 2) For named visual requests whose target place is out of view, frame
        //    there first via existing camera ownership (and refuse atomically
        //    in Cockpit BEFORE touching layers or Spotlight).
        let preResolvedRegion = null;
        let preResolvedArea = null;
        let didAutoFly = false;
        // Whether a flight ended where it was sent, so the map did move.
        let autoFlew = false;
        let autoFlyTarget = null;
        const effectiveScope = queryArgs.scope;
        const hasTrackedViewportLayer =
          Array.isArray(requestedLayers) &&
          requestedLayers.some((id) => {
            if (voiceLayer(id)?.query?.viewportLoaded !== true) return false;
            if (!dataManager.isEnabled?.(id) && !shouldEnableLayers)
              return false;
            const stats = dataManager.layers?.get?.(id)?.module?.getStats?.();
            return (
              typeof stats?.appliedGeneration === 'number' ||
              (stats !== null &&
                typeof stats === 'object' &&
                'appliedArea' in stats)
            );
          });
        const isNamedVisualTarget =
          visualRequest &&
          !queryArgs.followUp &&
          effectiveScope &&
          (effectiveScope.kind === 'region' ||
            effectiveScope.kind === 'area' ||
            effectiveScope.kind === 'drawn' ||
            effectiveScope.kind === 'annotation' ||
            (effectiveScope.kind === 'radius' &&
              effectiveScope.center &&
              !effectiveScope.fromPointer &&
              (Boolean(String(effectiveScope.name ?? '').trim()) ||
                hasExplicitShow)));
        const needsCoverageTargetOnly =
          !isNamedVisualTarget &&
          hasTrackedViewportLayer &&
          !queryArgs.followUp &&
          effectiveScope &&
          (effectiveScope.kind === 'region' ||
            effectiveScope.kind === 'area' ||
            effectiveScope.kind === 'drawn' ||
            effectiveScope.kind === 'annotation' ||
            (effectiveScope.kind === 'radius' &&
              effectiveScope.center &&
              !effectiveScope.fromPointer));

        const layersOffNow = () =>
          (requestedLayers || []).filter(
            (id) =>
              dataManager?.layers?.has?.(id) && !dataManager.isEnabled?.(id),
          );

        // Fly to a target. Returns the answer that ends the query (Cockpit,
        // cancelled, no flight), or null to go on.
        const frameTarget = async (target) => {
          if (styleManager?.getCockpitState?.()?.active) {
            return {
              ok: false,
              action: 'analyst_query',
              code: 'COCKPIT_CAMERA_LOCKED',
              error:
                'Cannot move the camera to that location while Cockpit is active. Exit Cockpit first with control_cockpit{action:"exit"}.',
            };
          }
          if (!canAutoFlyViewer(viewer)) return null;
          const rangeM = computeAutoFlyRangeM(target);
          const flyResult = await runGevAction(
            'fly_to_location',
            {
              latitude: target.lat,
              longitude: target.lon,
              ...(rangeM ? { rangeM } : {}),
              waitForArrival: true,
            },
            {
              ...runOptions,
              internalAutoFly: true,
              signal: queryAbort.signal,
              isCurrent: queryStillCurrent,
            },
          );
          if (!queryStillCurrent() || flyResult?.cancelled) {
            return cancelledAnswer();
          }
          if (flyResult?.ok !== true) {
            return {
              ok: false,
              action: 'analyst_query',
              code: flyResult?.code || 'CAMERA_MOVE_FAILED',
              error:
                flyResult?.error ||
                `Could not frame ${target.label || effectiveScope.name || 'that location'}.`,
            };
          }
          didAutoFly = true;
          autoFlew ||= flyResult.arrived === true;
          return null;
        };

        if (isNamedVisualTarget || needsCoverageTargetOnly) {
          // Where the camera went by the place's point, before its boundary.
          let shownFrom = null;
          if (effectiveScope.kind === 'region') {
            const placeName = effectiveScope.name;
            let region = null;
            // What the answer says of the map once the place is shown without
            // its boundary. Empty when that was not tried.
            let mapNote = '';
            let placeShown = false;
            let approximate = false;
            const mapFields = () => ({
              ...(autoFlew ? { autoFlew: true } : {}),
              ...(approximate ? { approximate: true } : {}),
            });
            const answered = new AbortController();
            try {
              region = await resolveRegionRing(placeName, {
                signal: queryAbort.signal,
              });
              if (
                region?.error === 'region-timeout' &&
                isNamedVisualTarget &&
                queryStillCurrent()
              ) {
                // The place is shown without its boundary, by its point: a
                // flight by name waits for the same region pack as the
                // boundary. The lookup still runs. It is joined before the
                // camera moves, because the view decides what a name means.
                let late = null;
                const lateLookup = resolveRegionRing(placeName, {
                  signal: AbortSignal.any([queryAbort.signal, answered.signal]),
                  budgetMs: Infinity,
                }).then(
                  (found) => {
                    late = { found };
                  },
                  (error) => {
                    late = { error };
                  },
                );
                const takeLate = () => {
                  if (late?.error) throw late.error;
                  if (late && late.found?.error !== 'region-timeout')
                    region = late.found;
                  return Boolean(region) && region.error !== 'region-timeout';
                };
                let known = null;
                // A name several places share is asked about: the camera does
                // not choose one of them.
                await waitAtMost(
                  isSharedAreaName(placeName)
                    ? lateLookup
                    : voiceAreas
                        .placeWithoutBoundary(placeName, {
                          signal: queryAbort.signal,
                        })
                        .then((found) => {
                          known = found;
                        }),
                  LATE_REGION_WAIT_MS,
                  queryAbort.signal,
                );
                if (!queryStillCurrent()) return cancelledAnswer();
                if (!takeLate()) {
                  const place = known?.place ?? null;
                  const target = known?.region
                    ? extractTargetFromRegion(known.region)
                    : extractTargetFromPlace(place, placeName);
                  const inView =
                    Boolean(target) &&
                    !isTargetOutsideView(
                      viewer,
                      target,
                      screenTest(viewer, floorServices),
                    );
                  if (target && !inView) {
                    const refusal = await frameTarget(target);
                    if (refusal) return refusal;
                  }
                  if (autoFlew) shownFrom = target;
                  placeShown = inView || didAutoFly;
                  approximate = placeShown && place?.partial_match === true;
                  // A region goes by its own name, a partial match by the name
                  // of what was found.
                  const shownName =
                    known?.region?.name ??
                    (approximate ? place.label || place.name : placeName);
                  mapNote = autoFlew
                    ? ` The map moved to ${shownName}.`
                    : didAutoFly
                      ? ` The map is on its way to ${shownName} but has not arrived.`
                      : placeShown
                        ? ` ${shownName} is already in view.`
                        : ' The map did not move.';
                  if (didAutoFly) {
                    await waitAtMost(
                      lateLookup,
                      LATE_REGION_WAIT_MS,
                      queryAbort.signal,
                    );
                    if (!queryStillCurrent()) return cancelledAnswer();
                    takeLate();
                  }
                }
              }
            } catch (error) {
              if (queryAbort.signal.aborted || !queryStillCurrent()) {
                return cancelledAnswer();
              }
              throw error;
            } finally {
              // The shared lookup still fills the cache; nothing more is asked.
              answered.abort();
            }
            if (!queryStillCurrent()) return cancelledAnswer();
            if (region?.needsClarification) {
              return {
                ok: false,
                action: 'analyst_query',
                code: 'NEEDS_CLARIFICATION',
                needsClarification: true,
                query: effectiveScope.name,
                candidates: region.candidates || [],
                error: `${region.error || `"${effectiveScope.name}" names more than one place — ask which one.`}${mapNote}`,
                ...mapFields(),
                then: 'After the user picks, call resolve_area with that candidateId, then analyst_query with scope {kind:"area", areaId}.',
                coverage: {
                  layersQueried: [],
                  scope: `region:${effectiveScope.name}:ambiguous`,
                },
              };
            }
            if (
              !region ||
              (!region.prepared && !region.geometry && !region.ring)
            ) {
              // The place is on screen, so its layers are turned on, or named.
              const off = placeShown ? layersOffNow() : [];
              let layers = {};
              if (off.length && shouldEnableLayers) {
                const { turnedOn, loading, failed } = await turnLayersOn(off, {
                  ...runOptions,
                  signal: queryAbort.signal,
                  isCurrent: queryStillCurrent,
                });
                layers = {
                  layersTurnedOn: turnedOn,
                  ...(loading.length ? { layersStillLoading: loading } : {}),
                  ...(failed.length ? { layersNotTurnedOn: failed } : {}),
                };
                if (!queryStillCurrent()) return cancelledAnswer(layers);
              } else if (off.length) layers = layersOffContext(off);
              const filterNote =
                placeShown &&
                getSpotlightMode() !== 'spotlight' &&
                requestedLayers.some(layerMatchesSpotlightTarget)
                  ? ' An earlier filter still hides some contacts; clear_spotlight removes it.'
                  : '';
              const timedOut = region?.error === 'region-timeout';
              return {
                ok: false,
                action: 'analyst_query',
                code: timedOut ? 'region-timeout' : 'REGION_UNRESOLVED',
                error: `${
                  timedOut
                    ? `Looking up the boundary for "${placeName}" is taking too long, so nothing was counted or highlighted — ask again in a moment.`
                    : `I couldn't resolve a boundary for "${placeName}" — try a state, country, or a named natural region.`
                }${mapNote}${filterNote}`,
                ...mapFields(),
                ...layers,
                coverage: {
                  layersQueried: [],
                  scope: `region:${placeName}:${timedOut ? 'timeout' : 'unresolved'}`,
                },
              };
            }
            preResolvedRegion = region;
            autoFlyTarget = extractTargetFromRegion(region);
          } else if (
            effectiveScope.kind === 'area' ||
            effectiveScope.kind === 'drawn' ||
            effectiveScope.kind === 'annotation'
          ) {
            const found = await voiceAreas.resolveAreaScope(effectiveScope);
            if (!queryStillCurrent()) return cancelledAnswer();
            if (!found?.ok || !found.area?.prepared) {
              return {
                ok: false,
                action: 'analyst_query',
                code: found?.code || 'AREA_UNKNOWN',
                error: found?.error || 'That area is not available.',
                coverage: {
                  layersQueried: [],
                  scope: `${effectiveScope.kind}:unresolved`,
                },
              };
            }
            preResolvedArea = found;
            autoFlyTarget = extractTargetFromRegion(found.area);
          } else if (
            effectiveScope.kind === 'radius' &&
            effectiveScope.center
          ) {
            autoFlyTarget = {
              lat: Number(effectiveScope.center.lat),
              lon: Number(effectiveScope.center.lon),
              radiusKm: Number(effectiveScope.km) || 100,
              label: effectiveScope.name || null,
            };
          }

          if (
            isNamedVisualTarget &&
            autoFlyTarget &&
            (shownFrom
              ? !viewHoldsTarget(shownFrom, autoFlyTarget)
              : isTargetOutsideView(viewer, autoFlyTarget))
          ) {
            const refusal = await frameTarget(autoFlyTarget);
            if (refusal) return refusal;
          }
        }

        // Reuse any pre-resolved region/area so we never double-fetch Nominatim.
        const resolveRegionForRun = preResolvedRegion
          ? async (regionName, opts) =>
              regionName === effectiveScope?.name
                ? preResolvedRegion
                : resolveRegionRing(regionName, opts)
          : resolveRegionRing;
        const resolveAreaForRun = preResolvedArea
          ? async (sc) =>
              sc?.kind === effectiveScope?.kind &&
              sc?.areaId === effectiveScope?.areaId &&
              sc?.id === effectiveScope?.id
                ? preResolvedArea
                : voiceAreas.resolveAreaScope(sc)
          : voiceAreas.resolveAreaScope;

        const runEngineForCall = () =>
          preResolvedRegion || preResolvedArea
            ? createAnalystEngine(
                analystProviders(viewer, dataManager, {
                  floorServices,
                  placeSearch,
                  resolveRegionRing: resolveRegionForRun,
                  resolveAreaScope: resolveAreaForRun,
                  isWarming: (layerKey) =>
                    layerIsWarming(_layerEnabledAt, layerKey),
                }),
              )
            : ensureAnalystEngine();

        const ask = (engine, spec, opts = {}) =>
          runAnalystQuery(
            engine,
            dataManager,
            spec,
            _layerEnabledAt,
            queryStillCurrent,
            queryAbort.signal,
            opts,
          );

        // 3) Enable off layers if requested (or implied by explicit show!=list),
        //    and wait for applied viewport coverage when layers were turned on
        //    or when we auto-flew to a new destination for viewport-loaded data.
        let turned = null;
        let waitingLayers = [];
        const offAtStart = layersOffNow();

        if (offAtStart.length && shouldEnableLayers) {
          const startedAt = Date.now();
          const { turnedOn, failed } = await turnLayersOn(offAtStart, {
            ...runOptions,
            signal: queryAbort.signal,
            isCurrent: queryStillCurrent,
          });
          if (!queryStillCurrent()) return cancelledAnswer();
          const enabledIds = offAtStart.filter(
            (layerId) => !failed.some((f) => f.layerId === layerId),
          );
          const expectedAtMs = worldClock.isLive() ? null : worldClock.now();
          const readiness = await Promise.all(
            enabledIds.map(async (layerId) => {
              const remaining = Math.max(
                0,
                ANALYST_FIRST_DATA_MS - (Date.now() - startedAt),
              );
              const targetForLayer =
                autoFlyTarget && voiceLayer(layerId)?.query?.viewportLoaded
                  ? autoFlyTarget
                  : null;
              const outcome = await waitForLayerCoverageAtMost(
                dataManager,
                layerId,
                {
                  signal: queryAbort.signal,
                  isCurrent: queryStillCurrent,
                  target: targetForLayer,
                  expectedAtMs,
                  minGeneration: baselineGenerations.get(layerId) ?? 0,
                  didMove: didAutoFly,
                },
                remaining,
              );
              return { layerId, ...outcome };
            }),
          );
          waitingLayers = readiness.filter(({ status }) => status !== 'ready');
          turned = {
            layersTurnedOn: [
              ...new Set([
                ...turnedOn,
                ...readiness.map(({ layerId }) => layerId),
              ]),
            ].filter((layerId) => dataManager.isEnabled?.(layerId)),
            ...readinessFields(waitingLayers),
            ...(failed.length ? { layersNotTurnedOn: failed } : {}),
          };
          if (failed.length === offAtStart.length) {
            return {
              ok: false,
              action: 'analyst_query',
              code: 'LAYER_OFF',
              ...turned,
              error: `${offAtStart.map(layerName).join(', ')} could not be turned on, so nothing was counted.`,
            };
          }
          if (!queryStillCurrent()) return cancelledAnswer(turned);
        }
        if (requestedLayers && (autoFlyTarget || !worldClock.isLive())) {
          // Already-enabled viewport-loaded layers (e.g. AIS vessels) must
          // wait for an applied snapshot covering the target & clock even when
          // the same request also turned on another layer or is non-visual!
          const enabledInTurn = new Set(offAtStart);
          const viewportLayers = requestedLayers.filter(
            (id) =>
              !enabledInTurn.has(id) &&
              dataManager.isEnabled?.(id) &&
              voiceLayer(id)?.query?.viewportLoaded === true,
          );
          if (viewportLayers.length) {
            const startedAt = Date.now();
            const expectedAtMs = worldClock.isLive() ? null : worldClock.now();
            for (const layerId of viewportLayers) {
              const mod = dataManager.layers?.get?.(layerId)?.module;
              const stats = mod?.getStats?.();
              if (stats && !stats.loading) {
                const readyNow = evaluateLayerCoverage(stats, {
                  target: autoFlyTarget,
                  expectedAtMs,
                  minGeneration: baselineGenerations.get(layerId) ?? 0,
                  didMove: didAutoFly,
                });
                if (readyNow === 'waiting') {
                  void Promise.resolve(
                    mod.refreshIfMoved?.(viewer) ?? mod.update?.(viewer),
                  ).catch(() => {});
                }
              }
            }
            const readiness = await Promise.all(
              viewportLayers.map(async (layerId) => {
                const wait = (most) =>
                  waitForLayerCoverageAtMost(
                    dataManager,
                    layerId,
                    {
                      signal: queryAbort.signal,
                      isCurrent: queryStillCurrent,
                      target: autoFlyTarget,
                      expectedAtMs,
                      minGeneration: baselineGenerations.get(layerId) ?? 0,
                      didMove: didAutoFly,
                    },
                    Math.max(0, most - (Date.now() - startedAt)),
                  );
                const idle = () =>
                  !didAutoFly && loadedAreaOf(dataManager, layerId);
                let outcome = idle()
                  ? await wait(ANALYST_IDLE_LAYER_MS)
                  : { status: 'loading' };
                // A read can have begun meanwhile (the refresh above).
                if (outcome.status === 'loading' && !idle())
                  outcome = await wait(ANALYST_FIRST_DATA_MS);
                return { layerId, ...outcome };
              }),
            );
            if (!queryStillCurrent()) return cancelledAnswer(turned);
            waitingLayers = [
              ...waitingLayers,
              ...readiness.filter(({ status }) => status !== 'ready'),
            ];
          }
        }

        // Handle unready destination / historical-timeline coverage honestly
        // (never fake 0 or mix stale live viewport records into ready results!).
        const unreadyForDestination =
          (autoFlyTarget || !worldClock.isLive()) && waitingLayers.length > 0
            ? waitingLayers.filter(
                ({ layerId }) =>
                  voiceLayer(layerId)?.query?.viewportLoaded === true,
              )
            : [];
        if (
          unreadyForDestination.length > 0 &&
          requestedLayers &&
          unreadyForDestination.length === requestedLayers.length
        ) {
          const allUnavailable = unreadyForDestination.every(
            ({ status }) => status === 'unavailable',
          );
          const unready = readinessFields(unreadyForDestination);
          if (!allUnavailable && !unready.layersStillLoading) {
            // Nothing left loading: each layer either failed or has no data
            // at the world clock's time. Say where the data is.
            const failedIds = unready.layersUnavailable || [];
            return {
              ok: false,
              action: 'analyst_query',
              code: 'OUTSIDE_COVERAGE',
              coverageStatus: 'outside_coverage',
              complete: false,
              count: null,
              ...(turned || {}),
              ...unready,
              error: `${unready.coverageNote}${failedIds.length ? ` ${failedIds.map(layerName).join(', ')} ${failedIds.length > 1 ? 'are' : 'is'} unavailable right now.` : ''}`,
            };
          }
          if (allUnavailable) {
            return {
              ok: false,
              action: 'analyst_query',
              code: 'FEED_UNAVAILABLE',
              coverageStatus: 'unavailable',
              complete: false,
              count: null,
              ...(turned || {}),
              error: `${requestedLayers.map(layerName).join(', ')} ${requestedLayers.length > 1 ? 'are' : 'is'} unavailable right now.`,
            };
          }
          const loadingIds = unready.layersStillLoading;
          if (visualRequest && queryStillCurrent()) {
            const regionSpec = buildSpotlightRegionFromScope(
              preResolvedRegion || preResolvedArea?.area || null,
              effectiveScope,
            );
            const scopeName =
              preResolvedRegion?.name ||
              preResolvedArea?.area?.name ||
              effectiveScope?.name ||
              null;
            const approximateScope = Boolean(
              (preResolvedRegion || preResolvedArea?.area)?.approximate,
            );
            const scopeLevel =
              preResolvedRegion?.level || preResolvedArea?.area?.level || null;
            const scopeLabel = scopeName
              ? `over ${scopeName}${approximateScope ? ' (approximate outline)' : ''}`
              : 'in the requested area';
            const spotlight = applyAnalystSpotlight(
              dataManager,
              queryArgs,
              {
                items: [],
                coverage: {
                  layersQueried:
                    unreadyForDestination.map(unansweredLayerEntry),
                  scope: scopeName ? `region:${scopeName}` : 'loading',
                },
              },
              {
                spotlightMode,
                resolvedScope:
                  preResolvedRegion ||
                  preResolvedArea?.area ||
                  (autoFlyTarget
                    ? {
                        center: {
                          lat: autoFlyTarget.lat,
                          lon: autoFlyTarget.lon,
                        },
                        km: autoFlyTarget.radiusKm || 100,
                        name: scopeName,
                      }
                    : null),
                matched: [],
                normalizedFilters: preValidatedFilters,
                regionOverride: regionSpec,
              },
            );
            return {
              ok: true,
              action: 'analyst_query',
              show: showMode,
              count: null,
              complete: false,
              coverageStatus: 'loading',
              ...unready,
              scopeLabel,
              listed: 0,
              items: [],
              summary: { count: null },
              display: {
                scope: scopeLabel,
                ...(scopeLevel ? { areaLevel: scopeLevel } : {}),
                caveat: `${loadingIds.map(layerName).join(', ')} still loading for ${scopeName || 'this area'}${unready.layersUnavailable ? `; ${unready.layersUnavailable.map(layerName).join(', ')} unavailable` : ''}${unready.coverageNote ? `; ${unready.coverageNote}` : ''}`,
              },
              coverage: {
                layersQueried: unreadyForDestination.map(unansweredLayerEntry),
                records: { returned: 0, total: null, truncated: false },
                scope: scopeName ? `region:${scopeName}` : 'loading',
                followUp: false,
              },
              feedState: 'loading',
              spotlight: summarizeSpotlightForModel(
                spotlight,
                preResolvedArea?.areaId || effectiveScope?.areaId || null,
              ),
              ...(autoFlew ? { autoFlew: true } : {}),
              ...(turned || {}),
              layersStillLoading: loadingIds,
            };
          }
          // Around the view the layer has all it reads, at the time shown:
          // asked again, it would answer the same.
          const loadedArea =
            loadingIds.length === 1 && !didAutoFly
              ? loadedAreaOf(dataManager, loadingIds[0])
              : null;
          if (loadedArea) {
            const { lat, lon, km } = loadedArea;
            return {
              ok: false,
              action: 'analyst_query',
              code: 'AREA_NOT_LOADED',
              coverageStatus: 'partial',
              complete: false,
              count: null,
              ...(unready.layersUnavailable
                ? { layersUnavailable: unready.layersUnavailable }
                : {}),
              ...(turned || {}),
              loadedArea,
              error: `${layerName(loadingIds[0])} has loaded only what lies within ${km} km of ${lat}, ${lon} (the view), and waiting brings no more. For those, ask again with scope ${JSON.stringify({ kind: 'radius', center: { lat, lon }, km })} and say how far they reach; for the whole area, fly there first.`,
            };
          }
          return {
            ok: false,
            action: 'analyst_query',
            code: 'NOT_READY',
            coverageStatus: 'loading',
            complete: false,
            count: null,
            ...unready,
            ...(turned || {}),
            error: `${loadingIds.map(layerName).join(', ')} ${loadingIds.length > 1 ? 'are' : 'is'} still loading for the destination area; try again in a moment.${unready.coverageNote ? ` ${unready.coverageNote}` : ''}`,
          };
        }

        // 4) Execute the query. For mixed-layer partial readiness, exclude
        //    unready viewport-loaded layers so stale live/prior-viewport
        //    records are never mixed into ready results (while keeping them
        //    in `unanswered` and `layersStillLoading`). For view-scoped queries
        //    that matched 0 in view, run the outsideView diagnostic read-only
        //    (explicitly stripping show and spotlight so it NEVER writes
        //    Spotlight or follow-up memory!).
        const unreadyLayerSet = new Set(
          unreadyForDestination.map(({ layerId }) => layerId),
        );
        const execQueryArgs =
          unreadyLayerSet.size > 0 && Array.isArray(requestedLayers)
            ? {
                ...queryArgs,
                layers: requestedLayers.filter(
                  (id) => !unreadyLayerSet.has(id),
                ),
              }
            : queryArgs;
        // The layers left out, as they stand, for follow-up memory.
        const extraUnanswered = unreadyForDestination;
        const query = async () => {
          const engine = runEngineForCall();
          const answer = await ask(engine, execQueryArgs, {
            spotlightMode,
            showMode,
            extraUnanswered,
          });
          // Sync follow-up memory onto the persistent engine when we used a
          // pre-resolved temporary engine wrapper.
          if (
            answer?.ok === true &&
            (preResolvedRegion || preResolvedArea) &&
            queryStillCurrent() &&
            engine !== analystEngine
          ) {
            analystEngine = engine;
          }
          if (
            answer?.ok !== true ||
            answer.count !== 0 ||
            queryArgs.followUp ||
            (queryArgs.scope?.kind && queryArgs.scope.kind !== 'view') ||
            !queryStillCurrent()
          )
            return answer;
          // Separate engine + explicit read-only show:'list' (no spotlight, no
          // follow-up memory overwrite!).
          const {
            show: _stripShow,
            spotlight: _stripSpotlight,
            ...readOnlyArgs
          } = execQueryArgs;
          const outside = await ask(
            createAnalystEngine(
              analystProviders(viewer, dataManager, {
                floorServices,
                placeSearch,
                resolveRegionRing,
                resolveAreaScope: voiceAreas.resolveAreaScope,
                isWarming: (layerKey) =>
                  layerIsWarming(_layerEnabledAt, layerKey),
              }),
            ),
            {
              ...readOnlyArgs,
              scope: { kind: 'anywhere' },
              sortBy: 'distance',
              sortDir: 'asc',
              limit: OUTSIDE_VIEW_NEAREST,
            },
            { spotlightMode: null, showMode: 'list' },
          );
          if (outside?.ok !== true || !(outside.count > 0)) return answer;
          return {
            ...answer,
            outsideView: {
              count: outside.count,
              ...(outside.complete === false ? { complete: false } : {}),
              nearest: (outside.items || []).map((item) => ({
                id: item.id ?? null,
                lat: item.lat ?? null,
                lon: item.lon ?? null,
                distanceKm: rounded(item.distanceKm),
                ...Object.fromEntries(
                  (Array.isArray(queryArgs.filters) ? queryArgs.filters : [])
                    .map((filter) => filter?.field)
                    .filter((field) => field && field in item)
                    .map((field) => [field, item[field]]),
                ),
              })),
            },
          };
        };

        const rawAnswer = await query();
        if (!queryStillCurrent()) return cancelledAnswer(turned || {});
        // The engine's read is the later one: a layer it read records from
        // (play crossed into its data while the others loaded) is not
        // also named as having none at the earlier time.
        const engineRead = new Set(
          (rawAnswer?.coverage?.layersQueried || [])
            .filter(({ status }) => status === 'ok' || status === 'empty')
            .map(({ layerKey }) => layerKey),
        );
        const {
          layersOutsideCoverage: waitingOutside = [],
          coverageNote: _waitingNote,
          ...waiting
        } = readinessFields(
          waitingLayers.filter(
            ({ layerId, status }) =>
              status !== 'outside_coverage' || !engineRead.has(layerId),
          ),
        );
        const loadingIds = waiting.layersStillLoading || [];
        const outsideLayers = [
          ...waitingOutside,
          ...(rawAnswer?.layersOutsideCoverage || []).filter(
            ({ layerKey }) =>
              !waitingOutside.some((entry) => entry.layerKey === layerKey),
          ),
        ];
        const partialUnready =
          unreadyForDestination.length > 0 &&
          requestedLayers &&
          unreadyForDestination.length < requestedLayers.length;
        const enriched = withViewLoadedSearch(
          withFlightFilter(
            {
              ...rawAnswer,
              ...(hasExplicitShow ? { show: showMode } : {}),
              ...(autoFlew ? { autoFlew: true } : {}),
              ...waiting,
              ...(outsideLayers.length
                ? {
                    layersOutsideCoverage: outsideLayers,
                    coverageNote: coverageNoteOf(outsideLayers),
                  }
                : {}),
              ...(partialUnready
                ? {
                    partial: true,
                    complete: false,
                    coverageStatus: 'partial',
                    unanswered: [
                      ...new Set([
                        ...(rawAnswer.unanswered || []),
                        ...unreadyForDestination.map(({ layerId }) => layerId),
                      ]),
                    ],
                  }
                : rawAnswer?.ok === true && rawAnswer.partial === true
                  ? {
                      complete: false,
                      coverageStatus: 'partial',
                    }
                  : rawAnswer?.ok === true && !rawAnswer.coverageStatus
                    ? {
                        coverageStatus:
                          rawAnswer.complete === false ? 'partial' : 'ready',
                      }
                    : {}),
            },
            args.layers,
          ),
          queryArgs,
        );
        // A refusal keeps the engine's code and words, with the words for
        // every layer outside its time coverage, those this call left out
        // of the engine's query too.
        if (enriched?.ok !== true && enriched.coverageNote) {
          const engineNote = rawAnswer?.coverageNote;
          const error = String(enriched.error || '');
          enriched.error =
            engineNote && error.includes(engineNote)
              ? error.replace(engineNote, enriched.coverageNote)
              : `${error}${error ? ' ' : ''}${enriched.coverageNote}`;
        }
        if (turned) {
          // Readiness as it stands after the engine's read (`waiting`).
          const {
            layersStillLoading: _turnedLoading,
            layersUnavailable: _turnedUnavailable,
            layersOutsideCoverage: _turnedOutside,
            coverageNote: _turnedNote,
            ...turnedRest
          } = turned;
          const answer = {
            ...enriched,
            ...turnedRest,
            ...waiting,
            ...(outsideLayers.length
              ? {
                  layersOutsideCoverage: outsideLayers,
                  coverageNote: coverageNoteOf(outsideLayers),
                }
              : {}),
          };
          if (enriched?.ok !== true && loadingIds.length) {
            return {
              ...answer,
              error: `${loadingIds.map(layerName).join(', ')} ${loadingIds.length > 1 ? 'are' : 'is'} on and still loading; the same analyst_query call again answers once ${loadingIds.length > 1 ? 'they have' : 'it has'} loaded.${enriched.coverageNote ? ` ${enriched.coverageNote}` : ''}`,
            };
          }
          return withLoadingZero(answer, loadingIds);
        }
        const off = layersOffIn(enriched);
        if (!off.length) return withLoadingZero(enriched, loadingIds);
        return {
          ...enriched,
          ...layersOffContext(off),
          ...(enriched.code === 'LAYER_OFF'
            ? { error: layersOffError(off) }
            : {}),
        };
      } finally {
        offSpotlightClear();
        analystInvalidateListeners.delete(onInvalidate);
        runOptions.signal?.removeEventListener?.('abort', onOuterAbort);
      }
    }

    if (name === 'spotlight_entities') {
      invalidateAnalystQueries();
      if (args.region?.view !== true)
        return runSpotlightEntities(dataManager, args);
      // What the camera shows, as an in-view question's highlight covers. The
      // ground can take seconds to load: a later request or a clear wins.
      const epoch = analystEpoch;
      const clears = getSpotlightClearEpoch();
      const region = await viewSpotlightRegion(
        analystProviders(viewer, dataManager, {
          floorServices,
        }).getViewContext({ signal: runOptions.signal }),
        args.region.label,
      );
      if (
        runOptions.signal?.aborted ||
        !current() ||
        analystEpoch !== epoch ||
        getSpotlightClearEpoch() !== clears
      )
        return {
          ok: false,
          action: 'spotlight_entities',
          code: 'CANCELLED',
          cancelled: true,
          error: 'This request was superseded.',
        };
      return runSpotlightEntities(dataManager, { ...args, region });
    }

    if (name === 'clear_spotlight') {
      // Invalidate any pending analyst_query writes even if Spotlight wasn't
      // active yet!
      invalidateAnalystQueries();
      return runClearSpotlight();
    }

    if (name === 'move_camera') {
      const motion = String(args.motion || '').toLowerCase();
      // A lookup that already found nothing does not hide the last flight
      // that moved: running now would cancel that flight mid-air.
      const pending = voiceFlightTarget(voiceFlight);
      const reply = voiceReplyOf(runOptions);
      if (
        VOICE_FLIGHT_WAITING_MOTIONS.has(motion) &&
        !(pending && !pending.done) &&
        reply !== null &&
        replyFlights?.reply === reply &&
        replyFlights.foundNothing &&
        !replyFlights.moved
      )
        return {
          ok: false,
          action: 'move_camera',
          motion,
          error: `Not run: the fly-to in this reply found nothing, so the ${motion} was not run at the old view.`,
        };
      if (
        VOICE_FLIGHT_WAITING_MOTIONS.has(motion) &&
        pending &&
        !pending.done
      ) {
        // Bad arguments are refused now, not after waiting on the flight.
        const argsError = moveCameraArgsError(args);
        if (argsError) return argsError;
        const lookupDeadline = Date.now() + VOICE_FLIGHT_WAIT_MS;
        const start = pending;
        // Act on where the camera lands. Whatever a flight reports, a later
        // fly-to replaces it, and the wait moves to that one as soon as it
        // begins (a stalled geocode must not hold the motion past a newer
        // flight that landed). A geocode that loses navigation reports
        // failed, and a flight left flying while the next place is looked up
        // can still land; running there would take navigation and cancel the
        // newer one. A later lookup that found nothing moved nothing, so the
        // motion looks past it to the last flight that did move the camera.
        // A search flight has its own landing deadline, measured from takeoff.
        let flight = start;
        let status;
        for (;;) {
          status = await waitForVoiceFlight(
            flight,
            runOptions.signal,
            flight.startedAt === null
              ? lookupDeadline
              : flight.startedAt + VOICE_FLIGHT_MOVE_MS,
            voiceFlightWatchers,
          );
          if (status === 'aborted' || status === 'timeout' || !current()) break;
          const target = voiceFlightTarget(voiceFlight, start);
          if (
            !target ||
            (target === flight && status !== 'newer' && status !== 'started')
          )
            break;
          flight = target;
        }
        if (!current())
          return { ok: false, action: 'move_camera', cancelled: true };
        if (status !== 'arrived' || flight.movedNothing)
          return {
            ok: false,
            action: 'move_camera',
            motion,
            error: `Not run: the flight this ${motion} was waiting for did not arrive.`,
          };
        // A renderer flight can land after the user grabs the globe. A jump
        // stops on that input. Leave the camera with the user in either case.
        if (manualCameraInputCount() !== flight.inputCount)
          return {
            ok: false,
            action: 'move_camera',
            motion,
            error: `Not run: the user moved the camera during the flight, so the ${motion} was dropped.`,
          };
        // A search, share link or import that took navigation during the
        // flight leaves it flying; running now would cancel that navigation.
        if (otherHandoffs() !== flight.handoffs)
          return {
            ok: false,
            action: 'move_camera',
            motion,
            error: `Not run: another navigation took the camera during the flight, so the ${motion} was dropped.`,
          };
      }
      const runNavigation = (navigate, releaseOptions) =>
        runManagedVoiceNavigation(
          styleManager,
          'camera',
          'move_camera',
          navigate,
          releaseOptions,
        );
      // A globe rotation asked for from close in zooms out to the whole
      // globe itself first, as the Globe View reset does.
      const result = await (motion === 'rotate_globe'
        ? rotateGlobe(args, runNavigation, {
            zoomOut: (view) => zoomOutToGlobe(viewer, styleManager, view),
            isCurrent: current,
            signal: runOptions.signal,
          })
        : moveCamera(args, runNavigation));
      if (result?.ok && !result.cancelled && motion !== 'stop')
        useEntityCardStore(applicationPinia()).noteViewCommand();
      return result;
    }

    if (name === 'fly_route') {
      return flyRoute(
        annotations?.list?.() || [],
        args,
        (lat, lon) => floorServices.cachedGroundFloor(lat, lon),
        (navigate) =>
          runManagedVoiceNavigation(
            styleManager,
            'route',
            'fly_route',
            navigate,
          ),
        (cells) => floorServices.warmGroundFloor(cells),
      );
    }

    if (name === 'get_entity_context') {
      const context = await getEntityContext(
        viewer,
        dataManager,
        styleManager,
        args,
        placeSearch,
      );
      // What is in view counts only the flights the filter lets through.
      const flights = activeFlightFilter(dataManager);
      // The note goes first, where the answer is read from.
      return flights && context && typeof context === 'object'
        ? {
            flightsFilterNote: flights.note,
            ...context,
            flightsFilter: flights.filter,
          }
        : context;
    }

    if (name === 'get_current_view_state') {
      return getCurrentViewState(
        viewer,
        styleManager,
        dataManager,
        sceneDirector,
      );
    }

    if (name === 'set_hud') {
      const out = { ok: true, action: 'set_hud' };
      if (args.layout != null) {
        const result = styleManager.setHudLayout(args.layout);
        if (!result.ok) return { ...result, action: 'set_hud' };
        Object.assign(out, result);
      }
      if (args.visible != null) {
        const result = styleManager.setHudVisible(args.visible);
        if (!result.ok) return { ...result, action: 'set_hud' };
        Object.assign(out, result);
      }
      return { ...out, hud: styleManager.getControlState().hud };
    }

    if (name === 'set_cyber_sonar') {
      if (typeof styleManager?.setCyberSonar !== 'function') {
        return {
          ok: false,
          action: 'set_cyber_sonar',
          error: 'Sonar controls are unavailable.',
        };
      }
      return { action: 'set_cyber_sonar', ...styleManager.setCyberSonar(args) };
    }

    if (name === 'set_detection') {
      const result = styleManager.setDetection({
        enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
        mode: typeof args.mode === 'string' ? args.mode : undefined,
        densityPct: Number.isFinite(Number(args.densityPct))
          ? Number(args.densityPct)
          : undefined,
        allocationStrategy:
          typeof args.allocationStrategy === 'string'
            ? args.allocationStrategy
            : undefined,
      });
      return { action: 'set_detection', ...result };
    }

    if (name === 'set_map_stack') {
      const stackId = normalizeStackId(args.stack);
      if (!stackId)
        throw new Error(`Unknown map stack: ${args.stack || 'missing'}`);
      const result = await styleManager.setMapStack(stackId);
      return { action: 'set_map_stack', requested: stackId, ...result };
    }

    if (name === 'set_post_processing') {
      const out = { ok: true, action: 'set_post_processing' };
      if (args.bloom && typeof args.bloom === 'object') {
        Object.assign(
          out,
          styleManager.setBloom({
            enabled:
              typeof args.bloom.enabled === 'boolean'
                ? args.bloom.enabled
                : undefined,
            intensityPct: givenNumber(args.bloom.intensityPct),
          }),
        );
      }
      if (args.sharpen && typeof args.sharpen === 'object') {
        Object.assign(
          out,
          styleManager.setSharpen({
            enabled:
              typeof args.sharpen.enabled === 'boolean'
                ? args.sharpen.enabled
                : undefined,
            intensityPct: givenNumber(args.sharpen.intensityPct),
          }),
        );
      }
      return out;
    }

    if (name === 'control_time') {
      if (args.action && args.action !== 'status') invalidateAnalystQueries();
      return controlTime(args, {
        store: useWorldTimeStore(applicationPinia()),
        // A playing scene sets the clock itself.
        scenePlaying: () => Boolean(sceneDirector?.running),
      });
    }

    if (name === 'filter_flights') {
      const action = String(args.action || '').toLowerCase();
      // Only a filter to show needs the layer on; status and clear answer
      // that it is off.
      if (action === 'set' && !dataManager.isEnabled?.('flights')) {
        const enabled = await runGevAction(
          'set_layer_visibility',
          { layerId: 'flights', enabled: true },
          runOptions,
        );
        if (!enabled?.ok)
          return {
            ...enabled,
            ok: false,
            action: 'filter_flights',
            filterAction: action,
            say: 'The Flights layer could not be turned on, so nothing was filtered.',
          };
      }
      return filterFlights(dataManager, args, {
        signal: runOptions.signal,
        origin: actionIntentOrigin(runOptions),
      });
    }

    if (name === 'control_scene') {
      return controlScene(sceneDirector, args);
    }

    if (name === 'run_workflow')
      return runWorkflowAction(workflows, args, {
        placeSearch,
        areaOf: (areaId) => voiceAreas.store.get(areaId),
        findArea: voiceAreas.findArea,
        signal: runOptions.signal,
        origin: runOptions.textChat === true ? 'chat' : 'voice',
      });

    if (name === 'control_cctv') {
      const action = String(args.action || '').toLowerCase();
      if (
        (action === 'enable' || action === 'disable') &&
        dataManager.layers.get('cctv')?.module
      ) {
        const result = await runGevAction(
          'set_layer_visibility',
          { layerId: 'cctv', enabled: action === 'enable' },
          runOptions,
        );
        return { ...result, action: 'control_cctv' };
      }
      // A camera request with CCTV off turns CCTV on, then carries on.
      const needs = dataManager.layers.get('cctv')?.module ? ['cctv'] : [];
      return withLayersOn('control_cctv', needs, runOptions, () =>
        controlCctv(dataManager, args, styleManager, viewer),
      );
    }

    if (name === 'control_radio') {
      return controlRadio(viewer, dataManager, args, {
        ...runOptions,
        placeSearch,
      });
    }

    if (name === 'track_entity') {
      // Fires are tracked on the FIRMS layer, and a named aircraft, vessel or
      // satellite layer is searched: either is turned on if it is off.
      const named = args.layerId ? normalizeLayerId(args.layerId) : null;
      const needs = /\bfires?\b/i.test(String(args.query || ''))
        ? ['local-firms']
        : TRACKABLE_FAMILIES.some((family) => family.layerId === named)
          ? [named]
          : [];
      return withLayersOn('track_entity', needs, runOptions, () =>
        trackEntity(viewer, dataManager, styleManager, args, {
          isCurrent: current,
        }),
      );
    }

    if (name === 'stop_tracking') {
      return stopAllTracking(viewer, dataManager);
    }

    if (name === 'frame_overhead') {
      // The layer framed is turned on if it is off.
      const targetRaw = String(args.target || 'flights').toLowerCase();
      const layerId =
        FRAME_TARGETS.get(targetRaw) ||
        normalizeLayerId(targetRaw) ||
        'flights';
      return withLayersOn('frame_overhead', [layerId], runOptions, async () => {
        // It counts what the layer holds: a layer holding nothing yet is
        // waited for (its data at the world clock's time, away from live),
        // and still loading after that says so rather than "none within"
        // the radius. A layer already holding records is framed at once; one
        // whose read failed is framed as it stands, without the wait. Only a
        // layer following the clock is waited for at the clock's time.
        const stats = dataManager.isEnabled?.(layerId)
          ? dataManager.layers?.get?.(layerId)?.module?.getStats?.()
          : null;
        if (
          stats &&
          typeof stats === 'object' &&
          !(Number(stats.count) > 0) &&
          // A failed read is framed as it stands, unless the clock is outside
          // the layer's coverage: the wait then answers that at once.
          (layerFeedState(stats) !== 'unavailable' ||
            timeOutsideCoverage(
              stats,
              worldClock.isLive() ? null : worldClock.now(),
            ))
        ) {
          const outcome = await waitForLayerCoverageAtMost(
            dataManager,
            layerId,
            {
              signal: runOptions.signal,
              isCurrent: runOptions.isCurrent,
              expectedAtMs:
                worldClock.isLive() || !worldClock.follows(layerId)
                  ? null
                  : worldClock.now(),
            },
            LAYER_ON_WAIT_MS,
          );
          const { status } = outcome;
          if (status === 'outside_coverage' && outcome.coverage) {
            const entry = outsideCoverageEntry(
              layerId,
              outcome.coverage,
              outcome.atMs ?? worldClock.now(),
              layerName(layerId),
            );
            return {
              ok: false,
              action: 'frame_overhead',
              code: 'OUTSIDE_COVERAGE',
              layerId,
              layersOutsideCoverage: [entry],
              coverageNote: entry.note,
              error: `${entry.note} Nothing was framed.`,
            };
          }
          if (status === 'cancelled' || !current())
            return {
              ok: false,
              action: 'frame_overhead',
              cancelled: true,
              error: 'This request was superseded.',
            };
          if (status === 'loading')
            return {
              ok: false,
              action: 'frame_overhead',
              code: 'NOT_READY',
              layerId,
              layersStillLoading: [layerId],
              error: `${layerName(layerId)} is on and still loading, so nothing was framed yet; frame_overhead again answers once it has loaded.`,
            };
        }
        return frameOverhead(viewer, dataManager, styleManager, args);
      });
    }

    if (name === 'annotate_map') {
      return annotateMap(annotations, args, reportProgress);
    }

    if (name === 'clear_annotations') {
      return clearAnnotations(annotations);
    }

    throw new Error(`Unknown GEV tool: ${name}`);
  };
  // Lifetimes: the runner lives for the page (area handles included, so an
  // outline stays countable across mic sessions); conversation state — the
  // analyst's follow-up memory and any write still in flight — lives for one
  // voice session and is dropped by resetConversation().
  let conversation = 0;
  // Calls emitted by one assistant response are siblings rather than newer
  // user intent. The new spatial actions share mutable surfaces (area board,
  // imagery panel, OSM layer/follow-up memory), so serialize those siblings in
  // event order just as analyst_query already was. A genuinely newer group or
  // direct call still invalidates the older attempt.
  const serializedSiblingActions = new Set([
    'analyst_query',
    'spotlight_entities',
    'clear_spotlight',
    'resolve_area',
    'find_imagery',
    'osm_query',
  ]);
  let serializedAttempt = 0;
  let serializedSiblingGroup = null;
  let serializedSiblingTail = Promise.resolve();
  // Every call one reply makes runs in the order the reply made them, each
  // after the one before it has answered: a later call often needs what an
  // earlier one sets up (a layer turned on before the time is moved over it,
  // a plane selected before its Cockpit is entered). Run side by side, the
  // later one failed on a map the earlier one had not changed yet.
  // A call that never answers holds the next only for callTurnMs (above the
  // longest wait an action makes), so one stuck step cannot freeze the reply.
  // One queue per reply, dropped once its last call has settled.
  const orderedTails = new Map();
  // Direct/programmatic callers do not necessarily arrive through
  // createVoiceSession, so the runner must own the conversation lifetime of
  // its serialized spatial workflows as well. Reset/dispose abort the real
  // provider/catalog work, not just the eventual commit, while area handles
  // remain owned by voiceAreas for the page lifetime.
  let conversationAbort = new AbortController();
  let disposed = false;
  const osmPlaces = () =>
    dataManager?.layers?.get?.(OSM_PLACES_LAYER_ID)?.module || null;
  /** The pins of the last numbered list carry the numbers "the second one" uses. */
  const numberOsmPlaces = () =>
    osmPlaces()?.setNumbered?.(
      (deixis?.referents?.list?.() || []).map(({ id, layerId }) =>
        layerId === OSM_PLACES_LAYER_ID ? id : null,
      ),
    );
  async function runVoiceAction(name, rawArgs = {}, callerOptions = {}) {
    if (disposed)
      return {
        ok: false,
        action: name,
        cancelled: true,
        error: 'Voice ended.',
      };
    const epoch = conversation;
    let releaseOrdered = null;
    const replyGroup = callerOptions.authorityGroup || null;
    if (replyGroup) {
      const before = orderedTails.get(replyGroup) || Promise.resolve();
      const done = new Promise((resolve) => {
        releaseOrdered = resolve;
      });
      // A call that stops waiting still holds the next behind the one before.
      const tail = Promise.all([before, done]);
      orderedTails.set(replyGroup, tail);
      tail.then(() => {
        if (orderedTails.get(replyGroup) === tail)
          orderedTails.delete(replyGroup);
      });
      // A call given up on (its turn superseded, voice ended or reset) stops
      // waiting and does not run: it would act on a map the user has moved
      // on from.
      callerHook(callerOptions.onQueued);
      await turnComes(before, [callerOptions.signal, conversationAbort.signal]);
      if (callerOptions.signal?.aborted || epoch !== conversation || disposed) {
        releaseOrdered();
        return {
          ok: false,
          action: name,
          cancelled: true,
          error: 'This request was superseded.',
        };
      }
      callerHook(callerOptions.onTurn);
    }
    let attempt = null;
    let releaseSerializedSibling = null;
    if (serializedSiblingActions.has(name)) {
      const siblingGroup = callerOptions.authorityGroup || null;
      if (siblingGroup) {
        if (siblingGroup !== serializedSiblingGroup) {
          serializedSiblingGroup = siblingGroup;
          serializedSiblingTail = Promise.resolve();
          serializedAttempt++;
        }
        attempt = serializedAttempt;
        const predecessor = serializedSiblingTail;
        const completion = new Promise((resolve) => {
          releaseSerializedSibling = resolve;
        });
        serializedSiblingTail = predecessor.then(() => completion);
        await predecessor;
      } else {
        serializedSiblingGroup = null;
        serializedSiblingTail = Promise.resolve();
        attempt = ++serializedAttempt;
      }
    }
    // Past callTurnMs the next call may start even while this one runs.
    const turnCap =
      releaseOrdered || releaseSerializedSibling
        ? setTimeout(() => {
            releaseOrdered?.();
            releaseSerializedSibling?.();
          }, callTurnMs)
        : null;
    turnCap?.unref?.();
    const runnerSignal = serializedSiblingActions.has(name)
      ? conversationAbort.signal
      : null;
    const signal = runnerSignal
      ? callerOptions.signal
        ? AbortSignal.any([runnerSignal, callerOptions.signal])
        : runnerSignal
      : callerOptions.signal;
    const runOptions = {
      ...callerOptions,
      ...(signal ? { signal } : {}),
      isCurrent: () =>
        !signal?.aborted &&
        epoch === conversation &&
        (attempt === null || attempt === serializedAttempt) &&
        !disposed &&
        (typeof callerOptions.isCurrent !== 'function' ||
          callerOptions.isCurrent()),
    };
    try {
      const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
      if (attempt !== null && !runOptions.isCurrent()) {
        return attachVoiceResult(
          name,
          {
            ok: false,
            action: name,
            code: 'CANCELLED',
            cancelled: true,
            error: 'This request was superseded.',
          },
          input,
          builders,
        );
      }
      // Point-and-ask: 'pointer' and referent:n become real targets here, from
      // the turn's pointer snapshot and the latest numbered result.
      const deictic = resolveDeicticArgs(name, input, {
        pointer: deixis?.pointer?.activeSnapshot?.() || null,
        referents: deixis?.referents || null,
        place: (id) =>
          osmPlaces()
            ?.getAnalystRecords?.()
            .find((record) => record.id === id) || null,
        locate: (target) => locateLayerEntity(dataManager, target),
        imageFrame: deixis?.imageFrame?.() || null,
        cameraKey: deixis?.cameraKey?.() || null,
      });
      if (deictic.error) {
        return attachVoiceResult(
          name,
          { ok: false, action: name, error: deictic.error },
          input,
          builders,
        );
      }
      const referentGeneration = deixis?.referents?.generation?.();
      let result = await runGevAction(name, deictic.args, runOptions);
      if (deictic.used && result && typeof result === 'object') {
        const protectedTarget =
          name === 'get_entity_context' &&
          ['wildlife-sightings', 'local-adsb'].includes(
            deictic.args.target?.layerId,
          );
        result = {
          ...result,
          resolvedFrom: protectedTarget
            ? {
                source: deictic.used.source,
                ...(result.selected && { label: result.selected.name }),
              }
            : deictic.used,
        };
      }
      const out = attachVoiceResult(name, result, deictic.args, builders);
      // Only the text chat caps a tool result; realtime sends it whole.
      if (
        runOptions.textChat === true &&
        name === 'get_entity_context' &&
        (out?.scope === 'in_view' || out?.scope === 'selected')
      )
        fitEntityContextResult(out);
      // Only an accepted, still-current result may become "the last list": a
      // cancelled turn or one finishing after the session ended must not
      // repopulate a cleared registry.
      const stillCurrent = runOptions.isCurrent();
      if (stillCurrent) {
        deixis?.referents?.recordResult?.(name, out, {
          since: referentGeneration,
        });
        numberOsmPlaces();
      }
      if (stillCurrent && deictic.used?.source === 'pointer')
        deixis?.onPointerUsed?.();
      return out;
    } finally {
      clearTimeout(turnCap);
      releaseSerializedSibling?.();
      releaseOrdered?.();
    }
  }
  /**
   * A voice session ended: invalidate every write still in flight, then
   * forget the analyst's "last answer". Area handles stay (page lifetime).
   */
  runVoiceAction.resetConversation = () => {
    replyFlights = null;
    conversationAbort.abort();
    conversationAbort = new AbortController();
    conversation++;
    serializedAttempt++;
    orderedTails.clear();
    serializedSiblingGroup = null;
    serializedSiblingTail = Promise.resolve();
    analystEngine?.reset();
    numberOsmPlaces();
  };
  /** Voice was removed: nothing may run or write again. */
  runVoiceAction.dispose = () => {
    if (disposed) return;
    runVoiceAction.resetConversation();
    disposed = true;
    unsubscribeCameraHandoff?.();
    voiceAreas.dispose();
  };
  return runVoiceAction;
}

/** One aircraft as a Cockpit result lists it, compactly. */
function compactAircraft(item, layerId, distanceKm) {
  return {
    icao24: item.icao24,
    callsign: item.callsign ?? null,
    layerId,
    altitudeM: rounded(item.altitudeM),
    verticalRateMps: rounded(item.verticalRateMps),
    speedMps: rounded(item.speedMps),
    distanceKm: rounded(distanceKm),
    onGround: item.onGround === true,
  };
}

/** A finite number rounded to a whole, else null: compact tool results. */
function rounded(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}
/** Far matches an annotate_map result lists. */
const FAR_MATCHES_LISTED = 3;
/** Nearest matches outside the view a view-scoped empty answer lists. */
const OUTSIDE_VIEW_NEAREST = 3;
/** How far from the place a nearest-aircraft search reaches when its view has none. */
const NEAREST_AIRCRAFT_REACH_KM = 50;
/**
 * Layers that load only around the view, with the catalog tool that reads the
 * same live feed in any area and the fields a destination filter names.
 */
const VIEW_LOADED_SEARCH = Object.freeze({
  'ais-live-vessels': Object.freeze({
    tool: 'vessels_in_area',
    destinationFields: ['destination'],
    groupBy: 'destination',
  }),
  flights: Object.freeze({
    tool: 'aircraft_in_area',
    destinationFields: ['routeDestination'],
    // On its regional fallback feed Flights loads a circle around the view,
    // and a count inside an outline does not wait for one that covers it, as
    // a vessel count does: one that found aircraft may be only part of the
    // area's (flightsCoverOutline).
    partOfArea: true,
  }),
  transit: Object.freeze({
    tool: 'get_transit_vehicles',
    destinationFields: [],
  }),
});
/** Layers a voice Cockpit entry can ride. */
const COCKPIT_AIRCRAFT_LAYERS = Object.freeze(['flights', 'military']);
/** Aircraft a Cockpit entry with nothing tracked lists. */
const COCKPIT_CANDIDATES = 5;

/**
 * The aircraft the Cockpit tracks, compact: its layer, identity, altitude,
 * vertical rate, speed and whether it is on the ground. Null when it is not
 * among its layer's loaded records.
 */
function riddenAircraft(dataManager, styleManager) {
  try {
    const target = styleManager?.getAircraftTrackingTarget?.() || null;
    if (!target || !COCKPIT_AIRCRAFT_LAYERS.includes(target.layerId))
      return null;
    const records =
      dataManager.layers
        ?.get?.(target.layerId)
        ?.module?.getAnalystRecords?.(ANALYST_RECORD_CAP) || [];
    const id = String(target.id).toLowerCase();
    const record = records.find(
      (row) => String(row?.icao24 || '').toLowerCase() === id,
    );
    if (!record) return null;
    const { distanceKm: _distance, ...aircraft } = compactAircraft(
      record,
      target.layerId,
      null,
    );
    return aircraft;
  } catch {
    return null;
  }
}

/** The aircraft selected on the map as a flight-time area reads it, or null. */
function selectedAircraftNow(dataManager) {
  const target = selectedCockpitTarget(dataManager);
  if (!target) return null;
  const id = target.id.toLowerCase();
  const record = (
    dataManager.layers
      .get(target.layerId)
      .module.getAnalystRecords?.(ANALYST_RECORD_CAP) || []
  ).find((row) => String(row?.icao24 || '').toLowerCase() === id);
  return Number.isFinite(record?.lat) && Number.isFinite(record?.lon)
    ? {
        lat: record.lat,
        lon: record.lon,
        label: record.callsign || record.registration || target.id,
        aircraftClass: record.aircraftClass,
      }
    : null;
}

function selectedCockpitTarget(dataManager) {
  const selected = getSelectedEntityContext({ dataManager });
  if (!selected || !['flights', 'military'].includes(selected.layerId))
    return null;
  const module = dataManager?.layers?.get(selected.layerId)?.module;
  if (typeof module?.trackById !== 'function') return null;
  const id = String(selected.id || '').trim();
  return id ? { layerId: selected.layerId, id } : null;
}

// Abuse guards: a single tool call may not request more than this many marks,
// each route no more waypoints than this, and free-text fields are clamped so a
// runaway model call can't drive unbounded geocode/Overpass/routing/DOM work. These
// mirror the tool-schema caps (defense-in-depth: a direct or schema-ignoring call
// is still bounded here).
const MAX_ANNOTATIONS_PER_CALL = 24;
const MAX_ROUTE_POINTS = 12;
const MAX_TARGET_LEN = 200;
const MAX_LABEL_LEN = 120;

function clampStr(value, max) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/**
 * Whether a mark points at one thing, so it takes the highlight green when no
 * colour is asked for. Arrows, routes and bare labels stay neutral, and a
 * district is a boundary, which keeps its own colour.
 */
const pointsAtThing = ({ type, entityKind }) =>
  ['area', 'highlight', 'pin'].includes(type) && entityKind !== 'district';

/** Bound the free-text + array sizes inside one annotation spec before it reaches the engine. */
function sanitizeAnnotationSpec(spec) {
  if (!spec || typeof spec !== 'object') return spec;
  const out = { ...spec };
  if (!out.color && pointsAtThing(out)) out.color = HIGHLIGHT_COLOR;
  if (typeof out.target === 'string')
    out.target = clampStr(out.target, MAX_TARGET_LEN);
  if (typeof out.toTarget === 'string')
    out.toTarget = clampStr(out.toTarget, MAX_TARGET_LEN);
  if (typeof out.label === 'string')
    out.label = clampStr(out.label, MAX_LABEL_LEN);
  if (Array.isArray(out.points)) {
    out.points = out.points
      .slice(0, MAX_ROUTE_POINTS)
      .map((p) =>
        p && typeof p === 'object' && typeof p.target === 'string'
          ? { ...p, target: clampStr(p.target, MAX_TARGET_LEN) }
          : p,
      );
  }
  return out;
}

/**
 * Draw "whiteboard" annotations on the 3D world to point out what the agent is
 * talking about. Place names are resolved to real-world coordinates (and OSM
 * footprints) by the annotation engine, so the agent never has to guess pixels.
 */
async function annotateMap(annotations, args = {}, reportProgress = () => {}) {
  if (!annotations || typeof annotations.annotate !== 'function') {
    return {
      ok: false,
      action: 'annotate_map',
      error: 'Annotation engine unavailable',
    };
  }
  const raw = Array.isArray(args.annotations) ? args.annotations : [];
  if (!raw.length) {
    return {
      ok: false,
      action: 'annotate_map',
      error: 'No annotations supplied',
    };
  }
  if (raw.length > MAX_ANNOTATIONS_PER_CALL) {
    return {
      ok: false,
      action: 'annotate_map',
      error: `Too many annotations in one call (${raw.length}); max ${MAX_ANNOTATIONS_PER_CALL}. Mark fewer places, or split across calls.`,
    };
  }
  const requests = raw.map(sanitizeAnnotationSpec);
  // One thing pointed at is the answer: its label is a speech bubble.
  if (requests.length === 1 && requests[0]?.color === HIGHLIGHT_COLOR)
    requests[0].bubble = true;
  const firstTarget = requests.find((spec) => spec?.target || spec?.label);
  reportProgress('resolve', firstTarget?.target || firstTarget?.label || '');
  const result = await annotations.annotate(requests, {
    // C1 invariant enforced in CODE (not just the prompt): the VOICE path NEVER clears as
    // a side effect of drawing — annotations accumulate/persist, and only an explicit
    // clear_annotations tool call wipes the board. (clearPrevious is intentionally ignored
    // here and removed from the annotate_map schema; the console/demo API still has it.)
    clearPrevious: false,
    persist: args.persist !== false,
    flyTo: Boolean(args.flyTo),
  });
  // Honesty: surface partial failure explicitly so the agent can tell the user
  // which place(s) it couldn't mark instead of implying everything appeared.
  const drewSome = result.drawn > 0;
  const someFailed = result.failed > 0;
  const failedLabels = [];
  const pendingOutline = (result.results || []).find(
    (r) => r.ok && r.outlinePending,
  );
  if (pendingOutline)
    reportProgress('outline', pendingOutline.label || pendingOutline.target);
  const farMatches = [];
  let unmeasured = false;
  for (const r of result.results || []) {
    if (r.ok) continue;
    // Route failures carry the specific missing waypoint name(s) in failedTargets;
    // everything else names its own label/target.
    if (Array.isArray(r.failedTargets) && r.failedTargets.length)
      failedLabels.push(...r.failedTargets);
    else failedLabels.push(r.target || r.label || 'an unnamed place'); // target (the place) before caption
    if (Array.isArray(r.farMatches)) farMatches.push(...r.farMatches);
    if (r.measured === false) unmeasured = true;
  }
  return {
    ok: drewSome,
    action: 'annotate_map',
    drawn: result.drawn,
    failed: result.failed,
    partial: drewSome && someFailed,
    failedLabels: someFailed ? failedLabels : undefined,
    // Named places found only far from the view (name and distance), left
    // unmarked; the same call with flyTo true places them.
    farMatches: farMatches.length
      ? farMatches.slice(0, FAR_MATCHES_LISTED)
      : undefined,
    // A failed arrow or route: no distance or travel time was measured.
    measured: unmeasured ? false : undefined,
    // The call that places the far matches (and measures a line between them).
    next:
      farMatches.length && !args.flyTo
        ? `The same annotate_map call with flyTo:true places them${unmeasured ? ' and measures the line' : ''}.`
        : undefined,
    // A drawn route whose street routing was unavailable is a straight direct line,
    // not a real walking/driving route — flag it so the voice layer stays honest.
    routeFallback: (result.results || []).some((r) => r.ok && r.fallback),
    capped: Boolean(result.capped),
    // Progressive outlines: anchors are placed and returned immediately; footprints for
    // these items are still being traced and will appear on their own (or the mark
    // honestly stays a point). NOT a failure — the voice layer must not report it as one.
    outlinePending:
      (result.results || []).some((r) => r.ok && r.outlinePending) || undefined,
    items: result.results,
    // Keep `error` populated whenever ANYTHING failed (partial or total) so the
    // result never reads as a clean success — but keep it STATIC (no raw place text);
    // the actual names live only in the structured failedLabels DATA field, so the
    // model-facing prose can't carry injected instructions from a place name.
    error: someFailed ? 'Could not place one or more annotations' : null,
  };
}

function clearAnnotations(annotations) {
  if (!annotations || typeof annotations.clear !== 'function') {
    return {
      ok: false,
      action: 'clear_annotations',
      error: 'Annotation engine unavailable',
    };
  }
  annotations.clear();
  return { ok: true, action: 'clear_annotations' };
}

export function normalizeStackId(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  return STACK_ALIASES.get(raw) || null;
}

/**
 * Voice scene playback control. Playback is fire-and-forget: startScene
 * sequences shots for minutes and must not block the realtime tool loop.
 */
function controlScene(sceneDirector, args = {}) {
  if (!sceneDirector) {
    return {
      ok: false,
      action: 'control_scene',
      error: 'Scene director unavailable',
    };
  }
  const sceneAction = String(args.action || '').toLowerCase();

  if (sceneAction === 'list') {
    return {
      ok: true,
      action: 'control_scene',
      scenes: sceneDirector.listScenes(),
      ...sceneDirector.getPlaybackStatus(),
    };
  }
  if (sceneAction === 'status') {
    return {
      ok: true,
      action: 'control_scene',
      ...sceneDirector.getPlaybackStatus(),
    };
  }
  if (sceneAction === 'stop') {
    sceneDirector.stopScene(msg('Stopped by voice'));
    return { ok: true, action: 'control_scene', running: false };
  }
  if (sceneAction === 'next') {
    sceneDirector.runNextScene();
    return { ok: true, action: 'control_scene', advanced: true };
  }
  if (sceneAction === 'play') {
    if (sceneDirector.running) {
      return {
        ok: false,
        action: 'control_scene',
        error: 'A scene is already running — stop it first',
      };
    }
    const scene = args.sceneId
      ? sceneDirector.findSceneByQuery(args.sceneId)
      : sceneDirector.listScenes()[0] || null;
    if (!scene) {
      return {
        ok: false,
        action: 'control_scene',
        error: `No scene matched "${args.sceneId || ''}"`,
        scenes: sceneDirector.listScenes(),
      };
    }
    void sceneDirector.startScene(scene.id, { single: true });
    return {
      ok: true,
      action: 'control_scene',
      playing: scene.title,
      shots: scene.shots,
    };
  }
  throw new Error(`Unknown scene action: ${args.action || 'missing'}`);
}

/**
 * The street-level photo open now (`{id, lat, lon}`), or null.
 * @returns {?{id: string, lat: number, lon: number}}
 */
function openStreetLevelPhoto() {
  return useStreetLevelStore(applicationPinia()).view?.viewer?.photo || null;
}

/**
 * Whether Context shows a camera card with the Cameras layer on, the case
 * in which its Camera settings tab exists (ContextView's
 * `cameraSettingsAvailable`).
 */
function cameraSettingsCardOpen() {
  const cards = openCameraCard();
  if (!cards) return false;
  try {
    return !cards.layerOff('cctv');
  } catch {
    return false;
  }
}

/** The selected Context camera stays selected when Auto-hop changes the layer's active feed. */
function openCameraCard() {
  const cards = useEntityCardStore(applicationPinia());
  return cards.card?.layerId === 'cctv' && cards.card.identity?.id
    ? cards
    : null;
}

/**
 * The open photo once the Street Level layer has accepted it, else why not:
 * `{photo}` or `{reason}`. A pose still loading or a photo its provider
 * rejected is not a photo to announce; an unrelated lookup running over a
 * settled photo does not refuse it.
 * @param {object} [layerModule] The Street Level layer.
 * @returns {{photo?: {id: string, lat: number, lon: number}, reason?: string}}
 */
function acceptedStreetLevelPhoto(layerModule) {
  const photo = openStreetLevelPhoto();
  const settled = layerModule?.settledPhotoId?.();
  if (photo && settled === photo.id) return { photo };
  if (layerModule?.photoOpening?.() === true)
    return { reason: 'The street-level photo is still opening.' };
  if (photo || layerModule?.getUIState?.()?.street?.error)
    return { reason: 'The street-level photo did not open.' };
  return { reason: 'No street-level photo is open.' };
}

/**
 * Let go of a street-level photo's card that came up while a voice request
 * loaded the photo, when that photo is closed again as late. A card shown
 * before the request (`before`) is left as it is.
 * @param {?string} before
 */
function releaseLateStreetCard(before) {
  const cards = useEntityCardStore(applicationPinia());
  const card = cards.card;
  if (card?.layerId === STREET_LEVEL_LAYER_ID && card.key !== before)
    cards.clear();
}

/** Voice CCTV control over the cctv layer module's public surface. */
export async function controlCctv(
  dataManager,
  args = {},
  styleManager = null,
  viewer = null,
) {
  const action = String(args.action || '').toLowerCase();
  const cctv = dataManager.layers.get('cctv')?.module;
  if (!cctv) {
    return {
      ok: false,
      action: 'control_cctv',
      error: 'CCTV layer unavailable',
    };
  }

  if (action === 'enable' || action === 'disable') {
    return {
      ok: false,
      action: 'control_cctv',
      error: 'Enable or disable CCTV through set_layer_visibility',
    };
  }
  if (!dataManager.isEnabled('cctv')) {
    return {
      ok: false,
      action: 'control_cctv',
      code: 'LAYER_OFF',
      error: 'The CCTV layer is off.',
    };
  }

  const summarize = () => {
    const ui = cctv.getUIState?.() || {};
    return {
      activeCameraId: ui.activeCameraId || null,
      activeCamera: ui.activeCamera?.name || ui.activeCamera?.id || null,
      // `count`, not `cameras.length`: reading `cameras` builds every camera.
      cameraCount: Number.isFinite(ui.count) ? ui.count : 0,
      showCoverage: !!ui.showCoverage,
      coverageMode: ui.coverageMode || (ui.showCoverage ? 'on' : 'off'),
      showProjection: !!ui.showProjection,
      calibrationMode: !!ui.calibrationMode,
      autoHop: !!ui.autoHop,
    };
  };

  if (action === 'select') {
    const query = String(args.cameraQuery || '')
      .trim()
      .toLowerCase();
    if (!query) throw new Error('control_cctv select needs cameraQuery');
    const cams =
      cctv.getAnalystRecords?.() ?? cctv.getUIState?.()?.cameras ?? [];
    const match =
      cams.find((cam) => String(cam.id || '').toLowerCase() === query) ||
      cams.find((cam) => String(cam.name || '').toLowerCase() === query) ||
      cams.find((cam) =>
        String(cam.name || '')
          .toLowerCase()
          .includes(query),
      );
    if (!match) {
      return {
        ok: false,
        action: 'control_cctv',
        error: `No camera matched "${args.cameraQuery}"`,
        ...summarize(),
      };
    }
    styleManager?.supersedeDeferredNavigation?.();
    const previous = cctv.getUIState?.()?.activeCameraId;
    const selected = cctv.selectCamera(match.id);
    if (selected) announceCameraReselection(match.id, previous);
    const focusResult = selected
      ? cctv.focusCamera(match.id, 1.8)
      : CCTV_FOCUS_RESULT.NO_ACTIVE_CAMERA;
    return {
      action: 'control_cctv',
      selected: match.name || match.id,
      ...summarize(),
      ...cctvVoiceFocusOutcome(focusResult, { cameraSelected: !!selected }),
    };
  }
  if (action === 'next' || action === 'prev') {
    // The Data Layers row's Prev/Next walk: the cameras nearest the view,
    // in the order Context lists them under Nearby.
    styleManager?.supersedeDeferredNavigation?.();
    const step = cctv.stepNearbyCamera?.(action === 'next' ? 1 : -1) || null;
    if (!step) {
      return {
        ok: false,
        action: 'control_cctv',
        error: 'No other camera nearby',
        ...summarize(),
      };
    }
    return {
      action: 'control_cctv',
      ...summarize(),
      ...cctvVoiceFocusOutcome(step.focusResult, { cameraSelected: true }),
    };
  }
  if (action === 'nearest') {
    styleManager?.supersedeDeferredNavigation?.();
    const previous = cctv.getUIState?.()?.activeCameraId;
    const nearestId = cctv.focusNearest({ focus: false });
    announceCameraReselection(nearestId, previous);
    const focusResult = nearestId
      ? cctv.focusCamera(nearestId, 1.8)
      : CCTV_FOCUS_RESULT.NO_ACTIVE_CAMERA;
    return {
      action: 'control_cctv',
      ...summarize(),
      ...cctvVoiceFocusOutcome(focusResult, { cameraSelected: !!nearestId }),
    };
  }
  if (action === 'focus') {
    // Focus is the camera card's Fly to: while the open camera's card shows
    // in Context, its own Fly to frames it; otherwise the camera's view.
    const activeId = cctv.getUIState?.()?.activeCameraId;
    // Without a viewer, direct callers keep the layer's guarded focus route.
    const card = viewer ? openCameraCard() : null;
    if (card) {
      // The card frames the camera differently, but has the same ownership
      // limits as the CCTV layer's focusCamera route.
      const held =
        styleManager?.getCockpitState?.()?.active ||
        globalThis.document?.body?.classList?.contains('cockpit-mode')
          ? CCTV_FOCUS_RESULT.COCKPIT_ACTIVE
          : isFollowing(viewer)
            ? CCTV_FOCUS_RESULT.TRACKING_HOLDS_VIEW
            : null;
      if (held)
        return {
          action: 'control_cctv',
          ...summarize(),
          ...cctvVoiceFocusOutcome(held),
        };
    }
    if (card || activeId) styleManager?.supersedeDeferredNavigation?.();
    if (card) {
      const cameraId = card.card.identity.id;
      const outcome = cctvVoiceFocusOutcome(card.flyTo());
      return {
        action: 'control_cctv',
        ...summarize(),
        ...outcome,
        flewTo: outcome.ok,
        ...(outcome.ok && { focusedCameraId: cameraId }),
      };
    }
    const focusResult = activeId
      ? cctv.focusCamera(activeId)
      : CCTV_FOCUS_RESULT.NO_ACTIVE_CAMERA;
    return {
      action: 'control_cctv',
      ...summarize(),
      ...cctvVoiceFocusOutcome(focusResult),
    };
  }
  if (action === 'viewshed') {
    // Color-coded coverage volumes; enabled:false drops back to plain
    // coverage wireframes (not off — "hide coverage" is the coverage action).
    const next =
      typeof args.enabled === 'boolean' && !args.enabled ? 'on' : 'viewshed';
    dataManager.setLayerParams(
      'cctv',
      { coverageMode: next },
      { origin: 'voice' },
    );
    return { ok: true, action: 'control_cctv', ...summarize() };
  }
  if (action === 'adjust') {
    const current = summarize();
    const next =
      typeof args.enabled === 'boolean'
        ? args.enabled
        : !current.calibrationMode;
    dataManager.setLayerParams(
      'cctv',
      { calibrationMode: next },
      { origin: 'voice' },
    );
    return { ok: true, action: 'control_cctv', ...summarize() };
  }
  if (action === 'coverage') {
    const current = summarize();
    const next =
      typeof args.enabled === 'boolean' ? args.enabled : !current.showCoverage;
    dataManager.setLayerParams(
      'cctv',
      { coverageMode: next ? 'on' : 'off' },
      { origin: 'voice' },
    );
    return { ok: true, action: 'control_cctv', ...summarize() };
  }
  if (action === 'projection' || action === 'autohop') {
    const key = action === 'projection' ? 'showProjection' : 'autoHop';
    const current = summarize();
    const next =
      typeof args.enabled === 'boolean' ? args.enabled : !current[key];
    dataManager.setLayerParams('cctv', { [key]: next }, { origin: 'voice' });
    return { ok: true, action: 'control_cctv', ...summarize() };
  }
  throw new Error(`Unknown CCTV action: ${args.action || 'missing'}`);
}

const RADIO_COUNTRY_CENTERS = new Map([
  // i18n-ignore: place name in tool data
  ['us', { lat: 39.8, lon: -98.6, country: 'US', label: 'United States' }],
  // i18n-ignore: place name in tool data
  ['usa', { lat: 39.8, lon: -98.6, country: 'US', label: 'United States' }],
  [
    'united states',
    // i18n-ignore: place name in tool data
    { lat: 39.8, lon: -98.6, country: 'US', label: 'United States' },
  ],
  [
    'united states of america',
    // i18n-ignore: place name in tool data
    { lat: 39.8, lon: -98.6, country: 'US', label: 'United States' },
  ],
]);

/** Resolve curated cities and common country requests without moving the camera. */
export function knownRadioLocation(query, locationId = '') {
  const requestedId =
    normalizeLocationId(locationId) || normalizeLocationId(query);
  const city = requestedId ? CITY_POIS[requestedId] : null;
  if (city) {
    const bounds = city.viewBounds;
    return {
      lat: bounds
        ? (bounds.southwest.lat + bounds.northeast.lat) / 2
        : city.pois[0]?.lat,
      lon: bounds
        ? (bounds.southwest.lng + bounds.northeast.lng) / 2
        : city.pois[0]?.lon,
      label: city.name,
      country: '',
    };
  }
  return (
    RADIO_COUNTRY_CENTERS.get(
      String(query || '')
        .trim()
        .toLowerCase(),
    ) || null
  );
}

function radioCoordinatePair(args = {}) {
  const latitudeProvided = Object.hasOwn(args, 'latitude');
  const longitudeProvided = Object.hasOwn(args, 'longitude');
  const provided = latitudeProvided || longitudeProvided;
  const latitude = args.latitude;
  const longitude = args.longitude;
  const valid =
    latitudeProvided &&
    longitudeProvided &&
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180;
  return { provided, valid, latitude, longitude };
}

function radioActionIsCurrent(options = {}) {
  return (
    !options.signal?.aborted &&
    (typeof options.isCurrent !== 'function' || options.isCurrent())
  );
}

function radioAbortError() {
  const error = new Error('Radio request was superseded by a newer voice turn');
  error.name = 'AbortError';
  return error;
}

async function resolveRadioLocation(
  args = {},
  coordinates = radioCoordinatePair(args),
  options = {},
) {
  if (!radioActionIsCurrent(options)) throw radioAbortError();
  if (coordinates.valid) {
    const { latitude, longitude } = coordinates;
    return {
      lat: latitude,
      lon: longitude,
      label: `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`,
      country: '',
    };
  }
  const query = String(args.locationQuery || '').trim();
  const known = knownRadioLocation(query, args.locationId);
  if (known) return known;
  if (!query) return null;
  const { placeSearch = unavailablePlaceSearch, signal } = options;
  const { place } = await placeSearch.geocode(query, { signal });
  if (!radioActionIsCurrent(options)) throw radioAbortError();
  if (!place) return null;
  // Localized provider country labels must not become station country filters.
  return {
    lat: place.lat,
    lon: place.lng,
    label: place.label || query,
    country: '',
  };
}

/** Radio audio states in which a stream is sounding or about to. */
const RADIO_SOUNDING_STATES = new Set(['playing', 'loading', 'buffering']);
/** What a shown Radio layer with no station sounding means for the user. */
const RADIO_LAYER_SILENT =
  'The Radio layer shows stations on the map and plays no sound; control_radio play starts a station.';

/** Voice Radio controls over the Radio layer's public player surface. */
export async function controlRadio(
  viewer,
  dataManager,
  args = {},
  options = {},
) {
  const requestedAction = String(args.action || '')
    .trim()
    .toLowerCase();
  const coordinates = radioCoordinatePair(args);
  const hasSelectionCriteria = Boolean(
    args.category ||
    args.locationId ||
    args.locationQuery ||
    coordinates.provided ||
    args.country ||
    args.stationQuery,
  );
  // Realtime models can reasonably interpret "play news near Austin" as Play
  // plus qualifiers. Play cannot honor those qualifiers, so normalize that
  // equivalent tool shape to Select instead of silently choosing the current
  // viewport's nearest station.
  const action =
    requestedAction === 'play' && hasSelectionCriteria
      ? 'select'
      : requestedAction;

  const readRadioLifecycle = () =>
    readLayerLifecycleSummary(dataManager, 'radio');

  const radio = dataManager.layers.get('radio')?.module;
  if (!radio) {
    return {
      ok: false,
      action: 'control_radio',
      error: 'Radio layer unavailable',
      ...readRadioLifecycle(),
    };
  }
  const normalizedCountry = normalizeRadioCountryInput(args.country);
  let lastIntentOutcome = null;
  let lastIntentError = null;

  const intentSummary = () =>
    lastIntentOutcome
      ? {
          phase: lastIntentOutcome.phase,
          cancellationReason: lastIntentOutcome.cancellationReason || null,
          successorIntentEpoch: lastIntentOutcome.successorIntentEpoch ?? null,
          successorEnabled: lastIntentOutcome.successorEnabled ?? null,
          successorOrigin: lastIntentOutcome.successorOrigin ?? null,
        }
      : {};

  const cancelled = (summarize) => ({
    ok: false,
    action: 'control_radio',
    cancelled: true,
    error: 'Radio request was superseded by a newer voice turn',
    ...intentSummary(),
    ...summarize(),
  });

  const radioLifecycleIsSettled = (shouldEnable) => {
    const lifecycle = readRadioLifecycle();
    return (
      lifecycle.enabled === shouldEnable &&
      lifecycle.lifecycleState === (shouldEnable ? 'enabled' : 'disabled') &&
      !lifecycle.lifecycleUncertain
    );
  };

  const setRadioEnabled = async (shouldEnable) => {
    lastIntentOutcome = null;
    lastIntentError = null;
    if (!radioActionIsCurrent(options)) return false;
    const enableOptions = { origin: 'voice' };
    // Both lifecycle directions can await module work. Let the manager own
    // the complete transaction so barge-in cancels it before a settled
    // visibility event can record explicit Context intent.
    if (options.signal) enableOptions.signal = options.signal;
    let result = false;
    try {
      ({ changed: result, outcome: lastIntentOutcome } =
        await setLayerWithIntent(
          dataManager,
          'radio',
          shouldEnable,
          enableOptions,
        ));
    } catch (error) {
      lastIntentError = error;
      return false;
    }
    if (lastIntentOutcome?.succeeded === false) return false;
    if (!radioActionIsCurrent(options) && lastIntentOutcome?.succeeded !== true)
      return false;
    return result !== false && radioLifecycleIsSettled(shouldEnable);
  };

  const lifecycleFailure = (message, summarize) => ({
    ok: false,
    action: 'control_radio',
    cancelled: Boolean(lastIntentOutcome?.cancellationReason),
    error: lastIntentError?.message || message,
    ...intentSummary(),
    ...summarize(),
  });

  const authorizeRadioPlayerMutation = async ({ enableIfOff = false } = {}) => {
    const lifecycle = readRadioLifecycle();
    if (radioLifecycleIsSettled(true)) return true;
    if (
      !enableIfOff &&
      !lifecycle.enabled &&
      lifecycle.lifecycleState === 'disabled' &&
      !lifecycle.lifecycleUncertain
    )
      return false;
    const reconciled = await setRadioEnabled(true);
    return reconciled && radioLifecycleIsSettled(true);
  };

  const summarize = () => {
    const state = radio.getUIState?.() || {};
    return {
      radioAction: action,
      ...readRadioLifecycle(),
      stationId: state.selected?.id || null,
      category: state.filter || 'all',
      audioState: state.audioState || 'stopped',
      volumePct: Math.round((state.volume ?? 0.8) * 100),
      mutedForVoice: Boolean(state.voiceDucked),
    };
  };

  if (!normalizedCountry.valid) {
    return {
      ok: false,
      action: 'control_radio',
      error:
        'Radio country must be a recognized code or country name (80 characters maximum)',
      ...summarize(),
    };
  }

  if (coordinates.provided && !coordinates.valid) {
    return {
      ok: false,
      action: 'control_radio',
      error:
        'Radio coordinates require a complete numeric latitude/longitude pair in range',
      ...summarize(),
    };
  }

  if (!radioActionIsCurrent(options)) return cancelled(summarize);

  if (action === 'enable' || action === 'disable') {
    const shouldEnable = action === 'enable';
    const changed = await setRadioEnabled(shouldEnable);
    if (!radioActionIsCurrent(options) && lastIntentOutcome?.succeeded !== true)
      return cancelled(summarize);
    if (!changed) {
      return lifecycleFailure(
        `Radio could not be ${shouldEnable ? 'enabled' : 'disabled'}`,
        summarize,
      );
    }
    const state = summarize();
    return {
      ok: true,
      action: 'control_radio',
      ...state,
      next:
        shouldEnable && !RADIO_SOUNDING.includes(state.audioState)
          ? RADIO_LAYER_SILENT
          : undefined,
    };
  }
  if (action === 'status')
    return { ok: true, action: 'control_radio', ...summarize() };
  if (action === 'volume') {
    const volumePct = Number(args.volumePct);
    if (!Number.isFinite(volumePct) || volumePct < 0 || volumePct > 100) {
      return {
        ok: false,
        action: 'control_radio',
        error: 'Radio volume must be from 0 to 100',
        ...summarize(),
      };
    }
    // A station kept playing with the layer off (a pinned tile, say) is
    // still heard: its volume changes as the mini player's slider does.
    // A paused kept station takes a volume too, for when it plays again.
    const keptStream = radioKeptStream(radio, true);
    const authorized = keptStream || (await authorizeRadioPlayerMutation());
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    if (!authorized) {
      return lifecycleFailure(
        'Radio must be fully enabled before changing volume',
        summarize,
      );
    }
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    const volumeApplied =
      typeof dataManager.setLayerParams === 'function'
        ? dataManager.setLayerParams(
            'radio',
            { volume: volumePct / 100 },
            { origin: 'voice' },
          )
        : radio.setVolume(volumePct / 100);
    if (volumeApplied === false) {
      return {
        ok: false,
        action: 'control_radio',
        error: 'Radio must be fully enabled before changing volume',
        ...summarize(),
      };
    }
    return { ok: true, action: 'control_radio', ...summarize() };
  }
  if (action === 'stop') {
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    let stopped = false;
    try {
      stopped = await radio.stopPlayback({ origin: 'voice' });
    } catch (error) {
      return {
        ok: false,
        action: 'control_radio',
        error: error?.message || 'Radio could not be stopped',
        ...summarize(),
      };
    }
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    if (stopped === false) {
      return {
        ok: false,
        action: 'control_radio',
        error: 'Radio could not be stopped',
        ...summarize(),
      };
    }
    return { ok: true, action: 'control_radio', ...summarize() };
  }
  if (action === 'pause') {
    // Pause is a playback-only control. In particular, a Pause sibling must
    // never resurrect a layer that an explicit Disable just turned off. Keep
    // its established cancellation authority while an enable is in flight:
    // the controller commits a successful Pause by aborting that older work.
    // A station kept playing with the layer off pauses as the mini player's
    // Pause does.
    const lifecycle = readRadioLifecycle();
    if (
      !lifecycle.enabled &&
      lifecycle.lifecycleState !== 'enabling' &&
      !radioKeptStream(radio)
    ) {
      return {
        ok: true,
        action: 'control_radio',
        changed: false,
        ...summarize(),
      };
    }
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    const paused = radio.pause?.({ origin: 'voice' }) || false;
    const state = summarize();
    // Nothing playing is already the state Pause asks for: a stopped,
    // paused or failed stream answers so instead of failing. An enable in
    // flight is not settled, so it keeps the failure.
    if (
      !paused &&
      lifecycle.lifecycleState !== 'enabling' &&
      !RADIO_SOUNDING_STATES.has(state.audioState)
    ) {
      return {
        ok: true,
        action: 'control_radio',
        changed: false,
        notPlaying: true,
        say: 'The radio is not playing.',
        ...state,
      };
    }
    if (!paused) {
      return {
        ok: false,
        action: 'control_radio',
        error: 'Radio could not be paused',
        ...summarize(),
      };
    }
    return { ok: true, action: 'control_radio', changed: true, ...summarize() };
  }
  let resolvedLocation = null;
  if (action === 'select') {
    if (radio.getUIState?.()?.source === 'local') {
      return {
        ok: false,
        action: 'control_radio',
        error:
          'Station search needs Internet stations. The local receiver is selected.',
        ...summarize(),
      };
    }
    try {
      // Resolve asynchronous user input before enabling Radio. That keeps an
      // interrupted lookup from mutating layer or station state after barge-in.
      resolvedLocation = await resolveRadioLocation(args, coordinates, options);
    } catch (error) {
      if (error?.name === 'AbortError' || !radioActionIsCurrent(options))
        return cancelled(summarize);
      throw error;
    }
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    if ((args.locationQuery || args.locationId) && !resolvedLocation) {
      return {
        ok: false,
        action: 'control_radio',
        error: `Could not resolve Radio location "${args.locationQuery || args.locationId}"`,
        ...summarize(),
      };
    }
  }
  if (
    action === 'resume' &&
    radioLifecycleIsSettled(false) &&
    radioKeptStream(radio, true)
  ) {
    const state = summarize();
    if (
      state.stationId &&
      state.stationId === radio.getUIState().playingStationId
    ) {
      return {
        ok: true,
        action: 'control_radio',
        radioPlaybackRequested: true,
        resumeStationId: state.stationId,
        ...state,
      };
    }
  }
  const authorized = await authorizeRadioPlayerMutation({ enableIfOff: true });
  if (!radioActionIsCurrent(options)) return cancelled(summarize);
  if (!authorized) {
    return lifecycleFailure('Radio could not be enabled', summarize);
  }
  const state = radio.getUIState?.() || {};
  if (!radioActionIsCurrent(options)) return cancelled(summarize);
  if (!state.stationCount) {
    return {
      ok: false,
      action: 'control_radio',
      error: state.error || 'No healthy Radio stations are available',
      ...summarize(),
    };
  }
  if (action === 'play' || action === 'resume') {
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    const prepared = state.selected
      ? true
      : radio.cycleStation?.(1, {
          focus: false,
          autoplay: false,
          fallback: true,
        });
    return {
      ok: Boolean(prepared),
      action: 'control_radio',
      radioPlaybackRequested: Boolean(prepared),
      ...summarize(),
    };
  }
  if (action === 'next' || action === 'previous') {
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    if (args.category) {
      if (typeof dataManager.setLayerParams === 'function') {
        dataManager.setLayerParams(
          'radio',
          { filter: String(args.category) },
          { origin: 'voice' },
        );
      } else {
        radio.setFilter(String(args.category));
      }
    }
    const selected = radio.cycleStation?.(action === 'next' ? 1 : -1, {
      focus: false,
      autoplay: false,
      fallback: true,
    });
    return {
      ok: Boolean(selected),
      action: 'control_radio',
      radioPlaybackRequested: Boolean(selected),
      ...summarize(),
    };
  }
  if (action === 'select') {
    const location = resolvedLocation;
    if (!radioActionIsCurrent(options)) return cancelled(summarize);
    const station = radio.selectRequestedStation?.(
      {
        categoryId: String(args.category || 'all'),
        anchor: location ? { lat: location.lat, lon: location.lon } : null,
        country: normalizedCountry.empty
          ? String(location?.country || '')
          : normalizedCountry.code,
        stationQuery: String(args.stationQuery || ''),
      },
      { autoplay: false },
    );
    if (!station) {
      return {
        ok: false,
        action: 'control_radio',
        error: 'No Radio station matched that location and category',
        ...summarize(),
      };
    }
    return {
      ok: true,
      action: 'control_radio',
      radioPlaybackRequested: true,
      requestedLocation: location?.label || null,
      ...summarize(),
    };
  }
  throw new Error(`Unknown Radio action: ${args.action || 'missing'}`);
}

/**
 * Maps a CCTV focus code to an honest voice-tool result.
 * @param {string|boolean} focusResult CCTV focus result code.
 * @param {Object} [options]
 * @param {boolean} [options.cameraSelected=false] Whether this action first selected a camera.
 * @returns {{ok: boolean, error: string|null}} Voice-facing result fields.
 */
export function cctvVoiceFocusOutcome(
  focusResult,
  { cameraSelected = false } = {},
) {
  if (focusResult === CCTV_FOCUS_RESULT.FOCUSED || focusResult === true) {
    return { ok: true, error: null };
  }
  if (focusResult === CCTV_FOCUS_RESULT.TRACKING_HOLDS_VIEW) {
    return {
      ok: false,
      error: cameraSelected
        ? 'Camera selected; tracking holds the view — say untrack to fly'
        : 'Camera active; tracking holds the view — say untrack first',
    };
  }
  if (focusResult === CCTV_FOCUS_RESULT.COCKPIT_ACTIVE) {
    return {
      ok: false,
      error: cameraSelected
        ? 'Camera selected; in cockpit — exit cockpit to fly to it'
        : 'In cockpit — exit cockpit to fly to a camera',
    };
  }
  return { ok: false, error: 'No active camera to focus' };
}

/**
 * Spoken name for a tracked entity descriptor.
 *
 * Aircraft follow the flight layers' label convention — callsign →
 * registration → icao24 — so the narrated name matches the readout and the
 * detection card instead of speaking a raw hex at a contact the UI is calling
 * `N123AB`. Vessels and satellites carry no `registration`, so that link
 * simply falls through to their own name/mmsi/noradId links.
 * @param {object} found - Layer descriptor from `findByQuery`.
 * @param {string} query - The spoken query, used as the last resort.
 * @returns {string} A non-empty display name.
 */
export function formatTrackedEntityLabel(found, query = '') {
  const text = (v) => String(v ?? '').trim();
  return (
    text(found?.callsign) ||
    text(found?.registration) ||
    text(found?.name) ||
    text(found?.icao24) ||
    text(found?.mmsi) ||
    text(found?.noradId) ||
    String(query)
  );
}

/** Valid `analyst_query.show` modes. */
const ANALYST_SHOW_MODES = Object.freeze(['list', 'highlight', 'only', 'hide']);

/** Map `analyst_query.show` to Spotlight's 3-state mode (null for `list`). */
const ANALYST_SHOW_TO_SPOTLIGHT_MODE = Object.freeze({
  list: null,
  highlight: 'spotlight',
  only: 'isolate',
  hide: 'exclude',
});

function normalizeLongitudeDeg(lon) {
  let x = lon;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}

function bboxEnclosingRadiusKm(center, bbox) {
  if (!center || !Array.isArray(bbox) || bbox.length !== 4) return null;
  const [west, south, east, north] = bbox;
  if (![west, south, east, north].every(Number.isFinite)) return null;
  const corners = [
    { lat: south, lon: west },
    { lat: south, lon: east },
    { lat: north, lon: west },
    { lat: north, lon: east },
  ];
  let maxKm = 0;
  for (const pt of corners) {
    const d = greatCircleKm(center, pt);
    if (Number.isFinite(d) && d > maxKm) maxKm = d;
  }
  return maxKm > 0 ? maxKm : null;
}

function bboxFromRegionCoords(region) {
  const polys = [];
  if (Array.isArray(region?.ring) && region.ring.length >= 3) {
    polys.push([region.ring]);
  } else if (region?.geometry?.type === 'Polygon') {
    polys.push(region.geometry.coordinates);
  } else if (region?.geometry?.type === 'MultiPolygon') {
    polys.push(...region.geometry.coordinates);
  } else if (Array.isArray(region?.polygons)) {
    polys.push(...region.polygons);
  }
  const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let prevLon = null;
  for (const poly of polys) {
    const outer = Array.isArray(poly?.[0]) ? poly[0] : [];
    for (const pt of outer) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      let lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (prevLon !== null) {
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
      }
      prevLon = lon;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  if (![west, south, east, north].every(Number.isFinite)) return null;
  if (east - west >= 360) return [-180, south, 180, north];
  return [wrapLon(west), south, wrapLon(east), north];
}

function extractTargetFromRegion(region) {
  if (!region || typeof region !== 'object') return null;
  const coordsBbox = bboxFromRegionCoords(region);
  const bbox =
    coordsBbox ??
    (Array.isArray(region.bbox) && region.bbox.length === 4
      ? region.bbox.map(Number)
      : Array.isArray(region.prepared?.bbox) &&
          region.prepared.bbox.length === 4
        ? region.prepared.bbox.map(Number)
        : null);
  const validBbox = bbox && bbox.every(Number.isFinite) ? bbox : null;
  const explicitRadiusKm = Number(region.radiusKm ?? region.km);
  if (
    region.center &&
    Number.isFinite(Number(region.center.lat)) &&
    Number.isFinite(Number(region.center.lon))
  ) {
    const center = {
      lat: Number(region.center.lat),
      lon: Number(region.center.lon),
    };
    // Radial scopes (e.g. approximate waterways with center + radiusKm)
    // query a circle of radiusKm, NOT the place's raw gazetteer bbox.
    if (Number.isFinite(explicitRadiusKm) && explicitRadiusKm > 0) {
      return {
        lat: center.lat,
        lon: center.lon,
        radiusKm: explicitRadiusKm,
        label: region.name || null,
      };
    }
    const radiusKm = bboxEnclosingRadiusKm(center, validBbox);
    return {
      lat: center.lat,
      lon: center.lon,
      ...(Number.isFinite(radiusKm) && radiusKm > 0 ? { radiusKm } : {}),
      ...(validBbox ? { bbox: validBbox } : {}),
      label: region.name || null,
    };
  }
  if (validBbox) {
    const [west, south, east, north] = validBbox;
    const lat = (south + north) / 2;
    const lon =
      west <= east
        ? (west + east) / 2
        : normalizeLongitudeDeg((west + east + 360) / 2);
    const radiusKm =
      Number.isFinite(explicitRadiusKm) && explicitRadiusKm > 0
        ? explicitRadiusKm
        : bboxEnclosingRadiusKm({ lat, lon }, validBbox);
    return {
      lat,
      lon,
      ...(Number.isFinite(radiusKm) && radiusKm > 0 ? { radiusKm } : {}),
      bbox: validBbox,
      label: region.name || null,
    };
  }
  return null;
}

/**
 * A camera this many times higher than a place is framed from shows too little
 * of it: a layer loaded by view holds only a few of its contacts from there.
 */
const TOO_HIGH_TO_SHOW = 4;

/** Tests a point against the screen's edges, or null without a usable frame. */
function screenTest(viewer, floorServices) {
  return viewFrameTest(
    viewFrameOf(findCamera(viewer)?.pose?.(), (at) =>
      viewGroundHeight(viewer, at, floorServices),
    ),
  );
}

/**
 * Whether the view does not show `target`: it is off to a side, or far below.
 * A place shown before its boundary loads is tested by `onScreen`, from
 * `screenTest`. Any other target is tested by the rectangle around the view:
 * the middle of a boundary can be off the screen of a view into it.
 */
function isTargetOutsideView(viewer, target, onScreen = null) {
  if (
    !viewer ||
    !target ||
    !Number.isFinite(target.lat) ||
    !Number.isFinite(target.lon)
  ) {
    return false;
  }
  if (onScreen && !onScreen(target)) return true;
  const viewBox = onScreen ? null : cameraViewBox(viewer);
  if (
    Array.isArray(viewBox) &&
    viewBox.length === 4 &&
    viewBox.every(Number.isFinite)
  ) {
    const [west, south, east, north] = viewBox;
    const inLat = target.lat >= south && target.lat <= north;
    const inLon =
      west > east
        ? target.lon >= west || target.lon <= east
        : target.lon >= west && target.lon <= east;
    if (!inLat || !inLon) return true;
  }
  try {
    const pose = cameraOf(viewer).pose();
    if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)) {
      const altKm = Number.isFinite(pose.height) ? pose.height / 1000 : 1000;
      const viewRadiusKm = Math.max(25, Math.min(2500, altKm * 1.6));
      const distKm = greatCircleKm(
        { lat: pose.lat, lon: pose.lon },
        { lat: target.lat, lon: target.lon },
      );
      if (distKm > viewRadiusKm) return true;
      const rangeM = computeAutoFlyRangeM(target);
      if (rangeM && pose.height > TOO_HIGH_TO_SHOW * rangeM) return true;
    }
  } catch {
    /* Minimal test viewer without camera pose */
  }
  return false;
}

function canAutoFlyViewer(viewer) {
  if (!viewer) return false;
  const cam = findCamera(viewer);
  return Boolean(
    typeof cam?.flyTo === 'function' || typeof cam?.flyToBounds === 'function',
  );
}

/**
 * The radius shown around a place the geocoder gives no extent for, as for a
 * radius scope that names no distance.
 */
const POINT_RADIUS_KM = 100;
/** The same for a sea: most seas fit in it. */
const SEA_RADIUS_KM = 1000;

/**
 * A geocoded place as a target to frame, or null when it has no point.
 * The place search gives some seas neither an extent nor a kind, so a sea is
 * told by its name: `asked`, the one searched by, or the one found.
 */
function extractTargetFromPlace(place, asked) {
  if (!Number.isFinite(place?.lat) || !Number.isFinite(place?.lng)) return null;
  const { southwest, northeast } = place.viewport ?? {};
  const isSea =
    !place.types?.length &&
    /\b(sea|ocean|gulf)\b/i.test(`${asked} ${place.name}`);
  return extractTargetFromRegion({
    name: place.name,
    center: { lat: place.lat, lon: place.lng },
    ...(southwest && northeast
      ? {
          bbox: [southwest.lng, southwest.lat, northeast.lng, northeast.lat],
        }
      : { radiusKm: isSea ? SEA_RADIUS_KM : POINT_RADIUS_KM }),
  });
}

/**
 * Whether the view flown to for `shown` also shows `target`, the boundary
 * found for the same place, whole. The camera stands about as high as half
 * its range, and a layer loaded by view holds a circle that wide.
 */
function viewHoldsTarget(shown, target) {
  const shownM = computeAutoFlyRangeM(shown);
  const rangeM = computeAutoFlyRangeM(target);
  const offsetKm = greatCircleKm(shown, target);
  if (!shownM || !rangeM || !(offsetKm <= target.radiusKm)) return false;
  return (
    Math.min(rangeM, (offsetKm + target.radiusKm) * 1_750) <= shownM &&
    shownM <= TOO_HIGH_TO_SHOW * rangeM
  );
}

function computeAutoFlyRangeM(target) {
  if (!target) return null;
  if (Number.isFinite(target.radiusKm) && target.radiusKm > 0) {
    return Math.max(
      100_000,
      Math.min(8_000_000, Math.round(target.radiusKm * 3_500)),
    );
  }
  if (Array.isArray(target.bbox) && target.bbox.length === 4) {
    const [west, south, east, north] = target.bbox;
    const midLat = (south + north) / 2;
    const latSpanKm = Math.abs(north - south) * 111.32;
    const rawLon = Math.abs(east - west);
    const lonSpanDeg = west > east ? 360 - rawLon : rawLon;
    const lonSpanKm =
      lonSpanDeg * 111.32 * Math.max(0.15, Math.cos((midLat * Math.PI) / 180));
    const spanKm = Math.max(latSpanKm, lonSpanKm);
    if (Number.isFinite(spanKm) && spanKm > 0) {
      return Math.max(
        100_000,
        Math.min(12_000_000, Math.round(spanKm * 2_200)),
      );
    }
  }
  return null;
}

/**
 * A highlight's area for the camera's view: its frame, or a circle around the
 * view's centre while the camera has no usable frame. Without a camera it is
 * empty, which the highlight refuses.
 */
async function viewSpotlightRegion(view, label) {
  const frame = await view?.frame;
  return {
    ...(label ? { label } : {}),
    ...(isViewFrame(frame)
      ? { frame }
      : view && {
          center: { lat: view.lat, lon: view.lon },
          radiusKm: view.viewRadiusKm,
        }),
  };
}

function buildSpotlightRegionFromScope(resolvedScope, rawScope = null) {
  if (resolvedScope && typeof resolvedScope === 'object') {
    if (isViewFrame(resolvedScope.frame)) return { frame: resolvedScope.frame };
    const label =
      typeof resolvedScope.name === 'string' && resolvedScope.name.trim()
        ? resolvedScope.name.trim().slice(0, 80)
        : typeof rawScope?.name === 'string' && rawScope.name.trim()
          ? rawScope.name.trim().slice(0, 80)
          : null;
    if (
      resolvedScope.center &&
      Number.isFinite(Number(resolvedScope.center.lat)) &&
      Number.isFinite(Number(resolvedScope.center.lon)) &&
      Number.isFinite(Number(resolvedScope.radiusKm ?? resolvedScope.km)) &&
      Number(resolvedScope.radiusKm ?? resolvedScope.km) > 0
    ) {
      return {
        ...(label ? { label } : {}),
        center: {
          lat: Number(resolvedScope.center.lat),
          lon: Number(resolvedScope.center.lon),
        },
        radiusKm: Number(resolvedScope.radiusKm ?? resolvedScope.km),
      };
    }
    if (
      Array.isArray(resolvedScope.geometry) &&
      resolvedScope.geometry.length > 0
    ) {
      return {
        ...(label ? { label } : {}),
        polygons: resolvedScope.geometry,
      };
    }
    if (Array.isArray(resolvedScope.ring) && resolvedScope.ring.length >= 3) {
      return {
        ...(label ? { label } : {}),
        polygons: [[resolvedScope.ring]],
      };
    }
    if (
      Array.isArray(resolvedScope.bbox) &&
      resolvedScope.bbox.length === 4 &&
      resolvedScope.bbox.every((n) => Number.isFinite(Number(n)))
    ) {
      return {
        ...(label ? { label } : {}),
        bbox: resolvedScope.bbox.map(Number),
      };
    }
  }
  return null;
}

const SPOTLIGHT_CAPABLE_LAYERS = new Set([
  'flights',
  'military',
  'ais-live-vessels',
  'satellites',
  'earthquakes',
  'local-firms',
]);

function summarizeSpotlightForModel(state, areaId = null) {
  if (!state || typeof state !== 'object') return null;
  return {
    active: Boolean(state.active),
    mode: state.mode || 'spotlight',
    label: state.label || null,
    layerKey: state.layerKey || null,
    layers: Array.isArray(state.layers) ? state.layers : [],
    matchCount: Number.isFinite(state.matchCount) ? state.matchCount : 0,
    ...(Number.isFinite(state.revision) ? { revision: state.revision } : {}),
    ...(areaId ? { areaId } : {}),
  };
}

export function areaCoversTarget(area, target) {
  if (!target) return true;
  // `null` explicitly represents a global snapshot (every vessel).
  if (area === null) return true;
  if (!area || typeof area !== 'object') return false;
  const targetBbox =
    Array.isArray(target.bbox) &&
    target.bbox.length === 4 &&
    target.bbox.every(Number.isFinite)
      ? target.bbox
      : null;
  // Production AIS `vesselViewArea()` returns `{ lat, lon, radiusKm }`.
  const needRadiusKm =
    Number.isFinite(Number(target.radiusKm)) && Number(target.radiusKm) > 0
      ? Number(target.radiusKm)
      : targetBbox
        ? (bboxEnclosingRadiusKm(target, targetBbox) ?? 0)
        : 0;
  const lat = Number(area.lat);
  const lon = Number(area.lon);
  const radiusKm = Number(area.radiusKm);
  if (
    area.lat !== undefined &&
    area.lon !== undefined &&
    area.radiusKm !== undefined &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Number.isFinite(radiusKm) &&
    radiusKm > 0
  ) {
    const areaCenter = { lat, lon };
    if (targetBbox) {
      const [tWest, tSouth, tEast, tNorth] = targetBbox;
      const pts = [
        target,
        { lat: tSouth, lon: tWest },
        { lat: tSouth, lon: tEast },
        { lat: tNorth, lon: tWest },
        { lat: tNorth, lon: tEast },
      ];
      return pts.every((pt) => greatCircleKm(areaCenter, pt) <= radiusKm);
    }
    return greatCircleKm(areaCenter, target) + needRadiusKm <= radiusKm;
  }
  const west = Number(area.west);
  const south = Number(area.south);
  const east = Number(area.east);
  const north = Number(area.north);
  if (
    area.west !== undefined &&
    area.south !== undefined &&
    area.east !== undefined &&
    area.north !== undefined &&
    [west, south, east, north].every(Number.isFinite)
  ) {
    const span = west > east ? 360 - west + east : east - west;
    const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    const inLonRange = (x) =>
      west > east ? x >= west || x <= east : x >= west && x <= east;
    if (targetBbox) {
      const [tWest, tSouth, tEast, tNorth] = targetBbox;
      if (tSouth < south || tNorth > north) return false;
      const tSpan = tWest > tEast ? 360 - tWest + tEast : tEast - tWest;
      if (span < tSpan) return false;
      return (
        inLonRange(wrapLon(target.lon)) &&
        inLonRange(wrapLon(tWest)) &&
        inLonRange(wrapLon(tEast))
      );
    }
    const padLat = needRadiusKm > 0 ? needRadiusKm / 111.32 : 0;
    const padLon =
      needRadiusKm > 0
        ? needRadiusKm /
          (111.32 * Math.max(0.1, Math.cos((target.lat * Math.PI) / 180)))
        : 0;
    if (target.lat - padLat < south || target.lat + padLat > north)
      return false;
    if (span < 2 * padLon) return false;
    return (
      inLonRange(wrapLon(target.lon)) &&
      inLonRange(wrapLon(target.lon - padLon)) &&
      inLonRange(wrapLon(target.lon + padLon))
    );
  }
  // Unknown or incomplete footprint shapes must never masquerade as ready.
  return false;
}

/**
 * Evaluate whether a layer's stats show an applied snapshot covering `target`
 * and `expectedAtMs`. Returns `'ready' | 'unavailable' | 'outside_coverage' |
 * 'waiting'`: `'outside_coverage'` when the layer's time coverage is known
 * (`timeCoverage`) and `expectedAtMs` is outside it, so waiting would never
 * bring data; `'unavailable'` when its read failed (status `'unavailable'` or
 * `'error'`).
 */
function evaluateLayerCoverage(
  stats,
  {
    target = null,
    expectedAtMs = null,
    minGeneration = 0,
    didMove = false,
  } = {},
) {
  if (!stats || typeof stats !== 'object') return 'waiting';
  // Map pictures load no records to wait for.
  if (stats.pictureOnly) return 'ready';
  if (stats.keyRequired === true) return 'unavailable';
  if (timeOutsideCoverage(stats, expectedAtMs)) return 'outside_coverage';
  if (stats.status === 'unavailable' || stats.status === 'error') {
    return 'unavailable';
  }
  const tracksApplied =
    typeof stats.appliedGeneration === 'number' || 'appliedArea' in stats;
  if (tracksApplied) {
    if ((stats.appliedGeneration || 0) === 0 && !('appliedArea' in stats)) {
      return 'waiting';
    }
    // A healthy empty AIS snapshot legitimately has `lastUpdate: null` while
    // `appliedGeneration > 0` proves a snapshot has been applied.
    if ((stats.appliedGeneration || 0) === 0 && stats.lastUpdate == null) {
      return 'waiting';
    }
    if (expectedAtMs !== null) {
      if (typeof stats.timelineKnowsAt === 'function') {
        if (stats.timelineKnowsAt(expectedAtMs) !== true) return 'waiting';
      } else if ('appliedAtMs' in stats && stats.appliedAtMs !== expectedAtMs) {
        return 'waiting';
      }
    } else if ('appliedAtMs' in stats && stats.appliedAtMs !== null) {
      return 'waiting';
    }
    if (target) {
      if (!areaCoversTarget(stats.appliedArea, target)) return 'waiting';
    }
    if (
      didMove &&
      (stats.appliedGeneration || 0) <= minGeneration &&
      stats.loading === true
    ) {
      return 'waiting';
    }
  } else {
    if (stats.lastUpdate == null) return 'waiting';
    if (didMove && stats.loading === true) {
      return 'waiting';
    }
  }
  return 'ready';
}

/**
 * The circle a layer that loads around the view has loaded, at the world
 * clock's time, when it reads nothing more: its middle and its radius in whole
 * km. Null while it loads, when it holds the whole world, or when it does not
 * say.
 * @returns {{lat: number, lon: number, km: number}|null}
 */
function loadedAreaOf(dataManager, layerId) {
  let stats = null;
  try {
    stats = dataManager.layers?.get?.(layerId)?.module?.getStats?.();
  } catch {
    return null;
  }
  const area = stats?.appliedArea;
  // A little under it, as the middle is rounded.
  const km = Math.floor(Number(area?.radiusKm) - 0.1);
  if (stats?.loading !== false || !(km >= 1)) return null;
  const expectedAtMs = worldClock.isLive() ? null : worldClock.now();
  if (evaluateLayerCoverage(stats, { expectedAtMs }) !== 'ready') return null;
  const degrees = (value) => Math.round(Number(value) * 1e4) / 1e4;
  return { lat: degrees(area.lat), lon: degrees(area.lon), km };
}

/** Whether a coverage check has settled: waiting longer changes nothing. */
const coverageSettled = (state) =>
  state === 'ready' || state === 'unavailable' || state === 'outside_coverage';

/**
 * Where a layer stands for the target and the world clock's time now: its
 * evaluateLayerCoverage state, with the layer's time coverage and the time
 * it was judged at when that time is outside it.
 * @returns {{status: 'ready'|'unavailable'|'outside_coverage'|'waiting',
 *   coverage?: {start: number, end: number|null}, atMs?: number}}
 */
function layerCoverageNow(
  dataManager,
  layerId,
  {
    target = null,
    expectedAtMs = null,
    minGeneration = 0,
    didMove = false,
  } = {},
) {
  try {
    const stats = dataManager.layers?.get?.(layerId)?.module?.getStats?.();
    const status = evaluateLayerCoverage(stats, {
      target,
      expectedAtMs,
      minGeneration,
      didMove,
    });
    const coverage =
      status === 'outside_coverage'
        ? timeOutsideCoverage(stats, expectedAtMs)
        : null;
    return coverage ? { status, coverage, atMs: expectedAtMs } : { status };
  } catch {
    return { status: 'waiting' };
  }
}

/**
 * Wait for a layer to hold an applied snapshot covering the target viewport
 * and world clock (not a pre-fetch `lastArea` or stale prior viewport). A
 * layer whose time coverage does not reach `expectedAtMs` answers with
 * `'outside_coverage'`, that `coverage` and the time judged (`atMs`). Away
 * from live, the world clock's notices (a layer's coverage becoming known,
 * a read at the time failing) are checked as well as the manager's.
 * @returns {Promise<{status: 'ready'|'loading'|'unavailable'|'outside_coverage'|'cancelled',
 *   coverage?: {start: number, end: number|null}, atMs?: number}>}
 */
function waitForLayerCoverage(
  dataManager,
  layerId,
  {
    signal = null,
    isCurrent = null,
    target = null,
    expectedAtMs = null,
    minGeneration = 0,
    didMove = false,
  } = {},
) {
  // The last check: its outcome is the answer once it settles.
  let last = { status: 'waiting' };
  const check = () => {
    last = layerCoverageNow(dataManager, layerId, {
      target,
      expectedAtMs,
      minGeneration,
      didMove,
    });
    return last.status;
  };
  const settles = coverageSettled;
  const outcome = (status) => (status === last.status ? last : { status });
  if (signal?.aborted || (typeof isCurrent === 'function' && !isCurrent())) {
    return Promise.resolve({ status: 'cancelled' });
  }
  const initial = check();
  if (settles(initial)) return Promise.resolve(outcome(initial));
  if (typeof dataManager.subscribeActivity !== 'function') {
    return Promise.resolve({ status: 'loading' });
  }
  return new Promise((resolve) => {
    const offs = [];
    let settled = false;
    const done = (status) => {
      if (settled) return;
      settled = true;
      for (const off of offs) off?.();
      resolve(outcome(status));
    };
    const onAbort = () => done('cancelled');
    signal?.addEventListener?.('abort', onAbort, { once: true });
    offs.push(() => signal?.removeEventListener?.('abort', onAbort));
    offs.push(
      dataManager.subscribeActivity((change) => {
        if (typeof isCurrent === 'function' && !isCurrent()) {
          return done('cancelled');
        }
        if (!dataManager.isEnabled?.(layerId)) return done('unavailable');
        const state = check();
        if (settles(state)) return done(state);
        if (
          change?.type === 'data-updated' &&
          change.layerId === layerId &&
          !target &&
          !didMove
        ) {
          const after = check();
          if (settles(after)) done(after);
        }
      }),
    );
    offs.push(
      dataManager.subscribe?.((change) => {
        if (change?.layerId !== layerId) return;
        if (change.type === 'refresh-failed' || change.enabled === false) {
          done('unavailable');
        }
      }),
    );
    if (expectedAtMs !== null)
      offs.push(
        worldClock.subscribe(() => {
          if (typeof isCurrent === 'function' && !isCurrent())
            return done('cancelled');
          const state = check();
          if (settles(state)) done(state);
        }),
      );
  });
}

/**
 * waitForLayerCoverage for at most `ms`. At the deadline the layer is
 * checked once more, so a layer whose coverage became known or whose read
 * failed with nothing announcing it still answers as it stands; else it is
 * `'loading'`.
 */
async function waitForLayerCoverageAtMost(dataManager, layerId, options, ms) {
  let outcome = { status: 'loading' };
  // The wait's own cancellation: the deadline winning ends it too, so
  // nothing it listens to outlives the question.
  const own = new AbortController();
  const outer = options.signal;
  const cancel = () => own.abort();
  outer?.addEventListener?.('abort', cancel, { once: true });
  let settled = false;
  await waitAtMost(
    waitForLayerCoverage(dataManager, layerId, {
      ...options,
      signal: own.signal,
    }).then((res) => {
      if (!settled) outcome = res;
    }),
    ms,
    outer,
  );
  settled = true;
  own.abort();
  outer?.removeEventListener?.('abort', cancel);
  if (
    outcome.status !== 'loading' ||
    options.signal?.aborted ||
    (typeof options.isCurrent === 'function' && !options.isCurrent())
  )
    return outcome;
  const now = layerCoverageNow(dataManager, layerId, options);
  return coverageSettled(now.status) ? now : outcome;
}

/**
 * Wait for a layer just switched on to report its first data: its stats name
 * an update, or its next update lands. Bounded by that update, the layer
 * failing or going off, and the request's own cancellation.
 * @returns {Promise<boolean>} Whether the layer has reported data.
 */
function waitForLayerFirstData(
  dataManager,
  layerId,
  { signal = null, isCurrent = null } = {},
) {
  return waitForLayerCoverage(dataManager, layerId, { signal, isCurrent }).then(
    ({ status }) => status === 'ready',
  );
}

/** Finds and tracks/selects an entity by spoken query across layer families. */
async function trackEntity(
  viewer,
  dataManager,
  styleManager,
  args = {},
  { isCurrent = () => true } = {},
) {
  const cancelled = () => ({
    ok: false,
    cancelled: true,
    action: 'track_entity',
    error: 'Tracking request was superseded by a newer voice turn',
  });
  if (!isCurrent()) return cancelled();
  const query = String(args.query || '').trim();
  if (!query) throw new Error('track_entity needs a query');

  // Fire queries route to the FIRMS layer's strongest detection
  if (/\bfires?\b/i.test(query)) {
    if (!dataManager.isEnabled('local-firms')) {
      return {
        ok: false,
        action: 'track_entity',
        query,
        code: 'LAYER_OFF',
        error: 'The FIRMS fires layer is not enabled',
      };
    }
    const firms = dataManager.layers.get('local-firms')?.module;
    const strongest = firms?.getStrongestFire?.();
    if (!strongest) {
      return {
        ok: false,
        action: 'track_entity',
        query,
        error: 'No fire detections loaded yet',
      };
    }
    if (
      !Number.isFinite(strongest.latitude) ||
      !Number.isFinite(strongest.longitude)
    ) {
      return {
        ok: false,
        action: 'track_entity',
        query,
        error: 'The strongest fire has no usable position',
      };
    }
    if (!isCurrent()) return cancelled();
    return runManagedVoiceNavigation(
      styleManager,
      'fire',
      'track_entity',
      () => {
        flyToLandmark(viewer, strongest.latitude, strongest.longitude, {
          range: 14000,
          pitch: -50,
          heading: 0,
          buildingHeight: 0,
          duration: 2.2,
        });
        return {
          ok: true,
          action: 'track_entity',
          kind: 'fire',
          layerId: 'local-firms',
          // i18n-ignore: entity name in a tool result for the voice model
          label: strongest.label || 'Strongest fire',
          latitude: strongest.latitude,
          longitude: strongest.longitude,
          frp: strongest.frp ?? null,
        };
      },
    );
  }

  const requested = args.layerId ? normalizeLayerId(args.layerId) : null;
  const families = TRACKABLE_FAMILIES.filter(
    (family) => !requested || family.layerId === requested,
  );
  const skippedDisabled = [];

  for (const family of families) {
    if (!dataManager.isEnabled(family.layerId)) {
      skippedDisabled.push(family.layerId);
      continue;
    }
    const module = dataManager.layers.get(family.layerId)?.module;
    if (!module || typeof module.findByQuery !== 'function') continue;
    const found = module.findByQuery(query);
    if (!found) continue;

    if (!isCurrent()) return cancelled();

    if (
      family.kind === 'vessel' &&
      (!Number.isFinite(found.latitude) || !Number.isFinite(found.longitude))
    ) {
      return {
        ok: false,
        action: 'track_entity',
        layerId: family.layerId,
        kind: family.kind,
        error: 'The matched vessel has no usable position',
      };
    }

    return runManagedVoiceNavigation(
      styleManager,
      family.kind,
      'track_entity',
      () => {
        let trackedOk = false;
        // The id the layer selects by, which also names it in Context.
        const id =
          family.kind === 'vessel'
            ? (found.id ?? found.mmsi)
            : family.kind === 'satellite'
              ? found.noradId
              : found.icao24;
        if (
          family.kind === 'vessel' &&
          typeof module.trackById === 'function'
        ) {
          // Followed where the layer draws it, as an aircraft is.
          trackedOk = !!module.trackById(id, { origin: 'voice' });
        } else if (family.kind === 'vessel') {
          trackedOk = !!module.selectById?.(id);
          flyToLandmark(viewer, found.latitude, found.longitude, {
            range: 6000,
            pitch: -45,
            heading: 0,
            buildingHeight: 0,
            duration: 2.0,
          });
        } else {
          trackedOk = !!module.trackById?.(id, { origin: 'voice' });
        }

        return {
          ok: trackedOk,
          action: 'track_entity',
          layerId: family.layerId,
          kind: family.kind,
          id: id == null ? null : String(id),
          // Aircraft follow the flight layers' label convention (callsign →
          // registration → icao24) so the spoken name matches what the UI shows;
          // `registration` is absent on vessels/satellites and simply falls
          // through to their own name/id links.
          label: formatTrackedEntityLabel(found, query),
          latitude: found.latitude ?? null,
          longitude: found.longitude ?? null,
          altitudeM: Number.isFinite(found.altitudeM)
            ? Math.round(found.altitudeM)
            : null,
          error: trackedOk ? null : 'Match found but tracking failed',
        };
      },
    );
  }

  const disabledNote = skippedDisabled.length
    ? ` (disabled layers skipped: ${skippedDisabled.join(', ')})`
    : '';
  return {
    ok: false,
    action: 'track_entity',
    query,
    error: `Nothing matched "${query}"${disabledNote}`,
  };
}

/** Releases tracking/selection on every entity layer family. */
function stopAllTracking(viewer, dataManager) {
  const released = [];
  const failed = new Set();
  for (const family of TRACKABLE_FAMILIES) {
    const module = dataManager.layers.get(family.layerId)?.module;
    if (!module) continue;
    try {
      if (family.kind === 'vessel') {
        if (module.getSelectedInfo?.()) {
          if (
            typeof module.clearSelection !== 'function' ||
            module.clearSelection() === false
          ) {
            failed.add(family.layerId);
          } else {
            released.push(family.layerId);
          }
        }
      } else if (module.getTrackedInfo?.()) {
        if (
          typeof module.stopTracking !== 'function' ||
          module.stopTracking({ origin: 'voice' }) === false
        ) {
          failed.add(family.layerId);
        } else {
          released.push(family.layerId);
        }
      }
    } catch {
      failed.add(family.layerId);
    }
  }
  for (const [layerId, key] of [
    ['flights', 'selectedFlightsTrackingId'],
    ['military', 'selectedMilitaryTrackingId'],
    ['satellites', 'selectedSatTrackingId'],
  ]) {
    try {
      if (
        dataManager.setLayerParams(
          layerId,
          { [key]: null },
          { origin: 'voice' },
        ) === false
      ) {
        failed.add(layerId);
      }
    } catch {
      failed.add(layerId);
    }
  }
  stopFollowing(viewer);
  if (failed.size) {
    const failedLayerIds = [...failed];
    return {
      ok: false,
      action: 'stop_tracking',
      released,
      failedLayerIds,
      error: `Tracking could not be cleared for: ${failedLayerIds.join(', ')}`,
    };
  }
  return { ok: true, action: 'stop_tracking', released };
}

/**
 * The imagery filter the requested source honours when it is narrower than the
 * default (360° or flat only, or SINCE), or null.
 * @returns {{ pano?: string, sinceDays?: number, label: string } | null}
 */
export function activeImageryFilter(ui, supportedFilters) {
  const filter = ui?.filter || {};
  const honors = (key) =>
    supportedFilters?.includes(key) ?? ui?.filterControls?.[key];
  const out = {};
  const names = [];
  if (honors('pano') && (filter.pano === 'pano' || filter.pano === 'flat')) {
    out.pano = filter.pano;
    names.push(filter.pano === 'pano' ? '360°' : 'flat-photo');
  }
  if (honors('since') && Number(filter.sinceDays) > 0) {
    out.sinceDays = Number(filter.sinceDays);
    names.push('SINCE');
  }
  if (!names.length) return null;
  out.label = `${names.join(' and ')} filter${names.length > 1 ? 's' : ''}`;
  return out;
}

/**
 * Frames entities near the current view target with a cinematic pull-back:
 * oblique high pitch for aircraft/ships, shallow wide pitch for satellites.
 * When entries are found and detection is OFF, auto-enables panoptic
 * detection so the framed entities are labeled, and reports
 * detectionEnabled so the voice agent can mention labels are on.
 */
async function frameOverhead(viewer, dataManager, styleManager, args = {}) {
  const targetRaw = String(args.target || 'flights').toLowerCase();
  const layerId =
    FRAME_TARGETS.get(targetRaw) || normalizeLayerId(targetRaw) || 'flights';
  if (!dataManager.layers.has(layerId)) {
    return {
      ok: false,
      action: 'frame_overhead',
      error: `Unknown target layer: ${args.target}`,
    };
  }
  if (!dataManager.isEnabled(layerId)) {
    return {
      ok: false,
      action: 'frame_overhead',
      layerId,
      error: `The ${layerId} layer is not enabled`,
    };
  }
  const module = dataManager.layers.get(layerId)?.module;
  const isSatellites = layerId === 'satellites';
  const defaultRadiusKm = isSatellites
    ? 3000
    : layerId === 'ais-live-vessels'
      ? 120
      : 150;
  const radiusKm = clampNumber(args.radiusKm, 10, 20000, defaultRadiusKm);
  const center =
    getViewTargetCartesian(viewer) || cameraOf(viewer).pose().position;

  let entries = [];
  if (typeof module.getNearby === 'function') {
    entries = module.getNearby(center, radiusKm * 1000, 80) || [];
  } else if (typeof module.getAllPositions === 'function') {
    entries = (module.getAllPositions(800) || [])
      .filter((entry) => entry.position)
      .map((entry) => ({
        ...entry,
        distance: chordM(center, entry.position),
      }))
      .filter((entry) => entry.distance <= radiusKm * 1000)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 80);
  }
  if (!entries.length) {
    return {
      ok: false,
      action: 'frame_overhead',
      layerId,
      radiusKm: Math.round(radiusKm),
      count: 0,
      error: `No ${targetRaw} within ${Math.round(radiusKm)} km of the current view`,
    };
  }

  const sphere = sphereFromPoints(entries.map((entry) => entry.position));
  sphere.radius = Math.max(sphere.radius * 1.25, 8000);
  const pitch = toRadians(isSatellites ? -35 : -62);
  return runManagedVoiceNavigation(
    styleManager,
    'frame',
    'frame_overhead',
    () => {
      const camera = cameraOf(viewer);
      camera.flyToBounds(
        { center: sphere.center, radius: sphere.radius },
        {
          durationS: 2.0,
          offset: {
            heading: camera.pose().heading,
            pitch,
            range: sphere.radius * 2.4,
          },
        },
      );

      let detectionEnabled = false;
      try {
        const detectionState = styleManager?.getDetectionState?.();
        if (detectionState?.detectionMode === 'OFF') {
          const detectionResult = styleManager.setDetection({ mode: 'dense' });
          detectionEnabled = detectionResult?.ok === true;
        } else if (detectionState) {
          detectionEnabled = true;
        }
      } catch {
        // detection facade unavailable; framing still succeeded
      }

      return {
        ok: true,
        action: 'frame_overhead',
        layerId,
        radiusKm: Math.round(radiusKm),
        count: entries.length,
        detectionEnabled,
        nearest: entries.slice(0, 5).map((entry) => ({
          id: entry.id || entry.icao24 || entry.mmsi || null,
          // Canonical identity: `id` is a display label for aircraft.
          ...(entry.icao24 ? { icao24: String(entry.icao24) } : {}),
          ...(entry.mmsi ? { mmsi: String(entry.mmsi) } : {}),
          label: entry.label || entry.callsign || entry.name || null,
        })),
      };
    },
  );
}

let voiceFlightCount = 0;

/**
 * The model reply a voice call belongs to: Gemini's turn (`reply`), or the
 * OpenAI response its sibling calls share (`authorityGroup`). Null when the
 * caller names none.
 */
function voiceReplyOf(options) {
  return options?.reply ?? options?.authorityGroup ?? null;
}

/**
 * A voice flight's start after lookup and its end ('arrived', 'cancelled'
 * or 'failed'), each reported once.
 * `replaced` is the last flight that moved when this one began (past lookups
 * that found nothing), landed or not. It is kept only while this one may turn
 * out to have moved nothing (a lookup that found no place), so a queued
 * motion can look past it to that flight and its outcome.
 */
function trackVoiceFlight(inputCount, replaced = null) {
  const flight = {
    done: false,
    seq: (voiceFlightCount += 1),
    replaced,
    movedNothing: false,
    // Manual input after this means the user took the camera mid-flight.
    inputCount,
    status: null,
    // Waiters to tell when this flight starts or ends.
    watchers: new Set(),
    startedAt: null,
    start: () => {
      if (flight.done || flight.startedAt !== null) return;
      flight.startedAt = Date.now();
      for (const notify of [...flight.watchers]) notify('started');
    },
    settle: (status) => {
      if (flight.done) return;
      flight.done = true;
      flight.status = status;
      // Kept only past a lookup that found nothing, and then straight to the
      // flight that moved, so a run of such lookups holds no chain.
      flight.replaced = flight.movedNothing
        ? voiceFlightTarget(flight.replaced)
        : null;
      for (const notify of [...flight.watchers]) notify(status);
      flight.watchers.clear();
    },
  };
  return flight;
}

/**
 * The flight a motion queued since `start` acts on: the latest one that
 * actually started. A lookup that found nothing moved nothing, so look past
 * it to the flight it replaced, but never to one older than `start` (a flight
 * from an earlier reply). Null when every later lookup found nothing. With
 * no `start`, the latest flight that started, back through lookups that
 * found nothing.
 */
function voiceFlightTarget(latest, start = null) {
  let flight = latest;
  while (flight?.movedNothing) flight = flight.replaced;
  return flight && (!start || flight.seq >= start.seq) ? flight : null;
}

/**
 * Longest a motion waits for a place lookup (up to 12 s), the building
 * footprint and ground height. This also holds the tool output and, on
 * Gemini, later tools in the turn.
 */
const VOICE_FLIGHT_WAIT_MS = 20_000;

/** Landing deadline from a search flight's start. A far jump takes up to about 6.5 s. */
const VOICE_FLIGHT_MOVE_MS = 10_000;

/**
 * Motions that act on the place the camera ends up at, so one sent beside a
 * fly-to waits for it. Stop is not one. rotate_globe is: from close in it
 * zooms out over the place the camera looks at, which must be where the
 * flight landed ("fly to Tokyo and rotate the globe").
 */
const VOICE_FLIGHT_WAITING_MOTIONS = new Set([
  'tilt',
  'orbit',
  'pan',
  'rotate',
  'rotate_globe',
]);

/**
 * Wait for a voice flight to end, report takeoff ('started'), or yield
 * to a newer flight ('newer'):
 * 'timeout' or 'aborted' if neither happens. A flight that has ended answers
 * at once. Every listener is removed when the wait ends, so a flight that
 * never settles holds nothing.
 */
function waitForVoiceFlight(flight, signal, deadline, newerWatchers) {
  if (signal?.aborted) return Promise.resolve('aborted');
  if (flight.done) return Promise.resolve(flight.status);
  return new Promise((resolve) => {
    const finish = (status) => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      flight.watchers.delete(finish);
      newerWatchers?.delete(onNewer);
      resolve(status);
    };
    const onAbort = () => finish('aborted');
    const onNewer = () => finish('newer');
    const timer = setTimeout(
      () => finish('timeout'),
      Math.max(0, deadline - Date.now()),
    );
    signal?.addEventListener?.('abort', onAbort, { once: true });
    flight.watchers.add(finish);
    newerWatchers?.add(onNewer);
  });
}

/**
 * Fly out to a whole-globe view (`{lon, lat, height}`, degrees and meters)
 * the way zoom_to_globe does: the shell's Globe View reset, which releases
 * whatever holds the camera, or a plain globe flight without one. Resolves
 * the reset's result, `ok` once the camera arrived.
 */
function zoomOutToGlobe(viewer, styleManager, view) {
  if (typeof styleManager?.resetToGlobeView === 'function')
    return Promise.resolve(styleManager.resetToGlobeView({ view }));
  return new Promise((resolve) => {
    const settle = (ok) => {
      clearTimeout(timer);
      resolve({ ok, action: 'zoom_to_globe', cancelled: !ok });
    };
    // A flight that never reports back does not hold the rotation forever.
    const timer = setTimeout(
      () => settle(false),
      GLOBE_VIEW.durationS * 1000 + 1500,
    );
    flyToGlobeView(viewer, {
      view,
      onComplete: () => settle(true),
      onCancel: () => settle(false),
    });
  });
}

/**
 * A number the model gave, or undefined when it gave none: null, an empty
 * string and text that is not a number are not 0, as Number() would make them.
 */
function givenNumber(value) {
  if (typeof value === 'string' && value.trim() === '') return undefined;
  if (value === null || value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** Run one validated voice camera mutation through the UI-owned authority seam. */
function runManagedVoiceNavigation(
  styleManager,
  noun,
  action,
  navigate,
  releaseOptions = undefined,
) {
  if (typeof styleManager?.runImmediateNavigation !== 'function') {
    return { ok: false, action, error: 'Camera navigation policy unavailable' };
  }
  const result = styleManager.runImmediateNavigation(
    noun,
    navigate,
    releaseOptions,
  );
  if (result !== false) return result;
  return {
    ok: false,
    action,
    error: 'Camera navigation is unavailable in the current view',
  };
}

/**
 * Place labels for the HUD's passive summary. It geocodes the view center
 * and one more point. While the view still shows about the same area (see
 * hudPlaceLookup.js) it answers for the points the last lookup asked about
 * instead, so a settled camera does not buy a new set of Google requests for
 * every small pan; those points are cache hits, and only what the last
 * lookup did not get (a timeout, a failure, an empty answer) is asked again.
 * `cachedOnly` reads the shared caches and makes no request.
 */
export async function getBasemapLabelContext(
  viewer,
  service,
  { cachedOnly = false, previous = null, camera = cameraOf(viewer) } = {},
) {
  const pose = camera.pose();
  const cameraHeightM = pose.height;
  const target = getViewTargetCartographic(viewer, camera);
  if (!target) {
    return {
      placeLabels: [],
      streetLabels: [],
      nearbyPlaceLabels: [],
      view: null,
      lookup: null,
    };
  }

  const latitude = Number(toDegrees(target.latitude).toFixed(6));
  const longitude = Number(toDegrees(target.longitude).toFixed(6));
  const view = placeLookupView({
    latitude,
    longitude,
    rangeM: viewTargetRangeM(pose, target, cameraHeightM),
    fovRad: widerFov(pose),
    aspectRatio: pose.aspectRatio,
    tier: basemapLookupTier(cameraHeightM),
  });
  if (
    !cachedOnly &&
    previous?.lookup &&
    !placeLookupViewChanged(previous.view, view)
  ) {
    // The same points again: what the last lookup got is a cache hit, and
    // only what it did not (a timeout, a failure, an empty answer) is asked.
    const labels = await basemapLabelsAt(previous.lookup, service, {
      cachedOnly: false,
    });
    return { ...labels, view: previous.view, lookup: previous.lookup };
  }
  const samples = sampleViewportCartographics(viewer);
  const lookup = {
    latitude,
    longitude,
    cameraHeightM,
    // Cache reads are free, so a cached-only host keeps every sample.
    samples: cachedOnly
      ? samples
      : hudViewportSamples(samples, shouldReverseGeocode(cameraHeightM)),
  };
  return {
    ...(await basemapLabelsAt(lookup, service, { cachedOnly })),
    view,
    lookup,
  };
}

/** Which of the height-gated lookups a camera height calls for. */
function basemapLookupTier(cameraHeightM) {
  return [
    shouldReverseGeocode(cameraHeightM),
    shouldReverseGeocodeViewport(cameraHeightM) && cameraHeightM > 10000,
    shouldFetchNearbyPlaces(cameraHeightM) &&
      nearbyPlacesRadiusM(cameraHeightM),
  ].join(':');
}

/**
 * The wider of the view's two angles of view, radians: the horizontal one
 * when the view is wider than tall, else the vertical one.
 */
function widerFov({ fovy, aspectRatio }) {
  if (!Number.isFinite(fovy) || !Number.isFinite(aspectRatio)) return undefined;
  return aspectRatio > 1
    ? 2 * Math.atan(Math.tan(fovy / 2) * aspectRatio)
    : fovy;
}

/** Camera distance to the view target, or the camera height without one. */
function viewTargetRangeM(pose, target, cameraHeightM) {
  const position = pose.position;
  if (!position) return cameraHeightM;
  const range = chordM(
    position,
    fromRadians(target.longitude, target.latitude, target.height),
  );
  return Number.isFinite(range) ? range : cameraHeightM;
}

async function basemapLabelsAt(
  { latitude, longitude, cameraHeightM, samples },
  service,
  { cachedOnly },
) {
  const { reverseGeocodeCache, nearbyPlacesCache } = cachesFor(service);
  const cachedViewportPlaces = viewportPlacesFromCache(
    samples,
    cameraHeightM,
    service,
  );
  const viewportPromise = cachedViewportPlaces
    ? Promise.resolve(cachedViewportPlaces)
    : cachedOnly
      ? Promise.resolve(null)
      : reverseGeocodeViewportSamples(samples, cameraHeightM, service);
  const placePromise = shouldReverseGeocode(cameraHeightM)
    ? cachedOnly
      ? Promise.resolve(
          reverseGeocodeCache.get(
            reverseGeocodeKey(latitude, longitude, service),
          ) || null,
        )
      : reverseGeocode(latitude, longitude, service)
    : Promise.resolve(null);
  const nearbyPromise = shouldFetchNearbyPlaces(cameraHeightM)
    ? cachedOnly
      ? Promise.resolve(
          nearbyPlacesCache.get(
            nearbyPlacesCacheKey(latitude, longitude, cameraHeightM, service),
          ) || [],
        )
      : fetchNearbyPlaces(latitude, longitude, cameraHeightM, service)
    : Promise.resolve([]);
  const [viewportPlaces, place, nearbyPlaces] = await Promise.all([
    within(
      viewportPromise,
      BASEMAP_CONTEXT_WAIT_MS,
      cachedViewportPlaces,
      window,
    ),
    within(placePromise, BASEMAP_CONTEXT_WAIT_MS, null, window),
    within(nearbyPromise, BASEMAP_CONTEXT_WAIT_MS, [], window),
  ]);
  return {
    placeLabels: uniqueStrings([
      place?.formattedAddress,
      place?.locality,
      place?.region,
      place?.country,
      ...(place?.labels || []),
      ...(viewportPlaces?.visibleLabels || []),
    ]).slice(0, 24),
    streetLabels: uniqueStrings([
      ...(place?.streetLabels || []),
      ...(viewportPlaces?.streetLabels || []),
    ]).slice(0, 16),
    nearbyPlaceLabels: uniqueStrings(
      (nearbyPlaces || []).flatMap((nearbyPlace) => [
        nearbyPlace.name,
        nearbyPlace.address,
      ]),
    ).slice(0, 24),
  };
}

/** Viewers that already prewarm view targets on camera settle. */
const prewarmedViewers = new WeakSet();

function installViewTargetPrewarm(viewer) {
  if (prewarmedViewers.has(viewer)) return;
  const camera = findCamera(viewer);
  if (!camera) return;
  prewarmedViewers.add(viewer);
  let timer = null;
  let reportedPrewarmFailure = false;
  camera.on('moveEnd', () => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      // Belt and braces. Validating the pick is the fix; this catch exists
      // because an idle callback is an UNCAUGHT context — nothing above it can
      // handle a surprise from the scene graph, and a red console error on a
      // plain camera flight is worse than a cold cache. Reported once per
      // viewer so a repeating cause cannot spam the console.
      const warm = () => {
        try {
          getViewTargetCartographic(viewer);
        } catch (error) {
          if (reportedPrewarmFailure) return;
          reportedPrewarmFailure = true;
          console.debug(
            '[Voice] view-target prewarm skipped:',
            error?.message || error,
          );
        }
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(warm, { timeout: 500 });
      } else {
        warm();
      }
    }, 120);
  });
}

function adjustCameraZoom(viewer, args) {
  const direction = String(args.direction || '').toLowerCase();
  if (direction !== 'in' && direction !== 'out') {
    throw new Error('adjust_camera_zoom direction must be "in" or "out"');
  }

  const amount = String(args.amount || 'little').toLowerCase();
  const fraction = {
    little: 0.25,
    medium: 0.55,
    lot: 1.0,
  }[amount];
  if (!fraction) throw new Error(`Unknown zoom amount: ${args.amount}`);

  const camera = cameraOf(viewer);
  const before = camera.pose();
  const beforePosition = before.position;
  const beforeHeightM = before.height;
  const target = getViewTargetCartesian(viewer);
  const targetDistanceM = target
    ? chordM(beforePosition, target)
    : Math.max(100, beforeHeightM);
  const minimumDistanceM = direction === 'in' ? 20 : 50;
  const movementM = Math.max(minimumDistanceM, targetDistanceM * fraction);

  camera.cancelFlight();
  if (direction === 'out') {
    camera.setView(eyeZoomed(before, -movementM));
  } else {
    const safeMovementM = Math.min(
      movementM,
      Math.max(0, targetDistanceM - 25),
    );
    if (safeMovementM <= 0) {
      return {
        ok: false,
        action: 'adjust_camera_zoom',
        direction,
        amount,
        error: 'Camera is already at the minimum target distance',
      };
    }
    camera.setView(eyeZoomed(before, safeMovementM));
  }

  const after = camera.pose();
  const movedM = chordM(beforePosition, after.position);
  const afterHeightM = after.height;
  const moved = movedM >= 0.5;
  return {
    ok: moved,
    action: 'adjust_camera_zoom',
    direction,
    amount,
    movementRequestedM: Math.round(movementM),
    movementActualM: Math.round(movedM),
    beforeHeightM: Math.round(beforeHeightM),
    afterHeightM: Math.round(afterHeightM),
    error: moved ? null : 'Cesium camera position did not change',
  };
}

const COMPASS_16 = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
];

function compassDir(azDeg) {
  return COMPASS_16[Math.round((((azDeg % 360) + 360) % 360) / 22.5) % 16];
}

/**
 * The next pass of one satellite over the asked location or the camera:
 * `getPass({ latDeg, lonDeg, minElevDeg })` gives the layer's `{ status, pass }`,
 * and `label` names the satellite in the errors.
 */
function passResult(viewer, args, getPass, label, action) {
  let latDeg = Number.isFinite(args.latitude) ? args.latitude : null;
  let lonDeg = Number.isFinite(args.longitude) ? args.longitude : null;
  if (latDeg == null || lonDeg == null) {
    const pose = findCamera(viewer)?.pose();
    if (!Number.isFinite(pose?.lat) || !Number.isFinite(pose?.lon)) {
      throw new Error('Camera position unavailable');
    }
    latDeg = pose.lat;
    lonDeg = pose.lon;
  }
  const minElevDeg = Number.isFinite(args.minElevationDeg)
    ? args.minElevationDeg
    : 10;
  const result = getPass({ latDeg, lonDeg, minElevDeg }) ?? {
    status: 'no-tle',
  };
  if (result.status === 'no-tle') {
    return {
      ok: false,
      action,
      error: `${label} orbital elements not loaded yet — enable the satellites layer once, then ask again.`,
    };
  }
  if (result.status === 'none') {
    return {
      ok: false,
      action,
      error: `No ${label} pass above ${minElevDeg}° in the next 24 hours for this location.`,
    };
  }
  const { pass } = result;
  return {
    ok: true,
    action,
    observer: { latitude: latDeg, longitude: lonDeg },
    riseIso: new Date(pass.riseMs).toISOString(),
    minutesFromNow: Math.round((pass.riseMs - Date.now()) / 60000),
    durationMin: Math.max(1, Math.round((pass.setMs - pass.riseMs) / 60000)),
    peakElevationDeg: Math.round(pass.maxElevDeg),
    riseDirection: compassDir(pass.riseAzDeg),
    visible: typeof pass.visible === 'boolean' ? pass.visible : null,
    visibilityNote:
      'Geometric illumination estimate only; weather, brightness and orbital-element age affect actual visibility.',
    setIso: new Date(pass.setMs).toISOString(),
    peakIso: new Date(pass.maxElevMs).toISOString(),
  };
}

function nextIssPass(viewer, dataManager, args) {
  return passResult(
    viewer,
    args,
    (options) =>
      dataManager?.layers?.get('satellites')?.module?.getNextIssPass?.(options),
    'ISS',
    'next_iss_pass',
  );
}

function nextSatellitePass(viewer, dataManager, args) {
  const layer = dataManager?.layers?.get('satellites')?.module;
  const identity = layer?.resolveSatelliteForPass?.(args.target) || {
    status: 'not-found',
  };
  if (identity.status !== 'ok')
    return {
      ok: false,
      action: 'next_satellite_pass',
      ...identity,
      error:
        identity.status === 'ambiguous'
          ? 'Several loaded satellites match. Choose a NORAD ID from candidates.'
          : 'No loaded satellite matches. Enable satellites and use an exact name or NORAD ID.',
    };
  const result = passResult(
    viewer,
    args,
    (options) =>
      layer.getNextSatellitePass(identity.noradId, {
        ...options,
        requireVisible: args.visibleOnly === true,
      }),
    identity.name || String(identity.noradId),
    'next_satellite_pass',
  );
  if (result.error && args.visibleOnly === true)
    result.error += ' Search required estimated illumination under a dark sky.';
  return {
    ...result,
    noradId: identity.noradId,
    name: identity.name,
    visibleOnly: args.visibleOnly === true,
    horizonHours: 24,
  };
}

function resolvePanelTarget(value) {
  const raw = String(value || '').trim();
  if (PANEL_IDS.has(raw)) return raw;
  return PANEL_ALIASES.get(raw.toLowerCase()) || null;
}

function normalizeLayerId(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (LAYER_ALIASES.has(raw.toLowerCase()))
    return LAYER_ALIASES.get(raw.toLowerCase());
  return raw;
}

function normalizeCockpitTargetLayer(value) {
  const layerId = normalizeLayerId(value);
  if (!layerId || !COCKPIT_TARGET_LAYERS.has(layerId)) return null;
  return layerId;
}

function normalizeCockpitNavigationHints(rawAction) {
  const raw = String(rawAction || '')
    .trim()
    .toLowerCase();
  if (!raw) return {};

  const targetLayer =
    raw.includes('vessel') || raw.includes('ship') || raw.includes('ais')
      ? 'ais-live-vessels'
      : raw.includes('installation') ||
          raw.includes('facility') ||
          raw.includes('base')
        ? 'military-installations'
        : raw.includes('military')
          ? 'military'
          : null;

  const aircraftClass =
    raw.includes('helicopter') ||
    raw.includes('helo') ||
    raw.includes('chopper')
      ? 'helicopter'
      : null;

  return {
    targetLayer,
    aircraftClass,
  };
}

/**
 * Normalize a spoken/typed aircraft-class filter to the class id the analyst
 * records carry.
 *
 * Every real `classifyAircraft()` id is a single unpunctuated word, so callers
 * already say them exactly and a plain lower-case is enough. The one exception
 * is the TR-3B Easter egg (`tr3b`): people write and say it hyphenated, so
 * "TR-3B" / "tr 3b" / "tr 3 b" would otherwise reach the analyst as a value no
 * record matches. Collapsing spaces and hyphens and comparing against THAT ONE
 * id keeps this surgical — no general alias table, and no other class id
 * collapses to `tr3b`, so nothing else can be caught by it.
 *
 * App-side only: the voice tool schema and the model instructions are
 * untouched, so this costs no prompt-cache churn.
 * @param {*} value Raw class filter from the tool call or an utterance hint.
 * @returns {string|null} Class id, or null when nothing was supplied.
 */
function normalizeAircraftClassFilter(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  return raw.replace(/[\s-]+/g, '') === TR3B_CLASS ? TR3B_CLASS : raw;
}

/**
 * @returns {boolean} Whether a shell took the change: its panel chrome owns
 *   panel state, so without one there is no panel to open.
 */
function setPanelOpen(styleManager, panelId, open) {
  if (typeof styleManager?.setPanelCollapsed !== 'function') return false;
  styleManager.setPanelCollapsed(panelId, !open, { explicit: true });
  return true;
}

function normalizeContextMode(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  return CONTEXT_MODE_ALIASES.get(raw) || null;
}

function normalizeCockpitAction(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;

  const direct = COCKPIT_ACTION_ALIASES.get(raw);
  if (direct) return direct;

  const normalized = raw
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  const directNormalized = COCKPIT_ACTION_ALIASES.get(normalized);
  if (directNormalized) return directNormalized;

  if (/\bprevious\b|\bprev\b/.test(normalized)) return 'previous';
  if (/\bstatus\b|\bstate\b/.test(normalized)) return 'status';
  if (/\bexit\b|\bleave\b|\bquit\b/.test(normalized)) return 'exit';
  if (/\benter\b|\bopen\b|\bstart\b/.test(normalized)) return 'enter';
  if (/\bnext\b|\bclosest\b|\bnearby\b|\bnearest\b/.test(normalized))
    return 'next';

  return null;
}

/** Open the panel that holds a layer's row, Data Layers or Tools. */
function openLayerPanel(styleManager, row) {
  const panelId = row?.closest('[data-panel-id]')?.id || 'data-panel';
  setPanelOpen(styleManager, panelId, true);
  styleManager?.revealPanel?.(panelId);
  return panelId;
}

/**
 * Show the row of a layer chat turned on, so the person sees what changed.
 * Focus stays in chat. Where that would cover the reply it does nothing: on a
 * phone, whose sheets lie over chat, under a chat that takes its whole column,
 * and while another surface owns the screen.
 */
function showLayerChatTurnedOn(styleManager, layerId) {
  const doc = globalThis.document;
  if (
    !doc?.querySelector ||
    doc.body?.classList?.contains('mobile-shell') ||
    exclusiveSurfaceActive(doc) ||
    startPanelsCovered.value
  )
    return;
  const row = findDataLayerRow(doc, CSS.escape(layerId));
  if (!row) return;
  openLayerPanel(styleManager, row);
  void focusDataLayerRow(row, layerId).catch(() => {});
}

async function focusDataLayerRow(row, layerId) {
  await scrollDataLayerRow(row, { behavior: 'smooth' });
  row.classList.remove('gev-voice-focus');
  void row.offsetWidth;
  row.classList.add('gev-voice-focus');
  window.setTimeout(() => row.classList.remove('gev-voice-focus'), 3000);
  // The English name: tool results stay English whatever the UI language.
  const name =
    row.dataset.layerName ||
    row.querySelector('.data-name')?.textContent?.trim() ||
    layerId;
  return { id: layerId, name };
}

function normalizeStyle(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (raw === 'filter off' || raw === 'off' || raw === 'default')
    return 'normal';
  if (raw === 'night vision' || raw === 'nvg') return 'surveillance';
  if (raw === 'flir') return 'thermal';
  if (ALLOWED_STYLES.has(raw)) return raw;
  return null;
}

/** The application panel that holds the street-level photo: its card in Context. */
const STREET_LEVEL_PANEL_ID = 'global-context-panel';

/**
 * The layer-state origin of an action's changes. The assistant's are the
 * user's own choices and persist; a link replays someone else's view
 * (`origin: 'programmatic'`) and never writes the recipient's preferences.
 */
function actionIntentOrigin(runOptions) {
  return runOptions?.origin === 'programmatic' ? 'programmatic' : 'voice';
}

/**
 * Cockpit, playback and recording cover the photo throughout the request.
 * Outside embeds, Stories also covers it. Clean view and reconstruction
 * take over only when their cover changes after the request starts.
 */
function streetLevelPanelHidden(cover, initialCover) {
  const body = globalThis.document?.body;
  const embedded = body?.classList?.contains('ui-embed') === true;
  return (
    (!embedded &&
      (body?.classList.contains('stories-mode') ||
        (cover
          ? cover.reconstruction &&
            cover.reconstruction !== initialCover?.reconstruction
          : isContextRailCovered(body)))) ||
    EXCLUSIVE_SURFACE_CLASSES.some(
      (mode) =>
        body?.classList?.contains(mode) &&
        !(
          mode === 'ui-clean-view' &&
          (embedded ||
            (initialCover && cover?.cleanView === initialCover.cleanView))
        ),
    )
  );
}

/**
 * "Show me <place> on Street View / on Mapillary": fly there, light the source
 * (and its map) and open the nearest image. Each stage reports its own
 * failure, so speech can say which part did not happen. `autoOpen: false`
 * (links) stops short of a billed load: the panel is armed for OPEN.
 */
export async function showStreetLevel(args, context) {
  // After any await a newer turn, a navigation, a globe gesture or a mode
  // that hides the panel may have taken over: each later stage checks again.
  const owner = watchCameraOwner(context.viewer, context.styleManager);
  // A photo held up while the request switches its source is let go however
  // the request ends: replaced by then, or closed if its source stayed off.
  let releaseViewer = null;
  const holdViewer = (layerModule) => {
    releaseViewer ??= layerModule.holdViewer?.() ?? null;
  };
  try {
    return await requestStreetLevel(args, { ...context, owner, holdViewer });
  } finally {
    releaseViewer?.();
    owner.stop();
  }
}

async function requestStreetLevel(
  args,
  {
    viewer,
    dataManager,
    styleManager,
    placeSearch,
    runGevAction,
    owner,
    holdViewer = () => {},
    runOptions = {},
    current = () => true,
    reportProgress = () => {},
    otherHandoffs = () => 0,
  },
) {
  const action = 'show_street_level';
  const restoreContext =
    runOptions.origin === 'programmatic'
      ? useContextStore(applicationPinia())
      : null;
  const tabAtStart = restoreContext?.tabRevision;
  const mayReveal = () => restoreContext?.tabRevision === tabAtStart;
  // Navigations other than voice fly-tos (this request's own flight) so far.
  const handoffs = otherHandoffs();
  let provider = null;
  let providerName = null;
  let label = null;
  const fail = (stage, error, extra = {}) => ({
    ok: false,
    action,
    stage,
    cancelled: !current(),
    error,
    ...(provider ? { provider } : {}),
    ...(providerName ? { providerName } : {}),
    ...(label ? { label } : {}),
    ...(atViewCentre ? { atViewCentre } : {}),
    ...extra,
  });
  let atViewCentre = false;
  const query = String(args.query || '').trim();
  const latitude = Number(args.latitude);
  const longitude = Number(args.longitude);
  const coordinatesGiven = args.latitude != null && args.longitude != null;
  const hasCoordinates =
    coordinatesGiven && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  if (coordinatesGiven && !hasCoordinates)
    return fail(
      'location',
      'Latitude must be within ±90° and longitude within ±180°',
    );
  // A referent that is a layer entity (deixis): located when the flight starts.
  const entity =
    args.entity && typeof args.entity === 'object' && args.entity.id
      ? args.entity
      : null;
  const layerModule =
    dataManager?.layers?.get?.(STREET_LEVEL_LAYER_ID)?.module || null;
  if (!layerModule || typeof layerModule.openNearest !== 'function')
    return fail('provider', 'Street Level is unavailable');
  const admitDockedPhoto =
    args.autoOpen === false ? null : layerModule.dockedPhotoAdmission?.();
  const dockedReplacement = Boolean(admitDockedPhoto);
  const providerIds = Array.isArray(layerModule.providerIds)
    ? layerModule.providerIds
    : [];

  // The source: asked for, else the one lit now, else the first registered.
  const requested = String(args.provider || '')
    .trim()
    .toLowerCase();
  if (requested) {
    if (!providerIds.includes(requested))
      return fail(
        'provider',
        `${requested} is not a street-level imagery source here`,
      );
    provider = requested;
  } else {
    const params = dataManager.getLayerParams?.(STREET_LEVEL_LAYER_ID) || {};
    provider =
      providerIds.find((id) => params[id] === true) || providerIds[0] || null;
  }
  if (!provider)
    return fail('provider', 'No street-level imagery source is configured');
  const status = layerModule.providerStatus?.(provider) || null;
  providerName = status?.name || provider;

  // The key first: without one nothing changes, as with a chip.
  if (status && (status.keyRequired === true || status.configured === false))
    return fail('key', status.error || `${providerName} needs its key`, {
      keyRejected: status.keyRejected === true,
      keyAlternatives: layerModule.getUIState?.()?.keyAlternatives || [],
    });

  // A hidden panel refuses before the camera leaves a recording or scene.
  const hidden = (extra = {}) =>
    fail(
      'view',
      msg(
        'Street-level photos are hidden in the current view. Leave it first.',
      ),
      extra,
    );
  const body = globalThis.document?.body;
  // Only the shell can identify a cover that this request is allowed to exit.
  const readCover = () => styleManager?.contextSelectionCover?.();
  const selectionCover =
    styleManager?.exitContextSelectionView && args.autoOpen !== false
      ? readCover()
      : null;
  const photoHidden = () => streetLevelPanelHidden(readCover(), selectionCover);
  if (photoHidden()) return hidden();
  const interrupted = (stage, extra = {}) => {
    if (!current())
      return fail(stage, 'Street-level request was cancelled', {
        cancelled: true,
        location,
        ...extra,
      });
    if (owner.taken())
      return fail(stage, 'The camera moved on before the photo opened', {
        cancelled: true,
        superseded: true,
        location,
        ...extra,
      });
    if (photoHidden()) return hidden({ location, ...extra });
    return null;
  };

  // Then the place: a name that geocodes to nothing changes nothing else.
  label =
    query ||
    (entity ? String(entity.label || entity.id) : '') ||
    (hasCoordinates ? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}` : '') ||
    VIEW_CENTRE_LABEL;
  atViewCentre = !query && !hasCoordinates && !entity;
  let point = null;
  let location = null;
  const dockChanged = () =>
    admitDockedPhoto?.() === false
      ? fail('imagery', 'The dock changed before the photo lookup', {
          cancelled: true,
          location,
        })
      : null;
  const neededMapStack = () => {
    const required = layerModule.requiredMapStack?.(provider);
    return required &&
      styleManager?.mapStackController?.getActiveId?.() !== required
      ? required
      : null;
  };
  const wrongDockMap = (stack) =>
    fail(
      'map',
      `Choose the ${stack} map before replacing the docked photo with ${providerName}.`,
    );
  if (dockedReplacement) {
    const changed = dockChanged();
    if (changed) return changed;
    const stack = neededMapStack();
    if (stack) return wrongDockMap(stack);
  }
  let flew = false;
  // No place at all: the layer looks at the ground under the screen centre,
  // as the OPEN button does. `fly: false` (tests) keeps the camera for a
  // point given by its coordinates.
  if (atViewCentre || (args.fly === false && hasCoordinates)) {
    if (hasCoordinates) point = { lat: latitude, lon: longitude };
  } else if (dockedReplacement) {
    // The dock keeps the previous camera and shareable view until the new
    // photo is ready. Resolve the target without starting a flight.
    try {
      const target = hasCoordinates
        ? { point: { lat: latitude, lon: longitude }, label }
        : entity
          ? { point: locateLayerEntity(dataManager, entity), label }
          : localLocationTarget({ query }, false);
      location = target
        ? target.point && {
            latitude: target.point.lat,
            longitude: target.point.lon,
            label: target.label,
          }
        : await searchAndFlyTo(viewer, query, {
            placeSearch,
            signal: runOptions.signal,
            resolveOnly: true,
            beforeRecover: () => !interrupted('location') && !dockChanged(),
          });
    } catch {
      return fail('location', `Could not locate ${label}`);
    }
    const withdrawn = interrupted('location') || dockChanged();
    if (withdrawn) return withdrawn;
    if (
      !Number.isFinite(location?.latitude) ||
      !Number.isFinite(location?.longitude)
    )
      return fail('location', `Could not locate ${label}`);
    label = location.label || label;
    point = { lat: location.latitude, lon: location.longitude };
  } else {
    try {
      location = await runGevAction(
        'fly_to_location',
        {
          ...(entity
            ? { entity }
            : hasCoordinates
              ? { latitude, longitude }
              : { query }),
          viewMode: 'close',
          waitForArrival: true,
        },
        runOptions,
      );
    } catch (error) {
      // A geocoder that throws (offline, a provider down) is this stage's
      // failure too, not an error past the action.
      return fail('location', `Could not arrive at ${label}`, {
        cancelled: !current(),
        detail: String(error?.message || error),
      });
    }
    if (location?.ok !== true || !current())
      return fail(
        'location',
        location?.error || `Could not arrive at ${location?.label || label}`,
        { cancelled: !current() || Boolean(location?.cancelled), location },
      );
    flew = true;
    // An item, or a named place flown to by its coordinates, keeps its name:
    // such a flight reports only coordinates.
    label =
      entity || (query && hasCoordinates) ? label : location.label || label;
    if (
      !Number.isFinite(location.latitude) ||
      !Number.isFinite(location.longitude)
    )
      return fail(
        'location',
        `${label} has no position to look for imagery at`,
        { location },
      );
    point = { lat: location.latitude, lon: location.longitude };
  }

  // A mode that hides the panel may have started during the flight. The
  // camera is the request's from where its flight landed, unless another
  // navigation took it during the flight.
  if (flew && otherHandoffs() === handoffs) owner.claim();
  const arrived = interrupted('view') || dockChanged();
  if (arrived) return arrived;

  // The source's map, when it needs one (Street View: Google 3D only).
  const requiredStack = neededMapStack();
  if (requiredStack) {
    if (dockedReplacement) return wrongDockMap(requiredStack);
    reportProgress('map', requiredStack);
    const map = await runGevAction(
      'set_map_stack',
      { stack: requiredStack },
      runOptions,
    );
    if (map?.ok !== true && current())
      return fail(
        'map',
        map?.error ||
          `${providerName} needs the ${requiredStack} map, which is not available`,
        { map, location },
      );
    const stop = interrupted('map', { map });
    if (stop) return stop;
  }

  // Light the source the way a chip click does, so the choice is kept. An
  // open photo of another source stays up until this request replaces it.
  const openPhoto = layerModule.getUIState?.()?.street;
  if (
    !dockedReplacement &&
    openPhoto?.open === true &&
    openPhoto.providerId !== provider
  )
    holdViewer(layerModule);
  const switches = Object.fromEntries(
    providerIds.map((id) => [id, id === provider]),
  );
  const lightProvider = () =>
    typeof dataManager.setLayerParams === 'function'
      ? dataManager.setLayerParams(STREET_LEVEL_LAYER_ID, switches, {
          origin: actionIntentOrigin(runOptions),
        }) !== false
      : layerModule.setProviderEnabled?.(provider, true) !== false;
  if (!dockedReplacement && !lightProvider())
    return fail('provider', `${providerName} could not be switched on`, {
      location,
    });
  let layer = null;
  if (!dataManager.isEnabled?.(STREET_LEVEL_LAYER_ID)) {
    layer = await runGevAction(
      'set_layer_visibility',
      { layerId: STREET_LEVEL_LAYER_ID, enabled: true },
      runOptions,
    );
    if (layer?.ok !== true && current())
      return fail(
        'layer',
        layer?.error || 'Street Level could not be enabled',
        { cancelled: Boolean(layer?.cancelled), layer, location },
      );
    const stop = interrupted('layer', { layer });
    if (stop) return stop;
  }

  // Listed now that its map is up, and lit.
  const ui = layerModule.getUIState?.() || {};
  const snapshot =
    (ui.providers || []).find((entry) => entry.id === provider) || null;
  if (!snapshot)
    return fail(
      'provider',
      ui.coverage?.hint || `${providerName} is not available on this map`,
      { location },
    );
  if (!dockedReplacement && snapshot.on !== true)
    return fail('provider', `${providerName} could not be switched on`, {
      location,
    });

  // A link never loads a billed photo by itself: it arms OPEN instead.
  if (args.autoOpen === false && status?.billed === true) {
    // A photo of another place must not stay up beside the armed request.
    if (layerModule.getUIState?.()?.street?.open === true)
      layerModule.closeViewer?.();
    layerModule.armNearest?.(point, {
      providerIds: [provider],
      ...(snapshot.groundClick === true
        ? { radiusM: STREET_LEVEL_WIDE_RADIUS_M }
        : {}),
    });
    return {
      ok: true,
      action,
      provider,
      providerName,
      label,
      armed: true,
      ...(snapshot.consentRequired === true ? { consentRequired: true } : {}),
      flew: location !== null,
      ...(location ? { location: location.label } : {}),
    };
  }

  // Street View has no coverage to click, so it searches wider: a geocoded
  // landmark is rarely within 50 m of a street. An open photo stays up while
  // this looks and closes if nothing opens; a found photo loads only while
  // the camera and the panel are still the request's.
  reportProgress('imagery', label);
  const cards = useEntityCardStore(applicationPinia());
  const cardBefore = cards.card?.key ?? null;
  const selectionBefore = cards.selectionGeneration();
  const changed = dockChanged();
  if (changed) return changed;
  let dockedFailure = null;
  const opening = layerModule.openNearest(point, {
    ...(restoreContext ? { origin: 'programmatic' } : {}),
    providerIds: [provider],
    frame: false,
    replace: !dockedReplacement,
    ...(dockedReplacement
      ? {
          onDockedFailure: (failure) => {
            dockedFailure = failure;
          },
        }
      : {}),
    proceed: () => current() && !owner.taken() && !photoHidden(),
    // Under the screen centre, not the middle of a tilted view's footprint;
    // this request is the user's own, not a link's armed one.
    ...(point ? {} : { aim: 'screen-centre', armed: false }),
    ...(runOptions.signal ? { signal: runOptions.signal } : {}),
    ...(snapshot.groundClick === true
      ? { radiusM: STREET_LEVEL_WIDE_RADIUS_M }
      : {}),
  });
  // The layer claims the request before its first provider await.
  const photoRequest = layerModule.getUIState?.()?.photoRequests;
  const opened = await opening;
  const street = dockedFailure ?? layerModule.getUIState?.()?.street ?? {};
  // Close a late ordinary photo and the card it opened. A dock replacement
  // owns its commit or rollback and keeps control of its photo and card.
  const late = interrupted('imagery');
  if (late) {
    if (opened === true && !dockedReplacement) {
      layerModule.closeViewer?.();
      releaseLateStreetCard(cardBefore);
    }
    return late;
  }
  if (opened !== true) {
    // The layer refuses to replace a docked photo while it restores the
    // previous one after a failed replacement.
    if (
      dockedReplacement &&
      !dockedFailure &&
      layerModule.dockedPhotoRestoring?.() === true
    )
      return fail(
        'imagery',
        'The docked photo is still being restored. Try again in a moment.',
        { restoring: true, location },
      );
    // Why nothing opened: the key, a change under the lookup, or no imagery.
    const after = layerModule.providerStatus?.(provider) || status || {};
    if (after.keyRequired === true || after.keyRejected === true)
      return fail(
        'key',
        street.error || after.error || `${providerName} needs its key`,
        { keyRejected: after.keyRejected === true, location },
      );
    if (
      !dataManager.isEnabled?.(STREET_LEVEL_LAYER_ID) ||
      (!dockedReplacement && after.on === false) ||
      after.available === false
    )
      return fail(
        'imagery',
        street.error || 'Street Level changed while it looked for imagery',
        { cancelled: true, location },
      );
    // The screen centre is sky: nothing was looked up.
    if (street.nearestOutcome === 'sky')
      return fail('imagery', street.error || 'Aim the view at a street', {
        location,
        aim: 'sky',
      });
    // The source waits for the viewer's permission
    // (src/privacy/externalMedia.js): the request waits too, armed for the
    // notice, and the host reads why.
    if (after.consentRequired === true) {
      if (!dockedReplacement)
        layerModule.armNearest?.(point, {
          providerIds: [provider],
          ...(snapshot.groundClick === true
            ? { radiusM: STREET_LEVEL_WIDE_RADIUS_M }
            : {}),
          waitsForConsent: true,
        });
      return fail(
        'imagery',
        street.error ||
          after.error ||
          `${providerName} imagery could not be opened`,
        { location, imageryError: true, consentRequired: true },
      );
    }
    // The source or the viewer failed: an error, not missing coverage.
    if (street.nearestOutcome !== 'empty')
      return fail(
        'imagery',
        street.error || `${providerName} imagery could not be opened`,
        { location, imageryError: true },
      );
    // An imagery filter the source honours can hide every photo here; say
    // so, or the answer reads as "no coverage" when one switch would do.
    const filter = activeImageryFilter(ui, snapshot.filters);
    const reason = street.error || `No ${providerName} imagery near ${label}`;
    return fail(
      'imagery',
      filter ? `${reason} with the ${filter.label} on` : reason,
      { location, noImagery: true, ...(filter ? { filter } : {}) },
    );
  }
  if (dockedReplacement) {
    if (!lightProvider())
      return fail(
        'provider',
        `The photo opened, but ${providerName} could not be selected in Data Layers.`,
        { photoOpened: true },
      );
    if (location && args.fly !== false) {
      const flight = await runGevAction(
        'fly_to_location',
        {
          latitude: location.latitude,
          longitude: location.longitude,
          viewMode: 'close',
        },
        runOptions,
      );
      flew = flight?.ok === true;
      if (flew && otherHandoffs() === handoffs) owner.claim();
    }
  }
  // Show the result only while this request still owns the selection.
  const settled = layerModule.getUIState?.();
  const photo = settled?.acceptedPhoto;
  const stillSelected = () =>
    cards.selectionGeneration() === selectionBefore ||
    (photo && cards.card?.key === streetLevelCardKey(photo.id));
  const stillAccepted = () => {
    if (photoRequest == null) return true;
    const live = layerModule.getUIState?.();
    return (
      live?.photoRequests === photoRequest &&
      live?.acceptedPhoto?.requestId === photoRequest &&
      live?.acceptedPhoto?.id === photo?.id
    );
  };
  if (
    !body?.classList.contains('ui-embed') &&
    mayReveal() &&
    stillSelected() &&
    stillAccepted()
  ) {
    if (isContextRailCovered()) {
      if (styleManager?.exitContextSelectionView?.(selectionCover) !== true)
        return hidden({ location });
      await nextTick();
    }
    if (
      current() &&
      !owner.taken() &&
      !photoHidden() &&
      mayReveal() &&
      stillSelected() &&
      stillAccepted()
    ) {
      styleManager?.setPanelCollapsed?.(STREET_LEVEL_PANEL_ID, false, {
        persist: false,
      });
      styleManager?.revealPanel?.(STREET_LEVEL_PANEL_ID);
      if (photo?.requestId === photoRequest && photo) {
        if (cards.card?.key === streetLevelCardKey(photo.id)) {
          if (typeof CustomEvent === 'function')
            globalThis.dispatchEvent?.(
              new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
                detail: { inspect: true, card: true },
              }),
            );
        } else announceStreetLevelPhoto(photo, { explicit: true });
        // Selecting a new card dismisses the standalone mission on Vue's next update.
        await nextTick();
        if (cards.panelSurface === 'view' || cards.panelSurface === 'mission')
          return fail(
            'view',
            'The photo opened, but its card is not showing in Context.',
            {
              photoOpened: true,
              location,
            },
          );
      }
    }
  }
  return {
    ok: true,
    action,
    provider,
    providerName,
    label,
    imageId: street.imageId ?? null,
    title: street.title ?? null,
    capturedAt: street.capturedAt ?? null,
    capturedAtPrecision: street.capturedAtPrecision ?? null,
    position: street.position ?? null,
    externalUrl: street.externalUrl ?? null,
    flew,
    ...(atViewCentre ? { atViewCentre } : {}),
    ...(location ? { location: location.label } : {}),
  };
}

// A station heard with the Radio layer off (a pinned tile, say); with
// `paused`, also one paused there.
function radioKeptStream(radio, paused = false) {
  const heard = radio?.getUIState?.() || {};
  return (
    Boolean(heard.playingStationId) &&
    (RADIO_SOUNDING.includes(heard.audioState) ||
      (paused && heard.audioState === 'paused'))
  );
}

// A bundled city, coordinates, or a named landmark, in flight precedence.
// Overview flights use the city bounds; Street Level uses the close-view POI.
function localLocationTarget(args, overview) {
  const locationId = normalizeLocationId(args.locationId || args.query);
  if (locationId) {
    const city = CITY_POIS[locationId];
    const bounds = overview && city?.viewBounds;
    const point = bounds
      ? {
          lat: (bounds.southwest.lat + bounds.northeast.lat) / 2,
          lon: (bounds.southwest.lng + bounds.northeast.lng) / 2,
        }
      : city?.pois?.[0];
    return { locationId, point, label: city?.name || locationId };
  }
  const lat = Number(args.latitude);
  const lon = Number(args.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon))
    return {
      point: { lat, lon },
      label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
    };
  const query = String(args.query || '').trim();
  const poiMatch = query && findPoiByName(query);
  if (!poiMatch) return null;
  const point = CITY_POIS[poiMatch.cityId]?.pois?.[poiMatch.index];
  return { poiMatch, point, label: point?.name || query };
}

async function flyToRequestedLocation(
  viewer,
  args,
  {
    placeSearch = unavailablePlaceSearch,
    searchNavigation = searchAndFlyTo,
    signal,
    onProgress = () => {},
    onStart = null,
    runImmediate = null,
    beginDeferred = null,
    reassertDeferred = null,
    onFlightStart = null,
    onFlightEnd = null,
    searchBias = null,
  } = {},
) {
  const requestedRangeM = Number(args.rangeM);
  const rangeM = Number.isFinite(requestedRangeM)
    ? clampNumber(requestedRangeM, 100, 20000000, 900)
    : null;
  const target = localLocationTarget(
    args,
    !rangeM && args.viewMode !== 'close',
  );
  const immediate = (navigate) =>
    typeof runImmediate === 'function' ? runImmediate(navigate) : navigate();
  const immediateOnStart = typeof runImmediate === 'function' ? null : onStart;
  const cancelled = (label) => ({
    ok: false,
    cancelled: true,
    action: 'fly_to_location',
    label,
  });
  let settleArrival = null;
  let arrivalSettled = false;
  let arrivalTimer = null;
  const finishArrival = (status) => {
    if (arrivalSettled) return;
    arrivalSettled = true;
    if (arrivalTimer !== null) {
      clearTimeout(arrivalTimer);
      arrivalTimer = null;
    }
    signal?.removeEventListener?.('abort', onArrivalAbort);
    settleArrival?.(status);
    settleArrival = null;
  };
  const onArrivalAbort = () => finishArrival('cancelled');
  const arrival =
    args.waitForArrival === true
      ? new Promise((resolve) => {
          settleArrival = resolve;
          if (signal?.aborted) {
            finishArrival('cancelled');
          } else {
            signal?.addEventListener?.('abort', onArrivalAbort, { once: true });
          }
        })
      : null;
  const arrivalHooks =
    arrival || onFlightEnd
      ? {
          onComplete: () => {
            finishArrival('arrived');
            onFlightEnd?.('arrived');
          },
          onCancel: () => {
            finishArrival('cancelled');
            onFlightEnd?.('cancelled');
          },
        }
      : {};
  const afterArrival = async (result, label) => {
    if (!arrival || result?.ok !== true) {
      finishArrival('cancelled');
      return result;
    }
    onProgress('fly', label);
    if (!arrivalSettled) {
      // A flight whose completion callback never fires cannot hold the turn forever.
      arrivalTimer = setTimeout(() => finishArrival('timeout'), 10_000);
      arrivalTimer.unref?.();
    }
    const status = await arrival;
    if (status === 'arrived') return { ...result, arrived: true };
    if (status === 'timeout') return { ...result, arrived: false };
    return cancelled(label);
  };

  if (target?.locationId) {
    const { locationId, point, label } = target;
    const result = immediate(() =>
      flyToPresetLocation(viewer, locationId, {
        ...(rangeM || args.viewMode === 'close'
          ? { range: rangeM || 250 }
          : { viewMode: 'overview' }),
        duration: 2.2,
        onStart: immediateOnStart,
        ...arrivalHooks,
      }),
    );
    if (result === false) return cancelled(label);
    const response = {
      ok: Boolean(result),
      action: 'fly_to_location',
      locationId,
      label,
      ...(point ? { latitude: point.lat, longitude: point.lon } : {}),
      rangeM: result?.range ? Math.round(result.range) : rangeM || null,
      navigationMode: rangeM
        ? 'explicit-range'
        : args.viewMode === 'close'
          ? 'city-close'
          : result?.navigationMode || 'city-overview',
    };
    return afterArrival(response, response.label);
  }

  if (target && !target.poiMatch) {
    const { lat: latitude, lon: longitude } = target.point;
    // A place picked from the search box's suggestions names its kind (and
    // often its extent): it is framed at its own scale, as a searched name is,
    // never 250 m over its point. Typed coordinates have neither.
    const picked =
      !rangeM && Array.isArray(args.placeTypes)
        ? { types: args.placeTypes, extent: args.extent ?? null }
        : null;
    if (picked) {
      const result = immediate(() =>
        flyToPickedPlace(
          viewer,
          { lat: latitude, lon: longitude, ...picked },
          { duration: 2.2, onStart: immediateOnStart, ...arrivalHooks },
        ),
      );
      if (result === false) return cancelled(target.label);
      const response = {
        ok: true,
        action: 'fly_to_location',
        latitude,
        longitude,
        label: target.label,
        rangeM: Number.isFinite(result?.range)
          ? Math.round(result.range)
          : null,
        navigationMode: result?.navigationMode ?? 'close-coordinate',
      };
      return afterArrival(response, response.label);
    }
    const result = immediate(() =>
      flyToLandmark(viewer, latitude, longitude, {
        range: rangeM || 250,
        pitch: -35,
        heading: 0,
        buildingHeight: 0,
        duration: 2.2,
        onStart: immediateOnStart,
        ...arrivalHooks,
      }),
    );
    if (result === false) return cancelled(target.label);
    const response = {
      ok: true,
      action: 'fly_to_location',
      latitude,
      longitude,
      label: target.label,
      rangeM: Math.round(rangeM || 250),
      navigationMode: rangeM ? 'explicit-range' : 'close-coordinate',
    };
    return afterArrival(response, response.label);
  }

  const query = String(args.query || '').trim();
  if (query) {
    // A query that names a curated preset POI ("the Texas State Capitol", "Golden Gate Bridge")
    // flies to its hand-tuned camera pose — the same framing as choosing its landmark chip in the
    // Omnibar — instead of generic geocode framing. An explicit rangeM still overrides distance.
    const poiMatch = target?.poiMatch;
    if (poiMatch) {
      const result = immediate(() =>
        flyToPOI(viewer, poiMatch.cityId, poiMatch.index, {
          duration: 2.2,
          onStart: immediateOnStart,
          ...arrivalHooks,
          ...(rangeM ? { range: rangeM } : {}),
        }),
      );
      const { point, label } = target;
      if (result === false) return cancelled(label);
      const response = {
        ok: Boolean(result),
        action: 'fly_to_location',
        query,
        label,
        ...(point ? { latitude: point.lat, longitude: point.lon } : {}),
        navigationMode: rangeM ? 'preset-poi-range' : 'preset-poi',
        rangeM: result?.range ? Math.round(result.range) : rangeM || null,
      };
      return afterArrival(response, response.label);
    }

    const generation =
      typeof beginDeferred === 'function' ? beginDeferred() : null;
    if (generation === false) return cancelled(query);
    onProgress('search', query);
    const managedDeferred = typeof reassertDeferred === 'function';
    // What the place search answered, so a miss and an outage are told
    // apart; a partial match that names something else is no match to fly
    // to. The service itself goes on to the search, and to its nearby
    // recovery, unchanged.
    let lookup = null;
    let destination;
    try {
      destination = await searchNavigation(viewer, query, {
        placeSearch,
        screenGeocode: (outcome) => {
          lookup = exactPlace(outcome, query);
          return lookup;
        },
        signal,
        ...(searchBias ? { bias: searchBias } : {}),
        ...(rangeM ? { range: rangeM } : {}),
        forceClose: args.viewMode === 'close',
        // 'overview' frames the geocode viewport even for precise-place results —
        // previously dropped here, so "overview of Zilker Park" flew to a rooftop.
        viewMode: args.viewMode || null,
        duration: 2.2,
        ...arrivalHooks,
        beforeFly: managedDeferred ? () => reassertDeferred(generation) : null,
        onStart: () => {
          onFlightStart?.();
          if (!managedDeferred) onStart?.();
        },
      });
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      lookup = { place: null, answered: false };
      destination = null;
    }
    if (destination?.cancelled) return cancelled(query);
    if (!destination)
      return lookup?.answered === false
        ? {
            ok: false,
            action: 'fly_to_location',
            code: 'PLACE_SEARCH_UNAVAILABLE',
            query,
            label: query,
            error: PLACE_SEARCH_DOWN,
          }
        : {
            ok: false,
            action: 'fly_to_location',
            code: 'PLACE_NOT_FOUND',
            query,
            label: query,
            error: `No place called ${query} was found.`,
            next: 'Try a nearby city or a street address.',
          };
    const response = {
      ok: Boolean(destination),
      action: 'fly_to_location',
      query,
      label: destination?.label || query,
      ...(Number.isFinite(destination?.latitude) &&
      Number.isFinite(destination?.longitude)
        ? { latitude: destination.latitude, longitude: destination.longitude }
        : {}),
      navigationMode: destination?.navigationMode || null,
      rangeM: destination?.rangeM || rangeM || null,
      // Flown to a place that matches the name only in part ("Tokio").
      ...(lookup?.place?.partial_match === true &&
      destination?.latitude === lookup.place.lat &&
      destination?.longitude === lookup.place.lng
        ? { approximate: true }
        : {}),
    };
    return afterArrival(response, response.label);
  }

  throw new Error(
    'fly_to_location needs a locationId, query, or latitude/longitude',
  );
}

/** What a fly-to says when the place search does not answer. */
const PLACE_SEARCH_DOWN =
  "Place search isn't answering right now; try again in a moment.";

/** A city preset's bounds as a search bias ("south,west|north,east"). */
function cityBias(city) {
  const box = city?.viewBounds;
  if (!box) return null;
  return `${box.southwest.lat},${box.southwest.lng}|${box.northeast.lat},${box.northeast.lng}`;
}

/**
 * Whether a place name names a city preset: the preset id, an alias or the
 * city's name, before any ", state/country" ("Washington, DC", "Austin, TX").
 */
function nameNamesPreset(name, locationId) {
  const city = String(name || '')
    .split(',')[0]
    .replace(/[.]/g, '')
    .trim()
    .toLowerCase();
  return (
    normalizeLocationId(city) === locationId ||
    city === String(CITY_POIS[locationId]?.name || '').toLowerCase()
  );
}

function normalizeLocationId(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  if (CITY_POIS[raw]) return raw;
  if (CITY_ALIASES.has(raw)) return CITY_ALIASES.get(raw);
  return null;
}

function getCurrentViewState(
  viewer,
  styleManager,
  dataManager,
  sceneDirector = null,
) {
  return getWorldPacket({
    viewer,
    styleManager,
    dataManager,
    sceneDirector,
  });
}

async function getEntityContext(
  viewer,
  dataManager,
  styleManager,
  args = {},
  service,
) {
  const startedAt = performance.now();
  const scope = String(args.scope || 'auto').toLowerCase();
  if (scope === 'target' && args.target) {
    return getTargetContext(viewer, dataManager, styleManager, args, service);
  }
  const layerId = normalizeLayerId(args.layerId || args.layer);
  const limit = Math.round(clampNumber(args.limit, 1, 12, 5));
  const receiverAtStart = receiverEnabled(dataManager);
  let selected = selectedEntityContext(dataManager);
  const cameraHeightM = cameraOf(viewer).pose().height;
  const viewTarget = getViewTargetCartographic(viewer);
  const scenePromise = getSceneContext(
    viewer,
    styleManager,
    dataManager,
    viewTarget,
    service,
  );
  const selectedWillBeReturned =
    selected && (scope === 'selected' || scope === 'auto');
  let visible =
    !selectedWillBeReturned && shouldScanVisibleEntities(cameraHeightM)
      ? visibleEntityContexts(viewer, dataManager, {
          layerId,
          limit,
          target: viewTarget,
        })
      : [];

  // Where each listed sighting's source puts it now, to recheck after the read.
  const sightingsBefore = visible.some(
    (row) => row.layerId === 'wildlife-sightings',
  )
    ? sightingsById(dataManager)
    : undefined;
  const sightingsAtStart = new Map(
    visible
      .filter((row) => row.layerId === 'wildlife-sightings')
      .map((row) => [
        row.id,
        sightingLocation(liveSighting(dataManager, row.id, sightingsBefore)),
      ]),
  );
  // A different card, surface or location permission makes the panel read stale.
  const subjectAtStart = panelSubject();
  const sharedAtStart = openCardShared();
  const viewAtStart = panelView();
  const [scene, read] = await Promise.all([
    scenePromise,
    contextPanel(scenePromise),
  ]);
  // Receiver data stays shareable only while its layer is enabled.
  const receiverNow = receiverEnabled(dataManager);
  if (!receiverNow) {
    if (selected?.layerId === 'local-adsb') selected = null;
    visible = withoutReceiver(visible);
    scene.enabledLayers = withoutReceiverLayer(scene.enabledLayers);
  }
  // One read of the source after the scene settles serves the checks below.
  const sightingsAfter =
    sightingsAtStart.size || selected?.layerId === 'wildlife-sightings'
      ? sightingsById(dataManager)
      : undefined;
  // A sighting whose shareable point vanished or moved during the read is
  // no longer known to be in this view.
  visible = visible.filter((row) => {
    if (row.layerId !== 'wildlife-sightings') return true;
    const now = sightingLocation(
      liveSighting(dataManager, row.id, sightingsAfter),
    );
    return now && samePoint(sightingsAtStart.get(row.id), now);
  });
  refreshSightingLocations(dataManager, [selected, ...visible], sightingsAfter);
  const changed =
    read &&
    ((receiverAtStart && !receiverNow) ||
      read.subject !== subjectAtStart ||
      panelSubject() !== subjectAtStart ||
      !sameShared(sharedAtStart, read.shared) ||
      !sameShared(sharedAtStart, openCardShared()) ||
      !samePanelView(viewAtStart, panelView()) ||
      openSightingMoved(dataManager, sightingsAfter));
  const panel = changed
    ? { shows: 'changed', searchActive: read.panel?.searchActive === true }
    : (read?.panel ?? null);

  if ((scope === 'selected' || scope === 'auto') && selected) {
    logSlowContext(startedAt, 'selected');
    return {
      ok: true,
      action: 'get_entity_context',
      scope: 'selected',
      scene,
      selected,
      panel,
    };
  }

  logSlowContext(startedAt, 'in_view');
  return {
    ok: true,
    action: 'get_entity_context',
    scope: 'in_view',
    scene,
    selected: selected || null,
    visible,
    count: visible.length,
    ...(selected ? {} : aircraftInViewFields(viewer, dataManager)),
    visibleScanSkipped: !shouldScanVisibleEntities(cameraHeightM),
    panel,
  };
}

export function fitEntityContextResult(result, budget = TEXT_TOOL_MAX_BYTES) {
  const visible = Array.isArray(result.visible) ? result.visible : null;
  const { panel } = result;
  const responseGuidance = responseInstructionForToolResult(result);
  const size = () => jsonBytes({ ...result, responseGuidance });
  if (size() <= budget) return result;
  result.truncated = true;
  while (visible && visible.length > 1 && size() > budget) visible.pop();
  const excess = size() - budget;
  if (panel && typeof panel === 'object' && excess > 0)
    result.panel = fitPanel(panel, jsonBytes(panel) - excess);
  // The selected item keeps its identity; its longest properties go first.
  const properties = result.selected?.properties;
  if (size() > budget && properties && typeof properties === 'object') {
    const kept = { ...properties };
    result.selected = {
      ...result.selected,
      properties: kept,
      propertiesTruncated: true,
    };
    const longestFirst = Object.keys(kept).sort(
      (a, b) => jsonBytes(kept[b]) - jsonBytes(kept[a]),
    );
    for (const key of longestFirst) {
      delete kept[key];
      if (size() <= budget) break;
    }
  }
  while (visible?.length && size() > budget) visible.pop();
  if (visible) result.count = visible.length;
  return result;
}

/**
 * Identify the card, surface, mission and location permission for this panel
 * read. The view itself is compared apart (samePanelView).
 */
function panelSubject() {
  try {
    const pinia = applicationPinia();
    const cards = useEntityCardStore(pinia);
    const missions = useSpaceMissionsStore(pinia);
    // The overview's lists also follow the search, the radii and the settled
    // view centre; an open card's conditions are read around the card.
    const center =
      cards.panelSurface === 'view'
        ? (cards.settledView ?? cards.view)?.center
        : null;
    const round = (value) => Math.round(value * 1e5) / 1e5;
    return JSON.stringify([
      cards.card?.key ?? null,
      cards.selectionGeneration(),
      cards.panelSurface ?? null,
      contextNeedle.value,
      cards.panelSurface === 'view'
        ? [
            cards.inspectorLists.cameras ?? null,
            cards.inspectorLists.radio ?? null,
          ]
        : null,
      cards.locationWithheld === true,
      missions.enabled ? (missions.mission?.id ?? null) : null,
      contextRadiusKm.value,
      overheadRangeKm.value,
      center ? [round(center.lat), round(center.lon)] : null,
    ]);
  } catch {
    return null;
  }
}

/** The view the overview is read from and whether its camera is moving; null on another surface. */
function panelView() {
  try {
    const cards = useEntityCardStore(applicationPinia());
    return cards.panelSurface === 'view'
      ? { where: cards.view, moving: cards.viewMoving }
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether an overview read in view `a` still holds in view `b`. A camera
 * already moving (following, an orbit) may go on during the read, by up to the
 * camera port's own default `changed` measure: half its height, or a quarter
 * of the vertical field of view. Any other difference is another view.
 */
function samePanelView(a, b) {
  if (!a || !b) return a === b;
  const fields = ({ where }) =>
    JSON.stringify([where?.center, where?.rect, where?.heightM, where?.pose]);
  if (fields(a) === fields(b)) return true;
  const from = a.where?.frustum;
  const to = b.where?.frustum;
  if (!a.moving || !b.moving || !from || !to) return false;
  return (
    chordM(from.position, to.position) <= a.where.heightM / 2 &&
    acosClamped(dot(from.direction, to.direction)) <= Math.atan(from.tanY) / 2
  );
}

/**
 * The open card's position as shared (null while withheld): a public one may
 * move during a read, a limited one must stay in its cell (sameShared).
 */
function openCardShared() {
  try {
    return sharedLocation(useEntityCardStore(applicationPinia()));
  } catch {
    return null;
  }
}

/**
 * What the Context panel shows now (src/ui/panelContext.js), read from the
 * stores it renders from; null when they cannot be read.
 */
async function contextPanel(sceneReady) {
  try {
    const pinia = applicationPinia();
    const cards = useEntityCardStore(pinia);
    const panel = await readPanelContext(cards, {
      ready: sceneReady,
      missions: useSpaceMissionsStore(pinia),
      counts: useLayerCountsStore(pinia),
      smart: useSmartLayersStore(pinia),
    });
    // Capture the subject when its panel read settles.
    return { panel, subject: panelSubject(), shared: openCardShared() };
  } catch {
    return null;
  }
}

const AIRCRAFT_LAYERS = new Set(['flights', 'military']);

/**
 * Live position of a layer record by id, or null when it is gone. A `pointed`
 * target (typed chat's pointer) is a train or a vehicle where it is drawn, not
 * where it last reported, by the key its pick carries.
 */
function locateLayerEntity(dataManager, { layerId, id, lat, lon, pointed }) {
  if (!layerId || !id) return null;
  if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return null;
  if (pointed) {
    const drawn = dataManager?.layers
      ?.get(layerId)
      ?.module?.drawnPlaceOf?.(String(id));
    if (drawn) return drawn;
  }
  let found = null;
  try {
    found =
      dataManager?.layers?.get(layerId)?.module?.findByQuery?.(String(id)) ||
      null;
  } catch {
    found = null;
  }
  if (Number.isFinite(found?.latitude) && Number.isFinite(found?.longitude))
    return { lat: found.latitude, lon: found.longitude, found };
  const record = getContextStore().entities.get(String(id));
  if (
    record?.layerId === layerId &&
    Number.isFinite(record.latitude) &&
    Number.isFinite(record.longitude)
  )
    return { lat: record.latitude, lon: record.longitude, record };
  // Analyst-only layers (e.g. bikeshare) have no pick/context lookup. Read
  // their current snapshot, so a removed or moved record is not resurrected.
  try {
    const matches =
      dataManager?.layers
        ?.get(layerId)
        ?.module?.getAnalystRecords?.(ANALYST_RECORD_CAP)
        .filter(
          (item) =>
            String(
              item.icao24 ??
                item.vesselId ??
                item.mmsi ??
                item.noradId ??
                item.id,
            ) === String(id),
        ) || [];
    // Bikeshare uses station names as IDs: retain the coordinate identity
    // even if a namesake disappears. Moving records use their fresh fix.
    const row =
      matches.length === 1 && layerId !== 'bikeshare'
        ? matches[0]
        : matches.find((item) => item.lat === lat && item.lon === lon);
    if (Number.isFinite(row?.lat) && Number.isFinite(row?.lon))
      return {
        lat: row.lat,
        lon: row.lon,
        found: { ...row, latitude: row.lat, longitude: row.lon },
      };
  } catch {
    // A missing or unavailable snapshot cannot establish a live position.
  }
  return null;
}

/**
 * Describe one pointed or referenced thing without changing the selection:
 * a live aircraft descriptor for contacts, the context-store record for
 * everything else. Aircraft fields use the same names as a selected contact,
 * so the spoken identity line is identical.
 */
function describeTargetEntity(dataManager, target) {
  if (!target?.layerId) return null;
  const located = locateLayerEntity(dataManager, target);
  if (located?.record)
    return summarizeContextRecord(located.record, { includeProperties: true });
  const found = located?.found;
  if (!found) {
    const record = getContextStore().entities.get(String(target.id));
    return record?.layerId === target.layerId
      ? summarizeContextRecord(record, { includeProperties: true })
      : null;
  }
  const name = formatTrackedEntityLabel(found, target.label || target.id);
  const aircraft = AIRCRAFT_LAYERS.has(target.layerId);
  const route =
    found.origin && found.destination
      ? `${found.origin} → ${found.destination}`
      : '';
  return {
    id: String(target.id),
    name,
    layerId: target.layerId,
    layerName: layerTitle(target.layerId),
    source: null,
    latitude: found.latitude ?? null,
    longitude: found.longitude ?? null,
    properties: compactProperties(
      aircraft
        ? {
            name,
            callsign: found.callsign || '',
            registration: found.registration || '',
            operator: found.airline || '',
            type: found.typeName || found.typeCode || '',
            route,
            altitude: found.onGround
              ? 'on ground'
              : Number.isFinite(found.altitudeM)
                ? `${Math.round(found.altitudeM * 3.28084)} ft`
                : t('Alt unknown'),
          }
        : { name, mmsi: found.mmsi || '', noradId: found.noradId || '' },
    ),
    active: true,
  };
}

function sightingLocation(row) {
  return row && !row.positionUnconfirmed && !row.locationWithheld
    ? assistantLocation(row)
    : null;
}

const receiverEnabled = (dataManager) =>
  dataManager?.isEnabled?.('local-adsb') === true;
const withoutReceiver = (rows) =>
  rows.filter((row) => row.layerId !== 'local-adsb');
const withoutReceiverLayer = (layers) =>
  layers.filter((row) => row.id !== 'local-adsb');
/** The Wildlife layer's records by id, read once. */
const sightingsById = (dataManager) =>
  new Map(
    layerRecords(dataManager, 'wildlife-sightings').map((row) => [
      String(row.id),
      row,
    ]),
  );
function liveSighting(dataManager, id, live = sightingsById(dataManager)) {
  return live.get(String(id)) ?? null;
}
/** Same shareable point: same precision class and cell (sameShared), same coordinates. */
const samePoint = (a, b) =>
  sameShared(a, b) && a?.lat === b?.lat && a?.lon === b?.lon;

/** The open Wildlife card shows a point its source has since moved, coarsened or withdrawn. */
function openSightingMoved(dataManager, live = undefined) {
  try {
    const cards = useEntityCardStore(applicationPinia());
    if (cards.card?.layerId !== 'wildlife-sightings') return false;
    const shown = sharedLocation(cards);
    // Nothing shared, nothing to leak.
    if (!shown) return false;
    const id = cards.card.identity?.id ?? cards.card.id;
    return !samePoint(
      shown,
      sightingLocation(liveSighting(dataManager, id, live)),
    );
  } catch {
    return false;
  }
}

/** Whether the layer still shows this sighting's marker (horizon included). */
function sightingShown(dataManager, id) {
  if (dataManager?.isEnabled && !dataManager.isEnabled('wildlife-sightings'))
    return false;
  const module = dataManager?.layers?.get?.('wildlife-sightings')?.module;
  // The layer itself knows every sighting it draws, past the first rows it
  // registers for Context.
  if (typeof module?.isSightingShown === 'function') {
    try {
      return module.isSightingShown(String(id)) === true;
    } catch {
      return false;
    }
  }
  const record = getContextStore().entities.get(String(id));
  return record?.layerId === 'wildlife-sightings'
    ? isContextRecordActive(record, dataManager)
    : false;
}

function setSightingLocation(entry, row, shared) {
  entry.latitude = shared?.lat ?? null;
  entry.longitude = shared?.lon ?? null;
  entry.properties.obscured = row?.obscured ?? null;
  if (shared?.approximateCellCenter)
    entry.approximateCellCenter = shared.approximateCellCenter;
  else delete entry.approximateCellCenter;
  if (shared?.roundedToDegrees)
    entry.roundedToDegrees = shared.roundedToDegrees;
  else delete entry.roundedToDegrees;
}

function refreshSightingLocations(dataManager, entries, live = null) {
  const sightings = entries.filter(
    (entry) => entry?.layerId === 'wildlife-sightings',
  );
  if (!sightings.length) return;
  live ??= sightingsById(dataManager);
  for (const entry of sightings) {
    const row = liveSighting(dataManager, entry.id, live);
    setSightingLocation(entry, row, sightingLocation(row));
  }
}

/** get_entity_context for a pointed/referenced target (scope 'target'). */
async function getTargetContext(
  viewer,
  dataManager,
  styleManager,
  args,
  service,
) {
  const target = args.target;
  const unavailable = () => ({
    ok: false,
    action: 'get_entity_context',
    scope: 'pointer',
    code: 'TARGET_UNAVAILABLE',
    error: 'That target is no longer available.',
  });
  const receiverTarget = target.layerId === 'local-adsb';
  const sighting = target.layerId === 'wildlife-sightings';
  const row = sighting ? liveSighting(dataManager, target.id) : null;
  const shared = sightingLocation(row);
  if (
    (receiverTarget && !receiverEnabled(dataManager)) ||
    (sighting && !shared)
  )
    return unavailable();
  const selected = sighting
    ? summarizeContextRecord(
        {
          id: row.id,
          layerId: target.layerId,
          label: row.name,
          source: row.source,
          properties: { quality: row.quality, iconic: row.taxonGroup },
        },
        { includeProperties: true },
      )
    : describeTargetEntity(dataManager, target);
  if (sighting) {
    setSightingLocation(selected, row, shared);
    // Shown as the layer shows its marker now (horizon included), not as
    // any record would be.
    selected.active = sightingShown(dataManager, row.id);
    // An approximate sighting has no point-specific place or address to look up.
    if (shared.approximateCellCenter || shared.roundedToDegrees)
      return {
        ok: true,
        action: 'get_entity_context',
        scope: 'pointer',
        selected,
      };
  }
  // Number(null) is 0: a coordinate-less referent must not become (0, 0).
  const coordinate = (value) =>
    value === null || value === undefined || value === '' ? NaN : Number(value);
  let lat = shared?.lat ?? coordinate(target.lat);
  let lon = shared?.lon ?? coordinate(target.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    const located = locateLayerEntity(dataManager, target);
    lat = located?.lat ?? NaN;
    lon = located?.lon ?? NaN;
  }
  const hasPosition = Number.isFinite(lat) && Number.isFinite(lon);
  const viewTarget = hasPosition
    ? { longitude: toRadians(lon), latitude: toRadians(lat), height: 0 }
    : getViewTargetCartographic(viewer);
  const scene = await getSceneContext(
    viewer,
    styleManager,
    dataManager,
    viewTarget,
    service,
  );
  const receiverNow = receiverEnabled(dataManager);
  if (!receiverNow) {
    if (receiverTarget) return unavailable();
    scene.enabledLayers = withoutReceiverLayer(scene.enabledLayers);
  }
  if (sighting) {
    const current = liveSighting(dataManager, target.id);
    const location = sightingLocation(current);
    if (!samePoint(shared, location)) return unavailable();
    setSightingLocation(selected, current, location);
    selected.active = sightingShown(dataManager, current.id);
  }
  if (selected) {
    return {
      ok: true,
      action: 'get_entity_context',
      scope: 'pointer',
      scene,
      selected,
    };
  }
  const cameraHeightM = cameraOf(viewer).pose().height;
  let visible = shouldScanVisibleEntities(cameraHeightM)
    ? visibleEntityContexts(viewer, dataManager, {
        layerId: normalizeLayerId(args.layerId || args.layer),
        limit: Math.round(clampNumber(args.limit, 1, 12, 5)),
        target: viewTarget,
      })
    : [];
  if (!receiverNow) visible = withoutReceiver(visible);
  refreshSightingLocations(dataManager, visible);
  return {
    ok: true,
    action: 'get_entity_context',
    scope: 'pointer',
    scene,
    selected: null,
    ...(hasPosition
      ? {
          pointer: {
            latitude: Number(lat.toFixed(5)),
            longitude: Number(lon.toFixed(5)),
          },
        }
      : {}),
    visible,
    count: visible.length,
    ...aircraftInViewFields(viewer, dataManager),
  };
}

/**
 * Answer an entity-centred "how many aircraft nearby" from the Contacts
 * engine, or null when the question is not that.
 *
 * Applies only when the requested radius centre IS the active Contacts
 * subject: that is precisely the case where the operator can see a number on
 * the panel, so the spoken answer must be that number. Everything else — an
 * explicit region, an arbitrary point, a named place — keeps the general
 * record engine, which is what those questions actually mean.
 * @param {object} args Tool arguments.
 * @param {object} result The general engine's result, reused for scope text.
 * @returns {object|null} A unified-count payload, or null.
 */
async function aircraftProximityWindowForQuery(
  dataManager,
  args,
  result,
  isCurrent = () => true,
) {
  // Follow-ups re-filter the engine's retained answer. Re-projecting a fresh
  // Contacts snapshot here would restore rows a previous filter removed.
  if (result?.coverage?.followUp) return null;
  const spec = normalizeAnalystSpec(args, args?.layers || []);
  if (!spec) return null;
  const scope = args?.scope;
  if (String(scope?.kind || '').toLowerCase() !== 'radius') return null;
  const layers = Array.isArray(args.layers) ? args.layers : [];
  if (!layers.some((layer) => layer === 'flights' || layer === 'military'))
    return null;
  const awareness = dataManager?.layers?.get('military-awareness')?.module;
  const snapshot = awareness?.getAircraftQuerySnapshot?.();
  const subject = snapshot?.subject;
  if (!subject?.position) return null;
  // An explicit centre only qualifies when it IS the subject; otherwise the
  // operator asked about somewhere else and must get that answer.
  if (scope.center && !centerMatchesSubject(scope.center, subject.position))
    return null;
  const radiusM = Number.isFinite(scope.km)
    ? scope.km * 1000
    : snapshot.radiusM || 250_000;
  // A different radius is a different question. Let the general analyst
  // engine answer it instead of relabelling the panel's 250 km snapshot.
  if (
    Number.isFinite(snapshot.radiusM) &&
    Math.abs(radiusM - snapshot.radiusM) > 1
  )
    return null;
  const label = subject.label || subject.id || 'the selected contact';
  const radiusKm = Math.round(radiusM / 1000);
  const wanted = layers.filter(
    (layer) => layer === 'flights' || layer === 'military',
  );
  // The panel's cohort is of the layers' records as they stand: a layer with
  // no data at the world clock's time, or whose read failed, has none to
  // give, so the general engine answers, saying why.
  const withheld = (result?.coverage?.layersQueried || []).some(
    ({ layerKey, status }) =>
      wanted.includes(layerKey) &&
      (status === 'outside_coverage' || status === 'error'),
  );
  if (
    withheld ||
    (!worldClock.isLive() &&
      wanted.some((key) => {
        const stats = dataManager.layers.get(key)?.module?.getStats?.();
        return (
          timeOutsideCoverage(stats, worldClock.now()) || timedReadFailed(stats)
        );
      }))
  )
    return null;
  // Provenance belongs to the Awareness evaluation, not the current layer
  // registry. The panel deliberately retains a cohort between render-cadence
  // refreshes, so a live registry read here could already describe a newer
  // source state than the count and items the operator is looking at.
  const retainedProvenance = wanted
    .map((key) => snapshot.cohorts?.[key]?.provenance)
    .filter(Boolean);
  const feedProvenance = feedProvenanceEnvelope(retainedProvenance);
  const sourceSnapshotsById = new Map(
    feedProvenance.layers.map((layer) => [layer.id, layer]),
  );
  // The cohort is the panel's; each contact is joined to its loaded analyst
  // record so the same filters, ranking and item shape apply as everywhere
  // else. The cohort still owns membership and distance.
  const distanceKm = new WeakMap();
  const groups = wanted.map((key) => {
    const records = new Map();
    for (const record of dataManager.layers
      .get(key)
      ?.module?.getAnalystRecords?.(ANALYST_RECORD_CAP) || [])
      if (record?.icao24) records.set(record.icao24, record);
    const rows = (snapshot.cohorts?.[key]?.items || []).map((item) => {
      const record = records.get(item.icao24);
      let lat = record?.lat;
      let lon = record?.lon;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        const at = item.position ? toLonLatH(item.position) : null;
        const known = at && Number.isFinite(at.lat) && Number.isFinite(at.lon);
        lat = known ? at.lat : null;
        lon = known ? at.lon : null;
      }
      const row = {
        ...(record || {
          id: item.id,
          icao24: item.icao24,
          callsign: item.callsign ?? null,
          altitudeM: item.altitudeM ?? null,
          speedMps: item.velocityMps ?? null,
          aircraftClass: item.aircraftClass ?? null,
        }),
        lat,
        lon,
      };
      // Rank the retained cohort at its original precision; display rounding
      // must not turn nearby contacts into artificial ID-sorted ties.
      if (Number.isFinite(item.distance))
        distanceKm.set(row, item.distance / 1000);
      return row;
    });
    return { key, rows };
  });
  const selection = await selectAnalystRows(groups, {
    filters: spec.filters,
    sortBy: spec.sortBy,
    sortDir: spec.sortDir,
    limit: Math.round(clampNumber(args.limit, 1, 50, 12)),
    layerKeys: wanted,
    distanceOf: (row) => distanceKm.get(row),
    isCurrent,
  });
  if (!selection || !isCurrent()) return null;
  const items = selection.items.map(compactAnalystItem);
  const complete = wanted.every((key) => {
    const cohort = snapshot.cohorts?.[key];
    return Number.isFinite(cohort?.count) && cohort.complete !== false;
  });
  const genericLayers = new Map(
    (result?.coverage?.layersQueried || []).map((layer) => [
      layer.layerKey,
      layer,
    ]),
  );
  const layersQueried = wanted.map((key) => {
    const cohort = snapshot.cohorts?.[key] || {};
    const generic = genericLayers.get(key) || {};
    const sourceSnapshot = sourceSnapshotsById.get(key);
    const returned = Number.isFinite(cohort.count)
      ? cohort.count
      : cohort.items?.length || 0;
    return {
      layerKey: key,
      ...(generic.status ? { status: generic.status } : {}),
      ...(generic.note ? { note: generic.note } : {}),
      ...(generic.window ? { window: generic.window } : {}),
      returned,
      total: cohort.complete === false ? null : returned,
      truncated: cohort.complete === false,
      ...(cohort.source ? { source: cohort.source } : {}),
      ...(sourceSnapshot
        ? {
            feedState: sourceSnapshot.feedState,
            source: sourceSnapshot.source,
            lastUpdate: sourceSnapshot.lastUpdate,
            enabled: sourceSnapshot.enabled,
            error: sourceSnapshot.error,
          }
        : {}),
    };
  });
  const coverage = {
    layersQueried,
    records: {
      returned: selection.count,
      total: complete ? selection.count : null,
      truncated: !complete,
    },
    scope: `window:${radiusKm}km@${label}`,
    followUp: false,
    feedProvenance,
    note: `Contacts panel snapshot${snapshot.evaluatedAt ? ` at ${new Date(snapshot.evaluatedAt).toISOString()}` : ''} — the same retained cohort supplies the card, speech, and follow-up memory${complete ? '' : '; the count is a lower bound because at least one layer reached its retained limit'}.`,
  };
  const answer = {
    ok: true,
    action: 'analyst_query',
    count: selection.count,
    complete,
    scopeLabel: `within ${radiusKm} km of ${label}`,
    listed: items.length,
    items,
    summary: selection.summary,
    ...(result?.partial
      ? { partial: true, unanswered: [...(result.unanswered || [])] }
      : {}),
    display: {
      scope: `within ${radiusKm} km of ${label} (Contacts window)`,
    },
    coverage,
    // (D) The answer always says whose window it is and which engine produced it.
    window: {
      engine: 'contacts-window',
      centeredOn: label,
      radiusKm,
      flights: snapshot.cohorts?.flights?.count ?? 'unknown',
      military: snapshot.cohorts?.military?.count ?? 'unknown',
      aircraft:
        Number.isFinite(snapshot.cohorts?.flights?.count) &&
        Number.isFinite(snapshot.cohorts?.military?.count)
          ? snapshot.cohorts.flights.count + snapshot.cohorts.military.count
          : 'unknown',
      complete,
      evaluatedAt: snapshot.evaluatedAt || null,
    },
    ...(snapshot.contactsWindow
      ? { contactsWindow: { ...snapshot.contactsWindow } }
      : {}),
    feedProvenance,
    feedState: feedProvenance.overall,
  };
  return {
    answer,
    memory: {
      matched: selection.matched,
      // Follow-up ranking belongs to this retained Contacts evaluation, not
      // the camera's current position. Keep the accessor with its row owners.
      distanceOf: (row) => distanceKm.get(row),
      layerKeys: wanted,
      coverage,
      unanswered: [...(result?.unanswered || [])],
      presentation: {
        scopeLabel: answer.scopeLabel,
        display: answer.display,
        coverageScope: coverage.scope,
        coverageNote: coverage.note,
        centeredOn: answer.window.centeredOn,
        window: answer.window,
      },
    },
  };
}

/**
 * Radius within which a requested centre counts as the Contacts subject's own
 * position. Generous enough to absorb the fix-vs-display offset between what
 * the model read off a card and where the contact is now, tight enough that a
 * neighbouring landmark is never mistaken for the subject.
 */
const SUBJECT_CENTER_TOLERANCE_KM = 1;

/**
 * Is this requested centre the Contacts subject's own position?
 *
 * Measured as true ground distance. A lat/lon delta box was wrong in a way
 * that hid at the equator and widened toward it: a degree of longitude is
 * ~111 km at the equator and ~78 km at 45°, so a fixed 0.01° box spans a
 * different real distance at every latitude, and its diagonal admitted centres
 * ~1.5 km away — far enough to be a different place, close enough to slip
 * through and get answered as the subject's window.
 * @param {{lat: number, lon: number}} center Requested centre.
 * @param {{x: number, y: number, z: number}} subjectPosition Subject's
 *   world position, ECEF.
 * @returns {boolean} True when the two are the same place.
 */
function centerMatchesSubject(center, subjectPosition) {
  if (!Number.isFinite(center?.lat) || !Number.isFinite(center?.lon))
    return false;
  const at = toLonLatH(subjectPosition);
  if (!at) return false;
  const subjectLat = at.lat;
  const subjectLon = at.lon;
  return (
    greatCircleKm(
      { lat: subjectLat, lon: subjectLon },
      { lat: center.lat, lon: center.lon },
    ) <= SUBJECT_CENTER_TOLERANCE_KM
  );
}

function shouldScanVisibleEntities(cameraHeightM) {
  return cameraHeightM <= 100000;
}

function selectedEntityContext(dataManager) {
  const record = getSelectedEntityContext({ dataManager });
  if (!record) return null;
  return summarizeContextRecord(record, { includeProperties: true });
}

function visibleEntityContexts(
  viewer,
  dataManager,
  { layerId = null, limit = 5, target = null } = {},
) {
  const nearbyRecords = [];
  const canvas = canvasOf(viewer);
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  const centerX = width / 2;
  const centerY = height / 2;
  const targetLat = target ? toDegrees(target.latitude) : null;
  const targetLon = target ? toDegrees(target.longitude) : null;
  const store = getContextStore();
  const enabledLayerIds = new Set(
    dataManager
      .getAll()
      .filter((layer) => layer.enabled)
      .map((layer) => layer.id),
  );

  for (const record of store.entities.values()) {
    if (layerId && record.layerId !== layerId) continue;
    if (record.layerId && !enabledLayerIds.has(record.layerId)) continue;
    // Hidden from the map (its carrier or its source not shown).
    if (!isContextRecordActive(record)) continue;
    if (!Number.isFinite(record.latitude) || !Number.isFinite(record.longitude))
      continue;
    insertNearestRecord(
      nearbyRecords,
      {
        record,
        distanceScore: target
          ? approximateCoordinateDistanceSq(
              targetLat,
              targetLon,
              record.latitude,
              record.longitude,
            )
          : 0,
      },
      VISIBLE_ENTITY_SHORTLIST,
    );
  }

  const candidates = [];
  const query = findQuery(viewer);
  for (const { record } of nearbyRecords) {
    const position = record.targetPosition;
    if (!position || !query) continue;
    const screen = query.project(position);
    if (
      !screen ||
      screen.x < 0 ||
      screen.y < 0 ||
      screen.x > width ||
      screen.y > height
    )
      continue;
    const dx = screen.x - centerX;
    const dy = screen.y - centerY;
    candidates.push({
      summary: summarizeContextRecord(record, { includeProperties: true }),
      distancePx: Math.sqrt(dx * dx + dy * dy),
    });
  }

  return candidates
    .sort((a, b) => a.distancePx - b.distancePx)
    .slice(0, limit)
    .map((item) => item.summary);
}

/** Aircraft an in-view answer lists, and how far from the camera they are looked for. */
const IN_VIEW_AIRCRAFT = 3;
const IN_VIEW_AIRCRAFT_KM = 300;
/** The types a feed gives airport vehicles and ground stations, and their emitter categories. */
const GROUND_TYPES = new Set(['ZVEH', 'GRND', 'TWR', 'GND']);
const GROUND_CATEGORY = /^(C[1-5]|1[6-9]|20)$/i;

/** Whether a Flights record is an airport vehicle or a transmitter, not an aircraft. */
const isGroundContact = (row) =>
  row.transmitter === true ||
  Boolean(row.stationType) ||
  GROUND_TYPES.has(String(row.typeCode ?? '').toUpperCase()) ||
  GROUND_CATEGORY.test(String(row.category ?? ''));

/**
 * The aircraft on screen nearest its middle, first the nearest: what "this
 * plane" means when none is selected or pointed at. The scan of visible
 * entities holds no aircraft. Empty from as high as that scan is skipped.
 */
function aircraftInView(viewer, dataManager) {
  const query = findQuery(viewer);
  const camera = cameraOf(viewer).pose();
  if (!query || !shouldScanVisibleEntities(camera.height)) return [];
  const canvas = canvasOf(viewer);
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  // Not the point looked at: a view tilted up to an aircraft may have none.
  const center = { lat: camera.lat, lon: camera.lon };
  const nearest = new Map();
  for (const layerId of AIRCRAFT_LAYERS) {
    if (!dataManager.isEnabled?.(layerId)) continue;
    const module = dataManager.layers?.get(layerId)?.module;
    for (const row of module?.getAnalystRecords?.(ANALYST_RECORD_CAP) || []) {
      if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon)) continue;
      if (isGroundContact(row)) continue;
      if (greatCircleKm(center, row) > IN_VIEW_AIRCRAFT_KM) continue;
      const screen = query.project(
        fromDegrees(row.lon, row.lat, Number(row.altitudeM) || 0),
      );
      if (
        !screen ||
        screen.x < 0 ||
        screen.y < 0 ||
        screen.x > width ||
        screen.y > height
      )
        continue;
      const distancePx = Math.hypot(
        screen.x - width / 2,
        screen.y - height / 2,
      );
      const id = String(row.icao24 ?? row.id);
      // One in both feeds is listed once.
      if (!(nearest.get(id)?.distancePx <= distancePx))
        nearest.set(id, { layerId, id, label: row.callsign, distancePx });
    }
  }
  return [...nearest.values()]
    .sort((a, b) => a.distancePx - b.distancePx)
    .slice(0, IN_VIEW_AIRCRAFT)
    .map((item) => describeTargetEntity(dataManager, item))
    .filter(Boolean);
}

/** `aircraftInView` as an answer's fields; none without an aircraft. */
function aircraftInViewFields(viewer, dataManager) {
  const aircraft = aircraftInView(viewer, dataManager);
  return aircraft.length
    ? {
        aircraft,
        aircraftNote:
          'Nearest the middle of the screen first. "This plane" with none selected is the first: name it and say it is the one nearest the middle.',
      }
    : {};
}

function insertNearestRecord(records, candidate, limit) {
  if (records.length < limit) {
    records.push(candidate);
    records.sort((a, b) => a.distanceScore - b.distanceScore);
    return;
  }
  if (candidate.distanceScore >= records[records.length - 1].distanceScore)
    return;

  let low = 0;
  let high = records.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (records[middle].distanceScore <= candidate.distanceScore)
      low = middle + 1;
    else high = middle;
  }
  records.splice(low, 0, candidate);
  records.pop();
}

async function getSceneContext(
  viewer,
  styleManager,
  dataManager,
  viewTarget = null,
  service,
) {
  const cartographic = cameraOf(viewer).pose();
  const basemap = await getBasemapContext(viewer, viewTarget, service);
  const enabledLayers = dataManager
    .getAll()
    .filter((layer) => layer.enabled)
    .map((layer) => ({
      id: layer.id,
      name: layer.name,
      count: layerItemCount(layer.stats),
      source: layer.source,
    }));
  return {
    camera: {
      latitude: Number(cartographic.lat.toFixed(6)),
      longitude: Number(cartographic.lon.toFixed(6)),
      heightM: Math.round(cartographic.height),
    },
    basemap,
    style: styleManager.activeStyle || 'normal',
    enabledLayers,
  };
}

async function getBasemapContext(viewer, viewTarget = null, service) {
  const { reverseGeocodeCache, nearbyPlacesCache } = cachesFor(service);
  const target = viewTarget;
  const samples = sampleViewportCartographics(viewer);
  const cameraHeightM = cameraOf(viewer).pose().height;
  const viewScale = classifyViewScale(cameraHeightM);
  const cachedViewportPlaces = viewportPlacesFromCache(
    samples,
    cameraHeightM,
    service,
  );
  const viewportPlacesPromise = cachedViewportPlaces
    ? Promise.resolve(cachedViewportPlaces)
    : reverseGeocodeViewportSamples(samples, cameraHeightM, service);
  if (!target) {
    const viewportPlaces = await within(
      viewportPlacesPromise,
      BASEMAP_CONTEXT_WAIT_MS,
      cachedViewportPlaces,
      window,
    );
    return {
      source: 'Google Photorealistic 3D Tiles / Cesium basemap',
      hasGoogle3DTiles: Boolean(window.__godsEyeView?.tileset),
      viewScale,
      viewportSamples: samples,
      viewportPlaces,
      target: null,
      place: null,
    };
  }

  const latitude = Number(toDegrees(target.latitude).toFixed(6));
  const longitude = Number(toDegrees(target.longitude).toFixed(6));
  const knownLandmarks = nearbyKnownLandmarks(
    latitude,
    longitude,
    cameraHeightM,
  );
  const fallbackPlace = coarseBasemapPlace(viewScale, latitude, longitude);
  const cachedPlace = shouldReverseGeocode(cameraHeightM)
    ? reverseGeocodeCache.get(
        reverseGeocodeKey(latitude, longitude, service),
      ) || null
    : null;
  const nearbyCacheKey = nearbyPlacesCacheKey(
    latitude,
    longitude,
    cameraHeightM,
    service,
  );
  const cachedNearbyPlaces =
    shouldFetchNearbyPlaces(cameraHeightM) &&
    nearbyPlacesCache.has(nearbyCacheKey)
      ? nearbyPlacesCache.get(nearbyCacheKey)
      : null;
  const placePromise =
    shouldReverseGeocode(cameraHeightM) && !cachedPlace
      ? reverseGeocode(latitude, longitude, service)
      : Promise.resolve(cachedPlace);
  const nearbyPlacesPromise =
    shouldFetchNearbyPlaces(cameraHeightM) && !cachedNearbyPlaces
      ? fetchNearbyPlaces(latitude, longitude, cameraHeightM, service)
      : Promise.resolve(cachedNearbyPlaces);
  const [viewportPlaces, resolvedPlace, resolvedNearbyPlaces] =
    await Promise.all([
      within(
        viewportPlacesPromise,
        BASEMAP_CONTEXT_WAIT_MS,
        cachedViewportPlaces,
        window,
      ),
      within(placePromise, BASEMAP_CONTEXT_WAIT_MS, cachedPlace, window),
      within(
        nearbyPlacesPromise,
        BASEMAP_CONTEXT_WAIT_MS,
        cachedNearbyPlaces,
        window,
      ),
    ]);
  const place = resolvedPlace || fallbackPlace;
  const nearbyPlaces = resolvedNearbyPlaces || [];
  return {
    source: 'Google Photorealistic 3D Tiles / Cesium basemap',
    hasGoogle3DTiles: Boolean(window.__godsEyeView?.tileset),
    viewScale,
    viewportSamples: samples,
    viewportPlaces,
    target: {
      latitude,
      longitude,
      heightM: Math.round(target.height || 0),
    },
    knownLandmarks,
    nearbyPlaces,
    place,
  };
}

function classifyViewScale(cameraHeightM) {
  if (cameraHeightM > 12000000) return 'global';
  if (cameraHeightM > 3000000) return 'continental';
  if (cameraHeightM > 750000) return 'regional';
  if (cameraHeightM > 100000) return 'metro';
  if (cameraHeightM > 10000) return 'city';
  return 'local';
}

function shouldReverseGeocode(cameraHeightM) {
  return cameraHeightM <= 750000;
}

function shouldReverseGeocodeViewport(cameraHeightM) {
  return cameraHeightM <= 3000000;
}

function shouldFetchNearbyPlaces(cameraHeightM) {
  return cameraHeightM <= 25000;
}

function nearbyKnownLandmarks(latitude, longitude, cameraHeightM) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const maxDistanceKm =
    cameraHeightM <= 5000
      ? 2
      : cameraHeightM <= 50000
        ? 10
        : cameraHeightM <= 250000
          ? 35
          : 0;
  if (maxDistanceKm <= 0) return [];

  const matches = [];
  for (const [cityId, city] of Object.entries(CITY_POIS)) {
    for (let poiIndex = 0; poiIndex < city.pois.length; poiIndex++) {
      const poi = city.pois[poiIndex];
      const distanceKm = greatCircleKm({ lat: latitude, lon: longitude }, poi);
      if (distanceKm > maxDistanceKm) continue;
      matches.push({
        name: poi.name,
        cityId,
        city: city.name,
        latitude: poi.lat,
        longitude: poi.lon,
        distanceKm: Number(distanceKm.toFixed(3)),
      });
    }
  }
  return matches.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 5);
}

function coarseBasemapPlace(viewScale, latitude, longitude) {
  if (viewScale === 'global') {
    return {
      formattedAddress: 'Global Earth view',
      locality: null,
      region: null,
      country: null,
      precision: 'global',
      note: 'Camera is too far out for a precise street or city label; do not infer a local place from the center point.',
    };
  }
  return {
    formattedAddress: `${viewScale[0].toUpperCase()}${viewScale.slice(1)} basemap view centered near ${latitude.toFixed(2)}, ${longitude.toFixed(2)}`,
    locality: null,
    region: null,
    country: null,
    precision: viewScale,
    note: 'Camera altitude is high, so this is approximate basemap context rather than a precise address.',
  };
}

function getViewTargetCartographic(viewer, camera = cameraOf(viewer)) {
  const signature = cameraViewSignature(camera);
  const cached = viewTargetCache.get(viewer);
  if (
    cached?.signature === signature &&
    performance.now() - cached.cachedAt < 2500
  ) {
    return cached.target;
  }
  const position = getViewTargetCartesian(viewer);
  // A point too near the ellipsoid center has no geodetic position: the same
  // "no target" null the callers already handle for a missed pick.
  const carto = position ? toCartographicRadians(position) : null;
  const target = carto
    ? { longitude: carto.lon, latitude: carto.lat, height: carto.height }
    : null;
  viewTargetCache.set(viewer, {
    signature,
    target,
    cachedAt: performance.now(),
  });
  return target;
}

function cameraViewSignature(camera) {
  const pose = camera.pose();
  return [
    pose.lat.toFixed(5),
    pose.lon.toFixed(5),
    Math.round(pose.height / 2),
    pose.heading.toFixed(3),
    pose.pitch.toFixed(3),
  ].join(':');
}

/**
 * World position under the center of the viewport, or null when the view has no
 * target. Each stage of the cascade is validated before it is accepted: a depth
 * pick over empty sky can return a NaN or center-of-the-earth Cartesian, and
 * converting one of those throws deep inside the maths. A degenerate pick is a
 * MISSED pick, so it falls through to the next stage rather than poisoning
 * every caller downstream.
 */
function getViewTargetCartesian(viewer) {
  const query = findQuery(viewer);
  if (!query) return null;
  const canvas = canvasOf(viewer);
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  const x = width / 2;
  const y = height / 2;
  let position = null;

  // Depth under the pointer, where the renderer can read it.
  try {
    position = query.pickPosition(x, y);
  } catch {
    position = null;
  }

  if (!isPickedWorldPosition(position)) {
    try {
      position = query.pickEllipsoid(x, y);
    } catch {
      position = null;
    }
  }

  if (!isPickedWorldPosition(position)) {
    try {
      position = query.pickGlobe(query.pickRay(x, y));
    } catch {
      position = null;
    }
  }

  return isPickedWorldPosition(position) ? position : null;
}

function sampleViewportCartographics(viewer) {
  const canvas = canvasOf(viewer);
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  if (!width || !height) return [];

  const points = [
    [0.5, 0.5],
    [0.25, 0.35],
    [0.75, 0.35],
    [0.25, 0.65],
    [0.75, 0.65],
    [0.5, 0.25],
    [0.5, 0.75],
  ];

  const query = findQuery(viewer);
  if (!query) return [];
  const samples = [];
  for (const [x, y] of points) {
    const cartesian = query.pickEllipsoid(width * x, height * y);
    if (!isPickedWorldPosition(cartesian)) continue;
    const at = toLonLatH(cartesian);
    if (!at) continue;
    samples.push({
      latitude: Number(at.lat.toFixed(4)),
      longitude: Number(at.lon.toFixed(4)),
    });
  }
  return samples;
}

async function reverseGeocode(latitude, longitude, service) {
  const { reverseGeocodeCache, reverseGeocodeInFlight } = cachesFor(service);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const key = reverseGeocodeKey(latitude, longitude, service);
  if (reverseGeocodeCache.has(key)) return reverseGeocodeCache.get(key);
  if (reverseGeocodeInFlight.has(key)) return reverseGeocodeInFlight.get(key);

  const request = (async () => {
    try {
      const place =
        (await service.reverseGeocode?.(latitude, longitude)) || null;
      if (place) {
        reverseGeocodeCache.set(key, place);
        if (reverseGeocodeCache.size > 256)
          reverseGeocodeCache.delete(reverseGeocodeCache.keys().next().value);
      }
      return place;
    } catch {
      return null;
    } finally {
      reverseGeocodeInFlight.delete(key);
    }
  })();
  reverseGeocodeInFlight.set(key, request);
  return request;
}

async function reverseGeocodeViewportSamples(samples, cameraHeightM, service) {
  if (!shouldReverseGeocodeViewport(cameraHeightM) || !samples.length)
    return null;
  // At building scale, center geocoding plus Nearby Places is more precise and
  // avoids three redundant Google requests.
  if (cameraHeightM <= 10000) return null;
  const prioritySamples = [samples[0], samples[1], samples[2]].filter(Boolean);
  const places = (
    await Promise.all(
      prioritySamples.map(async (sample) => {
        const place = await reverseGeocode(
          sample.latitude,
          sample.longitude,
          service,
        );
        if (!place) return null;
        return {
          latitude: sample.latitude,
          longitude: sample.longitude,
          formattedAddress: place.formattedAddress,
          locality: place.locality,
          region: place.region,
          country: place.country,
          types: place.types,
          labels: place.labels,
          streetLabels: place.streetLabels,
        };
      }),
    )
  ).filter(Boolean);
  return summarizeViewportPlaces(places);
}

function viewportPlacesFromCache(samples, cameraHeightM, service) {
  const { reverseGeocodeCache } = cachesFor(service);
  if (
    !shouldReverseGeocodeViewport(cameraHeightM) ||
    cameraHeightM <= 10000 ||
    !samples.length
  )
    return null;
  const places = [samples[0], samples[1], samples[2]]
    .filter(Boolean)
    .flatMap((sample) => {
      const place = reverseGeocodeCache.get(
        reverseGeocodeKey(sample.latitude, sample.longitude, service),
      );
      if (!place) return [];
      return [
        {
          latitude: sample.latitude,
          longitude: sample.longitude,
          formattedAddress: place.formattedAddress,
          locality: place.locality,
          region: place.region,
          country: place.country,
          types: place.types,
          labels: place.labels,
          streetLabels: place.streetLabels,
        },
      ];
    });
  return summarizeViewportPlaces(places);
}

function summarizeViewportPlaces(places) {
  if (!places.length) return null;
  return {
    samples: places,
    dominantCountry: dominantValue(
      places.map((place) => place.country).filter(Boolean),
    ),
    dominantRegion: dominantValue(
      places.map((place) => place.region).filter(Boolean),
    ),
    dominantLocality: dominantValue(
      places.map((place) => place.locality).filter(Boolean),
    ),
    visibleLabels: uniqueStrings(
      places.flatMap((place) => place.labels || []),
    ).slice(0, 24),
    streetLabels: uniqueStrings(
      places.flatMap((place) => place.streetLabels || []),
    ).slice(0, 20),
  };
}

async function fetchNearbyPlaces(latitude, longitude, cameraHeightM, service) {
  const { nearbyPlacesCache, nearbyPlacesInFlight } = cachesFor(service);
  const radiusM = nearbyPlacesRadiusM(cameraHeightM);
  const cacheKey = nearbyPlacesCacheKey(
    latitude,
    longitude,
    cameraHeightM,
    service,
  );
  if (nearbyPlacesCache.has(cacheKey)) return nearbyPlacesCache.get(cacheKey);
  if (nearbyPlacesInFlight.has(cacheKey))
    return nearbyPlacesInFlight.get(cacheKey);

  const request = (async () => {
    try {
      const places = (
        (await service.nearby?.({ latitude, longitude, radiusM })) || []
      )
        .filter((place) => place?.name)
        .slice(0, 12);
      nearbyPlacesCache.set(cacheKey, places);
      if (nearbyPlacesCache.size > 256)
        nearbyPlacesCache.delete(nearbyPlacesCache.keys().next().value);
      return places;
    } catch {
      return [];
    } finally {
      nearbyPlacesInFlight.delete(cacheKey);
    }
  })();
  nearbyPlacesInFlight.set(cacheKey, request);
  return request;
}

function uniqueStrings(values) {
  return [
    ...new Set(values.map((value) => sanitizeLabel(value)).filter(Boolean)),
  ];
}

/**
 * Normalize a feed-sourced label (place/street/POI name from OSM, geocoding,
 * Google Places, etc.) before it enters the voice LLM's scene context.
 * Collapses newlines/control chars to single spaces and hard-caps length, so
 * crafted map data can't smuggle multi-line "instructions" into the prompt.
 * Defense-in-depth — these are reference labels, not commands.
 * @param {*} value - Raw label value.
 * @returns {string} Sanitized single-line label (max 120 chars).
 */
function sanitizeLabel(value) {
  return normalizeDisplayText(value, 120);
}

function cachePrecision(service) {
  return Number.isInteger(service?.cachePrecision)
    ? Math.max(3, Math.min(6, service.cachePrecision))
    : 4;
}

function reverseGeocodeKey(latitude, longitude, service) {
  return `${latitude.toFixed(cachePrecision(service))},${longitude.toFixed(cachePrecision(service))}`;
}

function nearbyPlacesCacheKey(latitude, longitude, cameraHeightM, service) {
  const radiusM = nearbyPlacesRadiusM(cameraHeightM);
  return `${latitude.toFixed(cachePrecision(service))},${longitude.toFixed(cachePrecision(service))},${radiusM}`;
}

function nearbyPlacesRadiusM(cameraHeightM) {
  if (cameraHeightM <= 1000) return 500;
  if (cameraHeightM <= 5000) return 2000;
  return 5000;
}

function approximateCoordinateDistanceSq(latA, lonA, latB, lonB) {
  const latDelta = latB - latA;
  const lonDelta = (lonB - lonA) * Math.cos(toRadians((latA + latB) / 2));
  return latDelta * latDelta + lonDelta * lonDelta;
}

function logSlowContext(startedAt, scope) {
  const durationMs = Math.round(performance.now() - startedAt);
  if (durationMs >= 500) {
    console.info(
      `[GEV Voice] ${scope} scene context completed in ${durationMs}ms`,
    );
  }
}

function dominantValue(values) {
  if (!values.length) return null;
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  const [value, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    value,
    count,
    confidence: Number((count / values.length).toFixed(2)),
  };
}

function summarizeContextRecord(record, { includeProperties = false } = {}) {
  return {
    id: String(record.id || ''),
    name:
      cleanText(record.label || record.properties?.name) ||
      layerTitle(record.layerId),
    layerId: record.layerId || null,
    layerName: record.layerName || layerTitle(record.layerId),
    source: record.source || null,
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
    properties: includeProperties
      ? compactProperties(record.properties || {})
      : undefined,
    active: isContextRecordActive(record),
  };
}

function compactProperties(props) {
  const preferredKeys = [
    'name',
    'operator',
    'owner',
    'brand',
    'addr:city',
    'addr:state',
    'country',
    'capacity',
    'output',
    'osm_id',
    'source',
  ];
  const flat = {
    ...props,
    ...(props.tags && typeof props.tags === 'object' ? props.tags : {}),
  };
  const result = {};
  for (const key of preferredKeys) {
    const value = cleanText(flat[key]);
    if (value) result[key] = value;
  }
  for (const [key, value] of Object.entries(flat)) {
    if (Object.keys(result).length >= 12) break;
    if (key === 'tags' || result[key] !== undefined) continue;
    const text = cleanText(value);
    if (text) result[key] = text;
  }
  return result;
}

function cleanText(value) {
  const text = normalizeDisplayText(value);
  return text === 'undefined' || text === 'null' ? '' : text;
}

function layerTitle(layerId) {
  if (layerId === 'local-datacenters') return 'Datacenter';
  if (layerId === 'local-dams') return 'Dam';
  if (layerId === 'telegeography-submarine-cables') return 'Submarine Cable';
  if (layerId === 'local-firms') return 'Active Fire';
  return layerId || 'Entity';
}

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

/**
 * Analyst query — spoken questions over data already on the client
 * ("how many flights over Texas?", "biggest fire near LA?", "which ships
 * are headed to Oakland?"). The ENGINE (analystEngine.js) does the query
 * logic; this wiring supplies live providers and compacts the result for
 * the voice payload. One engine per runner keeps follow-up memory
 * ("which of those is closest?") scoped to the session.
 */

/**
 * Most records one layer hands a single query. Above every loaded feed seen
 * so far (flights ~8k, vessels ~12k, a 24 h global FIRMS day ~160k), so
 * answers count the whole loaded set; a feed past it reports
 * returned/total/truncated rather than a silently short count.
 */
const ANALYST_RECORD_CAP = 250_000;
/** A voice-enabled layer is still filling its first poll for this long. */
const ANALYST_WARMUP_MS = 45_000;

function layerIsWarming(enabledAt, layerKey) {
  const at = enabledAt.get(layerKey);
  return Boolean(at && Date.now() - at < ANALYST_WARMUP_MS);
}

function analystProviders(
  viewer,
  dataManager,
  {
    floorServices,
    recordLimitByLayer = null,
    placeSearch = unavailablePlaceSearch,
    resolveRegionRing = (name) =>
      defaultAnnotationResolver.resolveRegionRingForQuery(
        name,
        undefined,
        placeSearch,
      ),
    isWarming = () => false,
    resolveAreaScope = null,
  } = {},
) {
  // Per-layer truncation seen by the last getRecords call.
  const truncatedBy = new Map();
  return {
    now: () => worldClock.now(),
    getRecords(layerKey) {
      truncatedBy.delete(layerKey);
      const layer = dataManager.layers.get(layerKey);
      if (!layer || !dataManager.isEnabled(layerKey)) return [];
      const mod = layer.module;
      if (typeof mod?.getAnalystRecords !== 'function') return [];
      const requestedLimit = recordLimitByLayer?.[layerKey];
      const cap = Number.isFinite(requestedLimit)
        ? requestedLimit
        : ANALYST_RECORD_CAP;
      // One past the cap proves whether anything was left out.
      // A layer with its own area positions gives its query records.
      const read =
        typeof mod.getAnalystQueryRecords === 'function'
          ? mod.getAnalystQueryRecords
          : mod.getAnalystRecords;
      const rows = read.call(mod, Math.min(cap + 1, 2 ** 31)) || [];
      if (rows.length > cap) {
        truncatedBy.set(layerKey, true);
        return rows.slice(0, cap);
      }
      return rows;
    },
    getLayerSnapshot(layerKey) {
      const row = dataManager.getAll?.().find((layer) => layer.id === layerKey);
      if (row) return layerSnapshot(row);
      const module = dataManager.layers?.get(layerKey)?.module;
      return layerSnapshot({
        id: layerKey,
        enabled: dataManager.isEnabled?.(layerKey),
        stats: module?.getStats?.() || {},
      });
    },
    getRecordCoverage(layerKey, rows) {
      if (!truncatedBy.get(layerKey)) return { total: rows.length };
      const loaded = dataManager.layers
        .get(layerKey)
        ?.module?.getStats?.().count;
      return {
        total: Number.isFinite(loaded) && loaded > rows.length ? loaded : null,
        truncated: true,
      };
    },
    /** Loaded records the layer's own filter leaves off the map and out of its records. */
    getHiddenCount(layerKey) {
      const { count, total } =
        dataManager.layers.get(layerKey)?.module?.getStats?.() || {};
      return total > count ? total - count : 0;
    },
    /** The record fields a layer's source declares, or null for every manifest field. */
    getRecordFields(layerKey) {
      return (
        dataManager.layers.get(layerKey)?.module?.getAnalystFields?.() ?? null
      );
    },
    /** The moment a layer's records show when it is not now (a past snapshot), else null. */
    getRecordsAt(layerKey) {
      if (!dataManager.isEnabled(layerKey)) return null;
      const at = dataManager.layers
        .get(layerKey)
        ?.module?.getAnalystRecordsAt?.();
      return Number.isFinite(at) ? at : null;
    },
    isWarming,
    /**
     * The layer's time coverage when the world clock is away from live and
     * `atMs` (the time the query judges at; the clock's now by default) is
     * outside it, else null (live, coverage not known, or the time inside).
     * @returns {{start: number, end: number|null}|null}
     */
    getTimeOutsideCoverage(layerKey, atMs = worldClock.now()) {
      if (worldClock.isLive() || !dataManager.isEnabled?.(layerKey))
        return null;
      const stats = dataManager.layers?.get?.(layerKey)?.module?.getStats?.();
      return timeOutsideCoverage(stats, atMs);
    },
    /**
     * Whether the layer's read at the world clock's time failed (away from
     * live): what it still holds is from before, not of that time.
     * @returns {boolean}
     */
    getTimeReadFailed(layerKey) {
      if (worldClock.isLive() || !dataManager.isEnabled?.(layerKey))
        return false;
      return timedReadFailed(
        dataManager.layers?.get?.(layerKey)?.module?.getStats?.(),
      );
    },
    /** The layer's own status text for an empty result, e.g. "Fly below 400 km". */
    getEmptyNote(layerKey) {
      const stats =
        dataManager.layers.get(layerKey)?.module?.getStats?.() || {};
      const note = [stats.coverage, stats.statusMessage].find(
        (value) => typeof value === 'string' && value.trim(),
      );
      return note ? note.trim() : null;
    },
    resolveRegionRing,
    ...(resolveAreaScope ? { resolveAreaScope } : {}),
    /**
     * The active Contacts subject, when there is one — the centre the operator
     * is reasoning about while Contacts is up. Null whenever Contacts is off,
     * so view-centred behaviour is unchanged outside it.
     * @returns {{lat: number, lon: number, label: string|null}|null} Subject centre.
     */
    getContextSubject() {
      const snapshot = dataManager?.layers
        ?.get('military-awareness')
        ?.module?.getContextSnapshot?.();
      const subject = snapshot?.subject;
      if (!subject?.position) return null;
      const at = toLonLatH(subject.position);
      if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lon))
        return null;
      return {
        lat: at.lat,
        lon: at.lon,
        label: subject.label || subject.id || null,
      };
    },
    getViewContext({ signal = null } = {}) {
      const pose = findCamera(viewer)?.pose?.();
      if (!pose) return null;
      const altKm = pose.height / 1000;
      // Fall back to a labelled radius when the camera has no usable frame.
      const viewRadiusKm = Math.max(25, Math.min(2500, altKm * 1.6));
      return {
        lat: pose.lat,
        lon: pose.lon,
        viewRadiusKm,
        get frame() {
          // The ground can take seconds to load, and moving records are tested
          // where they are drawn when it has: read the camera each time.
          const frameOn = (groundAt) =>
            viewFrameOf(findCamera(viewer)?.pose?.(), groundAt);
          return loadViewGround(viewer, frameOn, floorServices, signal).then(
            (waitedM) =>
              frameOn((at) =>
                viewGroundHeight(viewer, at, floorServices, waitedM),
              ),
          );
        },
      };
    },
  };
}

/** The camera's view rectangle as [west, south, east, north] degrees, or null. */
function cameraViewBox(viewer) {
  const rect = findCamera(viewer)?.viewRectangle?.();
  if (!rect) return null;
  return [rect.west, rect.south, rect.east, rect.north];
}

/** Whether a [west, south, east, north] box covers every longitude and latitude. */
function spansWholeGlobe([west, south, east, north]) {
  return east - west >= 359.999 && north - south >= 179.999;
}

/** Identity fields every compact analyst item keeps when present. */
const ANALYST_IDENTITY_FIELDS = Object.freeze([
  'icao24',
  'vesselId',
  'mmsi',
  'registration',
  'label',
  'callsign',
  'name',
  'noradId',
]);

/**
 * Keys that identify an analyst record. The referent registry, track_entity,
 * locateLayerEntity and follow-up filters match on them, so they skip
 * display-text normalization.
 */
const ANALYST_CANONICAL_FIELDS = new Set([
  'layerKey',
  'id',
  'key',
  'icao24',
  'vesselId',
  'mmsi',
  'noradId',
  'registration',
  'callsign',
  'routeId',
]);

/**
 * Compact one analyst record for the voice payload: identity, position (so a
 * follow-up can fly to it), distance, and that layer's manifest fields. The layer's
 * `timeField` (on a layer without one, any time field) comes back as ISO `time`.
 * Other timestamps keep their own keys,
 * as ISO text except for numeric `lastContactAtMs`. The full record set
 * stays engine-side for follow-ups.
 *
 * `icao24`/`vesselId`/`mmsi` ride along because the tool instructions tell the model to
 * hand this result straight to track_entity, and `id` is a DISPLAY label
 * (callsign, else registration, else hex). A callsign-less contact therefore
 * handed track_entity a tail number the lookup could not resolve, and the
 * model burned the turn on retries (owner field session 2026-08-21, 23:48).
 * @param {object} r Engine record.
 * @returns {object} Compact item.
 */
function compactAnalystItem(r) {
  const compact = { layerKey: r.layerKey, id: r.id };
  const present = (value) => value !== null && value !== undefined;
  if (present(r.key)) compact.key = r.key;
  for (const key of ANALYST_IDENTITY_FIELDS)
    if (present(r[key])) compact[key] = r[key];
  if (Number.isFinite(r.lat) && Number.isFinite(r.lon)) {
    compact.lat = Math.round(r.lat * 1e4) / 1e4;
    compact.lon = Math.round(r.lon * 1e4) / 1e4;
  }
  if (present(r.distanceKm)) compact.distanceKm = r.distanceKm;
  const query = voiceLayer(r.layerKey)?.query;
  const fields = query?.fields || {};
  for (const [key, spec] of Object.entries(fields)) {
    if (!present(r[key]) || key in compact) continue;
    if (spec.type === 'time') {
      const ms = Number(r[key]);
      // A finite value can still be past Date's range, where toISOString throws.
      const time = new Date(ms);
      if (Number.isFinite(time.getTime())) {
        if (key === 'lastContactAtMs') compact.lastContactAtMs = ms;
        else if (key === (query.timeField ?? key))
          compact.time = time.toISOString();
        else compact[key] = time.toISOString();
      }
    } else compact[key] = r[key];
  }
  if (present(r.ageHours)) compact.ageHours = r.ageHours;
  // Canonical keys stay raw: bikeshare's id is the raw station name.
  for (const key of Object.keys(compact)) {
    if (typeof compact[key] === 'string' && !ANALYST_CANONICAL_FIELDS.has(key))
      compact[key] = normalizeDisplayText(compact[key]);
  }
  return compact;
}

/** Refusal fields the analyst engine owns and the model must receive. */
const ANALYST_REFUSAL_FIELDS = Object.freeze([
  'allowed',
  'field',
  'expected',
  'layers',
  'layerStatus',
  'cancelled',
  'needsClarification',
  'candidates',
  'query',
  'layersOutsideCoverage',
  'coverageNote',
]);

const VIEWPORT_COVERAGE_NOTE = 'the flights layer loads by viewport';

/** Resolve omitted follow-up scope from the engine's retained coverage. */
function effectiveAnalystScopeKind(args, coverage) {
  const explicit = String(args.scope?.kind || '').toLowerCase();
  if (explicit) return explicit;
  const retained = String(coverage?.scope || '')
    .split(':', 1)[0]
    .toLowerCase();
  if (retained === 'window') return 'radius';
  if (['anywhere', 'radius', 'region', 'view'].includes(retained))
    return retained;
  return args.followUp ? 'anywhere' : 'view';
}

/** Scope kinds that count inside an outline, which may lie outside the view. */
const AREA_SCOPE_KINDS = new Set(['region', 'area', 'drawn', 'annotation']);

/**
 * Whether what Flights loaded reaches over a whole outline, wherever the
 * view is: its snapshot is worldwide, as the live feed's is, or the circle
 * its regional fallback loaded (`loadedCountArea`) holds the whole outline.
 * False when the snapshot's coverage is not known, or when it is regional and
 * the outline is not known (a follow-up that keeps its area has none:
 * `rememberedFlightsLoad`).
 * @param {object|undefined} stats The layer's getStats, as the count was made.
 * @param {object|null} outline The scope the engine resolved.
 * @returns {boolean}
 */
function flightsCoverOutline(stats, outline) {
  const area = stats?.loadedCountArea;
  if (area === null) return true;
  if (!area) return /^worldwide\b/i.test(stats?.coverage || '');
  const target = extractTargetFromRegion(outline);
  return target !== null && areaCoversTarget(area, target);
}

/**
 * Whether a layer's count in this scope holds only what its viewport loaded:
 * a radius or view count, or an area one for a layer that says so, unless
 * Flights' load covers the area (`flightsCover`).
 */
function isViewportLimited(layerKey, scopeKind, flightsCover = false) {
  const query = voiceLayer(layerKey)?.query;
  if (!query?.viewportLoaded) return false;
  if (scopeKind === 'radius' || scopeKind === 'view') return true;
  if (layerKey === 'flights' && flightsCover) return false;
  return query.viewportAreas === true && AREA_SCOPE_KINDS.has(scopeKind);
}

/** Add the viewport qualification without replacing retained provenance. */
function withViewportCoverageNote(coverage, scopeKind, flightsCover) {
  if (!coverage) return coverage;
  const current = typeof coverage.note === 'string' ? coverage.note : '';
  const notes = new Set();
  for (const { layerKey } of coverage.layersQueried || []) {
    if (isViewportLimited(layerKey, scopeKind, flightsCover)) {
      const note =
        voiceLayer(layerKey).query.viewportNote || VIEWPORT_COVERAGE_NOTE;
      if (!current.includes(note)) notes.add(note);
    }
  }
  return notes.size
    ? { ...coverage, note: [current, ...notes].filter(Boolean).join('; ') }
    : coverage;
}

/** Whether this query counts records from a viewport-loaded layer. */
function isViewportScopedAnalystResult(args, coverage, flightsCover) {
  const scopeKind = effectiveAnalystScopeKind(args, coverage);
  return (coverage?.layersQueried || []).some((layer) =>
    isViewportLimited(layer.layerKey, scopeKind, flightsCover),
  );
}

/**
 * What the answer each engine remembers counted from Flights: the layer's
 * stats then, and whether that load covered the scope. A follow-up counts
 * those records, not what has loaded since.
 */
const rememberedFlightsLoad = new WeakMap();

async function runAnalystQuery(
  analystEngine,
  dataManager,
  args = {},
  _layerEnabledAt,
  isCurrent = () => true,
  signal = null,
  { spotlightMode = null, showMode = null, extraUnanswered = [] } = {},
) {
  const effectiveSpotlightMode =
    spotlightMode !== undefined && spotlightMode !== null
      ? spotlightMode
      : args.show && ANALYST_SHOW_TO_SPOTLIGHT_MODE[args.show]
        ? ANALYST_SHOW_TO_SPOTLIGHT_MODE[args.show]
        : args.spotlight === true && showMode !== 'list'
          ? 'spotlight'
          : null;
  let entityWindow = null;
  let executionMeta = null;
  // Read with the records: resolving the outline takes time, and a poll that
  // lands meanwhile may cover another area. A follow-up's records came with
  // the load remembered for them.
  const remembered = args.followUp
    ? rememberedFlightsLoad.get(analystEngine)
    : null;
  const flightsStats = remembered
    ? remembered.stats
    : dataManager.layers?.get?.('flights')?.module?.getStats?.();
  const result = await analystEngine.query(
    {
      layers: Array.isArray(args.layers) ? args.layers : undefined,
      scope: args.scope,
      filters: Array.isArray(args.filters) ? args.filters : [],
      sortBy: args.sortBy || null,
      sortDir: args.sortDir,
      limit: args.limit,
      followUp: Boolean(args.followUp),
    },
    {
      signal,
      isCurrent,
      beforeCommit: async (candidate, details = null) => {
        executionMeta = details;
        const projected = await aircraftProximityWindowForQuery(
          dataManager,
          args,
          candidate,
          isCurrent,
        );
        if (
          projected?.answer &&
          projected?.memory &&
          isViewportScopedAnalystResult(args, projected.answer.coverage)
        ) {
          const coverage = withViewportCoverageNote(
            projected.answer.coverage,
            effectiveAnalystScopeKind(args, projected.answer.coverage),
          );
          projected.answer.coverage = coverage;
          projected.memory.coverage = coverage;
        }
        entityWindow = projected?.answer || null;
        const extraEntries = (
          Array.isArray(extraUnanswered) ? extraUnanswered.filter(Boolean) : []
        ).map(unansweredLayerEntry);
        const unansweredExtra = extraEntries.map(({ layerKey }) => layerKey);
        if (unansweredExtra.length) {
          const baseMemory = projected?.memory || {};
          const mergedUnanswered = [
            ...new Set([
              ...(baseMemory.unanswered || candidate.unanswered || []),
              ...unansweredExtra,
            ]),
          ];
          const baseCoverage = baseMemory.coverage || candidate.coverage || {};
          const existingLayers = Array.isArray(baseCoverage.layersQueried)
            ? baseCoverage.layersQueried
            : [];
          const seen = new Set(existingLayers.map((l) => l.layerKey));
          const unseenEntries = extraEntries.filter(
            ({ layerKey }) => !seen.has(layerKey),
          );
          const mergedLayerKeys = [
            ...new Set([
              ...(baseMemory.layerKeys ||
                details?.normalizedSpec?.layers ||
                existingLayers.map((l) => l.layerKey)),
              ...unansweredExtra,
            ]),
          ];
          return {
            ...baseMemory,
            layerKeys: mergedLayerKeys,
            unanswered: mergedUnanswered,
            coverage: {
              ...baseCoverage,
              layersQueried: [...existingLayers, ...unseenEntries],
            },
          };
        }
        return projected?.memory || null;
      },
    },
  );
  if (!result.ok) {
    const refusal = {
      ok: false,
      action: 'analyst_query',
      code: result.code || null,
      error: result.error,
    };
    // The engine's semantic fields pass through unchanged: a clarification
    // keeps its candidates, a cancellation stays a cancellation.
    for (const key of ANALYST_REFUSAL_FIELDS)
      if (result[key] !== undefined) refusal[key] = result[key];
    if (result.coverage) refusal.coverage = result.coverage;
    return refusal;
  }
  const items = result.items.map(compactAnalystItem);
  // Warm-up honesty: a layer enabled seconds ago hasn't finished its first
  // poll (entity layers render one interval behind live BY DESIGN) — so a low
  // count is "still loading", not fact.
  // A layer that failed or has no data at the time is not loading.
  const warming = (result.coverage?.layersQueried || [])
    .filter(
      (l) =>
        l.status !== 'error' &&
        l.status !== 'outside_coverage' &&
        layerIsWarming(_layerEnabledAt, l.layerKey),
    )
    .map((l) => l.layerKey);
  if (warming.length) {
    const note = `${warming.join(', ')} just turned on — still loading, counts will rise`;
    result.display.caveat = result.display.caveat
      ? `${note}; ${result.display.caveat}`
      : note;
  }
  // A network still discovering the stations in view (the layer card's
  // "loading stations, n of m"): counts and rankings are a floor until done.
  const discovering = (result.coverage?.layersQueried || []).flatMap(
    ({ layerKey }) => {
      const stats = dataManager.layers?.get(layerKey)?.module?.getStats?.();
      return Array.isArray(stats?.discovery) ? stats.discovery : [];
    },
  );
  if (discovering.length) {
    const note = discovering
      .map(
        ({ network, checked, eligible }) =>
          `${network}: loading stations, ${checked.toLocaleString('en-US')} of ${eligible.toLocaleString('en-US')}`,
      )
      .join('; ');
    result.display.caveat = result.display.caveat
      ? `${note}; ${result.display.caveat}`
      : note;
  }
  // A radius/view count over a viewport-loaded layer counts what is LOADED, and
  // the flights layer reloads as the camera moves — so this number can sit well
  // under the Contacts cohort without either being wrong. Ships and air quality
  // say the same of their region and area counts, and Flights does when its
  // load does not cover the area.
  const scopeKind = effectiveAnalystScopeKind(args, result.coverage);
  // Narrowing a set that was whole leaves it whole.
  const flightsCover =
    remembered?.covered === true ||
    flightsCoverOutline(flightsStats, executionMeta?.resolvedScope);
  rememberedFlightsLoad.set(analystEngine, {
    stats: flightsStats,
    covered: flightsCover,
  });
  const viewportScoped = isViewportScopedAnalystResult(
    args,
    result.coverage,
    flightsCover,
  );
  if (viewportScoped && result.coverage) {
    // The engine's follow-up memory retains this same object, so update its
    // note in place after deriving the qualified copy.
    result.coverage.note = withViewportCoverageNote(
      result.coverage,
      scopeKind,
      flightsCover,
    ).note;
  }
  // ENTITY-CENTRED NEARBY: answered by the SAME engine that fills the Contacts
  // panel, so the spoken number and the panel readout for one centre cannot
  // differ. The generic record/scope engine still owns explicit regions and
  // arbitrary points — only "how many aircraft around <this contact>" is
  // unified, because that is the question the panel is already answering.
  if (entityWindow) {
    if (effectiveSpotlightMode && isCurrent()) {
      const spotlight = applyAnalystSpotlight(dataManager, args, entityWindow, {
        spotlightMode: effectiveSpotlightMode,
        resolvedScope: executionMeta?.resolvedScope || null,
        matched: executionMeta?.matched || null,
        normalizedFilters: executionMeta?.normalizedSpec?.filters || null,
      });
      return { ...entityWindow, spotlight };
    }
    return entityWindow;
  }

  // An aircraft layer with no data at the time, or whose read failed, has
  // none in this answer: the Contacts window's retained count still holds
  // its aircraft, so it is not offered as the answer then.
  const aircraftLayer = (key) => key === 'flights' || key === 'military';
  const aircraftWithheld = [
    ...(result.coverage?.layersQueried || []),
    ...(Array.isArray(extraUnanswered)
      ? extraUnanswered.filter(Boolean)
      : []
    ).map(unansweredLayerEntry),
  ].some(
    ({ layerKey, status }) =>
      aircraftLayer(layerKey) &&
      (status === 'outside_coverage' || status === 'error'),
  );
  const contactsWindow = aircraftWithheld
    ? null
    : activeContactsWindow(dataManager);
  const aircraftQueried = (result.coverage?.layersQueried || []).some((l) =>
    aircraftLayer(l.layerKey),
  );
  const windowAircraft = Number.isFinite(contactsWindow?.aircraft)
    ? contactsWindow.aircraft
    : null;
  const proximityScoped = scopeKind === 'radius' || scopeKind === 'view';
  const countsReconciliation =
    contactsWindow &&
    aircraftQueried &&
    proximityScoped &&
    windowAircraft !== null
      ? `Contacts is ACTIVE: its window holds ${windowAircraft} aircraft within ` +
        `${contactsWindow.radiusKm} km of ${contactsWindow.centeredOn}, and that is the answer to a bare ` +
        `"how many aircraft are nearby". This query measured something else — ${result.count} ${result.scopeLabel}. ` +
        'Give this one only if the operator asked about that specific area, and name both scopes if you give both.'
      : null;
  const response = {
    ok: true,
    action: 'analyst_query',
    count: result.count,
    // False when a layer was capped or is still discovering: the count is a
    // floor ("at least").
    complete: result.complete !== false && !discovering.length,
    ...(result.partial
      ? { partial: true, unanswered: result.unanswered || [] }
      : {}),
    // Layers with no data at the world clock's time, and where theirs is.
    ...(result.layersOutsideCoverage
      ? {
          layersOutsideCoverage: result.layersOutsideCoverage,
          coverageNote: result.coverageNote,
        }
      : {}),
    ...(result.areaId ? { areaId: result.areaId } : {}),
    ...(result.areaKind ? { areaKind: result.areaKind } : {}),
    ...(result.centeredOn ? { centeredOn: result.centeredOn } : {}),
    ...(result.window ? { window: result.window } : {}),
    // Records left out because a filtered field has no value on them (most
    // live flights carry no route): the count excludes them, so it is not
    // "none". Drop that filter, or say the value is unknown.
    ...(result.unknownValues
      ? {
          unknownValues: result.unknownValues,
          unknownValuesNote: `Not counted: ${result.unknownValues.map(({ field, records }) => `${records} with no ${field}`).join(', ')}. They match the rest of the query; do not report the count as all there are. Answer without that filter, or say the value is unknown for them.`,
        }
      : {}),
    // Every count names its scope in words; a bare number is what made two
    // honest answers look like a contradiction.
    scopeLabel: result.scopeLabel,
    // More matched than listed; the count above is still complete.
    listed: items.length,
    items,
    summary: result.summary,
    // On-screen detail (scope, feed window, caveats); not for recital.
    display: result.display,
    coverage: result.coverage,
    feedProvenance: result.coverage?.feedProvenance || null,
    feedState: result.coverage?.feedProvenance?.overall || null,
    ...(contactsWindow && aircraftQueried
      ? {
          contactsWindow,
          contactsWindowCount: windowAircraft,
          contactsWindowSubject: contactsWindow.centeredOn || null,
        }
      : {}),
    ...(countsReconciliation ? { countsReconciliation } : {}),
  };
  // Nothing matched only because a filtered value is unknown (flights with
  // no route): an "only" chip would read 0 in area and hide every flight,
  // so nothing is painted and the model is told why.
  const unknownOnly = result.count === 0 && Boolean(result.unknownValues);
  if (effectiveSpotlightMode && unknownOnly) {
    response.spotlightSkipped =
      'Nothing was highlighted or hidden: no record matched, and the filtered value is unknown for the ones listed in unknownValues.';
  }
  if (effectiveSpotlightMode && !unknownOnly && isCurrent()) {
    const appliedSpotlight = applyAnalystSpotlight(
      dataManager,
      args,
      response,
      {
        spotlightMode: effectiveSpotlightMode,
        resolvedScope: executionMeta?.resolvedScope || null,
        matched: executionMeta?.matched || null,
        normalizedFilters: executionMeta?.normalizedSpec?.filters || null,
      },
    );
    response.spotlight = summarizeSpotlightForModel(
      appliedSpotlight,
      response.areaId || args?.scope?.areaId || null,
    );
  }
  return response;
}

const SPOTLIGHT_CLASS_WORDS = Object.freeze([
  ['business flights', 'bizjet'],
  ['business flight', 'bizjet'],
  ['business jets', 'bizjet'],
  ['business jet', 'bizjet'],
  ['private jets', 'bizjet'],
  ['private jet', 'bizjet'],
  ['executive jets', 'bizjet'],
  ['executive jet', 'bizjet'],
  ['corporate jets', 'bizjet'],
  ['corporate jet', 'bizjet'],
  ['fighter jets', 'fastjet'],
  ['fighter jet', 'fastjet'],
  ['fast jets', 'fastjet'],
  ['fast jet', 'fastjet'],
  ['widebodies', 'widebody'],
  ['widebody', 'widebody'],
  ['quadjets', 'quadjet'],
  ['quadjet', 'quadjet'],
  ['helicopters', 'helicopter'],
  ['helicopter', 'helicopter'],
  ['rotorcraft', 'helicopter'],
  ['choppers', 'helicopter'],
  ['chopper', 'helicopter'],
  ['turboprops', 'turboprop'],
  ['turboprop', 'turboprop'],
  ['fastjet', 'fastjet'],
  ['fighters', 'fastjet'],
  ['fighter', 'fastjet'],
  ['bizjets', 'bizjet'],
  ['bizjet', 'bizjet'],
  ['heavies', 'heavy'],
  ['heavy', 'heavy'],
  ['gliders', 'glider'],
  ['glider', 'glider'],
  ['drones', 'uav'],
  ['drone', 'uav'],
  ['uavs', 'uav'],
  ['uav', 'uav'],
]);

function inferSpotlightLayerFromQuery(query) {
  const lower = String(query || '').toLowerCase();
  if (/\bmilitary\b/.test(lower)) return 'military';
  if (/\b(?:ships?|vessels?|boats?|tankers?|cargo ships?)\b/.test(lower))
    return 'ais-live-vessels';
  if (/\b(?:satellites?|sats?)\b/.test(lower)) return 'satellites';
  if (/\b(?:earthquakes?|quakes?)\b/.test(lower)) return 'earthquakes';
  if (/\b(?:wildfires?|fires?)\b/.test(lower)) return 'local-firms';
  if (
    /\b(?:flights?|planes?|aircraft|jets?|airliners?|widebod(?:y|ies)|helicopters?|choppers?|rotorcraft|bizjets?|turboprops?|fighters?|drones?|uavs?)\b/.test(
      lower,
    ) ||
    resolveAirlinePrefixes(lower).length > 0
  ) {
    return 'flights';
  }
  return null;
}

function inferSpotlightAircraftClass(query) {
  const lower = String(query || '').toLowerCase();
  for (const [phrase, klass] of SPOTLIGHT_CLASS_WORDS) {
    if (new RegExp(`\\b${phrase}\\b`).test(lower)) return klass;
  }
  return null;
}

// Whole messages let each language place the target and inflect the layer noun.
const SPOTLIGHT_LABELS = {
  flights: [msg('Flights spotlight'), msg('{target} flights')],
  military: [
    msg('Military flights spotlight'),
    msg('{target} military flights'),
  ],
  'ais-live-vessels': [msg('Vessels spotlight'), msg('{target} vessels')],
  satellites: [msg('Satellites spotlight'), msg('{target} satellites')],
  earthquakes: [msg('Earthquakes spotlight'), msg('{target} earthquakes')],
  'local-firms': [msg('Fires spotlight'), msg('{target} fires')],
  firms: [msg('Fires spotlight'), msg('{target} fires')],
};

function generatedSpotlightLabel(layerKey, target, targetWords) {
  const [title, template] = Object.hasOwn(SPOTLIGHT_LABELS, layerKey)
    ? SPOTLIGHT_LABELS[layerKey]
    : [msg('Contacts spotlight'), msg('{target} contacts')];
  return target
    ? {
        label: englishText(template, { target }),
        labelWords: {
          text: template,
          values: { target: targetWords || target },
        },
      }
    : { label: title, labelWords: { text: title } };
}

function spotlightClassWords(value) {
  const key = value.toLowerCase();
  if (Object.hasOwn(AIRCRAFT_CLASS_LABELS, key))
    return {
      text: AIRCRAFT_CLASS_LABELS[key],
      ...(key === 'unknown' && { context: 'aircraft class' }),
    };
  if (Object.hasOwn(AIRCRAFT_CATEGORY_LABELS, key))
    return {
      text: AIRCRAFT_CATEGORY_LABELS[key],
      context: 'aircraft category',
    };
  switch (key) {
    case 'heavy':
      return { text: msg('Heavy aircraft') };
    case 'super':
      return { text: msg('Super-heavy aircraft') };
    case 'heli':
    case 'helis':
    case 'chopper':
    case 'choppers':
    case 'rotorcraft':
      return { text: AIRCRAFT_CLASS_LABELS.helicopter };
    case 'fighter':
    case 'fighters':
    case 'fighter jet':
    case 'fighter jets':
    case 'fast jet':
    case 'fast jets':
      return { text: AIRCRAFT_CLASS_LABELS.fastjet };
    case 'drone':
    case 'drones':
    case 'uavs':
      return { text: AIRCRAFT_CLASS_LABELS.uav };
    case 'business jet':
    case 'business jets':
    case 'business flight':
    case 'business flights':
    case 'private jet':
    case 'private jets':
    case 'executive jet':
    case 'executive jets':
    case 'corporate jet':
    case 'corporate jets':
      return { text: AIRCRAFT_CLASS_LABELS.bizjet };
    default:
      return null;
  }
}

function capitalizeLeading(text) {
  const s = String(text || '').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

const vesselCategoryWords = (english) => ({
  text: english,
  context: 'vessel category',
});

const STANDALONE_VESSEL_CATEGORIES = Object.freeze({
  tanker: { english: 'Tankers', words: vesselCategoryWords('Tankers') },
  tankers: { english: 'Tankers', words: vesselCategoryWords('Tankers') },
  'high-speed': {
    english: 'High-speed craft',
    words: { text: msg('High-speed craft') },
  },
  highspeed: {
    english: 'High-speed craft',
    words: { text: msg('High-speed craft') },
  },
  'high speed': {
    english: 'High-speed craft',
    words: { text: msg('High-speed craft') },
  },
});

const MILITARY_VESSEL_CATEGORY = Object.freeze({
  english: 'Military',
  words: { text: msg('Military') },
});

const QUALIFIED_VESSEL_CATEGORIES = Object.freeze({
  cargo: { english: 'Cargo', words: vesselCategoryWords('Cargo') },
  fishing: { english: 'Fishing', words: vesselCategoryWords('Fishing') },
  passenger: { english: 'Passenger', words: vesselCategoryWords('Passenger') },
  military: MILITARY_VESSEL_CATEGORY,
  naval: MILITARY_VESSEL_CATEGORY,
  navy: MILITARY_VESSEL_CATEGORY,
  warship: MILITARY_VESSEL_CATEGORY,
  warships: MILITARY_VESSEL_CATEGORY,
  patrol: MILITARY_VESSEL_CATEGORY,
  'coast guard': MILITARY_VESSEL_CATEGORY,
  pleasure: { english: 'Leisure', words: vesselCategoryWords('Leisure') },
  leisure: { english: 'Leisure', words: vesselCategoryWords('Leisure') },
  sailing: { english: 'Leisure', words: vesselCategoryWords('Leisure') },
  service: { english: 'Service', words: vesselCategoryWords('Service') },
  tug: { english: 'Service', words: vesselCategoryWords('Service') },
  tugs: { english: 'Service', words: vesselCategoryWords('Service') },
});

function isNegatedOp(op) {
  const norm = String(op || 'eq').toLowerCase();
  return norm === 'neq' || norm.startsWith('not');
}

function formatCompactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? '');
  return String(n);
}

/**
 * Collect numeric lower/upper/exact/excluded bounds for a field across an
 * analyst filter array and any explicit named bounds.
 */
function extractNumericBounds(filters, field, explicit = {}) {
  let min = explicit.min ?? null;
  let minEx = Boolean(explicit.minExclusive);
  let max = explicit.max ?? null;
  let maxEx = Boolean(explicit.maxExclusive);
  let eq = null;
  const neqs = [];
  for (const f of Array.isArray(filters) ? filters : []) {
    if (!f || f.field !== field) continue;
    const n = Number(f.value);
    if (!Number.isFinite(n)) continue;
    const op = String(f.op || 'eq').toLowerCase();
    if (op === 'eq') {
      eq = n;
    } else if (op === 'neq') {
      if (!neqs.includes(n)) neqs.push(n);
    } else if (op === 'gt' || op === 'gte') {
      if (min === null || n > min || (n === min && op === 'gt')) {
        min = n;
        minEx = op === 'gt';
      }
    } else if (op === 'lt' || op === 'lte') {
      if (max === null || n < max || (n === max && op === 'lt')) {
        max = n;
        maxEx = op === 'lt';
      }
    }
  }
  return { min, minEx, max, maxEx, eq, neqs };
}

function formatMagnitudeBounds(bounds) {
  const { min, minEx, max, maxEx, eq, neqs } = bounds;
  const parts = [];
  if (eq !== null) parts.push(`M${formatCompactNumber(eq)}`);
  else if (min !== null && max !== null) {
    const lo = `${minEx ? '>' : ''}M${formatCompactNumber(min)}`;
    const hi = `${maxEx ? '<' : ''}M${formatCompactNumber(max)}`;
    parts.push(`${lo}–${hi}`);
  } else if (min !== null) {
    parts.push(
      minEx ? `>M${formatCompactNumber(min)}` : `M${formatCompactNumber(min)}+`,
    );
  } else if (max !== null) {
    parts.push(`${maxEx ? '<' : '<='}M${formatCompactNumber(max)}`);
  }
  for (const excluded of neqs || []) {
    parts.push(`!=M${formatCompactNumber(excluded)}`);
  }
  return parts.join(', ');
}

function formatFrpBounds(bounds) {
  const { min, minEx, max, maxEx, eq, neqs } = bounds;
  const parts = [];
  if (eq !== null) parts.push(`${formatCompactNumber(eq)} MW`);
  else if (min !== null && max !== null) {
    const lo = `${minEx ? '>' : ''}${formatCompactNumber(min)}`;
    const hi = `${maxEx ? '<' : ''}${formatCompactNumber(max)}`;
    parts.push(`${lo}–${hi} MW`);
  } else if (min !== null) {
    parts.push(`${minEx ? '>' : '>='}${formatCompactNumber(min)} MW`);
  } else if (max !== null) {
    parts.push(`${maxEx ? '<' : '<='}${formatCompactNumber(max)} MW`);
  }
  for (const excluded of neqs || []) {
    parts.push(`!=${formatCompactNumber(excluded)} MW`);
  }
  return parts.join(', ');
}

const NUMERIC_FILTER_UNITS = Object.freeze({
  speedKts: 'kt',
  speedMps: 'm/s',
  altitudeM: 'm',
  lengthM: 'm',
  ageHours: 'h',
  depthKm: 'km',
});

const FILTER_OP_SYMBOLS = Object.freeze({
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  neq: '!=',
  not_in: '!=',
  not_contains: '!=',
});

function formatGenericFilter(filter) {
  if (!filter || filter.value === undefined || filter.value === null) return '';
  const op = String(filter.op || 'eq').toLowerCase();
  const sym = Object.hasOwn(FILTER_OP_SYMBOLS, op) ? FILTER_OP_SYMBOLS[op] : '';
  const isNumericValue =
    typeof filter.value !== 'boolean' &&
    String(filter.value).trim() !== '' &&
    Number.isFinite(Number(filter.value));
  if (Object.hasOwn(NUMERIC_FILTER_UNITS, filter.field) && isNumericValue) {
    const unit = NUMERIC_FILTER_UNITS[filter.field];
    return `${sym}${formatCompactNumber(Number(filter.value))} ${unit}`;
  }
  if (isNumericValue) {
    const field = String(filter.field || '').trim();
    const num = formatCompactNumber(Number(filter.value));
    const opSym = sym || '=';
    return field ? `${field} ${opSym}${num}` : `${opSym}${num}`;
  }
  if (sym) {
    const text = String(filter.value).trim();
    return text ? `${sym} ${text}` : '';
  }
  return capitalizeLeading(String(filter.value));
}

function formatVesselCategoryLabel(rawCategory) {
  const clean = String(rawCategory || '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (Object.hasOwn(STANDALONE_VESSEL_CATEGORIES, lower)) {
    const entry = STANDALONE_VESSEL_CATEGORIES[lower];
    return { label: entry.english, labelWords: entry.words };
  }
  if (Object.hasOwn(QUALIFIED_VESSEL_CATEGORIES, lower)) {
    const entry = QUALIFIED_VESSEL_CATEGORIES[lower];
    return generatedSpotlightLabel(
      'ais-live-vessels',
      entry.english,
      entry.words,
    );
  }
  if (/\b(?:vessels?|ships?|craft|tankers?|tugs?)\b/i.test(clean)) {
    return { label: capitalizeLeading(clean) };
  }
  return generatedSpotlightLabel('ais-live-vessels', capitalizeLeading(clean));
}

/**
 * Shared unit-aware Spotlight label formatter for both `analyst_query` and
 * `spotlight_entities`: preserves explicit labels, renders full numeric bounds
 * with operators and units (`Fires >100 MW`, `M4–M6 earthquakes`), preserves
 * negated/comparison operators, localizes via `labelWords`, and avoids
 * redundant vessel nouns (`Tankers`, never `tankers vessels`).
 */
function buildUnifiedSpotlightLabel({
  explicitLabel = '',
  layerKey = null,
  filters = [],
  operator = '',
  callsignPrefix = '',
  aircraftClass = '',
  vesselCategory = '',
  flag = '',
  minMagnitude = null,
  minMagnitudeExclusive = false,
  maxMagnitude = null,
  maxMagnitudeExclusive = false,
  minFrpMw = null,
  minFrpExclusive = false,
  maxFrpMw = null,
  maxFrpExclusive = false,
  query = '',
} = {}) {
  if (explicitLabel) return { label: explicitLabel };

  const filterList = Array.isArray(filters) ? filters : [];

  const operatorFilter = filterList.find(
    (f) =>
      f &&
      !isNegatedOp(f.op) &&
      (f.field === 'operator' || f.field === 'airline'),
  );
  const resolvedOperator =
    operator ||
    (operatorFilter ? String(operatorFilter.value || '').trim() : '');
  if (resolvedOperator) {
    const display =
      resolveAirlineName(resolvedOperator) ||
      capitalizeLeading(resolvedOperator);
    return generatedSpotlightLabel(layerKey || 'flights', display);
  }

  if (callsignPrefix) {
    return generatedSpotlightLabel(layerKey || 'flights', callsignPrefix);
  }

  const classFilter = filterList.find(
    (f) => f && !isNegatedOp(f.op) && f.field === 'aircraftClass',
  );
  const resolvedClass =
    aircraftClass ||
    (classFilter ? String(classFilter.value || '').trim() : '');
  if (resolvedClass) {
    return generatedSpotlightLabel(
      layerKey || 'flights',
      capitalizeLeading(resolvedClass),
      spotlightClassWords(resolvedClass),
    );
  }

  const vesselFilter = filterList.find(
    (f) => f && !isNegatedOp(f.op) && f.field === 'vesselCategory',
  );
  const resolvedVessel =
    vesselCategory ||
    (vesselFilter ? String(vesselFilter.value || '').trim() : '');
  if (resolvedVessel) {
    const formatted = formatVesselCategoryLabel(resolvedVessel);
    if (formatted) return formatted;
  }

  const magBounds = extractNumericBounds(filterList, 'magnitude', {
    min: minMagnitude,
    minExclusive: minMagnitudeExclusive,
    max: maxMagnitude,
    maxExclusive: maxMagnitudeExclusive,
  });
  const magTag = formatMagnitudeBounds(magBounds);
  if (magTag) {
    return generatedSpotlightLabel(layerKey || 'earthquakes', magTag);
  }

  const frpBounds = extractNumericBounds(filterList, 'frp', {
    min: minFrpMw,
    minExclusive: minFrpExclusive,
    max: maxFrpMw,
    maxExclusive: maxFrpExclusive,
  });
  const frpTag = formatFrpBounds(frpBounds);
  if (frpTag) {
    const template = msg('Fires {target}');
    return {
      label: englishText(template, { target: frpTag }),
      labelWords: { text: template, values: { target: frpTag } },
    };
  }

  const flagFilter = filterList.find(
    (f) => f && !isNegatedOp(f.op) && f.field === 'flag',
  );
  const resolvedFlag =
    flag || (flagFilter ? String(flagFilter.value || '').trim() : '');
  if (resolvedFlag) {
    return generatedSpotlightLabel(
      layerKey || 'ais-live-vessels',
      capitalizeLeading(resolvedFlag),
    );
  }

  const firstFilter = filterList[0] || null;
  if (firstFilter) {
    const genericTag = formatGenericFilter(firstFilter);
    if (genericTag) {
      return generatedSpotlightLabel(layerKey, genericTag);
    }
  }

  if (query) return { label: capitalizeLeading(query) };
  return generatedSpotlightLabel(layerKey, null, null);
}

function collectLayerRecordsForSpotlight(dataManager, layerIds, predicate) {
  const matched = [];
  if (!dataManager?.layers || typeof predicate !== 'function') return matched;
  for (const layerId of layerIds) {
    if (
      typeof dataManager.isEnabled === 'function' &&
      !dataManager.isEnabled(layerId)
    ) {
      continue;
    }
    const mod = dataManager.layers.get(layerId)?.module;
    if (typeof mod?.getAnalystRecords !== 'function') continue;
    const rows = mod.getAnalystRecords(ANALYST_RECORD_CAP) || [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row && predicate(layerId, row)) {
        matched.push({ layerKey: layerId, ...row });
      }
    }
  }
  return matched;
}

function applyAnalystSpotlight(
  dataManager,
  args,
  result,
  {
    spotlightMode = 'spotlight',
    resolvedScope = null,
    matched = null,
    normalizedFilters = null,
    regionOverride = null,
  } = {},
) {
  const queriedLayers = (result.coverage?.layersQueried || [])
    .map((layer) => layer.layerKey)
    .filter(Boolean);
  const layers = queriedLayers.length
    ? queriedLayers
    : Array.isArray(args.layers) && args.layers.length
      ? args.layers
      : ['flights'];
  const layerKey = layers.length === 1 ? layers[0] : null;
  const rawFilters = Array.isArray(normalizedFilters)
    ? normalizedFilters.map(({ field, op, value }) => ({ field, op, value }))
    : Array.isArray(args.filters)
      ? args.filters
      : [];
  const firstFilter = rawFilters[0] || null;
  const matchField = firstFilter?.field ? String(firstFilter.field) : null;
  const matchValue =
    firstFilter && firstFilter.value !== undefined && firstFilter.value !== null
      ? String(firstFilter.value)
      : null;

  const label = buildUnifiedSpotlightLabel({
    explicitLabel: spotlightText(args.label, 80),
    layerKey,
    filters: rawFilters,
  });

  // Follow-up queries narrow the remembered identity set directly. Every other
  // query compiles a live predicate + resolved spatial region (when scoped) so
  // ALL matches highlight/isolate/hide — never truncated to the top-N rows!
  const region = !args.followUp
    ? regionOverride || buildSpotlightRegionFromScope(resolvedScope, args.scope)
    : null;
  const idScopedOnly = Boolean(args.followUp);
  // Keep wire spotlight spec clean: omit empty `filters: []` and keep
  // coverage/provenance metadata out of `spec`.
  const spec = {
    mode: spotlightMode,
    layers,
    ...(layerKey ? { layerKey } : {}),
    ...(rawFilters.length ? { filters: rawFilters } : {}),
    ...(region ? { region } : {}),
    ...(idScopedOnly ? { idScopedOnly: true } : {}),
    label: label.label,
  };
  const predicate = idScopedOnly
    ? null
    : buildSpotlightPredicate({ ...spec, clockNow: () => worldClock.now() });

  // Seed initial spotlight membership & count from the FULL matched set
  // (not the ranked top-N slice `result.items`) so count and map stay 1:1.
  const fullItems = Array.isArray(matched)
    ? matched.flatMap(({ key, rows }) =>
        Array.isArray(rows)
          ? rows.map((row) => ({ layerKey: key, ...row }))
          : [],
      )
    : Array.isArray(result.items)
      ? [...result.items]
      : [];

  return refreshSpotlightFromAnalystItems(fullItems, {
    ...label,
    mode: spotlightMode,
    layerKey,
    layers,
    matchField,
    matchValue,
    predicate,
    ...(region ? { seedIds: false } : {}),
    spec,
  });
}

/** Spotlight filter operators, as analyst_query's. */
const SPOTLIGHT_FILTER_OPS = new Set([
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'neq',
  'contains',
]);

/** A trimmed string argument cut to `max` characters (the schema stays short). */
const spotlightText = (value, max) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

function sanitizeSpotlightRegion(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (typeof raw.label === 'string' && raw.label.trim()) {
    out.label = raw.label.trim().slice(0, 80);
  }
  if (
    Array.isArray(raw.bbox) &&
    raw.bbox.length === 4 &&
    raw.bbox.every((n) => Number.isFinite(Number(n)))
  ) {
    out.bbox = raw.bbox.map(Number);
  }
  if (Array.isArray(raw.polygons) && raw.polygons.length > 0) {
    out.polygons = raw.polygons;
  }
  if (
    raw.center &&
    typeof raw.center === 'object' &&
    Number.isFinite(Number(raw.center.lat)) &&
    Number.isFinite(Number(raw.center.lon))
  ) {
    out.center = {
      lat: Number(raw.center.lat),
      lon: Number(raw.center.lon),
    };
    const radiusKm = Number.isFinite(Number(raw.radiusKm))
      ? Number(raw.radiusKm)
      : Number.isFinite(Number(raw.radiusM))
        ? Number(raw.radiusM) / 1000
        : null;
    if (radiusKm !== null && radiusKm > 0) out.radiusKm = radiusKm;
  }
  if (isViewFrame(raw.frame)) out.frame = raw.frame;
  return out.bbox || out.polygons || out.frame || (out.center && out.radiusKm)
    ? out
    : null;
}

function runSpotlightEntities(dataManager, args = {}) {
  const rawMode = spotlightText(args.mode, 16).toLowerCase();
  const requestedMode =
    rawMode === 'isolate' || rawMode === 'exclude' ? rawMode : 'spotlight';
  const query = spotlightText(args.query, 160);
  const explicitLayer = args.layer ? normalizeLayerId(args.layer) : null;
  const explicitLayers = Array.isArray(args.layers)
    ? [
        ...new Set(
          args.layers.map((id) => normalizeLayerId(id)).filter(Boolean),
        ),
      ]
    : [];
  let operator = spotlightText(args.operator, 80);
  const explicitPrefix = spotlightText(args.callsignPrefix, 16).toUpperCase();
  const explicitPrefixesArg = Array.isArray(args.callsignPrefixes)
    ? [
        ...new Set(
          args.callsignPrefixes
            .filter((p) => typeof p === 'string')
            .map((p) => p.trim().toUpperCase())
            .filter((p) => /^[A-Z0-9]{2,8}$/.test(p)),
        ),
      ].slice(0, 16)
    : [];
  let aircraftClass = spotlightText(args.aircraftClass, 40);
  const vesselCategory = spotlightText(args.vesselCategory, 32);
  const flag = spotlightText(args.flag, 48);
  const minMagnitude =
    args.minMagnitude !== undefined &&
    args.minMagnitude !== null &&
    Number.isFinite(Number(args.minMagnitude))
      ? Number(args.minMagnitude)
      : null;
  const minMagnitudeExclusive = args.minMagnitudeExclusive === true;
  const maxMagnitude =
    args.maxMagnitude !== undefined &&
    args.maxMagnitude !== null &&
    Number.isFinite(Number(args.maxMagnitude))
      ? Number(args.maxMagnitude)
      : null;
  const maxMagnitudeExclusive = args.maxMagnitudeExclusive === true;
  const minFrpMw =
    args.minFrpMw !== undefined &&
    args.minFrpMw !== null &&
    Number.isFinite(Number(args.minFrpMw))
      ? Number(args.minFrpMw)
      : null;
  const minFrpExclusive = args.minFrpExclusive === true;
  const maxFrpMw =
    args.maxFrpMw !== undefined &&
    args.maxFrpMw !== null &&
    Number.isFinite(Number(args.maxFrpMw))
      ? Number(args.maxFrpMw)
      : null;
  const maxFrpExclusive = args.maxFrpExclusive === true;
  const militaryOnly = args.militaryOnly === true;
  const region = sanitizeSpotlightRegion(args.region);
  if (args.region !== undefined && args.region !== null && !region) {
    return {
      ok: false,
      action: 'spotlight_entities',
      error:
        'Region requires bbox, polygons, center+radiusKm, or view: true; call resolve_area first for a named place.',
    };
  }
  const rawFilters = (Array.isArray(args.filters) ? args.filters : []).slice(
    0,
    8,
  );

  const queryPrefixes = query ? resolveAirlinePrefixes(query) : [];
  const operatorPrefixes = operator ? resolveAirlinePrefixes(operator) : [];
  if (!operator && queryPrefixes.length > 0) {
    operator = resolveAirlineName(query) || '';
  }
  if (!aircraftClass && query) {
    aircraftClass = inferSpotlightAircraftClass(query) || '';
  }

  const callsignPrefixes = [
    ...new Set([
      ...(explicitPrefix ? [explicitPrefix] : []),
      ...explicitPrefixesArg,
      ...operatorPrefixes,
      ...queryPrefixes,
    ]),
  ];

  const inferredLayer =
    explicitLayer ||
    inferSpotlightLayerFromQuery(query) ||
    (vesselCategory
      ? 'ais-live-vessels'
      : minMagnitude !== null || maxMagnitude !== null
        ? 'earthquakes'
        : minFrpMw !== null || maxFrpMw !== null
          ? 'local-firms'
          : operator ||
              explicitPrefix ||
              explicitPrefixesArg.length > 0 ||
              aircraftClass
            ? 'flights'
            : flag
              ? 'ais-live-vessels'
              : null);

  const resolvedLayers =
    explicitLayers.length > 0
      ? explicitLayers
      : inferredLayer
        ? [inferredLayer]
        : [];
  const filters = [];
  for (const f of rawFilters) {
    if (
      !f ||
      typeof f !== 'object' ||
      typeof f.field !== 'string' ||
      !SPOTLIGHT_FILTER_OPS.has(f.op)
    ) {
      continue;
    }
    if (Array.isArray(f.value)) {
      const normalized = normalizeSpotlightTextValues(f.value);
      const nonTextOnTargetLayer =
        NON_TEXT_SPOTLIGHT_FIELDS.has(f.field) ||
        resolvedLayers.some((layerId) => {
          const schema = ANALYST_LAYERS[layerId];
          return Boolean(
            schema &&
            (schema.numeric.includes(f.field) ||
              schema.flags.includes(f.field) ||
              schema.time.includes(f.field)),
          );
        });
      if (
        !normalized ||
        nonTextOnTargetLayer ||
        !['eq', 'neq', 'contains'].includes(f.op)
      ) {
        return {
          ok: false,
          action: 'spotlight_entities',
          error: nonTextOnTargetLayer
            ? `Filter on ${f.field} does not accept array string values.`
            : `Filter on ${f.field} requires 1-16 non-empty string values for ${f.op}.`,
        };
      }
      filters.push({ field: f.field, op: f.op, value: normalized });
    } else {
      filters.push(f);
    }
  }
  const layerKey = resolvedLayers.length === 1 ? resolvedLayers[0] : null;
  const mode =
    (requestedMode === 'isolate' || requestedMode === 'exclude') &&
    resolvedLayers.length > 0
      ? requestedMode
      : 'spotlight';

  const spec = {
    mode,
    ...(resolvedLayers.length ? { layers: resolvedLayers } : {}),
    ...(layerKey ? { layerKey } : {}),
    ...(operator ? { operator } : {}),
    ...(explicitPrefix ? { callsignPrefix: explicitPrefix } : {}),
    ...(callsignPrefixes.length ? { callsignPrefixes } : {}),
    ...(aircraftClass ? { aircraftClass } : {}),
    ...(vesselCategory ? { vesselCategory } : {}),
    ...(flag ? { flag } : {}),
    ...(minMagnitude !== null ? { minMagnitude } : {}),
    ...(minMagnitude !== null && minMagnitudeExclusive
      ? { minMagnitudeExclusive: true }
      : {}),
    ...(maxMagnitude !== null ? { maxMagnitude } : {}),
    ...(maxMagnitude !== null && maxMagnitudeExclusive
      ? { maxMagnitudeExclusive: true }
      : {}),
    ...(minFrpMw !== null ? { minFrpMw } : {}),
    ...(minFrpMw !== null && minFrpExclusive ? { minFrpExclusive: true } : {}),
    ...(maxFrpMw !== null ? { maxFrpMw } : {}),
    ...(maxFrpMw !== null && maxFrpExclusive ? { maxFrpExclusive: true } : {}),
    ...(militaryOnly ? { militaryOnly: true } : {}),
    ...(region ? { region } : {}),
    ...(filters.length ? { filters } : {}),
    ...(query ? { query } : {}),
  };

  const predicate = buildSpotlightPredicate(spec);
  if (!predicate) {
    return {
      ok: false,
      action: 'spotlight_entities',
      error:
        'Specify what to spotlight (query, operator, callsignPrefix, aircraftClass, vesselCategory, flag, minMagnitude, maxMagnitude, minFrpMw, maxFrpMw, region, or filters).',
    };
  }

  const targetLayers =
    resolvedLayers.length > 0
      ? resolvedLayers
      : [...(dataManager?.layers?.keys?.() || [])].filter(
          (id) =>
            typeof dataManager.isEnabled !== 'function' ||
            dataManager.isEnabled(id),
        );

  const matchedItems = collectLayerRecordsForSpotlight(
    dataManager,
    targetLayers,
    predicate,
  );

  const magnitudeTag =
    formatMagnitudeBounds(
      extractNumericBounds(filters, 'magnitude', {
        min: minMagnitude,
        minExclusive: minMagnitudeExclusive,
        max: maxMagnitude,
        maxExclusive: maxMagnitudeExclusive,
      }),
    ) || null;
  const frpTag =
    formatFrpBounds(
      extractNumericBounds(filters, 'frp', {
        min: minFrpMw,
        minExclusive: minFrpExclusive,
        max: maxFrpMw,
        maxExclusive: maxFrpExclusive,
      }),
    ) || null;
  const matchField = operator
    ? 'operator'
    : explicitPrefix || explicitPrefixesArg.length > 0
      ? 'callsign'
      : aircraftClass
        ? 'aircraftClass'
        : vesselCategory
          ? 'vesselCategory'
          : flag
            ? 'flag'
            : magnitudeTag
              ? 'magnitude'
              : frpTag
                ? 'frp'
                : filters[0]?.field
                  ? String(filters[0].field)
                  : query
                    ? 'query'
                    : null;
  const matchValue = operator
    ? operator
    : explicitPrefix
      ? explicitPrefix
      : explicitPrefixesArg.length > 0
        ? explicitPrefixesArg.join(', ')
        : aircraftClass
          ? aircraftClass
          : vesselCategory
            ? vesselCategory
            : flag
              ? flag
              : magnitudeTag
                ? magnitudeTag
                : frpTag
                  ? frpTag
                  : Array.isArray(filters[0]?.value)
                    ? filters[0].value.join(', ')
                    : filters[0]?.value != null
                      ? String(filters[0].value)
                      : query || null;

  const explicitLabel = spotlightText(args.label, 80);
  const label = buildUnifiedSpotlightLabel({
    explicitLabel,
    layerKey,
    filters,
    operator,
    callsignPrefix: explicitPrefix,
    aircraftClass,
    vesselCategory,
    flag,
    minMagnitude,
    minMagnitudeExclusive,
    maxMagnitude,
    maxMagnitudeExclusive,
    minFrpMw,
    minFrpExclusive,
    maxFrpMw,
    maxFrpExclusive,
    query,
  });

  const state = refreshSpotlightFromAnalystItems(matchedItems, {
    ...label,
    mode,
    layerKey,
    ...(resolvedLayers.length ? { layers: resolvedLayers } : {}),
    matchField,
    matchValue,
    predicate,
    ...(region ? { seedIds: false } : {}),
    spec: { ...spec, label: label.label },
  });

  const verb =
    mode === 'isolate'
      ? 'Isolating'
      : mode === 'exclude'
        ? 'Hiding'
        : 'Spotlighting';

  return {
    ok: true,
    action: 'spotlight_entities',
    mode: state.mode,
    matchedCount: state.matchCount,
    label: state.label,
    layerKey: state.layerKey,
    layers: state.layers,
    callsignPrefixes,
    spotlight: state,
    say:
      state.matchCount > 0
        ? `${verb} ${state.matchCount} ${state.label}.`
        : mode === 'isolate'
          ? `Isolating ${state.label}.`
          : mode === 'exclude'
            ? `Hiding ${state.label}.`
            : `Spotlight set for ${state.label}.`,
  };
}

function runClearSpotlight() {
  const prev = getSpotlightState();
  const wasActive = isSpotlightActive();
  clearSpotlight();
  const state = getSpotlightState();
  return {
    ok: true,
    action: 'clear_spotlight',
    cleared: wasActive,
    previousLabel: prev.label || null,
    spotlight: state,
    say: wasActive
      ? `Cleared ${prev.label ? `${prev.label} ` : ''}spotlight.`
      : 'No spotlight is active.',
  };
}
