/**
 * @file Procedural GPU atlas sprites for Street Traffic visual styles.
 *
 * All variants use a fixed logical raster size per style so the shared icon
 * atlas allocates at most 6 slots total across the entire session (dot,
 * streak, vehicle × plain / dark-halo). Per-road and jam sizing is applied via
 * `IconItem.scale` rather than distinct raster sizes.
 *
 * Sprites are drawn in white (+ black halo for mono/CRT presets) so the GPU
 * shader's `color` tint maps every congestion bucket (free/slow/jam/sim) onto
 * the same atlas slot with zero per-color texture duplication.
 *
 * Forward (+course) is TOP (`y = 0`) matching `IconSetPrimitive` course math.
 *
 * @module layers/traffic/sprites
 */

/** @typedef {'dots'|'streaks'|'vehicles'} TrafficDotStyle */

export const TRAFFIC_DOT_STYLES = Object.freeze([
  'dots',
  'streaks',
  'vehicles',
]);
export const TRAFFIC_LINE_STYLES = Object.freeze(['solid', 'pulse']);

/**
 * Fixed logical icon sizes in CSS px per style (matched with `scale` so each
 * sprite claims exactly one square slot in `iconAtlas`).
 */
export const TRAFFIC_SPRITE_BASE_SIZE = Object.freeze({
  dots: Object.freeze([20, 20]),
  streaks: Object.freeze([12, 30]),
  vehicles: Object.freeze([11, 20]),
});

/**
 * Scale factor converting the legacy `pixelSize` (4..10 px) into a matching
 * `IconItem.scale` for each style's base canvas dimensions.
 */
export function spriteScaleForPixelSize(dotStyle, pixelSize, speedRatio = 1) {
  const px = Number.isFinite(pixelSize) && pixelSize > 0 ? pixelSize : 5;
  if (dotStyle === 'streaks') {
    // Keep a sleek elongated streak aspect even on jammed corridors (>= 0.84)
    // and cap width so high-altitude highways never merge into thick paint bands.
    const stretch = 0.84 + Math.min(1, Math.max(0, speedRatio)) * 0.28;
    return (Math.min(px, 6.2) / 14) * stretch;
  }
  if (dotStyle === 'vehicles') {
    // Micro-scale overhead vehicles (~55% smaller than early prototype) so dense
    // freeways never overlap bumper-to-bumper or lane-to-lane.
    return Math.min(px, 5.4) / 15.5;
  }
  // `dots`: inner luminous disc fills ~50% of the 20px canvas so soft glow/halo
  // never clips at the quad edge.
  return Math.min(px, 6.5) / 10.5;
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
  // Crisp luminous drone-shot dot: hot core + subtle anti-aliased bloom skirt.
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.82);
  glow.addColorStop(0, 'rgba(255,255,255,1)');
  glow.addColorStop(0.38, 'rgba(255,255,255,0.96)');
  glow.addColorStop(0.62, 'rgba(255,255,255,0.45)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.82, 0, Math.PI * 2);
  ctx.fill();
}

function drawStreak(ctx, w, h, halo) {
  const cx = w / 2;
  const noseY = h * 0.16;
  const tailY = h * 0.92;
  const bodyW = w * 0.25;

  if (halo) {
    // Dark outline silhouette around the streak for mono/CRT visibility.
    const haloGrad = ctx.createLinearGradient(
      cx,
      noseY - bodyW * 1.4,
      cx,
      tailY,
    );
    haloGrad.addColorStop(0, 'rgba(0,0,0,0.92)');
    haloGrad.addColorStop(0.65, 'rgba(0,0,0,0.75)');
    haloGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = haloGrad;
    ctx.beginPath();
    ctx.moveTo(cx, noseY - bodyW * 1.45);
    ctx.quadraticCurveTo(cx + bodyW * 1.45, noseY, cx + bodyW * 0.85, tailY);
    ctx.lineTo(cx - bodyW * 0.85, tailY);
    ctx.quadraticCurveTo(cx - bodyW * 1.45, noseY, cx, noseY - bodyW * 1.45);
    ctx.closePath();
    ctx.fill();
  }

  // Outer soft luminous trail tapering back from nose to tail.
  const trailGrad = ctx.createLinearGradient(
    cx,
    noseY - bodyW * 0.5,
    cx,
    tailY,
  );
  trailGrad.addColorStop(0, 'rgba(255,255,255,0.95)');
  trailGrad.addColorStop(0.22, 'rgba(255,255,255,0.72)');
  trailGrad.addColorStop(0.6, 'rgba(255,255,255,0.28)');
  trailGrad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = trailGrad;
  ctx.beginPath();
  ctx.moveTo(cx, noseY - bodyW * 0.85);
  ctx.quadraticCurveTo(
    cx + bodyW * 1.05,
    noseY + bodyW * 0.3,
    cx + bodyW * 0.25,
    tailY,
  );
  ctx.lineTo(cx - bodyW * 0.25, tailY);
  ctx.quadraticCurveTo(
    cx - bodyW * 1.05,
    noseY + bodyW * 0.3,
    cx,
    noseY - bodyW * 0.85,
  );
  ctx.closePath();
  ctx.fill();

  // Bright concentrated leading core near the nose.
  const core = ctx.createRadialGradient(
    cx,
    noseY + bodyW * 0.15,
    0,
    cx,
    noseY + bodyW * 0.15,
    bodyW * 1.05,
  );
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.55, 'rgba(255,255,255,0.92)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, noseY + bodyW * 0.15, bodyW * 1.05, 0, Math.PI * 2);
  ctx.fill();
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

function drawVehicle(ctx, w, h, halo) {
  const cx = w / 2;
  const cy = h / 2;
  const carW = w * 0.36;
  const carH = h * 0.68;
  const x = cx - carW / 2;
  const y = cy - carH / 2;

  // Soft dark chassis shadow / halo for crisp ground separation on 3D tiles & NVG.
  const pad = halo ? w * 0.14 : w * 0.08;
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

  // Vehicle body (white so GPU tint maps bucket color cleanly).
  const bodyGrad = ctx.createLinearGradient(cx, y, cx, y + carH);
  bodyGrad.addColorStop(0, 'rgba(255,255,255,1)');
  bodyGrad.addColorStop(0.75, 'rgba(235,235,235,0.96)');
  bodyGrad.addColorStop(1, 'rgba(205,205,205,0.92)');
  ctx.fillStyle = bodyGrad;
  roundedRect(ctx, x, y, carW, carH, carW * 0.36);
  ctx.fill();

  // Subtle dark cabin/windshield band so overhead views read immediately as vehicles.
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

  // Subtle roof highlight inside the cabin.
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

  // Forward headlight glow pins at the nose (`y`).
  const hlR = carW * 0.22;
  for (const offset of [-carW * 0.26, carW * 0.26]) {
    const hl = ctx.createRadialGradient(
      cx + offset,
      y + carH * 0.06,
      0,
      cx + offset,
      y + carH * 0.06,
      hlR * 1.4,
    );
    hl.addColorStop(0, 'rgba(255,255,255,1)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hl;
    ctx.beginPath();
    ctx.arc(cx + offset, y + carH * 0.06, hlR * 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function fallbackSvg(dotStyle, halo) {
  if (dotStyle === 'streaks') {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><path d="M22 4 L30 14 L24 40 L20 40 L14 14 Z" fill="#fff"${halo ? ' stroke="#000" stroke-width="2"' : ''}/></svg>`,
    };
  }
  if (dotStyle === 'vehicles') {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><rect x="11" y="5" width="14" height="26" rx="5" fill="#fff"${halo ? ' stroke="#000" stroke-width="3"' : ''}/></svg>`,
    };
  }
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#fff"${halo ? ' stroke="#000" stroke-width="3"' : ''}/></svg>`,
  };
}

/**
 * Return a cached `ImageRef` (`{ canvas, key }` in browsers, `{ svg }` in Node
 * unit tests) for the given traffic dot style and halo state.
 * @param {TrafficDotStyle} dotStyle
 * @param {boolean} halo - True under mono/CRT post-FX presets needing a dark outline.
 */
export function trafficSpriteRef(dotStyle = 'dots', halo = false) {
  const style = TRAFFIC_DOT_STYLES.includes(dotStyle) ? dotStyle : 'dots';
  const key = `traffic:${style}:${halo ? 'halo' : 'plain'}`;
  let entry = cache.get(key);
  if (entry) return entry;

  // Rasterize at 2× crisp resolution inside a square canvas matching the
  // iconAtlas square slot contract (no aspect squishing).
  const [bw, bh] = TRAFFIC_SPRITE_BASE_SIZE[style];
  const side = Math.max(bw, bh) * 2;
  const canvas = makeCanvas(side, side);
  if (!canvas) {
    entry = Object.freeze(fallbackSvg(style, halo));
    cache.set(key, entry);
    return entry;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, side, side);
    // Draw centered within the square atlas cell so `size: [bw, bh]` maps
    // cleanly without distortion (non-square styles stretch width/height on quad,
    // so draw into the full canvas and let `size: [bw, bh]` set the aspect).
    if (style === 'dots') drawDot(ctx, side, side, halo);
    else if (style === 'streaks') drawStreak(ctx, side, side, halo);
    else drawVehicle(ctx, side, side, halo);
  }
  entry = Object.freeze({ canvas, key });
  cache.set(key, entry);
  return entry;
}
