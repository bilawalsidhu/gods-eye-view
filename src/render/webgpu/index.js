/**
 * @module render/webgpu
 * @description A WebGPU renderer for the contract, step 1: the stub renderer
 * keeps every port's logic (camera poses and flights, draw sets, picks,
 * input on its canvas, the frame steps), and three.js' WebGPURenderer draws
 * on that same canvas each frame from the stub camera's pose.
 *
 * Drawn so far: the globe base (Google Photorealistic 3D Tiles with the
 * client's Google key, else the keyless base: Re:Earth quantized-mesh
 * terrain + Esri imagery draped by `drape.js`), and the icon, point and line
 * draw sets (`drawSets.js`). Shapes, imagery layers and effects are held by
 * the stub but not drawn yet; of the capabilities it offers only
 * `motionSegments` and `courseGlide`.
 *
 * shortcut: the globe ignores the globe port (base, imagery, terrain specs);
 * upgrade when the port is wired to the tiles below.
 */
import * as THREE from 'three/webgpu';
import {
  GlobeControls,
  TilesRenderer,
  WGS84_ELLIPSOID,
} from '3d-tiles-renderer';
import {
  GLTFExtensionsPlugin,
  GeneratedSurfacePlugin,
  GoogleCloudAuthPlugin,
  QuantizedMeshPlugin,
  XYZTilesOverlay,
} from '3d-tiles-renderer/plugins';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { createStubRenderer } from '../stub/index.js';
import { KEYLESS_TERRAIN_URL } from '../../maps/keylessTerrain.js';
import { ESRI_TILES } from '../../maps/attribution.js';
import { drapeCacheStats, drapeImagery } from './drape.js';
import { createCameraBridge } from './cameraBridge.js';
import { createIconAtlas } from './iconAtlas.js';
import { createDrawLayer } from './drawSets.js';
import { attachDomInput } from './domInput.js';

const DRACO_DECODERS =
  'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';

/** Whether the keyless terrain answers (a network can block its host). */
async function terrainReachable(signal) {
  try {
    return (await fetch(`${KEYLESS_TERRAIN_URL}/layer.json`, { signal })).ok;
  } catch {
    return false;
  }
}

/**
 * The base tileset: Google 3D tiles with a key, else the keyless base, or
 * Esri imagery on the plain ellipsoid when the keyless terrain is unreachable.
 */
async function createBase(camera, view, googleApiKey, signal) {
  let tiles;
  let offDrape = null;
  if (googleApiKey) {
    tiles = new TilesRenderer();
    tiles.registerPlugin(
      new GoogleCloudAuthPlugin({
        apiToken: googleApiKey,
        autoRefreshToken: true,
      }),
    );
    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader: new DRACOLoader().setDecoderPath(DRACO_DECODERS),
      }),
    );
    // The view works in sRGB values (create): read the tiles' textures undecoded.
    tiles.addEventListener('load-model', ({ scene }) =>
      scene.traverse((o) => {
        if (o.material?.map) {
          o.material.map.colorSpace = THREE.NoColorSpace;
          o.material.needsUpdate = true;
        }
      }),
    );
  } else if (await terrainReachable(signal)) {
    tiles = new TilesRenderer(`${KEYLESS_TERRAIN_URL}/layer.json`);
    tiles.registerPlugin(
      new QuantizedMeshPlugin({ useRecommendedSettings: true }),
    );
    offDrape = drapeImagery(tiles, ESRI_TILES);
  } else {
    console.warn(
      '[webgpu] keyless terrain unreachable; Esri imagery on the ellipsoid',
    );
    tiles = new TilesRenderer();
    tiles.registerPlugin(
      new GeneratedSurfacePlugin({
        overlay: new XYZTilesOverlay({ url: ESRI_TILES, levels: 19 }),
      }),
    );
    offDrape = drapeImagery(tiles, ESRI_TILES);
  }
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, view);
  return {
    tiles,
    object: tiles.group,
    ellipsoid: tiles.ellipsoid,
    update: () => tiles.update(),
    resize: () => tiles.setResolutionFromRenderer(camera, view),
    dispose() {
      offDrape?.();
      tiles.dispose();
    },
  };
}

/**
 * The conformance scenes' bare globe: the WGS84 ellipsoid in one flat colour
 * (the Cesium scene renderer's `baseColor`), nothing loaded.
 * shortcut: one 1024×512 sphere, whose chords sit up to ~30 m inside the
 * surface; upgrade to a tiled ellipsoid if a scene looks at the bare ground
 * from close by.
 */
function createBareBase() {
  const { radius } = WGS84_ELLIPSOID;
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(1, 1024, 512).rotateX(Math.PI / 2), // poles on z (ECEF)
    new THREE.MeshBasicNodeMaterial({
      color: new THREE.Color().setRGB(
        0x1c / 255,
        0x2a / 255,
        0x36 / 255,
        THREE.LinearSRGBColorSpace,
      ),
    }),
  );
  mesh.scale.copy(radius);
  return {
    tiles: null,
    object: mesh,
    ellipsoid: WGS84_ELLIPSOID,
    update() {},
    resize() {},
    dispose() {
      mesh.geometry.dispose();
      mesh.material.dispose();
    },
  };
}

/** Depth only, at the WGS84 polar radius: hides what the Earth hides. */
function createEarthOccluder() {
  const r = WGS84_ELLIPSOID.radius.z;
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(r, 256, 128),
    new THREE.MeshBasicNodeMaterial({ colorWrite: false }),
  );
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

/** Give a three.js camera the projection of a contract camera pose. */
function applyProjection(camera, pose, width, height) {
  camera.fov = THREE.MathUtils.radToDeg(pose.fovy);
  camera.aspect = width / height;
  camera.near = pose.near;
  camera.far = pose.far;
  camera.updateProjectionMatrix();
}

/**
 * @param {object} [options]
 * @param {Iterable<import('../contract/common').Capability>} [options.capabilities] Default: none (required tier).
 * @param {(renderer: object) => void} [onCreate] Hears each renderer it makes.
 * @returns {import('../contract/renderer').RendererPlugin}
 */
export function createWebGPURendererPlugin(options = {}, onCreate) {
  return Object.freeze({
    id: 'webgpu',
    async create({ container, signal, googleApiKey }) {
      // `bare`: the conformance scenes' empty globe instead of map tiles.
      const { bare = false, ...stubOptions } = options;
      signal?.throwIfAborted();
      if (!navigator.gpu)
        throw new Error('WebGPU is not available in this browser');
      const logic = createStubRenderer({
        // Icons move between updates on the renderer's clock (drawSets.js).
        capabilities: ['motionSegments', 'courseGlide'],
        // The stub's live clock starts now, so its picks see icons where they are drawn.
        wallTime: Date.now(),
        ...stubOptions,
        container,
      });
      const canvas = logic.canvas;

      const view = new THREE.WebGPURenderer({
        canvas,
        antialias: true,
        reversedDepthBuffer: true,
      });
      view.highPrecision = true; // modelView in float64 on the CPU (3DTilesRendererJS #1245)
      // sRGB values end to end, straight to the canvas: translucent items
      // then blend in sRGB as the Cesium renderer blends them (three.js would
      // blend in linear light in a float target), and no extra pass. Textures
      // are read undecoded (NoColorSpace) and colours given as they are.
      view.outputColorSpace = THREE.LinearSRGBColorSpace;
      await view.init();
      if (signal?.aborted) {
        view.dispose();
        logic.destroy();
        signal.throwIfAborted();
      }

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      const base = bare
        ? createBareBase()
        : await createBase(camera, view, googleApiKey, signal);
      // The globe (bare or keyless terrain) is Cesium's globe, which draw
      // items are not depth-tested against (`depthTestAgainstTerrain` is off
      // in the app): it is drawn first in a scene of its own, depth is
      // cleared, and a depth-only sphere at the polar radius (Cesium's depth
      // plane) hides what is behind the Earth. Google's 3D tiles are
      // primitives in Cesium, so they stay in the scene with the items.
      const globeBase = bare || !googleApiKey;
      const globeScene = new THREE.Scene();
      (globeBase ? globeScene : scene).add(base.object);
      const occluder = globeBase ? createEarthOccluder() : null;
      if (occluder) scene.add(occluder);
      view.autoClear = false;
      view.setClearColor(0x000000, 1); // space is black, as Cesium's backgroundColor

      // User gestures: GlobeControls on the three camera, bridged to the stub's.
      // shortcut: only `controls.enabled` (holds) is honoured; enableTilt/Rotate/
      // Zoom, min/maxDistance, pitchRange and coast are not mapped yet.
      const controls = new GlobeControls(
        globeBase ? globeScene : scene,
        camera,
        canvas,
      );
      controls.setEllipsoid(base.ellipsoid, base.object);
      controls.enableDamping = true;
      const bridge = createCameraBridge({
        port: logic.camera,
        camera,
        controls,
      });
      // The user is active while a pointer is down, and for a short coast after
      // the last wheel or pointer event (damping keeps moving the eye).
      const COAST_MS = 1500;
      let pointersDown = 0;
      let lastInput = -Infinity;
      const touch = () => (lastInput = performance.now());
      const onDown = () => (pointersDown++, touch());
      const onUp = () => (
        (pointersDown = Math.max(0, pointersDown - 1)),
        touch()
      );
      const onMove = () => pointersDown > 0 && touch();
      // The input port hears the canvas (clicks pick flights, satellites…).
      const detachInput = attachDomInput(canvas, logic.testing.pointer);
      canvas.addEventListener('pointerdown', onDown);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('wheel', touch, { passive: true });
      const userActive = () =>
        pointersDown > 0 || performance.now() - lastInput < COAST_MS;
      // Draw sets: icons, points and lines the stub holds, drawn here.
      const atlas = createIconAtlas();
      const defineAtlas = logic.draw.atlas.bind(logic.draw);
      logic.draw.atlas = (id, images) => {
        atlas.define(id, images);
        defineAtlas(id, images);
      };
      const drawLayer = createDrawLayer({ logic, scene, atlas });
      const drawn = { billboards: 0, lines: 0 };

      // Dev inspection handle (not part of the contract).
      if (import.meta.env?.DEV)
        globalThis.__webgpu = {
          logic,
          tiles: base.tiles,
          camera,
          controls,
          view,
          drapeCacheStats,
          drawn,
        };

      let size = { width: 0, height: 0 };
      let running = true;
      // The stub's clock moves one 60 Hz step per tick: tick as many steps as
      // it is behind the wall clock the layers plan against (picks and live
      // motion then agree with what is drawn), at most MAX_STEPS a frame, so
      // after a stall (a hidden tab) it catches up over a few frames.
      const STEP_MS = 1000 / 60;
      const MAX_STEPS = 4;
      /** Draws the scene from the stub camera; false while the canvas has no size. */
      const draw = () => {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        if (!(width > 0 && height > 0)) return false;
        if (width !== size.width || height !== size.height) {
          size = { width, height };
          view.setSize(width, height, false); // the stub owns the canvas' CSS size
          base.resize();
        }
        applyProjection(
          camera,
          bridge.sync({ userActive: userActive() }),
          width,
          height,
        );
        base.update();
        Object.assign(drawn, drawLayer.frame(camera, height));
        view.clear();
        if (globeBase) {
          view.render(globeScene, camera);
          view.clearDepth();
        }
        view.render(scene, camera);
        return true;
      };
      const frame = () => {
        if (!running) return;
        const behind = Date.now() - logic.testing.wallTime();
        const steps = Math.max(
          0,
          Math.min(MAX_STEPS, Math.floor(behind / STEP_MS)),
        );
        for (let i = 0; i < steps; i++) logic.testing.tick();
        draw();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);

      const destroyLogic = logic.destroy.bind(logic);
      const settledLogic = logic.whenSettled.bind(logic);
      const nextFrame = () =>
        new Promise((r) => requestAnimationFrame(() => r()));
      const renderer = Object.assign(logic, {
        id: 'webgpu',
        // What is drawn, not the stub's empty blob: drawn and copied in one
        // task, while the WebGPU canvas still holds the frame.
        async capture(opts = {}) {
          const type = `image/${opts.type ?? 'png'}`;
          if (!draw()) return new Blob([], { type });
          const copy = new OffscreenCanvas(canvas.width, canvas.height);
          copy.getContext('2d').drawImage(canvas, 0, 0);
          return copy.convertToBlob({ type, quality: opts.quality });
        },
        // The stub's state, then the icon images, then a few drawn frames.
        // shortcut: map tiles are not waited for; the conformance scenes use
        // the bare globe, which loads nothing.
        async whenSettled(opts) {
          const result = await settledLogic(opts);
          await atlas.ready();
          for (let i = 0; i < 3; i++) await nextFrame();
          return result;
        },
        destroy() {
          running = false;
          controls.dispose();
          detachInput();
          drawLayer.dispose();
          atlas.dispose();
          canvas.removeEventListener('pointerdown', onDown);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          canvas.removeEventListener('pointermove', onMove);
          canvas.removeEventListener('wheel', touch);
          base.dispose();
          occluder?.geometry.dispose();
          occluder?.material.dispose();
          view.dispose();
          destroyLogic();
        },
      });
      onCreate?.(renderer);
      return renderer;
    },
  });
}
