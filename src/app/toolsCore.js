import { followedOf, onFollowChanged } from '../data/followed.js';
import { getSelectedEntityContext } from '../data/contextStore.js';
import { LAYER_RESTORE_ORIGINS } from '../data/layerState.js';
import { worldClock } from '../time/worldClock.js';
import { createSmartLayersController } from '../smartLayers/controller.js';
import { createSmartLayersPresenter } from '../ui/smartLayersPresenter.js';
import {
  isCoreSmartLayersPaused,
  observeCoreSmartLayersPause,
} from './smartLayersPause.js';
import {
  bootStories,
  stopVoiceForStories,
  storiesOpener,
} from '../stories/boot.js';
import { t } from '../i18n/index.js';
import {
  imageryInInspect,
  lastLoadedCounts,
  showImageryInInspect,
} from '../ui/contextLists.js';
import { IMAGERY_WORKFLOW, showPassImagery } from '../ui/imageryHere.js';
import { installRecentImageryWorkflow } from './recentImageryWorkflow.js';
import {
  DIRECTIONS_WORKFLOW,
  installDirectionsWorkflow,
} from './directionsWorkflow.js';
import { useRunsStore } from '../ui/stores/runs.js';
import { useStoriesStore } from '../ui/stores/stories.js';
import { SceneDirector } from '../scenes/director.js';
import { initAnnotations } from '../annotations/index.js';
import { initDrawTool } from '../annotations/drawTool.js';
import {
  claimPointer,
  isPointerFree,
  releasePointer,
} from '../data/inputOwnership.js';
import { initGeoFileImport } from '../ui/geoFileImport.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { useAreasStore } from '../ui/stores/areas.js';
import { installAnswerHost } from './answerHost.js';
import { installAreaHost } from './areaHost.js';
import { installKeepHost } from './keepHost.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { viewBounds as viewBoundsOf } from '../voice/viewBounds.js';
import { installWorkflows, viewOf } from './workflows.js';
import { createContextCardOpener } from '../ui/stores/entityCard.js';
import { initImageryBoxTool } from '../ui/imageryBoxTool.js';
import { initGroundPickTool } from '../ui/groundPickTool.js';
import { createRecentImageryPanel } from '../ui/recentImagery.js';
import { openingPlaying, subscribeOpeningState } from './openingIntro.js';
import { stopGlobeJump } from '../globeJump.js';
import { localGeoJsonServices } from './localGeojsonServices.js';
import { initGevVoiceCommands } from '../voice/gevRealtime.js';
import { isStoriesOpen } from '../voice/realtimeInputPolicy.js';
import { installViews, isEmbeddedInline } from './embed.js';
import {
  installScopeMask,
  destroyScopeMask,
  isScopeMaskEnabled,
} from '../scopeMask.js';
import { KEYHOLE_OUTER_RADIUS } from '../celestialRing.js';
import { installGlobeInViewRecovery } from './globeInViewRecovery.js';
import { installLayerReleaseTrim } from '../sceneCommandRelease.js';
import {
  getRenderGovernorDiagnostics,
  governorRequestRender,
  holdContinuousRender,
  releaseContinuousRender,
} from '../renderGovernor.js';
import { entityRecord, readEntityRecord } from '../data/entityRecords.js';
import { overlayHost } from './layers/overlayHost.js';

/**
 * Attach scene tools, rendering listeners and the application debug handle.
 * `scene` is what `createApplicationScene` returns; its `trimStaleCommands`
 * runs after each layer disable (a scene without one keeps that memory).
 * `library.fetchTile` and `library.fetchData` fetch the Data Library's tiles
 * and proxied datasets in place of the defaults (`createLibrarySource`).
 * `library.fetchImpl` asks the library server (its catalog) in place of the
 * page's fetch, for a server that wants the application's own credentials.
 * `library.requireCatalog` offers only what the server's library catalog
 * names, and nothing while it does not answer. `library: false` leaves the
 * Data Library out: no catalog is asked, and no Browse button is drawn.
 * `areaPageSection({ element, area, signal })` draws an application's own
 * section on each area's page in Context ▸ Areas (see `./areaHost.js`); the
 * returned `areas.setAttention(on)` puts a dot on the Areas tab.
 * `areaLayerDetail(layerId)` says how a layer's row in What's inside now
 * opens: its splits, rows, list action or own component (see `./areaHost.js`). The
 * returned `keep` lets a host keep the person's shapes, files, groups and
 * ended runs across a reload (see `./keepHost.js`).
 * `importPictures` takes PNG, JPEG and WebP pictures that carry no place, so
 * the application can let the person put them on the map. It is
 * `{ offered(), subscribe(listener), open(options), page }`: `offered` says
 * whether Import takes new pictures now, and `subscribe` hears that change.
 * `open({ file, state, visible, signal, changed })` answers
 * `{ drawing, row(), state() }`: `drawing` has a settable `show`, `points()`
 * (its footprint, `[lon, lat, height]`, none while it has no place) and
 * `destroy()`; `row()` is what its line in Context ▸ Areas says,
 * `{ note, warning, thumbnail }`; `state()` is the plain data `keep` stores
 * and hands back to `open`. Calling `changed()` reads both again. `page` is the
 * component its page draws, with the published `file` (`file.picture` is what
 * `open` answered); it emits `toggle` (show or hide), `fly` (fly to it) and
 * `remove`. Without it Import refuses pictures as before.
 * `voice.answerHost` (`{ presentResult, cardBodies, replyFooter,
 * attachmentsNote }`) is an application's own look at the answers: how a tool
 * result becomes a card, which component draws a card's body by its `kind`, a
 * line under each reply and one over the draft's attachments (see
 * `./answerHost.js`).
 */
export function createApplicationToolsCore({
  scene,
  controls,
  data,
  loadingScreen,
  placeSearch,
  voice: voiceOptions = {},
  startChrome,
  onSceneDirector,
  sceneDataPacks,
  sceneFileFormat = null,
  drawMarkActions = [],
  areaPageSection = null,
  areaLayerDetail = null,
  importPictures = null,
  library = {},
  dataLibraryFactories = null,
  createChatSettings = null,
  mountTypedAgent = null,
  smartLayers = undefined,
  workflowCatalog = null,
  signal,
  defer,
}) {
  if (
    library !== false &&
    (!dataLibraryFactories?.createDataLibrary ||
      !dataLibraryFactories?.flyToLibraryExtent ||
      !dataLibraryFactories?.createLibraryBrowser ||
      !dataLibraryFactories?.useDataLibraryStore)
  )
    throw new TypeError(
      'Data Library requires dataLibraryFactories or library: false',
    );
  const { viewer, renderer, tileset, mapStackController, operations } = scene;
  const { styleManager, cockpitCloudEffects } = controls;
  const { dataManager } = data;
  const sceneDirector = new SceneDirector(viewer, styleManager, dataManager, {
    dataPacks: { overlayHost, ...sceneDataPacks },
    fileFormat: sceneFileFormat,
    isMapStackAvailable: (id) =>
      mapStackController?.isStackAvailable(id) === true,
  });
  dataManager.layers
    .get('bhote-koshi-2026')
    ?.module.attachSceneController(sceneDirector);
  defer(() => sceneDirector.destroy());
  defer(
    installGlobeInViewRecovery(viewer, {
      // The scope mask hides everything outside its keyhole.
      keyholeRadius: () => (isScopeMaskEnabled() ? KEYHOLE_OUTER_RADIUS : 0),
      // An authored scene frames its own shots, holds included, and the
      // opening starts with the globe as a speck.
      paused: () => sceneDirector.running || openingPlaying(),
    }),
  );
  // Stop the module-wide jump at teardown so the next application starts idle.
  defer(stopGlobeJump);
  onSceneDirector?.(sceneDirector);
  let smartLayersController = null;
  if (smartLayers !== false) {
    const hasRealShareState = () =>
      Boolean(
        styleManager._initialShareState &&
        styleManager._initialShareState.layerOrigin !==
          LAYER_RESTORE_ORIGINS.local,
      );
    let initialSharePending = hasRealShareState();
    const isCorePaused = () =>
      isCoreSmartLayersPaused({
        doc: document,
        styleManager,
        sceneDirector,
        openingPlaying,
        isEmbeddedInline,
        initialSharePending: () => initialSharePending,
      });
    const protectedLayerIds = () => {
      const ids = new Set();
      const selected = getSelectedEntityContext({ dataManager });
      if (selected?.layerId) ids.add(selected.layerId);
      const followed = followedOf(viewer);
      if (followed) {
        const recordLayer = followed.entity
          ? readEntityRecord(followed.entity)?.layerId
          : null;
        if (recordLayer) ids.add(recordLayer);
        else if (typeof followed.key === 'string') {
          const prefix = followed.key.split(':')[0];
          if (prefix && dataManager.layers.has(prefix)) ids.add(prefix);
        }
      }
      return ids;
    };
    smartLayersController = createSmartLayersController({
      manager: dataManager,
      camera: renderer.camera,
      clock: worldClock,
      paused: isCorePaused,
      selectionLayerId: protectedLayerIds,
      startLayerIds: styleManager._shareRestoration?._startLayers ?? [],
      hasShareState: hasRealShareState,
      host: smartLayers && typeof smartLayers === 'object' ? smartLayers : {},
    });
    const smartLayersPresenter = createSmartLayersPresenter({
      controller: smartLayersController,
      presentation: data.presentation,
    });
    const syncSmartPause = () => {
      smartLayersController.syncPause();
      smartLayersPresenter.syncSuppression();
    };
    const onInitialShareSettled = () => {
      initialSharePending = false;
      smartLayersController.notifyInitialShareRestoreSettled();
    };
    const onNavShareSettled = (event) => {
      const detail = event?.detail;
      const isShare =
        typeof detail?.dormantShare === 'boolean'
          ? detail.dormantShare
          : detail?.layerOrigin !== LAYER_RESTORE_ORIGINS.local;
      smartLayersController.notifyNavigationRestoreSettled({ isShare });
    };
    const onGlobeReset = () => {
      smartLayersController.notifyGlobeReset();
    };
    void Promise.resolve(styleManager.initialRestorePromise).finally(
      onInitialShareSettled,
    );
    window.addEventListener(
      'gev:initial-share-restore-settled',
      onInitialShareSettled,
    );
    window.addEventListener(
      'gev:share-navigation-restore-settled',
      onNavShareSettled,
    );
    window.addEventListener('gev:globe-reset', onGlobeReset);
    const stopCorePauseObservers = observeCoreSmartLayersPause({
      doc: document,
      pinia: applicationPinia(),
      subscribeOpeningState,
      onChange: syncSmartPause,
    });
    defer(() => {
      window.removeEventListener(
        'gev:initial-share-restore-settled',
        onInitialShareSettled,
      );
      window.removeEventListener(
        'gev:share-navigation-restore-settled',
        onNavShareSettled,
      );
      window.removeEventListener('gev:globe-reset', onGlobeReset);
      stopCorePauseObservers();
      smartLayersPresenter.destroy();
      smartLayersController.destroy();
    });
  }
  // Stories: GEV scenes on this globe, from a Stories button. Its screens,
  // styles, story data and controller load on first use.
  const storiesStore = useStoriesStore(applicationPinia());
  let voiceCommands;
  const stories = bootStories({
    // Inline in a host page, the URL and history are the host's.
    available: !isEmbeddedInline(),
    viewer,
    director: sceneDirector,
    store: storiesStore,
    onEnter: () => {
      if (stopVoiceForStories(voiceCommands?.session))
        storiesStore.flashToast(t('Voice is disabled in Stories.'), 4000);
    },
    onLoadFailed: () =>
      styleManager._showToast?.(
        t('Stories could not load. Check the connection and try again.'),
      ),
  });
  defer(() => stories.destroy());
  const annotations = initAnnotations({
    viewer,
    tileset,
    placeSearch,
    resolver: operations.annotationResolver,
  });
  defer(() => {
    if (window.__gevAnnotations === annotations) delete window.__gevAnnotations;
    annotations.destroy();
  });
  // Analysis workflows, when the app supplies the catalog their tools run
  // through: Core's own (src/workflows/coreWorkflows.js) and any a host
  // registers on `workflows.registry`.
  const workflows = workflowCatalog
    ? installWorkflows({
        pinia: applicationPinia(),
        annotations,
        catalog: () =>
          workflowCatalog({ viewBounds: () => viewBoundsOf(viewer) }),
        run: (name, args) => voiceCommands.runner(name, args, { signal }),
        currentView: () => viewOf(viewBoundsOf(viewer)),
        showImagery: async (place, pick, scope, params = {}) => {
          // A run on the pass's own place, with its buffer, where Recent
          // Imagery is a workflow.
          const started = useRunsStore(applicationPinia()).startWith(
            IMAGERY_WORKFLOW,
            scope,
            { ...params, pick },
          );
          if (started?.run) return { run: started.run };
          const shown = await showPassImagery(place, pick, dataManager);
          if (shown) void showImageryInInspect();
          return shown;
        },
      })
    : null;
  if (workflows) defer(() => workflows.destroy());
  const displayStore = useDisplayStore(applicationPinia());
  // The Display panel's controls answer through the store; returns the
  // disconnect.
  const connectDisplay = (actions) => {
    const token = displayStore.connect(actions);
    return () => displayStore.detach(token);
  };
  // TOOLS ▸ Draw: the same whiteboard, drawn by hand. It claims the pointer
  // while a session is open, so its teardown belongs to the application
  // lifetime rather than to whoever last pressed the button. A row's fly-to
  // goes through the shell's navigation policy, as Import's does.
  // `drawMarkActions` are an application's own buttons on a drawn area's or
  // line's row (annotations/drawMarks.js); the standalone shell adds none.
  const drawTool = initDrawTool({
    viewer,
    annotations,
    navigation: styleManager,
    publish: (view) => displayStore.publishDraw(view),
    connect: connectDisplay,
    markActions: drawMarkActions,
  });
  defer(() => drawTool?.destroy());
  // A Setup field's point picked on the globe (Directions' From and To).
  const groundPick = initGroundPickTool({ viewer });
  const disconnectGroundPick = connectDisplay({
    pickGroundPoint: () => groundPick.pick(),
    cancelGroundPick: () => groundPick.cancel(),
  });
  defer(() => {
    disconnectGroundPick();
    groundPick.destroy();
  });
  // TOOLS ▸ Map tools ▸ Directions: a run in Context ▸ Runs drives the
  // Directions layer, whose switch row goes (src/app/directionsWorkflow.js).
  const directionsWorkflow = installDirectionsWorkflow({
    workflows,
    dataManager,
    presentation: data.presentation,
    publish: (view) => displayStore.publishDirections(view),
    connect: connectDisplay,
    flyTo: ({ lat, lon, rangeM }) =>
      void voiceCommands.runner(
        'fly_to_location',
        { latitude: lat, longitude: lon, viewMode: 'overview', rangeM },
        { signal },
      ),
    openSetup: () =>
      useRunsStore(applicationPinia()).openSetup(DIRECTIONS_WORKFLOW),
    annotations,
  });
  defer(() => directionsWorkflow?.destroy());
  const areaHost = installAreaHost(useAreasStore(applicationPinia()), {
    pageSection: areaPageSection,
    layerDetail: areaLayerDetail,
    picturePage: importPictures?.page ?? null,
  });
  defer(() => areaHost.destroy());
  const { answerHost = null, ...voice } = voiceOptions ?? {};
  const answers = answerHost ? installAnswerHost(answerHost) : null;
  defer(() => answers?.destroy());
  // TOOLS ▸ Import: the person's own GeoJSON/KML/KMZ/GPX files, each its
  // own data source. They live for the page session, so the application
  // lifetime removes them and the drop listeners on the viewer container.
  const geoFileImport = initGeoFileImport({
    viewer,
    navigation: styleManager,
    ground: operations.surface?.groundFloor,
    subscribeMapSource: (listener) => mapStackController?.subscribe?.(listener),
    publish: (view) => displayStore.publishGeoImport(view),
    connect: connectDisplay,
    pictures: importPictures,
    // Its Areas id (areaList.js `pictureAreaId`).
    openPicture: (id) =>
      useAreasStore(applicationPinia()).openArea(`picture:${id}`),
  });
  defer(() => geoFileImport?.destroy());
  // What a host keeps across a reload: shapes, files, groups, ended runs.
  const keepHost = installKeepHost({
    annotations,
    geoImport: geoFileImport,
    runs: workflows?.runs ?? null,
    areas: useAreasStore(applicationPinia()),
    display: displayStore,
    runsStore: useRunsStore(applicationPinia()),
  });
  defer(() => keepHost.destroy());
  // The host's keep API for the live gate and for hosts that find it late.
  window.__gevKeep = keepHost.api;
  defer(() => {
    if (window.__gevKeep === keepHost.api) delete window.__gevKeep;
  });
  if (library !== false) {
    const {
      createDataLibrary,
      flyToLibraryExtent,
      createLibraryBrowser,
      useDataLibraryStore,
    } = dataLibraryFactories;
    // DATA ▸ Library: entries register their layers only when a viewer adds
    // them, after the core catalog is sealed. The browser dialog and the
    // controller share the application lifetime.
    const dataLibrary = createDataLibrary({
      dataManager,
      services: localGeoJsonServices,
      getTileset: () => tileset,
      mapStackController,
      shareLink: styleManager.shareLinkManager,
      requestRender: governorRequestRender,
      // An application's own tile and dataset fetches, when it keeps them in
      // its own cache.
      fetchImpl: library.fetchImpl ?? undefined,
      // A removed entry's kept count goes, its layer registered or not.
      onRemoved: (layerId) => lastLoadedCounts.drop(layerId),
      fetchTile: library.fetchTile ?? null,
      fetchData: library.fetchData ?? null,
      requireCatalog: library.requireCatalog === true,
      // Zoom to layer: an immediate navigation, so Cockpit can refuse it and
      // the current follow owner is released first (as for imported files).
      zoomTo: (extent) =>
        styleManager.runImmediateNavigation('layer', () =>
          flyToLibraryExtent(viewer, extent),
        ) !== false,
    });
    defer(() => dataLibrary.destroy());
    // Browse: the owner presents the dialog through the store; LayerPanelsView
    // draws the Browse button and the dialog from it.
    const libraryStore = useDataLibraryStore(applicationPinia());
    const libraryBrowser = createLibraryBrowser({
      library: dataLibrary,
      publish: (view) => libraryStore.publish(view),
    });
    libraryStore.connect(libraryBrowser.controls);
    defer(() => {
      libraryBrowser.destroy();
      libraryStore.connect(null);
    });
    dataLibrary.start({ signal }).catch((error) => {
      if (!signal?.aborted) console.warn('[Library] start failed:', error);
    });
    // The live gate's handle (scripts/qa-data-library.mjs).
    const libraryHandle = {
      library: dataLibrary,
      browser: libraryBrowser,
      // What Copy Link would copy.
      buildShareLink: () =>
        styleManager.shareLinkManager?.buildLink?.() ?? null,
    };
    window.__gevDataLibrary = libraryHandle;
    defer(() => {
      if (window.__gevDataLibrary === libraryHandle)
        delete window.__gevDataLibrary;
    });
  }
  // DATA ▸ Recent Imagery: the box tool claims the pointer like Draw and the
  // panel lives on the right rail, so both belong to the application
  // lifetime. The tileset lets the layer drape while the globe is hidden.
  const recentImagery = dataManager.layers.get('recent-imagery')?.module;
  if (recentImagery) {
    recentImagery.attachTileset(tileset);
    let imageryPanel = null;
    const imageryBoxTool = initImageryBoxTool({
      viewer,
      onBox: (box) => recentImagery.setBox(box),
      onCancel: (reason, message, box) => {
        if (message) recentImagery.reportBoxRefusal(message, box);
      },
      onActive: (active) => recentImagery.setToolActive(active),
      // The tool takes Escape in a capture listener, so the panel's order
      // (clear a preview before cancelling the tool) is applied here.
      onEscape: () => {
        imageryPanel?.cancelPendingShow();
        return recentImagery.clearPreview();
      },
    });
    // It shows in Inspect, not a tab of its own.
    data.presentation.attachRecentImagery(
      (container) =>
        (imageryPanel = createRecentImageryPanel({
          container,
          viewer,
          layer: recentImagery,
          tool: imageryBoxTool,
          // With workflows a run sets the area (recentImageryWorkflow.js).
          placeControls: !workflows,
          onPresence: (state) => {
            imageryInInspect.value = Boolean(state);
          },
        })),
    );
    // TOOLS ▸ Imagery: a run in Context ▸ Runs drives the layer, whose switch
    // row goes (src/app/recentImageryWorkflow.js).
    if (workflows) {
      const removeImageryWorkflow = installRecentImageryWorkflow({
        workflows,
        dataManager,
        layer: recentImagery,
        presentation: data.presentation,
      });
      defer(removeImageryWorkflow);
    }
    // The live gate's handle (scripts/qa-recent-imagery.mjs).
    const recentImageryHandle = { layer: recentImagery, tool: imageryBoxTool };
    window.__gevRecentImagery = recentImageryHandle;
    defer(() => {
      if (window.__gevRecentImagery === recentImageryHandle)
        delete window.__gevRecentImagery;
      data.presentation.attachRecentImagery(null);
      imageryPanel = null;
      imageryBoxTool?.destroy();
    });
  }
  if (startChrome)
    defer(startChrome({ loadingScreen, styleManager, dataManager, signal }));
  // Idle render governor: the loop draws on demand whenever nothing animates
  // per frame. It goes idle only now, after every module above has had its
  // chance to hold.
  releaseContinuousRender('boot');
  // The renderer may keep a turned-off layer's draw commands (and so all its
  // entities) alive; trim them after each disable.
  if (scene.trimStaleCommands)
    defer(
      installLayerReleaseTrim({
        frame: renderer.frame,
        dataManager,
        requestRender: governorRequestRender,
        trim: scene.trimStaleCommands,
      }),
    );

  // Install the explicit scope mask used by the DISPLAY controls.
  installScopeMask(viewer);
  defer(() => destroyScopeMask());

  // The follow camera recomputes the tracked target's dead-reckon position
  // every frame — tracking anything is a per-frame animation. It asks for no
  // rate of its own: a followed scene draws at the Display panel's cap.
  const removeTrackingListener = onFollowChanged(viewer, (followed) => {
    if (followed) holdContinuousRender('tracked-entity');
    else releaseContinuousRender('tracked-entity');
  });

  // Hidden-state suspension: when the window/tab is hidden, stop the default
  // render loop outright — a hidden canvas repaints for nobody, and browser
  // rAF throttling still lets throttled frames burn GPU. Holder/data state is
  // untouched, so return is seamless: restore the loop, refresh the one DOM
  // surface we gated, render a frame.
  const syncVisibilitySuspension = () => {
    // A panel's host may report it hidden while it is on screen; the panel
    // keeps drawing itself (see keepPanelRendering in app/panelRendering.js).
    const hidden = document.hidden && !isEmbeddedInline();
    renderer.frame.suspend(hidden);
    cockpitCloudEffects?.setSuspended?.(hidden);
    if (!hidden) {
      data.presentation.flushVisible();
      governorRequestRender('visibility-restore');
    }
  };
  document.addEventListener('visibilitychange', syncVisibilitySuspension);
  defer(() =>
    document.removeEventListener('visibilitychange', syncVisibilitySuspension),
  );
  defer(() => {
    removeTrackingListener();
    releaseContinuousRender('tracked-entity');
  });
  // Apply the CURRENT state too — bootstrap can complete while the tab is
  // already hidden, and waiting for the next transition would leave the
  // loop burning behind a hidden tab.
  syncVisibilitySuspension();

  window.__godsEyeView = Object.defineProperties(
    {
      viewer,
      styleManager,
      tileset,
      dataManager,
      sceneDirector,
      mapStackController,
      annotations,
      cockpitCloudEffects,
      getRenderGovernorDiagnostics,
      surfaceServices: operations.surface,
      requestRender: governorRequestRender,
      entityRecords: { read: readEntityRecord, write: entityRecord },
      ...(smartLayersController
        ? { smartLayers: { getState: () => smartLayersController.getState() } }
        : {}),
    },
    // What the renderer's plugin lets QA scripts read (the Cesium viewer and
    // its photoreal tileset, for the default renderer), in place of the
    // scene's objects above; read as they are when asked.
    Object.getOwnPropertyDescriptors(scene.qaHandles ?? {}),
  );
  const debug = window.__godsEyeView;
  defer(() => {
    if (window.__godsEyeView === debug) delete window.__godsEyeView;
  });
  voiceCommands = initGevVoiceCommands({
    ...(createChatSettings ? { createChatSettings } : {}),
    ...voice,
    canStartVoice: () => !isStoriesOpen(),
    // An app may supply what open_stories does; the Stories page by default.
    openStories: storiesOpener({
      openStories: voice?.openStories,
      store: storiesStore,
      stories,
    }),
    floorServices: operations.surface.groundFloor,
    annotationResolver: operations.annotationResolver,
    searchNavigation: operations.searchAndFlyTo,
    signal,
    placeSearch,
    viewer,
    styleManager,
    dataManager,
    sceneDirector,
    annotations,
    workflows,
    // A voice or chat selection opens its card in Context, as a click does.
    contextCard: createContextCardOpener(applicationPinia()),
  });
  defer(() => {
    voiceCommands.stop({ removeUi: true });
    if (window.__gevVoiceCommands === voiceCommands)
      delete window.__gevVoiceCommands;
  });
  debug.voiceCommands = voiceCommands;
  // The default application supplies the typed agent, over the shared runner.
  // The core host can omit it entirely.
  const agentConsole = mountTypedAgent?.({
    runAction: (name, args, options = {}) =>
      voiceCommands.runner(name, args, {
        ...options,
        signal: options.signal
          ? AbortSignal.any([signal, options.signal])
          : signal,
      }),
  });
  if (agentConsole) {
    debug.agentConsole = agentConsole;
    defer(() => {
      if (debug.agentConsole === agentConsole) delete debug.agentConsole;
      agentConsole.destroy();
    });
  }
  defer(
    installViews({
      shell: styleManager,
      viewer,
      dataManager,
      run: (name, args, options = {}) =>
        voiceCommands.runner(name, args, { ...options, signal }),
      signal,
      keepRendering: scene.keepPanelRendering,
      terrain: operations.requests.terrain,
    }),
  );
  // Any other tool takes the pointer as Draw does (the newest
  // claim takes over; `claim(owner, {onLost})` tells the tool it replaces),
  // and its own click handlers yield while a tool holds it, as the layers' do
  // (data/inputOwnership.js).
  return {
    sceneDirector,
    annotations,
    voiceCommands,
    agentConsole,
    workflows,
    smartLayers: smartLayersController,
    areas: areaHost.api,
    keep: keepHost.api,
    pointer: {
      claim: claimPointer,
      release: releasePointer,
      isFree: isPointerFree,
    },
  };
}
