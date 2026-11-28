/**
 * Drape XYZ (Web Mercator) imagery over any 3d-tiles-renderer tileset with
 * node materials, so it runs on WebGPURenderer, where ImageOverlayPlugin does
 * not (3DTilesRendererJS #1380: it patches shaders with `onBeforeCompile`).
 *
 * Per loaded tile: each vertex gets its lon/lat (`geo` attribute); the Esri
 * tiles covering the tile are composed into one canvas; the fragment shader
 * turns lon/lat into mercator and samples it. Every tile shares one shader
 * graph (bounds and texture are uniforms), so no per-tile recompilation
 * (the cost #1287 describes for overlays built as node trees).
 *
 * shortcut: assumes `tiles.group` has an identity transform (ECEF), true in
 * this PoC; apply `tiles.group.matrixWorld` when the group is reoriented.
 * shortcut: one image per tile at most 4×4 source tiles; upgrade to a shared
 * tile atlas when memory or request count matters.
 */
import * as THREE from 'three/webgpu';
import {
  Fn,
  attribute,
  clamp,
  float,
  log,
  tan,
  texture,
  uniform,
  vec2,
} from 'three/tsl';
import { WGS84_ELLIPSOID } from '3d-tiles-renderer';
import { MAX_LAT, tileRange } from './mercator.js';
import { createLimiter } from './limiter.js';
import { createBlobCache } from './blobCache.js';

const SIZE = 256;
const placeholder = new THREE.DataTexture(
  new Uint8Array([60, 60, 60, 255]),
  1,
  1,
);
placeholder.needsUpdate = true;

/** The material for one tile: samples `map` over mercator `bounds` (x0, y0, x1, y1). */
function drapeMaterial() {
  const bounds = uniform(new THREE.Vector4(0, 0, 1, 1));
  const map = texture(placeholder);
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    const geo = attribute('geo', 'vec2');
    const mx = geo.x.add(Math.PI).div(2 * Math.PI);
    const lat = clamp(geo.y, -MAX_LAT, MAX_LAT);
    const my = float(1)
      .sub(log(tan(lat.mul(0.5).add(Math.PI / 4))).div(Math.PI))
      .mul(0.5);
    const u = mx.sub(bounds.x).div(bounds.z.sub(bounds.x));
    const v = float(1).sub(my.sub(bounds.y).div(bounds.w.sub(bounds.y)));
    return map.sample(vec2(u, v));
  })();
  return { material, bounds, map };
}

// Unbounded bursts (up to 16 images per tile, dozens of tiles while zooming)
// make the host or the network drop requests: "Failed to fetch" on valid URLs.
const MAX_IN_FLIGHT = 12;
const RETRIES = 3;
const limit = createLimiter(MAX_IN_FLIGHT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One source blob, through the limiter, retrying network errors and 429/5xx. */
async function fetchBlob(url, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await limit(async () => {
        const r = await fetch(url, { signal });
        if (!r.ok) {
          const retry = r.status === 429 || r.status >= 500;
          throw Object.assign(new Error(`${r.status} ${url}`), { retry });
        }
        return r.blob();
      }, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      if (e.retry === false || attempt >= RETRIES)
        throw new Error(`${e.message} ${url}`);
    }
    await sleep(300 * 2 ** attempt);
  }
}

// Neighbouring tiles share source images and tiles reload while zooming:
// one request per URL per session (see blobCache.js).
const cache = createBlobCache({ load: fetchBlob });
export const drapeCacheStats = cache.stats;
const fetchImage = (url, signal) =>
  cache.get(url, signal).then(createImageBitmap);

/** Compose the source tiles of `range` into one texture. */
async function loadImage(urlTemplate, range, signal) {
  const nx = range.x1 - range.x0 + 1;
  const ny = range.y1 - range.y0 + 1;
  const canvas = document.createElement('canvas');
  canvas.width = nx * SIZE;
  canvas.height = ny * SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3c3c3c'; // a source tile that never arrives stays grey, not transparent black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const jobs = [];
  for (let x = range.x0; x <= range.x1; x++) {
    for (let y = range.y0; y <= range.y1; y++) {
      const url = urlTemplate
        .replace('{z}', range.z)
        .replace('{x}', x)
        .replace('{y}', y);
      jobs.push(
        fetchImage(url, signal).then((img) => {
          ctx.drawImage(
            img,
            (x - range.x0) * SIZE,
            (y - range.y0) * SIZE,
            SIZE,
            SIZE,
          );
          img.close();
        }),
      );
    }
  }
  // A missing source tile leaves its square grey; the rest still drape.
  const failed = (await Promise.allSettled(jobs)).filter(
    (j) => j.status === 'rejected',
  );
  if (signal.aborted) return null;
  if (failed.length === jobs.length) throw failed[0].reason;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // sRGB values, used as they are (index.js)
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/** Drape `urlTemplate` ({z}/{x}/{y}) over every tile `tiles` loads. Returns an off() function. */
export function drapeImagery(
  tiles,
  urlTemplate,
  { onError = console.warn } = {},
) {
  const state = new Map(); // tile scene → { abort, materials, textures }
  const v = new THREE.Vector3();
  const carto = {};

  const onLoad = ({ scene }) => {
    scene.updateMatrixWorld(true);
    let west = Infinity,
      south = Infinity,
      east = -Infinity,
      north = -Infinity;
    const meshes = [];
    scene.traverse((o) => o.isMesh && meshes.push(o));
    for (const mesh of meshes) {
      const pos = mesh.geometry.attributes.position;
      const geo = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        WGS84_ELLIPSOID.getPositionToCartographic(v, carto);
        geo[i * 2] = carto.lon;
        geo[i * 2 + 1] = carto.lat;
        west = Math.min(west, carto.lon);
        east = Math.max(east, carto.lon);
        south = Math.min(south, carto.lat);
        north = Math.max(north, carto.lat);
      }
      mesh.geometry.setAttribute('geo', new THREE.BufferAttribute(geo, 2));
    }
    if (!meshes.length) return;

    const range = tileRange({ west, south, east, north }, { px: 1024 });
    const n = 2 ** range.z;
    const { material, bounds, map } = drapeMaterial();
    bounds.value.set(
      range.x0 / n,
      range.y0 / n,
      (range.x1 + 1) / n,
      (range.y1 + 1) / n,
    );
    for (const mesh of meshes) {
      mesh.material.dispose?.();
      mesh.material = material;
    }
    const abort = new AbortController();
    const entry = { abort, material, tex: null };
    state.set(scene, entry);
    loadImage(urlTemplate, range, abort.signal).then(
      (tex) => {
        if (!tex) return;
        if (abort.signal.aborted) return tex.dispose();
        entry.tex = tex;
        map.value = tex;
      },
      (err) => abort.signal.aborted || onError('[drape]', err),
    );
  };

  const onDispose = ({ scene }) => {
    const entry = state.get(scene);
    if (!entry) return;
    state.delete(scene);
    entry.abort.abort();
    entry.tex?.dispose();
    entry.material.dispose();
  };

  tiles.addEventListener('load-model', onLoad);
  tiles.addEventListener('dispose-model', onDispose);
  return () => {
    tiles.removeEventListener('load-model', onLoad);
    tiles.removeEventListener('dispose-model', onDispose);
    for (const scene of [...state.keys()]) onDispose({ scene });
  };
}
