/**
 * @file GPU atlas sprites and default 302-angle 3D vehicle provider for Street Traffic.
 *
 * Dot mode uses a fixed logical raster size so the shared icon atlas allocates
 * at most 2 slots across the entire session (plain and dark-halo). Vehicle mode
 * uses the shared `aircraft-views` 302-angle `vehicle` subject in WebGL2
 * `IconSetPrimitive` (1 single instanced draw call with oblique perspective at
 * every camera tilt), falling back to a procedural top-down ground-plane sprite
 * when `viewSheets` is unavailable.
 *
 * Sprites are drawn in white (+ black halo for mono/CRT presets) so the GPU
 * shader's `color` tint maps every congestion bucket (free/slow/jam/sim) onto
 * the same atlas slot with zero per-color texture duplication.
 *
 * @module layers/traffic/sprites
 */

import {
  aircraftViewQuadDiameterM,
  aircraftViewRef,
  registerAircraftViews,
} from '../../data/aircraftViews.js';
import { VEHICLE_SCALE_BY_DISTANCE, VEHICLE_TRUE_SIZE_M } from './policy.js';

/** @typedef {'vehicles'|'dots'} TrafficDotStyle */

export const TRAFFIC_DOT_STYLES = Object.freeze(['vehicles', 'dots']);

/** Fixed logical icon size in CSS px for dots (square slot in `iconAtlas`). */
export const TRAFFIC_SPRITE_BASE_SIZE = Object.freeze({
  dots: Object.freeze([20, 20]),
});

const VEHICLE_VIEW_ICON_SIZE = Object.freeze([20, 20]);
const VEHICLE_FALLBACK_ICON_SIZE = Object.freeze([11, 20]);
const VEHICLE_VIEW_TRUE_SIZE_M =
  (aircraftViewQuadDiameterM('vehicle', null, { view: true }) || 5.7) * 0.94;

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

function roundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function fallbackVehicleRef(halo) {
  const key = `traffic:vehicle:${halo ? 'halo' : 'plain'}`;
  let entry = cache.get(key);
  if (entry) return entry;

  const side = 40;
  const canvas = makeCanvas(side, side);
  if (!canvas) {
    entry = Object.freeze({
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><rect x="11" y="5" width="14" height="26" rx="5" fill="#fff"${halo ? ' stroke="#000" stroke-width="3"' : ''}/></svg>`,
    });
    cache.set(key, entry);
    return entry;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, side, side);
    const cx = side / 2;
    const cy = side / 2;
    const carW = side * 0.36;
    const carH = side * 0.68;
    const x = cx - carW / 2;
    const y = cy - carH / 2;
    const pad = halo ? side * 0.14 : side * 0.08;
    ctx.fillStyle = halo ? 'rgba(0,0,0,0.94)' : 'rgba(0,0,0,0.58)';
    roundedRect(
      ctx,
      x - pad,
      y - pad,
      carW + pad * 2,
      carH + pad * 2,
      carW * 0.48,
    );
    ctx.fill();
    const grad = ctx.createLinearGradient(cx, y, cx, y + carH);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.75, 'rgba(235,235,235,0.96)');
    grad.addColorStop(1, 'rgba(205,205,205,0.92)');
    ctx.fillStyle = grad;
    roundedRect(ctx, x, y, carW, carH, carW * 0.36);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    roundedRect(
      ctx,
      x + carW * 0.14,
      y + carH * 0.24,
      carW * 0.72,
      carH * 0.44,
      carW * 0.16,
    );
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    roundedRect(
      ctx,
      x + carW * 0.22,
      y + carH * 0.36,
      carW * 0.56,
      carH * 0.24,
      carW * 0.1,
    );
    ctx.fill();
  }
  entry = Object.freeze({ canvas, key });
  cache.set(key, entry);
  return entry;
}

/**
 * Default Street Traffic vehicle sprite provider using the shared 302-angle
 * `aircraft-views` sedan sheet (`vehicle`) with a ground-plane fallback.
 * Hosts may still override this via `source.vehicleSprites`.
 * @param {(url: string) => string} [resolveAsset]
 */
export function createDefaultTrafficVehicleSprites(resolveAsset) {
  const carView = aircraftViewRef('vehicle');
  return Object.freeze({
    register(draw, capabilities) {
      return registerAircraftViews(draw, capabilities, resolveAsset);
    },
    resolve(
      _dot,
      { hasHalo = false, viewSheets = false, nominalSize = 5 } = {},
    ) {
      const px =
        Number.isFinite(nominalSize) && nominalSize > 0 ? nominalSize : 5;
      const scale = Math.min(px, 6.8) / 9.5;
      if (viewSheets && carView) {
        return {
          image: carView,
          size: VEHICLE_VIEW_ICON_SIZE,
          scale,
          trueSizeM: VEHICLE_VIEW_TRUE_SIZE_M,
          alignGroundPlane: undefined,
          scaleByDistance: VEHICLE_SCALE_BY_DISTANCE,
        };
      }
      return {
        image: fallbackVehicleRef(hasHalo),
        size: VEHICLE_FALLBACK_ICON_SIZE,
        scale,
        trueSizeM: VEHICLE_TRUE_SIZE_M,
        alignGroundPlane: true,
        scaleByDistance: VEHICLE_SCALE_BY_DISTANCE,
      };
    },
  });
}
