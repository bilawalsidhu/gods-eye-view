import { createApplicationOperations } from './operations.js';
import { registerDataCredits } from '../data/dataCredits.js';
import { selectionZoomAnchor } from '../data/selectionZoomAnchor.js';
import { mountCreditsView } from '../ui/creditsView.js';
import { trackCreditLineHeight } from '../ui/creditLineHeight.js';
import { MapStackController } from '../mapStackController.js';
import { mapEngineFor } from '../maps/engine.js';
import { initLogoGaze } from '../logoGaze.js';
import { inputFor } from '../input/dispatcher.js';
import {
  holdContinuousRender,
  installRenderGovernor,
  uninstallRenderGovernor,
  governorRequestRender,
  releaseContinuousRender,
} from '../renderGovernor.js';
import { describeError } from './errors.js';
import { isEmbeddedInline } from './embed.js';
import { worldClock, worldTimeFor } from '../time/worldClock.js';
import { followWorldTime } from '../time/viewerClock.js';
import { t } from '../i18n/index.js';
import {
  applicationHooksOf,
  provideApplicationHooks,
} from '../render/applicationHooks.js';
import { keepPanelRendering } from './panelRendering.js';
import { useStatusStore } from '../ui/stores/status.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { createSceneHost } from '../render/rendererOf.js';
import {
  divisionPolygons,
  placePolygons,
  populatedPlaces,
} from '../data/placeBelow.js';
import {
  isSeamEdge,
  labelPoint,
  ringAreaKm2,
  ringPolylines,
} from '../ui/cockpitOrbitalGeo.js';
import {
  registerWorldOverlayPaintLane,
  subscribeAnnotationCalloutRects,
} from '../overlays/worldOverlay.js';

let defaultLoad = null;

/**
 * The application's composition root picks the renderer: the one given, else
 * the default (Cesium), loaded only then, so a page on the stub never
 * loads it. This is the only part of an adapter the application imports. A
 * page that starts on the default calls this as it starts, so the renderer
 * loads beside the rest of the page rather than after it.
 * @returns {Promise<object>} The default `RendererPlugin`.
 */
export function loadDefaultRenderer() {
  if (defaultLoad) return defaultLoad;
  const load = (async () => {
    const { cesiumRenderer } = await import('../render/cesium/application.js');
    return cesiumRenderer;
  })();
  defaultLoad = load;
  // A load that failed is tried again by the next call.
  load.catch(() => {
    if (defaultLoad === load) defaultLoad = null;
  });
  return load;
}

/**
 * Construct the application globe using the caller's local configuration.
 * `renderer` is the `RendererPlugin` that draws it, or a promise of one
 * (default: Cesium, `loadDefaultRenderer`). The
 * application runs on a renderer with only the contract's required members:
 * what a renderer's plugin hands it beside the contract
 * (`src/render/applicationHooks.js`) it uses where given, and does without
 * where not.
 */
export async function createApplicationScene({
  renderer: givenPlugin,
  requestServices,
  surfaceServices = null,
  googleApiKey,
  googleTokens = null,
  cesiumToken,
  credits,
  MapController = MapStackController,
  mapOptions = {},
  loaderStatus,
  signal,
  defer,
}) {
  const operations = createApplicationOperations({
    requests: requestServices,
    signal,
    surfaceServices,
  });
  defer(initLogoGaze());
  const previousKey = window.__GOOGLE_MAPS_API_KEY__;
  if (googleApiKey) {
    window.__GOOGLE_MAPS_API_KEY__ = googleApiKey;
    defer(() => {
      if (window.__GOOGLE_MAPS_API_KEY__ !== googleApiKey) return;
      if (previousKey === undefined) delete window.__GOOGLE_MAPS_API_KEY__;
      else window.__GOOGLE_MAPS_API_KEY__ = previousKey;
    });
  }
  loaderStatus.textContent = t('Configuring viewer...');
  const rendererPlugin = (await givenPlugin) ?? (await loadDefaultRenderer());
  signal.throwIfAborted();
  const container = document.getElementById('cesiumContainer');
  const renderer = await rendererPlugin.create({
    container,
    googleApiKey: googleApiKey || undefined,
    googleTokens: googleTokens
      ? (options) => googleTokens.token(options)
      : undefined,
    worldDataToken: cesiumToken || undefined,
    signal,
  });
  // The scene object every layer and tool is handed: the application's own,
  // bound to the renderer.
  const scene = createSceneHost(renderer, { container });
  const viewer = scene.host;
  // The governor keeps its holds on the renderer's frame port. The loop
  // draws every frame until the application's tools are up (they release
  // 'boot'), as it did before anything could hold it. A camera move holds
  // it drawing every frame too.
  installRenderGovernor(renderer.frame, { camera: renderer.camera });
  holdContinuousRender('boot');
  defer(() => {
    try {
      uninstallRenderGovernor(renderer.frame);
    } finally {
      try {
        renderer.destroy();
      } finally {
        scene.release();
      }
    }
  });
  // What the plugin hands the application beside the contract, each hook
  // optional (render/applicationHooks.js).
  if (typeof rendererPlugin.applicationHooks === 'function')
    provideApplicationHooks(
      renderer,
      rendererPlugin.applicationHooks(renderer),
    );
  const hooks = applicationHooksOf(renderer);
  // The renderer bounds the ground under its camera by the application's
  // terrain floor, read through its own terrain request service.
  if (typeof hooks.terrainFloor === 'function') {
    const { blockFloorTopM, warmFloorBlock } = operations.surface.groundFloor;
    defer(
      hooks.terrainFloor(
        Object.freeze({ topM: blockFloorTopM, warm: warmFloorBlock }),
      ),
    );
  }
  // The renderer follows its container's size (`Renderer.resize`).
  if (typeof ResizeObserver === 'function' && container) {
    const resizes = new ResizeObserver(() => renderer.resize());
    resizes.observe(container);
    defer(() => resizes.disconnect());
  }
  // Before any layer binds a click: every layer and tool shares this one.
  // Deferred after the renderer, so it is released before the renderer goes.
  const input = inputFor(viewer);
  defer(() => input.destroy());
  // Ctrl+wheel and trackpad pinches zoom the globe, not the page.
  const { controls } = renderer.camera;
  if (!controls.zoomInputs.includes('ctrlWheel'))
    controls.zoomInputs = [...controls.zoomInputs, 'ctrlWheel'];
  // A wheel zoom with the cursor on the selected plane, satellite or vessel
  // heads for it, not for the ground under it.
  if (renderer.capabilities.has('zoomAnchor')) {
    controls.zoomAnchor = selectionZoomAnchor;
    defer(() => {
      controls.zoomAnchor = null;
    });
  }
  // The user's outward zooms stop at a whole-Earth view, which stays framed.
  if (renderer.capabilities.has('keepEarthFramed')) {
    controls.keepEarthFramed = true;
    defer(() => {
      controls.keepEarthFramed = false;
    });
  }
  // The renderer's own notice when the globe stops drawing, in place of a
  // dead-end panel; an inline panel must not reload or navigate its host's
  // page.
  const offRenderFailure = hooks.renderFailureNotice?.({
    allowReload: !isEmbeddedInline(),
    store: useStatusStore(applicationPinia()),
  });
  if (offRenderFailure) defer(offRenderFailure);
  defer(
    followWorldTime(viewer, worldTimeFor('sky'), {
      subscribe: worldClock.subscribe,
      requestRender: () => governorRequestRender('world-time'),
      // A playing world time moves something every frame: draw at the
      // display's rate meanwhile, not the parked scene's cap.
      onPlaying: (playing) =>
        playing
          ? holdContinuousRender('world-time')
          : releaseContinuousRender('world-time'),
    }),
  );
  registerDataCredits(viewer, credits);
  // The credits, in the application's own line, unless the renderer shows
  // them in a display of its own.
  if (!hooks.ownCreditDisplay) defer(mountCreditsView(viewer));
  // The HUD corners above the line clear it when it wraps.
  defer(trackCreditLineHeight(document));
  loaderStatus.textContent =
    googleApiKey || googleTokens || cesiumToken
      ? t('Loading Google 3D Tiles...')
      : t('Loading the keyless globe...');
  // The map stacks, and the photoreal base among them, switch through the
  // scene's map engine: the renderer's own, or its globe port.
  const engine = mapOptions.engine ?? mapEngineFor(viewer);
  const loading = engine.loadPhotoreal?.(viewer, {
    googleApiKey,
    googleTokens,
    cesiumToken,
  });
  // A stop while the tiles load ends the start at once, so the application's
  // destroy, which waits for it, frees the renderer without waiting for the
  // tiles' requests; a provider that finishes after that releases its result.
  const photoreal = (await raceAbort(loading, signal, (late) => {
    const tileset = late?.tileset;
    if (tileset && !engine.isDestroyed(tileset)) engine.release(tileset);
  })) ?? { tileset: null, route: 'none', errors: [] };
  const tileset = photoreal.tileset;
  // A provider can finish after cancellation; retain ownership of its result.
  defer(() => {
    if (!tileset || engine.isDestroyed(tileset)) return;
    engine.removeTileset(viewer, tileset);
    engine.release(tileset);
  });
  signal.throwIfAborted();
  if (tileset) {
    engine.addTileset(viewer, tileset);
    // NOTE: Cesium World Terrain intentionally disabled — conflicts with Google 3D Tiles at high zoom.
    // Google Photorealistic 3D Tiles provide their own terrain/elevation.
    renderer.globe.setGlobeVisible(false);
    console.info(`[Init] Google 3D Tiles loaded via ${photoreal.route}.`);
  } else {
    if (photoreal.errors.length) {
      const tileError = photoreal.errors.at(-1);
      console.warn(
        '[Init] Google 3D Tiles unavailable, using the keyless globe:',
        tileError,
      );
      const tileErrorDetail = describeError(tileError);
      loaderStatus.textContent = t(
        'Google 3D Tiles unavailable ({detail}). Loading the keyless globe...',
        {
          detail: tileErrorDetail,
        },
      );
    }
    renderer.globe.setGlobeVisible(true);
  }

  loaderStatus.textContent = t('Initializing systems...');

  const mapStackController = new MapController(viewer, {
    requestRender: governorRequestRender,
    ...mapOptions,
    engine,
    googleTileset: tileset,
    cesiumToken,
    initialStack: tileset ? 'photoreal' : 'esri-imagery',
    // Rebroadcast stack changes as 'gev:map-stack-changed' (subscribeMapStack
    // in mapStackEvents.js) so layers react without coupling MapStackController
    // to them. Fires on 'switching'/'ready'/'error'; listeners derive the
    // surface regime from live scene state, so intermediate emissions are
    // harmless.
    onChange: (state) => {
      window.dispatchEvent(
        new CustomEvent('gev:map-stack-changed', { detail: state }),
      );
    },
    onError: (message) => console.warn('[MapStack]', message),
  });
  defer(() => mapStackController.destroy());
  await mapStackController.setStack(tileset ? 'photoreal' : 'esri-imagery', {
    silent: true,
  });

  signal.throwIfAborted();
  return {
    renderer,
    viewer,
    tileset,
    mapStackController,
    operations,
    input,
    // Keeps the globe drawing in an inline panel whose host stops animation
    // frames (embed mode, src/app/embed.js); returns its disposer.
    keepPanelRendering: (options) => keepPanelRendering(renderer, options),
    // What the renderer's plugin hands the application beside the contract,
    // each optional: trims stale draw commands, says whether an entity is
    // the renderer's own, and what QA scripts read
    // (render/applicationHooks.js).
    trimStaleCommands: hooks.trimStaleCommands,
    viewerDrawsEntity: hooks.viewerDrawsEntity,
    qaHandles: hooks.qaHandles,
    // Architectural hooks for geopolitical borders and upright screen-space
    // labels from Core's bundled Natural Earth packs (no extra network fetch).
    geopolitical: Object.freeze({
      placePolygons,
      populatedPlaces,
      divisionPolygons,
      isSeamEdge,
      ringPolylines,
      labelPoint,
      ringAreaKm2,
      registerWorldOverlayPaintLane,
      subscribeAnnotationCalloutRects,
    }),
  };
}

/**
 * `promise`, or the signal's abort if that comes first: then it rejects with
 * the signal's reason, and `promise` is handed to `late` once it resolves (its
 * rejection kept from going unhandled). A promise that settles first is
 * returned as it settled, and `late` is never called.
 * @template T
 * @param {Promise<T>|T} promise
 * @param {AbortSignal|undefined} signal
 * @param {(value: T) => void} late
 * @returns {Promise<T>}
 */
export function raceAbort(promise, signal, late) {
  const settled = Promise.resolve(promise);
  if (!signal) return settled;
  const ABORTED = {};
  let onAbort = null;
  const aborted = new Promise((resolve) => {
    onAbort = () => resolve(ABORTED);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([settled, aborted]).then(
    (value) => {
      signal.removeEventListener('abort', onAbort);
      if (value !== ABORTED) return value;
      settled.then(late, () => {});
      throw signal.reason;
    },
    (error) => {
      signal.removeEventListener('abort', onAbort);
      throw error;
    },
  );
}
