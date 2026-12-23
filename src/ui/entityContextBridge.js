import { layerKindOf } from './layerRowState.js';
import { nextTick, ref, shallowRef, watch } from 'vue';
import { assistantLocation } from './assistantLocation.js';
import { resolvePickedContext } from '../data/pickedContext.js';
import {
  destinationPoint,
  EARTH_RADIUS_M,
  initialBearingDeg,
} from '../geoDistance.js';
import {
  hasDrawableSwath,
  inOrbit,
  ORBITAL_MIN_ALTITUDE_M,
  sensorVolume,
} from '../satelliteSensorVolume.js';
import { isStreetViewerExpanded } from './streetLevelViewerPlacement.js';
import { CCTV_SELECTED_EVENT } from './cctvEvents.js';
import {
  ESCAPE_OWNING_DIALOGS,
  CONTEXT_SHOW_VIEW_EVENT,
  DRAW_MARK_DETAILS_EVENT,
} from './contextEvents.js';
import {
  STREET_LEVEL_LAYER,
  STREET_LEVEL_PHOTO_EVENT,
  STREET_LEVEL_PHOTO_REQUEST_EVENT,
  streetLevelCardKey,
} from './streetLevelEvents.js';
import { onScreen } from '../data/locate.js';
import { clickCard } from '../data/pickRegistry.js';
import {
  followedOf,
  isFollowing,
  onFollowChanged,
  stopFollowing,
} from '../data/followed.js';
import { currentSelection, onSelectionChanged } from '../data/clickSelect.js';
import { slidingSelectionAt } from '../data/selectionSlide.js';
import { _connectContextCard, _mapSelectionChanged } from './contextCard.js';
import { fromDegreesInto, toLonLatH } from '../geo/ellipsoid.js';
import { inputFor } from '../input/dispatcher.js';
import {
  isTrackingClickGesture,
  isTrackingSelectionGesture,
} from '../data/trackingClickGesture.js';
import { applicationHooksOf } from '../render/applicationHooks.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findGlobe,
  rendererOf,
} from '../render/rendererOf.js';
import { cssMetersPerPixel } from '../data/iconTrueSize.js';
import { WORLD_FOCUS_FRAMING } from '../worldFocus.js';
import { heightsOf } from '../queries/heights.js';
import { t } from '../i18n/index.js';
import { openingPlaying, subscribeOpeningState } from '../app/openingState.js';
import { useContextStore } from './stores/context.js';
import { useCockpitStore } from './stores/cockpit.js';
import { useDockedStore } from './stores/docked.js';
import {
  isGlobeView,
  missionCardKey,
  useEntityCardStore,
} from './stores/entityCard.js';
import { useOmnibarStore } from './stores/omnibar.js';
import { isFixedMarkKind, isStationaryMarkKind } from '../data/vesselTypes.js';
import { cardNonVesselKind } from '../data/vesselFacts.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useSceneStore } from './stores/scenes.js';
import { useAreasStore } from './stores/areas.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import {
  isContextRailCovered,
  isContextSelectionBlocked,
  isContextSurfaceVisible,
  MOBILE_SHEET_ATTR,
} from './mobileSheets.js';
import { useBhoteKoshiPanelStore } from './stores/bhoteKoshiPanel.js';
import { useVoiceStore } from './stores/voice.js';
import { recordLoadedCounts } from './contextLists.js';
import { contextRadiusKm, contextRadiusVisible } from './contextRadius.js';
import { createViewWeather } from './viewWeather.js';
import { contextNeedle } from './contextSearch.js';
import { createViewImagery } from './viewImagery.js';
import { layerOfferable } from '../data/layerOfferable.js';

// These layers select a marker independently of the shared selection.
const CARD_HELD_SELECTIONS = new Set([
  'earthquakes',
  'bikeshare',
  'drone-airspace',
  'alpr-cameras',
  'fire-perimeters',
  'local-firms',
  'local-datacenters',
  'local-dams',
  'weather-cyclones',
  // Selects through the context store; closing its card lets the site go.
  'military-installations',
]);

/** Camera distance (m) that frames an item of each kind. */
const FRAME_RANGE = Object.freeze({
  aircraft: 30_000,
  vessel: 9_000,
  satellite: 2_500_000,
  earthquake: 120_000,
  storm: 1_500_000,
  // A sampled GNSS area with the cells round it.
  'GNSS area': 300_000,
  fire: 20_000,
  'fire perimeter': 40_000,
  'road segment': 3_000,
  // A bus or tram in its street; a train with the track either side.
  vehicle: 2_500,
  train: 6_000,
  // A sighting with the ground round it; a wreck with its stretch of coast.
  sighting: 5_000,
  shipwreck: 4_000,
  'air quality station': 10_000,
  // A mapped report or a news report reads against its town or region.
  report: 20_000,
  'news report': 60_000,
  // A dock is a street corner: close enough to see the station.
  'bike station': 1_200,
  // A plate reader is a pole at a junction: close enough to see its view.
  'plate reader': 700,
  // A mapped installation's perimeter sits comfortably inside 18 km (focusById).
  installation: 18_000,
});
const DEFAULT_RANGE = 8_000;
/** Closest framing (m) of a point item with no height known under it. */
const UNKNOWN_GROUND_RANGE = 7_000;
/** How near a drawn pin, line or area edge a click still picks it, CSS px. */
const DRAWN_SHAPE_REACH_PX = 8;
/** The screen's corners, normalized: top left, then anticlockwise. */
const SCREEN_CORNERS = [
  [0, 0],
  [0, 1],
  [1, 1],
  [1, 0],
];
/** Where down a side a missed top corner looks for the ground, in order. */
const SIDE_ROWS = [0.25, 0.5, 0.75];
/**
 * Every point Inspect's view read can pick: the centre, the corners and the
 * side rows, read together where the renderer reads them without waiting.
 */
const VIEW_POINTS = [
  [0.5, 0.5],
  ...SCREEN_CORNERS,
  ...[0, 1].flatMap((x) => SIDE_ROWS.map((y) => [x, y])),
];
/**
 * Items the camera can follow: their layers follow through the camera port
 * with a key naming the item (src/data/followed.js).
 */
const FOLLOWABLE = new Set([
  'flights',
  'military',
  'satellites',
  'ais-live-vessels',
]);
// Residual camera drift beyond the renderer's rounding tolerance (sameEye)
// can keep a move open indefinitely without moveEnd. Sample while a move is
// open and settle after three quiet intervals (750 ms, one interval past
// MOVE_END_WAIT_MS so a real moveEnd settles first), stepping down to a slow
// idle poll while waiting for a late moveEnd or new motion.
const CAMERA_SETTLE_SAMPLE_MS = 250;
const CAMERA_SETTLE_IDLE_SAMPLE_MS = 2_000;
const CAMERA_SETTLE_REST_SAMPLES = 3;
const CAMERA_SETTLE_IDLE_AFTER_SAMPLES = 40;
const CAMERA_SETTLE_POSITION_TOLERANCE_M = 1e-3;
const CAMERA_SETTLE_DIRECTION_TOLERANCE = 1e-5;
const CAMERA_SETTLE_LENS_TOLERANCE = 1e-9;
const nearVector = (a, b, tolerance) =>
  Math.abs(a.x - b.x) <= tolerance &&
  Math.abs(a.y - b.y) <= tolerance &&
  Math.abs(a.z - b.z) <= tolerance;
const nearNumber = (a, b, tolerance) =>
  a === b ||
  (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance);

/**
 * A card item's height: a locator pin's, else its reported altitude, else
 * the height it is drawn at.
 */
function cardHeightM(card) {
  return card.pinHeightM ?? card.altitudeM ?? card.renderAltitudeM ?? 0;
}

/**
 * An error with no caller to take it, reported as the browser reports an
 * uncaught one: what the camera port does with a listener's throw.
 * @param {unknown} error
 */
function reportUncaught(error) {
  if (typeof globalThis.reportError === 'function')
    globalThis.reportError(error);
  else
    queueMicrotask(() => {
      throw error;
    });
}

/**
 * Connects the Context panel's entity card to the globe: a click on anything a
 * layer can identify opens its card, and the card's actions fly to it, follow
 * it or ask GEV about it. Layers keep their own click behaviour; this listens
 * alongside them.
 * @param {object} options
 * @param {object} options.viewer Cesium viewer.
 * @param {() => object} options.getDataManager Layer lifecycle.
 * @param {object} options.pinia
 * @param {(viewer: object, x: number, y: number) => ({lat: number, lon: number}|null)} [options.pickWorld]
 *   The ground under a normalized screen point; the view's centre falls back
 *   to the point under the camera without it.
 * @param {(viewer: object, points: Array<[number, number]>) => (Promise<Array<{lat: number, lon: number}|null>>|null)} [options.pickWorldAsync]
 *   `pickWorld` at several points of one drawn frame without waiting on the
 *   GPU, answered a frame or two later; null where it cannot, and Inspect's
 *   view is then read with `pickWorld`. The answer is null when the renderer
 *   is gone; a failed read rejects, and the newest read then picks with
 *   `pickWorld`.
 * @param {(lat: number, lon: number, options?: {signal?: AbortSignal}) => Promise<object>} [options.regionalBrief]
 *   Provides weather for selected cards and is the Inspector's fallback
 *   when no point-weather adapter is supplied.
 * @param {(lat: number, lon: number, options?: {signal?: AbortSignal}) => Promise<object>} [options.spotWeather]
 *   The weather-only service for the unselected view.
 * @param {(fly: () => void) => unknown} [options.navigateToSelection] Hand an explicit row flight to the navigation owner.
 * @param {() => number} [options.navigationGeneration] The shell's navigation revision.
 * @param {() => number} [options.manualCameraInputCount] The globe input revision.
 * @param {object} [options.inspector] The Inspector count owner and optional weather clock.
 * @param {() => void} [options.revealContext] Reveal Context on the mobile shell.
 * @param {() => void} [options.supersedeDeferredNavigation] Retire older navigation before a card's explicit flight.
 * @param {() => void} [options.creditAirports] Show the OurAirports credit once an airport's card opens.
 * @param {(activation: object|null) => () => void} [options.setTrackedReadoutActivation] Connects what a click on the tracked box over the map does (src/data/trackedReadout.js).
 * @returns {() => void} disconnects
 */
export function installEntityContext({
  viewer,
  getDataManager,
  pinia,
  pickWorld,
  pickWorldAsync,
  regionalBrief,
  spotWeather,
  manualCameraInputCount,
  navigationGeneration,
  inspector,
  navigateToSelection,
  revealContext,
  exitContextSelectionView,
  contextSelectionCover,
  supersedeDeferredNavigation,
  creditAirports,
  setTrackedReadoutActivation,
}) {
  const store = useEntityCardStore(pinia);
  const omnibar = useOmnibarStore(pinia);
  const voice = useVoiceStore(pinia);
  const docked = useDockedStore(pinia);
  const cockpitStore = useCockpitStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const scenes = useSceneStore(pinia);
  const spaceMissions = useSpaceMissionsStore(pinia);
  const areas = useAreasStore(pinia);
  const missionShown = () =>
    Boolean(spaceMissions.enabled && spaceMissions.mission);
  /** Whether Context is open. (readView also reads while the Omnibar is focused.) */
  const isOpen = () =>
    chrome.panels['global-context-panel']?.collapsed === false;
  const context = useContextStore(pinia);
  const inspectOpen = () => isOpen() && context.inspectorTab === 'inspect';
  const doc = globalThis.document;
  const contextShown = () => isOpen() && isContextSurfaceVisible(doc?.body);
  /**
   * Whether Inspect is on screen. The phone shell leaves Context's disclosure
   * open (as the desktop layout set it) and shows it only on its Context sheet.
   */
  const inspectShown = () =>
    inspectOpen() && isContextSurfaceVisible(doc?.body);
  let disposed = false;
  let dockedCardPick = null;
  // The renderer's camera; looked up on use, as a renderer can be bound
  // after Context is installed.
  const camera = () => findCamera(viewer);
  /**
   * Whether the camera follows this card's item: the follow's key names it,
   * or its layer follows it as its selection (a train's follow moved to
   * another feed's copy keeps the first copy's key).
   */
  const followsCard = (card, followed = followedOf(viewer)) => {
    const key = followed?.key;
    if (!key || !card) return false;
    if (key === card.key || key === `${card.layerId}:${card.identity?.id}`)
      return true;
    const own = selfFollowing(card);
    try {
      return (
        own?.isFollowed?.() === true &&
        own.isSelected?.(card.identity?.id) === true
      );
    } catch {
      return false;
    }
  };
  const inCockpit = () =>
    Boolean(doc?.body?.classList.contains('cockpit-mode'));

  /**
   * Show Context's rail item and, when requested, its phone sheet.
   */
  function openPanel({ reveal = true } = {}) {
    if (reveal && exitContextSelectionView?.() === false) return;
    const button = doc?.querySelector(
      '.ui-rail--right .ui-rail__item[data-rail-item="global-context-panel"]',
    );
    // The store updates before the rail's aria-pressed value renders.
    if (!isOpen() && button && button.getAttribute('aria-pressed') !== 'true')
      button.click();
    if (reveal) revealContext?.();
  }

  function revealCurrentCard() {
    openPanel();
    globalThis.dispatchEvent?.(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, card: true },
      }),
    );
  }

  function groundUnder(lat, lon) {
    try {
      // Through the heights service, as every height read goes.
      const heights = heightsOf(viewer);
      const point = { lat, lon };
      const h =
        heights.now(point) ?? heights.now(point, { against: 'terrain' });
      return Number.isFinite(h) ? h : null;
    } catch {
      return null;
    }
  }

  /**
   * Show an item's controls: its card (opened for it when another or none
   * is open), revealed in Context, and the card's controls cued. A click on
   * the tracked box over the map asks for this; it changes no follow,
   * camera or selection. False when Context has no card for the item.
   * @param {{layerId: string, id: string}} identity
   */
  function showControls(identity) {
    if (disposed || isContextSelectionBlocked(doc?.body) || !identity?.layerId)
      return false;
    const open =
      store.card?.layerId === identity.layerId &&
      String(store.card.identity?.id) === String(identity.id);
    if (!open && !store.select({ layerId: identity.layerId, id: identity.id }))
      return false;
    // Opened for what the camera already follows: it says so at once.
    if (followsCard(store.card)) store.following = store.card.key;
    revealCurrentCard();
    store.cueControls();
    return true;
  }

  function framingFlight(card) {
    const port = camera();
    if (!port || !Number.isFinite(card?.lat) || !Number.isFinite(card?.lon))
      return null;
    // A point item with no height of its own (a list row read before its
    // card) frames from the ground under it, not sea level, so a city on a
    // plateau or its 3D tiles never swallow the camera. An aircraft with no
    // reported altitude frames from the height it is drawn at.
    const known =
      card.pinHeightM ??
      card.altitudeM ??
      card.identity?.record?.altitudeM ??
      card.renderAltitudeM ??
      groundUnder(card.lat, card.lon);
    const height = known ?? 0;
    const framing = card.obscured ? WORLD_FOCUS_FRAMING['sighting-area'] : null;
    const pitch = framing?.pitchDeg ?? (card.kind === 'satellite' ? -90 : -45);
    const kindRange = FRAME_RANGE[card.kind] ?? DEFAULT_RANGE;
    // With no height known under it, a close framing could end inside raised
    // ground: frame from farther out instead, still low enough (about 5 km
    // up at -45°) for residential roads to draw.
    const range =
      framing?.rangeM ??
      (known === null || known === undefined
        ? Math.max(kindRange, UNKNOWN_GROUND_RANGE)
        : kindRange);
    return () => {
      port.flyToBounds(
        {
          center: fromDegreesInto(card.lon, card.lat, Math.max(0, height), {
            x: 0,
            y: 0,
            z: 0,
          }),
          radius: framing?.radiusM ?? 1,
        },
        {
          offset: {
            heading: port.pose().heading,
            pitch: (pitch * Math.PI) / 180,
            range,
          },
          durationS: 2,
        },
      );
      return true;
    };
  }

  function flyTo(card, { explicit = false, fromSelection = false } = {}) {
    const manager = getDataManager();
    const layer = manager?.layers?.get?.(card?.layerId)?.module;
    const id = card?.identity?.id;
    if (card?.layerId === 'cctv') {
      if (inCockpit()) return 'cockpit-active';
      if (isFollowing(viewer)) return 'tracking-holds-view';
      // Live cards use the camera layer's focus policy and framing. With
      // the layer off, the card flies to its saved location without waking
      // the layer.
      if (manager?.isEnabled?.('cctv')) {
        const result = layer?.focusCamera?.(id);
        if (result != null && result !== 'no-active-camera') {
          if (explicit && result === 'focused') supersedeDeferredNavigation?.();
          return result;
        }
      }
    }
    const enabled = manager?.isEnabled?.(card?.layerId);
    const canFocusTrain =
      enabled && card.layerId === 'rail' && layer?.focusTrain;
    if (enabled && card.layerId === 'ais-live-vessels') layer?.selectById?.(id);
    if (enabled && card.layerId === 'transit') layer?.focusVehicle?.(id);
    const frame = framingFlight(card);
    if (!canFocusTrain && !frame) return;
    const fly = () => {
      if (canFocusTrain && layer.focusTrain(id)) return true;
      return frame?.();
    };
    if ((fromSelection || (canFocusTrain && explicit)) && navigateToSelection) {
      return navigateToSelection(fly) !== false;
    }
    if (explicit) supersedeDeferredNavigation?.();
    return fly();
  }

  /**
   * The layer of `card` when it follows its items itself (`trackById`), as
   * Rail and Transit do; the tracking action follows the FOLLOWABLE ones.
   */
  function selfFollowing(card) {
    if (!card || FOLLOWABLE.has(card.layerId)) return null;
    const module = getDataManager()?.layers?.get?.(card.layerId)?.module;
    return typeof module?.trackById === 'function' ? module : null;
  }

  function follow(card) {
    const own = selfFollowing(card);
    if (own) {
      // Under the navigation owner, as a row's flight is.
      const track = () => own.trackById(card.identity?.id) === true;
      if (navigateToSelection) navigateToSelection(track);
      else track();
      return;
    }
    const run = omnibar.runner;
    if (!run || !FOLLOWABLE.has(card.layerId)) return flyTo(card);
    Promise.resolve(
      run('track_entity', {
        query: card.identity.id || card.title,
        layerId: card.layerId,
      }),
    ).catch(() => {});
  }

  /** Whether `card`'s item is the one selection (src/data/clickSelect.js). */
  // A layer whose cards name an item otherwise than its selection does (a
  // vehicle's label, a callsign) answers for it (`isSelected`); never a
  // different item of the same layer.
  const selectsCard = (card, selection = currentSelection()) => {
    if (!card || !selection || selection.layerId !== card.layerId) return false;
    const id = card.identity?.id;
    const module = getDataManager()?.layers?.get?.(card.layerId)?.module;
    if (typeof module?.isSelected === 'function') {
      try {
        return module.isSelected(id) === true;
      } catch {
        return false;
      }
    }
    return selection.id === String(id);
  };

  // A pick from a Context row or a search selects the item in its layer, as
  // a click does (track, trail or orbit shown, the one selection), without
  // following it; the camera frames it at its kind's range, as it always
  // has for a pick, wherever it is. An item its layer cannot select now
  // (gone from its feed, its layer off) is framed all the same. True when
  // its layer can take picks.
  function pick(card) {
    const manager = getDataManager();
    const module = manager?.layers?.get?.(card?.layerId)?.module;
    const id = card?.identity?.id;
    if (typeof module?.pickById !== 'function' || !id) return false;
    if (manager?.isEnabled?.(card.layerId) === false) return false;
    const fly = framingFlight(card);
    const selectAndFrame = () => {
      try {
        module.pickById(id, { origin: 'user', center: false });
      } catch {
        // A layer going away meanwhile has nothing to select.
      }
      return fly?.();
    };
    if (navigateToSelection) navigateToSelection(selectAndFrame);
    else {
      supersedeDeferredNavigation?.();
      selectAndFrame();
    }
    return true;
  }

  // Closing the card lets go of its item: the layer deselects it (and lets
  // go of the camera, when the camera follows it), unless something else
  // took over since.
  function letGo(card) {
    if (!followsCard(card) && !selectsCard(card)) return;
    // Only the card's own layer lets go, as the person's own action; other
    // layers' selections stay as they are. A layer that takes `globeView`
    // (satellites) brings a camera that followed the item back to the globe.
    const layer = getDataManager()?.layers?.get?.(card.layerId);
    try {
      const module = layer?.module;
      if (typeof module?.stopTracking === 'function')
        module.stopTracking({ origin: 'user', globeView: true });
      else {
        if (card.layerId === 'rail' && followsCard(card)) stopFollowing(viewer);
        module?.clearSelection?.(card.identity?.id);
      }
    } catch {
      // A layer going away meanwhile has nothing left to let go of.
    }
  }

  // An item back in its feed after it left it is selected again in its layer,
  // as the click that picked it: a vessel is highlighted with its trail, and
  // an aircraft or vessel found again (`follow`) is followed.
  // While set, a selection event is this reselection's own echo.
  let reselecting = false;
  function reselect(card, { follow: andFollow = false } = {}) {
    const layer = getDataManager()?.layers?.get?.(card?.layerId)?.module;
    const id = card?.identity?.id;
    if (!layer || !id) return;
    try {
      reselecting = true;
      if (andFollow && (FOLLOWABLE.has(card.layerId) || selfFollowing(card)))
        follow(card);
      else if (card.layerId === 'ais-live-vessels') layer.selectById?.(id);
    } catch {
      // A layer going away meanwhile has nothing to select.
    } finally {
      reselecting = false;
    }
  }

  // What on the vessels layer is not a vessel and has no bridge (an aid to
  // navigation, station, platform or distress beacon), and what of it never
  // moves, with nothing to follow (all but a beacon, which drifts).
  const noBridge = (card) => isFixedMarkKind(cardNonVesselKind(card));
  const neverMoves = (card) => isStationaryMarkKind(cardNonVesselKind(card));
  // Aircraft can be flown from, and a satellite ridden in the orbital view:
  // track the craft, then enter Cockpit on it. Only layers the tracking
  // action can follow are offered (local ADS-B cannot be tracked).
  const COCKPIT_LAYERS = new Set(['flights', 'military', 'satellites']);
  // Only a satellite whose class can be ridden offers the orbital view
  // (debris cannot); the satellites layer says, by NORAD id.
  function satelliteRideable(card) {
    const layer = getDataManager()?.layers?.get?.('satellites');
    try {
      return layer?.module?.cockpitEnterable?.(card.identity?.id) === true;
    } catch {
      return false;
    }
  }
  async function cockpit(card) {
    try {
      await enterCockpit(card);
    } catch {
      // The craft left the feed or tracking failed; the card stays as it is.
    }
  }
  // Anything else that moves has its own first-person view (a vessel's
  // bridge, a train's or a bus's cab) once its layer says the picked item can
  // be entered: the same check the entry itself makes.
  function rideOffered(card) {
    const presence = cockpitStore.presence;
    return Boolean(
      presence?.entryAvailable &&
      presence.entryLayerId &&
      presence.entryLayerId === card?.layerId &&
      presence.entryId === String(card?.identity?.id),
    );
  }
  async function enterCockpit(card) {
    const run = omnibar.runner;
    if (!COCKPIT_LAYERS.has(card.layerId)) {
      if (rideOffered(card)) cockpitStore.act('enter', card.identity);
      return;
    }
    if (!run) return;
    const generation = store.selectionGeneration();
    const tracked = await run('track_entity', {
      query: card.identity.id || card.title,
      layerId: card.layerId,
    });
    const isCurrent = () =>
      !disposed &&
      store.card?.key === card.key &&
      store.selectionGeneration() === generation;
    if (tracked?.ok !== true || !isCurrent()) return;
    if (card.layerId !== 'satellites') {
      cockpitStore.act('enter', card.identity);
      return;
    }
    // A satellite is ridden through the app's own Cockpit entry, which offers
    // the orbital view once the satellite is tracked. Wait for it to say so;
    // if it never does (a class that cannot be ridden), nothing is entered.
    for (let tries = 0; tries < 40; tries++) {
      // Another pick or a closed card in the meantime calls the ride off.
      if (!isCurrent()) return;
      const presence = cockpitStore.presence;
      if (
        presence?.entryAvailable &&
        presence.entryKind === 'satellite' &&
        presence.entryId === String(card.identity.id)
      ) {
        cockpitStore.act('enter', card.identity);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  function askText(prompt) {
    voice.controls?.emit('chat-restore');
    voice.controls?.emit('chat-prompt', prompt);
    voice.controls?.emit('chat-submit');
  }

  // The card's Ask icon opens the Chat with the item already attached; the
  // person writes the question.
  function ask(card, title = card.title) {
    voice.controls?.emit('chat-restore');
    voice.controls?.emit('chat-item', {
      key: card.key,
      name: title,
      itemKind: card.kind,
      layer: card.layerName,
      resolveLocation: () => {
        store.refresh({ forAction: true });
        const current = store.card;
        if (current?.key !== card.key || store.locationWithheld) return null;
        if (
          current.layerId === 'wildlife-sightings' &&
          getDataManager()?.isEnabled?.(current.layerId) !== true
        )
          return null;
        const shared = assistantLocation(current);
        if (!shared) return null;
        const publicEventTitle =
          current.layerId === 'earthquakes' &&
          current.basis === 'record' &&
          !current.titleWords &&
          current.title !== String(current.identity?.id) &&
          current.title !== current.key
            ? current.title
            : null;
        // The chip and the person's echo keep the shown name; the model also
        // gets the data name its tools know.
        const dataName =
          current.dataName && current.dataName !== title
            ? current.dataName
            : null;
        if (shared.approximateCellCenter) return shared;
        return {
          ...shared,
          ...(publicEventTitle && { name: publicEventTitle }),
          ...(dataName && { dataName }),
        };
      },
    });
  }

  // A pinned view: back to the camera as it was, its position and its
  // heading, pitch and roll.
  function flyToPose(pose) {
    const port = camera();
    if (!port || ![pose?.lat, pose?.lon, pose?.height].every(Number.isFinite))
      return;
    const fly = () =>
      port.flyTo(
        { lon: pose.lon, lat: pose.lat, height: pose.height },
        {
          orientation: {
            heading: pose.heading || 0,
            pitch: Number.isFinite(pose.pitch) ? pose.pitch : -Math.PI / 2,
            roll: pose.roll || 0,
          },
          durationS: 2,
        },
      );
    if (navigateToSelection) return navigateToSelection(fly);
    supersedeDeferredNavigation?.();
    return fly();
  }

  /** Dock a street-level photo in place of the docked one. */
  function dockStreetPhoto(identity) {
    const found = store.describe(identity);
    const title =
      !found || found.titleWords ? t('Street-level photo') : found.title;
    docked.dock({
      key: streetLevelCardKey(identity.id),
      kind: 'street',
      icon: found?.icon || 'streetview',
      title,
      identity: { ...identity, label: title },
    });
  }

  // The selected item's dashed amber ring redraws only when its centre,
  // height or radius changes, so a parked view asks for no frames. It is
  // drawn over the surface (an `overlay` line kept dashed where the surface
  // hides it), so mountains and 3D tiles never cut it and it never shows
  // through the far side of the Earth. A satellite gets no ring: one sensor
  // volume instead, from the satellite down to its footprint
  // (src/satelliteSensorVolume.js).
  const NO_REQUEST_RENDER = Object.freeze({ requestRender: false });
  const isAircraftCard = (card) =>
    Boolean(
      card &&
      (card.layerId === 'flights' ||
        card.layerId === 'military' ||
        card.kind === 'aircraft'),
    );
  const ringHeightM = (altitudeM, aircraft = false) =>
    Number.isFinite(altitudeM) &&
    altitudeM > 0 &&
    (aircraft || altitudeM < ORBITAL_MIN_ALTITUDE_M)
      ? altitudeM
      : 0;
  const RING_COLOR = '#ffb020';
  const RING_DASH = Object.freeze({
    kind: 'dash',
    color: RING_COLOR,
    length: 40,
    pattern16: 0xff00,
  });
  // The sensor volume: a thin dashed footprint, gossamer edge rays and
  // airy walls, all in the ring's amber.
  const SENSOR_FOOTPRINT_DASH = Object.freeze({
    kind: 'dash',
    color: RING_COLOR,
    length: 10,
    pattern16: 0xff00,
  });
  const SENSOR_RAY_COLOR = Object.freeze([1, 176 / 255, 32 / 255, 0.72]);
  const SENSOR_WALL_COLOR = Object.freeze([1, 176 / 255, 32 / 255, 0.14]);
  const RING_SEGMENTS = 96;
  const ringPointScratch = { lat: 0, lon: 0 };
  let ringCentre = null;
  // The item `ringCentre` was for: a bearing is never taken across items.
  let ringCentreKey = null;
  let ringCovered = false;
  let radiusRing = null;
  let sensorWalls = null;
  let ringPositions = null;
  let ringLines = null;
  const ringDrawnPos = { x: 0, y: 0, z: 0 };
  let ringDrawnValid = false;
  let ringDrawnOnGround = false;
  // The tracked satellite's sensor volume, in place of `ringPositions`.
  let ringVolume = null;
  let volumeHeading = null;
  let volumeSensor = null;
  let sensorLines = null;
  const drawnApex = { x: 0, y: 0, z: 0 };
  const drawn = { drawnFor: null, ground: {} };
  const drawnSubject = { drawnFor: null, onGround: undefined };
  let ringRadiusKm = null;
  let ringPlaceKey = '';
  let ringOwned = false;
  // Only the open item's own ring follows its position.
  let ringKey = null;
  function writeRadiusRingPositions(lat, lon, radiusKm, heightM, previous) {
    let positions = previous;
    if (!positions || positions.length !== RING_SEGMENTS + 1) {
      positions = Array.from({ length: RING_SEGMENTS }, () => ({
        x: 0,
        y: 0,
        z: 0,
      }));
      positions.push(positions[0]);
    }
    const radiusM = radiusKm * 1000;
    for (let index = 0; index < RING_SEGMENTS; index++) {
      const bearing = (index * 360) / RING_SEGMENTS;
      destinationPoint(
        lat,
        lon,
        bearing,
        radiusM,
        EARTH_RADIUS_M,
        ringPointScratch,
      );
      fromDegreesInto(
        ringPointScratch.lon,
        ringPointScratch.lat,
        heightM,
        positions[index],
      );
    }
    return positions;
  }
  function disposeSensorWalls() {
    sensorWalls?.dispose();
    sensorWalls = null;
  }
  function drawRing({ requestRender = true } = {}) {
    if (ringCovered || (!ringPositions && !ringVolume)) {
      radiusRing?.dispose();
      radiusRing = null;
      sensorLines = null;
      ringLines = null;
      disposeSensorWalls();
      if (requestRender) rendererOf(viewer)?.requestRender?.();
      return;
    }
    radiusRing ??= rendererOf(viewer)?.draw?.lines?.({
      id: 'context-radius-ring',
      pickable: false,
    });
    if (!radiusRing) return;
    const writeOpts = requestRender ? undefined : NO_REQUEST_RENDER;
    if (ringVolume) {
      ringLines = null;
      const volume = ringVolume;
      if (sensorLines?.[0].positions === volume.footprint)
        radiusRing.upsert(sensorLines, writeOpts);
      else {
        sensorLines = [
          {
            id: 'footprint',
            mode: 'draped',
            clampTo: 'overlay',
            preserveDashOnDepthFail: true,
            positions: volume.footprint,
            widthPx: 1.5,
            style: SENSOR_FOOTPRINT_DASH,
          },
          ...volume.ground.corners.map((_, index) => ({
            id: `ray-${index}`,
            mode: '3d',
            positions: volume.rays.positions.slice(index * 2, index * 2 + 2),
            widthPx: 1,
            style: { kind: 'solid', color: SENSOR_RAY_COLOR },
          })),
        ];
        radiusRing.set(sensorLines);
      }
      sensorWalls ??=
        rendererOf(viewer)?.draw?.meshes?.({
          id: 'context-sensor-volume',
          pickable: false,
        }) ?? null;
      sensorWalls?.upsert(
        [
          {
            id: 'walls',
            origin: volume.walls.origin,
            positions: volume.walls.positions,
            indices: volume.walls.indices,
            color: SENSOR_WALL_COLOR,
            flat: true,
          },
        ],
        writeOpts,
      );
    } else {
      disposeSensorWalls();
      sensorLines = null;
      if (ringLines?.[0].positions === ringPositions) {
        radiusRing.upsert(ringLines, writeOpts);
      } else {
        ringLines = [
          {
            id: 'radius',
            // Over the surface, on the ground or at an aircraft's level.
            mode: 'draped',
            clampTo: 'overlay',
            preserveDashOnDepthFail: true,
            positions: ringPositions,
            widthPx: 1.75,
            style: RING_DASH,
          },
        ];
        radiusRing.set(ringLines);
      }
    }
    if (requestRender) rendererOf(viewer)?.requestRender?.();
  }
  function coverRadiusRing(covered) {
    if (ringCovered === Boolean(covered)) return;
    ringCovered = Boolean(covered);
    drawRing();
  }
  // Aircraft and satellites can be drawn ahead of their last reported fix.
  function trackedCentre(card) {
    if (!card?.moving) return null;
    const id = String(card.identity?.id ?? '');
    const live = store.layerModule?.(card.layerId)?.getTrackedInfo?.();
    if (
      !live ||
      !id ||
      String(live.icao24 ?? live.noradId ?? live.id ?? '') !== id ||
      !Number.isFinite(live.latitude) ||
      !Number.isFinite(live.longitude)
    )
      return null;
    return {
      lat: live.latitude,
      lon: live.longitude,
      altitudeM: live.altitudeM,
      renderAltitudeM: live.renderAltitudeM,
      onGround: live.onGround === true,
      // A satellite's ground-track bearing orients its sensor's footprint.
      ...(Number.isFinite(live.groundTrackDeg) && {
        headingDeg: live.groundTrackDeg,
      }),
    };
  }
  function recordCentre(card) {
    const fresh = store.describe(card.identity);
    if (
      fresh?.key !== card.key ||
      fresh.basis !== 'record' ||
      !Number.isFinite(fresh.lat) ||
      !Number.isFinite(fresh.lon)
    )
      return null;
    return {
      lat: fresh.lat,
      lon: fresh.lon,
      altitudeM: fresh.altitudeM,
      renderAltitudeM: fresh.renderAltitudeM,
      onGround: fresh.onGround === true,
    };
  }
  // The open satellite's imaging sensor from the bundled pack, or null.
  function ringSensor() {
    const card = store.card;
    if (card?.layerId !== 'satellites' || ringKey !== card.key) return null;
    try {
      return store.satellite?.(card.identity?.id)?.sensor?.imaging ?? null;
    } catch {
      return null;
    }
  }
  function clearRingShape() {
    ringPositions = null;
    ringLines = null;
    ringDrawnValid = false;
    ringVolume = null;
  }
  function satelliteLayerOff() {
    if (!ringKey?.startsWith('satellites:')) return false;
    const dm = getDataManager?.();
    if (!dm) return false;
    return !store.liveLayers().some((row) => row.id === 'satellites');
  }
  function readDrawnSatellite(card) {
    if (card?.layerId !== 'satellites' || ringKey !== card.key) return null;
    drawn.drawnFor = card.identity?.id;
    drawn.ground.lat = NaN;
    const at = store
      .layerModule?.('satellites')
      ?.getCockpitPosition?.(drawnApex, drawn);
    if (!at || Number.isFinite(drawn.ground.lat)) return at;
    // Older hosts only return ECEF. Verify the tracked id before using it.
    const tracked = trackedCentre(card);
    const ground = tracked && toLonLatH(at);
    if (!ground) return null;
    Object.assign(drawn.ground, {
      lat: ground.lat,
      lon: ground.lon,
      altitudeM: ground.height,
      headingDeg: tracked.headingDeg,
    });
    return at;
  }
  function readDrawnSubject(card) {
    if (!card?.moving || card.layerId === 'satellites' || ringKey !== card.key)
      return null;
    const reader = store.layerModule?.(card.layerId)?.getTrackedDrawnPosition;
    if (typeof reader !== 'function') return null;
    drawnSubject.drawnFor = card.identity?.id;
    drawnSubject.onGround = undefined;
    return reader(drawnApex, drawnSubject) || null;
  }
  function hasDrawnSubjectReader() {
    const card = store.card;
    if (!card?.moving || card.layerId === 'satellites' || ringKey !== card.key)
      return false;
    return (
      typeof store.layerModule?.(card.layerId)?.getTrackedDrawnPosition ===
      'function'
    );
  }
  function withSensorHeading(centre) {
    // A satellite with no bearing of its own this time keeps the one it
    // had, or takes the one from where it was to where it is.
    if (
      !Number.isFinite(centre.headingDeg) &&
      ringCentre &&
      ringCentreKey === ringKey
    ) {
      const moved =
        ringCentre.lat !== centre.lat || ringCentre.lon !== centre.lon;
      const headingDeg = moved
        ? initialBearingDeg(
            ringCentre.lat,
            ringCentre.lon,
            centre.lat,
            centre.lon,
          )
        : ringCentre.headingDeg;
      if (Number.isFinite(headingDeg)) centre = { ...centre, headingDeg };
    }
    return centre;
  }
  function setRadiusRing(centre, radiusKm, { owned } = {}) {
    if (owned !== undefined) ringOwned = owned;
    // A hand-over of ownership alone leaves the ring as it is.
    if (centre === undefined) return syncRingFollow();
    if (!centre) {
      ringOwned = false;
      ringKey = null;
      ringCentre = null;
      ringCentreKey = null;
      radiusRing?.dispose();
      radiusRing = null;
      sensorLines = null;
      disposeSensorWalls();
      clearRingShape();
      ringRadiusKm = null;
      ringPlaceKey = '';
      syncRingFollow();
      return;
    }
    // Prefer a moving item's drawn/tracked position, then its latest record.
    const card = store.card;
    ringKey = centre.key === undefined ? (card?.key ?? null) : centre.key;
    if (satelliteLayerOff()) {
      setRadiusRing(null);
      return;
    }
    const follows = ringFollowsCard();
    const apex = follows && readDrawnSatellite(card);
    const drawnAt = !apex && follows ? readDrawnSubject(card) : null;
    if (apex) centre = { ...drawn.ground };
    else if (drawnAt) {
      const ground = toLonLatH(drawnAt);
      if (ground) {
        const onGround =
          drawnSubject.onGround !== undefined
            ? drawnSubject.onGround
            : centre.onGround === true;
        centre = {
          lat: ground.lat,
          lon: ground.lon,
          altitudeM: ground.height,
          renderAltitudeM: ground.height,
          onGround,
        };
      } else {
        centre = trackedCentre(card) ?? recordCentre(card) ?? centre;
      }
    } else if (follows)
      centre = trackedCentre(card) ?? recordCentre(card) ?? centre;
    const aircraft = follows && isAircraftCard(card);
    const orbital = !aircraft && inOrbit(centre.altitudeM, centre.onGround);
    if (orbital) centre = withSensorHeading(centre);
    ringCentre = centre;
    ringCentreKey = ringKey;
    const sensor = orbital ? ringSensor() : null;
    const height = orbital
      ? Math.round(centre.altitudeM)
      : centre.onGround
        ? 0
        : ringHeightM(centre.altitudeM ?? centre.renderAltitudeM, aircraft);
    // A satellite's volume also turns with its track (to a tenth of a degree).
    const heading =
      orbital && Number.isFinite(centre.headingDeg)
        ? centre.headingDeg.toFixed(1)
        : '';
    const placeKey = `${centre.lat.toFixed(4)}:${centre.lon.toFixed(4)}:${Math.round(height)}:${heading}:${sensor?.id ?? ''}`;
    if (
      (ringPositions || ringVolume) &&
      (apex && ringVolume
        ? sameApex(apex) &&
          sensor?.id === volumeSensor?.id &&
          centre.headingDeg === volumeHeading
        : drawnAt && ringPositions
          ? sameDrawnPos(drawnAt, centre.onGround === true)
          : placeKey === ringPlaceKey) &&
      radiusKm === ringRadiusKm
    )
      return syncRingFollow();
    ringPlaceKey = placeKey;
    ringRadiusKm = radiusKm;
    if (orbital) {
      ringPositions = null;
      ringLines = null;
      ringDrawnValid = false;
      volumeSensor = sensor;
      volumeHeading = centre.headingDeg;
      ringVolume = sensorVolume(
        {
          lat: centre.lat,
          lon: centre.lon,
          altitudeM: centre.altitudeM,
          headingDeg: centre.headingDeg,
          sensor,
          apex,
          radiusKm,
        },
        ringVolume,
      );
    } else {
      ringVolume = null;
      if (drawnAt) {
        ringDrawnPos.x = drawnAt.x;
        ringDrawnPos.y = drawnAt.y;
        ringDrawnPos.z = drawnAt.z;
        ringDrawnOnGround = centre.onGround === true;
        ringDrawnValid = true;
      } else {
        ringDrawnValid = false;
      }
      ringPositions = writeRadiusRingPositions(
        centre.lat,
        centre.lon,
        radiusKm,
        height,
        ringPositions,
      );
    }
    drawRing();
    syncRingFollow();
  }

  // Poll records for moving items; drawn satellites and aircraft also move on
  // every rendered frame in lockstep with their rendered position.
  const RING_FOLLOW_MS = 4000;
  let ringFollowTimer = null;
  let ringFrameFollowOff = null;
  let ringCameraOff = null;
  function ringFollowsCard() {
    return Boolean(store.card?.moving) && ringKey === store.card.key;
  }
  function followRing() {
    if ((!ringPositions && !ringVolume) || !ringCentre || !ringFollowsCard())
      return;
    readRingPixels();
    setRadiusRing({ ...ringCentre, key: ringKey }, ringRadiusKm);
  }
  function sameApex(at) {
    const { x, y, z } = ringVolume.apex;
    return at.x === x && at.y === y && at.z === z;
  }
  function sameDrawnPos(at, onGround) {
    return (
      ringDrawnValid &&
      at.x === ringDrawnPos.x &&
      at.y === ringDrawnPos.y &&
      at.z === ringDrawnPos.z &&
      onGround === ringDrawnOnGround
    );
  }
  /**
   * Whether the ring, drawn around the subject where it was, would move by
   * less than half a pixel on screen around where it is now. Its points move
   * by no more than the subject did, and are no nearer the eye than the
   * eye's height above them, so they turn by at most that move over that
   * height, seen from the eye; a turn at the frustum's corner moves a point
   * on screen the most, by the focal length over the corner's cos² per
   * radian (`ringPixelsPerRadian`, times the canvas's rows, read each
   * frame). The ring is then left as drawn.
   */
  const RING_STEP_PX = 0.5;
  // Per canvas row: read when the ring starts to follow, when the camera
  // changes, on the ring's four-second follow, and at least every
  // `RING_LENS_MS` while it is left as drawn.
  let ringPixelsPerRadian = 0;
  function readRingPixels() {
    const pose = camera()?.pose?.();
    const half = Math.tan((pose?.fovy ?? 0) / 2);
    const aspect = pose?.aspectRatio > 0 ? pose.aspectRatio : 1;
    // The corner's tan², and 1/cos² = 1 + tan².
    const corner = half * half * (1 + aspect * aspect);
    ringPixelsPerRadian = half > 0 ? (1 + corner) / (2 * half) : 0;
  }
  // Pixels per radian are read again at most this often while the ring
  // follows: a field of view or canvas shape changed moves no camera.
  const RING_LENS_MS = 100;
  let ringLensAt = -Infinity;
  // Past this latitude the ring's far side moves much more than its centre.
  const RING_STEP_MAX_LAT = 80;
  function ringMoveUnseen(at, onGround) {
    if (!ringDrawnValid || onGround !== ringDrawnOnGround) return false;
    const now = performance.now();
    if (now - ringLensAt >= RING_LENS_MS) {
      ringLensAt = now;
      readRingPixels();
    }
    const rows = rendererOf(viewer)?.canvas?.height;
    if (!(ringPixelsPerRadian > 0) || !(rows > 0)) return false;
    const lat = Math.abs(ringCentre?.lat ?? 90);
    if (!(lat < RING_STEP_MAX_LAT)) return false;
    // A ring point on the poleward side moves by up to (1 + r/R·tan φ) times
    // the centre's move (fixed bearings from a centre moved east).
    const spread =
      1 + ((ringRadiusKm * 1000) / 6_356_752) * Math.tan((lat * Math.PI) / 180);
    const movedM =
      spread *
      Math.hypot(
        at.x - ringDrawnPos.x,
        at.y - ringDrawnPos.y,
        at.z - ringDrawnPos.z,
      );
    // The ring now and where it would be drawn are both no higher than this.
    const topM = Math.max(ringCentre?.altitudeM ?? 0, 0) + movedM;
    const nearestM = (camera()?.eyeHeight?.() ?? Number.NaN) - topM;
    if (!(nearestM > 0)) return false;
    return (movedM / nearestM) * ringPixelsPerRadian * rows < RING_STEP_PX;
  }
  function followRingFrame() {
    if (ringCovered || !ringFollowsCard()) return;
    if (ringVolume) {
      const apex = readDrawnSatellite(store.card);
      if (!apex || sameApex(apex)) return;
      const centre = withSensorHeading(drawn.ground);
      volumeHeading = centre.headingDeg;
      ringVolume = sensorVolume(
        { ...centre, apex, sensor: volumeSensor, radiusKm: ringRadiusKm },
        ringVolume,
      );
      Object.assign(ringCentre, centre);
      drawRing({ requestRender: false });
      if (!ringVolume) syncRingFollow();
      return;
    }
    if (!ringPositions || !Number.isFinite(ringRadiusKm)) return;
    const drawnAt = readDrawnSubject(store.card);
    if (!drawnAt) return;
    const onGround =
      drawnSubject.onGround !== undefined
        ? drawnSubject.onGround
        : ringCentre?.onGround === true;
    if (sameDrawnPos(drawnAt, onGround)) return;
    if (ringMoveUnseen(drawnAt, onGround)) return;
    const ground = toLonLatH(drawnAt);
    if (!ground) return;
    const aircraft = isAircraftCard(store.card);
    const height = onGround ? 0 : ringHeightM(ground.height, aircraft);
    ringDrawnPos.x = drawnAt.x;
    ringDrawnPos.y = drawnAt.y;
    ringDrawnPos.z = drawnAt.z;
    ringDrawnOnGround = onGround;
    ringDrawnValid = true;
    ringPositions = writeRadiusRingPositions(
      ground.lat,
      ground.lon,
      ringRadiusKm,
      height,
      ringPositions,
    );
    ringPlaceKey = `${ground.lat.toFixed(4)}:${ground.lon.toFixed(4)}:${Math.round(height)}::`;
    Object.assign(ringCentre, {
      lat: ground.lat,
      lon: ground.lon,
      altitudeM: ground.height,
      renderAltitudeM: ground.height,
      onGround,
    });
    drawRing({ requestRender: false });
  }
  function syncRingFollow() {
    const wanted = Boolean(ringPositions || ringVolume) && ringFollowsCard();
    if (wanted && !ringFollowTimer)
      ringFollowTimer = setInterval(followRing, RING_FOLLOW_MS);
    else if (!wanted && ringFollowTimer) {
      clearInterval(ringFollowTimer);
      ringFollowTimer = null;
    }
    const perFrame = wanted && (Boolean(ringVolume) || hasDrawnSubjectReader());
    if (perFrame && !ringFrameFollowOff) {
      ringFrameFollowOff =
        findFrame(viewer)?.on?.('preRender', followRingFrame) ?? null;
      if (ringFrameFollowOff && !ringCameraOff) {
        readRingPixels();
        ringCameraOff = camera()?.on?.('changed', readRingPixels) ?? null;
      }
    } else if (!perFrame) {
      ringFrameFollowOff?.();
      ringFrameFollowOff = null;
      ringCameraOff?.();
      ringCameraOff = null;
    }
  }
  const stopRingFollow = watch(
    () => [store.card?.key, Boolean(store.locationWithheld)],
    ([key, withheld], [previous] = []) => {
      // Gone, withheld, or a new pick no open view has drawn for: the ring
      // goes with it.
      if (!key || withheld || (key !== previous && !ringOwned))
        setRadiusRing(null);
    },
  );
  // A cold share link (or collapsed Context) can restore a tracked satellite
  // card while SpotConditions.vue is unmounted. Reconcile the 3D sensor cone
  // here after stopRingFollow's cleanup, using the same swath/radius and
  // visibility gates as SpotConditions, yielding immediately once a mounted
  // SpotConditions view claims ownership (`ringOwned === true`).
  const stopRingSatelliteCard = watch(
    [
      () => store.card,
      () => Boolean(cockpitStore.presence?.active),
      () => Boolean(store.locationWithheld),
      contextRadiusVisible,
      contextRadiusKm,
      () => store.layerRevision,
      () => store.managerVersion,
    ],
    ([card, inCockpitNow, withheld, visible, fallbackRadiusKm]) => {
      if (ringOwned) return;
      if (
        !card ||
        card.layerId !== 'satellites' ||
        !inOrbit(card.altitudeM, card.onGround)
      )
        return;
      if (
        !visible ||
        inCockpitNow ||
        withheld ||
        satelliteLayerOff() ||
        !Number.isFinite(card.lat) ||
        !Number.isFinite(card.lon)
      ) {
        if (ringKey === card.key && ringVolume) setRadiusRing(null);
        return;
      }
      const sat = store.satellite?.(card.identity?.id) ?? null;
      const sensor = sat?.sensor;
      let radiusKm = fallbackRadiusKm;
      if (sensor?.swathKm > 0) {
        const altM = Number.isFinite(card.altitudeM)
          ? card.altitudeM
          : Number(sensor.imaging?.altitudeKm) * 1000;
        if (!sensor.imaging || hasDrawableSwath(sensor.imaging, altM)) {
          radiusKm = sensor.swathKm / 2;
        }
      }
      setRadiusRing(
        {
          lat: card.lat,
          lon: card.lon,
          altitudeM: card.altitudeM,
          onGround: card.onGround === true,
          key: card.key,
        },
        radiusKm,
        { owned: false },
      );
    },
    { immediate: true, flush: 'post' },
  );
  // The Cockpit takes the screen: the ring and its follow timer go. When the
  // Cockpit ends after hopping subjects (Orbital View Next/Prev, Bridge View
  // vessel switch, or station-home return), advance a same-layer card to the
  // live selection so Context and its swath cone move to the new subject.
  const stopRingCockpit = watch(
    () => Boolean(cockpitStore.presence?.active),
    (active, wasActive) => {
      if (active) {
        setRadiusRing(null);
        return;
      }
      if (!wasActive) return;
      const card = store.card;
      const selection = currentSelection();
      if (
        card &&
        selection &&
        selection.layerId === card.layerId &&
        !selectsCard(card, selection)
      ) {
        store.advance({ layerId: selection.layerId, id: selection.id });
      }
    },
  );
  // A mission's ring stays while Context is collapsed and the mission stays
  // selected (SpotConditions); it goes once that mission is closed or replaced.
  const stopRingMission = watch(
    () => (missionShown() ? missionCardKey(spaceMissions.mission.id) : null),
    (shown) => {
      if (
        !ringOwned &&
        ringKey?.startsWith('rocket-launches:') &&
        ringKey !== shown
      )
        setRadiusRing(null);
    },
  );

  const stopRingScope = watch(
    () => [store.layerRevision, store.managerVersion],
    () => {
      if (ringVolume && satelliteLayerOff()) {
        setRadiusRing(null);
        return;
      }
      if (
        !ringOwned &&
        (ringPositions || ringVolume) &&
        !store.liveLayers().length
      )
        setRadiusRing(null);
    },
  );
  store.connect({
    selectionCover: () => contextSelectionCover?.() ?? null,
    dataManager: getDataManager,
    cameraRevision: () =>
      (navigationGeneration?.() ?? 0) + (manualCameraInputCount?.() ?? 0),
    creditAirports,
    openPanel,
    flyTo,
    pick,
    flyToPose,
    setRadiusRing,
    hasDrawableSwath,
    coverRadiusRing,
    follow,
    unfollow(card) {
      if (!followsCard(card)) return;
      stopFollowing(viewer);
      store.following = null;
    },
    letGo,
    reselect,
    // Whether the camera shows the card's item; null when it cannot tell.
    onScreen: (card) => {
      const pose = camera()?.pose();
      if (!pose || !Number.isFinite(card?.lat) || !Number.isFinite(card?.lon))
        return null;
      return onScreen(pose, card.lat, card.lon, cardHeightM(card));
    },
    isOpen,
    replaceDockedPhoto(identity, { fromPin }) {
      const current = docked.view;
      if (current?.kind !== 'street' || current.identity.id === identity.id)
        return;
      const layer = getDataManager()?.layers?.get(STREET_LEVEL_LAYER)?.module;
      if (docked.stowed) return false;
      if (!layer?.hasDockedPhoto?.()) return;
      if (layer.canPresentDockedPhoto?.() === false) return false;
      // Show an inactive source's saved pin in Inspect alongside the dock.
      // Opening the pin does not authorize a provider switch or a frame request.
      if (fromPin && !layer.providerStatus?.(identity.id.split(':', 1)[0])?.on)
        return;
      // The restore already announces itself and keeps ownership of the card.
      if (layer.dockedPhotoRestoring?.()) return false;
      const pick = {
        id: identity.id,
        fromPin,
        generation: store.selectionGeneration(),
      };
      dockedCardPick = pick;
      const clearPick = () => {
        if (dockedCardPick === pick) dockedCardPick = null;
      };
      layer.openPhoto(identity.id, { frame: true }).then(clearPick, clearPick);
      return true;
    },
    regionalBrief,
    spotWeather,
    // The renderer's card previews, when it has them.
    previews: () => applicationHooksOf(rendererOf(viewer)).cardPreviews ?? null,
    ask,
    askText,
    cockpit,
    canCockpit: (card) =>
      !store.layerOff(card?.layerId) &&
      (COCKPIT_LAYERS.has(card?.layerId)
        ? Boolean(omnibar.runner) &&
          (card.layerId !== 'satellites' || satelliteRideable(card))
        : rideOffered(card) && !noBridge(card)),
    canFollow: (card, { auto = false } = {}) =>
      (FOLLOWABLE.has(card?.layerId)
        ? (!auto || Boolean(omnibar.runner)) && !neverMoves(card)
        : Boolean(selfFollowing(card))) && !store.layerOff(card.layerId),
    // Where the camera is, so a search prefers what is close by.
    here: () => {
      const pose = camera()?.pose();
      return pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)
        ? { lat: pose.lat, lon: pose.lon }
        : null;
    },
  });
  const offTrackedActivation =
    setTrackedReadoutActivation?.({
      canShow: (identity) =>
        !isContextSelectionBlocked(doc?.body) &&
        Boolean(store.describe(identity)),
      show: showControls,
    }) ?? (() => {});

  // What the camera shows, for the Context panel to describe when nothing is
  // picked: the ground under the middle of the screen, the view's bounds and
  // the height. Read when the camera settles, not every frame. `settled` is
  // false for a read taken while the camera is still moving.
  let hasCameraSnapshot = false;
  const motionPending = ref(false);
  let groundPoint = null;
  let groundRead = 0;
  const usableHeight = (height) =>
    Number.isFinite(height) && height > -500 && height < 9000;
  function readGround(settled) {
    const read = ++groundRead;
    if (!groundPoint) return null;
    const heights = heightsOf(viewer);
    const sampled = heights.now(groundPoint, { against: 'terrain' });
    if (sampled !== 0) return usableHeight(sampled) ? sampled : null;
    // The ellipsoid also reports zero. At a settled point, ask for a sample
    // that distinguishes measured sea level from the ellipsoid fallback.
    if (settled && inspectOpen()) {
      heights
        .batch([groundPoint], { against: 'terrain', ellipsoidMisses: true })
        .then(([height]) => {
          if (
            disposed ||
            read !== groundRead ||
            motionPending.value ||
            !inspectOpen() ||
            !store.view ||
            !usableHeight(height) ||
            store.view.groundM === height
          )
            return;
          store.setView({ ...store.view, groundM: height });
        })
        .catch(() => {});
    }
    return null;
  }
  /** The view's corners from `hitAt(x, y)`, the ground at a normalized point. */
  function readScreenCorners(hitAt) {
    const corners = SCREEN_CORNERS.map(([x, y]) => {
      const hit = hitAt(x, y);
      return hit ? { lat: hit.lat, lon: hit.lon } : null;
    });
    // A hit lower on a side keeps its plane. The horizon supplies the top edge.
    if (corners[1] && corners[2]) {
      for (const [i, x] of [
        [0, 0],
        [3, 1],
      ]) {
        if (corners[i]) continue;
        for (const y of SIDE_ROWS) {
          const hit = hitAt(x, y);
          if (!hit) continue;
          corners[i] = { lat: hit.lat, lon: hit.lon, edge: true };
          break;
        }
      }
    }
    return corners.every(Boolean) ? corners : null;
  }
  const vector = (v) =>
    [v?.x, v?.y, v?.z].every(Number.isFinite)
      ? { x: v.x, y: v.y, z: v.z }
      : null;
  function viewFrustum(pose) {
    if (
      pose.frameIsIdentity === false ||
      !Number.isFinite(pose.fovy) ||
      !Number.isFinite(pose.aspectRatio)
    )
      return null;
    const [position, direction, right, up] = [
      pose.position,
      pose.direction,
      pose.right,
      pose.up,
    ].map(vector);
    if (!position || !direction || !right || !up) return null;
    const tanY = Math.tan(pose.fovy / 2);
    return {
      position,
      direction,
      right,
      up,
      tanY,
      tanX: tanY * pose.aspectRatio,
    };
  }
  // Each read is numbered; an answer from the GPU publishes only if no read
  // came after it. A camera change after a settled read's request leaves its
  // answer unsettled: the camera is moving again.
  let viewRead = 0;
  let cameraChanges = 0;
  const readView = ({ settled = !moving && quiet === null } = {}) => {
    // The opening flies the camera in from far out. Reading the view picks the
    // screen's centre and corners from the GPU and redraws Context, which cost
    // its frames time for a view nobody can read yet; it is read once the
    // opening ends (stopOpeningWatch below).
    if (openingPlaying()) return;
    const port = camera();
    const inspect = inspectShown();
    if (!port || (!inspect && doc?.activeElement?.id !== 'gev-omnibar-input'))
      return;
    const pose = port.pose();
    // An invalid pose keeps the previous snapshot and leaves the motion fence set.
    if (![pose.lat, pose.lon, pose.height].every(Number.isFinite)) return;
    const read = ++viewRead;
    const footprint = port.viewRectangle();
    const manualInputCount = manualCameraInputCount?.() ?? 0;
    // Inspect's centre and corners come from one drawn frame, read without
    // waiting on the GPU where the renderer can.
    const pending = inspect ? pickWorldAsync?.(viewer, VIEW_POINTS) : null;
    if (!pending) {
      const hitAt = (x, y) => pickWorld?.(viewer, x, y);
      publishView(
        { pose, footprint, manualInputCount, inspect, settled },
        hitAt,
      );
      return;
    }
    const changes = cameraChanges;
    // A later read publishes instead; a hidden Inspect is read again when it
    // shows. Either way this answer, or its failure, is dropped.
    const dropped = () => disposed || read !== viewRead || !inspectShown();
    const publish = (hitAt) =>
      publishView(
        {
          pose,
          footprint,
          manualInputCount,
          inspect,
          settled: settled && changes === cameraChanges,
        },
        hitAt,
      );
    pending
      .then(
        (hits) => {
          // Null: the renderer went away first.
          if (!hits || dropped()) return;
          const byPoint = new Map(
            VIEW_POINTS.map(([x, y], i) => [`${x},${y}`, hits[i] ?? null]),
          );
          publish((x, y) => byPoint.get(`${x},${y}`));
        },
        () => {
          // A failed read: the newest picks synchronously, point by point as
          // the synchronous read does (side rows only for a missed top corner).
          if (dropped()) return;
          publish((x, y) => pickWorld?.(viewer, x, y));
        },
      )
      // Publishing throws as on the synchronous path, where the camera
      // port reports a listener's throw as uncaught.
      .catch(reportUncaught);
  };
  /** Publish a view read: its camera, and the ground from `hitAt(x, y)`. */
  function publishView(
    { pose, footprint, manualInputCount, inspect, settled },
    hitAt,
  ) {
    const middle = hitAt(0.5, 0.5);
    const center = middle
      ? { lat: middle.lat, lon: middle.lon }
      : { lat: pose.lat, lon: pose.lon };
    const rect = footprint ?? {
      west: -180,
      south: -90,
      east: 180,
      north: 90,
    };
    groundPoint = inspect && middle ? center : null;
    hasCameraSnapshot = true;
    store.setView(
      {
        center,
        rect,
        groundFootprint: footprint != null || middle != null,
        corners: inspect ? readScreenCorners(hitAt) : null,
        heightM: pose.height,
        groundM: readGround(settled),
        // Horizon tests use the camera position even when the view is tilted.
        eye: { lat: pose.lat, lon: pose.lon },
        // The camera's frame, for aircraft in a view with only sky in it.
        frustum: inspect ? viewFrustum(pose) : null,
        manualInputCount,
        // Keep the camera's orientation so the view can be pinned.
        pose: {
          lon: pose.lon,
          lat: pose.lat,
          height: pose.height,
          heading: pose.heading,
          pitch: pose.pitch,
          roll: pose.roll,
        },
      },
      { settled },
    );
    // Release the weather motion fence only after a valid settled snapshot.
    if (settled) motionPending.value = false;
  }
  let lastRead = 0;
  let trailing = null;
  let quiet = null;
  let moving = false;
  let settleTimer = null;
  let settleLast = null;
  let settleRestSamples = 0;
  let settleSettled = false;
  const stopQuiet = () => {
    clearTimeout(quiet);
    quiet = null;
  };
  const readPoseSample = (port) => {
    const pose = port?.pose?.();
    const position = vector(pose?.position);
    const direction = vector(pose?.direction);
    if (!position || !direction) return null;
    return {
      position,
      direction,
      up: vector(pose?.up),
      fovy: Number.isFinite(pose?.fovy) ? pose.fovy : null,
      aspectRatio: Number.isFinite(pose?.aspectRatio) ? pose.aspectRatio : null,
    };
  };
  const samePoseSample = (a, b) =>
    Boolean(
      a &&
      b &&
      nearVector(a.position, b.position, CAMERA_SETTLE_POSITION_TOLERANCE_M) &&
      nearVector(a.direction, b.direction, CAMERA_SETTLE_DIRECTION_TOLERANCE) &&
      ((a.up === null && b.up === null) ||
        (a.up !== null &&
          b.up !== null &&
          nearVector(a.up, b.up, CAMERA_SETTLE_DIRECTION_TOLERANCE))) &&
      nearNumber(a.fovy, b.fovy, CAMERA_SETTLE_LENS_TOLERANCE) &&
      nearNumber(a.aspectRatio, b.aspectRatio, CAMERA_SETTLE_LENS_TOLERANCE),
    );
  const stopSettleWatch = () => {
    clearTimeout(settleTimer);
    settleTimer = null;
    settleLast = null;
    settleRestSamples = 0;
    settleSettled = false;
  };
  const scheduleSettleWatch = (delayMs) => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(sampleSettle, delayMs);
  };
  const unsettleWatch = () => {
    if (!settleSettled) return;
    settleSettled = false;
    moving = true;
    motionPending.value = true;
    stopQuiet();
  };
  const rearmSettleWatch = () => {
    settleRestSamples = 0;
    const sample = readPoseSample(camera());
    if (!sample) {
      stopSettleWatch();
      return;
    }
    settleLast = sample;
    unsettleWatch();
    scheduleSettleWatch(CAMERA_SETTLE_SAMPLE_MS);
  };
  const sampleSettle = () => {
    settleTimer = null;
    if (disposed) return;
    const port = camera();
    const sample = readPoseSample(port);
    if (!sample) {
      stopSettleWatch();
      return;
    }
    if (openingPlaying() || port.flying) {
      settleLast = sample;
      settleRestSamples = 0;
      unsettleWatch();
      scheduleSettleWatch(CAMERA_SETTLE_SAMPLE_MS);
      return;
    }
    const atRest = settleLast !== null && samePoseSample(sample, settleLast);
    if (atRest) {
      if (settleRestSamples < CAMERA_SETTLE_IDLE_AFTER_SAMPLES) {
        settleRestSamples += 1;
      }
      if (settleRestSamples >= CAMERA_SETTLE_REST_SAMPLES && !settleSettled) {
        settleSettled = true;
        moving = false;
        clearTimeout(trailing);
        trailing = null;
        stopQuiet();
        readView({ settled: true });
      }
    } else {
      settleLast = sample;
      settleRestSamples = 0;
      unsettleWatch();
    }
    scheduleSettleWatch(
      settleSettled && settleRestSamples >= CAMERA_SETTLE_IDLE_AFTER_SAMPLES
        ? CAMERA_SETTLE_IDLE_SAMPLE_MS
        : CAMERA_SETTLE_SAMPLE_MS,
    );
  };
  const startSettleWatch = () => {
    stopSettleWatch();
    const sample = readPoseSample(camera());
    if (!sample) return;
    settleLast = sample;
    scheduleSettleWatch(CAMERA_SETTLE_SAMPLE_MS);
  };
  const onChanged = () => {
    cameraChanges++;
    motionPending.value = true;
    clearTimeout(trailing);
    stopQuiet();
    if (settleTimer !== null) rearmSettleWatch();
    // A view jump can settle without moveEnd; an ongoing move settles on moveEnd
    // or the drift-tolerant watcher.
    if (!moving) {
      quiet = setTimeout(() => {
        quiet = null;
        readView();
      }, 1200);
    }
    // Following and panning publish at most once a second while moving.
    const now = performance.now();
    if (now - lastRead >= 1000) {
      lastRead = now;
      readView({ settled: false });
      return;
    }
    trailing = setTimeout(
      () => {
        lastRead = performance.now();
        readView({ settled: false });
      },
      1000 - (now - lastRead),
    );
  };
  let cameraOff = [];
  const listen = () => {
    const port = camera();
    if (!port || cameraOff.length) return;
    cameraOff = [
      port.on('moveStart', () => {
        cameraChanges++;
        moving = true;
        motionPending.value = true;
        stopQuiet();
        readView();
        startSettleWatch();
      }),
      port.on('moveEnd', () => {
        stopSettleWatch();
        moving = false;
        motionPending.value = true;
        clearTimeout(trailing);
        trailing = null;
        stopQuiet();
        readView();
      }),
      port.on('flightEnd', () => {
        clearTimeout(trailing);
        trailing = null;
        stopQuiet();
        const flying = Boolean(camera()?.flying);
        if (flying) motionPending.value = true;
        if (settleTimer !== null) rearmSettleWatch();
        else if (moving || flying) startSettleWatch();
        readView(flying ? { settled: false } : undefined);
      }),
      port.on('changed', onChanged),
    ];
    const globe = findGlobe(viewer);
    if (globe?.on) {
      let pending = globe.isSettled?.('terrain') === false;
      let version = globe.surfaceVersion?.();
      cameraOff.push(
        globe.on('progress', ({ terrainPending }) => {
          const nextVersion = globe.surfaceVersion?.();
          const changed =
            nextVersion !== version || (pending && terrainPending === 0);
          pending = terrainPending > 0;
          version = nextVersion;
          if (
            !changed ||
            !groundPoint ||
            motionPending.value ||
            !inspectOpen() ||
            !store.view
          )
            return;
          const groundM = readGround(true);
          if (groundM !== store.view.groundM)
            store.setView({ ...store.view, groundM });
        }),
      );
    }
  };
  listen();
  const firstRead = setTimeout(() => {
    listen();
    readView();
  }, 0);
  // The Omnibar's nearby suggestions also need a fresh center even with
  // Context closed. Its focus event requests one camera read.
  const onSearchFocus = (event) => {
    if (event.target?.id === 'gev-omnibar-input') readView();
  };
  doc?.addEventListener('focusin', onSearchFocus);
  const stopOpeningWatch = subscribeOpeningState((active) => {
    if (!active) readView();
  });
  // Returning to Inspect, or Inspect coming on screen (the phone's Context
  // sheet, a covering mode or the event panel going), refreshes its footprint
  // even if the camera is now still. The body's mode classes and sheet are not
  // reactive: an observer counts their changes. The event panel's class on the
  // rail follows its store after the render, so each change is looked at
  // again once the DOM is updated.
  const bodyModes = ref(0);
  const bhote = useBhoteKoshiPanelStore(pinia);
  const bodyWatch =
    doc?.body && globalThis.MutationObserver
      ? new MutationObserver(() => bodyModes.value++)
      : null;
  bodyWatch?.observe(doc.body, {
    attributeFilter: ['class', MOBILE_SHEET_ATTR],
  });
  let wasShown = inspectShown();
  const checkShown = () => {
    const shown = inspectShown();
    if (disposed || shown === wasShown) return;
    wasShown = shown;
    if (shown) readView();
    else {
      groundPoint = null;
      groundRead++;
    }
  };
  const stopViewWatch = watch(
    () => [inspectOpen(), bodyModes.value, bhote.visiblePanel],
    () => {
      checkShown();
      nextTick(checkShown);
    },
  );

  const stopInspectorWatchers = [];
  let weather;
  let imagery;
  if (inspector) {
    const missions = useSpaceMissionsStore(pinia);
    const shown = () => store.inspector.shown;
    const mountId = () => store.inspector.mountId;
    const manager = () => {
      // A replacement can reveal a new registry without a feed update.
      void store.managerVersion;
      return getDataManager?.() ?? null;
    };
    const globe = () => store.scopeTier?.globe ?? isGlobeView(store.view);
    const countInputs = [
      shown,
      () => store.layerRevision,
      () => missions.enabled,
      () => store.inspectorPulse,
    ];
    const metadataInputs = [...countInputs, manager, globe];
    const metadataReady = ref(false);
    const countSample = shallowRef(null);
    let appliedSample = { inputs: metadataInputs.map((read) => read()) };
    const readCurrentInput = () => ({
      center: hasCameraSnapshot && !globe() ? store.view?.center : null,
      moving: motionPending.value,
      shown: store.readViewContextShown(),
      mountId: mountId(),
    });
    store.publishInspectorRows([]);
    store.publishViewWeather(null);
    weather = createViewWeather({
      ...inspector.weatherClock,
      read: store.readWeather,
      readCurrentInput,
      publish: store.publishViewWeather,
    });

    stopInspectorWatchers.push(
      watch(
        countSample,
        (sample) => {
          // Finish the current flush before admitting a count request: a
          // post-flush callback can still replace the manager or view.
          queueMicrotask(() => {
            if (
              disposed ||
              !sample ||
              sample !== countSample.value ||
              sample === appliedSample
            )
              return;
            const { inputs } = sample;
            const live = metadataInputs.map((read) => read());
            if (inputs[countInputs.length] !== live[countInputs.length]) {
              store.syncDataManager();
              return;
            }
            if (inputs.some((value, index) => value !== live[index])) return;
            const [visible] = inputs;
            appliedSample = sample;
            if (!visible || !store.readViewContextShown()) {
              inspector.counts.update({ shown: false });
              return;
            }
            // The worldwide summary shows in every view: a shown panel asks.
            inspector.counts.update({ shown: true });
          });
        },
        { flush: 'post' },
      ),
      // Render and focus recovery share a pre-flush sample when visibility,
      // layers, the pulse or globe scale changes. Only the latest is applied.
      watch(
        [metadataReady, ...metadataInputs],
        ([, ...inputs], [initialized, ...previous]) => {
          if (inputs[0]) store.publishInspectorRows(store.allLayers());
          const pending =
            countSample.value && countSample.value !== appliedSample;
          if (
            !initialized ||
            pending ||
            inputs.at(-1) !== previous.at(-1) ||
            inputs
              .slice(0, countInputs.length)
              .some((value, index) => value !== previous[index])
          )
            countSample.value = { inputs };
        },
      ),
      watch(
        [
          shown,
          mountId,
          () => store.view,
          motionPending,
          () => store.inspectorPulse,
        ],
        (current, previous) => {
          const input = readCurrentInput();
          weather.update(input);
          if (
            input.shown &&
            previous.length &&
            current.at(-1) !== previous.at(-1)
          )
            weather.pulse();
        },
        { immediate: true, flush: 'post' },
      ),
    );
    // Recent Imagery row: its on/off switch comes from the Inspector rows already published.
    const imageryModule = () =>
      manager()?.layers?.get('recent-imagery')?.module;
    imagery = createViewImagery({
      search: (box, options) => imageryModule().readClearDays(box, options),
      rank: (answer, view) => imageryModule().clearDayIn(answer, view),
      publish: store.publishViewImagery,
    });
    stopInspectorWatchers.push(
      watch(
        [
          shown,
          () => store.view,
          () => store.scopeTier,
          motionPending,
          () => store.inspectorRows,
          () => store.card,
          () => contextNeedle.value,
        ],
        () => {
          const row = store.inspectorRows.find(
            ({ id }) => id === 'recent-imagery',
          );
          const clearWindow = imageryModule()?.clearDayWindow?.() ?? null;
          imagery.update({
            shown:
              store.readViewContextShown() &&
              !store.card &&
              !contextNeedle.value &&
              layerOfferable(row) &&
              clearWindow !== null,
            layerOn: Boolean(row?.enabled),
            moving: motionPending.value,
            view: hasCameraSnapshot ? store.view : null,
            tier: store.scopeTier,
            clearWindow,
          });
        },
        { immediate: true, flush: 'post' },
      ),
    );
    // Keep loaded counts even while Inspect is closed or showing a card.
    stopInspectorWatchers.push(
      watch(
        [() => store.layerRevision, () => store.inspectorRows, manager],
        ([, , dm]) => {
          if (!dm?.layers?.size) return;
          // While Inspect shows, its published rows are this read: no second
          // one. A layer registered local-only keeps its state on this machine.
          recordLoadedCounts(
            shown() ? store.inspectorRows : store.allLayers(dm),
            (id) =>
              !dm.isLocalOnly?.(id) &&
              layerKindOf(dm.layers.get(id)?.module) === 'items',
          );
        },
        { immediate: true, flush: 'post' },
      ),
    );
    // Let a manager attached later in setup join the first pre-flush sample.
    metadataReady.value = true;
  }

  // Keep the card's "following" in step with the camera: it says Following
  // while the camera follows the card's own item (the follow's key names
  // it) and not otherwise, whoever started or ended the follow. A layer
  // switching what it follows lets go for a moment and takes hold again in
  // the same turn, so this is checked once that settles.
  let followCheck = 0;
  const offFollow = onFollowChanged(viewer, () => {
    clearTimeout(followCheck);
    const card = store.card;
    // Taking hold of the card's item shows at once; letting go waits a
    // moment, in case the layer is only switching follows.
    if (followsCard(card)) {
      store.following = card.key;
      return;
    }
    followCheck = setTimeout(() => {
      const now = store.card;
      store.following = followsCard(now) ? now.key : null;
    }, 250);
  });
  // A card opened on what the camera already follows (the copy a train's
  // follow moved to) says so at once: no follow change announces it.
  const offCardFollow = watch(
    () => store.card?.key,
    () => {
      if (followsCard(store.card)) store.following = store.card.key;
    },
    { flush: 'sync' },
  );

  // Custom layers open the card through ui/contextCard.js. Also passively adopt
  // direct satellite selections (e.g. trackById / pickById / voice / Omnibar)
  // into entityCardStore without forcing a collapsed Context panel open so 3D
  // imaging sensor cones hydrate reliably on every tracking entry path.
  const offSelection = onSelectionChanged((selection, previous) => {
    _mapSelectionChanged(selection, previous);
    if (
      !inCockpit() &&
      !cockpitStore.presence?.active &&
      selection?.layerId === 'satellites' &&
      selection.id !== null &&
      selection.id !== undefined
    ) {
      const id = String(selection.id);
      if (
        store.card?.layerId !== 'satellites' ||
        String(store.card?.identity?.id ?? '') !== id
      ) {
        store.select(
          { layerId: 'satellites', id },
          { fly: false, follow: false, reveal: false, openPanel: false },
        );
      }
    }
  });
  const offCard = _connectContextCard({
    // Nothing opens in Cockpit, as for a click.
    select: (item) => !inCockpit() && store.select(item),
    clear: (match) => {
      if (match && typeof match === 'object') {
        if (!store.card) return false;
        if (match.layerId && store.card.layerId !== match.layerId) return false;
        if (
          match.id != null &&
          String(store.card.identity?.id ?? '') !== String(match.id)
        )
          return false;
      }
      store.clear();
      return true;
    },
  });

  // Drawn shapes take no picks: a click on one lands on the ground under it,
  // and the annotation engine names the shape there. The reach around a pin,
  // a line or an edge is a few pixels, in metres at the click.
  const drawnShapeUnder = (event, annotations) => {
    if (!annotations?.drawnMarkAt || !annotations.count?.()) return null;
    const ground = event.ground();
    const at = ground && toLonLatH(ground);
    if (!at) return null;
    const metresPerPx = cssMetersPerPixel(
      findCamera(viewer)?.pose?.() ?? null,
      ground,
      Number(canvasOf(viewer)?.clientHeight) || 0,
    );
    return annotations.drawnMarkAt(
      at,
      Number.isFinite(metresPerPx) ? DRAWN_SHAPE_REACH_PX * metresPerPx : 0,
    );
  };

  // A click on anything a layer can identify opens its card. The input
  // dispatcher hands every subscriber the same click, picked once before
  // any layer acts on it, and only while no tool holds the pointer.
  const offClick = inputFor(viewer).onClick((event) => {
    // Cockpit has its own picks, and Context is hidden while it runs. A
    // camera drag never selects, even if it ends over something.
    if (inCockpit() || !isTrackingSelectionGesture(event.gesture)) return;
    // A card or label painted on top is its layer's click, read once per
    // click so every layer agrees: Context names nothing under it and keeps
    // its own card as it is.
    const claimed = clickCard(event);
    if (claimed) {
      // A click on the current item's own label reveals it without a new
      // selection. A feed refreshing the same item has no click to reveal.
      if (
        store.card &&
        claimed.sourceId === store.card.layerId &&
        claimed.entryId === store.card.identity?.id
      ) {
        if (missionShown()) spaceMissions.layer?.deselectMission?.();
        revealCurrentCard();
      }
      return;
    }
    // A feature of a file the person imported is an area of their own: it
    // opens its page in Context ▸ Areas (geoFileImport.js names it).
    const imported = globalThis.window?.__gevGeoImport?.featureAtHit?.(
      event.hit,
    );
    if (imported) {
      globalThis.window?.__gevAnnotations?.deselect?.();
      areas.openArea(`import:${imported.importId}:${imported.index}`);
      return;
    }
    const identity = resolvePickedContext(event.hit, {
      dataManager: getDataManager(),
    });
    if (identity) {
      if (identity.layerId === STREET_LEVEL_LAYER) return;
      // The layer's own click selects and centres it; the card only opens
      // (src/data/clickSelect.js).
      const picked =
        identity.layerId === 'ais-live-vessels'
          ? { ...identity, vesselId: identity.id }
          : identity;
      globalThis.window?.__gevAnnotations?.deselect?.();
      store.select(picked, { follow: false });
      return;
    }
    // A click on open ground, sea or sky lets go of what was selected. A
    // click on something else Context cannot describe (a label, a trail)
    // leaves the card as it is.
    // Only a clean click lets go, as the layers' own clicks do; Context then
    // describes the view (its place header pins the view itself).
    // Where the selection's slide began, it is a second click on it.
    if (
      event.surface &&
      isTrackingClickGesture(event.gesture) &&
      !slidingSelectionAt(event.position)
    ) {
      // A shape the person drew lies on the ground: a click on it selects
      // it and opens its card, as a click on its label does.
      const annotations = globalThis.window?.__gevAnnotations;
      const drawnId = drawnShapeUnder(event, annotations);
      if (drawnId && annotations.select?.(drawnId)) {
        doc?.dispatchEvent?.(
          new CustomEvent(DRAW_MARK_DETAILS_EVENT, {
            detail: { id: drawnId },
          }),
        );
        return;
      }
      store.clear();
      annotations?.deselect?.();
    }
  });

  // A camera pick brings its card forward in Context's Inspect view.
  const onCameraPicked = ({ detail }) => {
    const id = detail?.cameraId;
    if (!id || inCockpit()) return;
    if (store.card?.layerId === 'cctv' && store.card.identity?.id === id) {
      if (
        missionShown() &&
        (detail.explicitReselection || !store.missionKeptOver())
      )
        spaceMissions.layer?.deselectMission?.();
      revealCurrentCard();
      return;
    }
    store.select({ layerId: 'cctv', id: String(id) });
  };
  doc?.addEventListener(CCTV_SELECTED_EVENT, onCameraPicked);

  // An accepted photo pick reveals its card. Viewer steps advance their
  // existing card without changing the visible panel or phone sheet.
  let photoRequest = null;
  // The generation of the bridge's own last photo card.
  let photoCardGeneration = null;
  const onStreetPhotoRequest = ({ detail }) => {
    photoRequest = {
      id: detail.requestId,
      cover: detail.cover,
      generation: store.selectionGeneration(),
      ownsPick: store.claimDeferredPick(),
    };
  };
  const onStreetPhoto = ({ detail }) => {
    const id = detail?.id;
    if (!id || inCockpit()) return;
    const requestId = detail.requestId;
    const requestGeneration =
      requestId != null &&
      photoRequest?.id === requestId &&
      photoRequest.ownsPick()
        ? photoRequest.generation
        : null;
    const key = streetLevelCardKey(id);
    const identity = {
      layerId: STREET_LEVEL_LAYER,
      id: String(id),
      lat: detail.lat,
      lon: detail.lon,
    };
    const priorDock = docked.view?.kind === 'street' ? docked.view : null;
    if (priorDock && priorDock.key !== key) dockStreetPhoto(identity);
    // Bring the selected photo forward in Inspect.
    const showInspector = (extra = {}) =>
      globalThis.dispatchEvent?.(
        new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
          detail: { inspect: true, ...extra },
        }),
      );
    function selectAcceptedPick() {
      if (requestGeneration !== store.selectionGeneration()) return;
      if (
        isContextRailCovered(doc?.body) &&
        exitContextSelectionView?.(photoRequest.cover) !== true
      )
        return;
      const reveal = !contextShown();
      if (store.card?.key === key) {
        if (missionShown()) spaceMissions.layer?.deselectMission?.();
        if (reveal) openPanel();
      } else if (!store.select(identity, { reveal })) return;
      showInspector({ card: true });
      photoCardGeneration = store.selectionGeneration();
    }
    // A restored link owns its final reveal. Acceptance alone must not switch tabs.
    if (
      detail.origin === 'programmatic' &&
      !detail.explicit &&
      !doc?.body?.classList.contains('ui-embed')
    )
      return;
    // The person selected a different surface while a row OPEN was pending.
    if (detail.revealFromOpen === false) return;
    if (
      detail.revealFromOpen === true &&
      !doc?.body?.classList.contains('ui-embed')
    )
      return selectAcceptedPick();
    // A voice request to show Street Level names the photo already open:
    // its card comes up while Context is on screen.
    if (detail.explicit === true) {
      if (contextShown()) {
        showInspector({ card: true });
        if (
          store.card?.key !== key &&
          store.select(identity, { reveal: false })
        )
          photoCardGeneration = store.selectionGeneration();
      }
      return;
    }
    if (priorDock) {
      if (priorDock.key === key) return;
      if (
        dockedCardPick?.generation === store.selectionGeneration() &&
        dockedCardPick.id === detail.cardPhotoId
      ) {
        store.select(identity, {
          fromPin: dockedCardPick.fromPin,
          follow: false,
        });
        photoCardGeneration = store.selectionGeneration();
        return;
      }
      if (store.card?.key !== priorDock.key) return;
      if (requestId == null) {
        if (store.advance(identity))
          photoCardGeneration = store.selectionGeneration();
        return;
      }
    }
    const now = store.selectionGeneration();
    if (requestId == null) {
      if (store.card?.key === key) {
        if (isContextSurfaceVisible(doc?.body)) photoCardGeneration = now;
      } else if (
        store.card?.layerId === STREET_LEVEL_LAYER &&
        photoCardGeneration === now
      ) {
        store.advance(identity);
      }
      return;
    }
    if (
      requestGeneration != null &&
      detail.cardPhotoId &&
      store.card?.key === streetLevelCardKey(detail.cardPhotoId)
    ) {
      if (store.card.key === key || store.advance(identity))
        photoCardGeneration = now;
      return;
    }
    selectAcceptedPick();
  };
  doc?.addEventListener(STREET_LEVEL_PHOTO_REQUEST_EVENT, onStreetPhotoRequest);
  doc?.addEventListener(STREET_LEVEL_PHOTO_EVENT, onStreetPhoto);

  // A fire kept drawn past the FIRMS filter (picked from Context's "outside
  // the filter" list) goes back to the filter once its card closes.
  const offRevealedFire = watch(
    () =>
      store.card?.layerId === 'local-firms' ? store.card.identity?.id : null,
    (id) => {
      const module = getDataManager()?.layers?.get?.('local-firms')?.module;
      const kept = module?.revealedFireKey?.();
      if (kept && kept !== id) module.revealFire(null);
    },
  );

  let releasingCardMarker = false;
  // Let go of the departing card's marker if the layer still holds that item.
  const offCardSelection = watch(
    () => {
      const card = store.card;
      return card && CARD_HELD_SELECTIONS.has(card.layerId)
        ? `${card.layerId}:${card.identity?.id}`
        : null;
    },
    (_id, previous) => {
      if (!previous) return;
      const separator = previous.indexOf(':');
      const module = getDataManager()?.layers?.get?.(
        previous.slice(0, separator),
      )?.module;
      const id = previous.slice(separator + 1);
      if (!module?.isSelected?.(id)) return;
      releasingCardMarker = true;
      try {
        module.clearSelection?.(id);
      } finally {
        releasingCardMarker = false;
      }
    },
    { flush: 'sync' },
  );

  // Layers that select through the context store (GeoJSON sites, fires,
  // installations) announce it; their selection opens the card too.
  const onSelected = ({ detail: record }) => {
    if (!record?.layerId || inCockpit()) return;
    if (record.layerId === 'news' && record.fromNewsList) return;
    const vesselId =
      record.layerId === 'ais-live-vessels'
        ? record.properties?.vesselId
        : null;

    const id = vesselId ? String(vesselId) : record.id;
    // A layer can echo a card selection. Keep pin ownership and Back history.
    const currentId = store.card?.identity?.id;
    // Ids may carry a kind prefix ("earthquake:", "perimeter:"): the same
    // item under either form is the open card.
    const prefix = {
      earthquakes: 'earthquake:',
      'fire-perimeters': 'perimeter:',
    }[record.layerId];
    const bare = (value) => {
      const key = String(value ?? '');
      return prefix && key.startsWith(prefix) ? key.slice(prefix.length) : key;
    };
    if (
      store.card?.layerId === record.layerId &&
      (currentId === id || bare(currentId) === bare(id))
    ) {
      if (missionShown() && !store.missionKeptOver() && !reselecting)
        spaceMissions.layer?.deselectMission?.();
      return;
    }
    store.select({
      layerId: record.layerId,
      id,
      ...(vesselId ? { vesselId: String(vesselId) } : {}),
      label: record.label || record.properties?.name,
      lat: record.latitude,
      lon: record.longitude,
    });
  };
  globalThis.addEventListener?.('gev:entity-selected', onSelected);

  // Esc on the map itself (focus on the page or the globe) clears the pick
  // first, as it does inside Context. Every other Esc owner keeps its own:
  // Cockpit, dialogs (a camera's enlarged view among them), a control that
  // takes its own Esc (data-owns-escape), a phone sheet (which closes
  // first), panels and fields. Pins stay until unpinned.
  const onKey = (event) => {
    if (
      event.key !== 'Escape' ||
      event.shiftKey ||
      event.defaultPrevented ||
      event.isComposing
    )
      return;
    const mission = missionShown();
    if (
      (!store.card && !mission) ||
      inCockpit() ||
      scenes.panel?.running ||
      isStreetViewerExpanded()
    )
      return;
    const target = event.target;
    if (target?.closest?.('[data-owns-escape], dialog, [role="dialog"]'))
      return;
    const onMap =
      !target ||
      target === doc?.body ||
      target === doc?.documentElement ||
      Boolean(target.closest?.('canvas, .cesium-widget'));
    if (!onMap) return;
    if (doc?.body?.hasAttribute?.('data-mobile-sheet')) return;
    if (doc?.querySelector?.(ESCAPE_OWNING_DIALOGS)) return;
    event.preventDefault();
    if (mission) store.escapeMission();
    else store.clear();
  };
  doc?.addEventListener?.('keydown', onKey);

  // Deliberate programmatic clears (stop_tracking, Escape, layer clear) clear
  // the Inspector card too; feed evictions keep last-known values on screen.
  const onSelectionCleared = ({ detail }) => {
    if (releasingCardMarker || !detail?.layerId || detail.reason === 'evicted')
      return;
    if (store.card?.layerId === detail.layerId) store.clear();
  };
  globalThis.addEventListener?.(
    'gev:entity-selection-cleared',
    onSelectionCleared,
  );

  // Selecting an annotation focuses that mark; dismiss any unrelated entity
  // card (flights, vessels, cameras) while keeping a place card intact.
  const onAnnotationSelected = () => {
    if (!store.card) return;
    const isPlace =
      store.card.kind === 'place' || store.card.identity?.layerId === 'place';
    if (!isPlace) store.clear();
  };
  globalThis.addEventListener?.(
    'gev:annotation-selected',
    onAnnotationSelected,
  );

  return () => {
    if (disposed) return;
    disposed = true;
    stopRingFollow();
    stopRingSatelliteCard();
    stopRingCockpit();
    stopRingScope();
    stopRingMission();
    clearInterval(ringFollowTimer);
    ringFollowTimer = null;
    setRadiusRing(null);
    for (const stop of stopInspectorWatchers) stop();
    weather?.stop();
    imagery?.stop();
    inspector?.counts.stop();
    if (inspector) {
      store.publishInspectorRows([]);
      store.publishViewWeather(null);
      store.publishViewImagery(null);
    }
    clearTimeout(firstRead);
    offTrackedActivation();
    offClick();
    offCard();
    offSelection();
    for (const off of cameraOff) off?.();
    stopSettleWatch();
    clearTimeout(trailing);
    clearTimeout(quiet);
    offFollow();
    offCardFollow();
    stopViewWatch();
    bodyWatch?.disconnect();
    stopOpeningWatch();
    offCardSelection();
    offRevealedFire();
    doc?.removeEventListener('focusin', onSearchFocus);
    clearTimeout(followCheck);
    globalThis.removeEventListener?.('gev:entity-selected', onSelected);
    doc?.removeEventListener?.(CCTV_SELECTED_EVENT, onCameraPicked);
    doc?.removeEventListener?.(STREET_LEVEL_PHOTO_EVENT, onStreetPhoto);
    doc?.removeEventListener?.(
      STREET_LEVEL_PHOTO_REQUEST_EVENT,
      onStreetPhotoRequest,
    );
    doc?.removeEventListener?.('keydown', onKey);
    globalThis.removeEventListener?.(
      'gev:entity-selection-cleared',
      onSelectionCleared,
    );
    globalThis.removeEventListener?.(
      'gev:annotation-selected',
      onAnnotationSelected,
    );
    store.connect(null);
  };
}
