/**
 * @file Procedural GPU atlas sprite for Street Traffic dots.
 *
 * Uses a fixed logical raster size so the shared icon atlas allocates at most
 * 2 slots across the entire session (plain and dark-halo). Per-road sizing is
 * applied via `IconItem.scale` rather than distinct raster sizes.
 *
 * Sprites are drawn in white (+ black halo for mono/CRT presets) so the GPU
 * shader's `color` tint maps every congestion bucket (free/slow/jam/sim) onto
 * the same atlas slot with zero per-color texture duplication.
 *
 * @module layers/traffic/sprites
 */

/** @typedef {'dots'|'vehicles'} TrafficDotStyle */

export const TRAFFIC_DOT_STYLES = Object.freeze(['dots', 'vehicles']);

/** Fixed logical icon size in CSS px for dots (square slot in `iconAtlas`). */
export const TRAFFIC_SPRITE_BASE_SIZE = Object.freeze({
  dots: Object.freeze([20, 20]),
});

/**
 * Scale factor converting the legacy `pixelSize` (4..10 px) into a matching
 * `IconItem.scale` for the base dot canvas dimensions.
 */
export function spriteScaleForPixelSize(_dotStyle, pixelSize) {
  const px = Number.isFinite(pixelSize) && pixelSize > 0 ? pixelSize : 5;
  // Crisp restrained disc (~5–6.5 px core) with subtle contrast rim.
  return Math.min(px, 7.0) / 9.8;
}

const cache = new Map();

function makeCanvas(width, height) {
  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  return null;
}

function drawDot(ctx, w, h, halo) {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.5;
  if (halo) {
    // High-contrast dark ring so bright core survives NVG/FLIR/CRT shaders.
    const bg = ctx.createRadialGradient(cx, cy, r * 0.36, cx, cy, r * 0.88);
    bg.addColorStop(0, 'rgba(0,0,0,0.95)');
    bg.addColorStop(0.7, 'rgba(0,0,0,0.88)');
    bg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.88, 0, Math.PI * 2);
    ctx.fill();

    const fg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.54);
    fg.addColorStop(0, 'rgba(255,255,255,1)');
    fg.addColorStop(0.75, 'rgba(255,255,255,0.98)');
    fg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.54, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // Crisp high-contrast dot: subtle dark contrast rim + saturated core.
  const rim = ctx.createRadialGradient(cx, cy, r * 0.44, cx, cy, r * 0.88);
  rim.addColorStop(0, 'rgba(0,0,0,0.58)');
  rim.addColorStop(0.68, 'rgba(0,0,0,0.38)');
  rim.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.88, 0, Math.PI * 2);
  ctx.fill();

  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.62);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.68, 'rgba(255,255,255,0.98)');
  core.addColorStop(0.88, 'rgba(255,255,255,0.68)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
  ctx.fill();
}

function fallbackSvg(halo) {
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#fff"${halo ? ' stroke="#000" stroke-width="3"' : ''}/></svg>`,
  };
}

/**
 * Return a cached `ImageRef` (`{ canvas, key }` in browsers, `{ svg }` in Node
 * unit tests) for the traffic dot sprite and halo state.
 * @param {TrafficDotStyle} [_dotStyle]
 * @param {boolean} [halo] - True under mono/CRT post-FX presets needing a dark outline.
 */
export function trafficSpriteRef(_dotStyle = 'dots', halo = false) {
  const key = `traffic:dots:${halo ? 'halo' : 'plain'}`;
  let entry = cache.get(key);
  if (entry) return entry;

  const [bw, bh] = TRAFFIC_SPRITE_BASE_SIZE.dots;
  const side = Math.max(bw, bh) * 2;
  const canvas = makeCanvas(side, side);
  if (!canvas) {
    entry = Object.freeze(fallbackSvg(halo));
    cache.set(key, entry);
    return entry;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, side, side);
    drawDot(ctx, side, side, halo);
  }
  entry = Object.freeze({ canvas, key });
  cache.set(key, entry);
  return entry;
}
