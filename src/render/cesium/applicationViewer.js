import * as Cesium from 'cesium';
import { applyModelAtmosphereWorkaround } from '../../app/atmosphereCompat.js';
import { frameRateCap } from '../../renderGovernor.js';
import { preloadImageryAhead } from './imageryLookAhead.js';
import { keepBufferReadCopies } from './bufferReadCopies.js';
import {
  capGeometryWorkers,
  forceNextResize,
  resizeAtScale,
} from './internals.js';
import { browserMemoryClass, isConstrainedMemoryClass } from './memoryClass.js';
import { StarrySky } from './starrySky.js';

/**
 * At the farthest a hand can zoom out, the globe is this share of the
 * screen's height across. Cesium sets no limit, so zooming on left the globe
 * a speck among the stars.
 */
const MIN_GLOBE_SHARE = 0.3;

/**
 * The farthest a hand can zoom out, in metres above the ellipsoid, for a
 * vertical field of view. It follows the screen's shape, as the app's own
 * whole-globe view does, so that view always lies within it.
 * @param {number} fovy Vertical field of view, radians.
 */
export function zoomOutLimit(fovy) {
  const radius = Cesium.Ellipsoid.WGS84.maximumRadius;
  const angular = Math.atan(MIN_GLOBE_SHARE * Math.tan(fovy / 2));
  return radius / Math.sin(angular) - radius;
}

/**
 * Hold a hand's zoom out to `zoomOutLimit` on the globe, each frame, since the
 * field of view follows the screen's shape. The limit never sits below the
 * camera: one already past it (a flight, a screen turned) stops there rather
 * than jumping in at the next zoom. Flat maps keep Cesium's own, unlimited.
 * @returns {() => void} Stop limiting.
 */
export function limitZoomOut(viewer) {
  const { scene, camera } = viewer;
  return scene.preRender.addEventListener(() => {
    const controller = scene.screenSpaceCameraController;
    const fovy = camera.frustum.fovy;
    if (scene.mode !== Cesium.SceneMode.SCENE3D || !Number.isFinite(fovy)) {
      controller.maximumZoomDistance = Number.POSITIVE_INFINITY;
      return;
    }
    controller.maximumZoomDistance = Math.max(
      zoomOutLimit(fovy),
      camera.positionCartographic?.height ?? 0,
    );
  });
}

/**
 * Make `camera.rotate` skip a turn about a zero (or NaN) axis. With the
 * pointer on the centre of a whole-globe view, Cesium's wheel zoom
 * (`ScreenSpaceCameraController` `handleZoom`) can ask for one: a debug
 * build of Cesium throws from `Scene.initializeFrame`, stopping the render
 * loop, and a production build writes NaN into the camera's pose. The zoom
 * still goes on in the wheel's direction after the skipped turn.
 * @param {Cesium.Camera} camera
 */
export function guardDegenerateRotation(camera) {
  const rotate = camera.rotate;
  camera.rotate = function (axis, angle) {
    if (!(Cesium.Cartesian3.magnitudeSquared(axis) > 0)) return;
    return rotate.call(this, axis, angle);
  };
}

/**
 * Give each frame's uniforms the canvas's viewport before it draws. Cesium
 * works out the frame's geometric tolerance (`czm_geometricToleranceOverMeter`)
 * from the viewport of the last draw, before it sets the frame's own. After a
 * ray pick (`sampleHeight`, `clampToHeight`, `pickFromRay`, drawn into 1×1
 * pixel) that is ~1000 times too large: ground primitives' shadow volumes
 * sink tens of kilometres, past the far plane, and a drawn area's fill
 * vanishes for that frame (CesiumGS/cesium#12017). The reset runs once every
 * preRender listener has, so a pick made in one is covered too.
 * @param {Cesium.Scene} scene
 * @returns {() => void} Stop.
 */
export function resetViewportBeforeRender(scene) {
  const event = scene.preRender;
  const raise = event.raiseEvent;
  const full = new Cesium.BoundingRectangle();
  function raiseThenReset(...args) {
    const result = raise.apply(this, args);
    const { context } = scene;
    if (context?.uniformState) {
      full.width = context.drawingBufferWidth;
      full.height = context.drawingBufferHeight;
      context.uniformState.viewport = full;
    }
    return result;
  }
  event.raiseEvent = raiseThenReset;
  return () => {
    if (event.raiseEvent === raiseThenReset) event.raiseEvent = raise;
  };
}

/**
 * Keep the canvas within the GPU's largest texture and renderbuffer. Cesium
 * sizes its framebuffers to the canvas with no limit, so a window larger than
 * that stops the render loop. Such a window is drawn at the largest
 * resolution that fits, worked out before each resize; `resolutionScale`
 * still reads as it was set, and is drawn again once the window allows it.
 * @param {Cesium.CesiumWidget} widget
 * @param {{maximumTextureSize: number, maximumRenderbufferSize: number}}
 *   [limits]
 */
export function limitDrawingBuffer(widget, limits = Cesium.ContextLimits) {
  const { resize } = widget;
  const fittedScale = () => {
    const { canvas } = widget;
    // Cesium's own ratio, before `resolutionScale` is applied: the same as
    // `configurePixelRatio` in CesiumWidget.js.
    const pixelRatio = widget.useBrowserRecommendedResolution
      ? 1
      : window.devicePixelRatio;
    const longest =
      Math.max(canvas.clientWidth, canvas.clientHeight) * pixelRatio;
    const largest = Math.min(
      limits.maximumTextureSize,
      limits.maximumRenderbufferSize,
    );
    return Math.min(widget.resolutionScale, largest / longest);
  };
  widget.resize = function () {
    resizeAtScale(this, fittedScale(), resize);
  };
  // Made with the canvas at full size already.
  forceNextResize(widget);
  widget.resize();
}

// The limit is the page's, not a viewer's: Cesium shares its workers.
let geometryWorkersCapped = false;
function capGeometryWorkersOnce() {
  if (geometryWorkersCapped || !isConstrainedMemoryClass(browserMemoryClass()))
    return;
  geometryWorkersCapped = true;
  capGeometryWorkers(Cesium, 2);
}

// Dev convenience: expose the app's Cesium instance for console/preview probing
// (single shared module instance — avoids dual-Cesium state bugs when testing).
if (typeof window !== 'undefined' && !window.__CESIUM__)
  window.__CESIUM__ = Cesium;

/**
 * Cesium.Viewer options of the standard globe viewer. `showRenderLoopErrors`
 * false leaves render errors to the caller's own notice instead of Cesium's
 * panel; `msaa` is the multisampling to start with (0 off, 4 by default).
 * The drawing buffer is kept after presenting, for `capture` and
 * `readPixels` to read the frame drawn.
 */
export function applicationViewerOptions(
  creditContainer,
  { showRenderLoopErrors = true, msaa = 4 } = {},
) {
  return {
    timeline: false,
    animation: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    vrButton: false,
    selectionIndicator: false,
    infoBox: false,
    baseLayer: false,
    // Replaces the blocky Tycho-2 default. An option, not `skyBox: false`,
    // which would also stop CesiumWidget from creating the Sun and Moon.
    skyBox: new StarrySky(),
    creditContainer,
    creditViewport: creditContainer,
    // Cesium's 1 is no multisampling.
    msaaSamples: msaa || 1,
    // The globe is 3D-only; skips 2D/Columbus polyline & geometry duplication.
    scene3DOnly: true,
    // Cesium renders into its own MSAA FBO (`msaaSamples`) and blits to the
    // default canvas backbuffer, so canvas-level antialias is redundant. The
    // drawing buffer is not kept: every reader of the globe's pixels draws a
    // frame and reads it in the same task (`capture`, `readPixels` after
    // `frame.renderNow()`), so keeping it would only copy the whole frame
    // each time one is presented.
    contextOptions: {
      webgl: { preserveDrawingBuffer: false, antialias: false },
    },
    showRenderLoopErrors,
  };
}

/**
 * Create the standard globe viewer in caller-owned, visible containers;
 * `msaa` as `applicationViewerOptions` takes it. On a device short of memory
 * (`isConstrainedMemoryClass`) the first call caps Cesium's primitive geometry
 * at 2 workers for the whole Cesium instance, every viewer on it included,
 * for the rest of the page: destroying the viewer does not lift it. The first
 * call also has Cesium keep each vertex and index buffer it reads back
 * (`keepBufferReadCopies`, `bufferReadCopies.js`), for the page as well.
 */
export function createApplicationViewer({
  container,
  creditContainer,
  showRenderLoopErrors,
  msaa,
}) {
  if (!container || !creditContainer)
    throw new TypeError('Viewer and credit containers are required');
  // Before the first primitive: Cesium never stops a geometry worker it
  // has started.
  capGeometryWorkersOnce();
  // For the page: each vertex and index buffer read back is read once.
  keepBufferReadCopies(Cesium);
  const viewer = new Cesium.Viewer(
    container,
    applicationViewerOptions(creditContainer, {
      showRenderLoopErrors,
      msaa,
    }),
  );
  try {
    // Until the render governor takes over (src/renderGovernor.js, installed
    // by src/app/scene.js), tick at its cap (the Display panel's Frame rate;
    // undefined, the display's rate, when unlimited).
    viewer.targetFrameRate = frameRateCap() || undefined;
    // No double-click follow or zoom: the Viewer's own (it tracked or
    // zoomed to the entity picked) is off. Following is a layer's click.
    viewer.screenSpaceEventHandler.removeInputAction(
      Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
    );
    // A phone pinch spans fewer screen pixels than desktop zoom gestures.
    // Keep Cesium's distance-aware zoom and collision limits, with less travel
    // required on touch-first screens. Mouse/trackpad sensitivity stays native.
    if (globalThis.matchMedia?.('(pointer: coarse)').matches)
      viewer.scene.screenSpaceCameraController.zoomFactor *= 3;
    // A window larger than the GPU can draw stops the render loop.
    limitDrawingBuffer(viewer.cesiumWidget);
    limitZoomOut(viewer);
    // Cesium's wheel zoom can ask for a turn about a zero axis.
    guardDegenerateRotation(viewer.camera);
    // A height probe leaves its 1×1 viewport for the next frame's uniforms.
    resetViewportBeforeRender(viewer.scene);
    // A narrow view carried along an orbit outruns the imagery under it.
    preloadImageryAhead(viewer);
    // Before any tile builds a draw command: Cesium's per-vertex model
    // atmosphere fails to LINK on Apple's Metal backend and kills the
    // render loop. See app/atmosphereCompat.js.
    applyModelAtmosphereWorkaround(viewer.scene);
    viewer.scene.globe.show = false;
    viewer.scene.skyAtmosphere.show = true;
    viewer.scene.skyAtmosphere.atmosphereLightIntensity = 18;
    viewer.scene.skyAtmosphere.saturationShift = -0.12;
    viewer.scene.skyAtmosphere.brightnessShift = -0.08;
    return viewer;
  } catch (error) {
    viewer.destroy();
    throw error;
  }
}
