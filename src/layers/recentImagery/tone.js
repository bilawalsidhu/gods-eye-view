/**
 * Sentinel-2 true colour from the reflectance bands, for days whose TCI
 * clips. ESA's TCI is linear (DN × 0.102) and white at 0.25 reflectance, so
 * deserts, snow and salt flats come out flat white. Below the knee this curve
 * is the TCI line, so a day drawn from the bands looks like one drawn from the
 * TCI; above it, highlights roll off towards white instead of clipping.
 */

/** Reflectance at which ESA's TCI reaches 255. */
export const TCI_WHITE = 0.25;
/** Reflectance up to which the curve is the TCI line. */
export const KNEE = 0.12;

const GAIN = 1 / TCI_WHITE;
const KNEE_OUT = KNEE * GAIN;

/**
 * Display value (0..1) of a reflectance: the TCI line up to the knee, then an
 * exponential roll-off with the same slope at the knee.
 * @param {number} r reflectance
 * @returns {number}
 */
export function knee(r) {
  if (r <= KNEE) return Math.max(0, r * GAIN);
  const rest = 1 - KNEE_OUT;
  return KNEE_OUT + rest * (1 - Math.exp((-(r - KNEE) * GAIN) / rest));
}

/** 8-bit display value of every uint16 band value (reflectance × 10,000). */
export const REFLECTANCE_LUT = Uint8Array.from({ length: 65536 }, (_, dn) =>
  Math.round(255 * knee(dn / 10000)),
);

/**
 * `cogTiles.js` painter for reflectance bands: no pixel where every band is
 * 0 (no data), else each band through the table.
 */
export function paintReflectance(bands, k, rgba, o) {
  const r = bands[0][k];
  const g = bands[1][k];
  const b = bands[2][k];
  if (!r && !g && !b) return false;
  rgba[o] = REFLECTANCE_LUT[r];
  rgba[o + 1] = REFLECTANCE_LUT[g];
  rgba[o + 2] = REFLECTANCE_LUT[b];
  rgba[o + 3] = 255;
  return true;
}

/**
 * Painter for a `bands` preset with `op: 'rgb'`: its three bands as red,
 * green and blue through the same tone curve as true colour.
 */
export const paintBandsRgb = paintReflectance;

/** Steps of the index colour table over -1..1 (so -1, 0 and 1 are exact). */
const INDEX_STEPS = 2000;

/**
 * Painter for a `bands` preset with `op: 'nd'`: (a − b) / (a + b) of its two
 * bands, coloured by linear interpolation between the ramp's
 * `[value, '#rrggbb']` stops (clamped to the end stops). No pixel where
 * either band is 0 (no data).
 * @param {Array<[number, string]>} ramp
 * @returns {(bands: ArrayLike<number>[], k: number, rgba: Uint8ClampedArray, o: number) => boolean}
 */
export function paintIndex(ramp) {
  const stops = ramp
    .map(([value, hex]) => [
      value,
      [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
    ])
    .sort((p, q) => p[0] - q[0]);
  const table = new Uint8ClampedArray((INDEX_STEPS + 1) * 3);
  for (let i = 0; i <= INDEX_STEPS; i++) {
    const v = (i / INDEX_STEPS) * 2 - 1;
    const after = stops.findIndex(([value]) => value >= v);
    let colour;
    if (after <= 0) colour = stops[after === 0 ? 0 : stops.length - 1][1];
    else {
      const [v0, c0] = stops[after - 1];
      const [v1, c1] = stops[after];
      const t = (v - v0) / (v1 - v0);
      colour = c0.map((c, j) => c + (c1[j] - c) * t);
    }
    table.set(colour, i * 3);
  }
  return (bands, k, rgba, o) => {
    const a = bands[0][k];
    const b = bands[1][k];
    // 0 is a band's no-data fill: without both bands there is no index.
    if (!a || !b) return false;
    const t = Math.round((((a - b) / (a + b) + 1) * INDEX_STEPS) / 2) * 3;
    rgba[o] = table[t];
    rgba[o + 1] = table[t + 1];
    rgba[o + 2] = table[t + 2];
    rgba[o + 3] = 255;
    return true;
  };
}

/** A preview pixel's brightest channel at or above this is clipped (JPEG noise). */
const CLIPPED_LEVEL = 250;

/**
 * Percent of a preview's opaque pixels whose brightest channel is clipped;
 * null when no pixel is opaque.
 * @param {Uint8ClampedArray} rgba
 * @returns {number | null}
 */
export function clippedShare(rgba) {
  let valid = 0;
  let clipped = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] !== 255) continue;
    valid++;
    if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) >= CLIPPED_LEVEL) clipped++;
  }
  return valid ? (clipped / valid) * 100 : null;
}

/**
 * Points by which a preview's clipped share must beat the scene's cloud share
 * (clouds clip too) for the scene to count as bright ground. Measured on 84
 * scenes: ordinary and cloudy ones reach 7.4, deserts, snow and salt flats
 * under a clear sky 12.6 or more.
 */
export const BRIGHT_MARGIN = 10;

/**
 * Whether a scene shows bright ground that its TCI clips.
 * @param {number | null} clipped clippedShare of its preview
 * @param {number | null} cloud catalogue cloud cover, percent
 */
export function isBrightScene(clipped, cloud) {
  if (clipped === null) return false;
  return clipped - (Number.isFinite(cloud) ? cloud : 0) >= BRIGHT_MARGIN;
}
