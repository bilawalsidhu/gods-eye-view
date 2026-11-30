/**
 * Snap Map–style heat raster for the Active Fires far-zoom bands: detections
 * are linearly binned on an equirectangular grid (row 0 = north, column
 * 0 = 180°W), blurred, normalized on a log scale and mapped through
 * HEAT_PALETTE. Pure: no Cesium, no DOM, so the whole pipeline is unit-tested
 * in node.
 */

/** Below this normalized heat nothing is painted: empty land stays empty. */
export const HEAT_FLOOR = 0.03;

/**
 * No stop is more opaque than this: the map, its coastlines and the layers
 * under the heat stay readable through the hottest regions.
 */
export const HEAT_MAX_ALPHA = 0.6;

/**
 * The FRP marker ramp as a continuous glow, from a red edge through orange
 * and gold to a pale white-hot core. The edge is a bright red, not the
 * markers' dark ember, and starts half opaque so weak regions still read over
 * forest and savanna, and never more than 60% opaque: the hottest regions used
 * to reach 92% and hid the coast under them.
 */
export const HEAT_PALETTE = Object.freeze([
  { at: 0.0, rgb: [232, 58, 30], alpha: 0 },
  { at: 0.08, rgb: [232, 58, 30], alpha: 0.5 },
  { at: 0.25, rgb: [242, 86, 34], alpha: 0.53 },
  { at: 0.45, rgb: [248, 122, 40], alpha: 0.56 },
  { at: 0.65, rgb: [252, 166, 52], alpha: 0.58 },
  { at: 0.82, rgb: [254, 208, 92], alpha: 0.59 },
  { at: 1.0, rgb: [255, 245, 190], alpha: HEAT_MAX_ALPHA },
]);

export function heatColorAt(t) {
  if (!(t > HEAT_FLOOR)) return [0, 0, 0, 0];
  const v = Math.min(1, t);
  let i = 1;
  while (i < HEAT_PALETTE.length - 1 && HEAT_PALETTE[i].at < v) i += 1;
  const a = HEAT_PALETTE[i - 1];
  const b = HEAT_PALETTE[i];
  const k = (v - a.at) / (b.at - a.at || 1);
  const mix = (p, q) => Math.round(p + (q - p) * k);
  return [
    mix(a.rgb[0], b.rgb[0]),
    mix(a.rgb[1], b.rgb[1]),
    mix(a.rgb[2], b.rgb[2]),
    Math.round((a.alpha + (b.alpha - a.alpha) * k) * 255),
  ];
}

/** Weight of a detection with no or zero FRP, in megawatts. */
export const HEAT_MIN_WEIGHT_MW = 0.5;

/**
 * Heat is radiated power, not a head count: each detection adds its FRP in
 * megawatts. Weak fires carry little power, so raising the minimum-FRP slider
 * removes most detections without dimming the areas where strong fires burn
 * (a count-based heat collapsed there and the hot spots faded).
 */
const defaultWeight = (fire) =>
  Math.max(HEAT_MIN_WEIGHT_MW, Number(fire.frp) || 0);

/**
 * Linear binning (Wand 1994): each detection's weight is shared between the
 * four pixel centres around it in proportion to closeness, instead of
 * dropping whole into one pixel. Spots then sit at the true position rather
 * than snapping by up to half a pixel (~10 km), and a lone weak fire blurs
 * into a round spot instead of a square or a plus sign. Longitude wraps;
 * rows beyond the poles fold back onto the edge row.
 */
export function binFires(fires, { width, height, weight = defaultWeight }) {
  const grid = new Float32Array(width * height);
  const row = (y) => Math.min(height - 1, Math.max(0, y)) * width;
  const col = (x) => ((x % width) + width) % width;
  for (const fire of fires) {
    if (!Number.isFinite(fire.lat) || !Number.isFinite(fire.lon)) continue;
    const fx = ((fire.lon + 180) / 360) * width - 0.5;
    const fy = ((90 - fire.lat) / 180) * height - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const w = weight(fire);
    const top = row(y0);
    const bottom = row(y0 + 1);
    const left = col(x0);
    const right = col(x0 + 1);
    grid[top + left] += w * (1 - tx) * (1 - ty);
    grid[top + right] += w * tx * (1 - ty);
    grid[bottom + left] += w * (1 - tx) * ty;
    grid[bottom + right] += w * tx * ty;
  }
  return grid;
}

function kernel(sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
    sum += k[i + radius];
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return { k, radius };
}

export function blurGaussian(
  grid,
  width,
  height,
  sigma,
  { out = null, scratch = null } = {},
) {
  const { k, radius } = kernel(sigma);
  const tmp =
    scratch && scratch.length === grid.length
      ? (scratch.fill(0), scratch)
      : new Float32Array(grid.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = grid[row + x];
      if (v === 0) continue;
      for (let i = -radius; i <= radius; i++) {
        const xx = (((x + i) % width) + width) % width; // longitude wraps
        tmp[row + xx] += v * k[i + radius];
      }
    }
  }
  const target =
    out && out.length === grid.length
      ? (out.fill(0), out)
      : new Float32Array(grid.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = tmp[y * width + x];
      if (v === 0) continue;
      for (let i = -radius; i <= radius; i++) {
        const yy = Math.min(height - 1, Math.max(0, y + i)); // poles clamp
        target[yy * width + x] += v * k[i + radius];
      }
    }
  }
  return target;
}

/** Bins of the log-density histogram used to find the reference quantile. */
const QUANTILE_BINS = 4096;

/**
 * The p-quantile of the non-zero values, from a histogram of log1p(value):
 * one linear pass instead of sorting ~350k burning pixels (a sort cost
 * 200 ms+ and dominated the build). Bin width on the log axis is
 * max/4096, far finer than the 256-step palette it feeds.
 */
function percentileOfNonZero(values, p) {
  let count = 0;
  let max = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v > 0) {
      count += 1;
      if (v > max) max = v;
    }
  }
  if (!count) return 0;
  const logMax = Math.log1p(max);
  const bins = new Uint32Array(QUANTILE_BINS);
  const toBin = (QUANTILE_BINS - 1) / logMax;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v > 0) bins[Math.floor(Math.log1p(v) * toBin)] += 1;
  }
  const target = Math.floor(p * (count - 1));
  let seen = 0;
  for (let b = 0; b < QUANTILE_BINS; b++) {
    seen += bins[b];
    if (seen > target) return Math.expm1((b + 1) / toBin);
  }
  return max;
}

/** HEAT_PALETTE sampled at 256 steps, so the per-pixel walk is one lookup. */
const LUT_STEPS = 256;
let paletteLut = null;
function heatLut() {
  if (!paletteLut) {
    paletteLut = new Uint8ClampedArray(LUT_STEPS * 4);
    for (let i = 0; i < LUT_STEPS; i++) {
      paletteLut.set(heatColorAt(i / (LUT_STEPS - 1)), i * 4);
    }
  }
  return paletteLut;
}

export function buildHeatRaster(
  fires,
  { width, height, sigmaPx, percentile = 0.995 },
) {
  // Reuse the binned grid as the vertical-pass output so peak Float32 memory
  // stays at two buffers (grid + one scratch) instead of three.
  const grid = binFires(fires, { width, height });
  const density = blurGaussian(grid, width, height, sigmaPx, { out: grid });
  const reference = percentileOfNonZero(density, percentile);
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (reference > 0) {
    const lut = heatLut();
    const scale = (LUT_STEPS - 1) / Math.log1p(reference);
    for (let i = 0; i < density.length; i++) {
      const d = density[i];
      if (d <= 0) continue;
      const step = Math.min(LUT_STEPS - 1, Math.round(Math.log1p(d) * scale));
      const l = step * 4;
      if (lut[l + 3] === 0) continue;
      const o = i * 4;
      rgba[o] = lut[l];
      rgba[o + 1] = lut[l + 1];
      rgba[o + 2] = lut[l + 2];
      rgba[o + 3] = lut[l + 3];
    }
  }
  return { width, height, rgba, reference };
}
