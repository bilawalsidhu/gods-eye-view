/**
 * WebGPU proof of concept for ANALISE-WEBGPU.md (risks R2 + R3).
 *
 * three.js WebGPURenderer + 3d-tiles-renderer, Google Photorealistic 3D Tiles
 * with `highPrecision`, and instanced billboard icons placed relative-to-eye
 * (RTE: float64 split into two float32). Not wired to the renderer contract.
 *
 *   npm run dev  ->  http://localhost:5173/dev/webgpu-poc/?key=GOOGLE_MAPS_API_KEY
 *   ?forceWebGL=1  WebGL2 backend of the same renderer, to compare
 *   key N          toggle naive float32 positions (red) vs RTE (green)
 *
 * Without `?key` it draws the app's keyless base (Re:Earth terrain + Esri
 * imagery); `?overlay=0` terrain only; `?globe=surface` Esri as its own
 * ellipsoid surface, `?globe=surface-overlay` the same draped by
 * ImageOverlayPlugin, `?globe=surface-drape` the same draped by drape.js;
 * `?overlay=plugin|drape|0` picks the imagery on terrain; `?globe=plain`.
 * `window.__webgpuPoc` exposes backend, fps and tile counts.
 */
import * as THREE from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  attribute,
  cameraProjectionMatrix,
  positionGeometry,
  select,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  GlobeControls,
  TilesRenderer,
  WGS84_ELLIPSOID,
} from '3d-tiles-renderer';
import {
  GLTFExtensionsPlugin,
  GeneratedSurfacePlugin,
  GoogleCloudAuthPlugin,
  ImageOverlayPlugin,
  QuantizedMeshPlugin,
  XYZTilesOverlay,
} from '3d-tiles-renderer/plugins';
import { KEYLESS_TERRAIN_URL } from '../../src/maps/keylessTerrain.js';
import { ESRI_TILES } from '../../src/maps/attribution.js';
import { splitDouble, writeSplit } from './rte.js';
import { drapeCacheStats, drapeImagery } from '../../src/render/webgpu/drape.js';

const params = new URLSearchParams(location.search);
const apiKey = params.get('key');
const globe = params.get('globe') ?? 'keyless';
const hud = document.getElementById('hud');
const deg = THREE.MathUtils.DEG2RAD;

// Lisbon, Praça do Comércio: the jitter test site.
const SITE = { lat: 38.7075 * deg, lon: -9.1364 * deg };

const renderer = new THREE.WebGPURenderer({
  antialias: true,
  reversedDepthBuffer: true,
  forceWebGL: params.has('forceWebGL'),
});
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.highPrecision = true; // modelView in float64 on the CPU (3DTilesRendererJS #1245)
document.body.appendChild(renderer.domElement);
await renderer.init();
const backend = renderer.backend.isWebGPUBackend
  ? 'WebGPU'
  : 'WebGL2 (fallback)';

const scene = new THREE.Scene();
scene.add(new THREE.AmbientLight(0xffffff, 3));
const camera = new THREE.PerspectiveCamera(
  60,
  innerWidth / innerHeight,
  1,
  1e8,
);

// ---- globe: Google tiles with a key, a plain ellipsoid without ----
let tiles = null;
if (apiKey) {
  tiles = new TilesRenderer();
  tiles.registerPlugin(
    new GoogleCloudAuthPlugin({ apiToken: apiKey, autoRefreshToken: true }),
  );
  const draco = new DRACOLoader().setDecoderPath(
    'https://www.gstatic.com/draco/versioned/decoders/1.5.7/',
  );
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);
  scene.add(tiles.group);
} else if (globe !== 'plain') {
  const esri = () => new XYZTilesOverlay({ url: ESRI_TILES, levels: 19 });
  if (globe.startsWith('surface')) {
    // Imagery as its own ellipsoid surface, no terrain; `surface` puts the
    // texture straight on the tile material, `surface-overlay` drapes it.
    tiles = new TilesRenderer();
    tiles.registerPlugin(
      new GeneratedSurfacePlugin({
        overlay: esri(),
        applyOverlayTexture: globe === 'surface',
      }),
    );
  } else {
    // The app's keyless base: Re:Earth quantized-mesh terrain + Esri imagery (no cost).
    tiles = new TilesRenderer(`${KEYLESS_TERRAIN_URL}/layer.json`);
    tiles.registerPlugin(
      new QuantizedMeshPlugin({ useRecommendedSettings: true }),
    );
  }
  // Imagery: our TSL drape by default; `?overlay=plugin` the library's
  // ImageOverlayPlugin (WebGL-only shaders), `?overlay=0` none.
  const overlay = params.get('overlay') ?? (globe === 'surface-overlay' ? 'plugin' : 'drape');
  if (globe === 'surface' || overlay === '0') {
    // nothing to add
  } else if (overlay === 'plugin') {
    tiles.registerPlugin(new ImageOverlayPlugin({ renderer, overlays: [esri()] }));
  } else {
    drapeImagery(tiles, ESRI_TILES, { onError: (...a) => stats.errors.push(String(a[1])) });
  }
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);
  scene.add(tiles.group);
} else {
  const r = WGS84_ELLIPSOID.radius;
  const geo = new THREE.SphereGeometry(1, 256, 128).rotateX(Math.PI / 2); // poles on ECEF Z
  const globe = new THREE.Mesh(
    geo,
    new THREE.MeshBasicNodeMaterial({ color: 0x113355 }),
  );
  const grid = new THREE.Mesh(
    geo,
    new THREE.MeshBasicNodeMaterial({ color: 0x3377aa, wireframe: true }),
  );
  for (const m of [globe, grid]) {
    m.scale.set(r.x, r.y, r.z);
    scene.add(m);
  }
}

const controls = new GlobeControls(scene, camera, renderer.domElement);
if (tiles) controls.setEllipsoid(tiles.ellipsoid, tiles.group);
controls.enableDamping = true;

// Start 60 m above the site, looking north-down at it.
const target = WGS84_ELLIPSOID.getCartographicToPosition(
  SITE.lat,
  SITE.lon,
  0,
  new THREE.Vector3(),
);
WGS84_ELLIPSOID.getCartographicToPosition(
  SITE.lat - 0.0004 * deg,
  SITE.lon,
  60,
  camera.position,
);
camera.up.copy(target).normalize();
camera.lookAt(target);

// ---- icons: a 2 m grid at the site plus random ones worldwide ----
const GRID = 20; // GRID x GRID icons 2 m apart: float32 ECEF (~0.5 m step) makes it visibly wobble
const WORLD = 20000;
const count = GRID * GRID + WORLD;
const high = new Float32Array(count * 3);
const low = new Float32Array(count * 3);
const enu = WGS84_ELLIPSOID.getEastNorthUpFrame(
  SITE.lat,
  SITE.lon,
  2,
  new THREE.Matrix4(),
);
const p = new THREE.Vector3();
let i = 0;
for (let x = 0; x < GRID; x++) {
  for (let y = 0; y < GRID; y++, i++) {
    p.set((x - GRID / 2) * 2, (y - GRID / 2) * 2, 0).applyMatrix4(enu);
    writeSplit(p.toArray(), i, high, low);
  }
}
for (; i < count; i++) {
  const lat = Math.asin(Math.random() * 2 - 1);
  WGS84_ELLIPSOID.getCartographicToPosition(
    lat,
    (Math.random() * 2 - 1) * Math.PI,
    0,
    p,
  );
  writeSplit(p.toArray(), i, high, low);
}

const geometry = new THREE.InstancedBufferGeometry().copy(
  new THREE.PlaneGeometry(1, 1),
);
geometry.setAttribute('high', new THREE.InstancedBufferAttribute(high, 3));
geometry.setAttribute('low', new THREE.InstancedBufferAttribute(low, 3));
geometry.instanceCount = count;

const camHigh = uniform(new THREE.Vector3());
const camLow = uniform(new THREE.Vector3());
const viewRot = uniform(new THREE.Matrix4()); // view matrix with the translation removed
const naive = uniform(0);
const pxScale = uniform(0); // metres per pixel at 1 m view depth
const ICON_PX = 6;

const material = new THREE.MeshBasicNodeMaterial({
  depthTest: false,
  transparent: true,
});
material.vertexNode = Fn(() => {
  const h = attribute('high', 'vec3');
  const l = attribute('low', 'vec3');
  const rte = h.sub(camHigh).add(l.sub(camLow)); // exact near the camera
  const flat = h.add(l).sub(camHigh.add(camLow)); // what a single float32 gives
  const view = viewRot.mul(vec4(select(naive.greaterThan(0.5), flat, rte), 1));
  const size = view.z.negate().mul(pxScale).mul(ICON_PX);
  return cameraProjectionMatrix.mul(
    view.add(vec4(positionGeometry.xy.mul(size), 0, 0)),
  );
})();
material.colorNode = Fn(() => {
  If(uv().distance(vec2(0.5)).greaterThan(0.5), () => {
    Discard();
  });
  return vec4(
    select(naive.greaterThan(0.5), vec3(1, 0.25, 0.25), vec3(0.2, 1, 0.45)),
    1,
  );
})();
const icons = new THREE.Mesh(geometry, material);
icons.frustumCulled = false;
icons.renderOrder = 10;
scene.add(icons);

addEventListener('keydown', (e) => {
  if (e.key === 'n' || e.key === 'N') naive.value = 1 - naive.value;
});

function resize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  pxScale.value = (2 * Math.tan((camera.fov * deg) / 2)) / innerHeight;
  if (tiles) tiles.setResolutionFromRenderer(camera, renderer);
}
addEventListener('resize', resize);
resize();

// ---- frame ----
const stats = {
  backend,
  fps: 0,
  icons: count,
  tilesVisible: 0,
  mode: 'RTE',
  frames: 0,
  errors: [], // drape failures, newest last
  cache: drapeCacheStats, // hits / shared in-flight / misses (network)
};
window.__webgpuPoc = stats;
let last = performance.now();
let acc = 0;
let n = 0;

renderer.setAnimationLoop(() => {
  if (!innerWidth || !innerHeight) return; // hidden pane: a 0-size swapchain is a WebGPU validation error
  controls.update();
  camera.updateMatrixWorld();
  const tu = performance.now();
  if (tiles) tiles.update();
  stats.msUpdate = performance.now() - tu;

  const e = camera.matrixWorld.elements;
  for (let k = 0; k < 3; k++) {
    const [h, l] = splitDouble(e[12 + k]);
    camHigh.value.setComponent(k, h);
    camLow.value.setComponent(k, l);
  }
  viewRot.value.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);

  const t0 = performance.now();
  renderer.render(scene, camera);
  stats.msRender = performance.now() - t0;

  const now = performance.now();
  acc += now - last;
  last = now;
  n++;
  stats.frames++;
  if (acc > 500) {
    stats.fps = Math.round((n * 1000) / acc);
    acc = 0;
    n = 0;
    stats.mode = naive.value ? 'naive float32' : 'RTE';
    if (tiles) stats.tilesVisible = tiles.visibleTiles.size;
    const alt = WGS84_ELLIPSOID.getPositionToCartographic(
      camera.position,
      {},
    ).height;
    hud.textContent =
      `backend  ${backend}\nfps      ${stats.fps}\nicons    ${count} (${stats.mode}, N alterna)\n` +
      `altura   ${alt.toFixed(0)} m\ntiles    ${tiles ? `${stats.tilesVisible} visíveis` : 'sem ?key, elipsoide simples'}`;
  }
});
