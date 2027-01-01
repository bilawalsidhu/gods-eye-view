import { findMatch } from './entityLookup.js';
import { worldClock } from '../time/worldClock.js';
import { readEntityRecord } from '../data/entityRecords.js';
import { currentSelection } from '../data/clickSelect.js';
import { followedOf } from '../data/followed.js';
import { nextTick, watch } from 'vue';
import { getConfiguredLayerCounts } from '../services/application.js';
import { resolveImageryHost } from '../maps/imageryHost.js';
import { ShellFacade } from './shellFacade.js';
import { AircraftDisplay } from './aircraftDisplay.js';
import { LayerBindings } from './layerBindings.js';
import { PanelChrome } from './panelChrome.js';
import { isContextSelectionBlocked } from './mobileSheets.js';
import {
  initMobileShell,
  MOBILE_SHELL_MEDIA_QUERY,
  sheetForPanelId,
} from './mobileShell.js';
import { createFollowAboveSheet } from './followAboveSheet.js';
import { VisualSettings } from './visualSettings.js';
import { NavigationController } from './navigationController.js';
import { ShareRestoration } from './shareRestoration.js';
import { DisplayBindings } from './displayBindings.js';
import { createStateChannel } from '../app/stateChannel.js';
import { UiLifetime } from './uiLifetime.js';
import { RecordingControls } from './recordingControls.js';
import { readShellElements } from './shellElements.js';
import { CockpitCoordinator } from './cockpitCoordinator.js';
import { ContextControls } from './context.js';
import { clearSpotlight } from '../data/spotlight.js';
import { useBhoteKoshiPanelStore } from './stores/bhoteKoshiPanel.js';
import { useContextStore } from './stores/context.js';
import { CctvControls } from './cctv.js';
import { StreetLevelControls } from './streetLevelControls.js';
import {
  announceStreetLevelPhoto,
  STREET_LEVEL_PHOTO_REQUEST_EVENT,
} from './streetLevelEvents.js';
import { createWildlifeSightingCard } from './wildlifeSightingCard.js';
import { createUfoEncounterCard } from './ufoEncounterCard.js';
import { RadioControls } from './radio.js';
import { LiveControls } from './liveControls.js';
import { LocalSdrControls } from './localSdrControls.js';
import { LocationNavigation } from './locationNavigation.js';
import {
  bindCameraOrientationControls,
  hasExplicitNonZeroHeading,
} from './cameraOrientationControls.js';
import { createMapSourceControls } from './mapSource.js';
import { STYLES } from './effects.js';
import {
  isHudLayout,
  isHudStyle,
  isLegacySonarHudLayout,
} from '../hudLayouts.js';
import {
  getCyberSonarControlState,
  setCyberSonarControls,
} from './cyberSonarControls.js';

import { toDegrees, toRadians } from '../geo/index.js';
// A viewer with no renderer bound gets its ports (camera, effects, globe)
// once its owner has loaded the package's `./render/cesium/unbound` export.
import { cameraOf, canvasOf, findCamera } from '../render/rendererOf.js';

import { aircraftTrackingTarget } from '../cockpitTracking.js';

import { ShellFeedback } from './shellFeedback.js';
import {
  applyShareFollowOffset,
  readShareFollowSubject,
} from './shareFollow.js';

import { getLocale, onLocaleChange, t } from '../i18n/index.js';
import { switchLocale } from '../i18n/page.js';
import { PanelNavigation } from './panelNavigation.js';
import { applicationPinia, createUiRuntime } from './vueRuntime.js';
import { useLiveStore } from './stores/live.js';
import { useStationStore } from './stores/station.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import { SpaceMissionsControls } from './spaceMissionsControls.js';
import {
  CONTEXT_MISSIONS_EVENT,
  CONTEXT_SHOW_VIEW_EVENT,
} from './contextEvents.js';
import { useMissionReplayStore } from './stores/missionReplay.js';
import { useStreetLevelPhotoStore } from './stores/streetLevelPhoto.js';
import { useDockedStore } from './stores/docked.js';
import { useCelestialRingStore } from './stores/celestialRing.js';
import { icrfToFixedAxes } from '../sky/icrf.js';
import { useWorldOverlayActionsStore } from './stores/worldOverlayActions.js';
import { useAwarenessDirectionStore } from './stores/awarenessDirection.js';
import { useHudStore } from './stores/hud.js';
import { useDisplayStore } from './stores/display.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useLocaleStore } from './stores/locale.js';
import { useThemePickerStore } from './stores/themePicker.js';
import { useLocationStore } from './stores/location.js';
import { useOmnibarStore } from './stores/omnibar.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { focusInCard } from './cardFocus.js';
import { cardImageryLook, setCardImagery } from './mapTiles.js';
import { useLayerCountsStore } from './stores/layerCounts.js';
import { installEntityContext } from './entityContextBridge.js';
import { createLayerCounts } from './layerCounts.js';
import { installPlacePick } from './placePick.js';
import { installRailEdgeScroll } from './railEdgeScroll.js';
import { useCockpitStore } from './stores/cockpit.js';
import { useGlobeActionsStore } from './stores/globeActions.js';
import { useRecordingStore } from './stores/recording.js';
import { onPlacePacksLoadingChange } from '../data/placeBelow.js';
import {
  registerDynamicCredit,
  OURAIRPORTS_CREDIT,
  WIKIDATA_PLACES_CREDIT,
} from '../data/dataCredits.js';
import { withPlacePacks } from './placePacksLoading.js';
import { preloadOwnerFlags } from './ownerFlag.js';
import { flushAllPanelContent } from './rail/panelContent.js';
import { hypot2 } from '../geo/vector.js';

/** Builds the page's UI controllers and connects them to the scene, layers and share link. */
export class StyleManager extends ShellFacade {
  /**
   * @param {object} viewer - The scene object the renderer draws.
   * @param {object} [options]
   * @param {boolean} [options.localePicker=true] - false removes the language
   *   picker, for a host that offers its own language choice.
   * @param {boolean} [options.themePicker=true] - false removes the color
   *   theme picker, for a host that offers the themes elsewhere.
   * @param {{lon: number, lat: number, height: number, heading?: number,
   *   pitch?: number}|null} [options.homeView] - where the title's logo goes
   *   back to (degrees): the view the app started from.
   * @param {string[]} [options.startLayers] - the layers a bare address (one
   *   that carries no link) starts with; none by default.
   * @param {() => boolean} [options.keepClearedStartLayers] - whether the
   *   start layers the user switched off stay off on a bare address.
   * @param {?Function} [options.entityLookup] - the host's lookup of things
   *   anywhere for the search box (createApplicationControls in
   *   src/app/controls.js).
   */
  constructor(
    viewer,
    {
      mapStackController = null,
      placeSearch,
      entityLookup = null,
      services,
      requestServices,
      initialShareCode = null,
      localePicker = true,
      themePicker = true,
      homeView = null,
      startLayers = [],
      keepClearedStartLayers,
    } = {},
  ) {
    super();
    // Checked first, so a refused config throws before the shell starts anything.
    const cardImagery = mapStackController?.getCardImagery?.();
    cardImageryLook(cardImagery);
    const creditAirports = () =>
      registerDynamicCredit(this.viewer, OURAIRPORTS_CREDIT);
    this._localePickerEnabled = localePicker;
    this._themePickerEnabled = themePicker;
    const {
      IntelHUD,
      trackHudCursor,
      ShareLinkManager,
      CelestialRing,
      initTrackedReadout,
      initWorldOverlay,
      subscribeWorldOverlayActions,
      activateWorldOverlayAction,
      initDetection,
      setDetectionStyle,
      trafficLayer,
      flightsLayer,
      militaryFlightsLayer,
      satellitesLayer,
      cctvLayer,
      bikeshareLayer,
      transitLayer,
      aisLiveVesselsLayer,
      militaryAwarenessLayer,
      localAdsbLayer,
    } = services;
    this.services = services;
    this._lifetime = new UiLifetime();
    this._recording = new RecordingControls({
      syncShareState: () => this._syncShareState(),
      syncHudControls: () => this._visualSettings._syncHudControls(),
      publishSafeFrame: (frame) =>
        useRecordingStore(applicationPinia()).publishSafeFrame(frame),
    });
    Object.assign(this, readShellElements());
    this._panelChrome = new PanelChrome({
      elements: {
        _leftPanelStack: this._leftPanelStack,
        _ppToggles: this._ppToggles,
        _rightPanelStack: this._rightPanelStack,
      },
      operations: {
        _closeLocationSearch: () => this._locationNavigation?.closeSearch(),
        _showToast: (...args) => this._showToast(...args),
        _revealPanel: (panelId) => this.revealPanel(panelId),
      },
      readHud: () => this.hud,
      readCockpit: () => this.cockpitView,
      readShareLinks: () => this.shareLinkManager,
      readInitialShare: () => this._initialShareState,
      readScrollRestoreOwner: () => this._displayPortalScrollRestoreOwner,
      readDisplayScrollTop: () => this._standardDisplayScrollTop,
      readSharedCollapsed: (panelId) =>
        this._mobileShell?.sharedCollapsed(panelId),
    });
    // Vue views share this runtime and its stores; dispose unmounts them.
    this._ui = createUiRuntime({ pinia: applicationPinia() });
    // The omnibar and Context list and toggle data layers through the shell.
    useOmnibarStore(applicationPinia()).connect({
      layers: () => this._dataManager?.getAll?.() || [],
      setLayer: (id, enabled) =>
        this._dataManager?.setEnabled(id, enabled, { origin: 'user' }),
      // The Omnibar shows names from the bundled Wikidata packs.
      creditPlaces: () =>
        registerDynamicCredit(this.viewer, WIKIDATA_PLACES_CREDIT),
      // Things anywhere, from the host's lookup when it gives one.
      lookupEntities:
        typeof entityLookup === 'function'
          ? (request) => entityLookup(request)
          : null,
      // A looked-up thing found in its layer, its layer switched on if need
      // be (src/ui/entityLookup.js); the search box picks it.
      findLookedUp: (match, { signal } = {}) =>
        findMatch({
          match,
          dataManager: this._dataManager,
          setLayer: (id, enabled) =>
            this._dataManager?.setEnabled(id, enabled, { origin: 'user' }),
          centre: (lat, lon, { onCancel, bbox, kind } = {}) => {
            let range = 6000;
            if (kind === 'installation') {
              if (Array.isArray(bbox) && bbox.length === 4) {
                const [west, south, east, north] = bbox;
                const latM = Math.abs(north - south) * 111_320;
                const lonM =
                  Math.abs(east - west) *
                  111_320 *
                  Math.max(0.15, Math.cos((lat * Math.PI) / 180));
                range = Math.min(
                  45_000,
                  Math.max(6_000, Math.round(hypot2(latM, lonM) * 1.35)),
                );
              } else {
                range = 18_000;
              }
            }
            return this.runImmediateNavigation('target', () =>
              this.services.flyToLandmark?.(this.viewer, lat, lon, {
                range,
                pitch: -45,
                heading: 0,
                buildingHeight: 0,
                duration: 2.0,
                onCancel,
              }),
            );
          },
          seek: (ms) => worldClock.seek(ms),
          signal,
        }),
    });
    // Scrolling at a screen edge steps through that side's rail panels.
    this._removeRailEdgeScroll = installRailEdgeScroll();
    this._feedback = new ShellFeedback({
      readLayers: () => withPlacePacks(this._dataManager?.getAll?.() || []),
    });
    // The satellite owner flags load with the app, not on the first ride.
    preloadOwnerFlags();
    // The place names under a Cockpit load on its first lookup: the loading
    // status names them meanwhile.
    this._offPlacePacks = onPlacePacksLoadingChange(() =>
      this._updateGlobalLoadingFeedback(),
    );
    this.viewer = viewer;
    // A click on anything a layer can identify opens its card in Context.
    const pinia = applicationPinia();
    const cards = useEntityCardStore(pinia);
    const layerCounts = useLayerCountsStore(pinia);
    this._removeEntityContext = installEntityContext({
      viewer,
      navigateToSelection: (fly) => this.runImmediateNavigation('target', fly),
      getDataManager: () => this._dataManager,
      pinia,
      pickWorld: services.pickWorldFromScreen,
      pickWorldAsync: services.pickWorldFromScreenAsync,
      groundFloors: {
        cachedGroundFloor: services.cachedGroundFloor,
        warmGroundFloor: services.warmGroundFloor,
        resolveGroundFloorCells: services.resolveGroundFloorCells,
      },
      manualCameraInputCount: services.manualCameraInputCount,
      navigationGeneration: () => this._navigationGeneration,
      regionalBrief: services.fetchRegionalBrief,
      spotWeather: services.fetchSpotWeather,
      inspector: {
        counts: createLayerCounts({
          getCounts: getConfiguredLayerCounts,
          readState: () => layerCounts.state,
          writeState: layerCounts.publish,
          readShown: () => cards.inspector.shown,
        }),
      },
      revealContext: () => this._revealContextInspector(),
      contextSelectionCover: () => this.contextSelectionCover(),
      exitContextSelectionView: (cover) => this.exitContextSelectionView(cover),
      supersedeDeferredNavigation: () => this.supersedeDeferredNavigation(),
      creditAirports,
      setTrackedReadoutActivation: services.setTrackedReadoutActivation,
    });
    this.mapStackController = mapStackController;
    this.placeSearch = placeSearch;

    this._navigation = new NavigationController({
      viewer,
      tracking: {
        flightsLayer,
        militaryFlightsLayer,
        satellitesLayer,
        aisLiveVesselsLayer,
        militaryAwarenessLayer,
        rocketLaunchesLayer: services.rocketLaunchesLayer,
      },
      settleSearch: () => this._locationNavigation?.settleSearch(),
      interruptCameraMotion: services.interruptCameraMotion,
      interruptGlobeRotation: services.interruptGlobeRotation,
      isCockpitActive: () => !!this.cockpitView?.active,
      cancelShareSelection: () => this._shareRestoration.cancelSelection(),
      getDataManager: () => this._dataManager,
      stopOrbit: () => this._stopOrbit(),
      cancelOrientation: () => this._cameraOrientationControls?.cancel(),
      showToast: (text) => this._showToast(text),
    });
    this._shareRestoration = new ShareRestoration({
      viewer,
      navigation: this._navigation,
      syncShareState: () => this._syncShareState(),
      syncModels3d: (state) => this._syncModels3dFromLayerState(state),
      showStatus: (message, options) =>
        this._showGlobalStatusNotice(message, options),
      feedback: this._feedback,
      updateFeedback: () => this._updateGlobalLoadingFeedback(),
      applyFollowOffset: (followed, offset) =>
        applyShareFollowOffset(viewer, followed, offset),
      syncTrackedCard: (result) => {
        if (
          this.cockpitView?.active ||
          !result?.layerId ||
          result.targetId == null
        )
          return;
        const targetId = String(result.targetId);
        const expectedKey = `${result.layerId}:${targetId}`;
        const selection = currentSelection();
        const followed = followedOf(viewer);
        const matchesLive =
          (selection?.layerId === result.layerId &&
            selection.id === targetId) ||
          String(followed?.key || '') === expectedKey;
        if (!matchesLive) return;
        if (
          cards.card?.layerId === result.layerId &&
          String(cards.card.identity?.id ?? '') === targetId
        )
          return;
        cards.select(
          { layerId: result.layerId, id: targetId },
          { fly: false, follow: false, reveal: false, openPanel: false },
        );
      },
      startLayers,
      keepClearedStartLayers,
    });

    this._visualSettings = new VisualSettings({
      viewer,
      mapStackController,
      services: {
        setScopeTerminusOverride: services.setScopeTerminusOverride,
        clampScopeTerminusPct: services.clampScopeTerminusPct,
        getDetectionMode: services.getDetectionMode,
        getDetectionTuning: services.getDetectionTuning,
        getKeyholeFadeTuning: services.getKeyholeFadeTuning,
        getScopeMaskFeather: services.getScopeMaskFeather,
        getScopeMaskOpacity: services.getScopeMaskOpacity,
        getScopeTerminusOverride: services.getScopeTerminusOverride,
        governorRequestRender: services.governorRequestRender,
        holdContinuousRender: services.holdContinuousRender,
        isCelestialRingStyleSupported: services.isCelestialRingStyleSupported,
        isScopeMaskEnabled: services.isScopeMaskEnabled,
        readDetectionDiagnostics: services.readDetectionDiagnostics,
        releaseContinuousRender: services.releaseContinuousRender,
        setDetectionModeByLabel: services.setDetectionModeByLabel,
        setDetectionStyle: services.setDetectionStyle,
        setDetectionTuning: services.setDetectionTuning,
        setKeyholeFadeTuning: services.setKeyholeFadeTuning,
        setScopeMaskEnabled: services.setScopeMaskEnabled,
        setScopeMaskFeather: services.setScopeMaskFeather,
        setScopeMaskOpacity: services.setScopeMaskOpacity,
      },
      elements: {
        _ppToggles: this._ppToggles,
        _sliderPanel: this._sliderPanel,
      },
      operations: {
        _restorePanelState: (...args) => this._restorePanelState(...args),
        _layoutRightPanels: (...args) => this._layoutRightPanels(...args),
        _scheduleAdaptivePanelLayout: (...args) =>
          this._scheduleAdaptivePanelLayout(...args),
        _scheduleRightPanelLayout: (...args) =>
          this._scheduleRightPanelLayout(...args),
        _setCockpitDisclosure: (...args) => this._setCockpitDisclosure(...args),
        _cockpitDisclosureOpen: (kind) => this._cockpitDisclosureOpen(kind),
        _setMapStack: (...args) => this._setMapStack(...args),
        _presentPanel: (...args) => this._presentPanel(...args),
        _syncShareState: (...args) => this._syncShareState(...args),
        setPanelCollapsed: (...args) => this.setPanelCollapsed(...args),
      },
      readHud: () => this.hud,
      readCockpit: () => this.cockpitView,
      readDataManager: () => this._dataManager,
      readShareLinks: () => this.shareLinkManager,
      readCelestialRing: () => this.celestialRing,
      readContextMode: () => this._contextMode,
      readContextChanging: () => this._contextModeChanging,
      readDisplayPortalActive: () => this._cockpitDisplayPortalActive,
    });

    this._layerBindings = new LayerBindings({
      viewer,
      services: {
        imageryHost: () =>
          resolveImageryHost({
            viewer,
            tileset: mapStackController?.getImageryHostTileset?.(),
          }),
        cachedGroundFloor: services.cachedGroundFloor,
        warmGroundFloor: services.warmGroundFloor,
        cctvLayer: services.cctvLayer,
        registerDetectionLayers: services.registerDetectionLayers,
        markDetectionSourcesChanged: services.markDetectionSourcesChanged,
      },
      readControls: () => ({
        hud: this.hud,
        _contextControls: this._contextControls,
        _spaceMissionsControls: this._spaceMissionsControls,
        _cctvControls: this._cctvControls,
        _radioControls: this._radioControls,
        _streetLevelControls: this._streetLevelControls,
      }),
      operations: {
        _syncContextDataManager: cards.syncDataManager,
        _updateTrafficSyncChip: (...args) =>
          this._updateTrafficSyncChip(...args),
        _updateGlobalLoadingFeedback: (...args) =>
          this._updateGlobalLoadingFeedback(...args),
        _syncContextModeButtons: (...args) =>
          this._syncContextModeButtons(...args),
        _stampNavigation: (...args) => this._stampNavigation(...args),
        _runExplicitCctvFocus: (...args) => this._runExplicitCctvFocus(...args),
        _runExplicitWorldFocus: (...args) =>
          this._runExplicitWorldFocus(...args),
        runImmediateNavigation: (...args) =>
          this.runImmediateNavigation(...args),
        _showToast: (...args) => this._showToast(...args),
      },
      feedback: this._feedback,
      shareRestoration: this._shareRestoration,
    });

    this._windowResizeHandler = null;
    this._disposed = false;

    this._locationNavigation = new LocationNavigation({
      viewer,
      placeSearch,
      homeView,
      navigation: this._navigation,
      readCockpit: () => this.cockpitView,
      services: {
        CITY_POIS: services.CITY_POIS,
        searchAndFlyTo: services.searchAndFlyTo,
        LocationSearch: services.LocationSearch,
        OrbitController: services.OrbitController,
        suspendDetection: services.suspendDetection,
        resumeDetection: services.resumeDetection,
        trafficLayer: services.trafficLayer,
        flyToPresetLocation: services.flyToPresetLocation,
        flyToPOI: services.flyToPOI,
        GLOBE_VIEW: services.GLOBE_VIEW,
        flyToGlobeView: services.flyToGlobeView,
        interruptCameraMotion: services.interruptCameraMotion,
        interruptGlobeRotation: services.interruptGlobeRotation,
        flightsLayer: services.flightsLayer,
        militaryFlightsLayer: services.militaryFlightsLayer,
        satellitesLayer: services.satellitesLayer,
        aisLiveVesselsLayer: services.aisLiveVesselsLayer,
        militaryAwarenessLayer: services.militaryAwarenessLayer,
        rocketLaunchesLayer: services.rocketLaunchesLayer,
      },
      operations: {
        _publishLocation: (view) =>
          useLocationStore(applicationPinia()).publish(view),
        _connectLocation: (controls) =>
          useLocationStore(applicationPinia()).connect(controls),
        _connectGlobeReset: (controls) => this._connectGlobeReset(controls),
        _publishGlobeResetting: (busy) => this._publishGlobeResetting(busy),
        _noteViewCommand: cards.noteViewCommand,
        _beginDeferredNavigation: (...args) =>
          this._beginDeferredNavigation(...args),
        _reassertNavigationHandoff: (...args) =>
          this._reassertNavigationHandoff(...args),
        _settleLocationSearchUi: (...args) =>
          this._settleLocationSearchUi(...args),
        _runExplicitNavigation: (...args) =>
          this._runExplicitNavigation(...args),
        _stampNavigation: (...args) => this._stampNavigation(...args),
        _updateTrafficSyncChip: (...args) =>
          this._updateTrafficSyncChip(...args),
        _showToast: (...args) => this._showToast(...args),
      },
    });
    // A place picked (a search row or chip, voice) opens its card.
    this._removePlacePick = installPlacePick({
      pinia: applicationPinia(),
      subscribeCameraHandoff: (listener) =>
        this.subscribeCameraHandoff(listener),
      subscribe: (listener) =>
        this._locationNavigation.subscribeLocationSearch(listener, {
          emitCurrent: false,
        }),
      getDataManager: () => this._dataManager,
      creditAirports,
    });
    this._lastTrafficChipUpdateAt = 0;

    // Intel HUD
    const hudStore = useHudStore(applicationPinia());
    this.hud = new IntelHUD(viewer, {
      mapStackController: this.mapStackController,
      publish: (view) => hudStore.publish(view),
    });
    // The view says whether it is on screen; off screen the HUD does no
    // readout work.
    hudStore.connect(this.hud);
    // The ground point under the mouse: the HUD's cursor line, read while
    // the line is on screen (the phone layout hides its corner). P copies
    // the point under the mouse either way.
    const cursorLineShown = () =>
      globalThis.document?.getElementById('hud-cursor')?.checkVisibility?.() ??
      true;
    this._hudCursor = trackHudCursor?.(viewer, {
      onPoint: (point) => this.hud?.setCursor(point),
      isActive: () =>
        Boolean(this.hud?.visible) && hudStore.displayed && cursorLineShown(),
    });
    // A HUD shown again reads the point under a still mouse at once.
    this._hudCursorUnwatch = watch(
      () => `${Boolean(hudStore.hud?.active)}:${hudStore.displayed}`,
      () => this._hudCursor?.refresh(),
    );
    this._recording.hud = this.hud;
    this._cockpitCoordinator = new CockpitCoordinator({
      viewer,
      cockpitStore: useCockpitStore(pinia),
      services: {
        flightsLayer: services.flightsLayer,
        militaryFlightsLayer: services.militaryFlightsLayer,
        aisLiveVesselsLayer: services.aisLiveVesselsLayer,
        satellitesLayer: services.satellitesLayer,
        // Orbit's Live Signals rows list and focus its mapped sites.
        militaryInstallationsLayer: services.militaryInstallationsLayer,
        isTr3b: services.isTr3b,
        isMilitaryIcao: services.isMilitaryIcao,
        toggleTr3b: services.toggleTr3b,
        militaryAwarenessLayer: services.militaryAwarenessLayer,
        cachedGroundFloor: services.cachedGroundFloor,
        cachedMeshFloor: services.cachedMeshFloor,
        GROUND_FLOOR_LIFT_M: services.GROUND_FLOOR_LIFT_M,
        meshFloorPreferred: services.meshFloorPreferred,
        warmGroundFloor: services.warmGroundFloor,
        sampleMeshFloorCells: services.sampleMeshFloorCells,
        // Whether the aircraft Cockpit flies still draws: an entity of the
        // viewer's own (the scene's `viewerDrawsEntity` says), or a tracked
        // contact whose layer draws it through the draw port and says so in
        // its entity record.
        trackedEntityDrawn: (entity) =>
          services.viewerDrawsEntity?.(entity) === true ||
          readEntityRecord(entity)?.drawn?.() === true,
        holdContinuousRender: services.holdContinuousRender,
        releaseContinuousRender: services.releaseContinuousRender,
        fetchRegionalBrief: services.fetchRegionalBrief,
        regionalDistanceM: services.regionalDistanceM,
        weatherCodeLabel: services.weatherCodeLabel,
        chartSources: services.bridgeChartSources,
        // Orbit reads flat Esri imagery: Google 3D tiles stay coarse from
        // hundreds of kilometres up. The lease puts the map back on exit.
        acquireOrbitImagery: () =>
          this.mapStackController?.acquireImageryComparison?.({
            owner: 'cockpit-orbit',
            switchPolicy: 'esri-if-photoreal',
          }) ?? null,
        // The application's own first-person subjects
        // (src/cockpitSubjectProviders.js), checked by the coordinator.
        cockpitSubjects: services.cockpitSubjects,
      },
      elements: {
        _ppToggles: this._ppToggles,
        _cockpitDisplayPanel: this._cockpitDisplayPanel,
        _hudBtn: this._hudBtn,
        _detectionBtn: this._detectionBtn,
        _sliderPanel: this._sliderPanel,
        _models3dBtn: this._models3dBtn,
      },
      operations: {
        publishCockpit: {
          presence: (view) =>
            useCockpitStore(applicationPinia()).publishPresence(view),
          brief: (view) =>
            useCockpitStore(applicationPinia()).publishBrief(view),
          context: (view) =>
            useCockpitStore(applicationPinia()).publishContext(view),
          instruments: (view) =>
            useCockpitStore(applicationPinia()).publishInstruments(view),
          route: (view) =>
            useCockpitStore(applicationPinia()).publishRoute(view),
          vision: (view) =>
            useCockpitStore(applicationPinia()).publishVision(view),
          signals: (rows) =>
            useCockpitStore(applicationPinia()).publishSignals(rows),
          radar: (view) =>
            useCockpitStore(applicationPinia()).publishRadar(view),
          orbital: (view) =>
            useCockpitStore(applicationPinia()).publishOrbital(view),
          utilityLayout: (layout) =>
            useCockpitStore(applicationPinia()).publishUtilityLayout(layout),
        },
        publishCockpitPortal: (slots) =>
          useDisplayStore(applicationPinia()).publishCockpitPortal(slots),
        _layoutRightPanels: (...args) => this._layoutRightPanels(...args),
        _setCockpitVision: (...args) => this._setCockpitVision(...args),
        _stampNavigation: (...args) => this._stampNavigation(...args),
        getAircraftTrackingTarget: (...args) =>
          this.getAircraftTrackingTarget(...args),
        _scheduleRightPanelLayout: (...args) =>
          this._scheduleRightPanelLayout(...args),
      },
      readDataManager: () => this._dataManager,
      readContext: () => this.getContextModeState(),
      readActiveStyle: () => this.activeStyle,
      readUtilityDisclosureOpen: () =>
        this._cockpitDisclosureOpen('display') ||
        this._cockpitDisclosureOpen('radio'),
      enterPanels: () => this._panelChrome.enterCockpit(),
      exitPanels: () => this._panelChrome.exitCockpit(),
    });

    // Full-globe sun/moon ring. It is a crisp screen-space overlay above the
    // Cesium canvas but below the HUD/detection/readout z ladder.
    this.celestialRing = new CelestialRing(viewer, {
      enabled: false,
      store: useCelestialRingStore(applicationPinia()),
      // The precise frame, once the sky has loaded its tables.
      preciseFrameAt: icrfToFixedAxes,
      onAutoDisable: () =>
        this.setCelestialRingEnabled(false, {
          syncShare: !!this.shareLinkManager,
          focus: false,
        }),
    });

    // Share Link Manager
    this.shareLinkManager = new ShareLinkManager(viewer, {
      onRestore: async (state) => {
        return this._visualSettings.restoreShareState(state);
      },
      onExplicitHeading: (headingDeg) => {
        if (hasExplicitNonZeroHeading(headingDeg))
          this._cameraOrientationControls?.unlockNorthLock();
      },
      isNavigationCurrent: (generation) =>
        generation === this._navigationGeneration,
      cancelOwnedNavigation: () => cameraOf(this.viewer).cancelFlight(),
      // A host may open a share code without a `/share/<code>` address.
      initialShareCode,
    });
    this.shareLinkManager.setFollowSubjectProvider(({ nowMs }) =>
      readShareFollowSubject({
        viewer: this.viewer,
        nowMs,
        readSelectedVessel: () =>
          this.services.aisLiveVesselsLayer?.getSelectedFix?.() ?? null,
      }),
    );
    this.shareLinkManager.setPanelStateProvider(() =>
      this._buildSharePanelState(),
    );
    this.shareLinkManager.setStyleParamStateProvider((styleName) => {
      const shader = STYLES[styleName];
      const stage = this.stages[styleName];
      if (!shader?.uniforms || !stage) return null;
      return Object.fromEntries(
        Object.keys(shader.uniforms).map((uniformName) => [
          uniformName,
          stage.uniforms[uniformName],
        ]),
      );
    });
    this._shareState = createStateChannel(() => this._readShareState());
    this._shareState.subscribe(
      ({ state }) => {
        this.shareLinkManager.onToggleChange(
          state.bloomEnabled,
          state.sharpenEnabled,
          state.options,
        );
      },
      { emitCurrent: false },
    );
    // Parse before panel chrome initializes so every valid share URL starts
    // from deterministic markup defaults instead of recipient-local panel
    // preferences. Encoded panel fields are applied after all panels exist.
    this._shareRestoration.attachLinks(this.shareLinkManager);

    this._aircraftDisplay = new AircraftDisplay({
      elements: {
        _models3dBtn: this._models3dBtn,
      },
      readDataManager: () => this._dataManager,
      layout: () => this._layoutRightPanels(),
    });

    // The shared world-overlay host must own its one postRender lane before
    // detection and tracked-readout initialize. It stays transparent until a
    // production source explicitly registers entries.
    initWorldOverlay(viewer);
    // Its focusable mirror of the painted cards, which the scene chrome
    // renders.
    const overlayActionsStore = useWorldOverlayActionsStore(applicationPinia());
    overlayActionsStore.connect({ activate: activateWorldOverlayAction });
    this._overlayActionsUnsubscribe = subscribeWorldOverlayActions((view) =>
      overlayActionsStore.publish(view),
    );

    // Initialize detection overlay BEFORE style stages so the composite
    // stage is first in the post-process pipeline
    initDetection(
      viewer,
      [
        trafficLayer,
        flightsLayer,
        militaryFlightsLayer,
        localAdsbLayer,
        satellitesLayer,
        cctvLayer,
        bikeshareLayer,
        transitLayer,
        aisLiveVesselsLayer,
      ].filter(Boolean),
      (modeLabel) => {
        this._updateDetectionButton(modeLabel);
      },
      (navigate) => this.runImmediateLocationNavigation(navigate),
    );
    initTrackedReadout(viewer);
    setDetectionStyle(this.activeStyle);
    this._setDetectionDensity();

    this._initStages();
    this._initBloomSharpen();
    this._displayBindings = new DisplayBindings({
      viewer,
      services: {
        cycleDetectionMode: services.cycleDetectionMode,
        isScopeMaskEnabled: services.isScopeMaskEnabled,
      },
      operations: {
        setStyle: (...args) => this.setStyle(...args),
        _updateHudButtonState: (...args) => this._updateHudButtonState(...args),
        _syncShareState: (...args) => this._syncShareState(...args),
        _toggleOrbit: (...args) => this._toggleOrbit(...args),
        toggleCleanView: (...args) => this.toggleCleanView(...args),
        _toggleCctvEnabled: (...args) => this._toggleCctvEnabled(...args),
        _copyCursorPoint: () => this._copyCursorPoint(),
        _togglePanel: (panelId) => this._panelChrome._togglePanel(panelId),
        _setBloomEnabled: (...args) => this._setBloomEnabled(...args),
        _setBloomIntensity: (...args) => this._setBloomIntensity(...args),
        _setSharpenEnabled: (...args) => this._setSharpenEnabled(...args),
        _setSharpenIntensity: (...args) => this._setSharpenIntensity(...args),
        _setHudVariant: (...args) => this._setHudVariant(...args),
        _setHudStyle: (...args) => this._setHudStyle(...args),
        _setCyberSonarEnabled: (...args) => this._setCyberSonarEnabled(...args),
        _setCyberSonarSetting: (...args) => this._setCyberSonarSetting(...args),
        _resetCyberSonar: () => this._visualSettings._resetCyberSonar(),
        _setDetectionDensity: (...args) => this._setDetectionDensity(...args),
        _setDetectionAllocation: (...args) =>
          this._setDetectionAllocation(...args),
        _setDetectionFade: (...args) => this._setDetectionFade(...args),
        _setScope: (...args) => this._visualSettings._setScope(...args),
        _resetStyleParams: () => this._visualSettings._resetStyleParams(),
        _applyGlobalPostDefaults: (...args) =>
          this._applyGlobalPostDefaults(...args),
        _adoptDetectionAsRestore: () =>
          this._visualSettings.adoptDetectionAsRestore(),
        setCelestialRingEnabled: (...args) =>
          this.setCelestialRingEnabled(...args),
        _setModels3dEnabled: (...args) => this._setModels3dEnabled(...args),
        _syncModels3dModeRow: (...args) => this._syncModels3dModeRow(...args),
        _setModels3dMode: (...args) => this._setModels3dMode(...args),
      },
      readState: () => ({
        shareLinkManager: this.shareLinkManager,
        hud: this.hud,
        bloomEnabled: this.bloomEnabled,
        sharpenEnabled: this.sharpenEnabled,
        celestialRing: this.celestialRing,
        celestialRingEnabled: this.celestialRingEnabled,
        _models3dEnabled: this._models3dEnabled,
      }),
      claimDetection: () => {
        this._visualSettings._detectionUserOverridden = true;
      },
    });
    this._initUI();
    this._initMapStackControl();
    this._initPanelChrome();
    this._panelNavigation = new PanelNavigation({
      ui: this._ui,
      stacks: { left: this._leftPanelStack, right: this._rightPanelStack },
      setPanelCollapsed: (...args) =>
        this._panelChrome.setPanelCollapsed(...args),
    });
    this._panelNavigation.init();
    this._initLocaleSelector();
    this._sizeDisplayLabelColumn();
    this._initLeftPanelAdaptiveLayout();
    this._initRightPanelAdaptiveLayout();
    this._initRadioPanel();
    this._initCctvPanel();
    this._initStreetLevelControls();
    this._initWildlifeSightingCard();
    this._initUfoEncounterCard();
    this._initGlobalContextPanel();
    this._initSpaceMissionsPanel();
    this._initLocationControls();
    this._initMobileShell();
    this._initShareButton();
    this._initCameraOrientationControls();
    this._initClearSelectedLayersButton();
    this._initHUDToggle();
    this._initModels3dToggle();
    this._applyGlobalPostDefaults();
    this._initOrbit();
    this._initRecordingOverlay();
    this._startAnimationLoop();
    this._startTrafficChipTicker();
    this._publishActiveStyle();

    this._shareRestoration.start();

    // Keep the parameter panel from overlapping toggle controls.
    this._layoutRightPanels();
    this._windowResizeHandler = () => {
      this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
      this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
    };
    window.addEventListener('resize', this._windowResizeHandler);
    // The loading-chip ticker is stopped while the tab is hidden (it can do no
    // useful work off-screen and must not hold a 60ms timer there). Resample on
    // return so the time-driven reducer catches up on real elapsed time — and
    // re-arms its own ticker if the batch is still running.
    this._feedback.observeVisibility();
    this._layerBindings.observeCamera();
    // Last, so a constructor that throws leaves the card imagery as it was.
    this._releaseCardImagery = setCardImagery(cardImagery);
  }

  // Compatibility reads for existing controls, scene snapshots and Cockpit.

  /** Advance camera authority and settle any older search UI immediately. */
  _stampNavigation(...args) {
    return this._navigation._stampNavigation(...args);
  }

  /** Release every follow owner while preserving Contact and vessel selection. */
  _releaseFollowCamera(...args) {
    return this._navigation._releaseFollowCamera(...args);
  }

  /** Accept a delayed lookup without releasing its current camera owner. */
  _beginDeferredNavigation(...args) {
    return this._navigation._beginDeferredNavigation(...args);
  }

  /** Public lifecycle seam used by voice location navigation. */
  beginDeferredLocationNavigation() {
    return this._beginDeferredNavigation('location');
  }

  /** Public final-authority seam used by voice geocoding. */
  reassertDeferredLocationNavigation(generation) {
    return this._reassertNavigationHandoff(generation);
  }

  /** Public immediate route used by voice destinations. */
  runImmediateLocationNavigation(navigate) {
    return this.runImmediateNavigation('location', navigate);
  }

  /** Public authority facade used by validated voice camera destinations. */
  runImmediateNavigation(noun, navigate, releaseOptions = undefined) {
    return this._runExplicitNavigation(noun, navigate, releaseOptions);
  }

  /** Supersede deferred work when an owner-specific route handles release. */
  supersedeDeferredNavigation() {
    return this._stampNavigation();
  }

  /** Route a valid vessel/fire request through the shared navigation policy. */
  _runExplicitWorldFocus(detail, fly) {
    return this._runExplicitNavigation(detail?.kind || 'target', fly);
  }

  /** Return the aircraft tracker owned before a multi-step Cockpit transaction. */
  getAircraftTrackingTarget() {
    return aircraftTrackingTarget(this.cockpitView?.readAircraftInfo?.());
  }

  /** Apply a temporary cockpit-only CRT/NVG/FLIR/NOIR post-process override. */
  _setCockpitVision(...args) {
    return this._visualSettings._setCockpitVision(...args);
  }

  /** Reveal shared style parameters, optionally opening Cockpit Display first. */
  _revealCockpitStyleParameters(...args) {
    return this._visualSettings._revealCockpitStyleParameters(...args);
  }

  /**
   * Sets the bloom intensity, updates the slider UI, and applies the value.
   * @param {number} intensity - Raw intensity percentage.
   * @param {object} [options]
   * @param {boolean} [options.syncShare=true] - Whether to push state to the share link.
   * @returns {void}
   */
  _setBloomIntensity(...args) {
    return this._visualSettings._setBloomIntensity(...args);
  }

  /**
   * Binds keyboard shortcuts (1–6 style keys and H/O/V/F/D/C hotkeys) and the Display
   * panel's controls through DisplayBindings.
   * @returns {void}
   */
  _initUI() {
    this._displayBindings._initUI();
  }

  /**
   * Publishes the language picker, which ProviderSettingsView renders. A
   * choice switches the page's language in place and is kept for the next
   * visit; the Display panel's label column is sized again for it.
   * @returns {void}
   */
  _initLocaleSelector() {
    this._lifetime.own(
      onLocaleChange(() => nextTick(() => this._sizeDisplayLabelColumn())),
    );
    // The color theme picker stands beside it, unless the host has its own.
    if (this._themePickerEnabled)
      useThemePickerStore(applicationPinia()).shown = true;
    // A host that offers its own language choice shows no picker.
    if (this._localePickerEnabled === false) return;
    this._publishLocalePicker();
  }

  /**
   * @param {{focus?: boolean}} [options] Focus the picker's button, as after
   *   a choice: the picker is drawn again for the new language.
   */
  _publishLocalePicker({ focus = false } = {}) {
    useLocaleStore(applicationPinia()).publishPicker({
      current: getLocale(),
      onSelect: (locale) => this._chooseLocale(locale),
      focus,
    });
  }

  /**
   * Switch to `locale` once its catalog is loaded: nothing for the active
   * language, otherwise store it and apply it to the page. Choices made
   * while a catalog loads replace it: the last one wins. A catalog that
   * fails to load keeps the current language.
   * @param {string} locale
   * @returns {Promise<'unchanged'|'switched'|'superseded'|'failed'>}
   */
  async _chooseLocale(locale) {
    let result;
    try {
      result = await switchLocale(locale);
    } catch (error) {
      console.error(`[i18n] the ${locale} catalog failed to load`, error);
      return 'failed';
    }
    if (result === 'switched') {
      // Focus once, as the redrawn picker mounts; a later remount leaves
      // focus where it is.
      this._publishLocalePicker({ focus: true });
      void nextTick(() => this._publishLocalePicker());
    }
    return result;
  }

  /**
   * Sizes one Display-panel label column to the longest label in the active
   * language, so slider tracks line up. Counts characters (labels are
   * monospace and often hidden); CSS turns the count into a width.
   * @returns {void}
   */
  _sizeDisplayLabelColumn() {
    const labels = document.querySelectorAll(
      '#pp-toggles .pp-slider-row > .pp-slider-mini-label',
    );
    let longest = 0;
    for (const label of labels) {
      longest = Math.max(longest, label.textContent.trim().length);
    }
    if (longest > 0) {
      document.documentElement.style.setProperty(
        '--pp-label-chars',
        String(longest),
      );
    }
  }

  /**
   * Phone layout: a bottom tab bar presenting one panel sheet at a time
   * (src/ui/mobileShell.js). Inactive above 720px.
   * @returns {void}
   */
  _initMobileShell() {
    const followAboveSheet = createFollowAboveSheet(this.viewer);
    this._mobileShell = initMobileShell({
      onSheetCover: followAboveSheet.setCover,
      setPanelCollapsed: (panelId, collapsed, options) =>
        this._panelChrome.setPanelCollapsed(panelId, collapsed, options),
      readPanel: (panel) => this._panelChrome._shownPanel(panel),
      onSheetsClosed: () => this._syncShareState(),
      publish: (view) =>
        useDisplayStore(applicationPinia()).publishPhoneShell(view),
      afterPublish: (callback) => {
        void nextTick(callback);
      },
      canStepBack: () => {
        const cards = useEntityCardStore(applicationPinia());
        return Boolean(cards.card && cards.backTo?.key === cards.card.key);
      },
      stepBack: () => {
        const cards = useEntityCardStore(applicationPinia());
        if (cards.back()) void focusInCard([], cards);
      },
    });
  }

  /**
   * Renders the owner-approved map stack chip row from the matching controller
   * entries. Cesium ion/Bing chips remain keyboard-focusable but unavailable,
   * with an accessible explanation, until a CESIUM_ION_TOKEN is configured.
   * @returns {void}
   */
  _initMapStackControl() {
    if (!this.mapStackController) return;

    const displayStore = useDisplayStore(applicationPinia());
    this._mapSourceControls?.destroy();
    displayStore.publishMapSource(null);
    this._mapSourceControls = createMapSourceControls({
      controller: this.mapStackController,
      publish: (view) => displayStore.publishMapSource(view),
      subscribe: (onChange) => {
        window.addEventListener('gev:map-stack-changed', onChange);
        return () =>
          window.removeEventListener('gev:map-stack-changed', onChange);
      },
      claimSelection: () => this.shareLinkManager?.claimRestoreLane?.('map'),
      onStateChanged: () => this._syncShareState(),
      onError: (message) => this._showToast(message),
    });
    displayStore.connectMapSource(this._mapSourceControls);
  }

  /**
   * Re-reads map source availability and refreshes the map source picker UI.
   * @returns {void}
   */
  refreshMapSources() {
    this._mapSourceControls?.refresh?.();
  }

  /**
   * Switches the active map/globe source stack directly through the map source controls.
   * Unlike `setMapStack`, this delegates straight to the map controller without pre-rejecting
   * stacks that are askable via fallback.
   * @param {string} stackId - Map stack id.
   * @param {object} [options]
   * @param {boolean} [options.syncShare=true] - Whether to update the share link.
   * @returns {Promise<object|null|undefined>}
   */
  selectMapStack(stackId, { syncShare = true } = {}) {
    return this._setMapStack(stackId, { syncShare });
  }

  /**
   * Switches the active map/globe source stack.
   * @param {string} stackId - Map stack id.
   * @param {object} [options]
   * @param {boolean} [options.syncShare=true] - Whether to update the share link.
   * @returns {Promise<void>}
   */
  async _setMapStack(stackId, { syncShare = true } = {}) {
    if (!this.mapStackController) return;
    return this._mapSourceControls.select(stackId, { syncShare });
  }

  _setDetectionAllocation(...args) {
    return this._visualSettings._setDetectionAllocation(...args);
  }

  /**
   * Tells the share state that the visual settings changed, so the link follows them.
   * @returns {void}
   */
  _syncShareState() {
    if (this._disposed) return;
    this._shareState.publish({ type: 'settings-changed' });
  }

  _initGlobalContextPanel() {
    const { radioLayer, militaryAwarenessLayer, satellitesLayer } =
      this.services;
    this._contextControls = new ContextControls({
      actions: {
        getCockpit: () => this.cockpitView,
        refreshRadio: () => this._renderRadioState(radioLayer.getUIState()),
        revealPanel: (id) => this.revealPanel(id),
        claimVisualAuthority: () =>
          this.shareLinkManager?.claimRestoreLane?.('visual'),
        clearSpotlight: () => clearSpotlight(),
        syncDetection: () => this._syncContactsDetection(),
        scheduleLayout: () => this._scheduleRightPanelLayout(),
        setPanelCollapsed: (...args) => this.setPanelCollapsed(...args),
        showToast: (message) => {
          if (!this._disposed) this._showToast(message);
        },
        setClearBusy: (busy) => this._publishClearBusy(busy),
      },
    });
    // The Contacts layer's compass and contact bearings, which the scene
    // chrome renders.
    const awarenessDirectionStore =
      useAwarenessDirectionStore(applicationPinia());
    this._awarenessDirectionUnsubscribe?.();
    awarenessDirectionStore.publish(null);
    this._awarenessDirectionUnsubscribe =
      militaryAwarenessLayer?.subscribeDirectionOverlay?.((view) =>
        awarenessDirectionStore.publish(view),
      );
    // The STATION section: the selected space station's moving parts, as
    // the satellites layer presents them; its controls reach the layer.
    const stationStore = useStationStore(applicationPinia());
    this._stationPanelUnsubscribe?.();
    if (this._stationOwner) stationStore.detach(this._stationOwner);
    this._stationOwner = null;
    stationStore.publish(null);
    if (satellitesLayer?.getStationActions)
      this._stationOwner = stationStore.connect(
        satellitesLayer.getStationActions(),
      );
    this._stationPanelUnsubscribe = satellitesLayer?.subscribeStationPanel?.(
      (view) => stationStore.publish(view),
    );
    // The LIVE section: streams attached to whatever the tracking layers
    // select, in the platform's own player, loaded only once Play is pressed.
    this._liveControls?.destroy();
    const liveStore = useLiveStore(applicationPinia());
    this._liveControls = new LiveControls({
      store: liveStore,
      actions: {
        getLayer: (layerId) =>
          this._dataManager?.layers?.get(layerId)?.module ?? null,
        scheduleLayout: () => this._scheduleRightPanelLayout(),
      },
    });
    // The Cockpit briefing offers its LIVE page while a stream is on offer.
    this._liveOfferedUnwatch?.();
    this._liveOfferedUnwatch = watch(
      () => liveStore.view !== null,
      (offered) => this.cockpitView?.setBriefLiveOffered?.(offered),
      { immediate: true },
    );
  }

  _initSpaceMissionsPanel() {
    const { rocketLaunchesLayer } = this.services;
    // The Space Missions layer publishes its roster and selected mission.
    this._spaceMissionsControls?.destroy();
    this._spaceMissionsControls = new SpaceMissionsControls({
      layer: rocketLaunchesLayer,
      store: useSpaceMissionsStore(applicationPinia()),
      actions: {
        isCockpitActive: () => Boolean(this.cockpitView?.active),
        // Open Context (on a phone, its sheet) and show the Missions list
        // or globe pick in Inspect. Context keeps an existing follow.
        showMissions: (detail) => {
          this.setPanelCollapsed('global-context-panel', false, {
            explicit: true,
          });
          this.revealPanel('global-context-panel');
          globalThis.document?.dispatchEvent?.(
            new CustomEvent(CONTEXT_MISSIONS_EVENT, { detail }),
          );
        },
      },
    });
    // And its replay vehicle overlay, which the scene chrome renders.
    const missionReplayStore = useMissionReplayStore(applicationPinia());
    this._missionReplayUnsubscribe?.();
    missionReplayStore.publish(null);
    this._missionReplayUnsubscribe =
      rocketLaunchesLayer?.subscribeReplayOverlay?.((view) =>
        missionReplayStore.publish(view),
      );
  }

  /** Wire the independent Radio companion controls. */
  _initRadioPanel() {
    const { radioLayer } = this.services;
    this._radioControls?.destroy();
    this._radioControls = new RadioControls({
      elements: {
        _cockpitDisplayToggleBtn: this._cockpitDisplayToggleBtn,
        _cockpitRadioEnableBtn: this._cockpitRadioEnableBtn,
        _cockpitRadioToggleBtn: this._cockpitRadioToggleBtn,
        _cockpitUtilityControls: this._cockpitUtilityControls,
        _radioPanel: this._radioPanel,
        _radioTunerSlider: this._radioTunerSlider,
        _radioVolume: this._radioVolume,
      },
      radio: radioLayer,
      canvas: canvasOf(this.viewer) ?? undefined,
      actions: {
        isRegistered: () => this._dataManager?.layers?.has('radio'),
        isEnabled: () => this._dataManager?.isEnabled('radio'),
        setEnabled: (enabled, options) =>
          this._dataManager.setEnabled('radio', enabled, options),
        setParams: (params, options) =>
          this._dataManager?.setLayerParams('radio', params, options),
        getLifecycle: () =>
          this._dataManager?.getLayerLifecycleState?.('radio'),
        runUserAction: (...args) => this._runUserFacingContextAction(...args),
        setPanelCollapsed: (...args) => this.setPanelCollapsed(...args),
        revealPanel: (id) => this.revealPanel(id),
        revealStyleParameters: () => this._revealCockpitStyleParameters(),
        setSignalCollapsed: (value) =>
          this.cockpitView?.setSignalCollapsed(value),
        isCockpitActive: () => this.cockpitView?.active,
        signalUserCollapsed: () => this.cockpitView?.signalUserCollapsed,
        layoutCockpit: () => this.cockpitView?.scheduleContextLayout(),
        scheduleLayout: () => this._scheduleRightPanelLayout(),
      },
    });
    this._localSdrControls?.destroy();
    this._localSdrControls = null;
    const receiver = this.services.localAdsbLayer?.receiver;
    if (receiver) {
      this._localSdrControls = new LocalSdrControls({
        document,
        receiver,
        feeds: this.services.localAdsbLayer?.feeds || null,
        radio: radioLayer,
        actions: {
          isLocalAdsbEnabled: () =>
            Boolean(this._dataManager?.isEnabled('local-adsb')),
          setLocalAdsbEnabled: (enabled) =>
            this._dataManager?.setEnabled('local-adsb', enabled, {
              origin: 'user',
            }),
          scheduleLayout: () => this._scheduleRightPanelLayout(),
        },
      });
    }
  }

  /**
   * Activates an explicit CCTV target, then releases tracking before its camera
   * flight. Cockpit mode keeps tracking and suppresses only the flight.
   * @param {Function} activate CCTV target activation returning its camera ID.
   * @param {Function} focus CCTV camera flight receiving the activated ID.
   * @returns {*} Focus operation result.
   */
  _runExplicitCctvFocus(activate, focus) {
    if (this._disposed) return false;
    const cameraId = activate();
    if (!cameraId) return false;
    return this._runExplicitNavigation('camera', () => focus(cameraId));
  }

  /** Keep one flyout-style card anchored to the selected UFO / UAP encounter. */
  _initUfoEncounterCard() {
    this._ufoEncounterCard?.destroy();
    this._ufoEncounterCard = null;
    const layer =
      this.layerManager?.getLayer?.('ufo-encounters') ??
      this.services?.ufoEncountersLayer;
    if (!layer) return;
    this._ufoEncounterCard = createUfoEncounterCard({
      layer,
      ui: this._ui,
      viewer: this.viewer,
    });
  }

  /** Keep one compact card anchored to the selected wildlife sighting. */
  _initWildlifeSightingCard() {
    this._wildlifeSightingCard?.destroy();
    this._ufoEncounterCard?.destroy();
    this._wildlifeSightingCard = null;
    const layer = this.services.wildlifeSightingsLayer;
    if (!layer) return;
    this._wildlifeSightingCard = createWildlifeSightingCard({
      layer,
      ui: this._ui,
      viewer: this.viewer,
    });
  }

  /**
   * Compose Street Level's controls from its layer and application actions:
   * the photo viewer on its card in Context and the filters on its Data
   * Layers row.
   */
  _initStreetLevelControls() {
    const { streetLevelLayer } = this.services;
    this._streetLevelControls?.destroy();
    this._streetLevelControls = null;
    // A still viewer left by an earlier shell must not outlive its layer.
    const streetLevelPhotoStore = useStreetLevelPhotoStore(applicationPinia());
    this._streetLevelPhotoUnsubscribe?.();
    this._streetLevelPhotoUnsubscribe = null;
    streetLevelPhotoStore.publish(null);
    if (!streetLevelLayer) return;
    if (this._streetLevelViewer) {
      this._streetLevelPhotoUnsubscribe =
        streetLevelLayer.subscribePhotoViewer?.((view) =>
          streetLevelPhotoStore.publish(view),
        ) ?? null;
      streetLevelLayer.attachNavigation?.({
        begin: (noun, options) => this._beginDeferredNavigation(noun, options),
        reassert: (generation) => this._reassertNavigationHandoff(generation),
      });
    }
    const pinia = applicationPinia();
    const display = useDisplayStore(pinia);
    const chrome = usePanelChromeStore(pinia);
    const bhote = useBhoteKoshiPanelStore(pinia);
    const dock = useDockedStore(pinia);
    const context = useContextStore(pinia);
    this._streetLevelControls = new StreetLevelControls({
      root: this._streetLevelViewer,
      layer: streetLevelLayer,
      actions: {
        isEnabled: () => this._dataManager?.isEnabled('street-level') === true,
        setEnabled: (enabled) =>
          this._dataManager?.setEnabled('street-level', enabled, {
            origin: 'user',
          }),
        setParams: (params, options) =>
          this._dataManager?.setLayerParams('street-level', params, options),
        dockedPhoto: () => (dock.view?.kind === 'street' ? dock.view : null),
        dockedPhotoCanPresent: () =>
          !dock.stowed &&
          !document.hidden &&
          !document.body.classList.contains('stories-mode') &&
          Boolean(
            document
              .querySelector('.docked-view[data-kind="street"]')
              ?.getClientRects().length,
          ),
        // Tie the accepted photo to its pick so a newer selection can win.
        contextSelectionCover: () => this.contextSelectionCover?.(),
        photoRequested: (requestId, cover) =>
          document.dispatchEvent(
            new CustomEvent(STREET_LEVEL_PHOTO_REQUEST_EVENT, {
              detail: { requestId, cover },
            }),
          ),
        // A newer panel, tab or sheet choice owns the surface.
        watchContextSurface: (changed) =>
          watch(
            [
              () => chrome.panels['global-context-panel']?.collapsed,
              () => chrome.rightRailOpenRevision,
              () => display.phoneShell?.sheet,
              () => bhote.visiblePanel?.owner,
              () => context.inspectorTab,
            ],
            changed,
            { flush: 'sync' },
          ),
        revealPaidPhoto: (cover) => {
          if (!this.exitContextSelectionView(cover)) return false;
          this.setPanelCollapsed('global-context-panel', false, {
            persist: false,
          });
          this._revealContextInspector();
          return true;
        },
        isInspectorTab: () => context.inspectorTab === 'inspect',
        isContextExpanded: () =>
          chrome.panels['global-context-panel']?.collapsed === false,
        showPhoto: (photo, { revealFromOpen } = {}) =>
          announceStreetLevelPhoto(photo, { revealFromOpen }),
        focusContext: () =>
          document
            .querySelector('#global-context-panel .cyber-panel-body')
            ?.focus?.({ preventScroll: true }),
        showToast: (message) => this._showToast(message),
      },
    });
    this._streetLevelControls.connect();
  }

  /** Compose camera panel controls from the existing camera port and application actions. */
  _initCctvPanel() {
    const { cctvLayer } = this.services;
    this._cctvControls?.destroy();
    this._cctvControls = new CctvControls({
      elements: {
        _cctvAdjustBtn: this._cctvAdjustBtn,
        _cctvAutoHopBtn: this._cctvAutoHopBtn,
        _cctvAutoHopSec: this._cctvAutoHopSec,
        _cctvCalReadout: this._cctvCalReadout,
        _cctvCalibResetBtn: this._cctvCalibResetBtn,
        _cctvCalibSaveBtn: this._cctvCalibSaveBtn,
        _cctvCoverageBtn: this._cctvCoverageBtn,
        _cctvFrame: this._cctvFrame,
        _cctvFrameWrap: this._cctvFrameWrap,
        _cctvVideo: this._cctvVideo,
        _cctvPanel: this._cctvPanel,
        _cctvProjectionBtn: this._cctvProjectionBtn,
        _cctvSummary: this._cctvSummary,
      },
      cctv: cctvLayer,
      viewer: this.viewer,
      actions: {
        isEnabled: () => this._dataManager?.isEnabled('cctv'),
        setParams: (params, options) =>
          this._dataManager?.setLayerParams('cctv', params, options),
        showToast: (message) => this._showToast(message),
      },
    });
  }

  /**
   * Copy the ground point under the mouse, as "lat, lon" (the P key).
   * @returns {Promise<boolean>} Whether a point was copied.
   */
  async _copyCursorPoint() {
    const text = this._hudCursor?.copyText();
    if (!text) {
      this._showToast(t('Point at the ground to copy its coordinates'));
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      this._showToast(t('Copy failed'));
      return false;
    }
    this._showToast(t('Copied {point}', { point: text }));
    return true;
  }

  /**
   * Toggles the CCTV layer without moving the globe.
   * @param {boolean} [forceState] - Explicit on/off. Omit to toggle.
   * @returns {Promise<boolean>} False if the shell is disposed or the layer is unavailable.
   */
  async _toggleCctvEnabled(forceState) {
    if (this._disposed) return false;
    if (!this._dataManager || !this._dataManager.layers?.has('cctv')) {
      this._showToast(t('CCTV layer unavailable'));
      return false;
    }
    const enabled = this._dataManager.isEnabled('cctv');
    const target = typeof forceState === 'boolean' ? forceState : !enabled;
    if (target === enabled) return true;
    await this._dataManager.setEnabled('cctv', target, { origin: 'user' });
    return true;
  }

  /**
   * Programmatically collapses or expands a panel, persists the state,
   * and triggers layout recalculation for dependent panels.
   * @param {string} panelId - DOM id of the panel.
   * @param {boolean} collapsed - Whether to collapse the panel.
   * @param {object} [options] Disclosure ownership options.
   * @param {boolean} [options.explicit=false] Whether a direct user action owns the panel lane.
   * @returns {void}
   */
  setPanelCollapsed(...args) {
    return this._panelChrome.setPanelCollapsed(...args);
  }

  /**
   * Bring a panel into view on a phone, where the rails show only as tab
   * sheets: opens the sheet that holds it. Does nothing above 720px.
   * @param {string} panelId - DOM id of the panel.
   * @returns {void}
   */
  revealPanel(panelId) {
    if (!globalThis.matchMedia?.(MOBILE_SHELL_MEDIA_QUERY)?.matches) return;
    const sheet = sheetForPanelId(panelId);
    if (sheet) this._mobileShell?.setSheet(sheet);
    // The sheet opens at its top; a panel lower in the rail is scrolled to.
    document.getElementById(panelId)?.scrollIntoView?.({ block: 'nearest' });
  }

  _revealContextInspector() {
    this.revealPanel('global-context-panel');
    globalThis.dispatchEvent(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail: { inspect: true } }),
    );
  }

  contextSelectionCover() {
    const clean = document.body.classList.contains('ui-clean-view');
    return {
      cleanView: clean ? (this._cleanViewRevision ?? 0) : null,
      reconstruction:
        useBhoteKoshiPanelStore(applicationPinia()).visiblePanel?.owner ?? null,
    };
  }

  /** A deliberate item pick can leave Clean View or the reconstruction. */
  exitContextSelectionView(expected) {
    if (isContextSelectionBlocked(document.body)) return false;
    const bhote = useBhoteKoshiPanelStore(applicationPinia());
    const { cleanView, reconstruction } = this.contextSelectionCover();
    if (
      expected &&
      ((cleanView !== null && cleanView !== expected.cleanView) ||
        (reconstruction && reconstruction !== expected.reconstruction))
    )
      return false;
    const clean = cleanView !== null;
    if (reconstruction && bhote.controls?.leaveView?.() !== true) return false;
    if (clean) this.setCleanView(false);
    return true;
  }

  /**
   * Toggles "clean view" mode which hides all UI panels via a CSS body class.
   * @param {boolean} [forceEnabled] - Explicit on/off. Omit to toggle.
   * @returns {void}
   */
  toggleCleanView(forceEnabled) {
    const shouldEnable =
      typeof forceEnabled === 'boolean'
        ? forceEnabled
        : !document.body.classList.contains('ui-clean-view');
    if (document.body.classList.contains('ui-clean-view') !== shouldEnable)
      this._cleanViewRevision = (this._cleanViewRevision ?? 0) + 1;
    document.body.classList.toggle('ui-clean-view', shouldEnable);
    // Leaving clean view shows the panels again: repaint what they owe first.
    if (!shouldEnable) flushAllPanelContent();
    // The Visual panel's Clean UI toggle shows the state.
    useDisplayStore(applicationPinia()).publishCleanView(shouldEnable);
    this._scheduleLeftPanelLayout();
  }

  // ── Public control facade ──────────────────────────────────────────────
  // Deliberate API for voice tools and scripting. Every setter keeps the DOM
  // sliders, share-link state, and scene snapshots in sync, and returns
  // { ok, ...resultingState } so callers confirm only what actually happened.

  /**
   * Sets HUD visibility mode. 'auto' restores style-driven show/hide.
   * @param {'on'|'off'|'auto'} mode - Visibility mode.
   * @returns {{ok: boolean, visible?: boolean, layout?: string, error?: string}}
   */
  setHudVisible(mode) {
    const normalized = String(mode ?? '').toLowerCase();
    if (!['on', 'off', 'auto'].includes(normalized)) {
      return { ok: false, error: `Unknown HUD visibility mode: ${mode}` };
    }
    this.shareLinkManager?.claimRestoreLane?.('visual');
    this.hud.setMode(normalized);
    this._updateHudButtonState();
    this._syncShareState();
    return {
      ok: true,
      visible: !!this.hud.visible,
      mode: normalized,
      layout: this.hud.getVariant(),
    };
  }

  /**
   * Switches the HUD layout variant. The removed Cyber layout is accepted
   * as an alias: it opens Tactical with the Sonar style on.
   * @param {'tactical'|'minimal'|'cyber'} variantName - Layout variant.
   * @returns {{ok: boolean, layout?: string, visible?: boolean, error?: string}}
   */
  setHudLayout(variantName) {
    const variant = String(variantName ?? '').toLowerCase();
    if (!isHudLayout(variant) && !isLegacySonarHudLayout(variant)) {
      return { ok: false, error: `Unknown HUD layout: ${variantName}` };
    }
    this.shareLinkManager?.claimRestoreLane?.('visual');
    this._setHudVariant(variant);
    return {
      ok: true,
      layout: this.hud.getVariant(),
      visible: !!this.hud.visible,
    };
  }

  /**
   * Controls the detection overlay: on/off, mode, and density percent.
   * Density writes the slider AND the engine so share links and scene
   * snapshots stay truthful.
   * @param {object} [options]
   * @param {boolean} [options.enabled] - false forces OFF; true restores the current density profile.
   * @param {'sparse'|'balanced'|'dense'|'panoptic'} [options.mode] - Profile (legacy aliases accepted).
   * @param {number} [options.densityPct] - 0-100 density percent.
   * @param {'elastic'|'weighted'} [options.allocationStrategy] - Layer-capacity policy.
   * @param {number} [options.fadePct] - Fade distance as 0-40% of the keyhole radius.
   * @param {number} [options.outsideOpacityPct] - Opacity beyond the fade distance, 0-100%.
   * @returns {{ok: boolean, detectionMode?: string, densityPct?: number|null, error?: string}}
   */
  setDetection(...args) {
    return this._visualSettings.setDetection(...args);
  }

  /**
   * Suspends detection for `reason`: nothing of it is solved, painted or
   * drawn until `resumeDetection(reason)`, whatever else resumes it: for a
   * while the world overlay (detection's boxes and labels) is hidden.
   * @param {string} reason
   */
  suspendDetection(reason) {
    this.services.suspendDetection(reason);
  }

  /**
   * Resumes detection after `suspendDetection(reason)`.
   * @param {string} reason
   */
  resumeDetection(reason) {
    this.services.resumeDetection(reason);
  }

  /**
   * Switches the basemap stack and reports whether the switch landed.
   * @param {string} stackId - One of mapStackController.getStacks() ids.
   * @param {object} [options]
   * @param {boolean} [options.syncShare=true] - Whether to update the share link.
   * @returns {Promise<{ok: boolean, activeStack?: string, error?: string|null, available?: string[]}>}
   */
  async setMapStack(stackId, { syncShare = true } = {}) {
    if (!this.mapStackController) {
      return { ok: false, error: 'Map stack controller unavailable' };
    }
    const stacks = this.mapStackController.getStacks();
    const target = stacks.find((stack) => stack.id === stackId);
    if (!target) {
      return {
        ok: false,
        error: `Unknown map stack: ${stackId}`,
        available: stacks.map((s) => s.id),
      };
    }
    if (!target.available) {
      // The controller knows why (Google 3D: no Maps key; others: no ion token).
      return {
        ok: false,
        error:
          target.unavailableReason ||
          `${target.label} requires a Cesium ion token`,
        activeStack: this.mapStackController.getActiveId(),
      };
    }
    await this._setMapStack(stackId, { syncShare });
    const state = this.mapStackController.getState();
    const landed = state.activeId === stackId;
    return {
      ok: landed,
      activeStack: state.activeId,
      error: landed ? null : state.lastError || 'Map stack did not switch',
    };
  }

  /**
   * Controls bloom post-processing. Intensity is the UI percent (0-200).
   * @param {object} [options]
   * @param {boolean} [options.enabled]
   * @param {number} [options.intensityPct] - 0-200.
   * @returns {{ok: boolean, bloom: {enabled: boolean, intensityPct: number|null}}}
   */
  setBloom(...args) {
    return this._visualSettings.setBloom(...args);
  }

  /**
   * Controls sharpen post-processing. Intensity is the UI percent (0-100).
   * @param {object} [options]
   * @param {boolean} [options.enabled]
   * @param {number} [options.intensityPct] - 0-100.
   * @returns {{ok: boolean, sharpen: {enabled: boolean, intensityPct: number|null}}}
   */
  setSharpen(...args) {
    return this._visualSettings.setSharpen(...args);
  }

  /**
   * Controls the celestial ring. The Display button uses `focus=true` when the
   * ring is disabled or unavailable at the current zoom, turning the control
   * into a reveal action instead of requiring a separate globe-navigation step.
   * @param {boolean} enabled
   * @param {object} [options]
   * @param {boolean} [options.syncShare=true]
   * @param {boolean} [options.focus=false]
   * @returns {{ok:boolean, celestialRing:{enabled:boolean,visible:boolean}, cameraFocused:boolean, error?:string}}
   */
  setCelestialRingEnabled(...args) {
    return this._visualSettings.setCelestialRingEnabled(...args);
  }

  /**
   * Enables/disables clean view (hides all UI chrome).
   * @param {boolean} [enabled] - Omit to toggle.
   * @returns {{ok: boolean, cleanView: boolean}}
   */
  setCleanView(enabled) {
    this.toggleCleanView(enabled);
    return {
      ok: true,
      cleanView: document.body.classList.contains('ui-clean-view'),
    };
  }

  /** Apply sonar visual-style settings through the shared visual controls. */
  setCyberSonar(settings) {
    return setCyberSonarControls(this, settings);
  }

  /**
   * Switch the HUD visual style theme (`'dual-reg'`, `'vault'`, `'dual-bezel'`, `'classic'`).
   * @param {string} styleName
   * @returns {{ok: boolean, style?: string, visible?: boolean, error?: string}}
   */
  setHudStyle(styleName) {
    const style = String(styleName ?? '').toLowerCase();
    if (!isHudStyle(style)) {
      return { ok: false, error: `Unknown HUD style: ${styleName}` };
    }
    this._setHudStyle(style);
    return {
      ok: true,
      style: this.hud?.getHudStyle?.() ?? style,
      visible: !!this.hud?.visible,
    };
  }

  /**
   * Set or clear optional host-supplied HUD identity banner lines.
   * @param {{classification?: string|null, system?: string|null, accent?: boolean}|null} [identity]
   */
  setHudIdentity(identity = null) {
    this.hud?.setIdentity?.(identity);
    return this.hud?.getIdentity?.() ?? null;
  }

  /**
   * Full control-state snapshot — single source for voice read-back so the
   * agent confirms from the same state it acted on.
   * @returns {object} Current style/stack/HUD/detection/post-processing state.
   */
  getControlState() {
    const hudEl = globalThis.document?.getElementById?.('intel-hud');
    const hudStyle =
      hudEl?.ownerDocument?.defaultView?.getComputedStyle?.(hudEl);
    const hudObscured = hudEl?.classList?.contains?.('active')
      ? hudStyle?.visibility === 'hidden'
      : Boolean(
          hudEl?.ownerDocument?.body?.classList?.contains?.('stories-mode'),
        );
    const hudDisplayed =
      !!hudEl &&
      !!this.hud?.visible &&
      this.hud?.displayed !== false &&
      hudStyle?.display !== 'none' &&
      !hudObscured;
    return {
      style: this.activeStyle || 'normal',
      mapStack: this.mapStackController?.getActiveId?.() || null,
      hud: {
        visible: !!this.hud?.visible,
        displayed: hudDisplayed,
        layout: this.hud?.getVariant?.() || null,
        style: this.hud?.getHudStyle?.() || null,
        sonar: getCyberSonarControlState(globalThis.document, {
          hudActive: this.hud ? !!this.hud.visible : undefined,
        }),
      },
      detection: this.getDetectionState(),
      bloom: {
        enabled: !!this.bloomEnabled,
        intensityPct: this._visualSettings.bloomIntensityPct,
      },
      sharpen: {
        enabled: !!this.sharpenEnabled,
        intensityPct: this._visualSettings.sharpenIntensityPct,
      },
      celestialRing: {
        enabled: this.celestialRingEnabled,
        visible: !!this.celestialRing?.visible,
      },
      orbiting: !!this.orbitController?.active,
      models3d: {
        enabled: !!this._models3dEnabled,
        mode: this._models3dMode || 'proximity',
      },
      recording: !!this._recording._recordingMode,
      cleanView: document.body.classList.contains('ui-clean-view'),
    };
  }

  /**
   * Captures the current camera position and orientation as a serializable object.
   * @returns {{lat: number, lon: number, alt: number, heading: number, pitch: number, roll: number}|null}
   */
  getCameraState() {
    const pose = findCamera(this.viewer)?.pose();
    if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon))
      return null;
    return {
      lat: pose.lat,
      lon: pose.lon,
      alt: pose.height,
      heading: toDegrees(pose.heading),
      pitch: toDegrees(pose.pitch),
      roll: toDegrees(pose.roll),
    };
  }

  /**
   * Flies the camera to a previously captured camera state using cubic ease-in-out.
   * @param {{lat: number, lon: number, alt: number, heading?: number, pitch?: number, roll?: number}} cameraState
   * @param {number} [duration=2.8] - Flight duration in seconds.
   * @returns {void}
   */
  applyCameraState(cameraState, duration = 2.8) {
    if (!cameraState) return null;
    if (hasExplicitNonZeroHeading(cameraState.heading))
      this._cameraOrientationControls?.unlockNorthLock({ ifNotYielded: true });
    return cameraOf(this.viewer).flyTo(
      { lon: cameraState.lon, lat: cameraState.lat, height: cameraState.alt },
      {
        orientation: {
          heading: toRadians(cameraState.heading || 0),
          pitch: toRadians(cameraState.pitch || -35),
          roll: toRadians(cameraState.roll || 0),
        },
        durationS: Math.max(0.2, duration || 0),
        easing: 'cubicInOut',
      },
    );
  }

  /**
   * Temporarily yield Explore north-lock while an external mode (Auto-Tour,
   * Stories) drives the camera. Returns an idempotent release callback.
   * @param {string} reason
   * @returns {() => void}
   */
  suspendNorthLock(reason) {
    return (
      this._cameraOrientationControls?.suspendNorthLock?.(reason) ?? (() => {})
    );
  }

  /**
   * Unlock Explore north-lock for the current view (e.g. an explicit non-zero
   * bearing command).
   * @returns {void}
   */
  unlockNorthLock() {
    this._cameraOrientationControls?.unlockNorthLock?.();
  }

  /**
   * Restores a full visual state snapshot, applying style, bloom, sharpen,
   * HUD, detection, and per-style shader uniforms. Used by scene recipes
   * and share-link restore. Async so the map-stack switch resolves before
   * the share state is synced; callers may fire-and-forget.
   * @param {object} [state={}] - Visual state object (as returned by getVisualState).
   * @param {object} [options]
   * @param {(() => boolean)|null} [options.isCurrent] Caller liveness predicate.
   *   The map-stack switch is this method's ONLY suspension point, and the
   *   shader-uniform writes come after it — so a caller superseded while that
   *   switch is in flight would otherwise resume and commit the look of a
   *   state the operator has already moved past. Scene playback reproduced
   *   exactly that: a stale shot's uniforms landing on top of the live run.
   *   Omit it and the method behaves as it always has.
   * @returns {Promise<boolean>} Whether the state was committed.
   */
  async applyVisualState(...args) {
    return this._visualSettings.applyVisualState(...args);
  }

  // ── Parameter Sliders ─────────────────────────

  /**
   * Rebuilds the parameter slider panel for the given style's shader uniforms.
   * Creates a labeled range input for each tunable uniform. Hides the panel
   * for 'normal' mode which has no shader parameters.
   * @param {string} styleName - Style name whose uniforms to display.
   * @returns {void}
   */
  _updateSliderPanel(...args) {
    return this._visualSettings._updateSliderPanel(...args);
  }

  // ── Style switching ───────────────────────────

  /**
   * Switches the active visual style. Handles full lifecycle:
   * 1. Crossfades the previous shader stage intensity to 0.
   * 2. Crossfades the new shader stage intensity to 1.
   * 3. Applies style preset defaults (bloom/sharpen/HUD) if applyPreset is true.
   * 4. Updates button highlights, style indicator, slider panel, HUD, and detection overlay.
   * @param {string} styleName - Target style ('normal'|'retro'|'surveillance'|'thermal'|'anime'|'noir').
   * @param {object} [options]
   * @param {boolean} [options.applyPreset=true] - Whether to apply STYLE_PRESET_DEFAULTS for the new style.
   * @returns {void}
   */
  setStyle(...args) {
    return this._visualSettings.setStyle(...args);
  }

  // ── Shader transitions ────────────────────────

  _startAnimationLoop() {
    this._visualEffects.startAnimationLoop();
  }

  /**
   * Release camera ownership when a resolved Location destination starts.
   * Contact mode and its selected subject remain intact so FOCUS can return to
   * that subject after the user finishes inspecting the destination.
   * @returns {boolean} Whether a Contact subject remains selected.
   */
  beginLocationNavigation() {
    this._stampNavigation();
    this.cockpitView?.exit({ restoreTracking: false });
    return this._releaseFollowCamera({ preserveVesselSelection: false });
  }

  /**
   * Answer the top-center action that clears only manager-owned data layers;
   * the caller owns its transaction, and the button stays focusable while it
   * runs.
   */
  _initClearSelectedLayersButton() {
    const store = useGlobeActionsStore(applicationPinia());
    if (this._clearLayersToken) store.detach(this._clearLayersToken);
    this._clearLayersToken = store.connect({
      clear: () => {
        if (!this._disposed) void this.clearSelectedLayers();
      },
    });
    // A clear under way as the shell connects again stays on the button.
    if (this._clearBusy != null)
      store.publishClearBusy(this._clearLayersToken, this._clearBusy);
  }

  /**
   * Publish this shell's clear under way; the button shows it while this
   * shell answers the clear.
   */
  _publishClearBusy(busy) {
    if (this._disposed) return;
    this._clearBusy = Boolean(busy);
    if (this._clearLayersToken)
      useGlobeActionsStore(applicationPinia()).publishClearBusy(
        this._clearLayersToken,
        busy,
      );
  }

  /**
   * Answer the globe and cockpit reset buttons through the location controls,
   * or stop answering them (null).
   */
  _connectGlobeReset(controls) {
    const store = useGlobeActionsStore(applicationPinia());
    if (this._resetToken) store.detach(this._resetToken);
    this._resetToken = controls
      ? store.connect({
          reset: () => controls.reset(),
          home: () => {
            if (!this._disposed) void this.returnToStart();
          },
        })
      : null;
    // A reset under way as the controls are replaced stays on the buttons.
    if (this._resetToken && this._globeResetting != null)
      store.publishResetting(this._resetToken, this._globeResetting);
  }

  /** Publish a reset to the full globe view under way. */
  _publishGlobeResetting(busy) {
    if (this._disposed) return;
    this._globeResetting = Boolean(busy);
    if (this._resetToken)
      useGlobeActionsStore(applicationPinia()).publishResetting(
        this._resetToken,
        busy,
      );
  }

  /**
   * Stop answering the globe actions. Its clear under way goes with its
   * owner, and its camera state too; a newer shell's stays.
   */
  _releaseGlobeActions() {
    const store = useGlobeActionsStore(applicationPinia());
    if (store.owns(this._orientationToken, 'tilt')) store.publishCamera(null);
    if (this._clearLayersToken) store.detach(this._clearLayersToken);
    if (this._shareToken) store.detach(this._shareToken);
    if (this._orientationToken) store.detach(this._orientationToken);
    if (this._resetToken) store.detach(this._resetToken);
    this._clearLayersToken = this._shareToken = this._orientationToken = null;
    this._resetToken = null;
  }

  /** Wire Google Maps-style tilt and north-up camera actions. */
  _initCameraOrientationControls() {
    const store = useGlobeActionsStore(applicationPinia());
    this._cameraOrientationControls?.destroy();
    if (this._orientationToken) store.detach(this._orientationToken);
    const token = store.connect({
      tilt: () => controls.tilt(),
      northUp: () => controls.northUp(),
      toggleNorthLock: () => controls.toggleNorthLock(),
    });
    this._orientationToken = token;
    // A newer shell's controls own what the buttons show.
    const controls = bindCameraOrientationControls({
      viewer: this.viewer,
      // Every drawn frame publishes: a state the store already shows stops
      // here, before the store's actions run.
      publish: (state) => {
        const shown = store.camera;
        if (
          shown?.tilted === state.tilted &&
          shown.heading === state.heading &&
          shown.northLocked === state.northLocked &&
          shown.blockedPulse === state.blockedPulse
        )
          return;
        if (store.owns(token, 'tilt')) store.publishCamera(state);
      },
      runNavigation: (noun, navigate) =>
        this._navigation.runOrientation(noun, navigate),
      showToast: (message) => this._showToast(message),
    });
    this._cameraOrientationControls = controls;
  }

  // ── Share Button ─────────────────────────────

  /**
   * Wires the share button. By default it copies the current share link to the
   * clipboard; a host may pass `services.shareLink(url)` to share it another way
   * (a system share sheet, for example). It resolves to 'shared', 'copied',
   * 'cancelled' (no toast) or false (failed).
   * @returns {void}
   */
  _initShareButton() {
    const store = useGlobeActionsStore(applicationPinia());
    if (this._shareToken) store.detach(this._shareToken);
    this._shareToken = store.connect({ share: () => this._share() });
  }

  /** Share or copy the current link, then say how it went. */
  async _share() {
    if (this._disposed) return;
    const share = this.services.shareLink;
    let result;
    if (typeof share === 'function') {
      // A host's hook may return a plain value or throw; both are answers.
      result = await Promise.resolve()
        .then(() => {
          const href = this.shareLinkManager.buildLink();
          return href ? share(href) : false;
        })
        .catch(() => false);
    } else {
      result = (await this.shareLinkManager.copyLink()) ? 'copied' : false;
    }
    if (this._disposed || result === 'cancelled') return;
    this._showToast(
      result === 'shared'
        ? t('Link shared')
        : result === 'copied'
          ? t('Link copied!')
          : t('Copy failed'),
    );
  }

  // ── HUD Toggle ───────────────────────────────

  /**
   * Shows the tactical HUD and wires the Cockpit Display toggle and portal.
   * @returns {void}
   */
  _initHUDToggle() {
    this._setHudVariant('tactical');
    this.hud.setMode('on');
    this._updateHudButtonState();

    this._lifetime.listen(this._cockpitDisplayToggleBtn, 'click', () => {
      this._setCockpitDisclosure(
        'display',
        !this._cockpitDisclosureOpen('display'),
      );
    });
    this._initCockpitDisplayPortal();
  }

  /** Terminal result for the complete initial share restoration. */
  get initialRestorePromise() {
    return (
      this._initialShareRestorePromise ||
      Promise.resolve({ status: 'not-requested' })
    );
  }

  /**
   * Tear down the StyleManager — cancel animation loop, clear intervals,
   * and release resources. Call this before discarding the instance to
   * prevent leaked rAF loops and event listeners.
   * @returns {Promise<void>} Resolves after focused-session state restoration.
   */
  async dispose() {
    const { destroyTrackedReadout, destroyWorldOverlay, destroyDetection } =
      this.services;
    if (this._disposed) return;
    // First, so a teardown step that throws cannot leave this application's card imagery drawn.
    this._releaseCardImagery?.();
    this._releaseCardImagery = null;
    useOmnibarStore(applicationPinia()).connect(null);
    this._removeRailEdgeScroll?.();
    this._removeEntityContext?.();
    this._removePlacePick?.();
    this._shareRestoration.destroy();
    this._feedback.clearLoadingStatus();
    this._disposed = true;
    this._navigation.stop();
    this._shareState.destroy();
    this._locationNavigation.destroy();
    this._lifetime.destroy();
    useLocaleStore(applicationPinia()).publishPicker(null);
    useThemePickerStore(applicationPinia()).shown = false;
    this._recording.destroy();
    this._mobileShell?.destroy();
    this._panelNavigation?.destroy();
    this._wildlifeSightingCard?.destroy();
    this._ui.destroy();
    this._panelChrome.destroy();
    this._offPlacePacks();
    this._feedback.destroy();

    this._displayBindings.destroy();
    this._hudCursorUnwatch?.();
    this._hudCursorUnwatch = null;
    this._hudCursor?.destroy();
    this._hudCursor = null;
    this._mapSourceControls?.destroy();
    useDisplayStore(applicationPinia()).connectMapSource(null);
    useDisplayStore(applicationPinia()).publishMapSource(null);
    this._cameraOrientationControls?.destroy();
    this._releaseGlobeActions();
    this._cctvControls?.destroy();
    this.services?.streetLevelLayer?.attachNavigation?.(null);
    this._streetLevelControls?.destroy();
    this._radioControls?.destroy();
    this._liveControls?.destroy();
    this._liveOfferedUnwatch?.();
    this._liveOfferedUnwatch = null;
    this._stationPanelUnsubscribe?.();
    this._stationPanelUnsubscribe = null;
    if (this._stationOwner)
      useStationStore(applicationPinia()).detach(this._stationOwner);
    this._stationOwner = null;
    this._localSdrControls?.destroy();
    this._awarenessDirectionUnsubscribe?.();
    this._awarenessDirectionUnsubscribe = null;
    useAwarenessDirectionStore(applicationPinia()).publish(null);
    this._spaceMissionsControls?.destroy();
    this._spaceMissionsControls = null;
    this._missionReplayUnsubscribe?.();
    this._missionReplayUnsubscribe = null;
    this._streetLevelPhotoUnsubscribe?.();
    this._streetLevelPhotoUnsubscribe = null;
    useMissionReplayStore(applicationPinia()).publish(null);
    useStreetLevelPhotoStore(applicationPinia()).publish(null);
    this._cockpitCoordinator.stop();
    this._visualSettings.stop();
    this.shareLinkManager?.destroy();
    this._layerBindings.stop();

    // Invalidate any in-flight Context transaction the same way a newer request
    // would. Without this, a reinstatement already past its awaits could
    // re-enable a mode's entry layer and republish `_contextMode` while the
    // rest of teardown is tearing those very layers down.
    this._contextControls.stop();
    this._navigation.destroy();
    // Close camera-entry seams synchronously. Context restoration may await
    // layer work, so leaving these listeners attached until afterward lets a
    // focus event release tracking or start a flight during teardown.
    await this._contextControls.restoreForDisposal();
    // IR boost teardown BEFORE detaching the data manager: restore fog and
    // un-boost both aircraft layers so a surviving viewer or replacement
    // manager doesn't inherit sensor state.
    this._visualSettings.releaseIrBoost();
    this._cockpitCoordinator.destroy();
    this._contextControls.disconnect();
    this._layerBindings.disconnect();

    if (this._windowResizeHandler) {
      window.removeEventListener('resize', this._windowResizeHandler);
      this._windowResizeHandler = null;
    }
    destroyTrackedReadout();
    destroyDetection();
    this._overlayActionsUnsubscribe?.();
    this._overlayActionsUnsubscribe = null;
    destroyWorldOverlay();
    const overlayActionsStore = useWorldOverlayActionsStore(applicationPinia());
    overlayActionsStore.connect(null);
    overlayActionsStore.publish(null);
    this.celestialRing?.destroy();
    this._visualSettings.destroy();
  }
}
