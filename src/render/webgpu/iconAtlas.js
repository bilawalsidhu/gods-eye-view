/**
 * @module render/webgpu/iconAtlas
 * @description One texture holding every icon image, 64 px cells on a
 * 2048 px canvas (1023 images + a white disc in cell 0). An `ImageRef` gets a
 * cell at once and is drawn into it when it loads; until then, and for
 * points, cell 0 (the disc) is used.
 *
 * shortcut: cells are never freed and images are scaled to 64 px; upgrade to
 * a growing, evicting atlas (or a texture array) when layers churn images.
 */
import * as THREE from 'three/webgpu';

export const CELL = 64;
const SIZE = 2048;
export const PER_ROW = SIZE / CELL;
const MAX_CELLS = PER_ROW * PER_ROW;

export function createIconAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(CELL / 2, CELL / 2, CELL / 2 - 1, 0, Math.PI * 2);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace; // sRGB values, used as they are (index.js)
  texture.flipY = false;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;

  const cells = new Map(); // key → cell
  const blobKeys = new WeakMap();
  const named = new Map(); // atlas id → { slot: ImageRef }
  let next = 1;
  let blobSeq = 0;
  const loading = new Set(); // image loads not finished yet

  const keyOf = (ref) => {
    if (typeof ref === 'string') return `u:${ref}`;
    if (ref?.svg) return `s:${ref.svg}`;
    if (ref?.canvas) return `c:${ref.key}`;
    if (ref?.blob) {
      if (!blobKeys.has(ref.blob))
        blobKeys.set(ref.blob, `b:${(blobSeq += 1)}`);
      return blobKeys.get(ref.blob);
    }
    return null;
  };

  const draw = (cell, image) => {
    const x = (cell % PER_ROW) * CELL;
    const y = Math.floor(cell / PER_ROW) * CELL;
    ctx.clearRect(x, y, CELL, CELL);
    // Keep the aspect ratio, centred in the cell.
    const w = image.width || CELL;
    const h = image.height || CELL;
    const k = Math.min(CELL / w, CELL / h);
    ctx.drawImage(
      image,
      x + (CELL - w * k) / 2,
      y + (CELL - h * k) / 2,
      w * k,
      h * k,
    );
    texture.needsUpdate = true;
  };

  const load = async (ref, cell) => {
    try {
      if (ref.canvas) return draw(cell, ref.canvas);
      if (ref.blob) return draw(cell, await createImageBitmap(ref.blob));
      const url = ref.svg
        ? URL.createObjectURL(new Blob([ref.svg], { type: 'image/svg+xml' }))
        : ref;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      await img.decode();
      draw(cell, img);
      if (ref.svg) URL.revokeObjectURL(url);
    } catch (error) {
      console.warn('[webgpu] icon image failed to load', error);
    }
  };

  return {
    texture,
    /** Register a named atlas (`draw.atlas`). */
    define(id, images) {
      named.set(id, { ...images });
    },
    /** The cell for an image; 0 (the disc) until it loads or when full. */
    cell(ref) {
      if (ref && typeof ref === 'object' && 'atlas' in ref)
        ref = named.get(ref.atlas)?.[ref.slot];
      const key = keyOf(ref);
      if (!key) return 0;
      let cell = cells.get(key);
      if (cell === undefined) {
        if (next >= MAX_CELLS) return 0;
        cell = next++;
        cells.set(key, cell);
        const done = load(ref, cell).finally(() => loading.delete(done));
        loading.add(done);
      }
      return cell;
    },
    /** Resolves once every image asked for so far is drawn (or failed). */
    ready: () => Promise.all(loading),
    dispose() {
      texture.dispose();
    },
  };
}
