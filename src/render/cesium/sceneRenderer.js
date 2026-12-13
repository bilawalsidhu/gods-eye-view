/**
 * @module render/cesium/sceneRenderer
 * @description The part of the Cesium renderer the reference scenes need,
 * through the contract's own members: the globe and sky, icons, points,
 * lines, shapes and models, `setView`, picks and projection, the frame
 * phases, pointer input, credits, effects, settling, capture, pixel reads
 * and cache release. The
 * `/dev/conformance/` page draws the scenes with it to make and check the
 * visual references.
 *
 * Its ports are `ports.js`'s, which the application's renderer shares;
 * this factory adds the conformance widget, its fixed settings, the input
 * port (`input.js`) and a bare starting globe and sky: no imagery or
 * terrain, every sky part off.
 *
 * It is not yet the whole Cesium renderer: each later migration adds the
 * members its layer family needs, until it passes the whole suite.
 * Members it does not have are absent, never stubbed.
 */
import * as Cesium from 'cesium';
import { createCesiumInput } from './input.js';
import { webglContext } from './internals.js';
import { cesiumCapabilities, createCesiumPorts } from './ports.js';

export { toCartesian, toColor, toImage } from './ports.js';

/**
 * Stop the widget's render loop, destroy it, and release its permanently
 * retired WebGL context (`WEBGL_lose_context`).
 * @param {object|null|undefined} widget
 */
function destroyWidget(widget) {
  if (!widget || widget.isDestroyed?.()) return;
  let gl = null;
  try {
    gl = webglContext(widget.scene) ?? null;
  } catch {
    gl = null;
  }
  try {
    if (typeof widget.useDefaultRenderLoop === 'boolean')
      widget.useDefaultRenderLoop = false;
    widget.destroy();
  } finally {
    try {
      if (gl && gl.isContextLost?.() !== true)
        gl.getExtension?.('WEBGL_lose_context')?.loseContext();
    } catch {
      // Best-effort context release once the widget is permanently retired.
    }
  }
}

/** Each renderer's pointer feed, for the conformance harness. */
const feeds = new WeakMap();

/**
 * Delivers one pointer event to a renderer this made, as its handler would.
 * @param {object} renderer
 * @returns {((type: string, x: number, y: number, extra?: object) => void) | null}
 */
export const pointerFeedOf = (renderer) => feeds.get(renderer) ?? null;

/**
 * @param {{container: HTMLElement, msaa?: number, capabilities?: Iterable<string>,
 *   cameraController?: import('../contract/camera').CameraControllerFactory,
 *   now?: () => number}} options
 *   `capabilities` limits the renderer to those it lists; `cameraController`
 *   puts the camera port on that controller (`controlledCamera.js`); `now`
 *   is the clock its ticks and pointer events read (`performance.now` by
 *   default).
 * @returns {Promise<object>} A renderer with the members listed above.
 */
export async function createCesiumSceneRenderer({
  container,
  msaa = 4,
  capabilities: only,
  cameraController,
  now,
  createWidget = (host, options) => new Cesium.CesiumWidget(host, options),
}) {
  const credits = document.createElement('div');
  const widget = createWidget(container, {
    baseLayer: false,
    terrainProvider: new Cesium.EllipsoidTerrainProvider(),
    skyBox: false,
    skyAtmosphere: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    msaaSamples: msaa,
    creditContainer: credits,
    scene3DOnly: true,
    contextOptions: {
      webgl: { preserveDrawingBuffer: true, antialias: false },
    },
  });
  const scene = widget.scene;
  // A fixed time, so lighting is the same in every capture; `setTime`
  // moves it and it stays there.
  widget.clock.shouldAnimate = false;
  widget.clock.currentTime = Cesium.JulianDate.fromIso8601(
    '2026-06-21T18:00:00Z',
  );
  scene.globe.baseColor = Cesium.Color.fromCssColorString('#1c2a36');
  scene.backgroundColor = Cesium.Color.BLACK;
  scene.globe.showGroundAtmosphere = false;
  scene.fog.enabled = false;
  if (scene.sun) scene.sun.show = false;
  if (scene.moon) scene.moon.show = false;
  scene.globe.enableLighting = false;

  const capabilities = new Set(cesiumCapabilities(scene, only));

  const ports = createCesiumPorts(widget, {
    capabilities,
    ...(cameraController ? { cameraController } : {}),
    ...(now ? { now } : {}),
  });
  if (
    capabilities.has('northLock') &&
    !(ports.camera.controls && 'northLocked' in ports.camera.controls)
  )
    capabilities.delete('northLock');
  if (
    capabilities.has('zoomAnchor') &&
    !(ports.camera.controls && 'zoomAnchor' in ports.camera.controls)
  )
    capabilities.delete('zoomAnchor');
  const input = createCesiumInput(widget, {
    query: ports.query,
    report: ports.report,
    ...(ports.suspendCamera ? { suspendCamera: ports.suspendCamera } : {}),
    // Its events' times on the ticks' clock.
    ...(now ? { now } : {}),
  });
  ports.attachInput?.(input.port);

  // --- Renderer --------------------------------------------------------------

  const renderer = {
    id: 'cesium',
    contractVersion: '0',
    capabilities,
    canvas: scene.canvas,
    frame: ports.frame,
    globe: ports.globe,
    // A member of a capability left out is absent, not stubbed.
    draw: capabilities.has('models')
      ? ports.draw
      : Object.fromEntries(
          Object.entries(ports.draw).filter(([kind]) => kind !== 'models'),
        ),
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
    resize: () => widget.resize(),
    on: ports.on,
    destroy() {
      input.dispose();
      ports.dispose();
      destroyWidget(widget);
    },
  };
  feeds.set(renderer, input.feed);
  return renderer;
}
