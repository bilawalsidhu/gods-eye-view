/**
 * @module render/cesium/appRenderer
 * @description The application's default renderer plugin: today's Cesium
 * viewer, set up exactly as before, behind the contract's `RendererPlugin`
 * (`src/render/contract/renderer.d.ts`).
 *
 * The renderer it makes is transitional. Its ports are the shared Cesium
 * ports (`ports.js`), the ones the conformance renderer is checked with,
 * and it has every member of the contract. The application's base (the
 * photoreal tiles, the map stack's imagery and terrain) is loaded through
 * the globe port, as on any renderer (`src/maps/globeEngine.js`).
 * `whenSettled` waits for the globe, the scene's 3D tiles and what the draw
 * sets hold.
 *
 * What only this renderer needs at startup is set up here: the free-look
 * height limit, keyboard access to the credits' expand link (in the page's
 * language). The plugin's `applicationHooks` are what the application
 * uses where a renderer has them: stale command trimming,
 * whether an entity is the viewer's own, and the viewer QA scripts read.
 * Adapter code reaches the viewer behind a renderer through
 * `cesiumViewerOf` (`viewers.js`), never through a renderer member, so no
 * engine type crosses the contract.
 */
import * as Cesium from 'cesium';
import { createApplicationViewer } from './applicationViewer.js';
import { CONTRACT_VERSION } from '../contract/index.js';
import { bindRenderer } from '../rendererOf.js';
import { FREE_LOOK_MAX_HEIGHT_METERS } from '../../globeInView.js';
import { createCesiumInput } from './input.js';
import { cesiumCapabilities, createCesiumPorts } from './ports.js';
import { installFreeLookHeightLimit } from './freeLookLimit.js';
import { trimStaleSceneCommands } from './sceneCommandRelease.js';
import { cesiumViewerOf, recordViewer } from './viewers.js';
import { installRenderFailureNotice } from './renderFailure.js';
import { guardFailedBuilds } from './failedBuilds.js';
import { cesiumCardPreviews } from './cardPreviews.js';
import { cesiumPhotorealOf } from './globe.js';
import { useTerrainFloor } from './eyeGroundHeight.js';

export { cesiumViewerOf };

/** @typedef {import('../contract/renderer').Renderer} TransitionalRenderer */

/** A Set no one can change once built, so `capabilities` stays true. */
export class ReadonlySet extends Set {
  #sealed;
  constructor(values = []) {
    // Filled here, not by Set's constructor: it would call the guarded add
    // before the private field exists.
    super();
    for (const value of values) super.add(value);
    this.#sealed = true;
  }
  add(value) {
    if (this.#sealed) throw new TypeError('capabilities are read-only');
    return super.add(value);
  }
  delete() {
    throw new TypeError('capabilities are read-only');
  }
  clear() {
    throw new TypeError('capabilities are read-only');
  }
}

/**
 * The Cesium plugin over a viewer factory; tests pass a fake one. With
 * `cameraController` (the shared camera controller's factory), its camera
 * port is that controller's over Cesium's camera, which takes the user's
 * input in place of Cesium's own controls (`controlledCamera.js`). Optional
 * `createGpuIcons` and `createPointSets` factories override the Cesium draw
 * port's GPU icon set and point set hosts (`draw.js`).
 * @param {{createViewer?: typeof createApplicationViewer,
 *   cameraController?: Function,
 *   createGpuIcons?: Function,
 *   createPointSets?: Function}} [options]
 */
export function createCesiumRendererPlugin({
  createViewer = createApplicationViewer,
  cameraController,
  createGpuIcons,
  createPointSets,
} = {}) {
  return Object.freeze({
    id: 'cesium',
    /**
     * The credentials are the globe port's, for a base set through it; the
     * scene still loads the application's own base itself. `msaa` makes
     * the viewer (4 when not given);
     * `sky` and `time` are set before the first frame; `clock.now` is what
     * the frame ticks, the camera's `moveEnd` wait, input and flights (the
     * scene's tweens step on it) read, `clock.date` what a `live` motion
     * clock reads. Inertia keeps Cesium's own timing: its camera controls
     * time a release by the system clock.
     * @param {import('../contract/renderer').CreateOptions} options
     * @returns {Promise<TransitionalRenderer>}
     */
    async create({
      container,
      signal,
      googleApiKey,
      googleTokens,
      worldDataToken,
      msaa,
      sky,
      time,
      clock,
    }) {
      signal?.throwIfAborted();
      // Cesium tracks per-frame and layer credits in an off-DOM display;
      // the application's single CreditsView (#gev-credits) renders them.
      const creditContainer = document.createElement('div');
      let viewer;
      let ports;
      let input;
      let capabilities;
      let releaseFreeLook = () => {};
      let releaseFailedBuilds = () => {};
      try {
        viewer = createViewer({
          container,
          creditContainer,
          // The application's notice (`renderFailureNotice`) replaces
          // Cesium's dead-end panel when rendering stops.
          showRenderLoopErrors: false,
          msaa,
        });
        if (Number.isFinite(time))
          viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(time));
        const now = clock ? () => clock.now() : undefined;
        const caps = new Set(cesiumCapabilities(viewer.scene));
        ports = createCesiumPorts(viewer, {
          capabilities: caps,
          credentials: { googleApiKey, googleTokens, worldDataToken },
          ...(cameraController ? { cameraController } : {}),
          ...(createGpuIcons ? { createGpuIcons } : {}),
          ...(createPointSets ? { createPointSets } : {}),
          ...(clock ? { now, date: () => clock.date() } : {}),
        });
        if (
          caps.has('northLock') &&
          !(ports.camera.controls && 'northLocked' in ports.camera.controls)
        )
          caps.delete('northLock');
        if (
          caps.has('zoomAnchor') &&
          !(ports.camera.controls && 'zoomAnchor' in ports.camera.controls)
        )
          caps.delete('zoomAnchor');
        if (caps.has('followLift') && !('followLift' in ports.camera))
          caps.delete('followLift');
        capabilities = new ReadonlySet(caps);
        input = createCesiumInput(viewer, {
          query: ports.query,
          report: ports.report,
          ...(ports.suspendCamera
            ? { suspendCamera: ports.suspendCamera }
            : {}),
          ...(clock ? { now } : {}),
        });
        // Before the first frame, so nothing draws in the wrong sky.
        if (sky) ports.globe.sky.set(sky);
        ports.attachInput?.(input.port);
        // Free look is limited to low heights from the start, on Cesium's
        // own controls (the controller keeps its own limits).
        if (!cameraController)
          releaseFreeLook = installFreeLookHeightLimit(
            viewer,
            FREE_LOOK_MAX_HEIGHT_METERS,
          );
      } catch (error) {
        releaseFreeLook();
        input?.dispose();
        ports?.dispose();
        if (viewer && !viewer.isDestroyed()) viewer.destroy();
        creditContainer.remove();
        throw error;
      }
      let unbind = () => {};
      const renderer = Object.freeze({
        id: 'cesium',
        contractVersion: CONTRACT_VERSION,
        capabilities,
        canvas: viewer.canvas,
        frame: ports.frame,
        globe: ports.globe,
        draw: ports.draw,
        camera: ports.camera,
        query: ports.query,
        input: input.port,
        effects: ports.effects,
        quality: ports.quality,
        capture: ports.capture,
        readPixels: ports.readPixels,
        releaseUnused: ports.releaseUnused,
        credits: ports.credits,
        whenSettled: ports.whenSettled,
        on: ports.on,
        resize() {
          viewer.resize();
        },
        destroy() {
          try {
            releaseFreeLook();
            releaseFailedBuilds();
            input.dispose();
            ports.dispose();
            if (!viewer.isDestroyed()) viewer.destroy();
          } finally {
            // Bound until the viewer is gone: a late `cameraOf` must not
            // build a camera of its own over the application's viewer.
            unbind();
            creditContainer.remove();
          }
        },
      });
      recordViewer(renderer, viewer);
      unbind = bindRenderer(viewer, renderer);
      // Install only after binding succeeds; a failed create has no disposer.
      releaseFailedBuilds = guardFailedBuilds(viewer.scene);
      return renderer;
    },
    /**
     * @param {TransitionalRenderer} renderer
     * @returns {import('../contract/renderer').ApplicationHooks}
     */
    applicationHooks(renderer) {
      const viewer = cesiumViewerOf(renderer);
      return {
        // The application's unified CreditsView (#gev-credits) renders credits.
        ownCreditDisplay: false,
        // Drops the draw commands the scene keeps after it stops drawing
        // them; run after a drawn frame (see sceneCommandRelease.js).
        trimStaleCommands: () => trimStaleSceneCommands(viewer.scene),
        // Whether an entity is one of the viewer's own (Cockpit asks whether
        // the aircraft it flies still draws).
        viewerDrawsEntity: (entity) => viewer.entities.contains(entity),
        // An application drawing with Cesium itself beside the contract.
        engine: Object.freeze({ kind: 'cesium', viewer }),
        // QA scripts drive and read the viewer itself.
        qaHandles: {
          viewer,
          /** The photoreal tileset the globe holds now, shown or hidden. */
          get tileset() {
            return cesiumPhotorealOf(viewer.scene);
          },
        },
        // A recoverable notice when the globe stops drawing
        // (renderFailure.js).
        renderFailureNotice: (options) =>
          installRenderFailureNotice(viewer, options),
        // The Context card's previews, each in a small scene of its own
        // (cardPreviews.js).
        cardPreviews: cesiumCardPreviews,
        // Where no ground can be over the camera, its 3D tiles are not read
        // under it (eyeGroundHeight.js).
        terrainFloor: (floor) => useTerrainFloor(viewer.scene, floor),
      };
    },
  });
}

/** The default plugin. */
export const cesiumRenderer = createCesiumRendererPlugin();
